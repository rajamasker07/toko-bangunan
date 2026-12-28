import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { signAccessToken } from '../utils/jwt.js';

async function httpRequest(
  baseUrl: string,
  method: string,
  path: string,
  options?: {
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }> {
  const url = new URL(path, baseUrl);
  const payload = options?.body !== undefined ? JSON.stringify(options.body) : undefined;

  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
          ...(options?.token ? { Authorization: `Bearer ${options.token}` } : {}),
          ...(options?.headers || {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = raw ? JSON.parse(raw) : null;
            resolve({ status: res.statusCode || 0, headers: res.headers, body: parsed });
          } catch {
            resolve({ status: res.statusCode || 0, headers: res.headers, body: raw });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runTests() {
  console.log(
    '🧪 Memulai pengujian E2E Issue #16 (Stock Opname Terstruktur, Blind Count, Batch Commit & Approval)...\n'
  );

  await initializeDatabase();

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  app.use('/api', apiRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Gagal mendapatkan port server pengujian.');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const createdUserIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdSessionIds: string[] = [];

  // Backup konfigurasi opname agar kembali seperti semula setelah pengujian
  const origConfigRes = await query(
    `SELECT value FROM store_settings WHERE key = 'opname_approval_threshold' LIMIT 1`
  );
  const originalConfig = origConfigRes.rows[0]?.value ?? null;

  try {
    const suffix = Date.now().toString().slice(-6);

    const createTestUser = async (role: 'owner' | 'admin' | 'gudang' | 'kasir') => {
      const userId = generateUUIDv7();
      const sessionId = generateUUIDv7();
      const username = `test_${role}_opn_${suffix}`;
      await query(
        `INSERT INTO users (id, username, email, full_name, password_hash, role, is_active, token_version)
         VALUES ($1, $2, $3, $4, 'test-hash', $5, TRUE, 1)`,
        [userId, username, `${username}@test.local`, `Test ${role.toUpperCase()} Opname`, role]
      );
      await query(
        `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
         VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
        [sessionId, userId, `hash-${sessionId}`]
      );
      createdUserIds.push(userId);
      const token = signAccessToken({
        sub: userId,
        sid: sessionId,
        role,
        tv: 1,
      }).token;
      return { userId, token };
    };

    const owner = await createTestUser('owner');
    const admin = await createTestUser('admin');
    const gudang = await createTestUser('gudang');
    const kasir = await createTestUser('kasir');

    // Buat hierarki kategori induk -> anak untuk menguji recursive cycle count
    const parentCatId = generateUUIDv7();
    const childCatId = generateUUIDv7();
    await query(
      `INSERT INTO categories (id, name, parent_id) VALUES ($1, $2, NULL)`,
      [parentCatId, `Kat Opname Induk ${suffix}`]
    );
    await query(
      `INSERT INTO categories (id, name, parent_id) VALUES ($1, $2, $3)`,
      [childCatId, `Kat Opname Anak ${suffix}`, parentCatId]
    );
    createdCategoryIds.push(childCatId, parentCatId);

    // Produk 1 (di kategori induk, multi-satuan: Batang = 1, Ikat = 10, buy_price = 15000)
    const prodA = await ProductService.createProduct({
      name: `Besi Beton Opname ${suffix}`,
      sku: `OPN-BES-${suffix}`,
      category_id: parentCatId,
      has_variants: true,
      variants: [
        {
          variant_name: '10mm SNI',
          sku: `OPN-BES-10-${suffix}`,
          barcode: `89916001${suffix}`,
          initial_stock: 35,
          min_stock: 10,
          units: [
            {
              unit_name: 'Batang',
              conversion_factor: 1,
              is_base_unit: true,
              buy_price: 15000,
              sell_price: 20000,
            },
            {
              unit_name: 'Ikat',
              conversion_factor: 10,
              is_base_unit: false,
              buy_price: 150000,
              sell_price: 195000,
            },
          ],
        },
      ],
    });
    createdProductIds.push(prodA.id);
    const variantAId = prodA.variants[0].id as string;

    // Produk 2 (di subkategori anak, stok = 50, buy_price = 50000)
    const prodB = await ProductService.createProduct({
      name: `Semen Opname Anak ${suffix}`,
      sku: `OPN-SEM-${suffix}`,
      category_id: childCatId,
      has_variants: false,
      variants: [
        {
          variant_name: '40kg',
          sku: `OPN-SEM-40-${suffix}`,
          barcode: `89916002${suffix}`,
          initial_stock: 50,
          min_stock: 15,
          units: [
            {
              unit_name: 'Sak',
              conversion_factor: 1,
              is_base_unit: true,
              buy_price: 50000,
              sell_price: 62000,
            },
          ],
        },
      ],
    });
    createdProductIds.push(prodB.id);
    const variantBId = prodB.variants[0].id as string;

    // 1. Uji Konfigurasi Ambang Batas & RBAC
    console.log('1. Menguji konfigurasi ambang batas approval & RBAC...');
    const getCfg = await httpRequest(baseUrl, 'GET', '/api/v1/stock-opnames/config', {
      token: gudang.token,
    });
    assert.equal(getCfg.status, 200);
    assert.equal(getCfg.body.data.abs_qty_threshold, 10);
    assert.equal(getCfg.body.data.pct_threshold, 10);

    const gudangPutCfg = await httpRequest(baseUrl, 'PUT', '/api/v1/stock-opnames/config', {
      token: gudang.token,
      body: { abs_qty_threshold: 5, pct_threshold: 5, always_require_approval: false },
    });
    assert.equal(gudangPutCfg.status, 403, 'Gudang tidak boleh mengubah ambang batas approval');

    const adminPutCfg = await httpRequest(baseUrl, 'PUT', '/api/v1/stock-opnames/config', {
      token: admin.token,
      body: { abs_qty_threshold: 10, pct_threshold: 10, always_require_approval: false },
    });
    assert.equal(adminPutCfg.status, 200);

    const kasirCreate = await httpRequest(baseUrl, 'POST', '/api/v1/stock-opnames', {
      token: kasir.token,
      body: { scope_type: 'CATEGORY', category_id: parentCatId },
    });
    assert.equal(kasirCreate.status, 403, 'Kasir tidak memiliki izin stock:adjust');
    console.log('   ✓ Konfigurasi ambang batas & RBAC approver terverifikasi.');

    // 2. Buat Sesi CATEGORY (Recursive Subcategory) + Uji Blind Count Server-Side
    console.log('2. Menguji sesi CATEGORY rekursif & redaksi Blind Count server-side...');
    const createCatRes = await httpRequest(baseUrl, 'POST', '/api/v1/stock-opnames', {
      token: gudang.token,
      body: {
        scope_type: 'CATEGORY',
        category_id: parentCatId,
        is_blind_count: true,
        notes: 'Cycle count mingguan',
      },
    });
    assert.equal(createCatRes.status, 201);
    const catSession = createCatRes.body.data;
    createdSessionIds.push(catSession.id);
    assert.ok(catSession.session_code.startsWith('OPN-'));
    assert.equal(catSession.total_items, 2, 'Harus memuat varian dari kategori induk + subkategori anak');
    assert.equal(catSession.is_blind_count, true);
    assert.equal(catSession.is_blind_masked, true, 'Gudang wajib melihat sesi dalam mode ter-mask');
    assert.equal(catSession.items_with_variance, null);
    assert.equal(catSession.estimated_net_variance_buy_value, null);
    for (const item of catSession.items) {
      assert.equal(item.system_stock_snapshot, null, 'system_stock_snapshot wajib null saat blind count');
      assert.equal(item.reserved_stock_snapshot, null);
      assert.equal(item.live_current_stock, null);
      assert.equal(item.variance_qty, null);
      assert.equal(item.requires_approval, null);
      assert.equal(item.base_buy_price, null, 'buy_price wajib null untuk gudang');
      assert.equal(item.estimated_variance_buy_value, null);
    }

    // Lookup pakai session_code oleh admin (approver) -> tidak ter-mask & bisa melihat HPP
    const adminView = await httpRequest(
      baseUrl,
      'GET',
      `/api/v1/stock-opnames/${encodeURIComponent(catSession.session_code)}`,
      { token: admin.token }
    );
    assert.equal(adminView.status, 200);
    assert.equal(adminView.body.data.is_blind_masked, false);
    const adminItemA = adminView.body.data.items.find((i: any) => i.variant_id === variantAId);
    assert.equal(adminItemA.system_stock_snapshot, 35);
    assert.equal(adminItemA.base_buy_price, 15000);
    console.log('   ✓ Recursive kategori, Blind Count redaction & RBAC HPP akurat.');

    // 3. Uji Hitung Campuran Multi-Satuan + Validasi Uncounted + Auto-Commit Selisih Kecil + Idempotency
    console.log('3. Menguji hitung campuran multi-satuan, auto-commit selisih kecil & idempotency...');
    // Varian A: 3 Ikat (30) + 4 Batang (4) = 34 (selisih -1 dari 35 -> -2.86%, di bawah ambang 10 & 10%)
    const countARes = await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/stock-opnames/${catSession.id}/items/${variantAId}`,
      {
        token: gudang.token,
        body: {
          count_breakdown: [
            { unit_name: 'Ikat', conversion_factor: 10, qty_unit: 3 },
            { unit_name: 'Batang', conversion_factor: 1, qty_unit: 4 },
          ],
          location_note: 'Rak Besi Depan',
          notes: '1 batang sedikit bengkok tidak dihitung',
        },
      }
    );
    assert.equal(countARes.status, 200);
    assert.equal(countARes.body.data.counted_items, 1);
    const countedItemAGudang = countARes.body.data.items.find((i: any) => i.variant_id === variantAId);
    assert.equal(countedItemAGudang.counted_qty_base, 34);
    assert.equal(countedItemAGudang.variance_qty, null, 'Selisih tetap disensor selama masih IN_PROGRESS');

    // Submit tanpa allow_uncounted harus ditolak 400 UNCOUNTED_ITEMS_REMAINING
    const earlySubmit = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${catSession.id}/submit`,
      { token: gudang.token, body: {} }
    );
    assert.equal(earlySubmit.status, 400);
    assert.equal(earlySubmit.body.code, 'UNCOUNTED_ITEMS_REMAINING');

    // Hitung Varian B: tepat 50 (selisih 0 -> tidak boleh buat stock_movements noise)
    const countBRes = await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/stock-opnames/${catSession.id}/items/${variantBId}`,
      {
        token: gudang.token,
        body: { counted_qty_base: 50 },
      }
    );
    assert.equal(countBRes.status, 200);
    assert.equal(countBRes.body.data.counted_items, 2);

    const submitIdemKey = `test-opn-submit-${suffix}-1`;
    const submitSmall = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${catSession.id}/submit`,
      {
        token: gudang.token,
        headers: { 'Idempotency-Key': submitIdemKey },
        body: { submit_notes: 'Selesai hitung kategori induk' },
      }
    );
    assert.equal(submitSmall.status, 200);
    assert.equal(submitSmall.headers['x-idempotent-replayed'], 'false');
    assert.equal(submitSmall.body.data.status, 'COMPLETED', 'Selisih kecil langsung auto-commit');

    const movRes = await query(
      `SELECT variant_id, movement_type, previous_stock, quantity_change, current_stock, reference_no
       FROM stock_movements WHERE reference_no = $1`,
      [catSession.session_code]
    );
    assert.equal(movRes.rows.length, 1, 'Hanya varian dengan delta != 0 yang mencatat stock_movements');
    assert.equal(movRes.rows[0].variant_id, variantAId);
    assert.equal(movRes.rows[0].movement_type, 'STOCK_OPNAME');
    assert.equal(Number(movRes.rows[0].previous_stock), 35);
    assert.equal(Number(movRes.rows[0].quantity_change), -1);
    assert.equal(Number(movRes.rows[0].current_stock), 34);

    // Replay idempotency
    const submitReplay = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${catSession.id}/submit`,
      {
        token: gudang.token,
        headers: { 'Idempotency-Key': submitIdemKey },
        body: { submit_notes: 'Selesai hitung kategori induk' },
      }
    );
    assert.equal(submitReplay.status, 200);
    assert.equal(submitReplay.headers['x-idempotent-replayed'], 'true');
    const movCountAfterReplay = await query(
      `SELECT COUNT(*)::int AS cnt FROM stock_movements WHERE reference_no = $1`,
      [catSession.session_code]
    );
    assert.equal(movCountAfterReplay.rows[0].cnt, 1, 'Replay submit tidak boleh menggandakan mutasi');
    console.log('   ✓ Multi-satuan, auto-commit selisih kecil, zero-delta skip & idempotency lulus.');

    // 4. Uji Selisih Besar -> PENDING_APPROVAL -> Reject(reopen) -> Recount -> Approve (Live Delta)
    console.log('4. Menguji alur PENDING_APPROVAL, Reject (Hitung Ulang), Live Delta & Approve...');
    const zoneRes = await httpRequest(baseUrl, 'POST', '/api/v1/stock-opnames', {
      token: gudang.token,
      body: {
        scope_type: 'ZONE',
        zone_name: 'Rak Besi C2',
        is_blind_count: true,
      },
    });
    assert.equal(zoneRes.status, 201);
    const zoneSession = zoneRes.body.data;
    createdSessionIds.push(zoneSession.id);
    assert.equal(zoneSession.total_items, 0);

    // Tambah varian A on-the-fly
    const addRes = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${zoneSession.id}/items`,
      {
        token: gudang.token,
        body: { variant_id: variantAId, location_note: 'Rak C2 Bawah' },
      }
    );
    assert.equal(addRes.status, 201);
    assert.equal(addRes.body.data.total_items, 1);

    // Catat selisih besar: 34 -> 10 (diff -24)
    await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/stock-opnames/${zoneSession.id}/items/${variantAId}`,
      { token: gudang.token, body: { counted_qty_base: 10 } }
    );

    const submitLarge = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${zoneSession.id}/submit`,
      { token: gudang.token, body: { submit_notes: 'Selisih besar di rak C2' } }
    );
    assert.equal(submitLarge.status, 200);
    assert.equal(submitLarge.body.data.status, 'PENDING_APPROVAL');

    // Stok fisik di DB belum berubah sebelum approval
    const stockBeforeApprove = await query(
      'SELECT current_stock FROM product_variants WHERE id = $1',
      [variantAId]
    );
    assert.equal(Number(stockBeforeApprove.rows[0].current_stock), 34);

    // Gudang mencoba approve -> 403
    const gudangApprove = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${zoneSession.id}/approve`,
      { token: gudang.token, body: {} }
    );
    assert.equal(gudangApprove.status, 403);
    assert.equal(gudangApprove.body.code, 'OPNAME_APPROVER_ONLY');

    // Admin melihat estimasi HPP selisih (-24 * 15.000 = -360.000)
    const adminPendingDetail = await httpRequest(
      baseUrl,
      'GET',
      `/api/v1/stock-opnames/${zoneSession.id}`,
      { token: admin.token }
    );
    assert.equal(adminPendingDetail.status, 200);
    assert.equal(adminPendingDetail.body.data.estimated_net_variance_buy_value, -360000);

    // Admin menolak dengan reopen=true (minta hitung ulang)
    const rejectReopen = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${zoneSession.id}/reject`,
      {
        token: admin.token,
        body: { review_notes: 'Periksa ulang palet belakang, sepertinya ada 1 ikat belum dihitung', reopen: true },
      }
    );
    assert.equal(rejectReopen.status, 200);
    assert.equal(rejectReopen.body.data.status, 'IN_PROGRESS');
    assert.ok(rejectReopen.body.data.review_notes.includes('palet belakang'));

    // Gudang hitung ulang menjadi 20 lalu submit lagi -> PENDING_APPROVAL
    await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/stock-opnames/${zoneSession.id}/items/${variantAId}`,
      { token: gudang.token, body: { counted_qty_base: 20 } }
    );
    const resubmitLarge = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${zoneSession.id}/submit`,
      { token: gudang.token, body: { submit_notes: 'Sudah cek palet belakang, fisik 20' } }
    );
    assert.equal(resubmitLarge.status, 200);
    assert.equal(resubmitLarge.body.data.status, 'PENDING_APPROVAL');

    // Simulasi mutasi konkuren (mis. ada restock +2 di tengah jalan -> stok live menjadi 36)
    await query('UPDATE product_variants SET current_stock = 36 WHERE id = $1', [variantAId]);

    const approveIdemKey = `test-opn-approve-${suffix}-1`;
    const approveRes = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${zoneSession.id}/approve`,
      {
        token: admin.token,
        headers: { 'Idempotency-Key': approveIdemKey },
        body: { review_notes: 'Disetujui setelah verifikasi CCTV gudang' },
      }
    );
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.headers['x-idempotent-replayed'], 'false');
    assert.equal(approveRes.body.data.status, 'COMPLETED');
    const approvedItem = approveRes.body.data.items[0];
    assert.equal(approvedItem.committed_previous_stock, 36, 'Harus dihitung dari live stock saat commit');
    assert.equal(approvedItem.committed_stock_change, -14, 'Auto-rebase delta mempertahankan selisih hitung awal (-14) saat ada restock konkuren (+2)');
    assert.equal(approvedItem.committed_new_stock, 22, 'Stok akhir = live stock 36 + delta hitung -14');

    // Replay approve idempotent
    const approveReplay = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${zoneSession.id}/approve`,
      {
        token: admin.token,
        headers: { 'Idempotency-Key': approveIdemKey },
        body: { review_notes: 'Disetujui setelah verifikasi CCTV gudang' },
      }
    );
    assert.equal(approveReplay.status, 200);
    assert.equal(approveReplay.headers['x-idempotent-replayed'], 'true');
    const zoneMovCnt = await query(
      `SELECT COUNT(*)::int AS cnt FROM stock_movements WHERE reference_no = $1`,
      [zoneSession.session_code]
    );
    assert.equal(zoneMovCnt.rows[0].cnt, 1);
    console.log('   ✓ Alur PENDING_APPROVAL, Reject Hitung Ulang, Live Delta & Approve Idempotent lulus.');

    // 5. Uji Guardrail reserved_stock (per-item CONFLICT guardrail / partial commit #67) & Cancel
    console.log('5. Menguji guardrail reserved_stock (per-item CONFLICT / partial commit) & pembatalan sesi...');
    await query('UPDATE product_variants SET reserved_stock = 15 WHERE id = $1', [variantAId]);

    const customRes = await httpRequest(baseUrl, 'POST', '/api/v1/stock-opnames', {
      token: owner.token,
      body: {
        scope_type: 'CUSTOM',
        variant_ids: [variantAId, variantBId],
        is_blind_count: false,
      },
    });
    assert.equal(customRes.status, 201);
    const customSession = customRes.body.data;
    createdSessionIds.push(customSession.id);

    // Varian A = 10 (< 15 reserved!), Varian B = 45 (valid)
    await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/stock-opnames/${customSession.id}/items/${variantAId}`,
      { token: owner.token, body: { counted_qty_base: 10 } }
    );
    await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/stock-opnames/${customSession.id}/items/${variantBId}`,
      { token: owner.token, body: { counted_qty_base: 45 } }
    );

    const partialCommit = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${customSession.id}/submit`,
      { token: owner.token, body: {} }
    );
    assert.equal(partialCommit.status, 200);
    assert.equal(partialCommit.body.data.status, 'IN_PROGRESS', 'Sesi kembali IN_PROGRESS jika ada item CONFLICT');
    const itemsAfterPartial = partialCommit.body.data.items;
    const itemA = itemsAfterPartial.find((it: { variant_id: string }) => it.variant_id === variantAId);
    const itemB = itemsAfterPartial.find((it: { variant_id: string }) => it.variant_id === variantBId);
    assert.equal(itemA.commit_status, 'CONFLICT');
    assert.ok(String(itemA.commit_conflict_reason || '').length > 0);
    assert.equal(itemB.commit_status, 'COMMITTED');

    // Varian B ter-commit parsial (menjadi 45), sedangkan Varian A tetap tertahan
    const stockBAfterPartial = await query(
      'SELECT current_stock FROM product_variants WHERE id = $1',
      [variantBId]
    );
    assert.equal(Number(stockBAfterPartial.rows[0].current_stock), 45, 'Item valid wajib tetap ter-commit parsial');

    // Batalkan sesi
    const cancelRes = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${customSession.id}/cancel`,
      { token: owner.token, body: { cancel_reason: 'Test batal setelah cek guardrail' } }
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.data.status, 'CANCELLED');

    // 6. Uji Reject Permanen (reopen = false) & Summary Endpoint
    console.log('6. Menguji reject permanen (reopen=false) & endpoint summary...');
    const permRes = await httpRequest(baseUrl, 'POST', '/api/v1/stock-opnames', {
      token: gudang.token,
      body: { scope_type: 'CUSTOM', variant_ids: [variantBId], is_blind_count: true },
    });
    assert.equal(permRes.status, 201);
    const permSession = permRes.body.data;
    createdSessionIds.push(permSession.id);

    await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/stock-opnames/${permSession.id}/items/${variantBId}`,
      { token: gudang.token, body: { counted_qty_base: 10 } }
    );
    const submitPerm = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${permSession.id}/submit`,
      { token: gudang.token, body: {} }
    );
    assert.equal(submitPerm.body.data.status, 'PENDING_APPROVAL');

    const rejectPerm = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/stock-opnames/${permSession.id}/reject`,
      { token: owner.token, body: { review_notes: 'Salah pilih gudang, sesi ditutup', reopen: false } }
    );
    assert.equal(rejectPerm.status, 200);
    assert.equal(rejectPerm.body.data.status, 'REJECTED');

    const summaryRes = await httpRequest(baseUrl, 'GET', '/api/v1/stock-opnames/summary', {
      token: admin.token,
    });
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.body.data.can_approve, true);
    assert.ok(summaryRes.body.data.completed_today_count >= 2);
    console.log('   ✓ Guardrail reserved_stock, reject permanen & summary endpoint lulus.');

    console.log('\n✅ Semua pengujian E2E Issue #16 (Stock Opname Terstruktur) LULUS 100%!');
  } finally {
    // Bersihkan seluruh data uji dan pulihkan konfigurasi
    if (originalConfig !== null) {
      await query(
        `UPDATE store_settings SET value = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE key = 'opname_approval_threshold'`,
        [JSON.stringify(originalConfig)]
      );
    }
    for (const sid of createdSessionIds) {
      await query('DELETE FROM stock_opname_sessions WHERE id = $1', [sid]);
    }
    for (const pid of createdProductIds) {
      await query('DELETE FROM products WHERE id = $1', [pid]);
    }
    for (const cid of createdCategoryIds) {
      await query('DELETE FROM categories WHERE id = $1', [cid]);
    }
    for (const uid of createdUserIds) {
      await query('DELETE FROM users WHERE id = $1', [uid]);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian E2E Issue #16 GAGAL:', err);
  process.exit(1);
});

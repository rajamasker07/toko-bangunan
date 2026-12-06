import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { signAccessToken } from '../utils/jwt.js';
import { hashPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';

async function httpRequest(
  baseUrl: string,
  method: string,
  reqPath: string,
  token: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(headers || {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json();
  return { status: response.status, body: json, headers: response.headers };
}

async function runTests() {
  console.log('🧪 Memulai pengujian E2E Issue #22 (Modul Barang Keluar / Goods Issue)...\n');

  await initializeDatabase();

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object', 'Server gagal mendengarkan port lokal');
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

  const createdUserIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdIssueIds: string[] = [];

  try {
    const suffix = Date.now().toString().slice(-6);
    const pwdHash = await hashPassword('TestIssue22#123');
    const gudangId = generateUUIDv7();
    const kasirId = generateUUIDv7();
    const gudangSessId = generateUUIDv7();
    const kasirSessId = generateUUIDv7();
    createdUserIds.push(gudangId, kasirId);

    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, 'Staf Gudang Issue22', $3, 'gudang', TRUE, 1),
              ($4, $5, 'Kasir Issue22', $3, 'kasir', TRUE, 1)`,
      [gudangId, `gudang_i22_${suffix}`, pwdHash, kasirId, `kasir_i22_${suffix}`]
    );

    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day'),
              ($4, $5, $6, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [
        gudangSessId,
        gudangId,
        `ref-i22-g-${suffix}`,
        kasirSessId,
        kasirId,
        `ref-i22-k-${suffix}`,
      ]
    );

    const { token: gudangToken } = signAccessToken({
      sub: gudangId,
      sid: gudangSessId,
      role: 'gudang',
      tv: 1,
    });
    const { token: kasirToken } = signAccessToken({
      sub: kasirId,
      sid: kasirSessId,
      role: 'kasir',
      tv: 1,
    });

    // Buat 2 produk uji multi-satuan
    const prodA = await ProductService.createProduct(
      {
        name: `Keramik Granit Uji ${suffix}`,
        sku: `KRM-I22-${suffix}`,
        has_variants: false,
        initial_stock: 50,
        min_stock: 10,
        units: [
          { unit_name: 'Pcs', conversion_factor: 1, is_base_unit: true, buy_price: 20000, sell_price: 25000 },
          { unit_name: 'Dus', conversion_factor: 4, is_base_unit: false, buy_price: 78000, sell_price: 98000 },
        ],
      },
      { userId: gudangId, createdBy: 'Staf Gudang Issue22', allowBuyPrice: true }
    );
    const prodB = await ProductService.createProduct(
      {
        name: `Semen Uji Outbound ${suffix}`,
        sku: `SMN-I22-${suffix}`,
        has_variants: false,
        initial_stock: 30,
        min_stock: 5,
        units: [
          { unit_name: 'Sak', conversion_factor: 1, is_base_unit: true, buy_price: 50000, sell_price: 62000 },
        ],
      },
      { userId: gudangId, createdBy: 'Staf Gudang Issue22', allowBuyPrice: true }
    );

    assert(prodA && prodB, 'Produk uji wajib berhasil dibuat');
    createdProductIds.push(prodA.id, prodB.id);
    const varA = prodA.variants[0];
    const varB = prodB.variants[0];

    // Simulasi 10 Sak pada varB sedang ditahan oleh titipan pelanggan (available = 20)
    await query('UPDATE product_variants SET reserved_stock = 10 WHERE id = $1', [varB.id]);

    // 1. RBAC: kasir (tanpa stock:adjust) boleh GET, tetapi ditolak POST (403)
    console.log('1. Menguji RBAC (kasir read-only 200, POST 403)...');
    const kasirList = await httpRequest(baseUrl, 'GET', '/goods-issues', kasirToken);
    assert.equal(kasirList.status, 200);
    const kasirPost = await httpRequest(baseUrl, 'POST', '/goods-issues', kasirToken, {
      issue_type: 'SALE_MANUAL',
      items: [{ variant_id: varA.id, unit_name: 'Pcs', qty_input: 1 }],
    });
    assert.equal(kasirPost.status, 403);
    console.log('   ✅ RBAC read vs write terverifikasi.');

    // 2. Guardrail available_stock (reserved_stock protection & atomic rollback)
    console.log('2. Menguji guardrail available_stock & atomic rollback...');
    const overReserved = await httpRequest(baseUrl, 'POST', '/goods-issues', gudangToken, {
      issue_type: 'SALE_MANUAL',
      recipient_name: 'Pembeli Over',
      items: [
        { variant_id: varA.id, unit_name: 'Dus', conversion_factor: 4, qty_input: 2 }, // valid (8 <= 50)
        { variant_id: varB.id, unit_name: 'Sak', conversion_factor: 1, qty_input: 25 }, // invalid (25 > available 20, fisik 30 ditahan 10)
      ],
    });
    assert.equal(overReserved.status, 400);
    assert.equal(overReserved.body.code, 'STOCK_BELOW_RESERVED');

    // Pastikan varA TIDAK berkurang secara parsial (masih 50!)
    const varAStockAfterFail = await query(
      'SELECT current_stock FROM product_variants WHERE id = $1',
      [varA.id]
    );
    assert.equal(Number(varAStockAfterFail.rows[0].current_stock), 50);
    console.log('   ✅ Guardrail STOCK_BELOW_RESERVED & atomic rollback lulus.');

    // 3. Buat dokumen multi-item & multi-satuan (5 request paralel dengan Idempotency-Key yang sama)
    console.log('3. Menguji POST /goods-issues multi-item, multi-satuan & 5x idempotency paralel...');
    const beforeSyncTime = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 40));

    const idemKey = `issue22-create-${suffix}`;
    const createPayload = {
      issue_type: 'SALE_MANUAL',
      recipient_name: 'Bpk. Hendra Proyek',
      manual_invoice_no: `NOTA-${suffix}`,
      vehicle_plate: 'b 9988 abc',
      driver_name: 'Supir Joko',
      notes: 'Pengambilan nota manual pagi',
      items: [
        { variant_id: varA.id, unit_name: 'Dus', conversion_factor: 4, qty_input: 3 }, // 12 Pcs (50 -> 38)
        { variant_id: varB.id, unit_name: 'Sak', conversion_factor: 1, qty_input: 5 }, // 5 Sak (30 -> 25)
      ],
    };

    const parallelResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        httpRequest(baseUrl, 'POST', '/goods-issues', gudangToken, createPayload, {
          'Idempotency-Key': idemKey,
        })
      )
    );
    const createdIssueIdsSet = new Set(parallelResponses.map((r) => r.body.data?.id));
    assert.equal(createdIssueIdsSet.size, 1, '5 request paralel dengan key sama wajib menghasilkan tepat 1 dokumen');
    const issue1 = parallelResponses[0].body.data;
    createdIssueIds.push(issue1.id);
    assert.match(issue1.issue_code, /^OUT-\d{8}-/);
    assert.equal(issue1.vehicle_plate, 'B 9988 ABC');
    assert.equal(issue1.item_count, 2);
    assert.equal(issue1.total_qty_base, 17);

    // Payload mismatch pada key yang sama -> 422
    const mismatchRes = await httpRequest(
      baseUrl,
      'POST',
      '/goods-issues',
      gudangToken,
      { ...createPayload, recipient_name: 'Berbeda' },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(mismatchRes.status, 422);

    // Cek stok aktual di DB & movement_type = SALE_DEDUCT
    const stocksAfter = await query(
      'SELECT id, current_stock FROM product_variants WHERE id = ANY($1::uuid[])',
      [[varA.id, varB.id]]
    );
    const stockMap = new Map(stocksAfter.rows.map((r: any) => [r.id, Number(r.current_stock)]));
    assert.equal(stockMap.get(varA.id), 38);
    assert.equal(stockMap.get(varB.id), 25);

    const movRes = await query(
      `SELECT movement_type, quantity_change FROM stock_movements WHERE variant_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [varA.id]
    );
    assert.equal(movRes.rows[0].movement_type, 'SALE_DEDUCT');
    assert.equal(Number(movRes.rows[0].quantity_change), -12);
    console.log('   ✅ Multi-item, konversi multi-satuan, 5x idempotency, & SALE_DEDUCT lulus.');

    // 4. Uji INTERNAL_USE -> movement_type = GOODS_ISSUE_INTERNAL (tidak mengotori velocity penjualan!)
    console.log('4. Menguji INTERNAL_USE (GOODS_ISSUE_INTERNAL), lookup by code, & Delta Sync...');
    const internalRes = await httpRequest(baseUrl, 'POST', '/goods-issues', gudangToken, {
      issue_type: 'INTERNAL_USE',
      notes: 'Perbaikan lantai gudang',
      items: [{ variant_id: varB.id, unit_name: 'Sak', qty_input: 2 }], // 25 -> 23
    });
    assert.equal(internalRes.status, 201);
    const issue2 = internalRes.body.data;
    createdIssueIds.push(issue2.id);

    const internalMov = await query(
      `SELECT movement_type, quantity_change FROM stock_movements WHERE variant_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [varB.id]
    );
    assert.equal(internalMov.rows[0].movement_type, 'GOODS_ISSUE_INTERNAL');
    assert.equal(Number(internalMov.rows[0].quantity_change), -2);

    // Lookup by issue_code (OUT-...)
    const byCodeRes = await httpRequest(
      baseUrl,
      'GET',
      `/goods-issues/${encodeURIComponent(issue1.issue_code)}`,
      gudangToken
    );
    assert.equal(byCodeRes.status, 200);
    assert.equal(byCodeRes.body.data.id, issue1.id);

    // Verifikasi perubahan stok ikut terbaca Delta Sync Issue #20
    const deltaRes = await httpRequest(
      baseUrl,
      'GET',
      `/catalog/sync?updated_since=${encodeURIComponent(beforeSyncTime)}`,
      gudangToken
    );
    assert.equal(deltaRes.status, 200);
    assert.ok(deltaRes.body.data.products.some((p: any) => p.id === prodA.id));
    console.log('   ✅ INTERNAL_USE, lookup by issue_code, & kompatibilitas Delta Sync lulus.');

    // 5. Uji Void atomik + pengembalian stok + tolak void ganda + KPI summary
    console.log('5. Menguji POST /goods-issues/:id/void & KPI summary...');
    const voidRes = await httpRequest(
      baseUrl,
      'POST',
      `/goods-issues/${issue1.id}/void`,
      gudangToken,
      { void_reason: 'Salah input nomor nota manual' },
      { 'Idempotency-Key': `issue22-void-${suffix}` }
    );
    assert.equal(voidRes.status, 200);
    assert.equal(voidRes.body.data.status, 'VOIDED');

    // Stok varA kembali 38 + 12 = 50, varB kembali 23 + 5 = 28
    const stocksAfterVoid = await query(
      'SELECT id, current_stock FROM product_variants WHERE id = ANY($1::uuid[])',
      [[varA.id, varB.id]]
    );
    const voidMap = new Map(stocksAfterVoid.rows.map((r: any) => [r.id, Number(r.current_stock)]));
    assert.equal(voidMap.get(varA.id), 50);
    assert.equal(voidMap.get(varB.id), 28);

    const voidMov = await query(
      `SELECT movement_type, quantity_change FROM stock_movements WHERE variant_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [varA.id]
    );
    assert.equal(voidMov.rows[0].movement_type, 'GOODS_ISSUE_VOID');
    assert.equal(Number(voidMov.rows[0].quantity_change), 12);

    // Void kedua dengan key baru -> 400 ALREADY_VOIDED
    const doubleVoid = await httpRequest(
      baseUrl,
      'POST',
      `/goods-issues/${issue1.id}/void`,
      gudangToken,
      { void_reason: 'Coba void ulang' },
      { 'Idempotency-Key': `issue22-void2-${suffix}` }
    );
    assert.equal(doubleVoid.status, 400);
    assert.equal(doubleVoid.body.code, 'ALREADY_VOIDED');

    const summaryRes = await httpRequest(baseUrl, 'GET', '/goods-issues/summary', gudangToken);
    assert.equal(summaryRes.status, 200);
    assert.ok(summaryRes.body.data.today_count >= 1);
    assert.ok(summaryRes.body.data.voided_count >= 1);
    console.log('   ✅ Void atomik, pengembalian stok, GOODS_ISSUE_VOID, & summary lulus.');

    console.log('\n🎉 SEMUA PENGUJIAN BACKEND ISSUE #22 LULUS 100%!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const iid of createdIssueIds) {
      await query('DELETE FROM goods_issues WHERE id = $1', [iid]).catch(() => {});
    }
    for (const pid of createdProductIds) {
      await query('DELETE FROM products WHERE id = $1', [pid]).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await query('DELETE FROM idempotency_keys WHERE user_id = $1', [uid]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [uid]).catch(() => {});
    }
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian Issue #22 GAGAL:', err);
  process.exit(1);
});

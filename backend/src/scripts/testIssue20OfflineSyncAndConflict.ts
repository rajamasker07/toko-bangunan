import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { VariantService } from '../services/variantService.js';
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
): Promise<{ status: number; body: any }> {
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
  return { status: response.status, body: json };
}

async function runTests() {
  console.log(
    '🧪 Memulai pengujian Issue #20 (Delta Sync Katalog, Tombstones & Validasi Optimistik expected_previous_stock)...\n'
  );

  await initializeDatabase();

  // 1. Verifikasi tabel catalog_tombstones, trigger, & index updated_at
  console.log('1. Memverifikasi skema catalog_tombstones, trigger DELETE, & index updated_at...');
  const tableRes = await query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'catalog_tombstones'`
  );
  assert.equal(tableRes.rows.length, 1, 'Tabel catalog_tombstones wajib tersedia');

  const trigRes = await query(
    `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN (
       'trg_products_catalog_tombstone',
       'trg_product_variants_catalog_tombstone'
     )`
  );
  assert.equal(trigRes.rows.length, 2, 'Trigger tombstone products & product_variants wajib aktif');
  console.log('   ✅ Tabel catalog_tombstones & trigger PostgreSQL terverifikasi.');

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
  const createdOpnameIds: string[] = [];

  try {
    // Buat akun admin & gudang sementara
    const suffix = Date.now().toString().slice(-6);
    const pwdHash = await hashPassword('TestIssue20#123');
    const adminId = generateUUIDv7();
    const gudangId = generateUUIDv7();
    createdUserIds.push(adminId, gudangId);

    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, 'Admin Uji Sync', $3, 'admin', TRUE, 1),
              ($4, $5, 'Gudang Uji Sync', $3, 'gudang', TRUE, 1)`,
      [adminId, `admin_sync_${suffix}`, pwdHash, gudangId, `gudang_sync_${suffix}`]
    );

    const adminSessionId = generateUUIDv7();
    const gudangSessionId = generateUUIDv7();
    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day'),
              ($4, $5, $6, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [
        adminSessionId,
        adminId,
        `dummy-refresh-i20-admin-${suffix}`,
        gudangSessionId,
        gudangId,
        `dummy-refresh-i20-gudang-${suffix}`,
      ]
    );

    const { token: adminToken } = signAccessToken({
      sub: adminId,
      sid: adminSessionId,
      role: 'admin',
      tv: 1,
    });
    const { token: gudangToken } = signAccessToken({
      sub: gudangId,
      sid: gudangSessionId,
      role: 'gudang',
      tv: 1,
    });

    // Buat 2 produk uji dengan varian & satuan
    const prodA = await ProductService.createProduct(
      {
        name: `Semen Uji Offline A ${suffix}`,
        sku: `OFF-A-${suffix}`,
        barcode: `8992001${suffix}`,
        has_variants: true,
        variants: [
          {
            variant_name: '40 Kg',
            sku: `OFF-A40-${suffix}`,
            barcode: `8992002${suffix}`,
            initial_stock: 100,
            min_stock: 10,
            units: [{ unit_name: 'Sak', conversion_factor: 1, is_base_unit: true, buy_price: 52000, sell_price: 62000 }],
          },
          {
            variant_name: '50 Kg',
            sku: `OFF-A50-${suffix}`,
            barcode: `8992003${suffix}`,
            initial_stock: 40,
            min_stock: 5,
            units: [{ unit_name: 'Sak', conversion_factor: 1, is_base_unit: true, buy_price: 64000, sell_price: 75000 }],
          },
        ],
      },
      { userId: adminId, createdBy: 'Admin Uji Sync', allowBuyPrice: true }
    );
    const prodB = await ProductService.createProduct(
      {
        name: `Cat Uji Offline B ${suffix}`,
        sku: `OFF-B-${suffix}`,
        has_variants: false,
        initial_stock: 25,
        min_stock: 5,
        units: [{ unit_name: 'Kaleng', conversion_factor: 1, is_base_unit: true, buy_price: 80000, sell_price: 98000 }],
      },
      { userId: adminId, createdBy: 'Admin Uji Sync', allowBuyPrice: true }
    );

    assert(prodA && prodB, 'Produk uji harus berhasil dibuat');
    createdProductIds.push(prodA.id, prodB.id);
    const varA1 = prodA.variants[0];
    const varA2 = prodA.variants[1];

    // 2. Uji Full Sync + Cursor Pagination + Redaksi buy_price untuk role gudang
    console.log('2. Menguji GET /api/v1/catalog/sync (Full Sync + Cursor + Redaksi buy_price)...');
    const fullPage1 = await httpRequest(
      baseUrl,
      'GET',
      '/catalog/sync?limit=1&include_masters=true',
      gudangToken
    );
    assert.equal(fullPage1.status, 200);
    assert.equal(fullPage1.body.data.sync_mode, 'full');
    assert.equal(fullPage1.body.data.products.length, 1);
    assert.equal(fullPage1.body.data.has_more, true);
    assert.ok(fullPage1.body.data.next_cursor, 'next_cursor wajib terisi saat has_more=true');
    assert.ok(Array.isArray(fullPage1.body.data.categories), 'categories tree wajib disertakan');
    assert.ok(Array.isArray(fullPage1.body.data.brands), 'brands master wajib disertakan');

    // Ambil seluruh halaman dengan limit besar untuk cek sensor buy_price
    const fullGudang = await httpRequest(baseUrl, 'GET', '/catalog/sync?limit=500', gudangToken);
    assert.equal(fullGudang.status, 200);
    const mirroredA = fullGudang.body.data.products.find((p: any) => p.id === prodA.id);
    assert.ok(mirroredA, 'Produk uji A wajib hadir di full sync');
    assert.equal(
      mirroredA.variants[0].units[0].buy_price,
      null,
      'buy_price wajib disensor (null) untuk role gudang di endpoint delta sync'
    );

    const fullAdmin = await httpRequest(baseUrl, 'GET', '/catalog/sync?limit=500', adminToken);
    const mirroredAAdmin = fullAdmin.body.data.products.find((p: any) => p.id === prodA.id);
    assert.equal(
      Number(mirroredAAdmin.variants[0].units[0].buy_price),
      52000,
      'buy_price wajib terlihat untuk role admin'
    );
    const baselineServerTime: string = fullGudang.body.data.server_time;
    console.log('   ✅ Full sync, keyset cursor pagination, masters, & RBAC redaction lulus.');

    // 3. Uji Delta Sync (?updated_since=) + Tombstones setelah mutasi stok & hard-delete
    console.log('3. Menguji Delta Sync (?updated_since=) + Tombstones (delete varian & produk)...');
    // Tunggu 50ms agar timestamp PostgreSQL pasti lebih baru dari baselineServerTime
    await new Promise((r) => setTimeout(r, 60));

    // Mutasi stok pada varA1 (+10)
    const restockRes = await httpRequest(
      baseUrl,
      'POST',
      '/stock/adjust',
      gudangToken,
      {
        variant_id: varA1.id,
        adjustment_mode: 'ADD',
        amount: 10,
        movement_type: 'PURCHASE_RESTOCK',
        notes: 'Restock uji delta sync',
      },
      { 'Idempotency-Key': `issue20-restock-${suffix}` }
    );
    assert.equal(restockRes.status, 200);
    assert.equal(restockRes.body.data.current_stock, 110);

    // Hapus varA2 & prodB untuk memicu trigger catalog_tombstones
    await VariantService.deleteVariant(varA2.id);
    await ProductService.deleteProduct(prodB.id);

    const deltaRes = await httpRequest(
      baseUrl,
      'GET',
      `/catalog/sync?updated_since=${encodeURIComponent(baselineServerTime)}`,
      gudangToken
    );
    assert.equal(deltaRes.status, 200);
    assert.equal(deltaRes.body.data.sync_mode, 'delta');
    assert.ok(
      deltaRes.body.data.products.some((p: any) => p.id === prodA.id),
      'prodA yang stoknya berubah wajib muncul di delta sync'
    );
    assert.ok(
      deltaRes.body.data.deleted_variant_ids.includes(varA2.id),
      'deleted_variant_ids wajib memuat varA2 dari catalog_tombstones'
    );
    assert.ok(
      deltaRes.body.data.deleted_product_ids.includes(prodB.id),
      'deleted_product_ids wajib memuat prodB dari catalog_tombstones'
    );

    // Uji juga GET /products?updated_since= valid & invalid
    const prodSinceValid = await httpRequest(
      baseUrl,
      'GET',
      `/products?updated_since=${encodeURIComponent(baselineServerTime)}`,
      gudangToken
    );
    assert.equal(prodSinceValid.status, 200);
    assert.ok(prodSinceValid.body.data.some((p: any) => p.id === prodA.id));

    const prodSinceInvalid = await httpRequest(
      baseUrl,
      'GET',
      '/products?updated_since=bukan-tanggal',
      gudangToken
    );
    assert.equal(prodSinceInvalid.status, 400);
    assert.equal(prodSinceInvalid.body.code, 'INVALID_UPDATED_SINCE');
    console.log('   ✅ Delta sync, tombstones delete, & validasi ?updated_since= lulus.');

    // 4. Uji Validasi Optimistik expected_previous_stock pada POST /stock/adjust
    console.log('4. Menguji validasi optimistik expected_previous_stock (200 OK & 409 CONFLICT)...');
    // 4a. Cocok (expected = 110 -> SET 108)
    const okOpname = await httpRequest(
      baseUrl,
      'POST',
      '/stock/adjust',
      gudangToken,
      {
        variant_id: varA1.id,
        adjustment_mode: 'SET',
        amount: 108,
        movement_type: 'STOCK_OPNAME',
        notes: 'Opname offline cocok',
        expected_previous_stock: 110,
      },
      { 'Idempotency-Key': `issue20-opname-ok-${suffix}` }
    );
    assert.equal(okOpname.status, 200);
    assert.equal(okOpname.body.data.current_stock, 108);

    // 4b. Simulasi kasir menjual -8 Sak di server (stok server 108 -> 100)
    const saleRes = await httpRequest(
      baseUrl,
      'POST',
      '/stock/adjust',
      adminToken,
      {
        variant_id: varA1.id,
        adjustment_mode: 'SUBTRACT',
        amount: 8,
        movement_type: 'SALE_DEDUCT',
        reference_no: `POS-${suffix}`,
        notes: 'Penjualan kasir saat HP gudang offline',
      },
      { 'Idempotency-Key': `issue20-sale-${suffix}` }
    );
    assert.equal(saleRes.status, 200);
    assert.equal(saleRes.body.data.current_stock, 100);

    // 4c. HP gudang yang masih memegang snapshot lama (108) mencoba sync opname -> 105 (selisih -3)
    const conflictRes = await httpRequest(
      baseUrl,
      'POST',
      '/stock/adjust',
      gudangToken,
      {
        variant_id: varA1.id,
        adjustment_mode: 'SET',
        amount: 105,
        movement_type: 'STOCK_OPNAME',
        notes: 'Opname offline rak beton',
        expected_previous_stock: 108,
      },
      { 'Idempotency-Key': `issue20-opname-stale-${suffix}` }
    );
    assert.equal(conflictRes.status, 409, 'Wajib mengembalikan 409 saat expected_previous_stock basi');
    assert.equal(conflictRes.body.code, 'STOCK_OPNAME_CONFLICT');
    assert.equal(conflictRes.body.details.expected_previous_stock, 108);
    assert.equal(conflictRes.body.details.server_current_stock, 100);
    assert.equal(conflictRes.body.details.offline_delta, -3);
    assert.equal(conflictRes.body.details.suggested_delta_rebased_stock, 97);
    assert.ok(
      Array.isArray(conflictRes.body.details.recent_movements) &&
        conflictRes.body.details.recent_movements.length >= 1,
      'recent_movements wajib disertakan agar staf tahu penyebab perubahan di server'
    );
    assert.equal(conflictRes.body.details.recent_movements[0].movement_type, 'SALE_DEDUCT');

    // Pastikan stok di DB TIDAK tertimpa (masih 100!)
    const afterConflictStock = await query(
      'SELECT current_stock FROM product_variants WHERE id = $1',
      [varA1.id]
    );
    assert.equal(Number(afterConflictStock.rows[0].current_stock), 100);

    // 4d. Resolusi konflik dengan rebase selisih (97) & expected_previous_stock terbaru (100) -> 200 OK
    const resolvedRes = await httpRequest(
      baseUrl,
      'POST',
      '/stock/adjust',
      gudangToken,
      {
        variant_id: varA1.id,
        adjustment_mode: 'SET',
        amount: 97,
        movement_type: 'STOCK_OPNAME',
        notes: 'Opname offline [Resolusi Konflik: Rebase -3 ke server 100 -> 97]',
        expected_previous_stock: 100,
      },
      { 'Idempotency-Key': `issue20-opname-resolved-${suffix}` }
    );
    assert.equal(resolvedRes.status, 200);
    assert.equal(resolvedRes.body.data.current_stock, 97);
    console.log('   ✅ Validasi optimistik POST /stock/adjust (409 + recent_movements + resolusi) lulus.');

    // 5. Uji Validasi Optimistik pada Sesi Stock Opname Terstruktur
    console.log('5. Menguji validasi optimistik pada Sesi Stock Opname (record item & submit)...');
    const createSessionRes = await httpRequest(baseUrl, 'POST', '/stock-opnames', adminToken, {
      title: `Sesi Uji Offline ${suffix}`,
      scope_type: 'CUSTOM',
      variant_ids: [varA1.id],
      is_blind_count: false,
    });
    assert.equal(createSessionRes.status, 201);
    const sessionId = createSessionRes.body.data.id;
    createdOpnameIds.push(sessionId);

    // 5a. Record item dengan expected_previous_stock basi (90 padahal server 97) -> 409
    const staleRecordRes = await httpRequest(
      baseUrl,
      'PUT',
      `/stock-opnames/${sessionId}/items/${varA1.id}`,
      gudangToken,
      {
        counted_qty_base: 95,
        expected_previous_stock: 90,
      }
    );
    assert.equal(staleRecordRes.status, 409);
    assert.equal(staleRecordRes.body.code, 'STOCK_OPNAME_CONFLICT');
    assert.equal(staleRecordRes.body.details.server_current_stock, 97);

    // 5b. Record item dengan expected cocok (97) -> 200
    const okRecordRes = await httpRequest(
      baseUrl,
      'PUT',
      `/stock-opnames/${sessionId}/items/${varA1.id}`,
      gudangToken,
      {
        counted_qty_base: 96,
        expected_previous_stock: 97,
      }
    );
    assert.equal(okRecordRes.status, 200);

    // 5c. Kasir menjual -2 lagi sebelum sesi disubmit (97 -> 95), lalu submit enforce_expected_stock=true -> 409
    const sale2 = await httpRequest(
      baseUrl,
      'POST',
      '/stock/adjust',
      adminToken,
      {
        variant_id: varA1.id,
        adjustment_mode: 'SUBTRACT',
        amount: 2,
        movement_type: 'SALE_DEDUCT',
        notes: 'Penjualan kasir sebelum batch commit sesi opname',
      },
      { 'Idempotency-Key': `issue20-sale2-${suffix}` }
    );
    assert.equal(sale2.status, 200);
    assert.equal(sale2.body.data.current_stock, 95);

    const conflictSubmit = await httpRequest(
      baseUrl,
      'POST',
      `/stock-opnames/${sessionId}/submit`,
      adminToken,
      {
        allow_uncounted: false,
        enforce_expected_stock: true,
        expected_stocks: { [varA1.id]: 97 },
      },
      { 'Idempotency-Key': `issue20-submit-stale-${suffix}` }
    );
    assert.equal(conflictSubmit.status, 409);
    assert.equal(conflictSubmit.body.code, 'STOCK_OPNAME_CONFLICT');
    assert.equal(conflictSubmit.body.details.conflict_type, 'OPNAME_SESSION_STOCK_CONFLICT');
    assert.equal(conflictSubmit.body.details.conflicts.length, 1);
    assert.equal(conflictSubmit.body.details.conflicts[0].server_current_stock, 95);
    console.log('   ✅ Validasi optimistik sesi stock opname (record & batch submit) lulus.');

    console.log('\n🎉 SEMUA PENGUJIAN BACKEND ISSUE #20 LULUS 100%!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const sid of createdOpnameIds) {
      await query('DELETE FROM stock_opname_sessions WHERE id = $1', [sid]).catch(() => {});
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
  console.error('\n❌ Pengujian Issue #20 GAGAL:', err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { SupplierService } from '../services/supplierService.js';
import { signAccessToken } from '../utils/jwt.js';
import { hashPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';

async function httpJson(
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
  console.log(
    '🧪 Memulai pengujian E2E Issue #24 (Web Monitoring Goods Receipts & Approval Stock Opname)...\n'
  );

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
  const createdReceiptIds: string[] = [];
  const createdSessionIds: string[] = [];
  let createdSupplierId: string | null = null;

  try {
    const suffix = Date.now().toString().slice(-6);
    const pwdHash = await hashPassword('TestIssue24#123');
    const adminId = generateUUIDv7();
    const gudangId = generateUUIDv7();
    const adminSessId = generateUUIDv7();
    const gudangSessId = generateUUIDv7();
    createdUserIds.push(adminId, gudangId);

    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, 'Admin Web Issue24', $3, 'admin', TRUE, 1),
              ($4, $5, 'Gudang Mobile Issue24', $3, 'gudang', TRUE, 1)`,
      [adminId, `admin_i24_${suffix}`, pwdHash, gudangId, `gudang_i24_${suffix}`]
    );

    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day'),
              ($4, $5, $6, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [adminSessId, adminId, `ref-i24-a-${suffix}`, gudangSessId, gudangId, `ref-i24-g-${suffix}`]
    );

    const { token: adminToken } = signAccessToken({
      sub: adminId,
      role: 'admin',
      sid: adminSessId,
      tv: 1,
    });
    const { token: gudangToken } = signAccessToken({
      sub: gudangId,
      role: 'gudang',
      sid: gudangSessId,
      tv: 1,
    });

    const supplier = await SupplierService.create({
      name: `PT Supplier Monitor ${suffix}`,
      phone: '081299990000',
      city: 'Bandung',
    });
    createdSupplierId = supplier.id;
    await SupplierService.createSales(supplier.id, {
      name: `Andi Sales ${suffix}`,
      phones: [{ number: '0813-2222-3333', label: 'WhatsApp', is_primary: true }],
      is_active: true,
    });

    const product = await ProductService.createProduct(
      {
        name: `Semen Uji Monitor Web ${suffix}`,
        sku: `SMN-I24-${suffix}`,
        supplier_id: supplier.id,
        has_variants: false,
        initial_stock: 20,
        min_stock: 5,
        units: [
          {
            unit_name: 'Sak',
            conversion_factor: 1,
            is_base_unit: true,
            buy_price: 50000,
            sell_price: 65000,
          },
        ],
      },
      { userId: adminId, createdBy: 'Admin Web Issue24', allowBuyPrice: true }
    );
    assert(product, 'Produk uji wajib berhasil dibuat');
    createdProductIds.push(product.id);
    const variant = product.variants[0];

    // =========================================================================
    // BAGIAN 1: MONITORING BARANG MASUK (GOODS RECEIPTS)
    // =========================================================================
    const createGrRes = await httpJson(
      baseUrl,
      'POST',
      '/goods-receipts',
      gudangToken,
      {
        supplier_id: supplier.id,
        delivery_note_no: `SJ-I24-${suffix}`,
        driver_name: 'Pak Joko',
        vehicle_plate: 'D 1234 XY',
        items: [{ variant_id: variant.id, unit_name: 'Sak', conversion_factor: 1, qty_expected_unit: 20 }],
      },
      { 'Idempotency-Key': `gr-create-i24-${suffix}` }
    );
    assert.equal(createGrRes.status, 201);
    const gr1 = createGrRes.body.data;
    createdReceiptIds.push(gr1.id);
    assert.equal(gr1.status, 'PENDING');

    // Terima sebagian: 12 bagus + 3 ditolak rusak
    const receiveRes = await httpJson(
      baseUrl,
      'POST',
      `/goods-receipts/${gr1.id}/receive`,
      gudangToken,
      {
        items: [
          {
            item_id: gr1.items[0].id,
            qty_received_base: 12,
            qty_rejected_base: 3,
            rejection_reason: 'Sak robek dan basah',
          },
        ],
        notes: 'Bongkar tahap 1',
      },
      { 'Idempotency-Key': `gr-rcv-i24-${suffix}` }
    );
    assert.equal(receiveRes.status, 200);
    assert.equal(receiveRes.body.data.status, 'PARTIAL');

    // Web Admin memantau list dengan filter hasRejection=true & supplierId
    const listGrRes = await httpJson(
      baseUrl,
      'GET',
      `/goods-receipts?supplierId=${supplier.id}&hasRejection=true`,
      adminToken
    );
    assert.equal(listGrRes.status, 200);
    assert.equal(listGrRes.body.data.items.length, 1);
    assert.equal(listGrRes.body.data.items[0].id, gr1.id);

    // Detail untuk Admin vs Gudang (verifikasi sensor buy_price pada units + keberadaan events & active_sales)
    const detailAdminRes = await httpJson(baseUrl, 'GET', `/goods-receipts/${gr1.id}`, adminToken);
    assert.equal(detailAdminRes.status, 200);
    assert.equal(detailAdminRes.body.data.events.length, 1);
    assert.equal(detailAdminRes.body.data.active_sales.length, 1);
    assert.equal(Number(detailAdminRes.body.data.items[0].units[0].buy_price), 50000);

    const detailGudangRes = await httpJson(baseUrl, 'GET', `/goods-receipts/${gr1.id}`, gudangToken);
    assert.equal(detailGudangRes.status, 200);
    assert.equal(detailGudangRes.body.data.items[0].units[0].buy_price, null);

    // Cancel pada PARTIAL yang sudah punya stok masuk harus ditolak
    const cancelFailRes = await httpJson(
      baseUrl,
      'POST',
      `/goods-receipts/${gr1.id}/cancel`,
      adminToken,
      { reason: 'Coba batal padahal sudah ada stok masuk' }
    );
    assert.equal(cancelFailRes.status, 400);

    // Tutup Parsial dari Web Admin -> status CLOSED_PARTIAL
    const closePartialRes = await httpJson(
      baseUrl,
      'POST',
      `/goods-receipts/${gr1.id}/close-partial`,
      adminToken,
      { notes: 'Sisa 5 sak tidak dikirim, nota disesuaikan.' }
    );
    assert.equal(closePartialRes.status, 200);
    assert.equal(closePartialRes.body.data.status, 'CLOSED_PARTIAL');

    // Dokumen PENDING tanpa stok masuk bisa dibatalkan dari Web Admin
    const createGr2Res = await httpJson(baseUrl, 'POST', '/goods-receipts', adminToken, {
      supplier_id: supplier.id,
      delivery_note_no: `SJ-CANCEL-${suffix}`,
      items: [{ variant_id: variant.id, unit_name: 'Sak', conversion_factor: 1, qty_expected_unit: 5 }],
    });
    assert.equal(createGr2Res.status, 201);
    const gr2 = createGr2Res.body.data;
    createdReceiptIds.push(gr2.id);

    const cancelOkRes = await httpJson(
      baseUrl,
      'POST',
      `/goods-receipts/${gr2.id}/cancel`,
      adminToken,
      { reason: 'Truk batal berangkat' }
    );
    assert.equal(cancelOkRes.status, 200);
    assert.equal(cancelOkRes.body.data.status, 'CANCELLED');
    console.log('✅ Test 1 lulus: Monitoring Goods Receipts, filter penolakan, sensor HPP, tutup parsial & batal.');

    // =========================================================================
    // BAGIAN 2: STOCK OPNAME & APPROVAL DI DASHBOARD WEB
    // =========================================================================
    // Stok live varian sekarang = 20 + 12 = 32 Sak
    const createOpnRes = await httpJson(baseUrl, 'POST', '/stock-opnames', gudangToken, {
      title: `Opname Web Approval ${suffix}`,
      scope_type: 'CUSTOM',
      variant_ids: [variant.id],
      is_blind_count: true,
    });
    assert.equal(createOpnRes.status, 201);
    const sess = createOpnRes.body.data;
    createdSessionIds.push(sess.id);

    // Gudang hitung fisik = 15 (selisih -17, melebihi ambang 10)
    const count1Res = await httpJson(
      baseUrl,
      'PUT',
      `/stock-opnames/${sess.id}/items/${variant.id}`,
      gudangToken,
      { counted_qty_base: 15, location_note: 'Rak A1' }
    );
    assert.equal(count1Res.status, 200);
    assert.equal(count1Res.body.data.is_blind_masked, true);

    const submit1Res = await httpJson(
      baseUrl,
      'POST',
      `/stock-opnames/${sess.id}/submit`,
      gudangToken,
      { submit_notes: 'Hasil hitung fisik tahap 1' }
    );
    assert.equal(submit1Res.status, 200);
    assert.equal(submit1Res.body.data.status, 'PENDING_APPROVAL');

    // Summary & Detail RBAC: Admin melihat dampak modal -850.000, Gudang disensor null
    const sumAdminRes = await httpJson(baseUrl, 'GET', '/stock-opnames/summary', adminToken);
    assert.equal(sumAdminRes.status, 200);
    assert.equal(sumAdminRes.body.data.can_approve, true);
    assert(sumAdminRes.body.data.pending_approval_count >= 1);

    const opnDetailAdmin = await httpJson(baseUrl, 'GET', `/stock-opnames/${sess.id}`, adminToken);
    assert.equal(opnDetailAdmin.status, 200);
    assert.equal(opnDetailAdmin.body.data.can_approve, true);
    assert.equal(opnDetailAdmin.body.data.estimated_net_variance_buy_value, -850000);

    const opnDetailGudang = await httpJson(baseUrl, 'GET', `/stock-opnames/${sess.id}`, gudangToken);
    assert.equal(opnDetailGudang.status, 200);
    assert.equal(opnDetailGudang.body.data.can_approve, false);
    assert.equal(opnDetailGudang.body.data.estimated_net_variance_buy_value, null);
    assert.equal(opnDetailGudang.body.data.items[0].base_buy_price, null);

    // Gudang dilarang approve
    const gudangApproveFail = await httpJson(
      baseUrl,
      'POST',
      `/stock-opnames/${sess.id}/approve`,
      gudangToken,
      {}
    );
    assert.equal(gudangApproveFail.status, 403);

    // Admin tolak & minta hitung ulang (reopen: true) -> kembali IN_PROGRESS
    const rejectReopenRes = await httpJson(
      baseUrl,
      'POST',
      `/stock-opnames/${sess.id}/reject`,
      adminToken,
      { review_notes: 'Tolong cek ulang tumpukan di gudang belakang', reopen: true }
    );
    assert.equal(rejectReopenRes.status, 200);
    assert.equal(rejectReopenRes.body.data.status, 'IN_PROGRESS');
    assert.equal(
      rejectReopenRes.body.data.review_notes,
      'Tolong cek ulang tumpukan di gudang belakang'
    );

    // Gudang hitung ulang menjadi 20 (selisih -12) lalu submit ulang
    const count2Res = await httpJson(
      baseUrl,
      'PUT',
      `/stock-opnames/${sess.id}/items/${variant.id}`,
      gudangToken,
      { counted_qty_base: 20, notes: 'Ketemu 5 sak di belakang' }
    );
    assert.equal(count2Res.status, 200);

    const submit2Res = await httpJson(
      baseUrl,
      'POST',
      `/stock-opnames/${sess.id}/submit`,
      gudangToken,
      { submit_notes: 'Sudah dihitung ulang' }
    );
    assert.equal(submit2Res.status, 200);
    assert.equal(submit2Res.body.data.status, 'PENDING_APPROVAL');

    // Admin Approve dengan Idempotency-Key -> COMPLETED & stok fisik ter-commit ke 20
    const approveKey = `web-opn-approve-i24-${suffix}`;
    const approveRes = await httpJson(
      baseUrl,
      'POST',
      `/stock-opnames/${sess.id}/approve`,
      adminToken,
      { review_notes: 'Selisih -12 disetujui' },
      { 'Idempotency-Key': approveKey }
    );
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.body.data.status, 'COMPLETED');
    assert.equal(approveRes.body.data.items[0].committed_previous_stock, 32);
    assert.equal(approveRes.body.data.items[0].committed_new_stock, 20);

    // Replay dengan Idempotency-Key sama tidak menduplikasi mutasi
    const approveReplay = await httpJson(
      baseUrl,
      'POST',
      `/stock-opnames/${sess.id}/approve`,
      adminToken,
      { review_notes: 'Selisih -12 disetujui' },
      { 'Idempotency-Key': approveKey }
    );
    assert.equal(approveReplay.status, 200);
    assert.equal(approveReplay.headers.get('x-idempotent-replayed'), 'true');

    const stockCheck = await query('SELECT current_stock FROM product_variants WHERE id = $1', [
      variant.id,
    ]);
    assert.equal(Number(stockCheck.rows[0].current_stock), 20);

    console.log(
      '✅ Test 2 lulus: Stock Opname review, sensor nilai modal RBAC, reject/reopen, & idempotent approve commit stok.'
    );
    console.log('\n🎉 Semua pengujian E2E Issue #24 LULUS 100%!');
  } finally {
    for (const sid of createdSessionIds) {
      await query('DELETE FROM stock_opname_sessions WHERE id = $1', [sid]).catch(() => {});
    }
    for (const rid of createdReceiptIds) {
      await query('DELETE FROM goods_receipts WHERE id = $1', [rid]).catch(() => {});
    }
    for (const pid of createdProductIds) {
      await query('DELETE FROM stock_movements WHERE product_id = $1', [pid]).catch(() => {});
      await query('DELETE FROM products WHERE id = $1', [pid]).catch(() => {});
    }
    if (createdSupplierId) {
      await query('DELETE FROM suppliers WHERE id = $1', [createdSupplierId]).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await query('DELETE FROM idempotency_keys WHERE user_id = $1', [uid]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [uid]).catch(() => {});
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('❌ Test Issue #24 GAGAL:', err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import http from 'node:http';
import ExcelJS from 'exceljs';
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
  body?: unknown
): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json();
  return { status: response.status, body: json, headers: response.headers };
}

async function httpBuffer(
  baseUrl: string,
  reqPath: string,
  token: string
): Promise<{ status: number; buffer: Buffer; headers: Headers }> {
  const response = await fetch(`${baseUrl}${reqPath}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  const arr = await response.arrayBuffer();
  return { status: response.status, buffer: Buffer.from(arr), headers: response.headers };
}

async function runTests() {
  console.log(
    '🧪 Memulai pengujian E2E Issue #23 (Pusat Stok Kosong/Kritis, Velocity, Dead Stock & RBAC Export)...\n'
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
  const createdIssueIds: string[] = [];
  let createdSupplierId: string | null = null;

  try {
    const suffix = Date.now().toString().slice(-6);
    const pwdHash = await hashPassword('TestIssue23#123');
    const ownerId = generateUUIDv7();
    const gudangId = generateUUIDv7();
    const ownerSessId = generateUUIDv7();
    const gudangSessId = generateUUIDv7();
    createdUserIds.push(ownerId, gudangId);

    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, 'Owner Issue23', $3, 'owner', TRUE, 1),
              ($4, $5, 'Gudang Issue23', $3, 'gudang', TRUE, 1)`,
      [ownerId, `owner_i23_${suffix}`, pwdHash, gudangId, `gudang_i23_${suffix}`]
    );

    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day'),
              ($4, $5, $6, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [ownerSessId, ownerId, `ref-i23-o-${suffix}`, gudangSessId, gudangId, `ref-i23-g-${suffix}`]
    );

    const { token: ownerToken } = signAccessToken({
      sub: ownerId,
      role: 'owner',
      sid: ownerSessId,
      tv: 1,
    });
    const { token: gudangToken } = signAccessToken({
      sub: gudangId,
      role: 'gudang',
      sid: gudangSessId,
      tv: 1,
    });

    // 1. Buat Supplier & Sales aktif
    const supplier = await SupplierService.create({
      name: `PT Supplier Analitik ${suffix}`,
      phone: '081200001111',
      city: 'Surabaya',
    });
    createdSupplierId = supplier.id;
    await SupplierService.createSales(supplier.id, {
      name: `Budi Sales ${suffix}`,
      phones: [{ number: '0812-3456-7890', label: 'WhatsApp', is_primary: true }],
      is_active: true,
    });

    // 2. Buat Produk dengan 4 Varian Uji:
    //    V1: OUT_OF_STOCK (fisik 0, habis 5 hari lalu)
    //    V2: RESERVED_DEPLETED (fisik 15, reserved 15 -> bebas jual 0)
    //    V3: LOW_STOCK + FAST_MOVING (fisik 8, min 10, keluar 60 + 10 voided)
    //    V4: DEAD_STOCK (fisik 20, min 5, hanya ada 5 keluar INTERNAL_USE)
    const product = await ProductService.createProduct(
      {
        name: `Semen Uji Velocity ${suffix}`,
        sku: `SMN-I23-${suffix}`,
        supplier_id: supplier.id,
        has_variants: true,
        variants: [
          {
            variant_name: 'V1 Habis Total',
            sku: `I23-V1-${suffix}`,
            initial_stock: 0,
            min_stock: 10,
            units: [{ unit_name: 'Sak', conversion_factor: 1, buy_price: 50000, sell_price: 65000, is_base_unit: true }],
          },
          {
            variant_name: 'V2 Tertahan Titipan',
            sku: `I23-V2-${suffix}`,
            initial_stock: 15,
            min_stock: 5,
            units: [{ unit_name: 'Sak', conversion_factor: 1, buy_price: 40000, sell_price: 55000, is_base_unit: true }],
          },
          {
            variant_name: 'V3 Cepat Laku Menipis',
            sku: `I23-V3-${suffix}`,
            initial_stock: 8,
            min_stock: 10,
            units: [{ unit_name: 'Sak', conversion_factor: 1, buy_price: 60000, sell_price: 75000, is_base_unit: true }],
          },
          {
            variant_name: 'V4 Dead Stock Internal',
            sku: `I23-V4-${suffix}`,
            initial_stock: 20,
            min_stock: 5,
            units: [{ unit_name: 'Sak', conversion_factor: 1, buy_price: 100000, sell_price: 120000, is_base_unit: true }],
          },
        ],
      },
      { userId: ownerId, createdBy: 'Owner Issue23', allowBuyPrice: true }
    );
    assert(product, 'Produk uji wajib berhasil dibuat');
    createdProductIds.push(product.id);

    const v1 = product.variants!.find((v: any) => v.variant_name === 'V1 Habis Total')!;
    const v2 = product.variants!.find((v: any) => v.variant_name === 'V2 Tertahan Titipan')!;
    const v3 = product.variants!.find((v: any) => v.variant_name === 'V3 Cepat Laku Menipis')!;
    const v4 = product.variants!.find((v: any) => v.variant_name === 'V4 Dead Stock Internal')!;

    // Set created_at varian mundur 30 hari agar effective_period_days = 30
    await query(
      `UPDATE product_variants SET created_at = NOW() - INTERVAL '30 days' WHERE product_id = $1`,
      [product.id]
    );
    // Set V2 reserved_stock = 15 (sehingga available_stock = 0 padahal fisik 15)
    await query(`UPDATE product_variants SET reserved_stock = 15 WHERE id = $1`, [v2.id]);

    // Insert mutasi V1: habis 5 hari lalu (10 -> 0)
    await query(
      `INSERT INTO stock_movements (id, product_id, variant_id, movement_type, quantity_change, previous_stock, current_stock, reference_no, notes, created_at)
       VALUES ($1, $2, $3, 'SALE_DEDUCT', -10, 10, 0, 'INV-V1-01', 'Habis 5 hari lalu', NOW() - INTERVAL '5 days')`,
      [generateUUIDv7(), product.id, v1.id]
    );

    // Insert mutasi V3: 3 transaksi SALE_DEDUCT (total 60) + 1 transaksi SALE_MANUAL 10 yang di-VOID
    await query(
      `INSERT INTO stock_movements (id, product_id, variant_id, movement_type, quantity_change, previous_stock, current_stock, reference_no, notes, created_at)
       VALUES
         ($1, $6, $5, 'SALE_DEDUCT', -20, 68, 48, 'INV-V3-01', 'Jual 1', NOW() - INTERVAL '10 days'),
         ($2, $6, $5, 'SALE_DEDUCT', -25, 48, 23, 'INV-V3-02', 'Jual 2', NOW() - INTERVAL '6 days'),
         ($3, $6, $5, 'SALE_DEDUCT', -15, 23, 8, 'INV-V3-03', 'Jual 3', NOW() - INTERVAL '2 days'),
         ($4, $6, $5, 'RESTOCK_IN', 50, 18, 68, 'PO-V3-01', 'Restock', NOW() - INTERVAL '12 days')`,
      [generateUUIDv7(), generateUUIDv7(), generateUUIDv7(), generateUUIDv7(), v3.id, product.id]
    );

    // Simulasikan Goods Issue SALE_MANUAL 10 unit pada V3 yang dibatalkan (VOID)
    const giId = generateUUIDv7();
    const saleMovId = generateUUIDv7();
    const voidMovId = generateUUIDv7();
    createdIssueIds.push(giId);
    await query(
      `INSERT INTO goods_issues (id, issue_code, issue_type, status, issued_by_name, void_reason, voided_at)
       VALUES ($1, $2, 'SALE_MANUAL', 'VOIDED', 'Owner', 'Salah input', NOW() - INTERVAL '1 day')`,
      [giId, `GI-VOID-I23-${suffix}`]
    );
    await query(
      `INSERT INTO stock_movements (id, product_id, variant_id, movement_type, quantity_change, previous_stock, current_stock, reference_no, notes, created_at)
       VALUES
         ($1, $5, $3, 'SALE_DEDUCT', -10, 18, 8, $4, 'Sale yang dibatalkan', NOW() - INTERVAL '1 day'),
         ($2, $5, $3, 'GOODS_ISSUE_VOID', 10, 8, 18, $4, 'Void sale', NOW() - INTERVAL '1 day')`,
      [saleMovId, voidMovId, v3.id, `GI-VOID-I23-${suffix}`, product.id]
    );
    await query(
      `INSERT INTO goods_issue_items (id, goods_issue_id, product_id, variant_id, unit_name, conversion_factor, qty_input, qty_base, stock_before, stock_after, stock_movement_id, void_stock_movement_id)
       VALUES ($1, $2, $3, $4, 'Sak', 1, 10, 10, 18, 8, $5, $6)`,
      [generateUUIDv7(), giId, product.id, v3.id, saleMovId, voidMovId]
    );

    // Insert mutasi V4: hanya GOODS_ISSUE_INTERNAL 5 unit (bukan penjualan!)
    await query(
      `INSERT INTO stock_movements (id, product_id, variant_id, movement_type, quantity_change, previous_stock, current_stock, reference_no, notes, created_at)
       VALUES ($1, $2, $3, 'GOODS_ISSUE_INTERNAL', -5, 25, 20, 'INT-V4-01', 'Pemakaian renovasi toko', NOW() - INTERVAL '3 days')`,
      [generateUUIDv7(), product.id, v4.id]
    );

    // TEST 1: Pusat Stok Kosong & Kritis (Owner vs Gudang)
    const alertsOwnerRes = await httpJson(
      baseUrl,
      'GET',
      `/inventory-analytics/stock-alerts?supplierId=${supplier.id}&targetCoverDays=14`,
      ownerToken
    );
    assert.equal(alertsOwnerRes.status, 200);
    const alertsOwner = alertsOwnerRes.body.data;
    assert.equal(alertsOwner.summary.out_of_stock_count, 1, 'Harus ada 1 item OUT_OF_STOCK (V1)');
    assert.equal(alertsOwner.summary.reserved_depleted_count, 1, 'Harus ada 1 item RESERVED_DEPLETED (V2)');
    assert.equal(alertsOwner.summary.low_stock_count, 1, 'Harus ada 1 item LOW_STOCK (V3)');
    assert.equal(alertsOwner.summary.total_alerts, 3, 'V4 tidak boleh masuk alert karena stok aman');
    assert.equal(alertsOwner.supplier_groups.length, 1, 'Harus dikelompokkan dalam 1 supplier group');
    assert.equal(alertsOwner.supplier_groups[0].active_sales.length, 1, 'Kontak sales aktif harus terbawa');
    assert(alertsOwner.summary.total_estimated_restock_cost > 0, 'Owner harus menerima estimasi biaya restock');

    const v1Alert = alertsOwner.items.find((i: any) => i.variant_id === v1.id);
    assert.equal(v1Alert.severity, 'OUT_OF_STOCK');
    assert(v1Alert.days_out_of_stock >= 4, `V1 harus kosong >= 4 hari, dapat ${v1Alert.days_out_of_stock}`);

    const alertsGudangRes = await httpJson(
      baseUrl,
      'GET',
      `/inventory-analytics/stock-alerts?supplierId=${supplier.id}`,
      gudangToken
    );
    assert.equal(alertsGudangRes.status, 200);
    assert.equal(alertsGudangRes.body.data.include_buy_price, false);
    assert.equal(
      alertsGudangRes.body.data.summary.total_estimated_restock_cost,
      null,
      'Gudang tidak boleh melihat estimasi modal restock'
    );
    assert.equal(
      alertsGudangRes.body.data.items[0].base_buy_price,
      null,
      'Gudang tidak boleh melihat base_buy_price'
    );
    console.log('✅ Test 1 lulus: Pusat Stok Kosong/Kritis, pengelompokan Supplier/Sales & redaksi RBAC.');

    // TEST 2: Analisa Velocity & Dead Stock (void deduction & non-sale exclusion)
    const velOwnerRes = await httpJson(
      baseUrl,
      'GET',
      `/inventory-analytics/velocity?supplierId=${supplier.id}&days=30&targetCoverDays=14`,
      ownerToken
    );
    assert.equal(velOwnerRes.status, 200);
    const velOwner = velOwnerRes.body.data;

    const v3Vel = velOwner.items.find((i: any) => i.variant_id === v3.id);
    assert(v3Vel, 'V3 harus muncul di hasil velocity');
    assert.equal(v3Vel.gross_demand_qty, 70, 'Gross demand V3 = 60 + 10 (sebelum void)');
    assert.equal(v3Vel.void_reversal_qty, 10, 'Void reversal V3 harus tercatat 10');
    assert.equal(v3Vel.net_demand_qty, 60, 'Net demand V3 harus 60 (void dikurangkan!)');
    assert.equal(v3Vel.movement_class, 'FAST_MOVING', 'V3 dengan 2 Sak/hari harus FAST_MOVING');
    assert.equal(v3Vel.days_of_supply, 4, 'Stok 8 / 2 per hari = 4 hari');
    assert(v3Vel.suggested_reorder_qty >= 20, 'Saran restock 14 hari untuk 2/hr minus 8 harus >= 20');

    const v4Vel = velOwner.items.find((i: any) => i.variant_id === v4.id);
    assert(v4Vel, 'V4 harus muncul di hasil velocity');
    assert.equal(v4Vel.net_demand_qty, 0, 'Pemakaian internal tidak boleh dihitung sebagai demand');
    assert.equal(v4Vel.non_sale_outflow_qty, 5, 'Pemakaian internal harus tercatat di non_sale_outflow_qty');
    assert.equal(v4Vel.movement_class, 'DEAD_STOCK', 'V4 dengan stok 20 dan 0 demand harus DEAD_STOCK');
    assert.equal(v4Vel.tied_up_capital_value, 2000000, 'Modal mengendap V4 = 20 * 100.000');

    const velGudangRes = await httpJson(
      baseUrl,
      'GET',
      `/inventory-analytics/velocity?supplierId=${supplier.id}&days=30`,
      gudangToken
    );
    assert.equal(velGudangRes.status, 200);
    assert.equal(velGudangRes.body.data.summary.dead_stock_capital_value, null);
    const v4Gudang = velGudangRes.body.data.items.find((i: any) => i.variant_id === v4.id);
    assert.equal(v4Gudang.tied_up_capital_value, null, 'Gudang tidak boleh melihat nilai modal Dead Stock');
    console.log('✅ Test 2 lulus: Stock Velocity, pengurangan VOID, pemisahan non-sale & Dead Stock.');

    // TEST 3: Detail Velocity per Varian (Mobile card & Web drawer)
    const detailRes = await httpJson(
      baseUrl,
      'GET',
      `/inventory-analytics/variants/${v3.id}?days=30`,
      gudangToken
    );
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.data.variant.variant_id, v3.id);
    assert(detailRes.body.data.daily_trend.length >= 30, 'Tren harian harus mencakup minimal 30 hari');
    assert.equal(detailRes.body.data.variant.base_buy_price, null, 'Detail varian untuk gudang tetap sensor HPP');
    console.log('✅ Test 3 lulus: Detail Velocity per Varian & deret tren harian.');

    // TEST 4: Export Excel (.xlsx) & Verifikasi Redaksi Kolom HPP pada Workbook Gudang
    const restockOwnerXlsx = await httpBuffer(
      baseUrl,
      `/inventory-analytics/export/restock?supplierId=${supplier.id}`,
      ownerToken
    );
    assert.equal(restockOwnerXlsx.status, 200);
    assert(restockOwnerXlsx.buffer.length > 1000, 'Buffer Excel restock owner harus valid');

    const wbOwner = new ExcelJS.Workbook();
    await wbOwner.xlsx.load(restockOwnerXlsx.buffer as any);
    const ownerHeaders = (wbOwner.getWorksheet('Rincian Stok Kritis')?.getRow(1).values as any[]) || [];
    assert(
      ownerHeaders.some((h) => String(h || '').includes('Harga Beli')),
      'Excel Owner harus menyertakan kolom Harga Beli'
    );

    const restockGudangXlsx = await httpBuffer(
      baseUrl,
      `/inventory-analytics/export/restock?supplierId=${supplier.id}`,
      gudangToken
    );
    assert.equal(restockGudangXlsx.status, 200);
    const wbGudang = new ExcelJS.Workbook();
    await wbGudang.xlsx.load(restockGudangXlsx.buffer as any);
    const gudangHeaders = (wbGudang.getWorksheet('Rincian Stok Kritis')?.getRow(1).values as any[]) || [];
    assert(
      !gudangHeaders.some((h) => String(h || '').includes('Harga Beli') || String(h || '').includes('Modal')),
      'Excel Gudang TIDAK BOLEH mengandung kolom Harga Beli / Estimasi Modal'
    );

    const velGudangXlsx = await httpBuffer(
      baseUrl,
      `/inventory-analytics/export/velocity?supplierId=${supplier.id}&days=30`,
      gudangToken
    );
    assert.equal(velGudangXlsx.status, 200);
    const wbVelGudang = new ExcelJS.Workbook();
    await wbVelGudang.xlsx.load(velGudangXlsx.buffer as any);
    const velGudangHeaders =
      (wbVelGudang.getWorksheet('Analisa Kecepatan Produk')?.getRow(1).values as any[]) || [];
    assert(
      !velGudangHeaders.some((h) => String(h || '').includes('Harga Beli') || String(h || '').includes('Nilai Stok')),
      'Excel Velocity Gudang TIDAK BOLEH mengandung kolom Harga Beli / Nilai Stok'
    );
    console.log('✅ Test 4 lulus: Export Excel Restock & Velocity valid + kolom HPP disensor untuk Gudang.');

    console.log('\n🎉 Semua pengujian E2E Issue #23 LULUS 100%!');
  } finally {
    // Cleanup seluruh data uji
    for (const giId of createdIssueIds) {
      await query('DELETE FROM goods_issues WHERE id = $1', [giId]).catch(() => {});
    }
    for (const pId of createdProductIds) {
      await query(
        'DELETE FROM stock_movements WHERE variant_id IN (SELECT id FROM product_variants WHERE product_id = $1)',
        [pId]
      ).catch(() => {});
      await query('DELETE FROM products WHERE id = $1', [pId]).catch(() => {});
    }
    if (createdSupplierId) {
      await query('DELETE FROM suppliers WHERE id = $1', [createdSupplierId]).catch(() => {});
    }
    for (const uId of createdUserIds) {
      await query('DELETE FROM users WHERE id = $1', [uId]).catch(() => {});
    }

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('❌ Test Issue #23 GAGAL:', err);
  process.exit(1);
});

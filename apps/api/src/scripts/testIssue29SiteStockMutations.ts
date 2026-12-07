import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { StorageSiteService } from '../services/storageSiteService.js';
import { signAccessToken } from '../utils/jwt.js';
import { hashPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';

async function httpJson(
  baseUrl: string,
  method: string,
  reqPath: string,
  token: string,
  body?: unknown
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json();
  return { status: response.status, body: json };
}

async function assertVariantStockInvariant(
  variantId: string,
  expectedBySiteCode: Record<string, { current: number; reserved: number; softHold?: number }>
) {
  const siteRes = await query(
    `SELECT ss.code, svs.current_stock, svs.reserved_stock, svs.soft_hold_stock
     FROM storage_sites ss
     LEFT JOIN site_variant_stocks svs
       ON svs.site_id = ss.id AND svs.variant_id = $1
     WHERE ss.code = ANY($2::varchar[])`,
    [variantId, Object.keys(expectedBySiteCode)]
  );

  const actualMap = new Map<string, { current: number; reserved: number; softHold: number }>();
  for (const r of siteRes.rows) {
    actualMap.set(String(r.code), {
      current: Number(r.current_stock || 0),
      reserved: Number(r.reserved_stock || 0),
      softHold: Number(r.soft_hold_stock || 0),
    });
  }

  let expectedSumCurrent = 0;
  let expectedSumReserved = 0;
  for (const [code, exp] of Object.entries(expectedBySiteCode)) {
    const act = actualMap.get(code);
    assert(act, `Site ${code} wajib ditemukan`);
    assert.equal(act.current, exp.current, `Saldo current_stock ${code} harus ${exp.current}`);
    assert.equal(act.reserved, exp.reserved, `Saldo reserved_stock ${code} harus ${exp.reserved}`);
    assert.equal(
      act.softHold,
      exp.softHold ?? 0,
      `Saldo soft_hold_stock ${code} harus ${exp.softHold ?? 0}`
    );
    expectedSumCurrent += exp.current;
    expectedSumReserved += exp.reserved;
  }

  const pvRes = await query(
    `SELECT current_stock, reserved_stock FROM product_variants WHERE id = $1`,
    [variantId]
  );
  assert.equal(pvRes.rowCount, 1);
  assert.equal(
    Number(pvRes.rows[0].current_stock),
    expectedSumCurrent,
    `Agregat product_variants.current_stock harus = SUM (${expectedSumCurrent})`
  );
  assert.equal(
    Number(pvRes.rows[0].reserved_stock),
    expectedSumReserved,
    `Agregat product_variants.reserved_stock harus = SUM (${expectedSumReserved})`
  );
}

async function runTests() {
  console.log(
    '🧪 Memulai pengujian E2E Issue #29 (Adaptasi Mutasi Stok Eksisting dengan site_id)...\n'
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
  const createdSupplierIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdReceiptIds: string[] = [];
  const createdIssueIds: string[] = [];
  const createdReservationIds: string[] = [];
  const createdOpnameIds: string[] = [];

  try {
    const defaultSite = await StorageSiteService.getDefaultSite();
    const tokoSite = await StorageSiteService.getSiteByIdOrCode('TOKO-UTAMA');
    assert(tokoSite, 'Lokasi TOKO-UTAMA wajib tersedia dari seed');
    assert.notEqual(
      defaultSite.id,
      tokoSite.id,
      'Lokasi default (GUDANG-1) harus berbeda dari TOKO-UTAMA untuk menguji pemisahan stok'
    );

    const suffix = Date.now().toString().slice(-6);
    const pwdHash = await hashPassword('TestIssue29#123');
    const ownerId = generateUUIDv7();
    const ownerSessId = generateUUIDv7();

    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, 'Owner Uji #29', $3, 'owner', TRUE, 1)`,
      [ownerId, `owner_i29_${suffix}`, pwdHash]
    );
    createdUserIds.push(ownerId);

    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [ownerSessId, ownerId, `ref-i29-${suffix}`]
    );

    const { token: ownerToken } = signAccessToken({
      sub: ownerId,
      sid: ownerSessId,
      tv: 1,
      role: 'owner',
    });

    const supplierId = generateUUIDv7();
    await query(
      `INSERT INTO suppliers (id, name, code, phone, is_active)
       VALUES ($1, $2, $3, '081200002929', TRUE)`,
      [supplierId, `PT Supplier Uji #29 ${suffix}`, `SUP29-${suffix}`]
    );
    createdSupplierIds.push(supplierId);

    // 1. Produk baru tanpa site_id -> stok awal 50 otomatis masuk ke defaultSite (GUDANG-1)
    const prod = await ProductService.createProduct(
      {
        name: `Semen Multi-Lokasi #29 ${suffix}`,
        sku: `SKU-I29-${suffix}`,
        supplier_id: supplierId,
        has_variants: false,
        initial_stock: 50,
        min_stock: 5,
        units: [
          {
            unit_name: 'Sak',
            conversion_factor: 1,
            is_base_unit: true,
            buy_price: 52000,
            sell_price: 65000,
          },
        ],
      },
      { userId: ownerId, createdBy: 'Owner Uji #29', allowBuyPrice: true }
    );
    assert(prod, 'Produk uji wajib berhasil dibuat');
    createdProductIds.push(prod.id);
    const variantId = prod.variants[0].id;

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 50, reserved: 0 },
      [tokoSite.code]: { current: 0, reserved: 0 },
    });
    console.log(
      `✅ Test 1 lulus: Stok awal produk (50) masuk ke lokasi default (${defaultSite.code}) & agregat sinkron.`
    );

    // 2. Goods Receipt ke TOKO-UTAMA (20 bongkar langsung + 10 bongkar bertahap, 2 ditolak rusak)
    const grCreateRes = await httpJson(baseUrl, 'POST', '/goods-receipts', ownerToken, {
      supplier_id: supplierId,
      site_id: tokoSite.id,
      delivery_note_no: `SJ-29-${suffix}`,
      items: [
        {
          variant_id: variantId,
          unit_name: 'Sak',
          conversion_factor: 1,
          qty_expected_unit: 32,
          qty_received_base: 20,
          qty_rejected_base: 2,
          rejection_reason: 'Kemasan robek basah di truk',
        },
      ],
    });
    assert.equal(grCreateRes.status, 201, `Create GR gagal: ${JSON.stringify(grCreateRes.body)}`);
    const receipt = grCreateRes.body.data;
    createdReceiptIds.push(receipt.id);
    assert.equal(receipt.site_id, tokoSite.id);
    assert.equal(receipt.site_code, tokoSite.code);

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 50, reserved: 0 },
      [tokoSite.code]: { current: 20, reserved: 0 },
    });

    const grReceiveRes = await httpJson(
      baseUrl,
      'POST',
      `/goods-receipts/${receipt.id}/receive`,
      ownerToken,
      {
        items: [
          {
            item_id: receipt.items[0].id,
            qty_received_base: 10,
            qty_rejected_base: 0,
          },
        ],
        notes: 'Bongkar sisa 10 sak ke Toko Utama',
      }
    );
    assert.equal(grReceiveRes.status, 200);
    assert.equal(grReceiveRes.body.data.status, 'COMPLETED');

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 50, reserved: 0 },
      [tokoSite.code]: { current: 30, reserved: 0 },
    });
    console.log(
      '✅ Test 2 lulus: Goods Receipt (langsung + bertahap) menambah stok ke TOKO-UTAMA (30) tanpa menyentuh GUDANG-1 (50), total = 80.'
    );

    // 3. Stock Adjust (fallback default site vs per-site guardrail + optimistic conflict)
    const adjDefaultRes = await httpJson(baseUrl, 'POST', '/stock/adjust', ownerToken, {
      variant_id: variantId,
      adjustment_mode: 'ADD',
      amount: 5,
      movement_type: 'PURCHASE_RESTOCK',
      notes: 'Restock cepat tanpa site_id (fallback default site)',
    });
    assert.equal(adjDefaultRes.status, 200);
    assert.equal(adjDefaultRes.body.data.site_id, defaultSite.id);
    assert.equal(adjDefaultRes.body.data.site_current_stock, 55);
    assert.equal(adjDefaultRes.body.data.current_stock, 85);

    // SUBTRACT 35 di TOKO-UTAMA wajib ditolak 400 (saldo TOKO-UTAMA 30 < 35, meski global 85)
    const adjRejectRes = await httpJson(baseUrl, 'POST', '/stock/adjust', ownerToken, {
      variant_id: variantId,
      site_id: tokoSite.code,
      adjustment_mode: 'SUBTRACT',
      amount: 35,
      movement_type: 'DAMAGED_EXPIRED',
      notes: 'Coba kurangi melebihi stok TOKO-UTAMA',
    });
    assert.equal(adjRejectRes.status, 400);
    assert.equal(adjRejectRes.body.code, 'NEGATIVE_STOCK_NOT_ALLOWED');

    // SUBTRACT 5 di TOKO-UTAMA berhasil (30 -> 25)
    const adjTokoOkRes = await httpJson(baseUrl, 'POST', '/stock/adjust', ownerToken, {
      variant_id: variantId,
      site_id: tokoSite.id,
      adjustment_mode: 'SUBTRACT',
      amount: 5,
      movement_type: 'DAMAGED_EXPIRED',
      notes: '5 sak rusak di display Toko Utama',
    });
    assert.equal(adjTokoOkRes.status, 200);
    assert.equal(adjTokoOkRes.body.data.site_current_stock, 25);
    assert.equal(adjTokoOkRes.body.data.current_stock, 80);

    // Validasi optimistik expected_previous_stock per lokasi (kirim 30 padahal live TOKO-UTAMA 25 -> 409)
    const adjConflictRes = await httpJson(baseUrl, 'POST', '/stock/adjust', ownerToken, {
      variant_id: variantId,
      site_id: tokoSite.id,
      adjustment_mode: 'SET',
      amount: 28,
      expected_previous_stock: 30,
      movement_type: 'STOCK_OPNAME',
      notes: 'Simulasi opname offline basi di Toko Utama',
    });
    assert.equal(adjConflictRes.status, 409);
    assert.equal(adjConflictRes.body.code, 'STOCK_OPNAME_CONFLICT');
    assert.equal(adjConflictRes.body.details.site_id, tokoSite.id);
    assert.equal(adjConflictRes.body.details.server_current_stock, 25);

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 55, reserved: 0 },
      [tokoSite.code]: { current: 25, reserved: 0 },
    });
    console.log(
      '✅ Test 3 lulus: Stock Adjust mendukung fallback default site, guardrail negatif per lokasi, & deteksi konflik 409 per lokasi.'
    );

    // 4. Reservasi per lokasi (Hold -> Guardrail -> Partial Pickup -> Close Partial -> Cancel)
    const deadlineIso = new Date(Date.now() + 3 * 86400_000).toISOString();
    const resHold1 = await httpJson(baseUrl, 'POST', '/reservations', ownerToken, {
      site_id: tokoSite.id,
      customer_name: 'Bapak Proyek Toko Utama',
      pickup_deadline: deadlineIso,
      notes: 'Titip 15 sak di Toko Utama',
      items: [
        {
          product_id: prod.id,
          variant_id: variantId,
          unit_name: 'Sak',
          conversion_factor: 1,
          qty_ordered_unit: 15,
        },
      ],
    });
    assert.equal(resHold1.status, 201);
    const reservation1 = resHold1.body.data;
    createdReservationIds.push(reservation1.id);
    assert.equal(reservation1.site_id, tokoSite.id);
    assert.equal(reservation1.site_code, tokoSite.code);

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 55, reserved: 0 },
      [tokoSite.code]: { current: 25, reserved: 15 },
    });

    // Reservasi kedua 12 sak di TOKO-UTAMA wajib ditolak (available TOKO-UTAMA = 10, walau GUDANG-1 punya 55)
    const resOverSite = await httpJson(baseUrl, 'POST', '/reservations', ownerToken, {
      site_id: tokoSite.id,
      customer_name: 'Pelanggan Melebihi Stok Toko',
      pickup_deadline: deadlineIso,
      items: [
        {
          variant_id: variantId,
          unit_name: 'Sak',
          conversion_factor: 1,
          qty_ordered_unit: 12,
        },
      ],
    });
    assert.equal(resOverSite.status, 400);

    // SET 12 di TOKO-UTAMA wajib ditolak STOCK_BELOW_RESERVED karena 15 sedang ditahan di TOKO-UTAMA
    const setBelowResv = await httpJson(baseUrl, 'POST', '/stock/adjust', ownerToken, {
      variant_id: variantId,
      site_id: tokoSite.id,
      adjustment_mode: 'SET',
      amount: 12,
      movement_type: 'STOCK_OPNAME',
      notes: 'Coba set di bawah reserved Toko Utama',
    });
    assert.equal(setBelowResv.status, 400);
    assert.equal(setBelowResv.body.code, 'STOCK_BELOW_RESERVED');

    // Pickup parsial 6 sak dari reservasi TOKO-UTAMA
    const pickupRes = await httpJson(
      baseUrl,
      'POST',
      `/reservations/${reservation1.id}/pickup`,
      ownerToken,
      {
        receiver_name: 'Mandor Budi',
        vehicle_plate: 'B 2929 TKO',
        items: [
          {
            item_id: reservation1.items[0].id,
            qty_picked_up_base: 6,
          },
        ],
      }
    );
    assert.equal(pickupRes.status, 200);

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 55, reserved: 0 },
      [tokoSite.code]: { current: 19, reserved: 9 },
    });

    // Close partial sisa 9 sak -> reserved di TOKO-UTAMA lepas kembali jadi 0
    const closePartRes = await httpJson(
      baseUrl,
      'POST',
      `/reservations/${reservation1.id}/close-partial`,
      ownerToken,
      {
        settlement_type: 'REFUND',
        reason: 'Sisa 9 sak dibatalkan atas permintaan pelanggan',
      }
    );
    assert.equal(closePartRes.status, 200);

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 55, reserved: 0 },
      [tokoSite.code]: { current: 19, reserved: 0 },
    });

    // Reservasi singkat & cancel penuh
    const resHold2 = await httpJson(baseUrl, 'POST', '/reservations', ownerToken, {
      site_id: tokoSite.code,
      customer_name: 'Pelanggan Batal Penuh',
      pickup_deadline: deadlineIso,
      items: [
        {
          variant_id: variantId,
          unit_name: 'Sak',
          conversion_factor: 1,
          qty_ordered_unit: 4,
        },
      ],
    });
    assert.equal(resHold2.status, 201);
    createdReservationIds.push(resHold2.body.data.id);

    const cancelRes2 = await httpJson(
      baseUrl,
      'POST',
      `/reservations/${resHold2.body.data.id}/cancel`,
      ownerToken,
      { cancel_reason: 'Salah input pesanan' }
    );
    assert.equal(cancelRes2.status, 200);

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 55, reserved: 0 },
      [tokoSite.code]: { current: 19, reserved: 0 },
    });
    console.log(
      '✅ Test 4 lulus: Siklus penuh Reservasi (Hold, Pickup, Close-Partial, Cancel) terisolasi akurat per site_id.'
    );

    // 5. Goods Issue per lokasi & Void pengembalian ke lokasi asal
    const giOverRes = await httpJson(baseUrl, 'POST', '/goods-issues', ownerToken, {
      issue_type: 'SALE_MANUAL',
      site_id: tokoSite.id,
      recipient_name: 'Pembeli Tunai',
      items: [{ variant_id: variantId, qty_input: 25 }],
    });
    assert.equal(giOverRes.status, 400);
    assert.equal(giOverRes.body.code, 'INSUFFICIENT_AVAILABLE_STOCK');

    const giOkRes = await httpJson(baseUrl, 'POST', '/goods-issues', ownerToken, {
      issue_type: 'SALE_MANUAL',
      site_id: tokoSite.id,
      recipient_name: 'Pembeli Tunai Toko',
      manual_invoice_no: `INV-29-${suffix}`,
      items: [{ variant_id: variantId, qty_input: 9 }],
    });
    assert.equal(giOkRes.status, 201);
    const issueDoc = giOkRes.body.data;
    createdIssueIds.push(issueDoc.id);
    assert.equal(issueDoc.site_id, tokoSite.id);
    assert.equal(issueDoc.site_code, tokoSite.code);
    assert.equal(issueDoc.items[0].stock_before, 19);
    assert.equal(issueDoc.items[0].stock_after, 10);

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 55, reserved: 0 },
      [tokoSite.code]: { current: 10, reserved: 0 },
    });

    const giVoidRes = await httpJson(
      baseUrl,
      'POST',
      `/goods-issues/${issueDoc.id}/void`,
      ownerToken,
      { void_reason: 'Koreksi salah potong lokasi' }
    );
    assert.equal(giVoidRes.status, 200);
    assert.equal(giVoidRes.body.data.status, 'VOIDED');

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 55, reserved: 0 },
      [tokoSite.code]: { current: 19, reserved: 0 },
    });
    console.log(
      '✅ Test 5 lulus: Goods Issue memotong stok ketat di TOKO-UTAMA & Void mengembalikan stok ke TOKO-UTAMA.'
    );

    // 6. Stock Opname per lokasi (hanya mengubah saldo lokasi sesi tanpa mengacaukan lokasi lain)
    const opnCreateRes = await httpJson(baseUrl, 'POST', '/stock-opnames', ownerToken, {
      title: `Opname Display Toko Utama #29 ${suffix}`,
      site_id: tokoSite.code,
      scope_type: 'CUSTOM',
      variant_ids: [variantId],
      is_blind_count: false,
    });
    assert.equal(opnCreateRes.status, 201);
    const opnameSession = opnCreateRes.body.data;
    createdOpnameIds.push(opnameSession.id);
    assert.equal(opnameSession.site_id, tokoSite.id);
    assert.equal(opnameSession.site_code, tokoSite.code);
    assert.equal(
      opnameSession.items[0].system_stock_snapshot,
      19,
      'Snapshot opname TOKO-UTAMA harus 19 (bukan stok global 74)'
    );

    const opnCountRes = await httpJson(
      baseUrl,
      'PUT',
      `/stock-opnames/${opnameSession.id}/items/${variantId}`,
      ownerToken,
      {
        counted_qty_base: 22,
        notes: 'Ditemukan +3 sak di rak pojok Toko Utama',
      }
    );
    assert.equal(opnCountRes.status, 200);

    const opnSubmitRes = await httpJson(
      baseUrl,
      'POST',
      `/stock-opnames/${opnameSession.id}/submit`,
      ownerToken,
      { submit_notes: 'Commit opname Toko Utama' }
    );
    assert.equal(opnSubmitRes.status, 200);
    assert.equal(opnSubmitRes.body.data.status, 'COMPLETED');
    assert.equal(opnSubmitRes.body.data.items[0].committed_previous_stock, 19);
    assert.equal(opnSubmitRes.body.data.items[0].committed_stock_change, 3);
    assert.equal(opnSubmitRes.body.data.items[0].committed_new_stock, 22);

    await assertVariantStockInvariant(variantId, {
      [defaultSite.code]: { current: 55, reserved: 0 },
      [tokoSite.code]: { current: 22, reserved: 0 },
    });
    console.log(
      '✅ Test 6 lulus: Stock Opname TOKO-UTAMA mengubah stok TOKO-UTAMA (19 -> 22) tanpa menyentuh GUDANG-1 (55), agregat = 77.'
    );

    // 7. Verifikasi site_stocks[] di Katalog (/products, /products/:id, /catalog/sync, /variants/:id) & filter /stock/movements
    const checkSiteStocksPayload = (siteStocks: any[], endpointName: string) => {
      assert(Array.isArray(siteStocks) && siteStocks.length >= 2, `${endpointName}: site_stocks wajib array >= 2 lokasi`);
      const tokoEntry = siteStocks.find((s: any) => s.site_id === tokoSite.id);
      const gudangEntry = siteStocks.find((s: any) => s.site_id === defaultSite.id);
      assert(tokoEntry, `${endpointName}: TOKO-UTAMA wajib ada di site_stocks`);
      assert(gudangEntry, `${endpointName}: ${defaultSite.code} wajib ada di site_stocks`);
      assert.equal(tokoEntry.current_stock, 22);
      assert.equal(tokoEntry.available_stock, 22);
      assert.equal(gudangEntry.current_stock, 55);
      assert.equal(gudangEntry.available_stock, 55);
    };

    const listProdRes = await httpJson(
      baseUrl,
      'GET',
      `/products?search=${encodeURIComponent(`SKU-I29-${suffix}`)}`,
      ownerToken
    );
    assert.equal(listProdRes.status, 200);
    checkSiteStocksPayload(listProdRes.body.data[0].variants[0].site_stocks, 'GET /products');

    const detailProdRes = await httpJson(baseUrl, 'GET', `/products/${prod.id}`, ownerToken);
    assert.equal(detailProdRes.status, 200);
    checkSiteStocksPayload(detailProdRes.body.data.variants[0].site_stocks, 'GET /products/:id');

    const syncRes = await httpJson(baseUrl, 'GET', '/catalog/sync?limit=500', ownerToken);
    assert.equal(syncRes.status, 200);
    const syncedProd = syncRes.body.data.products.find((p: any) => p.id === prod.id);
    assert(syncedProd, 'Produk uji wajib muncul di GET /catalog/sync');
    checkSiteStocksPayload(syncedProd.variants[0].site_stocks, 'GET /catalog/sync');

    const variantDetailRes = await httpJson(baseUrl, 'GET', `/variants/${variantId}`, ownerToken);
    assert.equal(variantDetailRes.status, 200);
    checkSiteStocksPayload(variantDetailRes.body.data.site_stocks, 'GET /variants/:id');

    const tokoMovementsRes = await httpJson(
      baseUrl,
      'GET',
      `/stock/movements?variantId=${variantId}&siteId=${tokoSite.code}`,
      ownerToken
    );
    assert.equal(tokoMovementsRes.status, 200);
    assert(tokoMovementsRes.body.data.items.length >= 6);
    for (const mv of tokoMovementsRes.body.data.items) {
      assert.equal(mv.site_id, tokoSite.id);
      assert.equal(mv.site_code, tokoSite.code);
    }

    // Cek invariant global seluruh database
    const globalDriftRes = await query(`
      SELECT pv.id, pv.sku, pv.current_stock, pv.reserved_stock,
             COALESCE(SUM(svs.current_stock), 0) AS sum_current,
             COALESCE(SUM(svs.reserved_stock), 0) AS sum_reserved
      FROM product_variants pv
      LEFT JOIN site_variant_stocks svs ON svs.variant_id = pv.id
      GROUP BY pv.id
      HAVING ABS(pv.current_stock - COALESCE(SUM(svs.current_stock), 0)) > 0.001
          OR ABS(pv.reserved_stock - COALESCE(SUM(svs.reserved_stock), 0)) > 0.001
    `);
    assert.equal(
      globalDriftRes.rowCount,
      0,
      `Ditemukan ketidaksinkronan agregat product_variants vs site_variant_stocks: ${JSON.stringify(globalDriftRes.rows)}`
    );
    console.log(
      '✅ Test 7 lulus: Seluruh endpoint katalog memuat site_stocks[], riwayat mutasi mencatat site_id, & invariant agregat DB 100% sinkron.'
    );

    console.log('\n🎉 SELURUH PENGUJIAN ISSUE #29 LULUS 100%!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));

    if (createdOpnameIds.length > 0) {
      await query('DELETE FROM stock_opname_sessions WHERE id = ANY($1::uuid[])', [
        createdOpnameIds,
      ]);
    }
    if (createdIssueIds.length > 0) {
      await query('DELETE FROM goods_issues WHERE id = ANY($1::uuid[])', [createdIssueIds]);
    }
    if (createdReceiptIds.length > 0) {
      await query('DELETE FROM goods_receipts WHERE id = ANY($1::uuid[])', [createdReceiptIds]);
    }
    if (createdReservationIds.length > 0) {
      await query('DELETE FROM stock_reservations WHERE id = ANY($1::uuid[])', [
        createdReservationIds,
      ]);
    }
    if (createdProductIds.length > 0) {
      await query('DELETE FROM products WHERE id = ANY($1::uuid[])', [createdProductIds]);
      await query('DELETE FROM catalog_tombstones WHERE entity_id = ANY($1::uuid[])', [
        createdProductIds,
      ]);
    }
    if (createdSupplierIds.length > 0) {
      await query('DELETE FROM suppliers WHERE id = ANY($1::uuid[])', [createdSupplierIds]);
    }
    if (createdUserIds.length > 0) {
      await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('❌ Pengujian Issue #29 GAGAL:', err);
  process.exit(1);
});

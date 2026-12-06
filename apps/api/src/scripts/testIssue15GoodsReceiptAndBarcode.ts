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
    '🧪 Memulai pengujian E2E Issue #15 (Modul Goods Receipt & Quick Bind Barcode) + Issue #10...\n'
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
  const createdReceiptIds: string[] = [];
  let createdSupplierId: string | null = null;

  try {
    const suffix = Date.now().toString().slice(-6);
    const ownerUserId = generateUUIDv7();
    const gudangUserId = generateUUIDv7();
    const kasirUserId = generateUUIDv7();
    const ownerSessionId = generateUUIDv7();
    const gudangSessionId = generateUUIDv7();
    const kasirSessionId = generateUUIDv7();
    createdUserIds.push(ownerUserId, gudangUserId, kasirUserId);

    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES
         ($1, $2, 'Owner Test 15', 'hash', 'owner', TRUE, 1),
         ($3, $4, 'Staf Gudang Test 15', 'hash', 'gudang', TRUE, 1),
         ($5, $6, 'Kasir Test 15', 'hash', 'kasir', TRUE, 1)`,
      [
        ownerUserId,
        `owner_t15_${suffix}`,
        gudangUserId,
        `gudang_t15_${suffix}`,
        kasirUserId,
        `kasir_t15_${suffix}`,
      ]
    );

    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES
         ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day'),
         ($4, $5, $6, CURRENT_TIMESTAMP + INTERVAL '1 day'),
         ($7, $8, $9, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [
        ownerSessionId,
        ownerUserId,
        `hash_owner15_${suffix}`,
        gudangSessionId,
        gudangUserId,
        `hash_gudang15_${suffix}`,
        kasirSessionId,
        kasirUserId,
        `hash_kasir15_${suffix}`,
      ]
    );

    const ownerToken = signAccessToken({
      sub: ownerUserId,
      sid: ownerSessionId,
      role: 'owner',
      tv: 1,
    }).token;
    const gudangToken = signAccessToken({
      sub: gudangUserId,
      sid: gudangSessionId,
      role: 'gudang',
      tv: 1,
    }).token;
    const kasirToken = signAccessToken({
      sub: kasirUserId,
      sid: kasirSessionId,
      role: 'kasir',
      tv: 1,
    }).token;

    // Siapkan supplier uji
    createdSupplierId = generateUUIDv7();
    await query(
      `INSERT INTO suppliers (id, name, code, contact_person, phone, city, is_active)
       VALUES ($1, $2, $3, 'Pak Darma', '0812-8888-7777', 'Gresik', TRUE)`,
      [createdSupplierId, `PT Semen Nusantara Uji15 ${suffix}`, `SUP-T15-${suffix}`]
    );

    // Siapkan 1 produk non-varian (curah/tanpa barcode) & 1 produk multi-varian
    const singleProd = await ProductService.createProduct(
      {
        name: `Semen Portland Curah Uji15 ${suffix}`,
        supplier_id: createdSupplierId,
        has_variants: false,
        variants: [
          {
            variant_name: 'Default',
            initial_stock: 40,
            min_stock: 10,
            units: [
              {
                unit_name: 'Sak',
                conversion_factor: 1,
                is_base_unit: true,
                buy_price: 54000,
                sell_price: 63000,
              },
              {
                unit_name: 'Pallet',
                conversion_factor: 40,
                is_base_unit: false,
                buy_price: 2140000,
                sell_price: 2480000,
              },
            ],
          },
        ],
      },
      { userId: ownerUserId, createdBy: 'Owner Test 15', allowBuyPrice: true }
    );
    createdProductIds.push(singleProd.id);
    const singleVariant = singleProd.variants[0];

    const multiProd = await ProductService.createProduct(
      {
        name: `Keramik Lantai Uji15 ${suffix}`,
        supplier_id: createdSupplierId,
        has_variants: true,
        barcode: `8991500${suffix}P`,
        variants: [
          {
            variant_name: '40x40 Putih Polos',
            sku: `KRM-40-W-${suffix}`,
            barcode: `8991500${suffix}A`,
            initial_stock: 20,
            min_stock: 5,
            units: [
              {
                unit_name: 'Dus',
                conversion_factor: 1,
                is_base_unit: true,
                buy_price: 48000,
                sell_price: 58000,
              },
            ],
          },
          {
            variant_name: '40x40 Abu Motif',
            sku: `KRM-40-G-${suffix}`,
            initial_stock: 10,
            min_stock: 5,
            units: [
              {
                unit_name: 'Dus',
                conversion_factor: 1,
                is_base_unit: true,
                buy_price: 50000,
                sell_price: 60000,
              },
            ],
          },
        ],
      },
      { userId: ownerUserId, createdBy: 'Owner Test 15', allowBuyPrice: true }
    );
    createdProductIds.push(multiProd.id);
    const multiVarA = multiProd.variants[0];
    const multiVarB = multiProd.variants[1];

    // =========================================================================
    // 1. UJI ISSUE #10 & B2: Quick Bind Barcode via PUT /api/v1/variants/:id
    // =========================================================================
    console.log(
      '1. Menguji Issue #10 & B2 (Quick Bind Barcode via PUT /api/v1/variants/:id, sinkronisasi products.barcode & HTTP 400/404/409)...'
    );

    // 1a. Non-UUID -> 400
    const badIdRes = await httpRequest(baseUrl, 'PUT', '/api/v1/variants/bukan-uuid', {
      token: gudangToken,
      body: { barcode: '12345' },
    });
    assert.equal(badIdRes.status, 400);
    assert.equal(badIdRes.body?.code, 'INVALID_VARIANT_ID');

    // 1b. UUID tidak ditemukan -> 404
    const notFoundVarRes = await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/variants/${generateUUIDv7()}`,
      {
        token: gudangToken,
        body: { barcode: '12345' },
      }
    );
    assert.equal(notFoundVarRes.status, 404);
    assert.equal(notFoundVarRes.body?.code, 'VARIANT_NOT_FOUND');

    // 1c. Quick Bind Barcode oleh staf gudang pada produk non-varian -> sinkron ke products.barcode
    const newSingleBarcode = `8999988${suffix}`;
    const bindSingleRes = await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/variants/${singleVariant.id}`,
      {
        token: gudangToken,
        body: { barcode: newSingleBarcode },
      }
    );
    assert.equal(bindSingleRes.status, 200);
    assert.equal(bindSingleRes.body?.data?.barcode, newSingleBarcode);
    assert.equal(bindSingleRes.body?.data?.product_barcode_synced, true);

    const checkSingleProdDb = await query('SELECT barcode FROM products WHERE id = $1', [
      singleProd.id,
    ]);
    assert.equal(
      checkSingleProdDb.rows[0]?.barcode,
      newSingleBarcode,
      'products.barcode wajib ikut tersinkronisasi untuk produk non-varian'
    );

    // 1d. Quick Bind Barcode pada varian produk multi-varian -> TIDAK menimpa products.barcode induk
    const newMultiVarBBarcode = `8991500${suffix}B`;
    const bindMultiRes = await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/variants/${multiVarB.id}`,
      {
        token: gudangToken,
        body: { barcode: newMultiVarBBarcode },
      }
    );
    assert.equal(bindMultiRes.status, 200);
    assert.equal(bindMultiRes.body?.data?.barcode, newMultiVarBBarcode);
    assert.equal(bindMultiRes.body?.data?.product_barcode_synced, false);

    const checkMultiProdDb = await query('SELECT barcode FROM products WHERE id = $1', [
      multiProd.id,
    ]);
    assert.equal(
      checkMultiProdDb.rows[0]?.barcode,
      `8991500${suffix}P`,
      'products.barcode induk multi-varian tidak boleh tertimpa'
    );

    // 1e. Duplikasi barcode dengan varian lain -> 409 DUPLICATE_BARCODE
    const dupBarcodeRes = await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/variants/${multiVarB.id}`,
      {
        token: gudangToken,
        body: { barcode: newSingleBarcode.toLowerCase() },
      }
    );
    assert.equal(dupBarcodeRes.status, 409);
    assert.equal(dupBarcodeRes.body?.code, 'DUPLICATE_BARCODE');

    // 1f. Duplikasi SKU -> 409 DUPLICATE_SKU
    const dupSkuRes = await httpRequest(baseUrl, 'PUT', `/api/v1/variants/${multiVarB.id}`, {
      token: gudangToken,
      body: { sku: `KRM-40-W-${suffix}` },
    });
    assert.equal(dupSkuRes.status, 409);
    assert.equal(dupSkuRes.body?.code, 'DUPLICATE_SKU');

    console.log(
      '   ✓ Quick Bind Barcode, sinkronisasi products.barcode non-varian, dan status 400/404/409 bekerja akurat.'
    );

    // =========================================================================
    // 2. UJI MODUL GOODS RECEIPT: RBAC, Draft, Terima Parsial & Tolak Rusak di Truk
    // =========================================================================
    console.log(
      '2. Menguji pembuatan Goods Receipt oleh role gudang, sensor HPP/buy_price, & penolakan role kasir...'
    );

    // 2a. Role kasir ditolak membuat Goods Receipt (403)
    const kasirCreateRes = await httpRequest(baseUrl, 'POST', '/api/v1/goods-receipts', {
      token: kasirToken,
      body: {
        supplier_id: createdSupplierId,
        items: [{ variant_id: singleVariant.id, qty_expected_unit: 10 }],
      },
    });
    assert.equal(kasirCreateRes.status, 403);

    // 2b. Role gudang membuat dokumen Goods Receipt (Draft PENDING: 2 Pallet = 80 Sak Semen + 15 Dus Keramik)
    const createDraftRes = await httpRequest(baseUrl, 'POST', '/api/v1/goods-receipts', {
      token: gudangToken,
      headers: { 'Idempotency-Key': `idem-gr-create-${suffix}` },
      body: {
        supplier_id: createdSupplierId,
        delivery_note_no: `SJ-IND-${suffix}`,
        purchase_order_no: `PO-${suffix}`,
        driver_name: 'Pak Budi Supir',
        vehicle_plate: 'w 9123 uq',
        notes: 'Pengiriman tahap pagi',
        items: [
          {
            variant_id: singleVariant.id,
            unit_name: 'Pallet',
            conversion_factor: 40,
            qty_expected_unit: 2, // 2 Pallet = 80 Sak
          },
          {
            variant_id: multiVarA.id,
            unit_name: 'Dus',
            conversion_factor: 1,
            qty_expected_unit: 15, // 15 Dus
          },
        ],
      },
    });
    assert.equal(createDraftRes.status, 201);
    const receipt = createDraftRes.body?.data;
    assert.ok(receipt?.id && receipt?.receipt_code?.startsWith('GR-'));
    createdReceiptIds.push(receipt.id);
    assert.equal(receipt.status, 'PENDING');
    assert.equal(receipt.vehicle_plate, 'W 9123 UQ');
    assert.equal(receipt.total_expected_base, 95); // 80 + 15
    assert.equal(receipt.total_received_base, 0);
    assert.equal(receipt.total_rejected_base, 0);

    // Pastikan buy_price disensor menjadi null bagi role gudang
    const firstItemUnits = receipt.items[0]?.units || [];
    assert.ok(firstItemUnits.length > 0);
    for (const u of firstItemUnits) {
      assert.equal(u.buy_price, null, 'buy_price wajib null untuk role gudang');
    }

    console.log(
      `   ✓ Dokumen ${receipt.receipt_code} berhasil dibuat oleh gudang tanpa kebocoran HPP/buy_price.`
    );

    // =========================================================================
    // 3. UJI BONGKAR PARSIAL + TOLAK RUSAK DI TRUK (TIDAK MEMOTONG STOK RAK!)
    // =========================================================================
    console.log(
      '3. Menguji bongkar parsial + tolak barang rusak di truk (memastikan stok rak TIDAK terpotong DAMAGED_EXPIRED)...'
    );

    const semenReceiptItem = receipt.items.find(
      (it: any) => it.variant_id === singleVariant.id
    );
    const keramikReceiptItem = receipt.items.find(
      (it: any) => it.variant_id === multiVarA.id
    );
    assert.ok(semenReceiptItem && keramikReceiptItem);

    // 3a. Tolak rusak tanpa rejection_reason wajib ditolak 400 REJECTION_REASON_REQUIRED
    const missingReasonRes = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/goods-receipts/${receipt.id}/receive`,
      {
        token: gudangToken,
        body: {
          items: [
            {
              item_id: semenReceiptItem.id,
              qty_received_base: 30,
              qty_rejected_base: 5,
            },
          ],
        },
      }
    );
    assert.equal(missingReasonRes.status, 400);
    assert.equal(missingReasonRes.body?.code, 'REJECTION_REASON_REQUIRED');

    // 3b. Sesi Bongkar 1 (5x paralel dengan Idempotency-Key):
    //     Semen (stok awal 40): diterima bagus 30 Sak, ditolak rusak di truk 5 Sak ("Sak basah kena hujan di bak truk")
    //     -> Stok baru Semen WAJIB 40 + 30 = 70 Sak (BUKAN 65!)
    const receiveIdemKey = `idem-gr-rec1-${suffix}`;
    const receivePayload1 = {
      driver_name: 'Pak Budi Supir',
      vehicle_plate: 'W 9123 UQ',
      notes: 'Bongkar kloter 1',
      items: [
        {
          item_id: semenReceiptItem.id,
          qty_received_base: 30,
          qty_rejected_base: 5,
          rejection_reason: '5 sak semen basah & mengeras di atas truk',
        },
      ],
    };

    const parallelReceiveRes = await Promise.all(
      Array.from({ length: 5 }, () =>
        httpRequest(baseUrl, 'POST', `/api/v1/goods-receipts/${receipt.id}/receive`, {
          token: gudangToken,
          headers: { 'Idempotency-Key': receiveIdemKey },
          body: receivePayload1,
        })
      )
    );

    for (const r of parallelReceiveRes) {
      assert.equal(r.status, 200);
      assert.equal(r.body?.data?.status, 'PARTIAL');
    }
    const replayCount = parallelReceiveRes.filter(
      (r) => r.headers['x-idempotent-replayed'] === 'true'
    ).length;
    assert.equal(replayCount, 4, '4 dari 5 request paralel harus berupa replay idempotent');

    // Cek mismatch payload dengan key yang sama -> 422
    const mismatchRes = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/goods-receipts/${receipt.id}/receive`,
      {
        token: gudangToken,
        headers: { 'Idempotency-Key': receiveIdemKey },
        body: {
          ...receivePayload1,
          notes: 'Payload diubah',
        },
      }
    );
    assert.equal(mismatchRes.status, 422);
    assert.equal(mismatchRes.body?.code, 'IDEMPOTENCY_PAYLOAD_MISMATCH');

    // Verifikasi stok varian Semen di DB: awal 40 + 30 bagus = 70 (5 rusak ditolak di truk TIDAK mengurangi stok!)
    const varAfterSession1 = await query(
      'SELECT current_stock FROM product_variants WHERE id = $1',
      [singleVariant.id]
    );
    assert.equal(
      Number(varAfterSession1.rows[0]?.current_stock),
      70,
      'Stok fisik wajib naik tepat +30 (40 -> 70) tanpa dipotong 5 sak rusak yang ditolak di truk'
    );

    // Verifikasi stock_movements: HANYA ada PURCHASE_RESTOCK (+30), TIDAK ADA DAMAGED_EXPIRED
    const movRes1 = await query(
      `SELECT movement_type, previous_stock, quantity_change, current_stock, notes
       FROM stock_movements
       WHERE variant_id = $1 AND reference_no LIKE $2`,
      [singleVariant.id, `${receipt.receipt_code}%`]
    );
    assert.equal(movRes1.rows.length, 1);
    assert.equal(movRes1.rows[0].movement_type, 'PURCHASE_RESTOCK');
    assert.equal(Number(movRes1.rows[0].previous_stock), 40);
    assert.equal(Number(movRes1.rows[0].quantity_change), 30);
    assert.equal(Number(movRes1.rows[0].current_stock), 70);

    console.log(
      '   ✓ Bongkar parsial + tolak rusak di truk akurat (40 + 30 bagus = 70, 5 ditolak tidak memotong stok rak, idempotency 5x paralel aman).'
    );

    // =========================================================================
    // 4. UJI GUARDRAIL OVER-RECEIVE, PENOLAKAN CANCEL, & PENYELESAIAN PENUH
    // =========================================================================
    console.log(
      '4. Menguji guardrail over-receive, larangan cancel setelah stok masuk, & penyelesaian dokumen COMPLETED...'
    );

    // 4a. Sisa Semen adalah 80 - (30 + 5) = 45 Sak. Coba terima 50 Sak -> 400 OVER_RECEIVE_NOT_ALLOWED
    const overReceiveRes = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/goods-receipts/${receipt.id}/receive`,
      {
        token: gudangToken,
        body: {
          items: [
            {
              item_id: semenReceiptItem.id,
              qty_received_base: 50,
              qty_rejected_base: 0,
            },
          ],
        },
      }
    );
    assert.equal(overReceiveRes.status, 400);
    assert.equal(overReceiveRes.body?.code, 'OVER_RECEIVE_NOT_ALLOWED');

    // 4b. Coba batalkan dokumen yang sudah punya barang masuk -> 400 RECEIPT_ALREADY_HAS_RECEIVED_STOCK
    const cancelPartialRes = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/goods-receipts/${receipt.id}/cancel`,
      {
        token: gudangToken,
        body: { reason: 'Coba batal padahal sudah ada stok masuk' },
      }
    );
    assert.equal(cancelPartialRes.status, 400);
    assert.equal(cancelPartialRes.body?.code, 'RECEIPT_ALREADY_HAS_RECEIVED_STOCK');

    // 4c. Sesi Bongkar 2: selesaikan sisa Semen (45 Sak bagus) + Keramik (13 Dus bagus + 2 Dus pecah ditolak)
    const session2Res = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/goods-receipts/${receipt.id}/receive`,
      {
        token: gudangToken,
        body: {
          notes: 'Pelunasan bongkar kloter 2',
          items: [
            {
              item_id: semenReceiptItem.id,
              qty_received_base: 45,
              qty_rejected_base: 0,
            },
            {
              item_id: keramikReceiptItem.id,
              qty_received_base: 13,
              qty_rejected_base: 2,
              rejection_reason: '2 dus keramik sudutnya pecah di bak truk',
            },
          ],
        },
      }
    );
    assert.equal(session2Res.status, 200);
    const completedReceipt = session2Res.body?.data;
    assert.equal(completedReceipt?.status, 'COMPLETED');
    assert.equal(completedReceipt?.total_expected_base, 95);
    assert.equal(completedReceipt?.total_received_base, 88); // 30 + 45 + 13
    assert.equal(completedReceipt?.total_rejected_base, 7); // 5 + 2
    assert.equal(completedReceipt?.total_remaining_base, 0);
    assert.equal(completedReceipt?.events?.length, 2);

    // Cek stok Keramik di DB: awal 20 + 13 bagus = 33 Dus (2 dus pecah di truk tidak memotong stok!)
    const keramikStockDb = await query(
      'SELECT current_stock FROM product_variants WHERE id = $1',
      [multiVarA.id]
    );
    assert.equal(Number(keramikStockDb.rows[0]?.current_stock), 33);

    // 4d. Uji Summary & Filter hasRejection=true
    const summaryRes = await httpRequest(baseUrl, 'GET', '/api/v1/goods-receipts/summary', {
      token: gudangToken,
    });
    assert.equal(summaryRes.status, 200);
    assert.ok(Number(summaryRes.body?.data?.with_rejection_count) >= 1);

    const rejectedListRes = await httpRequest(
      baseUrl,
      'GET',
      `/api/v1/goods-receipts?hasRejection=true&search=${encodeURIComponent(receipt.receipt_code)}`,
      { token: gudangToken }
    );
    assert.equal(rejectedListRes.status, 200);
    assert.equal(rejectedListRes.body?.data?.items?.length, 1);

    console.log(
      '   ✓ Guardrail over-receive, larangan cancel, penyelesaian COMPLETED, & filter tolakan lulus 100%.'
    );
    console.log('\n✅ Seluruh rangkaian pengujian E2E Issue #15 & Issue #10 LULUS 100%!');
  } finally {
    server.close();
    for (const rId of createdReceiptIds) {
      await query('DELETE FROM goods_receipts WHERE id = $1', [rId]).catch(() => {});
    }
    for (const pId of createdProductIds) {
      await query('DELETE FROM products WHERE id = $1', [pId]).catch(() => {});
    }
    if (createdSupplierId) {
      await query('DELETE FROM suppliers WHERE id = $1', [createdSupplierId]).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]).catch(
        () => {}
      );
    }
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian E2E Issue #15 GAGAL:', err);
  process.exit(1);
});

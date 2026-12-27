import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { ServiceOrderService } from '../services/serviceOrderService.js';
import { StorageSiteService } from '../services/storageSiteService.js';
import { AppHttpError } from '../utils/errors.js';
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

async function getSiteBalances(siteId: string, variantId: string) {
  const res = await query(
    `SELECT current_stock, reserved_stock, soft_hold_stock
     FROM site_variant_stocks
     WHERE site_id = $1 AND variant_id = $2`,
    [siteId, variantId]
  );
  if (res.rowCount === 0) {
    return { current: 0, reserved: 0, softHold: 0 };
  }
  const r = res.rows[0];
  return {
    current: Number(r.current_stock || 0),
    reserved: Number(r.reserved_stock || 0),
    softHold: Number(r.soft_hold_stock || 0),
  };
}

async function runTests() {
  console.log('🧪 Memulai pengujian E2E Issue #33 (Service Orders P-..., Soft-Hold & PKP/TTP)...\n');
  await initializeDatabase();

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (err instanceof AppHttpError) {
      res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
      return;
    }
    res.status(500).json({ success: false, message: err?.message || 'Internal server error' });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

  const suffix = Date.now().toString().slice(-6);
  const createdUserIds: string[] = [];
  const createdSiteIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdReservationIds: string[] = [];
  let originalConfigTtl: number | null = null;

  async function createTestUser(role: 'owner' | 'kasir' | 'pelayanan') {
    const userId = generateUUIDv7();
    const sessId = generateUUIDv7();
    const pwdHash = await hashPassword('TestIssue33#123');
    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, $3, $4, $5, TRUE, 1)`,
      [userId, `u33_${role}_${suffix}`, `Uji #33 ${role} ${suffix}`, pwdHash, role]
    );
    createdUserIds.push(userId);
    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [sessId, userId, `ref-i33-${role}-${suffix}`]
    );
    const { token } = signAccessToken({ sub: userId, sid: sessId, tv: 1, role });
    return { userId, token };
  }

  try {
    const owner = await createTestUser('owner');
    const kasir = await createTestUser('kasir');
    const pelayanan = await createTestUser('pelayanan');

    // 1. Config endpoint
    const initialCfgRes = await httpJson(baseUrl, 'GET', '/service-orders/config', pelayanan.token);
    assert.equal(initialCfgRes.status, 200);
    originalConfigTtl = Number(initialCfgRes.body.data.soft_hold_ttl_minutes);
    assert(originalConfigTtl >= 1);

    const badCfgRes = await httpJson(baseUrl, 'PUT', '/service-orders/config', owner.token, {
      soft_hold_ttl_minutes: 0,
    });
    assert.equal(badCfgRes.status, 400);

    const updCfgRes = await httpJson(baseUrl, 'PUT', '/service-orders/config', owner.token, {
      soft_hold_ttl_minutes: 90,
    });
    assert.equal(updCfgRes.status, 200);
    assert.equal(updCfgRes.body.data.soft_hold_ttl_minutes, 90);
    console.log('✅ 1. Konfigurasi TTL soft-hold di store_settings berfungsi dan tervalidasi.');

    // 2. Siapkan 3 site terisolasi (1 MAIN_STORE, 2 WAREHOUSE) & 1 produk multi-satuan
    const storeSite = await StorageSiteService.createSite({
      code: `TKO33_${suffix}`,
      name: `Toko Utama Uji 33 ${suffix}`,
      site_type: 'MAIN_STORE',
    });
    const wh1Site = await StorageSiteService.createSite({
      code: `GDG33A_${suffix}`,
      name: `Gudang 1 Uji 33 ${suffix}`,
      site_type: 'WAREHOUSE',
    });
    const wh2Site = await StorageSiteService.createSite({
      code: `GDG33B_${suffix}`,
      name: `Gudang 2 Uji 33 ${suffix}`,
      site_type: 'WAREHOUSE',
    });
    createdSiteIds.push(storeSite.id, wh1Site.id, wh2Site.id);

    const product = await ProductService.createProduct(
      {
        name: `Keramik Granit E2E 33 ${suffix}`,
        has_variants: false,
        variants: [
          {
            variant_name: '60x60 Putih',
            sku: `SKU-33-${suffix}`,
            initial_stock: 10,
            min_stock: 2,
            site_id: storeSite.id,
            units: [
              {
                unit_name: 'dus',
                conversion_factor: 1,
                is_base_unit: true,
                buy_price: 90000,
                sell_price: 115000,
              },
              {
                unit_name: 'palet',
                conversion_factor: 10,
                is_base_unit: false,
                buy_price: 880000,
                sell_price: 1120000,
              },
            ],
          },
        ],
      },
      { userId: owner.userId, createdBy: 'Owner Uji 33', allowBuyPrice: true }
    );
    createdProductIds.push(product.id);
    const variantId = product.variants[0].id;

    // Tambah stok awal di wh1Site (30 dus = 3 palet) & wh2Site (20 dus = 2 palet) via stock adjust
    for (const [site, qty] of [
      [wh1Site, 30],
      [wh2Site, 20],
    ] as const) {
      const adjRes = await httpJson(baseUrl, 'POST', '/stock/adjust', owner.token, {
        variant_id: variantId,
        site_id: site.id,
        adjustment_mode: 'ADD',
        movement_type: 'MANUAL_ADJUSTMENT',
        amount: qty,
        notes: 'Stok awal test Issue #33',
      });
      assert.equal(adjRes.status, 200);
    }

    // Tandai stok fixture telah terverifikasi opname agar skenario guardrail anti double-sell diuji
    await query(
      `UPDATE site_variant_stocks
       SET is_stock_verified = TRUE,
           stock_verified_at = CURRENT_TIMESTAMP,
           stock_verified_by = 'Owner Uji 33'
       WHERE variant_id = $1`,
      [variantId]
    );

    // 3. Pelayanan buat nota P-... (menahan 7 dus di Toko + 1 palet (10 dus) di Gudang 1)
    const createOrder1Res = await httpJson(
      baseUrl,
      'POST',
      '/service-orders',
      pelayanan.token,
      {
        customer_name: 'Budi Kontraktor',
        customer_phone: '08123456789',
        notes: 'Order campuran toko & gudang',
        items: [
          {
            variant_id: variantId,
            fulfillment_site_id: storeSite.id,
            unit_name: 'dus',
            qty_unit: 7,
          },
          {
            variant_id: variantId,
            fulfillment_site_id: wh1Site.id,
            unit_name: 'palet',
            qty_unit: 1,
          },
        ],
      }
    );
    assert.equal(createOrder1Res.status, 201);
    const order1 = createOrder1Res.body.data;
    createdOrderIds.push(order1.id);
    assert.match(order1.queue_code, /^P-\d{3,}$/);
    assert.equal(order1.status, 'WAITING_CASHIER');
    assert.equal(order1.items.length, 2);

    // Cek soft_hold_stock naik tanpa memotong current_stock
    assert.deepEqual(await getSiteBalances(storeSite.id, variantId), {
      current: 10,
      reserved: 0,
      softHold: 7,
    });
    assert.deepEqual(await getSiteBalances(wh1Site.id, variantId), {
      current: 30,
      reserved: 0,
      softHold: 10,
    });

    // Anti double-sell: tablet kedua coba pesan 5 dus dari storeSite (sisa available hanya 3) -> harus ditolak 400
    const doubleSellRes = await httpJson(
      baseUrl,
      'POST',
      '/service-orders',
      pelayanan.token,
      {
        items: [
          {
            variant_id: variantId,
            fulfillment_site_id: storeSite.id,
            unit_name: 'dus',
            qty_unit: 5,
          },
        ],
      }
    );
    assert.equal(doubleSellRes.status, 400);
    assert.equal(doubleSellRes.body.code, 'STOCK_BELOW_RESERVED');

    // RBAC: Pelayanan tidak boleh confirm (403)
    const pelayananConfirmRes = await httpJson(
      baseUrl,
      'POST',
      `/service-orders/${order1.id}/confirm`,
      pelayanan.token,
      { mode: 'PICKUP_NOW' }
    );
    assert.equal(pelayananConfirmRes.status, 403);
    console.log('✅ 2. Pembuatan nota P-... menahan soft_hold_stock, mencegah double-sell, & patuh RBAC.');

    // 4. Batal manual -> soft_hold_stock lepas penuh & tablet kedua bisa memesan lagi
    const cancelRes = await httpJson(
      baseUrl,
      'POST',
      `/service-orders/${order1.id}/cancel`,
      pelayanan.token,
      { cancel_reason: 'Pembeli batal beli' }
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.data.status, 'CANCELLED');
    assert.deepEqual(await getSiteBalances(storeSite.id, variantId), {
      current: 10,
      reserved: 0,
      softHold: 0,
    });
    assert.deepEqual(await getSiteBalances(wh1Site.id, variantId), {
      current: 30,
      reserved: 0,
      softHold: 0,
    });
    console.log('✅ 3. Pembatalan manual nota melepaskan soft_hold_stock secara atomik.');

    // 5. Auto-expire test: buat nota lalu mundurkan expires_at ke masa lalu
    const createOrderExpRes = await httpJson(
      baseUrl,
      'POST',
      '/service-orders',
      pelayanan.token,
      {
        customer_name: 'Pelanggan Lewat Tempo',
        items: [
          {
            variant_id: variantId,
            fulfillment_site_id: storeSite.id,
            unit_name: 'dus',
            qty_unit: 4,
          },
        ],
      }
    );
    assert.equal(createOrderExpRes.status, 201);
    const orderExp = createOrderExpRes.body.data;
    createdOrderIds.push(orderExp.id);
    assert.deepEqual(await getSiteBalances(storeSite.id, variantId), {
      current: 10,
      reserved: 0,
      softHold: 4,
    });

    await query(
      `UPDATE service_orders SET expires_at = CURRENT_TIMESTAMP - INTERVAL '5 minutes' WHERE id = $1`,
      [orderExp.id]
    );

    // Lazy check saat GET -> otomatis berubah EXPIRED & soft_hold_stock kembali 0
    const expiredReadRes = await httpJson(
      baseUrl,
      'GET',
      `/service-orders/${orderExp.id}`,
      kasir.token
    );
    assert.equal(expiredReadRes.status, 200);
    assert.equal(expiredReadRes.body.data.status, 'EXPIRED');
    assert.deepEqual(await getSiteBalances(storeSite.id, variantId), {
      current: 10,
      reserved: 0,
      softHold: 0,
    });

    // Konfirmasi pada nota EXPIRED ditolak
    const confirmExpiredRes = await httpJson(
      baseUrl,
      'POST',
      `/service-orders/${orderExp.id}/confirm`,
      kasir.token,
      { mode: 'PICKUP_NOW' }
    );
    assert.equal(confirmExpiredRes.status, 409);

    // Cek juga scheduler method releaseExpiredServiceOrders() langsung
    const createOrderExp2Res = await httpJson(
      baseUrl,
      'POST',
      '/service-orders',
      pelayanan.token,
      {
        items: [
          {
            variant_id: variantId,
            fulfillment_site_id: wh2Site.id,
            unit_name: 'dus',
            qty_unit: 3,
          },
        ],
      }
    );
    assert.equal(createOrderExp2Res.status, 201);
    createdOrderIds.push(createOrderExp2Res.body.data.id);
    await query(
      `UPDATE service_orders SET expires_at = CURRENT_TIMESTAMP - INTERVAL '2 minutes' WHERE id = $1`,
      [createOrderExp2Res.body.data.id]
    );
    const sweepRes = await ServiceOrderService.releaseExpiredServiceOrders();
    assert(sweepRes.expired_ids.includes(createOrderExp2Res.body.data.id));
    assert.deepEqual(await getSiteBalances(wh2Site.id, variantId), {
      current: 20,
      reserved: 0,
      softHold: 0,
    });
    console.log('✅ 4. Auto-expire (lazy check & sweep periodik) melepas soft_hold_stock otomatis.');

    // 6. Konfirmasi PICKUP_NOW campuran (Toko Utama + Gudang 1 + Gudang 2) + koreksi qty via PUT
    const createMixRes = await httpJson(
      baseUrl,
      'POST',
      '/service-orders',
      pelayanan.token,
      {
        customer_name: 'Ibu Ani',
        items: [
          {
            variant_id: variantId,
            fulfillment_site_id: storeSite.id,
            unit_name: 'dus',
            qty_unit: 2,
          },
          {
            variant_id: variantId,
            fulfillment_site_id: wh1Site.id,
            unit_name: 'palet',
            qty_unit: 1,
          },
          {
            variant_id: variantId,
            fulfillment_site_id: wh2Site.id,
            unit_name: 'dus',
            qty_unit: 6,
          },
        ],
      }
    );
    assert.equal(createMixRes.status, 201);
    const mixOrder = createMixRes.body.data;
    createdOrderIds.push(mixOrder.id);

    // Kasir ubah qty Toko Utama dari 2 -> 3 dus sebelum confirm
    const updateMixRes = await httpJson(
      baseUrl,
      'PUT',
      `/service-orders/${mixOrder.id}`,
      kasir.token,
      {
        items: [
          {
            variant_id: variantId,
            fulfillment_site_id: storeSite.id,
            unit_name: 'dus',
            qty_unit: 3,
          },
          {
            variant_id: variantId,
            fulfillment_site_id: wh1Site.id,
            unit_name: 'palet',
            qty_unit: 1,
          },
          {
            variant_id: variantId,
            fulfillment_site_id: wh2Site.id,
            unit_name: 'dus',
            qty_unit: 6,
          },
        ],
      }
    );
    assert.equal(updateMixRes.status, 200);
    assert.deepEqual(await getSiteBalances(storeSite.id, variantId), {
      current: 10,
      reserved: 0,
      softHold: 3,
    });

    const confirmPickupRes = await httpJson(
      baseUrl,
      'POST',
      `/service-orders/${mixOrder.id}/confirm`,
      kasir.token,
      { mode: 'PICKUP_NOW' }
    );
    assert.equal(confirmPickupRes.status, 200);
    const confirmedMix = confirmPickupRes.body.data;
    assert.equal(confirmedMix.status, 'CONFIRMED');
    assert.equal(confirmedMix.fulfillment_mode, 'PICKUP_NOW');
    assert.equal(confirmedMix.pickup_tickets.length, 2);

    // Toko Utama: current_stock berkurang 3 (10 -> 7), softHold = 0
    assert.deepEqual(await getSiteBalances(storeSite.id, variantId), {
      current: 7,
      reserved: 0,
      softHold: 0,
    });
    const mvRes = await query(
      `SELECT movement_type, quantity_change, site_id, reference_no
       FROM stock_movements
       WHERE reference_no = $1 AND variant_id = $2`,
      [mixOrder.queue_code, variantId]
    );
    assert.equal(mvRes.rowCount, 1);
    assert.equal(mvRes.rows[0].movement_type, 'SALE_DEDUCT');
    assert.equal(Number(mvRes.rows[0].quantity_change), -3);
    assert.equal(mvRes.rows[0].site_id, storeSite.id);

    // Gudang 1 & Gudang 2: masing-masing dapat tiket PKP-... & soft_hold_stock tetap terjaga
    const tWh1 = confirmedMix.pickup_tickets.find((t: any) => t.site_id === wh1Site.id);
    const tWh2 = confirmedMix.pickup_tickets.find((t: any) => t.site_id === wh2Site.id);
    assert(tWh1 && tWh1.ticket_code.startsWith('PKP-') && tWh1.status === 'PENDING_PICKUP');
    assert(tWh2 && tWh2.ticket_code.startsWith('PKP-') && tWh2.status === 'PENDING_PICKUP');
    assert.equal(tWh1.items.length, 1);
    assert.equal(tWh1.items[0].qty_base, 10);
    assert.equal(tWh2.items.length, 1);
    assert.equal(tWh2.items[0].qty_base, 6);

    assert.deepEqual(await getSiteBalances(wh1Site.id, variantId), {
      current: 30,
      reserved: 0,
      softHold: 10,
    });
    assert.deepEqual(await getSiteBalances(wh2Site.id, variantId), {
      current: 20,
      reserved: 0,
      softHold: 6,
    });

    // Endpoint baca pickup-tickets by-code berfungsi untuk Issue #36
    const lookupTicketRes = await httpJson(
      baseUrl,
      'GET',
      `/pickup-tickets/by-code/${encodeURIComponent(tWh1.ticket_code)}`,
      pelayanan.token
    );
    assert.equal(lookupTicketRes.status, 200);
    assert.equal(lookupTicketRes.body.data.queue_code, mixOrder.queue_code);
    console.log('✅ 5. Konfirmasi PICKUP_NOW memotong Toko Utama (SALE_DEDUCT) & memecah PKP-... per Gudang.');

    // 7. Konfirmasi RESERVATION -> lepas soft_hold_stock lalu buat TTP-... atomik tanpa input ulang
    const createResOrder = await httpJson(
      baseUrl,
      'POST',
      '/service-orders',
      pelayanan.token,
      {
        customer_name: 'Pak Joko Proyek',
        customer_phone: '0899999999',
        items: [
          {
            variant_id: variantId,
            fulfillment_site_id: storeSite.id,
            unit_name: 'dus',
            qty_unit: 5,
          },
          {
            variant_id: variantId,
            fulfillment_site_id: wh2Site.id,
            unit_name: 'dus',
            qty_unit: 4,
          },
        ],
      }
    );
    assert.equal(createResOrder.status, 201);
    const resOrder = createResOrder.body.data;
    createdOrderIds.push(resOrder.id);

    const deadline = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    const confirmResModeRes = await httpJson(
      baseUrl,
      'POST',
      `/service-orders/${resOrder.id}/confirm`,
      kasir.token,
      {
        mode: 'RESERVATION',
        pickup_deadline: deadline,
        customer_address: 'Jl. Pembangunan No. 12',
      }
    );
    assert.equal(confirmResModeRes.status, 200);
    const confirmedResOrder = confirmResModeRes.body.data;
    assert.equal(confirmedResOrder.status, 'CONFIRMED');
    assert.equal(confirmedResOrder.fulfillment_mode, 'RESERVATION');
    assert.equal(confirmedResOrder.reservation_refs.length, 2);

    for (const rRef of confirmedResOrder.reservation_refs) {
      assert.match(rRef.reservation_code, /^TTP-\d{8}-[A-Z0-9]{4}$/);
      createdReservationIds.push(rRef.id);
    }

    // Saldo Toko Utama: softHold lepas (0), reserved = 5
    assert.deepEqual(await getSiteBalances(storeSite.id, variantId), {
      current: 7,
      reserved: 5,
      softHold: 0,
    });
    // Saldo Gudang 2: softHold tetap 6 (dari PKP sebelumnya), reserved bertambah 4
    assert.deepEqual(await getSiteBalances(wh2Site.id, variantId), {
      current: 20,
      reserved: 4,
      softHold: 6,
    });

    // Cek konsistensi agregat product_variants = SUM(site_variant_stocks)
    const pvCheck = await query(
      `SELECT pv.current_stock, pv.reserved_stock,
              COALESCE(SUM(svs.current_stock), 0) AS sum_current,
              COALESCE(SUM(svs.reserved_stock), 0) AS sum_reserved
       FROM product_variants pv
       LEFT JOIN site_variant_stocks svs ON svs.variant_id = pv.id
       WHERE pv.id = $1
       GROUP BY pv.id`,
      [variantId]
    );
    assert.equal(Number(pvCheck.rows[0].current_stock), Number(pvCheck.rows[0].sum_current));
    assert.equal(Number(pvCheck.rows[0].reserved_stock), Number(pvCheck.rows[0].sum_reserved));
    console.log('✅ 6. Konfirmasi RESERVATION menghasilkan kode TTP-... atomik & menjaga sinkronisasi agregat stok.');

    // 8. List & by-code lookup check
    const listRes = await httpJson(
      baseUrl,
      'GET',
      `/service-orders?search=${encodeURIComponent(mixOrder.queue_code)}`,
      kasir.token
    );
    assert.equal(listRes.status, 200);
    assert(listRes.body.data.some((o: any) => o.id === mixOrder.id));

    const byCodeRes = await httpJson(
      baseUrl,
      'GET',
      `/service-orders/by-code/${encodeURIComponent(resOrder.queue_code)}`,
      kasir.token
    );
    assert.equal(byCodeRes.status, 200);
    assert.equal(byCodeRes.body.data.id, resOrder.id);
    console.log('✅ 7. Endpoint daftar, ringkasan antrean, dan lookup by-code P-... lolos.');

    console.log('\n🎉 SELURUH PENGUJIAN ISSUE #33 LULUS 100%!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));

    if (originalConfigTtl !== null) {
      await ServiceOrderService.updateConfig(originalConfigTtl).catch(() => undefined);
    }
    if (createdOrderIds.length > 0) {
      await query('DELETE FROM warehouse_pickup_tickets WHERE order_id = ANY($1::uuid[])', [
        createdOrderIds,
      ]);
      await query('DELETE FROM service_orders WHERE id = ANY($1::uuid[])', [createdOrderIds]);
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
    if (createdSiteIds.length > 0) {
      await query('DELETE FROM storage_sites WHERE id = ANY($1::uuid[])', [createdSiteIds]);
    }
    if (createdUserIds.length > 0) {
      await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('❌ Pengujian Issue #33 GAGAL:', err);
  process.exit(1);
});

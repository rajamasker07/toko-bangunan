import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { ReservationCouponService } from '../services/reservationCouponService.js';
import { ReservationService } from '../services/reservationService.js';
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
  console.log('🧪 Memulai pengujian E2E Issue #42 (Kupon Pengambilan Titipan Gudang KPT-...)...\n');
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
  const createdReservationIds: string[] = [];
  let originalTtlHours: number | null = null;

  async function createTestUser(role: 'owner' | 'kasir' | 'gudang') {
    const userId = generateUUIDv7();
    const sessId = generateUUIDv7();
    const pwdHash = await hashPassword('TestIssue42#123');
    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, $3, $4, $5, TRUE, 1)`,
      [userId, `u42_${role}_${suffix}`, `Uji #42 ${role} ${suffix}`, pwdHash, role]
    );
    createdUserIds.push(userId);
    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [sessId, userId, `ref-i42-${role}-${suffix}`]
    );
    const { token } = signAccessToken({ sub: userId, sid: sessId, tv: 1, role });
    return { userId, token };
  }

  try {
    const owner = await createTestUser('owner');
    const kasir = await createTestUser('kasir');
    const gudang = await createTestUser('gudang');

    // 1. Config TTL jam
    const cfgGet = await httpJson(baseUrl, 'GET', '/reservation-coupons/config', kasir.token);
    assert.equal(cfgGet.status, 200);
    originalTtlHours = Number(cfgGet.body.data.ttl_hours);
    assert(originalTtlHours >= 1);

    const cfgForbidden = await httpJson(baseUrl, 'PUT', '/reservation-coupons/config', kasir.token, {
      ttl_hours: 6,
    });
    assert.equal(cfgForbidden.status, 403);

    const cfgBad = await httpJson(baseUrl, 'PUT', '/reservation-coupons/config', owner.token, {
      ttl_hours: 0,
    });
    assert.equal(cfgBad.status, 400);

    const cfgUpd = await httpJson(baseUrl, 'PUT', '/reservation-coupons/config', owner.token, {
      ttl_hours: 6,
    });
    assert.equal(cfgUpd.status, 200);
    assert.equal(cfgUpd.body.data.ttl_hours, 6);
    console.log('✅ 1. Konfigurasi TTL kupon KPT-... & guard RBAC lulus');

    // 2. Siapkan Toko Utama, Gudang, dan Produk
    const existingSites = await StorageSiteService.listSites({ isActive: true });
    let mainStore = existingSites.find((s) => s.site_type === 'MAIN_STORE');
    if (!mainStore) {
      mainStore = await StorageSiteService.createSite({
        code: `TOKO42_${suffix}`,
        name: `Toko Utama 42 ${suffix}`,
        site_type: 'MAIN_STORE',
      });
      createdSiteIds.push(mainStore.id);
    }

    const warehouse = await StorageSiteService.createSite({
      code: `GDG42_${suffix}`,
      name: `Gudang Uji 42 ${suffix}`,
      site_type: 'WAREHOUSE',
    });
    createdSiteIds.push(warehouse.id);

    const prod = await ProductService.createProduct(
      {
        name: `Semen Uji #42 ${suffix}`,
        sku: `SKU-I42-${suffix}`,
        has_variants: false,
        variants: [
          {
            variant_name: '50kg',
            sku: `SKU-I42-VAR-${suffix}`,
            initial_stock: 50,
            min_stock: 5,
            site_id: warehouse.id,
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
      },
      { userId: owner.userId, createdBy: 'Owner Uji 42', allowBuyPrice: true }
    );
    createdProductIds.push(prod.id);
    const variantId = prod.variants[0].id;

    // Tambah stok di Toko Utama juga
    await query(
      `INSERT INTO site_variant_stocks (id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock)
       VALUES ($1, $2, $3, 15, 0, 0)
       ON CONFLICT (site_id, variant_id) DO UPDATE SET current_stock = 15, reserved_stock = 0, soft_hold_stock = 0`,
      [generateUUIDv7(), mainStore.id, variantId]
    );
    const checkMainStock = await query(
      `SELECT current_stock FROM site_variant_stocks WHERE site_id = $1 AND variant_id = $2`,
      [mainStore.id, variantId]
    );
    assert.equal(Number(checkMainStock.rows[0]?.current_stock || 0), 15);

    const deadline = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);

    // 3. Tolak terbit kupon untuk TTP-... di MAIN_STORE
    const mainRes = await ReservationService.createReservation({
      site_id: mainStore.id,
      customer_name: 'Pelanggan Toko Utama',
      pickup_deadline: deadline,
      user_id: kasir.userId,
      created_by: 'Kasir Uji',
      items: [{ variant_id: variantId, unit_name: 'Sak', qty_ordered_unit: 5 }],
    });
    assert(mainRes);
    createdReservationIds.push(mainRes.id);

    const rejectMainCoupon = await httpJson(
      baseUrl,
      'POST',
      `/reservations/${mainRes.id}/coupons`,
      kasir.token,
      {
        receiver_name: 'Pak Joko',
        items: [{ item_id: mainRes.items[0].id, qty_coupon_base: 2 }],
      }
    );
    assert.equal(rejectMainCoupon.status, 400);
    assert.equal(rejectMainCoupon.body.code, 'COUPON_REQUIRES_WAREHOUSE_SITE');
    console.log('✅ 2. Penerbitan kupon ditolak untuk TTP-... berlokasi Toko Utama');

    // 4. Buat TTP-... di Gudang (20 Sak), terbit Kupon A parsial (8 Sak)
    const whRes = await ReservationService.createReservation({
      site_id: warehouse.id,
      customer_name: 'Kontraktor Gudang',
      pickup_deadline: deadline,
      user_id: kasir.userId,
      created_by: 'Kasir Uji',
      items: [{ variant_id: variantId, unit_name: 'Sak', qty_ordered_unit: 20 }],
    });
    assert(whRes);
    createdReservationIds.push(whRes.id);
    const whItemId = whRes.items[0].id;

    const beforeIssueBal = await getSiteBalances(warehouse.id, variantId);
    assert.equal(beforeIssueBal.current, 50);
    assert.equal(beforeIssueBal.reserved, 20);

    const couponARes = await httpJson(
      baseUrl,
      'POST',
      `/reservations/${whRes.id}/coupons`,
      kasir.token,
      {
        receiver_name: 'Sopir Budi',
        vehicle_plate: 'B 9999 KPT',
        items: [{ item_id: whItemId, qty_coupon_base: 8 }],
      },
      { 'Idempotency-Key': `idem-issue-${suffix}` }
    );
    assert.equal(couponARes.status, 201);
    const couponA = couponARes.body.data;
    assert(couponA.coupon_code.startsWith('KPT-'));
    assert.equal(couponA.status, 'PENDING_PICKUP');
    assert.equal(couponA.total_qty_coupon_base, 8);

    // Pastikan stok fisik & reserved Gudang tidak berubah saat terbit kupon
    const afterIssueBal = await getSiteBalances(warehouse.id, variantId);
    assert.equal(afterIssueBal.current, 50);
    assert.equal(afterIssueBal.reserved, 20);

    // Cek saldo bebas di detail TTP-...
    const ttpDetail1 = await httpJson(baseUrl, 'GET', `/reservations/${whRes.id}`, kasir.token);
    assert.equal(ttpDetail1.status, 200);
    assert.equal(Number(ttpDetail1.body.data.items[0].qty_active_coupons_base), 8);
    assert.equal(Number(ttpDetail1.body.data.items[0].available_for_coupon_base), 12);
    console.log('✅ 3. Kupon parsial KPT-... terbit tanpa potong fisik & mengunci saldo 8 Sak (sisa bebas 12)');

    // 5. Guard saldo: tolak kupon > 12 Sak & tolak pickup darurat > 12 Sak, izinkan pickup darurat 2 Sak
    const overCoupon = await httpJson(
      baseUrl,
      'POST',
      `/reservations/${whRes.id}/coupons`,
      kasir.token,
      {
        receiver_name: 'Sopir Lain',
        items: [{ item_id: whItemId, qty_coupon_base: 13 }],
      }
    );
    assert.equal(overCoupon.status, 409);
    assert.equal(overCoupon.body.code, 'COUPON_QTY_EXCEEDS_AVAILABLE');

    const overDirectPickup = await httpJson(
      baseUrl,
      'POST',
      `/reservations/${whRes.id}/pickup`,
      gudang.token,
      {
        receiver_name: 'Darurat Over',
        items: [{ item_id: whItemId, qty_picked_up_base: 15 }],
      }
    );
    assert.equal(overDirectPickup.status, 409);
    assert.equal(overDirectPickup.body.code, 'RESERVATION_LOCKED_BY_COUPONS');

    const okDirectPickup = await httpJson(
      baseUrl,
      'POST',
      `/reservations/${whRes.id}/pickup`,
      gudang.token,
      {
        receiver_name: 'Darurat Aman',
        items: [{ item_id: whItemId, qty_picked_up_base: 2 }],
      }
    );
    assert.equal(okDirectPickup.status, 200);
    // Sisa TTP: 20 - 2 = 18; terkunci kupon A: 8; sisa bebas: 10
    assert.equal(Number(okDirectPickup.body.data.items[0].remaining_base), 18);
    assert.equal(Number(okDirectPickup.body.data.items[0].available_for_coupon_base), 10);
    console.log('✅ 4. Guard pickup langsung & guard terbit kupon melebihi saldo bebas lulus');

    // 6. Lookup QR by-code & Tebus Aktual Kupon A (qty_actual = 6 < 8) + Idempotency replay
    const lookupRes = await httpJson(
      baseUrl,
      'GET',
      `/reservation-coupons/by-code/${couponA.coupon_code}`,
      gudang.token
    );
    assert.equal(lookupRes.status, 200);
    assert.equal(lookupRes.body.data.id, couponA.id);

    const redeemPayload = {
      receiver_name: 'Sopir Budi (Koreksi)',
      vehicle_plate: 'B 8888 XYZ',
      items: [
        {
          coupon_item_id: couponA.items[0].id,
          qty_actual_loaded_base: 6,
        },
      ],
    };

    const redeemRes = await httpJson(
      baseUrl,
      'POST',
      `/reservation-coupons/${couponA.coupon_code}/redeem`,
      gudang.token,
      redeemPayload,
      { 'Idempotency-Key': `idem-redeem-${suffix}` }
    );
    assert.equal(redeemRes.status, 200);
    assert.equal(redeemRes.body.data.status, 'COMPLETED');
    assert.equal(redeemRes.body.data.receiver_name, 'Sopir Budi (Koreksi)');
    assert.equal(redeemRes.body.data.total_qty_actual_loaded_base, 6);
    assert.equal(redeemRes.body.data.items[0].qty_unloaded_returned_base, 2);
    assert(redeemRes.body.data.pickup_log_id);

    // Replay idempotency key tidak memotong stok dua kali
    const replayRedeem = await httpJson(
      baseUrl,
      'POST',
      `/reservation-coupons/${couponA.coupon_code}/redeem`,
      gudang.token,
      redeemPayload,
      { 'Idempotency-Key': `idem-redeem-${suffix}` }
    );
    assert.equal(replayRedeem.status, 200);

    // Stok Gudang: awal 50, pickup darurat 2, tebus kupon 6 => 42; reserved: 20 - 2 - 6 = 12
    const afterRedeemBal = await getSiteBalances(warehouse.id, variantId);
    assert.equal(afterRedeemBal.current, 42);
    assert.equal(afterRedeemBal.reserved, 12);

    // Selisih 2 Sak dari Kupon A kembali ke saldo bebas TTP (10 + 2 = 12)
    const ttpAfterRedeem = await httpJson(baseUrl, 'GET', `/reservations/${whRes.id}`, kasir.token);
    assert.equal(Number(ttpAfterRedeem.body.data.items[0].qty_picked_up_base), 8); // 2 + 6
    assert.equal(Number(ttpAfterRedeem.body.data.items[0].qty_active_coupons_base), 0);
    assert.equal(Number(ttpAfterRedeem.body.data.items[0].available_for_coupon_base), 12);
    console.log('✅ 5. Tebus aktual (6 < 8) memotong fisik 6 Sak, selisih 2 Sak kembali ke TTP, idempotency aman');

    // 7. Pembatalan manual kupon melepas kunci saldo
    const couponBRes = await httpJson(
      baseUrl,
      'POST',
      `/reservations/${whRes.id}/coupons`,
      kasir.token,
      {
        receiver_name: 'Sopir C',
        items: [{ item_id: whItemId, qty_coupon_base: 5 }],
      }
    );
    assert.equal(couponBRes.status, 201);
    const couponB = couponBRes.body.data;

    const cancelBRes = await httpJson(
      baseUrl,
      'POST',
      `/reservation-coupons/${couponB.id}/cancel`,
      kasir.token,
      { cancel_reason: 'Salah input sopir' }
    );
    assert.equal(cancelBRes.status, 200);
    assert.equal(cancelBRes.body.data.status, 'CANCELLED');

    const ttpAfterCancelB = await httpJson(baseUrl, 'GET', `/reservations/${whRes.id}`, kasir.token);
    assert.equal(Number(ttpAfterCancelB.body.data.items[0].available_for_coupon_base), 12);
    console.log('✅ 6. Pembatalan manual kupon mengembalikan saldo kunci ke TTP');

    // 8. Auto-expire TTL & tolak redeem kupon kadaluarsa
    const couponCRes = await httpJson(
      baseUrl,
      'POST',
      `/reservations/${whRes.id}/coupons`,
      kasir.token,
      {
        receiver_name: 'Sopir Expire',
        items: [{ item_id: whItemId, qty_coupon_base: 7 }],
      }
    );
    assert.equal(couponCRes.status, 201);
    const couponC = couponCRes.body.data;

    // Paksa expires_at mundur ke masa lalu
    await query(
      `UPDATE reservation_pickup_coupons
       SET expires_at = CURRENT_TIMESTAMP - INTERVAL '10 minutes'
       WHERE id = $1`,
      [couponC.id]
    );

    const redeemExpired = await httpJson(
      baseUrl,
      'POST',
      `/reservation-coupons/${couponC.id}/redeem`,
      gudang.token,
      {}
    );
    assert.equal(redeemExpired.status, 409);
    assert.equal(redeemExpired.body.code, 'COUPON_EXPIRED');

    const ttpAfterExpire = await httpJson(baseUrl, 'GET', `/reservations/${whRes.id}`, kasir.token);
    assert.equal(Number(ttpAfterExpire.body.data.items[0].available_for_coupon_base), 12);

    const listRes = await httpJson(
      baseUrl,
      'GET',
      `/reservation-coupons?reservationId=${whRes.id}`,
      kasir.token
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.length, 3);
    console.log('✅ 7. Auto-expire TTL melepas kunci saldo & menolak redeem kupon kadaluarsa');

    console.log('\n🎉 Seluruh pengujian Issue #42 LULUS!');
  } finally {
    if (originalTtlHours !== null) {
      await ReservationCouponService.updateConfig(originalTtlHours, null).catch(() => {});
    }
    if (createdReservationIds.length > 0) {
      await query('DELETE FROM stock_reservations WHERE id = ANY($1::uuid[])', [
        createdReservationIds,
      ]).catch(() => {});
    }
    if (createdProductIds.length > 0) {
      await query(
        `DELETE FROM stock_movements WHERE product_id = ANY($1::uuid[])`,
        [createdProductIds]
      ).catch(() => {});
      await query('DELETE FROM products WHERE id = ANY($1::uuid[])', [createdProductIds]).catch(
        () => {}
      );
    }
    if (createdSiteIds.length > 0) {
      await query('DELETE FROM storage_sites WHERE id = ANY($1::uuid[])', [createdSiteIds]).catch(
        () => {}
      );
    }
    if (createdUserIds.length > 0) {
      await query('DELETE FROM idempotency_keys WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]).catch(() => {});
      await query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]).catch(() => {});
    }
    server.close();
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('❌ Pengujian Issue #42 GAGAL:', err);
  process.exit(1);
});

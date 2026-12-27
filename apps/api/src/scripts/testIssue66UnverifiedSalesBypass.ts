import assert from 'node:assert/strict';
import { pool, query } from '../config/db.js';
import { StockController } from '../controllers/stockController.js';
import { initializeDatabase } from '../db/init.js';
import { ProductService } from '../services/productService.js';
import { ReservationCouponService } from '../services/reservationCouponService.js';
import { ReservationService } from '../services/reservationService.js';
import { ServiceOrderService } from '../services/serviceOrderService.js';
import { SiteStockService } from '../services/siteStockService.js';
import { StockService } from '../services/stockService.js';
import { StorageSiteService } from '../services/storageSiteService.js';
import { AppHttpError } from '../utils/errors.js';
import { hashPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';

async function assertRejectsWith(
  fn: () => Promise<unknown>,
  expectedCodeOrMsg: string,
  label: string
): Promise<void> {
  let caught: any = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert(caught, `Seharusnya gagal: ${label}`);
  const code = caught instanceof AppHttpError ? caught.code : '';
  const msg = String(caught?.message || '');
  assert(
    code === expectedCodeOrMsg || msg.includes(expectedCodeOrMsg),
    `Expected error "${expectedCodeOrMsg}" untuk [${label}], aktual: code=${code}, msg=${msg}`
  );
}

function createMockRes() {
  const state: { statusCode: number; body: any } = { statusCode: 200, body: null };
  const res: any = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: any) {
      state.body = payload;
      return res;
    },
    setHeader() {},
  };
  return { res, state };
}

async function run() {
  console.log('🧪 Memulai pengujian Issue #66 (Penjualan tanpa blokir stok minus untuk produk Belum Opname)...');

  await initializeDatabase();

  const suffix = Date.now().toString().slice(-6);
  const adminUserId = generateUUIDv7();
  const gudangUserId = generateUUIDv7();
  const pwdHash = await hashPassword('TestIssue66#123');
  let mainStoreId: string | null = null;
  let warehouseId: string | null = null;
  let productId: string | null = null;
  let variantId: string | null = null;
  const createdOrderIds: string[] = [];
  const createdTicketIds: string[] = [];
  const createdReservationIds: string[] = [];
  const createdCouponIds: string[] = [];

  try {
    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, $3, $4, 'admin', TRUE, 1),
              ($5, $6, $7, $4, 'gudang', TRUE, 1)`,
      [
        adminUserId,
        `adm66_${suffix}`,
        `Admin 66 ${suffix}`,
        pwdHash,
        gudangUserId,
        `gdg66_${suffix}`,
        `Gudang 66 ${suffix}`,
      ]
    );

    mainStoreId = generateUUIDv7();
    warehouseId = generateUUIDv7();
    await query(
      `INSERT INTO storage_sites (id, code, name, site_type, is_default, is_active)
       VALUES ($1, $2, $3, 'MAIN_STORE', FALSE, TRUE),
              ($4, $5, $6, 'WAREHOUSE', FALSE, TRUE)`,
      [
        mainStoreId,
        `TKO66_${suffix}`,
        `Toko Uji 66 ${suffix}`,
        warehouseId,
        `GDG66_${suffix}`,
        `Gudang Uji 66 ${suffix}`,
      ]
    );

    // 1. Produk baru otomatis berstatus Belum Opname (is_stock_verified = FALSE)
    const createdProduct: any = await ProductService.createProduct({
      name: `Semen Uji #66 ${suffix}`,
      sku: `SKU-66-${suffix}`,
      is_active: true,
      has_variants: false,
      variants: [
        {
          variant_name: '50kg',
          sku: `SKU-66-V-${suffix}`,
          current_stock: 0,
          min_stock: 2,
          units: [
            {
              unit_name: 'Sak',
              conversion_factor: 1,
              is_base_unit: true,
              buy_price: 55000,
              sell_price: 65000,
            },
          ],
        },
      ],
    } as any);

    productId = String(createdProduct.id);
    variantId = String(createdProduct.variants[0].id);

    const siteStocksInitial = createdProduct.variants[0].site_stocks || [];
    const mainSiteMeta = siteStocksInitial.find((s: any) => s.site_id === mainStoreId);
    const whSiteMeta = siteStocksInitial.find((s: any) => s.site_id === warehouseId);
    assert(mainSiteMeta, 'Subquery site_stocks harus memuat Toko Uji');
    assert.equal(mainSiteMeta.is_stock_verified, false, 'Produk baru wajib is_stock_verified=false');
    assert.equal(whSiteMeta?.is_stock_verified, false, 'Lokasi gudang juga wajib is_stock_verified=false');
    console.log('✅ 1. Produk baru terinisialisasi dengan is_stock_verified = FALSE di seluruh lokasi.');

    // 2. Penyesuaian manual (non-penjualan) tetap ditolak meski Belum Opname
    await assertRejectsWith(
      () =>
        StockService.adjustStock({
          variant_id: variantId!,
          site_id: mainStoreId!,
          adjustment_mode: 'SUBTRACT',
          amount: 1,
          movement_type: 'MANUAL_ADJUSTMENT',
          notes: 'Uji manual subtract ke minus',
          user_id: adminUserId,
          created_by: 'Admin 66',
        }),
      'NEGATIVE_STOCK_NOT_ALLOWED',
      'Manual SUBTRACT pada stok 0 Belum Opname'
    );
    console.log('✅ 2. Jalur penyesuaian stok manual tetap menolak stok negatif meski Belum Opname.');

    const actor = { userId: adminUserId, fullName: `Admin 66 ${suffix}`, role: 'admin' };

    // 3. ServiceOrder PICKUP_NOW (MAIN_STORE + WAREHOUSE) sukses menembus stok minus untuk Belum Opname
    const order1 = await ServiceOrderService.createOrder(
      {
        customer_name: 'Pelanggan 66A',
        items: [
          {
            variant_id: variantId!,
            fulfillment_site_id: mainStoreId!,
            unit_name: 'Sak',
            qty_unit: 3,
          },
          {
            variant_id: variantId!,
            fulfillment_site_id: warehouseId!,
            unit_name: 'Sak',
            qty_unit: 4,
          },
        ],
      },
      actor
    );
    createdOrderIds.push(order1.id);

    const confirmed1 = await ServiceOrderService.confirmOrder(
      order1.id,
      { mode: 'PICKUP_NOW' },
      actor
    );
    assert.equal(confirmed1.status, 'CONFIRMED');
    const ticket1 = confirmed1.pickup_tickets?.[0];
    assert(ticket1, 'Tiket PKP-... gudang harus terbit');
    createdTicketIds.push(ticket1.id);

    // Handover bertahap 2 sak lalu 2 sak di gudang
    const orderItemWh = (confirmed1.items || []).find(
      (i) => i.fulfillment_site_id === warehouseId
    );
    assert(orderItemWh, 'Item gudang harus ada');
    const afterTrip1 = await ServiceOrderService.handoverPickupTicket(
      ticket1.id,
      {
        receiver_name: 'Sopir 66',
        items: [{ order_item_id: orderItemWh.id, qty_unit: 2 }],
      },
      actor
    );
    assert.equal(afterTrip1.status, 'PARTIAL_PICKUP');

    const afterTrip2 = await ServiceOrderService.completePickupTicket(
      ticket1.id,
      { receiver_name: 'Sopir 66' },
      actor
    );
    assert.equal(afterTrip2.status, 'COMPLETED');

    const siteRowsAfterOrder1 = await StorageSiteService.getVariantSiteStocks(variantId!);
    const mainAfter1 = siteRowsAfterOrder1.find((s) => s.site_id === mainStoreId)!;
    const whAfter1 = siteRowsAfterOrder1.find((s) => s.site_id === warehouseId)!;
    assert.equal(mainAfter1.current_stock, -3, 'Stok Toko Utama menjadi -3');
    assert.equal(mainAfter1.is_stock_verified, false);
    assert.equal(whAfter1.current_stock, -4, 'Stok Gudang menjadi -4');
    assert.equal(whAfter1.soft_hold_stock, 0);

    // Pembatalan nota baru pada stok yang sudah minus (-3) juga harus tetap mulus
    const orderCancel = await ServiceOrderService.createOrder(
      {
        customer_name: 'Pelanggan Batal 66',
        items: [
          {
            variant_id: variantId!,
            fulfillment_site_id: mainStoreId!,
            unit_name: 'Sak',
            qty_unit: 2,
          },
        ],
      },
      actor
    );
    createdOrderIds.push(orderCancel.id);
    const cancelled = await ServiceOrderService.cancelOrder(
      orderCancel.id,
      'Batal beli',
      actor
    );
    assert.equal(cancelled.status, 'CANCELLED');
    console.log('✅ 3. Nota Pelayanan (P-...), SALE_DEDUCT Toko, Handover PKP-... Gudang, & pembatalan berjalan tanpa blokir pada stok negatif Belum Opname.');

    // 4. Reservasi (TTP-...) + Kupon (KPT-...) + Pickup langsung pada stok negatif Belum Opname
    const deadline = new Date(Date.now() + 3 * 86400_000);
    const res1 = await ReservationService.createReservation({
      site_id: warehouseId!,
      customer_name: 'Kontraktor 66',
      pickup_deadline: deadline,
      created_by: actor.fullName,
      user_id: actor.userId,
      items: [
        {
          product_id: productId!,
          variant_id: variantId!,
          unit_name: 'Sak',
          conversion_factor: 1,
          qty_ordered_unit: 5,
          qty_reserved_base: 5,
        },
      ],
    });
    assert(res1, 'Reservasi harus berhasil dibuat pada stok Belum Opname');
    createdReservationIds.push(res1.id);
    const resItemId = res1.items[0].id;

    // Tebus 2 sak via Kupon KPT-...
    const coupon = await ReservationCouponService.issueCoupon(
      res1.id,
      {
        receiver_name: 'Mandor 66',
        items: [{ item_id: resItemId, qty_coupon_base: 2 }],
      },
      actor
    );
    createdCouponIds.push(coupon.id);

    const redeemed = await ReservationCouponService.redeemCoupon(
      coupon.id,
      { receiver_name: 'Mandor 66' },
      actor
    );
    assert.equal(redeemed.status, 'COMPLETED');

    // Pickup langsung 3 sak sisa via ReservationService.recordPickup
    const pickedRes = await ReservationService.pickupReservation(res1.id, {
      receiver_name: 'Mandor 66',
      handed_by: actor.fullName,
      user_id: actor.userId,
      items: [{ item_id: resItemId, qty_picked_up_base: 3 }],
    });
    assert.equal(pickedRes?.status, 'COMPLETED');

    const whAfterRes = (await StorageSiteService.getVariantSiteStocks(variantId!)).find(
      (s) => s.site_id === warehouseId
    )!;
    assert.equal(whAfterRes.current_stock, -9, 'Stok Gudang menjadi -4 - 5 = -9');
    assert.equal(whAfterRes.reserved_stock, 0);
    console.log('✅ 4. Reservasi (TTP-...), tebus Kupon (KPT-...), & pickup langsung berhasil pada stok negatif Belum Opname.');

    // 5. Setelah lokasi diverifikasi opname (is_stock_verified = TRUE, current_stock = 2), guardrail ketat kembali aktif!
    await query(
      `UPDATE site_variant_stocks
       SET current_stock = 2,
           is_stock_verified = TRUE,
           stock_verified_at = CURRENT_TIMESTAMP,
           stock_verified_by = 'Tester 66'
       WHERE site_id = $1 AND variant_id = $2`,
      [mainStoreId, variantId]
    );
    const clientSync = await pool.connect();
    try {
      await clientSync.query('BEGIN');
      await SiteStockService.syncVariantAggregateStock(clientSync, variantId!);
      await clientSync.query('COMMIT');
    } finally {
      clientSync.release();
    }

    await assertRejectsWith(
      () =>
        ServiceOrderService.createOrder(
          {
            customer_name: 'Pelanggan Over 66',
            items: [
              {
                variant_id: variantId!,
                fulfillment_site_id: mainStoreId!,
                unit_name: 'Sak',
                qty_unit: 3,
              },
            ],
          },
          actor
        ),
      'STOCK_BELOW_RESERVED',
      'Nota melebihi stok pada lokasi Sudah Opname'
    );

    await assertRejectsWith(
      () =>
        ReservationService.createReservation({
          site_id: mainStoreId!,
          customer_name: 'Pelanggan Res Over 66',
          pickup_deadline: deadline,
          items: [
            {
              product_id: productId!,
              variant_id: variantId!,
              unit_name: 'Sak',
              conversion_factor: 1,
              qty_ordered_unit: 3,
              qty_reserved_base: 3,
            },
          ],
        }),
      'tidak mencukupi',
      'Reservasi melebihi stok pada lokasi Sudah Opname'
    );
    console.log('✅ 5. Begitu is_stock_verified = TRUE, penjualan melebihi stok tersedia langsung ditolak ketat.');

    // 6. Endpoint Admin reset-verification: tolak gudang (403), izinkan admin (200) -> kembali Belum Opname
    const mockForbidden = createMockRes();
    await StockController.resetVerification(
      {
        user: { id: gudangUserId, full_name: 'Gudang 66', role: 'gudang' },
        body: { variant_id: variantId, site_id: mainStoreId },
      } as any,
      mockForbidden.res
    );
    assert.equal(mockForbidden.state.statusCode, 403);
    assert.equal(mockForbidden.state.body?.code, 'FORBIDDEN_RESET_STOCK_VERIFICATION');

    const mockAllowed = createMockRes();
    await StockController.resetVerification(
      {
        user: { id: adminUserId, full_name: 'Admin 66', role: 'admin' },
        body: { variant_id: variantId, site_id: mainStoreId, reason: 'Hitung ulang rak toko' },
      } as any,
      mockAllowed.res
    );
    assert.equal(mockAllowed.state.statusCode, 200);
    assert.equal(mockAllowed.state.body?.data?.siteAfter?.is_stock_verified, false);
    assert.equal(mockAllowed.state.body?.data?.siteAfter?.stock_verified_at, null);
    console.log('✅ 6. Endpoint Admin reset-verification memvalidasi RBAC & mereset status ke Belum Opname.');

    console.log('\n🎉 testIssue66UnverifiedSalesBypass PASSED!');
  } finally {
    if (createdCouponIds.length > 0) {
      await query(`DELETE FROM reservation_pickup_coupons WHERE id = ANY($1::uuid[])`, [
        createdCouponIds,
      ]);
    }
    if (createdTicketIds.length > 0) {
      await query(`DELETE FROM warehouse_pickup_tickets WHERE id = ANY($1::uuid[])`, [
        createdTicketIds,
      ]);
    }
    if (createdReservationIds.length > 0) {
      await query(`DELETE FROM stock_reservation_pickups WHERE reservation_id = ANY($1::uuid[])`, [
        createdReservationIds,
      ]);
      await query(`DELETE FROM stock_reservation_items WHERE reservation_id = ANY($1::uuid[])`, [
        createdReservationIds,
      ]);
      await query(`DELETE FROM stock_reservations WHERE id = ANY($1::uuid[])`, [
        createdReservationIds,
      ]);
    }
    if (createdOrderIds.length > 0) {
      await query(`DELETE FROM service_order_items WHERE order_id = ANY($1::uuid[])`, [
        createdOrderIds,
      ]);
      await query(`DELETE FROM service_orders WHERE id = ANY($1::uuid[])`, [createdOrderIds]);
    }
    if (variantId) {
      await query(`DELETE FROM stock_movements WHERE variant_id = $1`, [variantId]);
      await query(`DELETE FROM site_variant_stocks WHERE variant_id = $1`, [variantId]);
      await query(`DELETE FROM variant_units WHERE variant_id = $1`, [variantId]);
      await query(`DELETE FROM product_variants WHERE id = $1`, [variantId]);
    }
    if (productId) {
      await query(`DELETE FROM products WHERE id = $1`, [productId]);
    }
    if (mainStoreId || warehouseId) {
      const siteIds = [mainStoreId, warehouseId].filter(Boolean);
      await query(`DELETE FROM storage_sites WHERE id = ANY($1::uuid[])`, [siteIds]);
    }
    await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[adminUserId, gudangUserId]]);
    await pool.end();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ testIssue66UnverifiedSalesBypass FAILED:', err);
    process.exit(1);
  });

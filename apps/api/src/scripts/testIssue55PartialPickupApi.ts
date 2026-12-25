import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ServiceOrderService } from '../services/serviceOrderService.js';
import { signAccessToken } from '../utils/jwt.js';
import { hashPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';

async function httpJson(
  baseUrl: string,
  method: string,
  reqPath: string,
  token: string,
  body?: unknown,
  extraHeaders?: Record<string, string>
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(extraHeaders || {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json();
  return { status: response.status, body: json };
}

async function run() {
  console.log('🧪 Memulai pengujian Issue #55 (Partial Handover, Potong Stok per Trip & Auto-Convert EOD)...');
  await initializeDatabase();

  const suffix = Date.now().toString().slice(-6);
  const userId = generateUUIDv7();
  const sessId = generateUUIDv7();
  const siteId = generateUUIDv7();
  const productId = generateUUIDv7();
  const variantId = generateUUIDv7();
  const unitBaseId = generateUUIDv7();
  const unitPackId = generateUUIDv7();
  const createdOrderIds: string[] = [];
  const createdReservationIds: string[] = [];

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert(address && typeof address !== 'string', 'Gagal membuka server HTTP uji');
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

  try {
    const pwdHash = await hashPassword('TestIssue55#123');
    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, $3, $4, 'owner', TRUE, 1)`,
      [userId, `e2e_i55_${suffix}`, `Petugas Uji 55 ${suffix}`, pwdHash]
    );
    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [sessId, userId, `ref-i55-${suffix}`]
    );
    const { token } = signAccessToken({
      sub: userId,
      sid: sessId,
      tv: 1,
      role: 'owner',
    });

    await query(
      `INSERT INTO storage_sites (id, code, name, site_type, is_default, is_active)
       VALUES ($1, $2, $3, 'WAREHOUSE', FALSE, TRUE)`,
      [siteId, `GDG55_${suffix}`, `Gudang Uji 55 ${suffix}`]
    );
    await query(
      `INSERT INTO products (id, name, sku, has_variants, is_active)
       VALUES ($1, $2, $3, FALSE, TRUE)`,
      [productId, `Semen Uji 55 ${suffix}`, `SKU-P55-${suffix}`]
    );
    await query(
      `INSERT INTO product_variants (id, product_id, variant_name, sku, current_stock, reserved_stock, is_active)
       VALUES ($1, $2, '50kg', $3, 100, 0, TRUE)`,
      [variantId, productId, `SKU-V55-${suffix}`]
    );
    await query(
      `INSERT INTO variant_units (id, variant_id, unit_name, conversion_factor, is_base_unit, sell_price)
       VALUES ($1, $2, 'Sak', 1, TRUE, 70000),
              ($3, $2, 'Palet', 10, FALSE, 680000)`,
      [unitBaseId, variantId, unitPackId]
    );
    await query(
      `INSERT INTO site_variant_stocks (id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock)
       VALUES ($1, $2, $3, 100, 0, 0)`,
      [generateUUIDv7(), siteId, variantId]
    );

    const createAndConfirmOrder = async (qtyUnit: number, unitName: string, customerName: string) => {
      const created = await httpJson(baseUrl, 'POST', '/service-orders', token, {
        customer_name: customerName,
        customer_phone: '081234567890',
        items: [{ variant_id: variantId, fulfillment_site_id: siteId, unit_name: unitName, qty_unit: qtyUnit }],
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      createdOrderIds.push(created.body.data.id);

      const confirmed = await httpJson(baseUrl, 'POST', `/service-orders/${created.body.data.id}/confirm`, token, {
        mode: 'PICKUP_NOW',
        customer_name: customerName,
      });
      assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
      assert.equal(confirmed.body.data.pickup_tickets.length, 1);
      return confirmed.body.data.pickup_tickets[0];
    };

    const getSiteStock = async () => {
      const res = await query(
        `SELECT current_stock::float8 AS current_stock,
                reserved_stock::float8 AS reserved_stock,
                soft_hold_stock::float8 AS soft_hold_stock
         FROM site_variant_stocks
         WHERE site_id = $1 AND variant_id = $2`,
        [siteId, variantId]
      );
      return res.rows[0];
    };

    // 1. Multi-trip partial handover: 10 Sak -> Trip #1 (3 Sak) -> Trip #2 (7 Sak)
    const ticket1 = await createAndConfirmOrder(10, 'Sak', `Budi Multi Trip ${suffix}`);
    const orderItemId1 = ticket1.items[0].order_item_id;

    let stock = await getSiteStock();
    assert.equal(stock.current_stock, 100);
    assert.equal(stock.soft_hold_stock, 10);

    // Validasi qty <= 0 ditolak
    const zeroRes = await httpJson(baseUrl, 'POST', `/pickup-tickets/${ticket1.id}/handover`, token, {
      receiver_name: 'Supir Zero',
      items: [{ order_item_id: orderItemId1, qty_unit: 0 }],
    });
    assert.equal(zeroRes.status, 400);
    assert.equal(zeroRes.body.code, 'INVALID_HANDOVER_QTY');

    // Validasi qty > qty_remaining ditolak
    const overRes = await httpJson(baseUrl, 'POST', `/pickup-tickets/${ticket1.id}/handover`, token, {
      receiver_name: 'Supir Over',
      items: [{ order_item_id: orderItemId1, qty_unit: 11 }],
    });
    assert.equal(overRes.status, 400);
    assert.equal(overRes.body.code, 'HANDOVER_QTY_EXCEEDS_REMAINING');

    // Trip #1 ambil 3 Sak (dengan Idempotency-Key)
    const idemKey1 = `i55-trip1-${suffix}`;
    const trip1Res = await httpJson(
      baseUrl,
      'POST',
      `/pickup-tickets/${ticket1.ticket_code}/handover`,
      token,
      {
        receiver_name: 'Supir Trip 1',
        notes: 'Muatan pertama',
        items: [{ order_item_id: orderItemId1, qty_unit: 3 }],
      },
      { 'Idempotency-Key': idemKey1 }
    );
    assert.equal(trip1Res.status, 200, JSON.stringify(trip1Res.body));
    assert.equal(trip1Res.body.data.status, 'PARTIAL_PICKUP');
    assert.equal(trip1Res.body.data.trip_count, 1);
    assert.equal(trip1Res.body.data.items[0].qty_picked, 3);
    assert.equal(trip1Res.body.data.items[0].qty_remaining, 7);
    assert.equal(trip1Res.body.data.handovers[0].items[0].qty_remaining_after, 7);

    // Retry dengan Idempotency-Key sama tidak boleh memotong stok dua kali
    const replayRes = await httpJson(
      baseUrl,
      'POST',
      `/pickup-tickets/${ticket1.ticket_code}/handover`,
      token,
      {
        receiver_name: 'Supir Trip 1',
        notes: 'Muatan pertama',
        items: [{ order_item_id: orderItemId1, qty_unit: 3 }],
      },
      { 'Idempotency-Key': idemKey1 }
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.body.idempotent_replay, true);

    stock = await getSiteStock();
    assert.equal(stock.current_stock, 97, 'Stok fisik harus terpotong 3 menjadi 97');
    assert.equal(stock.soft_hold_stock, 7, 'Sisa soft_hold harus 7');

    // Validasi qty > sisa setelah trip #1 (8 > 7) ditolak
    const overAfterTrip1 = await httpJson(baseUrl, 'POST', `/pickup-tickets/${ticket1.id}/handover`, token, {
      receiver_name: 'Supir Over 2',
      items: [{ order_item_id: orderItemId1, qty_unit: 8 }],
    });
    assert.equal(overAfterTrip1.status, 400);
    assert.equal(overAfterTrip1.body.code, 'HANDOVER_QTY_EXCEEDS_REMAINING');

    // Cek filter multi-status & summary.partial_pickup_count
    const listPartial = await httpJson(
      baseUrl,
      'GET',
      `/pickup-tickets?status=PENDING_PICKUP,PARTIAL_PICKUP&siteId=${siteId}`,
      token
    );
    assert.equal(listPartial.status, 200);
    assert.equal(listPartial.body.total, 1);
    assert.equal(listPartial.body.summary.by_site.find((b: any) => b.site_id === siteId)?.partial_pickup_count, 1);

    // Trip #2 ambil seluruh sisa (tanpa field items) -> COMPLETED
    const trip2Res = await httpJson(baseUrl, 'POST', `/pickup-tickets/${ticket1.id}/handover`, token, {
      receiver_name: 'Supir Trip 2',
      notes: 'Pelunasan muatan',
    });
    assert.equal(trip2Res.status, 200, JSON.stringify(trip2Res.body));
    assert.equal(trip2Res.body.data.status, 'COMPLETED');
    assert.equal(trip2Res.body.data.trip_count, 2);
    assert.equal(trip2Res.body.data.items[0].qty_picked, 10);
    assert.equal(trip2Res.body.data.items[0].qty_remaining, 0);
    assert.equal(trip2Res.body.data.handovers.length, 2);

    stock = await getSiteStock();
    assert.equal(stock.current_stock, 90, 'Stok fisik total terpotong 10 menjadi 90');
    assert.equal(stock.soft_hold_stock, 0, 'Soft hold harus habis (0)');

    // Tiket COMPLETED tidak boleh di-handover lagi
    const afterDoneRes = await httpJson(baseUrl, 'POST', `/pickup-tickets/${ticket1.id}/handover`, token, {
      receiver_name: 'Supir Lagi',
    });
    assert.equal(afterDoneRes.status, 409);
    assert.equal(afterDoneRes.body.code, 'INVALID_PICKUP_TICKET_STATUS');
    console.log('✅ 1. Multi-trip partial handover, validasi qty, idempotensi, & summary lulus.');

    // 2. Kompatibilitas endpoint legacy /complete (1 aksi)
    const ticket2 = await createAndConfirmOrder(5, 'Sak', `Siti Legacy Complete ${suffix}`);
    const completeRes = await httpJson(baseUrl, 'POST', `/pickup-tickets/${ticket2.id}/complete`, token, {
      receiver_name: 'Supir Legacy',
      notes: 'Ambil semua sekaligus',
    });
    assert.equal(completeRes.status, 200, JSON.stringify(completeRes.body));
    assert.equal(completeRes.body.data.status, 'COMPLETED');
    assert.equal(completeRes.body.data.trip_count, 1);
    assert.equal(completeRes.body.data.items[0].qty_picked, 5);
    assert.equal(completeRes.body.data.items[0].qty_remaining, 0);

    stock = await getSiteStock();
    assert.equal(stock.current_stock, 85);
    assert.equal(stock.soft_hold_stock, 0);
    console.log('✅ 2. Kompatibilitas /pickup-tickets/:id/complete (1 aksi) lulus.');

    // 3. Auto-convert EOD: tiket PARTIAL_PICKUP (sisa 6 Sak dari 10 Sak) dari hari kemarin
    const ticket3 = await createAndConfirmOrder(10, 'Sak', `Andi EOD Partial ${suffix}`);
    const orderItemId3 = ticket3.items[0].order_item_id;
    const t3Trip1 = await httpJson(baseUrl, 'POST', `/pickup-tickets/${ticket3.id}/handover`, token, {
      receiver_name: 'Supir Andi Trip 1',
      items: [{ order_item_id: orderItemId3, qty_unit: 4 }],
    });
    assert.equal(t3Trip1.status, 200);
    assert.equal(t3Trip1.body.data.status, 'PARTIAL_PICKUP');

    // Backdate created_at tiket ke kemarin (WIB) untuk simulasi lewat hari (EOD)
    await query(
      `UPDATE warehouse_pickup_tickets
       SET created_at = CURRENT_TIMESTAMP - INTERVAL '2 days'
       WHERE id = $1`,
      [ticket3.id]
    );

    const eodResult = await ServiceOrderService.convertOverduePickupTicketsEod();
    assert(eodResult.converted_ticket_ids.includes(ticket3.id), 'Tiket kemarin harus terkonversi EOD');

    const fetchedT3 = await ServiceOrderService.getPickupTicketByCode(ticket3.ticket_code);
    assert(fetchedT3, 'Tiket terkonversi tetap bisa dibaca');
    assert.equal(fetchedT3.status, 'COMPLETED');
    assert(fetchedT3.converted_reservation_id, 'converted_reservation_id wajib terisi');
    assert(fetchedT3.converted_reservation_code?.startsWith('TTP-'), 'converted_reservation_code wajib TTP-...');
    createdReservationIds.push(fetchedT3.converted_reservation_id);

    stock = await getSiteStock();
    assert.equal(stock.current_stock, 81, 'Stok fisik terpotong 4 dari trip #1 (85 -> 81)');
    assert.equal(stock.soft_hold_stock, 0, 'Soft hold sisa 6 harus sudah dipindah ke reserved_stock');
    assert.equal(stock.reserved_stock, 6, 'Reserved stock harus bertambah 6 dari konversi EOD');

    // Coba handover tiket yang sudah dikonversi EOD -> ditolak 409 PICKUP_TICKET_CONVERTED_TO_RESERVATION
    const blockedHo = await httpJson(baseUrl, 'POST', `/pickup-tickets/${ticket3.id}/handover`, token, {
      receiver_name: 'Supir Telat',
    });
    assert.equal(blockedHo.status, 409);
    assert.equal(blockedHo.body.code, 'PICKUP_TICKET_CONVERTED_TO_RESERVATION');

    // Pastikan reservation_refs pada service_order induk ikut terisi
    const soRes = await query(`SELECT reservation_refs FROM service_orders WHERE id = $1`, [ticket3.order_id]);
    const refs = soRes.rows[0]?.reservation_refs || [];
    assert(
      refs.some((r: any) => r.id === fetchedT3.converted_reservation_id),
      'service_orders.reservation_refs wajib memuat reservasi hasil EOD'
    );
    console.log('✅ 3. Auto-convert EOD tiket PARTIAL_PICKUP ke RESERVATION (TTP-...) lulus.');

    console.log('✅ SEMUA PENGUJIAN ISSUE #55 LULUS!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const rid of createdReservationIds) {
      await query(`DELETE FROM stock_reservation_items WHERE reservation_id = $1`, [rid]);
      await query(`DELETE FROM stock_reservations WHERE id = $1`, [rid]);
    }
    for (const oid of createdOrderIds) {
      await query(`DELETE FROM warehouse_pickup_tickets WHERE order_id = $1`, [oid]);
      await query(`DELETE FROM service_order_items WHERE order_id = $1`, [oid]);
      await query(`DELETE FROM service_orders WHERE id = $1`, [oid]);
    }
    await query(`DELETE FROM idempotency_keys WHERE user_id = $1`, [userId]);
    await query(`DELETE FROM stock_movements WHERE variant_id = $1`, [variantId]);
    await query(`DELETE FROM site_variant_stocks WHERE variant_id = $1`, [variantId]);
    await query(`DELETE FROM variant_units WHERE variant_id = $1`, [variantId]);
    await query(`DELETE FROM product_variants WHERE id = $1`, [variantId]);
    await query(`DELETE FROM products WHERE id = $1`, [productId]);
    await query(`DELETE FROM storage_sites WHERE id = $1`, [siteId]);
    await query(`DELETE FROM user_sessions WHERE user_id = $1`, [userId]);
    await query(`DELETE FROM users WHERE id = $1`, [userId]);
    await pool.end();
  }
}

run().catch((err) => {
  console.error('❌ Pengujian Issue #55 gagal:', err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import { hashPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';

async function assertRejectsConstraint(fn: () => Promise<unknown>, label: string): Promise<void> {
  let failed = false;
  try {
    await fn();
  } catch {
    failed = true;
  }
  assert(failed, `Seharusnya ditolak constraint DB: ${label}`);
}

async function run() {
  console.log('🧪 Memulai pengujian Issue #53 (Skema PARTIAL_PICKUP & tabel log handover per trip)...');

  // 1. Uji idempotensi migrasi skema (2x berturut-turut)
  await initializeDatabase();
  await initializeDatabase();
  console.log('✅ 1. initializeDatabase() idempoten (2x eksekusi sukses).');

  // 2. Verifikasi keberadaan tabel, kolom baru, dan index di metadata PostgreSQL
  const colsRes = await query(
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND (
         (table_name = 'warehouse_pickup_tickets' AND column_name IN ('converted_reservation_id', 'converted_at'))
         OR table_name IN ('warehouse_pickup_handovers', 'warehouse_pickup_handover_items')
       )`
  );
  const colSet = new Set(colsRes.rows.map((r: any) => `${r.table_name}.${r.column_name}`));
  for (const expectedCol of [
    'warehouse_pickup_tickets.converted_reservation_id',
    'warehouse_pickup_tickets.converted_at',
    'warehouse_pickup_handovers.id',
    'warehouse_pickup_handovers.ticket_id',
    'warehouse_pickup_handovers.trip_number',
    'warehouse_pickup_handovers.receiver_name',
    'warehouse_pickup_handovers.photo_url',
    'warehouse_pickup_handovers.handed_by',
    'warehouse_pickup_handovers.handed_by_name',
    'warehouse_pickup_handovers.handed_at',
    'warehouse_pickup_handover_items.id',
    'warehouse_pickup_handover_items.handover_id',
    'warehouse_pickup_handover_items.order_item_id',
    'warehouse_pickup_handover_items.variant_id',
    'warehouse_pickup_handover_items.qty_unit',
    'warehouse_pickup_handover_items.qty_base',
  ]) {
    assert(colSet.has(expectedCol), `Kolom ${expectedCol} wajib tersedia`);
  }

  const idxRes = await query(
    `SELECT indexname
     FROM pg_indexes
     WHERE schemaname = current_schema()
       AND tablename IN (
         'warehouse_pickup_tickets',
         'warehouse_pickup_handovers',
         'warehouse_pickup_handover_items'
       )`
  );
  const idxSet = new Set(idxRes.rows.map((r: any) => String(r.indexname)));
  for (const expectedIdx of [
    'idx_warehouse_pickup_tickets_site_status',
    'idx_warehouse_pickup_tickets_active_eod',
    'idx_warehouse_pickup_tickets_converted_res',
    'uq_warehouse_pickup_handovers_ticket_trip',
    'idx_warehouse_pickup_handovers_handed_at',
    'uq_warehouse_pickup_handover_items_order_item',
    'idx_warehouse_pickup_handover_items_order_item',
    'idx_warehouse_pickup_handover_items_variant',
  ]) {
    assert(idxSet.has(expectedIdx), `Index ${expectedIdx} wajib terdaftar`);
  }
  console.log('✅ 2. Kolom & index baru terdaftar lengkap di katalog PostgreSQL.');

  // 3. Siapkan fixture terisolasi untuk uji constraint, agregasi trip, & cascade delete
  const suffix = Date.now().toString().slice(-6);
  const userId = generateUUIDv7();
  const pwdHash = await hashPassword('TestIssue53#123');
  let siteId: string | null = null;
  let productId: string | null = null;
  let variantId: string | null = null;
  let orderId: string | null = null;
  let ticketId: string | null = null;
  let reservationId: string | null = null;

  try {
    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, $3, $4, 'gudang', TRUE, 1)`,
      [userId, `u53_${suffix}`, `Petugas Gudang 53 ${suffix}`, pwdHash]
    );

    siteId = generateUUIDv7();
    await query(
      `INSERT INTO storage_sites (id, code, name, site_type, is_default, is_active)
       VALUES ($1, $2, $3, 'WAREHOUSE', FALSE, TRUE)`,
      [siteId, `GDG53_${suffix}`, `Gudang Uji 53 ${suffix}`]
    );

    productId = generateUUIDv7();
    variantId = generateUUIDv7();
    await query(
      `INSERT INTO products (id, name, sku, is_active, has_variants)
       VALUES ($1, $2, $3, TRUE, FALSE)`,
      [productId, `Semen Uji #53 ${suffix}`, `SKU-53-${suffix}`]
    );
    await query(
      `INSERT INTO product_variants (id, product_id, variant_name, sku, current_stock, reserved_stock, min_stock, is_active)
       VALUES ($1, $2, '50kg', $3, 20, 0, 2, TRUE)`,
      [variantId, productId, `SKU-53-V-${suffix}`]
    );

    orderId = generateUUIDv7();
    const orderItemId = generateUUIDv7();
    await query(
      `INSERT INTO service_orders (
         id, queue_code, customer_name, status, fulfillment_mode, expires_at, created_by, confirmed_by, confirmed_at
       ) VALUES ($1, $2, $3, 'CONFIRMED', 'PICKUP_NOW', CURRENT_TIMESTAMP + INTERVAL '2 hours', $4, $4, CURRENT_TIMESTAMP)`,
      [orderId, `P-53${suffix.slice(-2)}`, `Pak Motor ${suffix}`, userId]
    );
    await query(
      `INSERT INTO service_order_items (
         id, order_id, variant_id, fulfillment_site_id, unit_name, conversion_factor, qty_unit, qty_base
       ) VALUES ($1, $2, $3, $4, 'Sak', 1, 5, 5)`,
      [orderItemId, orderId, variantId, siteId]
    );

    ticketId = generateUUIDv7();
    const ticketItemsJson = JSON.stringify([
      {
        order_item_id: orderItemId,
        variant_id: variantId,
        product_id: productId,
        unit_name: 'Sak',
        conversion_factor: 1,
        qty_unit: 5,
        qty_base: 5,
      },
    ]);

    await query(
      `INSERT INTO warehouse_pickup_tickets (
         id, ticket_code, order_id, site_id, status, items
       ) VALUES ($1, $2, $3, $4, 'PENDING_PICKUP', $5::jsonb)`,
      [ticketId, `PKP-53-${suffix}`, orderId, siteId, ticketItemsJson]
    );

    // Status invalid wajib ditolak
    await assertRejectsConstraint(
      () =>
        query(`UPDATE warehouse_pickup_tickets SET status = 'INVALID_STATUS' WHERE id = $1`, [
          ticketId,
        ]),
      'status tiket di luar enum'
    );

    // Status PARTIAL_PICKUP wajib diterima
    await query(`UPDATE warehouse_pickup_tickets SET status = 'PARTIAL_PICKUP' WHERE id = $1`, [
      ticketId,
    ]);

    // Trip 1: ambil 2 sak
    const handover1Id = generateUUIDv7();
    await query(
      `INSERT INTO warehouse_pickup_handovers (
         id, ticket_id, trip_number, receiver_name, photo_url, handed_by, handed_by_name
       ) VALUES ($1, $2, 1, $3, $4, $5, $6)`,
      [
        handover1Id,
        ticketId,
        'Pembeli Motor',
        '/uploads/pod/trip1.jpg',
        userId,
        `Petugas Gudang 53 ${suffix}`,
      ]
    );
    await query(
      `INSERT INTO warehouse_pickup_handover_items (
         id, handover_id, order_item_id, variant_id, unit_name, conversion_factor, qty_unit, qty_base
       ) VALUES ($1, $2, $3, $4, 'Sak', 1, 2, 2)`,
      [generateUUIDv7(), handover1Id, orderItemId, variantId]
    );

    // Constraint trip_number duplikat, order_item_id duplikat per handover, trip_number < 1, dan qty <= 0 wajib ditolak
    await assertRejectsConstraint(
      () =>
        query(
          `INSERT INTO warehouse_pickup_handovers (id, ticket_id, trip_number)
           VALUES ($1, $2, 1)`,
          [generateUUIDv7(), ticketId]
        ),
      'duplikat (ticket_id, trip_number)'
    );
    await assertRejectsConstraint(
      () =>
        query(
          `INSERT INTO warehouse_pickup_handovers (id, ticket_id, trip_number)
           VALUES ($1, $2, 0)`,
          [generateUUIDv7(), ticketId]
        ),
      'trip_number < 1'
    );
    await assertRejectsConstraint(
      () =>
        query(
          `INSERT INTO warehouse_pickup_handover_items (
             id, handover_id, order_item_id, variant_id, unit_name, conversion_factor, qty_unit, qty_base
           ) VALUES ($1, $2, $3, $4, 'Sak', 1, 1, 1)`,
          [generateUUIDv7(), handover1Id, orderItemId, variantId]
        ),
      'duplikat (handover_id, order_item_id)'
    );
    await assertRejectsConstraint(
      () =>
        query(
          `INSERT INTO warehouse_pickup_handover_items (
             id, handover_id, order_item_id, variant_id, unit_name, conversion_factor, qty_unit, qty_base
           ) VALUES ($1, $2, $3, $4, 'Sak', 1, 0, 0)`,
          [generateUUIDv7(), handover1Id, generateUUIDv7(), variantId]
        ),
      'qty_unit / qty_base <= 0'
    );

    // Trip 2: ambil 1 sak lagi -> total diambil 3, sisa 2
    const handover2Id = generateUUIDv7();
    await query(
      `INSERT INTO warehouse_pickup_handovers (
         id, ticket_id, trip_number, receiver_name, handed_by, handed_by_name
       ) VALUES ($1, $2, 2, $3, $4, $5)`,
      [handover2Id, ticketId, 'Pembeli Motor', userId, `Petugas Gudang 53 ${suffix}`]
    );
    await query(
      `INSERT INTO warehouse_pickup_handover_items (
         id, handover_id, order_item_id, variant_id, unit_name, conversion_factor, qty_unit, qty_base
       ) VALUES ($1, $2, $3, $4, 'Sak', 1, 1, 1)`,
      [generateUUIDv7(), handover2Id, orderItemId, variantId]
    );

    const progressRes = await query(
      `SELECT
         soi.qty_unit::float8 AS ordered_unit,
         COALESCE(SUM(whi.qty_unit), 0)::float8 AS picked_unit,
         (soi.qty_unit - COALESCE(SUM(whi.qty_unit), 0))::float8 AS remaining_unit,
         COALESCE(SUM(whi.qty_base), 0)::float8 AS picked_base,
         (soi.qty_base - COALESCE(SUM(whi.qty_base), 0))::float8 AS remaining_base
       FROM service_order_items soi
       LEFT JOIN warehouse_pickup_handover_items whi ON whi.order_item_id = soi.id
       WHERE soi.id = $1
       GROUP BY soi.id`,
      [orderItemId]
    );
    assert.equal(progressRes.rows[0].ordered_unit, 5);
    assert.equal(progressRes.rows[0].picked_unit, 3);
    assert.equal(progressRes.rows[0].remaining_unit, 2);
    assert.equal(progressRes.rows[0].picked_base, 3);
    assert.equal(progressRes.rows[0].remaining_base, 2);
    console.log('✅ 3. Constraint PARTIAL_PICKUP, log handover multi-trip, & agregasi qty_picked/qty_remaining valid.');

    // Uji tautan converted_reservation_id & converted_at (jejak auto-convert EOD)
    reservationId = generateUUIDv7();
    await query(
      `INSERT INTO stock_reservations (
         id, reservation_code, customer_name, status, pickup_deadline, site_id
       ) VALUES ($1, $2, $3, 'PENDING', CURRENT_TIMESTAMP + INTERVAL '7 days', $4)`,
      [reservationId, `TTP-53-${suffix}`, `Pak Motor ${suffix}`, siteId]
    );
    await query(
      `UPDATE warehouse_pickup_tickets
       SET converted_reservation_id = $2,
           converted_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [ticketId, reservationId]
    );
    const convCheck = await query(
      `SELECT converted_reservation_id, converted_at FROM warehouse_pickup_tickets WHERE id = $1`,
      [ticketId]
    );
    assert.equal(convCheck.rows[0].converted_reservation_id, reservationId);
    assert(convCheck.rows[0].converted_at, 'converted_at harus terisi');

    // Uji ON DELETE CASCADE dari tiket -> handovers -> handover_items
    await query(`DELETE FROM warehouse_pickup_tickets WHERE id = $1`, [ticketId]);
    ticketId = null;

    const orphanHandovers = await query(
      `SELECT COUNT(*)::int AS cnt FROM warehouse_pickup_handovers WHERE id IN ($1, $2)`,
      [handover1Id, handover2Id]
    );
    assert.equal(orphanHandovers.rows[0].cnt, 0, 'Handover harus terhapus via ON DELETE CASCADE');
    console.log('✅ 4. Relasi converted_reservation_id & ON DELETE CASCADE berfungsi.');

    console.log('\n🎉 testIssue53PartialPickupSchema PASSED!');
  } finally {
    if (ticketId) {
      await query('DELETE FROM warehouse_pickup_tickets WHERE id = $1', [ticketId]);
    }
    if (reservationId) {
      await query('DELETE FROM stock_reservations WHERE id = $1', [reservationId]);
    }
    if (orderId) {
      await query('DELETE FROM service_order_items WHERE order_id = $1', [orderId]);
      await query('DELETE FROM service_orders WHERE id = $1', [orderId]);
    }
    if (variantId) {
      await query('DELETE FROM stock_movements WHERE variant_id = $1', [variantId]);
      await query('DELETE FROM site_variant_stocks WHERE variant_id = $1', [variantId]);
      await query('DELETE FROM product_variants WHERE id = $1', [variantId]);
    }
    if (productId) {
      await query('DELETE FROM products WHERE id = $1', [productId]);
    }
    if (siteId) {
      await query('DELETE FROM storage_sites WHERE id = $1', [siteId]);
    }
    await query('DELETE FROM users WHERE id = $1', [userId]);
    await pool.end();
  }
}

run().catch((err) => {
  console.error('❌ testIssue53PartialPickupSchema FAILED:', err);
  process.exit(1);
});

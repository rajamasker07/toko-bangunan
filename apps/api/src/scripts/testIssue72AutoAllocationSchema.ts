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
  console.log('🧪 Memulai pengujian Issue #72 (Skema allow_auto_allocation & cart_soft_holds)...');

  // 1. Uji idempotensi migrasi skema (2x berturut-turut)
  await initializeDatabase();
  await initializeDatabase();
  console.log('✅ 1. initializeDatabase() idempoten (2x eksekusi sukses).');

  // 2. Verifikasi kolom & tabel di information_schema
  const colsRes = await query(
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND (
         (table_name = 'storage_sites' AND column_name = 'allow_auto_allocation')
         OR table_name = 'cart_soft_holds'
       )`
  );
  const colSet = new Set(colsRes.rows.map((r: any) => `${r.table_name}.${r.column_name}`));
  for (const expectedCol of [
    'storage_sites.allow_auto_allocation',
    'cart_soft_holds.id',
    'cart_soft_holds.cart_session_id',
    'cart_soft_holds.user_id',
    'cart_soft_holds.variant_id',
    'cart_soft_holds.site_id',
    'cart_soft_holds.qty_base',
    'cart_soft_holds.status',
    'cart_soft_holds.expires_at',
    'cart_soft_holds.released_at',
    'cart_soft_holds.committed_at',
    'cart_soft_holds.created_at',
    'cart_soft_holds.updated_at',
  ]) {
    assert(colSet.has(expectedCol), `Kolom ${expectedCol} wajib tersedia`);
  }

  const idxRes = await query(
    `SELECT indexname
     FROM pg_indexes
     WHERE schemaname = current_schema()
       AND tablename IN ('storage_sites', 'cart_soft_holds')`
  );
  const idxSet = new Set(idxRes.rows.map((r: any) => String(r.indexname)));
  for (const expectedIdx of [
    'idx_storage_sites_auto_alloc',
    'idx_cart_soft_holds_availability',
    'idx_cart_soft_holds_expires_active',
    'idx_cart_soft_holds_session_active',
  ]) {
    assert(idxSet.has(expectedIdx), `Index ${expectedIdx} wajib terdaftar`);
  }
  console.log('✅ 2. Kolom & index baru terdaftar lengkap di katalog PostgreSQL.');

  // 3. Siapkan fixture terisolasi untuk uji default, CHECK constraint, dan FK
  const suffix = Date.now().toString().slice(-6);
  const userId = generateUUIDv7();
  const pwdHash = await hashPassword('TestIssue72#123');
  const siteId = generateUUIDv7();
  const productId = generateUUIDv7();
  const variantId = generateUUIDv7();
  const holdId = generateUUIDv7();
  const sessionId = `cart-test-${suffix}`;

  try {
    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, $3, $4, 'kasir', TRUE, 1)`,
      [userId, `u72_${suffix}`, `Kasir Uji 72 ${suffix}`, pwdHash]
    );

    await query(
      `INSERT INTO storage_sites (id, code, name, site_type, is_default, is_active)
       VALUES ($1, $2, $3, 'WAREHOUSE', FALSE, TRUE)`,
      [siteId, `GDG72_${suffix}`, `Gudang Uji 72 ${suffix}`]
    );

    const siteRes = await query(
      `SELECT allow_auto_allocation FROM storage_sites WHERE id = $1`,
      [siteId]
    );
    assert.equal(
      siteRes.rows[0]?.allow_auto_allocation,
      true,
      'Default storage_sites.allow_auto_allocation wajib TRUE'
    );

    await query(
      `INSERT INTO products (id, name, sku, is_active, has_variants)
       VALUES ($1, $2, $3, TRUE, FALSE)`,
      [productId, `Semen Uji #72 ${suffix}`, `SKU-72-${suffix}`]
    );
    await query(
      `INSERT INTO product_variants (id, product_id, variant_name, sku, current_stock, reserved_stock, min_stock, is_active)
       VALUES ($1, $2, '50kg', $3, 50, 0, 2, TRUE)`,
      [variantId, productId, `SKU-72-V-${suffix}`]
    );

    // Insert valid cart_soft_holds
    await query(
      `INSERT INTO cart_soft_holds (id, cart_session_id, user_id, variant_id, site_id, qty_base, expires_at)
       VALUES ($1, $2, $3, $4, $5, 5, CURRENT_TIMESTAMP + INTERVAL '120 minutes')`,
      [holdId, sessionId, userId, variantId, siteId]
    );

    const holdRes = await query(
      `SELECT status, qty_base FROM cart_soft_holds WHERE id = $1`,
      [holdId]
    );
    assert.equal(holdRes.rows[0]?.status, 'ACTIVE', 'Default status cart_soft_holds wajib ACTIVE');
    assert.equal(Number(holdRes.rows[0]?.qty_base), 5, 'qty_base harus 5');

    // Uji CHECK constraint qty_base > 0
    await assertRejectsConstraint(
      () =>
        query(
          `INSERT INTO cart_soft_holds (id, cart_session_id, user_id, variant_id, site_id, qty_base, expires_at)
           VALUES ($1, $2, $3, $4, $5, 0, CURRENT_TIMESTAMP + INTERVAL '120 minutes')`,
          [generateUUIDv7(), sessionId, userId, variantId, siteId]
        ),
      'qty_base = 0 harus ditolak'
    );

    // Uji CHECK constraint status
    await assertRejectsConstraint(
      () =>
        query(
          `INSERT INTO cart_soft_holds (id, cart_session_id, user_id, variant_id, site_id, qty_base, status, expires_at)
           VALUES ($1, $2, $3, $4, $5, 1, 'INVALID_STATUS', CURRENT_TIMESTAMP + INTERVAL '120 minutes')`,
          [generateUUIDv7(), sessionId, userId, variantId, siteId]
        ),
      'status INVALID_STATUS harus ditolak'
    );

    // Uji FK ke storage_sites (ON DELETE RESTRICT)
    await assertRejectsConstraint(
      () => query(`DELETE FROM storage_sites WHERE id = $1`, [siteId]),
      'Hapus storage_sites yang direferensikan cart_soft_holds harus ditolak'
    );

    console.log('✅ 3. Default value, CHECK constraint, dan FK cart_soft_holds terverifikasi.');
  } finally {
    await query(`DELETE FROM cart_soft_holds WHERE cart_session_id = $1`, [sessionId]);
    await query(`DELETE FROM product_variants WHERE id = $1`, [variantId]);
    await query(`DELETE FROM products WHERE id = $1`, [productId]);
    await query(`DELETE FROM storage_sites WHERE id = $1`, [siteId]);
    await query(`DELETE FROM users WHERE id = $1`, [userId]);
  }

  console.log('🎉 Semua pengujian Issue #72 lulus.');
}

run()
  .catch((err) => {
    console.error('❌ Pengujian Issue #72 gagal:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });

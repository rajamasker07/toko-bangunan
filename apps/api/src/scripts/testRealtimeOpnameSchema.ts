import assert from 'node:assert/strict';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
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
  console.log('🧪 Memulai pengujian Issue #64 (Skema is_stock_verified=FALSE & kolom auto-rebase item opname)...');

  // 1. Inisialisasi skema pertama
  await initializeDatabase();

  // 2. Verifikasi kolom, constraint, dan indeks di katalog PostgreSQL
  const colsRes = await query(
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND (
         (table_name = 'site_variant_stocks' AND column_name IN ('is_stock_verified', 'stock_verified_at', 'stock_verified_by'))
         OR (table_name = 'stock_opname_items' AND column_name IN ('was_unverified_at_count', 'stock_at_count', 'commit_status', 'commit_conflict_reason'))
       )`
  );
  const colSet = new Set(colsRes.rows.map((r: any) => `${r.table_name}.${r.column_name}`));
  for (const expectedCol of [
    'site_variant_stocks.is_stock_verified',
    'site_variant_stocks.stock_verified_at',
    'site_variant_stocks.stock_verified_by',
    'stock_opname_items.was_unverified_at_count',
    'stock_opname_items.stock_at_count',
    'stock_opname_items.commit_status',
    'stock_opname_items.commit_conflict_reason',
  ]) {
    assert(colSet.has(expectedCol), `Kolom ${expectedCol} wajib tersedia`);
  }

  const conRes = await query(
    `SELECT con.conname
     FROM pg_constraint con
     JOIN pg_class rel ON rel.oid = con.conrelid
     JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = current_schema()
       AND con.contype = 'c'
       AND con.conname IN (
         'chk_site_variant_stocks_current_stock_verified',
         'chk_stock_opname_items_commit_status'
       )`
  );
  const conSet = new Set(conRes.rows.map((r: any) => String(r.conname)));
  assert(
    conSet.has('chk_site_variant_stocks_current_stock_verified'),
    'Constraint chk_site_variant_stocks_current_stock_verified wajib ada'
  );
  assert(
    conSet.has('chk_stock_opname_items_commit_status'),
    'Constraint chk_stock_opname_items_commit_status wajib ada'
  );

  const idxRes = await query(
    `SELECT indexname
     FROM pg_indexes
     WHERE schemaname = current_schema()
       AND indexname IN (
         'idx_site_variant_stocks_unverified',
         'idx_stock_opname_items_commit_status'
       )`
  );
  const idxSet = new Set(idxRes.rows.map((r: any) => String(r.indexname)));
  assert(idxSet.has('idx_site_variant_stocks_unverified'), 'Index idx_site_variant_stocks_unverified wajib ada');
  assert(idxSet.has('idx_stock_opname_items_commit_status'), 'Index idx_stock_opname_items_commit_status wajib ada');
  console.log('✅ 1. Kolom, constraint, & index baru terdaftar lengkap di katalog PostgreSQL.');

  // 3. Siapkan fixture terisolasi untuk uji constraint & idempotensi
  const suffix = Date.now().toString().slice(-6);
  let siteId: string | null = null;
  let productId: string | null = null;
  let variantId: string | null = null;
  let sessionId: string | null = null;

  try {
    siteId = generateUUIDv7();
    await query(
      `INSERT INTO storage_sites (id, code, name, site_type, is_default, is_active)
       VALUES ($1, $2, $3, 'WAREHOUSE', FALSE, TRUE)`,
      [siteId, `GDG64_${suffix}`, `Gudang Uji 64 ${suffix}`]
    );

    productId = generateUUIDv7();
    variantId = generateUUIDv7();
    await query(
      `INSERT INTO products (id, name, sku, is_active, has_variants)
       VALUES ($1, $2, $3, TRUE, FALSE)`,
      [productId, `Paku Uji #64 ${suffix}`, `SKU-64-${suffix}`]
    );
    await query(
      `INSERT INTO product_variants (id, product_id, variant_name, sku, current_stock, reserved_stock, min_stock, is_active)
       VALUES ($1, $2, '1kg', $3, 0, 0, 1, TRUE)`,
      [variantId, productId, `SKU-64-V-${suffix}`]
    );

    // Baris baru default is_stock_verified = FALSE dan boleh current_stock negatif
    const svsId = generateUUIDv7();
    await query(
      `INSERT INTO site_variant_stocks (id, site_id, variant_id, current_stock)
       VALUES ($1, $2, $3, -5)`,
      [svsId, siteId, variantId]
    );
    const insertedSvs = await query(
      `SELECT is_stock_verified, current_stock::float8 AS current_stock FROM site_variant_stocks WHERE id = $1`,
      [svsId]
    );
    assert.equal(insertedSvs.rows[0].is_stock_verified, false, 'Default is_stock_verified harus FALSE');
    assert.equal(insertedSvs.rows[0].current_stock, -5, 'Saat Belum Opname, current_stock boleh negatif');

    // Update is_stock_verified = TRUE saat current_stock = -5 wajib ditolak
    await assertRejectsConstraint(
      () =>
        query(
          `UPDATE site_variant_stocks SET is_stock_verified = TRUE WHERE id = $1`,
          [svsId]
        ),
      'is_stock_verified=TRUE dengan current_stock=-5'
    );

    // Set current_stock >= 0 & is_stock_verified = TRUE diterima
    await query(
      `UPDATE site_variant_stocks
       SET current_stock = 10,
           is_stock_verified = TRUE,
           stock_verified_at = CURRENT_TIMESTAMP,
           stock_verified_by = 'Tester 64'
       WHERE id = $1`,
      [svsId]
    );

    // Saat sudah verified, penurunan ke negatif wajib ditolak
    await assertRejectsConstraint(
      () =>
        query(
          `UPDATE site_variant_stocks SET current_stock = -1 WHERE id = $1`,
          [svsId]
        ),
      'current_stock=-1 saat is_stock_verified=TRUE'
    );

    // Uji idempotensi initializeDatabase() ke-2 tidak mereset is_stock_verified=TRUE menjadi FALSE
    await initializeDatabase();
    const afterReinit = await query(
      `SELECT is_stock_verified FROM site_variant_stocks WHERE id = $1`,
      [svsId]
    );
    assert.equal(
      afterReinit.rows[0].is_stock_verified,
      true,
      'initializeDatabase() ke-2 tidak boleh mereset is_stock_verified=TRUE'
    );
    console.log('✅ 2. Constraint stok negatif bersyarat & idempotensi is_stock_verified valid.');

    // Uji constraint stock_opname_items.commit_status
    sessionId = generateUUIDv7();
    const opnameItemId = generateUUIDv7();
    await query(
      `INSERT INTO stock_opname_sessions (id, session_code, title, scope_type, status)
       VALUES ($1, $2, $3, 'CATEGORY', 'IN_PROGRESS')`,
      [sessionId, `OPN-64-${suffix}`, `Uji Opname #64 ${suffix}`]
    );
    await query(
      `INSERT INTO stock_opname_items (
         id, session_id, product_id, variant_id, system_stock_snapshot,
         was_unverified_at_count, stock_at_count, commit_status
       ) VALUES ($1, $2, $3, $4, 10, TRUE, 10, 'PENDING')`,
      [opnameItemId, sessionId, productId, variantId]
    );

    for (const validStatus of ['COMMITTED', 'CONFLICT', 'PENDING']) {
      await query(`UPDATE stock_opname_items SET commit_status = $2 WHERE id = $1`, [
        opnameItemId,
        validStatus,
      ]);
    }

    await assertRejectsConstraint(
      () =>
        query(`UPDATE stock_opname_items SET commit_status = 'INVALID' WHERE id = $1`, [
          opnameItemId,
        ]),
      'commit_status di luar enum'
    );
    console.log('✅ 3. Constraint stock_opname_items.commit_status & kolom auto-rebase valid.');

    console.log('\n🎉 testRealtimeOpnameSchema PASSED!');
  } finally {
    if (sessionId) {
      await query('DELETE FROM stock_opname_sessions WHERE id = $1', [sessionId]);
    }
    if (variantId) {
      await query('DELETE FROM site_variant_stocks WHERE variant_id = $1', [variantId]);
      await query('DELETE FROM product_variants WHERE id = $1', [variantId]);
    }
    if (productId) {
      await query('DELETE FROM products WHERE id = $1', [productId]);
    }
    if (siteId) {
      await query('DELETE FROM storage_sites WHERE id = $1', [siteId]);
    }
    await pool.end();
  }
}

run().catch((err) => {
  console.error('❌ testRealtimeOpnameSchema FAILED:', err);
  process.exit(1);
});

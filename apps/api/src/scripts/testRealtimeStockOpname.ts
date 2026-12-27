import assert from 'node:assert/strict';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import { SiteStockService } from '../services/siteStockService.js';
import { StockOpnameService } from '../services/stockOpnameService.js';
import { StorageSiteService } from '../services/storageSiteService.js';
import { hashPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';

async function run() {
  console.log(
    '🧪 Memulai pengujian Issue #67 (Auto-Rebase Delta, Partial Commit Guardrail & Quick Opname)...'
  );

  await initializeDatabase();

  const suffix = Date.now().toString().slice(-6);
  const gudangUserId = generateUUIDv7();
  const adminUserId = generateUUIDv7();
  const pwdHash = await hashPassword('TestIssue67#123');
  let siteId: string | null = null;
  let productId: string | null = null;
  const variantIds: string[] = [];
  const sessionIds: string[] = [];

  try {
    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, $3, $4, 'gudang', TRUE, 1),
              ($5, $6, $7, $4, 'admin', TRUE, 1)`,
      [
        gudangUserId,
        `gdg67_${suffix}`,
        `Gudang 67 ${suffix}`,
        pwdHash,
        adminUserId,
        `adm67_${suffix}`,
        `Admin 67 ${suffix}`,
      ]
    );

    siteId = generateUUIDv7();
    await query(
      `INSERT INTO storage_sites (id, code, name, site_type, is_default, is_active)
       VALUES ($1, $2, $3, 'WAREHOUSE', FALSE, TRUE)`,
      [siteId, `GDG67_${suffix}`, `Gudang Uji 67 ${suffix}`]
    );

    productId = generateUUIDv7();
    await query(
      `INSERT INTO products (id, name, sku, is_active, has_variants)
       VALUES ($1, $2, $3, TRUE, TRUE)`,
      [productId, `Semen Uji #67 ${suffix}`, `SKU-67-${suffix}`]
    );

    const varA = generateUUIDv7();
    const varB = generateUUIDv7();
    const varC = generateUUIDv7();
    variantIds.push(varA, varB, varC);

    await query(
      `INSERT INTO product_variants (id, product_id, variant_name, sku, current_stock, reserved_stock, min_stock, is_active)
       VALUES ($1, $4, 'Varian A', $5, 12, 0, 1, TRUE),
              ($2, $4, 'Varian B', $6, 10, 0, 1, TRUE),
              ($3, $4, 'Varian C', $7, 20, 0, 1, TRUE)`,
      [varA, varB, varC, productId, `SKU-67-A-${suffix}`, `SKU-67-B-${suffix}`, `SKU-67-C-${suffix}`]
    );

    await query(
      `INSERT INTO site_variant_stocks (id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock, is_stock_verified)
       VALUES ($1, $4, $5, 12, 0, 0, FALSE),
              ($2, $4, $6, 10, 0, 0, FALSE),
              ($3, $4, $7, 20, 0, 0, TRUE)`,
      [generateUUIDv7(), generateUUIDv7(), generateUUIDv7(), siteId, varA, varB, varC]
    );

    const gudangActor = { userId: gudangUserId, fullName: `Gudang 67 ${suffix}`, role: 'gudang' };

    // 1. Buat sesi opname berisi varA & varB (keduanya Belum Opname)
    const session = await StockOpnameService.createSession(
      {
        title: `Opname Realtime #67 ${suffix}`,
        site_id: siteId,
        scope_type: 'CUSTOM',
        variant_ids: [varA, varB],
        is_blind_count: true,
      },
      gudangActor
    );
    sessionIds.push(session.id);

    // Hitung varA: fisik 10 saat stock_at_count = 12 (delta = -2)
    // Simulasikan penjualan -3 sebelum commit -> liveCurrent = 9
    // Ekspektasi auto-rebase: 9 + (-2) = 7 (bukan 10!)
    await StockOpnameService.recordItemCount(
      session.id,
      varA,
      { counted_qty_base: 10, expected_previous_stock: 12 },
      gudangActor
    );

    // Hitung varB: fisik 3 saat stock_at_count = 10 (delta = -7)
    // Simulasikan penjualan -5 sebelum commit -> liveCurrent = 5
    // Ekspektasi auto-rebase: 5 + (-7) = -2 -> CONFLICT per item!
    await StockOpnameService.recordItemCount(
      session.id,
      varB,
      { counted_qty_base: 3, stock_at_count: 10 },
      gudangActor
    );

    // Simulasikan mutasi penjualan di tengah sesi (sebelum submit/commit)
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await SiteStockService.mutateSiteStock(c, {
        variantId: varA,
        siteId,
        currentDelta: -3,
        allowNegativeIfUnverified: true,
      });
      await SiteStockService.mutateSiteStock(c, {
        variantId: varB,
        siteId,
        currentDelta: -5,
        allowNegativeIfUnverified: true,
      });
      await c.query('COMMIT');
    } finally {
      c.release();
    }

    // 2. Submit oleh staf gudang (non-approver):
    // - Karena varA & varB Belum Opname, tidak menunggu approval
    // - varA COMMITTED dengan rebasedNewQty = 7 & is_stock_verified = TRUE
    // - varB CONFLICT (rebasedNewQty = -2 < 0) & tetap is_stock_verified = FALSE
    // - Sesi tetap IN_PROGRESS
    const afterSubmit = await StockOpnameService.submitSession(
      session.id,
      { allow_uncounted: false },
      gudangActor
    );
    assert.equal(afterSubmit.status, 'IN_PROGRESS', 'Sesi harus tetap IN_PROGRESS bila ada item CONFLICT');

    const itemA = afterSubmit.items.find((i: any) => i.variant_id === varA)!;
    const itemB = afterSubmit.items.find((i: any) => i.variant_id === varB)!;
    assert.equal(itemA.commit_status, 'COMMITTED');
    assert.equal(itemA.committed_new_stock, 7);
    assert.equal(itemB.commit_status, 'CONFLICT');
    assert(itemB.commit_conflict_reason, 'commit_conflict_reason wajib terisi untuk item CONFLICT');

    const siteRows = await StorageSiteService.getVariantSiteStocks(varA);
    const svsA = siteRows.find((s) => s.site_id === siteId)!;
    assert.equal(svsA.current_stock, 7, 'Stok varA harus 7 hasil auto-rebase delta');
    assert.equal(svsA.is_stock_verified, true, 'varA wajib berubah jadi terverifikasi');

    const svsB = (await StorageSiteService.getVariantSiteStocks(varB)).find(
      (s) => s.site_id === siteId
    )!;
    assert.equal(svsB.current_stock, 5, 'Stok varB tidak boleh berubah saat CONFLICT');
    assert.equal(svsB.is_stock_verified, false, 'varB harus tetap Belum Opname saat CONFLICT');
    console.log('✅ 1. Auto-rebase delta & partial commit guardrail per item lulus.');

    // 3. Hitung ulang varB dengan fisik 4 (stock_at_count = 5 -> delta -1 -> live 5-1=4) & submit ulang
    await StockOpnameService.recordItemCount(
      session.id,
      varB,
      { counted_qty_base: 4, expected_previous_stock: 5 },
      gudangActor
    );
    const afterResubmit = await StockOpnameService.submitSession(session.id, {}, gudangActor);
    assert.equal(afterResubmit.status, 'COMPLETED', 'Sesi selesai setelah item konflik dihitung ulang');
    console.log('✅ 2. Hitung ulang item konflik & resubmit (skip item COMMITTED) lulus.');

    // 4. Quick Opname 1 item Belum Opname (reset varA dulu) -> auto-commit langsung oleh gudang
    await SiteStockService.resetSiteStockVerification({
      variantId: varA,
      siteId,
      actorName: 'Admin 67',
      userId: adminUserId,
    });
    const quickUnverified = await StockOpnameService.quickOpname(
      {
        site_id: siteId,
        variant_id: varA,
        counted_qty_base: 10,
        stock_at_count: 7,
        notes: 'Quick opname awal',
      },
      gudangActor
    );
    sessionIds.push(quickUnverified.session.id);
    assert.equal(quickUnverified.session.scope_type, 'QUICK');
    assert.equal(quickUnverified.commit_status, 'COMMITTED');
    assert.equal(quickUnverified.verified_now, true);
    assert.equal(quickUnverified.requires_approval, false);
    console.log('✅ 3. Quick Opname item Belum Opname auto-commit & verifikasi langsung lulus.');

    // 5. Quick Opname item sudah terverifikasi (varC = 20) dengan selisih besar (hitung 5) oleh gudang -> PENDING_APPROVAL
    const quickVerified = await StockOpnameService.quickOpname(
      {
        site_id: siteId,
        variant_id: varC,
        counted_qty_base: 5,
      },
      gudangActor
    );
    sessionIds.push(quickVerified.session.id);
    assert.equal(quickVerified.session.scope_type, 'QUICK');
    assert.equal(quickVerified.session.status, 'PENDING_APPROVAL');
    assert.equal(quickVerified.requires_approval, true);
    console.log('✅ 4. Quick Opname item Terverifikasi berselisih besar masuk PENDING_APPROVAL lulus.');

    console.log('\n🎉 testRealtimeStockOpname PASSED!');
  } finally {
    if (sessionIds.length > 0) {
      await query(`DELETE FROM stock_opname_sessions WHERE id = ANY($1::uuid[])`, [sessionIds]);
    }
    if (variantIds.length > 0) {
      await query(`DELETE FROM stock_movements WHERE variant_id = ANY($1::uuid[])`, [variantIds]);
      await query(`DELETE FROM site_variant_stocks WHERE variant_id = ANY($1::uuid[])`, [variantIds]);
      await query(`DELETE FROM product_variants WHERE id = ANY($1::uuid[])`, [variantIds]);
    }
    if (productId) {
      await query(`DELETE FROM products WHERE id = $1`, [productId]);
    }
    if (siteId) {
      await query(`DELETE FROM storage_sites WHERE id = $1`, [siteId]);
    }
    await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[gudangUserId, adminUserId]]);
    await pool.end();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ testRealtimeStockOpname FAILED:', err);
    process.exit(1);
  });

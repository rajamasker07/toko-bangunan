import assert from 'node:assert/strict';
import 'dotenv/config';
import { pool } from '../config/db.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import {
  computeBestFitAllocation,
  groupAllocationsBySite,
  WarehouseAllocationService,
} from '../services/warehouseAllocationService.js';

async function testPureAllocationLogic() {
  console.log('1) Pure computeBestFitAllocation tests...');

  // Single best-fit: pick lowest sufficient warehouse (site B: 10 over site A: 25)
  const bestFit = computeBestFitAllocation(
    'v1',
    [
      { site_id: 's-a', site_code: 'GA', site_name: 'Gudang A', available_qty_base: 25 },
      { site_id: 's-b', site_code: 'GB', site_name: 'Gudang B', available_qty_base: 10 },
      { site_id: 's-c', site_code: 'GC', site_name: 'Gudang C', available_qty_base: 5 },
    ],
    8
  );
  assert.equal(bestFit.is_split, false);
  assert.equal(bestFit.shortage_qty_base, 0);
  assert.equal(bestFit.allocations.length, 1);
  assert.equal(bestFit.allocations[0].site_id, 's-b');
  assert.equal(bestFit.allocations[0].qty_base, 8);

  // Split: no single site has 12, start from lowest available (GC: 5, GB: 7)
  const split = computeBestFitAllocation(
    'v1',
    [
      { site_id: 's-a', site_code: 'GA', site_name: 'Gudang A', available_qty_base: 10 },
      { site_id: 's-b', site_code: 'GB', site_name: 'Gudang B', available_qty_base: 8 },
      { site_id: 's-c', site_code: 'GC', site_name: 'Gudang C', available_qty_base: 5 },
    ],
    12
  );
  assert.equal(split.is_split, true);
  assert.equal(split.shortage_qty_base, 0);
  assert.equal(split.allocated_qty_base, 12);
  assert.deepEqual(
    split.allocations.map((a) => [a.site_id, a.qty_base]),
    [
      ['s-c', 5],
      ['s-b', 7],
    ]
  );

  // Insufficient stock
  const shortage = computeBestFitAllocation(
    'v1',
    [{ site_id: 's-a', site_code: 'GA', site_name: 'Gudang A', available_qty_base: 4 }],
    10
  );
  assert.equal(shortage.allocated_qty_base, 4);
  assert.equal(shortage.shortage_qty_base, 6);

  // Group allocations by site for pickup tickets
  const grouped = groupAllocationsBySite([split]);
  assert.equal(grouped.size, 2);
  assert.equal(grouped.get('s-c')?.[0].allocation.qty_base, 5);
  assert.equal(grouped.get('s-b')?.[0].allocation.qty_base, 7);

  console.log('   OK');
}

async function testDatabaseIntegration() {
  console.log('2) DB integration tests (best-fit, split, exclusion, TTL, concurrency)...');

  const suffix = Date.now().toString(36);
  const siteIds = {
    a: generateUUIDv7(),
    b: generateUUIDv7(),
    excluded: generateUUIDv7(),
  };
  const productId = generateUUIDv7();
  const variantId = generateUUIDv7();
  const session1 = `test-sess-1-${suffix}`;
  const session2 = `test-sess-2-${suffix}`;
  const sessionExpire = `test-sess-exp-${suffix}`;

  try {
    // Seed 3 sites: A (allow=true, stock=6), B (allow=true, stock=10), X (allow=false, stock=100)
    await pool.query(
      `INSERT INTO storage_sites (id, code, name, site_type, is_active, is_default, allow_auto_allocation)
       VALUES
         ($1, $4, 'Test Gudang A', 'WAREHOUSE', TRUE, FALSE, TRUE),
         ($2, $5, 'Test Gudang B', 'WAREHOUSE', TRUE, FALSE, TRUE),
         ($3, $6, 'Test Gudang Excluded', 'WAREHOUSE', TRUE, FALSE, FALSE)`,
      [
        siteIds.a,
        siteIds.b,
        siteIds.excluded,
        `T74A_${suffix}`,
        `T74B_${suffix}`,
        `T74X_${suffix}`,
      ]
    );

    // Seed product & variant
    await pool.query(
      `INSERT INTO products (id, name, sku)
       VALUES ($1, $2, $3)`,
      [productId, `Test Prod ${suffix}`, `T74_${suffix}`]
    );
    await pool.query(
      `INSERT INTO product_variants (id, product_id, variant_name, sku)
       VALUES ($1, $2, 'Default', $3)`,
      [variantId, productId, `T74_SKU_${suffix}`]
    );

    // Seed site stocks
    await pool.query(
      `INSERT INTO site_variant_stocks (id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock)
       VALUES
         ($1, $4, $7, 6, 0, 0),
         ($2, $5, $7, 10, 0, 0),
         ($3, $6, $7, 100, 0, 0)`,
      [
        generateUUIDv7(),
        generateUUIDv7(),
        generateUUIDv7(),
        siteIds.a,
        siteIds.b,
        siteIds.excluded,
        variantId,
      ]
    );

    // 2a. Single best-fit (qty=5 -> picks A with stock 6, excludes X with stock 100)
    const r1 = await WarehouseAllocationService.reserveCartSoftHold({
      cart_session_id: session1,
      variant_id: variantId,
      qty_base: 5,
    });
    assert.equal(r1.allocation.is_split, false);
    assert.equal(r1.allocation.allocations[0].site_id, siteIds.a);
    assert.equal(r1.holds.length, 1);

    // 2b. Re-allocate qty=12 for session1 -> splits A (6) + B (6)
    const r2 = await WarehouseAllocationService.updateCartSoftHoldQty({
      cart_session_id: session1,
      variant_id: variantId,
      qty_base: 12,
    });
    assert.equal(r2.allocation.is_split, true);
    assert.equal(r2.allocation.allocated_qty_base, 12);
    assert.deepEqual(
      r2.allocation.allocations.map((a) => [a.site_id, a.qty_base]),
      [
        [siteIds.a, 6],
        [siteIds.b, 6],
      ]
    );

    // 2c. Insufficient stock (remaining = 4 on B; request 5 -> must throw 409)
    await assert.rejects(
      () =>
        WarehouseAllocationService.reserveCartSoftHold({
          cart_session_id: session2,
          variant_id: variantId,
          qty_base: 5,
        }),
      (err: any) => err?.statusCode === 409
    );

    // 2d. Release session1
    const rel = await WarehouseAllocationService.releaseCartSoftHold({
      cart_session_id: session1,
      variant_id: variantId,
    });
    assert.equal(rel.released_count, 2);

    // 2e. TTL expiry sweep
    await WarehouseAllocationService.reserveCartSoftHold({
      cart_session_id: sessionExpire,
      variant_id: variantId,
      qty_base: 2,
    });
    await pool.query(
      `UPDATE cart_soft_holds SET expires_at = NOW() - INTERVAL '1 minute' WHERE cart_session_id = $1`,
      [sessionExpire]
    );
    const sweep = await WarehouseAllocationService.releaseExpiredCartSoftHolds();
    assert.ok(sweep.expired_count >= 1);

    // 2f. Concurrent hold race: total available = 16, two parallel requests for 10 -> only 1 succeeds
    const race = await Promise.allSettled([
      WarehouseAllocationService.reserveCartSoftHold({
        cart_session_id: session1,
        variant_id: variantId,
        qty_base: 10,
      }),
      WarehouseAllocationService.reserveCartSoftHold({
        cart_session_id: session2,
        variant_id: variantId,
        qty_base: 10,
      }),
    ]);
    const fulfilled = race.filter((r) => r.status === 'fulfilled');
    const rejected = race.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Only 1 concurrent hold should succeed');
    assert.equal(rejected.length, 1, 'The other concurrent hold should fail with 409');

    console.log('   OK');
  } finally {
    await pool.query(`DELETE FROM cart_soft_holds WHERE variant_id = $1`, [variantId]);
    await pool.query(`DELETE FROM site_variant_stocks WHERE variant_id = $1`, [variantId]);
    await pool.query(`DELETE FROM product_variants WHERE id = $1`, [variantId]);
    await pool.query(`DELETE FROM products WHERE id = $1`, [productId]);
    await pool.query(
      `DELETE FROM storage_sites WHERE id = ANY($1::uuid[])`,
      [[siteIds.a, siteIds.b, siteIds.excluded]]
    );
    await pool.end();
  }
}

async function main() {
  await testPureAllocationLogic();
  await testDatabaseIntegration();
  console.log('ALL ISSUE #74 TESTS PASSED');
}

main().catch((err) => {
  console.error('ISSUE #74 TEST FAILED:', err);
  process.exit(1);
});

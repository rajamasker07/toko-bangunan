import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { roundQty } from '@sahabat/shared/decimal';
import { ALL_PERMISSIONS } from '@sahabat/shared/rbac';
import { pool, query } from '../config/db.js';
import { getPermissionsForRole, hasPermission } from '../config/rbac.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { StorageSiteService } from '../services/storageSiteService.js';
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

async function runTests() {
  console.log(
    '🧪 Memulai pengujian E2E Issue #28 (Role pelayanan, Titik Lokasi & Saldo Stok per Lokasi)...\n'
  );

  // Uji idempotensi initializeDatabase() (dipanggil 2x berturut-turut)
  await initializeDatabase();
  await initializeDatabase();

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object', 'Server gagal mendengarkan port lokal');
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

  const createdUserIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdSiteIds: string[] = [];
  let originalDefaultSiteId: string | null = null;

  try {
    // 1. Verifikasi role pelayanan & 33 permissions owner di DB & cache
    const ownerPerms = getPermissionsForRole('owner');
    assert.equal(ownerPerms.length, ALL_PERMISSIONS.length);
    assert.ok(ownerPerms.includes('orders:confirm'));
    assert.ok(ownerPerms.includes('transfers:create'));

    const pelayananRoleRes = await query(
      `SELECT code, name, short_name, hierarchy_level, is_system, permissions
       FROM roles WHERE LOWER(code) = 'pelayanan' LIMIT 1`
    );
    assert.equal(pelayananRoleRes.rowCount, 1, 'Role sistem "pelayanan" wajib ada di tabel roles');
    const pelayananRole = pelayananRoleRes.rows[0];
    assert.equal(pelayananRole.is_system, true);
    assert.equal(Number(pelayananRole.hierarchy_level), 25);
    assert.equal(hasPermission('pelayanan', 'orders:create'), true);
    assert.equal(hasPermission('pelayanan', 'products:read'), true);
    assert.equal(hasPermission('pelayanan', 'stock:read'), true);
    assert.equal(hasPermission('pelayanan', 'products:view_buy_price'), false);
    assert.equal(hasPermission('pelayanan', 'orders:confirm'), false);
    console.log('✅ Test 1 lulus: Role "pelayanan" & 33 permissions terdaftar akurat di DB & cache RBAC.');

    // 2. Buat user owner & pelayanan sementara + produk uji dengan buy_price
    const suffix = Date.now().toString().slice(-6);
    const pwdHash = await hashPassword('TestIssue28#123');
    const ownerId = generateUUIDv7();
    const pelayananId = generateUUIDv7();
    const ownerSessId = generateUUIDv7();
    const pelayananSessId = generateUUIDv7();

    await query(
      `INSERT INTO users (id, username, full_name, password_hash, role, is_active, token_version)
       VALUES ($1, $2, 'Owner Uji #28', $3, 'owner', TRUE, 1),
              ($4, $5, 'Pelayanan Uji #28', $3, 'pelayanan', TRUE, 1)`,
      [ownerId, `owner_i28_${suffix}`, pwdHash, pelayananId, `pelayanan_i28_${suffix}`]
    );
    createdUserIds.push(ownerId, pelayananId);

    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day'),
              ($4, $5, $6, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [ownerSessId, ownerId, `ref-i28-o-${suffix}`, pelayananSessId, pelayananId, `ref-i28-p-${suffix}`]
    );

    const { token: ownerToken } = signAccessToken({
      sub: ownerId,
      sid: ownerSessId,
      tv: 1,
      role: 'owner',
    });
    const { token: pelayananToken } = signAccessToken({
      sub: pelayananId,
      sid: pelayananSessId,
      tv: 1,
      role: 'pelayanan',
    });

    const createdProd = await ProductService.createProduct(
      {
        name: `Semen Uji Lokasi ${suffix}`,
        sku: `SKU-I28-${suffix}`,
        has_variants: false,
        initial_stock: 25,
        min_stock: 5,
        units: [
          {
            unit_name: 'Sak',
            conversion_factor: 1,
            is_base_unit: true,
            buy_price: 45000,
            sell_price: 62000,
          },
        ],
      },
      { userId: ownerId, createdBy: 'Owner Uji #28', allowBuyPrice: true }
    );
    assert(createdProd, 'Produk uji wajib berhasil dibuat');
    createdProductIds.push(createdProd.id);
    const variantId = createdProd.variants[0].id;

    // Sensor buy_price untuk pelayanan pada GET /products dan GET /variants/:id
    const prodPelayananRes = await httpJson(
      baseUrl,
      'GET',
      `/products?search=${encodeURIComponent(`SKU-I28-${suffix}`)}`,
      pelayananToken
    );
    assert.equal(prodPelayananRes.status, 200);
    const pPelayananUnit = prodPelayananRes.body.data?.[0]?.variants?.[0]?.units?.[0];
    assert(pPelayananUnit, 'Varian & unit produk uji wajib muncul di GET /products');
    assert.equal(pPelayananUnit.buy_price, null, 'buy_price wajib disensor null untuk role pelayanan');

    const varPelayananRes = await httpJson(
      baseUrl,
      'GET',
      `/variants/${variantId}`,
      pelayananToken
    );
    assert.equal(varPelayananRes.status, 200);
    assert.equal(
      varPelayananRes.body.data.units?.[0]?.buy_price,
      null,
      'GET /variants/:id wajib menyensor buy_price untuk pelayanan'
    );

    const varOwnerRes = await httpJson(baseUrl, 'GET', `/variants/${variantId}`, ownerToken);
    assert.equal(varOwnerRes.status, 200);
    assert.equal(Number(varOwnerRes.body.data.units?.[0]?.buy_price), 45000);
    console.log('✅ Test 2 lulus: Role pelayanan tervalidasi menyensor buy_price (null) di katalog & varian.');

    // 3. Verifikasi skema storage_sites, warehouse_locations.site_id, & backfill stok akurat
    const whColRes = await query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'warehouse_locations'
         AND column_name = 'site_id'`
    );
    assert.equal(whColRes.rowCount, 1, 'Kolom opsional warehouse_locations.site_id wajib ada');

    const sites = await StorageSiteService.listSites();
    const tokoUtama = sites.find((s) => s.code === 'TOKO-UTAMA');
    const gudang1 = sites.find((s) => s.code === 'GUDANG-1');
    const defaultSite = sites.find((s) => s.is_default);
    assert(tokoUtama && tokoUtama.site_type === 'MAIN_STORE', 'Seed TOKO-UTAMA (MAIN_STORE) wajib ada');
    assert(gudang1 && gudang1.site_type === 'WAREHOUSE', 'Seed GUDANG-1 (WAREHOUSE) wajib ada');
    assert(defaultSite, 'Harus ada 1 lokasi default');
    originalDefaultSiteId = defaultSite.id;

    // Sisipkan saldo site untuk varian uji baru agar mencerminkan skenario backfill + cek konsistensi global
    await initializeDatabase();
    const mismatchRes = await query(`
      SELECT
        pv.id,
        pv.sku,
        pv.current_stock AS variant_current_stock,
        pv.reserved_stock AS variant_reserved_stock,
        COALESCE(SUM(svs.current_stock), 0) AS site_current_sum,
        COALESCE(SUM(svs.reserved_stock), 0) AS site_reserved_sum
      FROM product_variants pv
      LEFT JOIN site_variant_stocks svs ON svs.variant_id = pv.id
      GROUP BY pv.id, pv.sku, pv.current_stock, pv.reserved_stock
      HAVING ROUND(COALESCE(SUM(svs.current_stock), 0)::numeric, 2) <> ROUND(GREATEST(pv.current_stock, 0)::numeric, 2)
          OR ROUND(COALESCE(SUM(svs.reserved_stock), 0)::numeric, 2) <> ROUND(GREATEST(pv.reserved_stock, 0)::numeric, 2)
    `);
    assert.equal(
      mismatchRes.rowCount,
      0,
      `Terdapat ketidakcocokan backfill site_variant_stocks vs product_variants: ${JSON.stringify(mismatchRes.rows)}`
    );
    console.log('✅ Test 3 lulus: Seed lokasi default, kolom site_id, & backfill saldo 100% konsisten.');

    // 4. Uji Endpoint /api/v1/sites CRUD, RBAC, Guardrail & GET /sites/:id/stocks
    const listPelayananRes = await httpJson(baseUrl, 'GET', '/sites', pelayananToken);
    assert.equal(listPelayananRes.status, 200);
    assert.ok(Array.isArray(listPelayananRes.body.data) && listPelayananRes.body.data.length >= 2);

    const createPelayananDenied = await httpJson(baseUrl, 'POST', '/sites', pelayananToken, {
      code: `GD-DENY-${suffix}`,
      name: 'Gudang Ditolak',
      site_type: 'WAREHOUSE',
    });
    assert.equal(createPelayananDenied.status, 403, 'pelayanan tidak boleh membuat lokasi baru');

    const newSiteCode = `GUDANG-UJI-${suffix}`;
    const createOwnerRes = await httpJson(baseUrl, 'POST', '/sites', ownerToken, {
      code: newSiteCode.toLowerCase(),
      name: `Gudang Uji ${suffix}`,
      site_type: 'WAREHOUSE',
      address: 'Jl. Uji Monorepo No. 28',
      notes: 'Gudang pengujian otomatis',
    });
    assert.equal(createOwnerRes.status, 201);
    const createdSite = createOwnerRes.body.data;
    createdSiteIds.push(createdSite.id);
    assert.equal(createdSite.code, newSiteCode);
    assert.equal(createdSite.is_default, false);

    // Duplikasi kode -> 409
    const dupSiteRes = await httpJson(baseUrl, 'POST', '/sites', ownerToken, {
      code: newSiteCode,
      name: 'Duplikat',
      site_type: 'WAREHOUSE',
    });
    assert.equal(dupSiteRes.status, 409);

    // Update nama -> 200
    const updRes = await httpJson(baseUrl, 'PUT', `/sites/${createdSite.id}`, ownerToken, {
      name: `Gudang Uji Revisi ${suffix}`,
    });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.body.data.name, `Gudang Uji Revisi ${suffix}`);

    // Tolak cabut default langsung & tolak nonaktifkan default
    const unsetDefaultRes = await httpJson(baseUrl, 'PUT', `/sites/${defaultSite.id}`, ownerToken, {
      is_default: false,
    });
    assert.equal(unsetDefaultRes.status, 400);

    const deactivateDefaultRes = await httpJson(
      baseUrl,
      'PUT',
      `/sites/${defaultSite.id}`,
      ownerToken,
      { is_active: false }
    );
    assert.equal(deactivateDefaultRes.status, 400);

    // Nonaktifkan site yang punya stok aktif -> 409
    const activeStockSiteId = generateUUIDv7();
    await query(
      `INSERT INTO site_variant_stocks (id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock)
       VALUES ($1, $2, $3, 10, 2, 3)`,
      [activeStockSiteId, createdSite.id, variantId]
    );
    const deactivateWithStockRes = await httpJson(
      baseUrl,
      'PUT',
      `/sites/${createdSite.id}`,
      ownerToken,
      { is_active: false }
    );
    assert.equal(deactivateWithStockRes.status, 409);

    // GET /sites/:id/stocks -> available_stock = 10 - 2 - 3 = 5
    const stocksRes = await httpJson(
      baseUrl,
      'GET',
      `/sites/${createdSite.id}/stocks?onlyInStock=true`,
      pelayananToken
    );
    assert.equal(stocksRes.status, 200);
    assert.equal(stocksRes.body.data.total, 1);
    const stockItem = stocksRes.body.data.items[0];
    assert.equal(stockItem.current_stock, 10);
    assert.equal(stockItem.reserved_stock, 2);
    assert.equal(stockItem.soft_hold_stock, 3);
    assert.equal(roundQty(stockItem.available_stock), 5);

    // Switch default ke createdSite lalu kembalikan ke originalDefaultSiteId sebelum cleanup
    const switchDefaultRes = await httpJson(
      baseUrl,
      'PUT',
      `/sites/${createdSite.id}`,
      ownerToken,
      { is_default: true }
    );
    assert.equal(switchDefaultRes.status, 200);
    assert.equal(switchDefaultRes.body.data.is_default, true);

    const restoreDefaultRes = await httpJson(
      baseUrl,
      'PUT',
      `/sites/${originalDefaultSiteId}`,
      ownerToken,
      { is_default: true }
    );
    assert.equal(restoreDefaultRes.status, 200);
    assert.equal(restoreDefaultRes.body.data.is_default, true);

    console.log('✅ Test 4 lulus: Endpoint /api/v1/sites (CRUD, RBAC, Guardrails & /stocks) valid.');
    console.log('\n🎉 Semua pengujian E2E Issue #28 LULUS 100%!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));

    if (originalDefaultSiteId) {
      await query(
        `UPDATE storage_sites SET is_default = (id = $1), is_active = CASE WHEN id = $1 THEN TRUE ELSE is_active END`,
        [originalDefaultSiteId]
      ).catch(() => {});
    }
    for (const pId of createdProductIds) {
      await query('DELETE FROM stock_movements WHERE product_id = $1', [pId]).catch(() => {});
      await query('DELETE FROM products WHERE id = $1', [pId]).catch(() => {});
    }
    for (const sId of createdSiteIds) {
      await query('DELETE FROM site_variant_stocks WHERE site_id = $1', [sId]).catch(() => {});
      await query('DELETE FROM storage_sites WHERE id = $1', [sId]).catch(() => {});
    }
    for (const uId of createdUserIds) {
      await query('DELETE FROM users WHERE id = $1', [uId]).catch(() => {});
    }
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian Issue #28 GAGAL:', err);
  process.exit(1);
});

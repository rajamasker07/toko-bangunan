import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { pool, query } from '../config/db.js';
import { env } from '../config/env.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { signAccessToken } from '../utils/jwt.js';
import { hashPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';

async function httpGet(
  baseUrl: string,
  reqPath: string,
  token: string
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${reqPath}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = await response.json();
  return { status: response.status, body };
}

async function runTests() {
  console.log(
    '🧪 Memulai pengujian Issue #6 (Index DB & SQL Fast-Path Barcode/SKU/variant.id) & Issue #7 (JWT Dev & Android LAN Cleartext)...\n'
  );

  await initializeDatabase();

  // 1. Verifikasi keberadaan 4 functional index B-Tree di PostgreSQL (Issue #6)
  console.log('1. Memverifikasi functional index barcode & SKU di pg_indexes...');
  const idxRes = await query(
    `SELECT indexname
     FROM pg_indexes
     WHERE schemaname = 'public'
       AND indexname IN (
         'idx_products_barcode_lower',
         'idx_product_variants_barcode_lower',
         'idx_products_sku_lower',
         'idx_product_variants_sku_lower'
       )`
  );
  const foundIndexes = new Set(idxRes.rows.map((r) => r.indexname));
  for (const expectedIdx of [
    'idx_products_barcode_lower',
    'idx_product_variants_barcode_lower',
    'idx_products_sku_lower',
    'idx_product_variants_sku_lower',
  ]) {
    assert.ok(foundIndexes.has(expectedIdx), `Index ${expectedIdx} wajib terdaftar di database`);
  }
  console.log('   ✓ Keempat functional index B-Tree (barcode & SKU) terdaftar di PostgreSQL.');

  // 2. Uji SQL Fast-Path GET /api/v1/products?search= (barcode varian, barcode produk, SKU, variant.id & unknown UUID)
  console.log('2. Menguji GET /api/v1/products?search= untuk barcode, SKU, variant.id & UUID tak dikenal...');
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Gagal mendapatkan port uji.');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const createdUserIds: string[] = [];
  const createdProductIds: string[] = [];

  try {
    const suffix = String(Date.now()).slice(-6);
    const userId = generateUUIDv7();
    const sessionId = generateUUIDv7();
    const pwdHash = await hashPassword('TestGudang123!');

    await query(
      `INSERT INTO users (id, username, full_name, role, password_hash, is_active, must_change_password)
       VALUES ($1, $2, 'Staf Gudang Issue6', 'gudang', $3, true, false)`,
      [userId, `test_i6_gudang_${suffix}`, pwdHash]
    );
    createdUserIds.push(userId);

    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [sessionId, userId, `dummy-refresh-i6-${suffix}`]
    );

    const { token } = signAccessToken({
      sub: userId,
      sid: sessionId,
      role: 'gudang',
      tv: 1,
    });

    const parentBarcode = `8990001${suffix}`;
    const variantABarcode = `8990002${suffix}`;
    const variantBBarcode = `8990003${suffix}`;
    const variantBSku = `SKU-I6B-${suffix}`;

    const prod = await ProductService.createProduct({
      name: `Pipa PVC Uji Barcode ${suffix}`,
      sku: `PIP-I6-${suffix}`,
      barcode: parentBarcode,
      has_variants: true,
      variants: [
        {
          variant_name: '1/2 Inch AW',
          sku: `SKU-I6A-${suffix}`,
          barcode: variantABarcode,
          initial_stock: 20,
          min_stock: 5,
          units: [{ unit_name: 'Batang', conversion_factor: 1, is_base_unit: true, buy_price: 25000, sell_price: 35000 }],
        },
        {
          variant_name: '3/4 Inch AW',
          sku: variantBSku,
          barcode: variantBBarcode,
          initial_stock: 15,
          min_stock: 5,
          units: [{ unit_name: 'Batang', conversion_factor: 1, is_base_unit: true, buy_price: 32000, sell_price: 45000 }],
        },
      ],
    });
    createdProductIds.push(prod.id);
    const variantAId = prod.variants[0].id;
    const variantBId = prod.variants[1].id;

    // 2a. Exact match barcode varian (case-insensitive)
    const resVarBarcode = await httpGet(
      baseUrl,
      `/api/v1/products?search=${encodeURIComponent(variantABarcode)}&mode=hybrid`,
      token
    );
    assert.equal(resVarBarcode.status, 200);
    assert.equal(resVarBarcode.body.data.length, 1);
    assert.equal(resVarBarcode.body.data[0].id, prod.id);
    assert.equal(resVarBarcode.body.data[0].match_type, 'exact');
    assert.equal(resVarBarcode.body.data[0].matched_variant_id, variantAId);
    assert.equal(resVarBarcode.body.data[0].variants[0].units[0].buy_price, null, 'HPP wajib disensor untuk role gudang');

    // 2b. Exact match barcode produk induk
    const resParentBarcode = await httpGet(
      baseUrl,
      `/api/v1/products?search=${encodeURIComponent(parentBarcode)}`,
      token
    );
    assert.equal(resParentBarcode.status, 200);
    assert.equal(resParentBarcode.body.data.length, 1);
    assert.equal(resParentBarcode.body.data[0].id, prod.id);
    assert.equal(resParentBarcode.body.data[0].match_type, 'exact');

    // 2c. Exact match SKU varian (huruf kecil untuk uji case-insensitive index)
    const resVarSku = await httpGet(
      baseUrl,
      `/api/v1/products?search=${encodeURIComponent(variantBSku.toLowerCase())}&mode=hybrid`,
      token
    );
    assert.equal(resVarSku.status, 200);
    assert.equal(resVarSku.body.data.length, 1);
    assert.equal(resVarSku.body.data[0].matched_variant_id, variantBId);
    assert.equal(resVarSku.body.data[0].match_type, 'exact');

    // 2d. Exact match `variant.id` (UUID scan kamera QR varian)
    const resVarUuid = await httpGet(
      baseUrl,
      `/api/v1/products?search=${encodeURIComponent(variantBId)}&mode=hybrid`,
      token
    );
    assert.equal(resVarUuid.status, 200);
    assert.equal(resVarUuid.body.data.length, 1);
    assert.equal(resVarUuid.body.data[0].id, prod.id);
    assert.equal(resVarUuid.body.data[0].matched_variant_id, variantBId);
    assert.equal(resVarUuid.body.data[0].match_type, 'exact');

    // 2e. UUID valid yang tidak ada di DB langsung mengembalikan [] instan
    const unknownUuid = generateUUIDv7();
    const resUnknownUuid = await httpGet(
      baseUrl,
      `/api/v1/products?search=${encodeURIComponent(unknownUuid)}&mode=hybrid`,
      token
    );
    assert.equal(resUnknownUuid.status, 200);
    assert.deepEqual(resUnknownUuid.body.data, []);
    console.log('   ✓ Lookup barcode varian, barcode induk, SKU, variant.id & unknown UUID akurat tanpa full-table scan.');

    // 3. Verifikasi konfigurasi Issue #7 (JWT_ACCESS_SECRET >= 32 karakter, .env.example & mobile app.config.ts)
    console.log('3. Memverifikasi konfigurasi JWT_ACCESS_SECRET dev & Android usesCleartextTraffic (Issue #7)...');
    assert.ok(
      typeof env.jwtAccessSecret === 'string' && env.jwtAccessSecret.length >= 32,
      'env.jwtAccessSecret wajib memiliki panjang >= 32 karakter'
    );

    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
    const backendEnvExample = fs.readFileSync(path.join(repoRoot, 'apps/api/.env.example'), 'utf8');
    assert.ok(backendEnvExample.includes('JWT_ACCESS_SECRET='), 'apps/api/.env.example wajib mencantumkan JWT_ACCESS_SECRET');
    assert.ok(backendEnvExample.includes('32 karakter'), 'apps/api/.env.example wajib mendokumentasikan syarat >= 32 karakter');

    const mobileEnvExample = fs.readFileSync(path.join(repoRoot, 'apps/gudang-mobile/.env.example'), 'utf8');
    assert.ok(mobileEnvExample.includes('EXPO_PUBLIC_ALLOW_CLEARTEXT=true'));

    const mobileAppConfig = fs.readFileSync(path.join(repoRoot, 'apps/gudang-mobile/app.config.ts'), 'utf8');
    assert.ok(
      mobileAppConfig.includes('expo-build-properties') &&
        mobileAppConfig.includes('usesCleartextTraffic: allowCleartext'),
      'apps/gudang-mobile/app.config.ts wajib mengonfigurasi usesCleartextTraffic melalui expo-build-properties'
    );
    assert.ok(
      mobileAppConfig.includes('NSAllowsLocalNetworking: allowCleartext'),
      'apps/gudang-mobile/app.config.ts wajib menyertakan NSAllowsLocalNetworking untuk paritas LAN iOS'
    );
    console.log('   ✓ Konfigurasi JWT_ACCESS_SECRET >= 32 karakter, .env.example & usesCleartextTraffic terverifikasi.');

    console.log('\n✅ Semua pengujian Issue #6 & Issue #7 LULUS 100%!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const pId of createdProductIds) {
      await query('DELETE FROM stock_movements WHERE product_id = $1', [pId]).catch(() => {});
      await query('DELETE FROM products WHERE id = $1', [pId]).catch(() => {});
    }
    for (const uId of createdUserIds) {
      await query('DELETE FROM users WHERE id = $1', [uId]).catch(() => {});
    }
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian Issue #6 & #7 GAGAL:', err);
  process.exit(1);
});

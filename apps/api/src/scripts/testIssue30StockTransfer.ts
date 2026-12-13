import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { StorageSiteService } from '../services/storageSiteService.js';
import { signAccessToken } from '../utils/jwt.js';
import { hashPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { AppHttpError } from '../utils/errors.js';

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

async function run() {
  await initializeDatabase();

  const suffix = Date.now().toString().slice(-6);
  const userId = generateUUIDv7();
  const sessId = generateUUIDv7();
  const username = `e2e_trf_${suffix}`;
  const passwordHash = await hashPassword('Test1234!');

  await query(
    `INSERT INTO users (id, username, password_hash, full_name, role, is_active, token_version)
     VALUES ($1, $2, $3, $4, 'gudang', true, 1)`,
    [userId, username, passwordHash, `E2E Transfer ${suffix}`]
  );

  await query(
    `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
    [sessId, userId, `ref-i30-${suffix}`]
  );

  const { token } = signAccessToken({
    sub: userId,
    sid: sessId,
    tv: 1,
    role: 'gudang',
  });

  const fromSite = await StorageSiteService.createSite({
    code: `GDG30_${suffix}`,
    name: `Gudang E2E 30 ${suffix}`,
    site_type: 'WAREHOUSE',
  });
  const toSite = await StorageSiteService.createSite({
    code: `TKO30_${suffix}`,
    name: `Toko E2E 30 ${suffix}`,
    site_type: 'MAIN_STORE',
  });

  const createdProduct = await ProductService.createProduct(
    {
      name: `Produk Transfer E2E ${suffix}`,
      has_variants: false,
      variants: [
        {
          variant_name: 'Standar',
          sku: `SKU-TRF30-${suffix}`,
          initial_stock: 50,
          min_stock: 5,
          site_id: fromSite.id,
          units: [
            {
              unit_name: 'sak',
              conversion_factor: 1,
              is_base_unit: true,
              buy_price: 55000,
              sell_price: 65000,
            },
            {
              unit_name: 'palet',
              conversion_factor: 10,
              is_base_unit: false,
              buy_price: 540000,
              sell_price: 640000,
            },
          ],
        },
      ],
    },
    { userId, createdBy: `E2E Transfer ${suffix}`, allowBuyPrice: true }
  );
  const variantId = createdProduct.variants[0].id;

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (err instanceof AppHttpError) {
      res.status(err.statusCode).json({ success: false, message: err.message });
      return;
    }
    res.status(500).json({ success: false, message: err?.message || 'Internal server error' });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}/api`;

  let transferId: string | null = null;

  try {
    // 1. Transfer 1-langkah multi-satuan berhasil (1 palet = 10 sak + 5 sak = 15 sak; 50 -> 35 di asal, 0 -> 15 di tujuan)
    const createRes = await httpJson(baseUrl, 'POST', '/stock-transfers', token, {
      from_site_id: fromSite.id,
      to_site_id: toSite.id,
      notes: 'Transfer harian E2E',
      items: [{ variant_id: variantId, unit_name: 'palet', qty_unit: 1.5 }],
    });
    assert.equal(createRes.status, 201, `Expected 201, got ${JSON.stringify(createRes.body)}`);
    assert.equal(createRes.body.success, true);
    assert.equal(createRes.body.data.status, 'COMPLETED');
    assert.ok(createRes.body.data.transfer_code.startsWith('TRF-'));
    assert.equal(createRes.body.data.items.length, 1);
    assert.equal(createRes.body.data.items[0].qty_base, 15);
    assert.equal(createRes.body.data.items[0].base_unit, 'sak');
    transferId = createRes.body.data.id;

    // Verifikasi stok per site & agregat
    const siteStocks = await query(
      `SELECT site_id, current_stock::float8 AS current_stock
       FROM site_variant_stocks
       WHERE variant_id = $1`,
      [variantId]
    );
    const bySite = new Map(siteStocks.rows.map((r: any) => [r.site_id, r.current_stock]));
    assert.equal(bySite.get(fromSite.id), 35);
    assert.equal(bySite.get(toSite.id), 15);

    const aggRes = await query(
      `SELECT current_stock::float8 AS current_stock FROM product_variants WHERE id = $1`,
      [variantId]
    );
    assert.equal(aggRes.rows[0].current_stock, 50);

    // Verifikasi stock_movements
    const movRes = await query(
      `SELECT site_id, movement_type, quantity_change::float8 AS quantity_change
       FROM stock_movements
       WHERE variant_id = $1 AND reference_no = $2
       ORDER BY movement_type DESC`,
      [variantId, createRes.body.data.transfer_code]
    );
    assert.equal(movRes.rows.length, 2);
    assert.deepEqual(
      movRes.rows.map((r: any) => ({
        site_id: r.site_id,
        movement_type: r.movement_type,
        quantity_change: r.quantity_change,
      })),
      [
        { site_id: fromSite.id, movement_type: 'STOCK_TRANSFER_OUT', quantity_change: -15 },
        { site_id: toSite.id, movement_type: 'STOCK_TRANSFER_IN', quantity_change: 15 },
      ]
    );

    // 2. Guardrail: stok tidak cukup (minta 100, sisa 35)
    const overRes = await httpJson(baseUrl, 'POST', '/stock-transfers', token, {
      from_site_id: fromSite.id,
      to_site_id: toSite.id,
      items: [{ variant_id: variantId, qty_unit: 100 }],
    });
    assert.equal(overRes.status, 400);

    // 3. Guardrail: lokasi asal dan tujuan sama
    const sameSiteRes = await httpJson(baseUrl, 'POST', '/stock-transfers', token, {
      from_site_id: fromSite.id,
      to_site_id: fromSite.id,
      items: [{ variant_id: variantId, qty_unit: 1 }],
    });
    assert.equal(sameSiteRes.status, 400);

    // 4. Listing & Detail
    const listRes = await httpJson(
      baseUrl,
      'GET',
      `/stock-transfers?status=COMPLETED&toSiteId=${toSite.id}`,
      token
    );
    assert.equal(listRes.status, 200);
    assert.ok(listRes.body.data.some((t: any) => t.id === transferId));

    const detailRes = await httpJson(baseUrl, 'GET', `/stock-transfers/${transferId}`, token);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.data.id, transferId);
    assert.equal(detailRes.body.data.items.length, 1);

    console.log('✅ testIssue30StockTransfer PASSED');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (transferId) {
      await query('DELETE FROM stock_transfers WHERE id = $1', [transferId]);
    }
    await query('DELETE FROM stock_movements WHERE variant_id = $1', [variantId]);
    await query('DELETE FROM site_variant_stocks WHERE variant_id = $1', [variantId]);
    await query('DELETE FROM product_variants WHERE id = $1', [variantId]);
    await query('DELETE FROM products WHERE id = $1', [createdProduct.id]);
    await query('DELETE FROM storage_sites WHERE id IN ($1, $2)', [fromSite.id, toSite.id]);
    await query('DELETE FROM users WHERE id = $1', [userId]);
    await pool.end();
  }
}

run().catch((err) => {
  console.error('❌ testIssue30StockTransfer FAILED:', err);
  process.exit(1);
});

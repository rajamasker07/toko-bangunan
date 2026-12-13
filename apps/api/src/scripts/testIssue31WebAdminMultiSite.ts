import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../../..');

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
  console.log('🧪 Memulai pengujian Issue #31 (Master Lokasi, Breakdown Stok & Monitoring Transfer)...');
  await initializeDatabase();

  const suffix = Date.now().toString().slice(-6);
  const ownerId = generateUUIDv7();
  const ownerSessId = generateUUIDv7();
  const username = `e2e_i31_${suffix}`;
  const passwordHash = await hashPassword('Test1234!');

  await query(
    `INSERT INTO users (id, username, password_hash, full_name, role, is_active, token_version)
     VALUES ($1, $2, $3, $4, 'owner', true, 1)`,
    [ownerId, username, passwordHash, `Owner E2E 31 ${suffix}`]
  );

  await query(
    `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
    [ownerSessId, ownerId, `ref-i31-${suffix}`]
  );

  const { token } = signAccessToken({
    sub: ownerId,
    sid: ownerSessId,
    tv: 1,
    role: 'owner',
  });

  const siteStockHelperMod = await import(
    pathToFileURL(path.join(ROOT_DIR, 'apps/admin-web/src/utils/siteStock.ts')).href
  );
  const {
    checkStoreLowWithWarehouseBackup,
    getProductSiteStockBreakdown,
    getProductStockMetricsForSite,
  } = siteStockHelperMod;

  const existingSites = await StorageSiteService.listSites({ isActive: true });
  let createdMainStoreId: string | null = null;
  let mainStore = existingSites.find((s) => s.site_type === 'MAIN_STORE');
  if (!mainStore) {
    mainStore = await StorageSiteService.createSite({
      code: `TOKO31_${suffix}`,
      name: `Toko Utama 31 ${suffix}`,
      site_type: 'MAIN_STORE',
    });
    createdMainStoreId = mainStore.id;
  }

  const warehouse = await StorageSiteService.createSite({
    code: `GDG31_${suffix}`,
    name: `Gudang 31 ${suffix}`,
    site_type: 'WAREHOUSE',
  });

  const prod = await ProductService.createProduct(
    {
      name: `Keramik Granit 60x60 Uji #31 ${suffix}`,
      sku: `SKU-I31-${suffix}`,
      has_variants: false,
      variants: [
        {
          variant_name: 'Putih Polos',
          sku: `SKU-I31-VAR-${suffix}`,
          initial_stock: 48,
          min_stock: 10,
          site_id: warehouse.id,
          units: [
            {
              unit_name: 'dus',
              conversion_factor: 1,
              is_base_unit: true,
              buy_price: 95000,
              sell_price: 120000,
            },
          ],
        },
      ],
    },
    { userId: ownerId, createdBy: `Owner E2E 31 ${suffix}`, allowBuyPrice: true }
  );
  const variantId = prod.variants[0].id;

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (err instanceof AppHttpError) {
      res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
      return;
    }
    res.status(500).json({ success: false, message: err?.message || 'Internal server error' });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  const createdTransferIds: string[] = [];
  let createdSiteByApiId: string | null = null;

  try {
    // 1. Tambah lokasi baru dari API Sahabat Admin + update + guardrail nonaktif
    const createSiteRes = await httpJson(baseUrl, 'POST', '/sites', token, {
      code: `GDG31_NEW_${suffix}`,
      name: `Gudang Baru ${suffix}`,
      site_type: 'WAREHOUSE',
      address: 'Blok C Barat',
      notes: 'Uji Issue 31',
    });
    assert.equal(createSiteRes.status, 201);
    createdSiteByApiId = createSiteRes.body.data.id;

    // Nonaktifkan lokasi baru yang kosong -> berhasil
    const deactivateEmpty = await httpJson(
      baseUrl,
      'PUT',
      `/sites/${createdSiteByApiId}`,
      token,
      { is_active: false }
    );
    assert.equal(deactivateEmpty.status, 200);
    assert.equal(deactivateEmpty.body.data.is_active, false);

    // Nonaktifkan gudang yang masih memiliki stok 48 -> wajib ditolak 409
    const deactivateOccupied = await httpJson(
      baseUrl,
      'PUT',
      `/sites/${warehouse.id}`,
      token,
      { is_active: false }
    );
    assert.equal(deactivateOccupied.status, 409);

    // 2. Transfer sebagian stok (2 dus) dari warehouse ke mainStore (warehouse: 46, mainStore: 2, min_stock: 10)
    const trfRes = await httpJson(baseUrl, 'POST', '/stock-transfers', token, {
      from_site_id: warehouse.id,
      to_site_id: mainStore.id,
      notes: 'Isi ulang display awal',
      items: [{ variant_id: variantId, unit_name: 'dus', qty_unit: 2 }],
    });
    assert.equal(trfRes.status, 201);
    createdTransferIds.push(trfRes.body.data.id);

    // 3. Cek breakdown stok per lokasi pada catalog + helper UI
    const fetchedProduct = await ProductService.getProductById(prod.id, { includeBuyPrice: true });
    assert(fetchedProduct, 'Produk uji harus ditemukan');
    const breakdown = getProductSiteStockBreakdown(fetchedProduct as any);
    const mainEntry = breakdown.find((b: any) => b.site_id === mainStore.id);
    const whEntry = breakdown.find((b: any) => b.site_id === warehouse.id);
    assert.equal(mainEntry?.current_stock, 2);
    assert.equal(whEntry?.current_stock, 46);

    const whMetrics = getProductStockMetricsForSite(fetchedProduct as any, warehouse.id);
    assert.equal(whMetrics.current, 46);
    assert.equal(whMetrics.isLow, false);

    const storeMetrics = getProductStockMetricsForSite(fetchedProduct as any, mainStore.id);
    assert.equal(storeMetrics.current, 2);
    assert.equal(storeMetrics.isLow, true);

    const warning = checkStoreLowWithWarehouseBackup(breakdown, 10);
    assert.equal(warning.hasStoreLowWarning, true);
    assert.equal(warning.storeAvailable, 2);
    assert.equal(warning.warehouseAvailable, 46);

    // 4. Endpoint peringatan "Stok Toko Menipis (Cadangan Gudang Tersedia)"
    const replRes = await httpJson(
      baseUrl,
      'GET',
      `/inventory-analytics/store-replenishment?search=${encodeURIComponent(`SKU-I31-VAR-${suffix}`)}`,
      token
    );
    assert.equal(replRes.status, 200);
    const replItem = replRes.body.data.items.find((i: any) => i.variant_id === variantId);
    assert(replItem, 'Item harus muncul di daftar Stok Toko Menipis (Cadangan Gudang Tersedia)');
    assert.equal(replItem.severity, 'STORE_LOW_STOCK');
    assert.equal(replItem.store_available_stock, 2);
    assert.equal(replItem.warehouse_total_available_stock, 46);
    assert.ok(replItem.warehouse_sources.some((s: any) => s.site_id === warehouse.id && s.available_stock === 46));
    assert.ok(replItem.suggested_transfer_qty >= 8);

    // 5. Monitoring transfer: summary + item_count + total_qty_base + pelaku kirim/terima + filter IN_TRANSIT & search
    const inTransitId = generateUUIDv7();
    const inTransitCode = `TRF-TEST-INTRANSIT-${suffix}`;
    await query(
      `INSERT INTO stock_transfers (
         id, transfer_code, from_site_id, to_site_id, status, notes, sent_by, sent_at
       ) VALUES ($1, $2, $3, $4, 'IN_TRANSIT', 'Uji monitoring IN_TRANSIT', $5, NOW())`,
      [inTransitId, inTransitCode, warehouse.id, mainStore.id, ownerId]
    );
    createdTransferIds.push(inTransitId);
    await query(
      `INSERT INTO stock_transfer_items (
         id, transfer_id, variant_id, unit_name, conversion_factor, qty_unit, qty_base
       ) VALUES ($1, $2, $3, 'dus', 1, 5, 5)`,
      [generateUUIDv7(), inTransitId, variantId]
    );

    const listInTransit = await httpJson(
      baseUrl,
      'GET',
      `/stock-transfers?status=IN_TRANSIT&search=${encodeURIComponent(inTransitCode)}`,
      token
    );
    assert.equal(listInTransit.status, 200);
    assert.ok(listInTransit.body.summary.in_transit_count >= 1);
    const foundPending = listInTransit.body.data.find((t: any) => t.id === inTransitId);
    assert(foundPending, 'Transfer IN_TRANSIT harus terpantau di monitoring');
    assert.equal(foundPending.item_count, 1);
    assert.equal(foundPending.total_qty_base, 5);
    assert.equal(foundPending.sent_by_name, `Owner E2E 31 ${suffix}`);
    assert.equal(foundPending.received_by_name, null);

    console.log('✅ testIssue31WebAdminMultiSite PASSED');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const tid of createdTransferIds) {
      await query('DELETE FROM stock_transfers WHERE id = $1', [tid]);
    }
    await query('DELETE FROM stock_movements WHERE variant_id = $1', [variantId]);
    await query('DELETE FROM site_variant_stocks WHERE variant_id = $1', [variantId]);
    await query('DELETE FROM product_variants WHERE id = $1', [variantId]);
    await query('DELETE FROM products WHERE id = $1', [prod.id]);
    if (createdSiteByApiId) {
      await query('DELETE FROM storage_sites WHERE id = $1', [createdSiteByApiId]);
    }
    if (createdMainStoreId) {
      await query('DELETE FROM storage_sites WHERE id = $1', [createdMainStoreId]);
    }
    await query('DELETE FROM storage_sites WHERE id = $1', [warehouse.id]);
    await query('DELETE FROM users WHERE id = $1', [ownerId]);
    await pool.end();
  }
}

run().catch((err) => {
  console.error('❌ testIssue31WebAdminMultiSite FAILED:', err);
  process.exit(1);
});

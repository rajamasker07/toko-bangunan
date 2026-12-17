import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { StorageSiteService } from '../services/storageSiteService.js';
import { AppHttpError } from '../utils/errors.js';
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

async function run() {
  console.log('🧪 Memulai pengujian Issue #40 (Pantauan Struk Ambil Gudang PKP-... di Sahabat Admin)...');
  await initializeDatabase();

  const suffix = Date.now().toString().slice(-6);
  const ownerId = generateUUIDv7();
  const ownerSessId = generateUUIDv7();
  const username = `e2e_i40_${suffix}`;
  const passwordHash = await hashPassword('Test1234!');

  await query(
    `INSERT INTO users (id, username, password_hash, full_name, role, is_active, token_version)
     VALUES ($1, $2, $3, $4, 'owner', true, 1)`,
    [ownerId, username, passwordHash, `Owner E2E 40 ${suffix}`]
  );

  await query(
    `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
    [ownerSessId, ownerId, `ref-i40-${suffix}`]
  );

  const { token } = signAccessToken({
    sub: ownerId,
    sid: ownerSessId,
    tv: 1,
    role: 'owner',
  });

  const existingSites = await StorageSiteService.listSites({ isActive: true });
  let createdMainStoreId: string | null = null;
  let mainStore = existingSites.find((s) => s.site_type === 'MAIN_STORE');
  if (!mainStore) {
    mainStore = await StorageSiteService.createSite({
      code: `TOKO40_${suffix}`,
      name: `Toko Utama 40 ${suffix}`,
      site_type: 'MAIN_STORE',
    });
    createdMainStoreId = mainStore.id;
  }

  const warehouseA = await StorageSiteService.createSite({
    code: `GDG40A_${suffix}`,
    name: `Gudang 40A ${suffix}`,
    site_type: 'WAREHOUSE',
  });

  const warehouseB = await StorageSiteService.createSite({
    code: `GDG40B_${suffix}`,
    name: `Gudang 40B ${suffix}`,
    site_type: 'WAREHOUSE',
  });

  const prod = await ProductService.createProduct(
    {
      name: `Semen Uji #40 ${suffix}`,
      sku: `SKU-I40-${suffix}`,
      has_variants: false,
      variants: [
        {
          variant_name: '50kg',
          sku: `SKU-I40-VAR-${suffix}`,
          initial_stock: 30,
          min_stock: 5,
          site_id: warehouseA.id,
          units: [
            {
              unit_name: 'sak',
              conversion_factor: 1,
              is_base_unit: true,
              buy_price: 50000,
              sell_price: 62000,
            },
          ],
        },
      ],
    },
    { userId: ownerId, createdBy: `Owner E2E 40 ${suffix}`, allowBuyPrice: true }
  );
  const variantId = prod.variants[0].id;

  // Tambah stok awal di Gudang B untuk varian yang sama
  await query(
    `INSERT INTO site_variant_stocks (id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock)
     VALUES ($1, $2, $3, 20, 0, 0)
     ON CONFLICT (site_id, variant_id) DO UPDATE SET current_stock = 20`,
    [generateUUIDv7(), warehouseB.id, variantId]
  );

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

  const createdOrderIds: string[] = [];

  try {
    // 1. Buat & konfirmasi 2 Nota Pelayanan sehingga menghasilkan 2 tiket di Gudang A & 1 tiket di Gudang B
    const order1Create = await httpJson(baseUrl, 'POST', '/service-orders', token, {
      customer_name: `Pak Hendra ${suffix}`,
      customer_phone: '081234567890',
      items: [
        { variant_id: variantId, fulfillment_site_id: warehouseA.id, unit_name: 'sak', qty_unit: 4 },
        { variant_id: variantId, fulfillment_site_id: warehouseB.id, unit_name: 'sak', qty_unit: 3 },
      ],
    });
    assert.equal(order1Create.status, 201);
    const order1Id = order1Create.body.data.id;
    createdOrderIds.push(order1Id);

    const order1Confirm = await httpJson(baseUrl, 'POST', `/service-orders/${order1Id}/confirm`, token, {
      mode: 'PICKUP_NOW',
    });
    assert.equal(order1Confirm.status, 200);
    assert.equal(order1Confirm.body.data.pickup_tickets.length, 2);

    const order2Create = await httpJson(baseUrl, 'POST', '/service-orders', token, {
      customer_name: `Bu Sari ${suffix}`,
      items: [
        { variant_id: variantId, fulfillment_site_id: warehouseA.id, unit_name: 'sak', qty_unit: 2 },
      ],
    });
    assert.equal(order2Create.status, 201);
    const order2Id = order2Create.body.data.id;
    createdOrderIds.push(order2Id);

    const order2Confirm = await httpJson(baseUrl, 'POST', `/service-orders/${order2Id}/confirm`, token, {
      mode: 'PICKUP_NOW',
    });
    assert.equal(order2Confirm.status, 200);
    assert.equal(order2Confirm.body.data.pickup_tickets.length, 1);

    // 2. Cek summary & badge PENDING_PICKUP per Gudang
    const listAllRes = await httpJson(baseUrl, 'GET', '/pickup-tickets?limit=10', token);
    assert.equal(listAllRes.status, 200);
    assert(listAllRes.body.summary, 'summary harus tersedia di GET /pickup-tickets');
    assert(listAllRes.body.summary.pending_pickup_count >= 3);

    const badgeA = listAllRes.body.summary.by_site.find((s: any) => s.site_id === warehouseA.id);
    const badgeB = listAllRes.body.summary.by_site.find((s: any) => s.site_id === warehouseB.id);
    assert.equal(badgeA?.pending_pickup_count, 2, 'Gudang A harus punya 2 tiket PENDING_PICKUP');
    assert.equal(badgeB?.pending_pickup_count, 1, 'Gudang B harus punya 1 tiket PENDING_PICKUP');

    // 3. Cek filter siteId + status=PENDING_PICKUP + search
    const filterARes = await httpJson(
      baseUrl,
      'GET',
      `/pickup-tickets?status=PENDING_PICKUP&siteId=${warehouseA.id}&search=${encodeURIComponent(`Hendra ${suffix}`)}`,
      token
    );
    assert.equal(filterARes.status, 200);
    assert.equal(filterARes.body.total, 1);
    const ticketAToComplete = filterARes.body.data[0];
    assert.equal(ticketAToComplete.status, 'PENDING_PICKUP');

    // 4. Konfirmasi darurat selesai muat oleh Owner dari Web Admin
    const completeRes = await httpJson(
      baseUrl,
      'POST',
      `/pickup-tickets/${ticketAToComplete.id}/complete`,
      token,
      {
        receiver_name: `Supir Budi ${suffix}`,
        notes: '[Konfirmasi Darurat Web Admin] HP gudang lowbat',
      }
    );
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.body.data.status, 'COMPLETED');
    assert.equal(completeRes.body.data.receiver_name, `Supir Budi ${suffix}`);

    // 5. Pastikan badge Gudang A berkurang jadi 1 & tiket muncul di filter COMPLETED + search receiver_name
    const afterRes = await httpJson(
      baseUrl,
      'GET',
      `/pickup-tickets?status=COMPLETED&search=${encodeURIComponent(`Supir Budi ${suffix}`)}`,
      token
    );
    assert.equal(afterRes.status, 200);
    assert.equal(afterRes.body.total, 1);
    assert.equal(afterRes.body.data[0].id, ticketAToComplete.id);

    const updatedBadgeA = afterRes.body.summary.by_site.find((s: any) => s.site_id === warehouseA.id);
    assert.equal(updatedBadgeA?.pending_pickup_count, 1, 'Badge Gudang A harus turun menjadi 1');
    assert.equal(updatedBadgeA?.completed_today_count, 1, 'completed_today_count Gudang A harus menjadi 1');

    // 6. Cek stok fisik Gudang A terpotong 4 (dari 30 -> 26) & soft_hold tinggal 2
    const stockARes = await query(
      `SELECT current_stock::text, soft_hold_stock::text FROM site_variant_stocks WHERE site_id = $1 AND variant_id = $2`,
      [warehouseA.id, variantId]
    );
    assert.equal(Number(stockARes.rows[0].current_stock), 26);
    assert.equal(Number(stockARes.rows[0].soft_hold_stock), 2);

    console.log('✅ testIssue40AdminPickupTickets PASSED');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const oid of createdOrderIds) {
      await query('DELETE FROM warehouse_pickup_tickets WHERE order_id = $1', [oid]);
      await query('DELETE FROM service_order_items WHERE order_id = $1', [oid]);
      await query('DELETE FROM service_orders WHERE id = $1', [oid]);
    }
    await query('DELETE FROM stock_movements WHERE variant_id = $1', [variantId]);
    await query('DELETE FROM site_variant_stocks WHERE variant_id = $1', [variantId]);
    await query('DELETE FROM product_variants WHERE id = $1', [variantId]);
    await query('DELETE FROM products WHERE id = $1', [prod.id]);
    if (createdMainStoreId) {
      await query('DELETE FROM storage_sites WHERE id = $1', [createdMainStoreId]);
    }
    await query('DELETE FROM storage_sites WHERE id = $1', [warehouseA.id]);
    await query('DELETE FROM storage_sites WHERE id = $1', [warehouseB.id]);
    await query('DELETE FROM users WHERE id = $1', [ownerId]);
    await pool.end();
  }
}

run().catch((err) => {
  console.error('❌ testIssue40AdminPickupTickets FAILED:', err);
  process.exit(1);
});

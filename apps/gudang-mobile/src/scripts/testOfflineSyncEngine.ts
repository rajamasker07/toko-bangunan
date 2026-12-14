import assert from 'node:assert/strict';
import { ApiError } from '../services/apiClient';
import { createInMemoryOfflineDbAdapter } from '../offline/localDb';
import { createCatalogRepository } from '../offline/catalogRepository';
import { createSyncEngine, type SyncApiTransport } from '../offline/syncEngine';
import type { CatalogDeltaSyncPayload, CatalogProductItem, StockOpnameConflictDetails } from '../types';

function makeProduct(overrides: Partial<CatalogProductItem> & { id: string; name: string; sku: string }): CatalogProductItem {
  return {
    barcode: null,
    category_id: 'cat-semen',
    category_name: 'Semen',
    brand_id: 'brand-tp',
    brand: 'Tiga Roda',
    supplier_id: null,
    supplier_name: null,
    has_variants: false,
    is_active: true,
    total_stock: 100,
    total_reserved_stock: 5,
    total_available_stock: 95,
    variant_count: 1,
    has_low_stock: false,
    has_out_of_stock: false,
    has_unbarcoded_variant: false,
    has_any_barcode: true,
    variants: [
      {
        id: `var-${overrides.id}`,
        variant_name: '40 Kg',
        sku: `${overrides.sku}-40`,
        barcode: `899${overrides.sku}`,
        current_stock: 100,
        reserved_stock: 5,
        available_stock: 95,
        min_stock: 10,
        is_active: true,
        attributes: { Kemasan: '40 Kg' },
        units: [
          {
            id: `u-${overrides.id}`,
            unit_name: 'Sak',
            conversion_factor: 1,
            is_base_unit: true,
            buy_price: null,
            sell_price: 62000,
            wholesale_price: 60000,
          },
        ],
      },
    ],
    ...overrides,
  };
}

async function runTests() {
  console.log('🧪 Memulai pengujian Mobile Offline-First Engine (Issue #20)...\n');

  const db = createInMemoryOfflineDbAdapter();
  const repo = createCatalogRepository(db);

  // 1. Uji Delta Sync Upsert, Search Lokal, Barcode Lookup, & Tombstone Delete
  console.log('1. Menguji cermin katalog lokal (full/delta sync, search, barcode, tombstones)...');
  const p1 = makeProduct({ id: 'prod-1', name: 'Semen Tiga Roda', sku: 'SMN1' });
  const p2 = makeProduct({
    id: 'prod-2',
    name: 'Pasir Bangka Curah',
    sku: 'PSR1',
    category_id: 'cat-pasir',
    category_name: 'Pasir & Batu',
    brand: 'Lokal',
    total_stock: 0,
    total_reserved_stock: 0,
    total_available_stock: 0,
    has_out_of_stock: true,
    has_low_stock: true,
    has_unbarcoded_variant: true,
    has_any_barcode: false,
    variants: [
      {
        id: 'var-prod-2',
        variant_name: 'Curah',
        sku: 'PSR1-C',
        barcode: null,
        current_stock: 0,
        reserved_stock: 0,
        available_stock: 0,
        min_stock: 5,
        is_active: true,
        units: [{ id: 'u-p2', unit_name: 'Kibik', conversion_factor: 1, is_base_unit: true, buy_price: null, sell_price: 250000, wholesale_price: null }],
      },
    ],
  });

  const initialPayload: CatalogDeltaSyncPayload = {
    server_time: '2026-12-03T01:00:00.000Z',
    sync_mode: 'full',
    updated_since: null,
    has_more: false,
    next_cursor: null,
    total_changed_products: 2,
    products: [p1, p2],
    deleted_product_ids: [],
    deleted_variant_ids: [],
    categories: [
      { id: 'cat-root', name: 'Material Dasar', parent_id: null, description: null, children: [
        { id: 'cat-semen', name: 'Semen', parent_id: 'cat-root', description: null, children: [] },
        { id: 'cat-pasir', name: 'Pasir & Batu', parent_id: 'cat-root', description: null, children: [] },
      ] },
    ],
    brands: [{ id: 'brand-tp', name: 'Tiga Roda', product_count: 1 }],
  };

  await repo.applyDeltaSyncBatch(initialPayload, {
    serverOrigin: 'http://192.168.1.10:5000',
    canViewBuyPrice: false,
    isFinalPage: true,
  });

  const stats = await repo.getStats();
  assert.equal(stats.productCount, 2);
  assert.equal(stats.variantCount, 2);
  assert.equal(stats.lastSyncAt, '2026-12-03T01:00:00.000Z');

  // Search offline: keyword, bulk (hasBarcode=false), out-of-stock, recursive parent category
  const byKeyword = await repo.searchLocalProducts({ search: 'semen roda' });
  assert.equal(byKeyword.length, 1);
  assert.equal(byKeyword[0].id, 'prod-1');

  const bulkOnly = await repo.searchLocalProducts({ hasBarcode: false });
  assert.equal(bulkOnly.length, 1);
  assert.equal(bulkOnly[0].id, 'prod-2');

  const outOnly = await repo.searchLocalProducts({ stockStatus: 'out' });
  assert.equal(outOnly.length, 1);
  assert.equal(outOnly[0].id, 'prod-2');

  const byParentCat = await repo.searchLocalProducts({ categoryId: 'cat-root' });
  assert.equal(byParentCat.length, 2, 'Filter kategori induk harus mencakup subkategori');

  // Lookup barcode offline instan
  const bcHit = await repo.lookupBarcodeLocal('899SMN1');
  assert.ok(bcHit && bcHit.matched_variant_id === 'var-prod-1');

  // Tombstone deletion pada delta sync
  await repo.applyDeltaSyncBatch(
    {
      server_time: '2026-12-03T01:05:00.000Z',
      sync_mode: 'delta',
      updated_since: '2026-12-03T00:59:58.000Z',
      has_more: false,
      next_cursor: null,
      total_changed_products: 0,
      products: [],
      deleted_product_ids: ['prod-2'],
      deleted_variant_ids: [],
    },
    { serverOrigin: 'http://192.168.1.10:5000', canViewBuyPrice: false, isFinalPage: true }
  );
  const afterTombStats = await repo.getStats();
  assert.equal(afterTombStats.productCount, 1);
  assert.equal(afterTombStats.variantCount, 1);

  // Role change (gudang -> owner) mereset cermin agar tidak mencampur data redaksi buy_price
  const wasReset = await repo.ensureMirrorContext({
    serverOrigin: 'http://192.168.1.10:5000',
    canViewBuyPrice: true,
  });
  assert.equal(wasReset, true);
  assert.equal((await repo.getStats()).productCount, 0);

  // Isi ulang 2 produk untuk pengujian FIFO Outbox & Konflik
  await repo.applyDeltaSyncBatch(initialPayload, {
    serverOrigin: 'http://192.168.1.10:5000',
    canViewBuyPrice: true,
    isFinalPage: true,
  });
  console.log('   ✅ Cermin katalog lokal, search, barcode, tombstones, & isolasi peran lulus.');

  // 2. Uji FIFO Outbox, Head-of-Line Conflict Isolation, Network Backoff, & 4 Strategi Resolusi
  console.log('2. Menguji FIFO sync_outbox, head-of-line blocking per entity, & resolusi konflik...');
  const executedCalls: Array<{ op: string; idempotencyKey: string; payload: any }> = [];
  let simulateOffline = false;
  let simulateConflictOnVar1 = true;

  const mockConflictDetails: StockOpnameConflictDetails = {
    conflict_type: 'STOCK_CHANGED_CONCURRENTLY',
    variant_id: 'var-prod-1',
    product_id: 'prod-1',
    product_name: 'Semen Tiga Roda',
    variant_name: '40 Kg',
    sku: 'SMN1-40',
    expected_previous_stock: 100,
    server_current_stock: 90,
    server_reserved_stock: 10,
    server_available_stock: 80,
    submitted_mode: 'SET',
    submitted_amount: 95,
    offline_delta: -5,
    suggested_delta_rebased_stock: 85,
    recent_movements: [
      {
        id: 'mov-1',
        movement_type: 'SALE_DEDUCT',
        previous_stock: 100,
        quantity_change: -10,
        current_stock: 90,
        reference_no: 'POS-001',
        notes: 'Penjualan kasir',
        created_by: 'Kasir Sari',
        created_at: '2026-12-03T01:02:00.000Z',
      },
    ],
  };

  const mockTransport: SyncApiTransport = {
    async syncCatalogDelta() {
      return { ...initialPayload, sync_mode: 'delta', products: [] };
    },
    async adjustStock(payload, key) {
      if (simulateOffline) {
        throw new ApiError('Tidak dapat menjangkau server', 0, 'NETWORK_ERROR');
      }
      if (payload.variant_id === 'var-prod-1' && simulateConflictOnVar1) {
        throw new ApiError(
          'Konflik stok opname: server berubah 100 -> 90',
          409,
          'STOCK_OPNAME_CONFLICT',
          mockConflictDetails
        );
      }
      executedCalls.push({ op: 'STOCK_ADJUST', idempotencyKey: key, payload });
      return {
        movement_id: 'mov-ok',
        product_id: 'prod-1',
        variant_id: payload.variant_id,
        product_name: 'Semen Tiga Roda',
        variant_name: '40 Kg',
        previous_stock: payload.expected_previous_stock ?? 90,
        quantity_change: 0,
        current_stock: payload.adjustment_mode === 'SET' ? payload.amount : 90 + payload.amount,
        reserved_stock: 10,
        available_stock: 75,
        movement_type: payload.movement_type,
        reference_no: null,
        notes: payload.notes,
        created_by: 'Gudang',
        user_id: 'u1',
      };
    },
    async recordOpnameItemCount() {
      return {};
    },
    async submitOpnameSession() {
      return {};
    },
    async uploadMedia(input) {
      executedCalls.push({ op: 'UPLOAD_MEDIA', idempotencyKey: input.purpose, payload: input });
      return {
        id: `m-${input.purpose}`,
        purpose: input.purpose,
        url: `/api/v1/media/m-${input.purpose}/file`,
        signed_url: `/api/v1/media/m-${input.purpose}/file?sig=ok`,
        mime_type: input.mimeType,
        size_bytes: 1234,
        created_at: new Date().toISOString(),
      };
    },
    async pickupReservation(rid, payload, key) {
      executedCalls.push({ op: 'RESERVATION_PICKUP', idempotencyKey: key, payload: { rid, ...payload } });
      return {};
    },
    async createGoodsIssue(payload, key) {
      executedCalls.push({ op: 'GOODS_ISSUE_CREATE', idempotencyKey: key, payload });
      return {
        id: 'gi-1',
        issue_code: 'OUT-20261204-TEST',
        issue_type: payload.issue_type,
        status: 'COMPLETED',
        recipient_name: payload.recipient_name ?? null,
        manual_invoice_no: payload.manual_invoice_no ?? null,
        vehicle_plate: payload.vehicle_plate ?? null,
        driver_name: payload.driver_name ?? null,
        notes: payload.notes ?? null,
        photo_url: payload.photo_url ?? null,
        signature_url: payload.signature_url ?? null,
        issued_by_user_id: 'u1',
        issued_by_name: 'Gudang',
        issued_at: new Date().toISOString(),
        voided_by_user_id: null,
        voided_by_name: null,
        voided_at: null,
        void_reason: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        item_count: payload.items.length,
        total_qty_base: payload.items.reduce((s, it) => s + (it.qty_base ?? it.qty_input), 0),
        items: payload.items.map((it, idx) => ({
          id: `gii-${idx}`,
          product_id: 'prod-1',
          product_name: 'Semen Tiga Roda',
          variant_id: it.variant_id,
          variant_name: '40 Kg',
          sku: 'SMN1-40',
          unit_name: it.unit_name || 'Sak',
          conversion_factor: it.conversion_factor || 1,
          qty_input: it.qty_input,
          qty_base: it.qty_base ?? it.qty_input,
          stock_before: 85,
          stock_after: 80,
          live_reserved_stock: 10,
        })),
      };
    },
  };

  const engine = createSyncEngine({ db, catalogRepo: repo, api: mockTransport });

  // Antre 3 item FIFO:
  // #1: var-prod-1 Opname (akan kena 409 CONFLICT)
  // #2: var-prod-1 Restock +20 (HARUS ditahan karena entity_id sama dengan #1!)
  // #3: var-prod-2 Restock +15 (HARUS tetap tersinkron karena entity_id berbeda!)
  const q1 = await engine.enqueueStockAdjust({
    payload: {
      variant_id: 'var-prod-1',
      adjustment_mode: 'SET',
      amount: 95,
      movement_type: 'STOCK_OPNAME',
      notes: 'Opname offline',
      expected_previous_stock: 100,
    },
    idempotencyKey: 'idem-q1',
    entityLabel: 'Semen Tiga Roda — 40 Kg',
    summaryText: 'Opname 100 -> 95 Sak',
    localSnapshot: {
      current_stock: 100,
      reserved_stock: 5,
      base_unit_name: 'Sak',
      product_name: 'Semen Tiga Roda',
      variant_name: '40 Kg',
      sku: 'SMN1-40',
    },
  });

  const q2 = await engine.enqueueStockAdjust({
    payload: {
      variant_id: 'var-prod-1',
      adjustment_mode: 'ADD',
      amount: 20,
      movement_type: 'PURCHASE_RESTOCK',
      notes: 'Restock lanjutan var 1',
    },
    idempotencyKey: 'idem-q2',
    entityLabel: 'Semen Tiga Roda — 40 Kg',
    summaryText: '+20 Sak',
    localSnapshot: {
      current_stock: 95,
      reserved_stock: 5,
      base_unit_name: 'Sak',
      product_name: 'Semen Tiga Roda',
      variant_name: '40 Kg',
      sku: 'SMN1-40',
    },
  });

  const q3 = await engine.enqueueStockAdjust({
    payload: {
      variant_id: 'var-prod-2',
      adjustment_mode: 'ADD',
      amount: 15,
      movement_type: 'PURCHASE_RESTOCK',
      notes: 'Restock pasir',
    },
    idempotencyKey: 'idem-q3',
    entityLabel: 'Pasir Bangka Curah — Curah',
    summaryText: '+15 Kibik',
    localSnapshot: {
      current_stock: 0,
      reserved_stock: 0,
      base_unit_name: 'Kibik',
      product_name: 'Pasir Bangka Curah',
      variant_name: 'Curah',
      sku: 'PSR1-C',
    },
  });

  assert.ok(q1.seq < q2.seq && q2.seq < q3.seq, 'Urutan seq FIFO wajib menaik');

  // Uji optimistik overlay di getLocalVariantWithOverlay sebelum flush
  const overlayBefore = await repo.getLocalVariantWithOverlay('var-prod-1');
  assert.equal(overlayBefore?.pendingOutboxCount, 2);
  assert.equal(overlayBefore?.variant.current_stock, 115, '95 (opname) + 20 (restock) = 115');

  // Uji network error -> exponential backoff & hentikan flush
  simulateOffline = true;
  const offlineFlush = await engine.flushOutbox({ ignoreBackoff: true });
  assert.equal(offlineFlush.stoppedOnNetworkError, true);
  assert.equal((await db.getOutboxById(q1.id))?.retry_count, 1);
  assert.ok((await db.getOutboxById(q1.id))?.next_retry_at);

  // Kembali online -> q1 CONFLICT, q2 ditahan (skippedBlocked), q3 SYNCED!
  simulateOffline = false;
  const flush1 = await engine.flushOutbox({ ignoreBackoff: true });
  assert.equal(flush1.conflicts, 1);
  assert.equal(flush1.skippedBlocked, 1);
  assert.equal(flush1.synced, 1);
  assert.equal((await db.getOutboxById(q1.id))?.status, 'CONFLICT');
  assert.equal((await db.getOutboxById(q2.id))?.status, 'PENDING');
  assert.equal((await db.getOutboxById(q3.id))?.status, 'SYNCED');

  // Guardrail resolusi konflik: tolak CUSTOM_VALUE < server_reserved_stock (10)
  await assert.rejects(
    () => engine.resolveConflict(q1.id, 'CUSTOM_VALUE', { customAmount: 5 }),
    /Ditahan\/Titipan/
  );

  // Selesaikan konflik q1 dengan strategi REBASE_DELTA (90 + (-5) = 85), expected_previous_stock=90
  simulateConflictOnVar1 = false;
  const resolveRes = await engine.resolveConflict(q1.id, 'REBASE_DELTA', { flushIfOnline: true });
  assert.equal(resolveRes.resolved, true);
  assert.equal(resolveRes.flushSummary?.synced, 2, 'q1 yang selesai + q2 yang semula terblokir harus keduanya SYNCED berurutan FIFO!');

  // Verifikasi q1 dijalankan SEBELUM q2 dengan nilai 85 dan idempotency key baru
  const var1Calls = executedCalls.filter(
    (c) => c.op === 'STOCK_ADJUST' && c.payload.variant_id === 'var-prod-1'
  );
  assert.equal(var1Calls.length, 2);
  assert.equal(var1Calls[0].payload.amount, 85);
  assert.equal(var1Calls[0].payload.expected_previous_stock, 90);
  assert.notEqual(var1Calls[0].idempotencyKey, 'idem-q1');
  assert.equal(var1Calls[1].idempotencyKey, 'idem-q2');

  // 3. Uji RESERVATION_PICKUP dengan lampiran foto & TTD lokal tertunda
  console.log('3. Menguji antrean RESERVATION_PICKUP offline dengan staged media POD...');
  const qPickup = await engine.enqueueReservationPickup({
    reservationId: 'resv-1',
    reservationCode: 'TTP-20261203-0001',
    payload: {
      receiver_name: 'Pak Supir',
      items: [{ item_id: 'ri-1', qty_picked_up_base: 5 }],
    },
    idempotencyKey: 'idem-pickup-1',
    entityLabel: 'TTP-20261203-0001 — Proyek A',
    summaryText: 'Pickup 1 item oleh Pak Supir',
    pendingMedia: {
      photo: {
        purpose: 'PICKUP_PHOTO',
        uri: 'file:///tmp/pod.jpg',
        fileName: 'pod.jpg',
        mimeType: 'image/jpeg',
        base64: 'AAAA',
      },
      signature: {
        purpose: 'PICKUP_SIGNATURE',
        uri: 'data:image/png;base64,BBBB',
        fileName: 'sig.png',
        mimeType: 'image/png',
        base64: 'BBBB',
      },
    },
  });

  const flushPickup = await engine.flushOutbox({ ignoreBackoff: true });
  assert.equal(flushPickup.synced, 1);
  assert.equal((await db.getOutboxById(qPickup.id))?.status, 'SYNCED');
  const pickupCall = executedCalls.find((c) => c.op === 'RESERVATION_PICKUP');
  assert.ok(pickupCall);
  assert.equal(pickupCall.payload.photo_url, '/api/v1/media/m-PICKUP_PHOTO/file');
  assert.equal(pickupCall.payload.signature_url, '/api/v1/media/m-PICKUP_SIGNATURE/file');

  // 4. Uji GOODS_ISSUE_CREATE offline (proyeksi pengurangan stok SQLite + staged media POD + flush)
  console.log('4. Menguji antrean GOODS_ISSUE_CREATE offline dengan staged media POD (Issue #22)...');
  const beforeOutVar = await db.getVariantById('var-prod-1');
  const qOut = await engine.enqueueGoodsIssueCreate({
    payload: {
      issue_type: 'SALE_MANUAL',
      recipient_name: 'Proyek Uji Offline',
      items: [
        { variant_id: 'var-prod-1', unit_name: 'Sak', conversion_factor: 1, qty_input: 5, qty_base: 5 },
      ],
    },
    idempotencyKey: 'idem-outbound-1',
    entityLabel: 'Proyek Uji Offline',
    summaryText: 'Keluar 1 item (-5 Sak)',
    pendingMedia: {
      photo: {
        purpose: 'GOODS_ISSUE_PHOTO',
        uri: 'file:///tmp/out-pod.jpg',
        fileName: 'out-pod.jpg',
        mimeType: 'image/jpeg',
        base64: 'CCCC',
      },
      signature: {
        purpose: 'GOODS_ISSUE_SIGNATURE',
        uri: 'data:image/png;base64,DDDD',
        fileName: 'out-sig.png',
        mimeType: 'image/png',
        base64: 'DDDD',
      },
    },
  });
  const afterOptimisticOut = await db.getVariantById('var-prod-1');
  assert.equal(
    afterOptimisticOut?.current_stock,
    Math.max(0, (beforeOutVar?.current_stock ?? 0) - 5),
    'Proyeksi pengurangan stok lokal SQLite wajib langsung berkurang -5 saat antre offline'
  );

  const flushOut = await engine.flushOutbox({ ignoreBackoff: true });
  assert.equal(flushOut.synced, 1);
  assert.equal((await db.getOutboxById(qOut.id))?.status, 'SYNCED');
  const outCall = executedCalls.find((c) => c.op === 'GOODS_ISSUE_CREATE');
  assert.ok(outCall);
  assert.equal(outCall.payload.photo_url, '/api/v1/media/m-GOODS_ISSUE_PHOTO/file');
  assert.equal(outCall.payload.signature_url, '/api/v1/media/m-GOODS_ISSUE_SIGNATURE/file');

  console.log('   ✅ FIFO outbox, head-of-line isolation, resolusi konflik, POD pickup & Goods Issue lulus.');

  // 5. Uji propagasi site_id pada outbox offline (Issue #32)
  console.log('5. Menguji propagasi site_id & update site_stocks di outbox offline (Issue #32)...');
  await repo.applyDeltaSyncBatch(
    {
      server_time: '2026-12-03T02:00:00.000Z',
      sync_mode: 'delta',
      updated_since: '2026-12-03T01:00:00.000Z',
      has_more: false,
      next_cursor: null,
      total_changed_products: 1,
      products: [
        makeProduct({
          id: 'prod-site-offline',
          name: 'Cat Tembok 5Kg',
          sku: 'CAT-5',
          total_stock: 30,
          total_reserved_stock: 0,
          total_available_stock: 30,
          variants: [
            {
              id: 'var-site-offline',
              variant_name: 'Putih',
              sku: 'CAT-5-W',
              barcode: null,
              current_stock: 30,
              reserved_stock: 0,
              available_stock: 30,
              min_stock: 5,
              is_active: true,
              site_stocks: [
                {
                  site_id: 'site-g1',
                  site_code: 'GUDANG-1',
                  variant_id: 'var-site-offline',
                  current_stock: 20,
                  reserved_stock: 0,
                  soft_hold_stock: 0,
                  available_stock: 20,
                },
                {
                  site_id: 'site-store',
                  site_code: 'TOKO-UTAMA',
                  variant_id: 'var-site-offline',
                  current_stock: 10,
                  reserved_stock: 0,
                  soft_hold_stock: 0,
                  available_stock: 10,
                },
              ],
              units: [{ id: 'u-cat', unit_name: 'Pail', conversion_factor: 1, is_base_unit: true, buy_price: null, sell_price: 120000, wholesale_price: null }],
            },
          ],
        }),
      ],
      deleted_product_ids: [],
      deleted_variant_ids: [],
    },
    { serverOrigin: 'http://192.168.1.10:5000', canViewBuyPrice: false, isFinalPage: true }
  );

  const qSiteAdj = await engine.enqueueStockAdjust({
    payload: {
      variant_id: 'var-site-offline',
      site_id: 'site-g1',
      adjustment_mode: 'ADD',
      amount: 7,
      movement_type: 'PURCHASE_RESTOCK',
      notes: 'Restock ke Gudang 1 offline',
    },
    idempotencyKey: 'idem-site-adj-1',
    entityLabel: 'Cat Tembok 5Kg — Putih',
    summaryText: '+7 Pail di Gudang 1',
    localSnapshot: {
      current_stock: 20,
      reserved_stock: 0,
      base_unit_name: 'Pail',
      product_name: 'Cat Tembok 5Kg',
      variant_name: 'Putih',
      sku: 'CAT-5-W',
    },
  });

  const localOverlayAfterAdj = await repo.getLocalVariantById('var-site-offline');
  const g1Overlay = localOverlayAfterAdj?.site_stocks?.find((s) => s.site_id === 'site-g1');
  const storeOverlay = localOverlayAfterAdj?.site_stocks?.find((s) => s.site_id === 'site-store');
  assert.equal(g1Overlay?.current_stock, 27, 'Stok lokal site_g1 wajib optimistik +7 menjadi 27');
  assert.equal(storeOverlay?.current_stock, 10, 'Stok site_store tidak boleh ikut berubah');

  const flushSite = await engine.flushOutbox({ ignoreBackoff: true });
  assert.equal(flushSite.synced, 1);
  assert.equal((await db.getOutboxById(qSiteAdj.id))?.status, 'SYNCED');
  const siteAdjCall = executedCalls.find(
    (c) => c.op === 'STOCK_ADJUST' && c.payload?.variant_id === 'var-site-offline'
  );
  assert.equal(siteAdjCall?.payload?.site_id, 'site-g1', 'site_id wajib ikut terkirim saat flush');
  console.log('   ✅ Propagasi site_id & update site_stocks di outbox offline lulus.');

  console.log('\n🎉 SEMUA PENGUJIAN MOBILE OFFLINE-FIRST ENGINE ISSUE #20 LULUS 100%!');
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian Mobile Offline Engine GAGAL:', err);
  process.exit(1);
});

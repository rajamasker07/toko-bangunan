import assert from 'node:assert/strict';
import { addQty, clampQty, parseDecimal, roundQty } from '../utils/decimal';
import { buildLocationQrPayload, parseWarehouseDeepLink } from '../utils/deepLink';
import { canApproveOpname, hasPermission } from '../utils/rbac';
import { setSecureStorageBackendForTest } from '../storage/secureStorage';
import { quickPinManager } from '../utils/quickPin';
import {
  ApiError,
  buildGoodsReceiptsQueryString,
  buildMovementsQueryString,
  buildNotificationsQueryString,
  buildOpnameSessionsQueryString,
  buildPickupTicketsQueryString,
  buildProductsQueryString,
  buildReservationCouponsQueryString,
  buildReservationsQueryString,
  buildWarehouseLocationsQueryString,
  extractBase64FromDataUri,
  fetchJson,
  getAccessToken,
  getRefreshToken,
  resetApiClientStateForTest,
  resolveServerAssetUrl,
  setAuthTokens,
} from '../services/apiClient';
import { THEME_PALETTES } from '../theme/tokens';
import {
  calculateLogisticsEstimate,
  convertFromUnit,
  flattenCategoryTree,
  getCatalogDisplayVariants,
  sumMixedUnitQuantities,
} from '../utils/unitConversion';
import { generateIdempotencyKey } from '../utils/idempotency';
import {
  buildGoodsReceiptRejectionWaMessage,
  buildWhatsAppUrl,
  normalizeIndonesianPhoneToWa,
  pickBestSalesPhone,
} from '../utils/whatsapp';
import { formatSignedQtyChange, getMovementMeta } from '../utils/movementLabels';
import {
  buildPickupReceiptHtml,
  buildPickupReceiptWhatsappText,
  buildSafeReceiptPdfFilename,
  buildWarehouseTicketHandoverReceiptStubs,
  escapeHtml,
} from '../utils/pickupReceiptPdf';
import {
  buildLocationLabelHtml,
  buildSafeLocationPdfFilename,
  getLocationTypeLabel,
} from '../utils/locationLabelPdf';
import {
  buildAndroidAlertChannelConfig,
  isValidExpoPushTokenFormat,
  resolveNotificationRoute,
  sanitizePushRegistrationError,
} from '../utils/pushNotifications';
import {
  buildGalleryPickerOptions,
  computeResizeDimensions,
  formatBytesCompact,
  getPodCompressionPlans,
} from '../utils/podImageCompressor';
import { encodeStrokesToPngDataUri } from '../utils/signaturePngEncoder';
import { hasExpoNativeModule } from '../utils/optionalNative';
import { appUpdateCacheStore, preferencesStore } from '../storage/preferences';
import {
  getVariantSiteStock,
  sortStoreFirstSites,
  sortWarehouseFirstSites,
} from '../utils/siteStock';
import {
  formatCouponTtlRemaining,
  getReservationItemFreeBalanceBase,
} from '../utils/reservationCoupon';
import {
  buildCachedApkFilename,
  compareSemver,
  computeVersionCode,
  evaluateReleasesForUpdate,
  extractSha256Digest,
  formatFileSizeLabel,
  parseReleaseDirective,
  parseSemver,
  selectBestApkAsset,
  type GitHubReleaseRaw,
} from '../utils/appUpdater';
import type {
  CatalogProductItem,
  CategoryTreeNode,
  ReservationDetailPayload,
  ReservationPickupRecord,
  SupplierSalesItem,
  VariantUnitItem,
} from '../types';

async function runTests() {
  console.log('🧪 Memulai pengujian fondasi Mobile Expo (Issue #12)...\n');

  // 1. Uji aritmetika desimal (anti floating-point drift)
  console.log('1. Menguji utilitas desimal NUMERIC PostgreSQL...');
  assert.equal(addQty(0.1, 0.2), 0.3);
  assert.equal(parseDecimal('120.50'), 120.5);
  assert.equal(parseDecimal('12,25'), 12.25);
  assert.equal(roundQty(-0.001), 0);
  assert.equal(clampQty(-5, 0, 100), 0);
  assert.equal(clampQty(150, 0, 100), 100);
  console.log('   ✓ Aritmetika desimal 2 digit presisi akurat.');

  // 2. Uji parser deep link QR (udsahabat:// & legacy bangunjaya://)
  console.log('2. Menguji parser deep link QR (udsahabat:// & bangunjaya://)...');
  const vLink = parseWarehouseDeepLink('udsahabat://v/01950000-0000-7000-8000-000000000001');
  assert.deepEqual(vLink, {
    type: 'variant',
    id: '01950000-0000-7000-8000-000000000001',
    route: '/v/01950000-0000-7000-8000-000000000001',
  });
  const rLink = parseWarehouseDeepLink('udsahabat://r/ttp-20261128-ab12');
  assert.deepEqual(rLink, {
    type: 'reservation',
    code: 'TTP-20261128-AB12',
    route: '/r/TTP-20261128-AB12',
  });
  const legacyV = parseWarehouseDeepLink('bangunjaya://v/abc-123');
  assert.equal(legacyV?.route, '/v/abc-123');
  const rawTicket = parseWarehouseDeepLink('TTP-20261128-XYZ9');
  assert.equal(rawTicket?.route, '/r/TTP-20261128-XYZ9');
  assert.equal(parseWarehouseDeepLink('https://example.com/v/123'), null);
  console.log('   ✓ Parser deep link QR & tiket TTP akurat.');

  // 3. Uji RBAC & Palet Tema selaras Frontend
  console.log('3. Menguji RBAC helper & palet tema Light/Dark/Outdoor...');
  assert.equal(hasPermission(['stock:adjust'], 'gudang', 'stock:adjust'), true);
  assert.equal(hasPermission(['stock:adjust'], 'gudang', 'products:view_buy_price'), false);
  assert.equal(hasPermission([], 'owner', 'products:view_buy_price'), true);
  assert.equal(THEME_PALETTES.light.bg, '#f8fafc');
  assert.equal(THEME_PALETTES.dark.bg, '#020617');
  assert.equal(THEME_PALETTES.outdoor.borderWidth, 2);
  console.log('   ✓ RBAC & design tokens selaras frontend valid.');

  // 4. Uji Quick PIN salted SHA-256
  console.log('4. Menguji penyimpanan & verifikasi Quick PIN terenkripsi...');
  const store = new Map<string, string>();
  setSecureStorageBackendForTest({
    getItem: async (k) => store.get(k) ?? null,
    setItem: async (k, v) => {
      store.set(k, v);
    },
    deleteItem: async (k) => {
      store.delete(k);
    },
  });

  await quickPinManager.setPin('258046');
  assert.equal(await quickPinManager.hasConfiguredPin(), true);
  assert.equal(await quickPinManager.verifyPin('258046'), true);
  assert.equal(await quickPinManager.verifyPin('000000'), false);
  // Pastikan plaintext PIN tidak pernah disimpan mentah
  for (const val of store.values()) {
    assert.notEqual(val, '258046', 'PIN tidak boleh disimpan dalam bentuk plaintext!');
  }
  await quickPinManager.clearPin();
  assert.equal(await quickPinManager.hasConfiguredPin(), false);
  console.log('   ✓ Quick PIN SHA-256 salted hash & verifikasi valid.');

  // 5. Uji Single-Flight Refresh Mutex pada apiClient.ts (5 request 401 paralel -> 1x /auth/refresh)
  console.log('5. Menguji Single-Flight Refresh Mutex (5 request 401 paralel)...');
  resetApiClientStateForTest();
  await setAuthTokens('expired-access-token', 'valid-refresh-token-1');

  let refreshCallCount = 0;
  let protectedRetryCount = 0;
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const authHeader = (init?.headers as Record<string, string>)?.Authorization || '';

      if (url.endsWith('/auth/refresh')) {
        refreshCallCount += 1;
        await new Promise((r) => setTimeout(r, 40));
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              access_token: 'fresh-access-token-2',
              refresh_token: 'fresh-refresh-token-2',
              user: { id: 'u1', username: 'gudang1', full_name: 'Staf', role: 'gudang', is_active: true, must_change_password: false, email: null },
              permissions: ['products:read', 'stock:adjust'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json', 'X-App-Version': '1.1.0' } }
        );
      }

      if (authHeader === 'Bearer expired-access-token') {
        return new Response(
          JSON.stringify({ success: false, code: 'TOKEN_EXPIRED', message: 'Token kedaluwarsa' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }

      protectedRetryCount += 1;
      return new Response(
        JSON.stringify({ success: true, data: { ok: true, attempt: protectedRetryCount } }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'X-App-Version': '1.1.0' } }
      );
    }) as typeof fetch;

    const parallelResults = await Promise.all(
      Array.from({ length: 5 }, (_, i) => fetchJson<{ ok: boolean }>(`/products/item-${i}`))
    );

    assert.equal(parallelResults.length, 5);
    assert.equal(refreshCallCount, 1, `Harus tepat 1x /auth/refresh, aktual: ${refreshCallCount}`);
    assert.equal(protectedRetryCount, 5);
    assert.equal(await getAccessToken(), 'fresh-access-token-2');
    assert.equal(await getRefreshToken(), 'fresh-refresh-token-2');

    // 5b. Pastikan error 503 saat refresh TIDAK menghapus refresh_token lokal
    await setAuthTokens('expired-access-token', 'keep-me-refresh-token');
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/refresh')) {
        return new Response(JSON.stringify({ success: false, message: 'Server busy' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: false, code: 'TOKEN_EXPIRED' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await assert.rejects(() => fetchJson('/products'), (err: any) => err instanceof ApiError && err.status === 503);
    assert.equal(
      await getRefreshToken(),
      'keep-me-refresh-token',
      'Refresh token wajib dipertahankan saat server 503/offline'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('   ✓ Single-flight refresh mutex (5 paralel -> 1 refresh) & proteksi token offline valid.');

  // 6. Uji Kalkulator Multi-Satuan & Estimasi Muatan Logistik (Issue #13 A2)
  console.log('6. Menguji kalkulator multi-satuan, hitung campuran & estimasi muatan truk...');
  const sampleUnits: VariantUnitItem[] = [
    { id: 'u-btg', unit_name: 'Batang', conversion_factor: 1, is_base_unit: true, buy_price: null, sell_price: 68000, wholesale_price: 65000 },
    { id: 'u-ikt', unit_name: 'Ikat', conversion_factor: 10, is_base_unit: false, buy_price: null, sell_price: 660000, wholesale_price: 640000 },
    { id: 'u-trk', unit_name: 'Truk', conversion_factor: 200, is_base_unit: false, buy_price: null, sell_price: 12800000, wholesale_price: null },
  ];

  // 0.5 Truk -> 100 Batang -> 10 Ikat
  const fromTruck = convertFromUnit(0.5, 'u-trk', sampleUnits);
  assert.equal(fromTruck.baseQty, 100);
  const ikatRow = fromTruck.rows.find((r) => r.unit.id === 'u-ikt');
  assert.equal(ikatRow?.equivalentQty, 10);

  // 25 Batang -> breakdown "2 Ikat + 5 Batang"
  const fromBatang = convertFromUnit(25, 'u-btg', sampleUnits);
  assert.equal(fromBatang.rows.find((r) => r.unit.id === 'u-ikt')?.breakdownLabel, '2 Ikat + 5 Batang');

  // Hitung campuran: 3 Ikat + 4 Batang = 34 Batang
  const mixed = sumMixedUnitQuantities({ 'u-ikt': 3, 'u-btg': 4 }, sampleUnits);
  assert.equal(mixed.baseQty, 34);
  assert.equal(mixed.rows.find((r) => r.unit.id === 'u-ikt')?.equivalentQty, 3.4);

  // Estimasi muatan: 100 Sak * 40 kg = 4000 kg (4 Ton) -> Truk Double (CDD)
  const logistics = calculateLogisticsEstimate(100, {
    weight: '40.00',
    length: '60',
    width: '40',
    height: '15',
  });
  assert.equal(logistics.totalWeightKg, 4000);
  assert.equal(logistics.totalWeightTons, 4);
  assert.equal(logistics.vehicle?.tier, 'cdd');
  assert.equal(logistics.totalVolumeM3, 3.6);

  // Fallback aman jika berat & dimensi belum diisi
  const emptyLogistics = calculateLogisticsEstimate(10, { weight: null, length: null });
  assert.equal(emptyLogistics.totalWeightKg, null);
  assert.equal(emptyLogistics.vehicle, null);
  console.log('   ✓ Kalkulator konversi, hitung campuran, berat/volume & rekomendasi armada akurat.');

  // 7. Uji Query Builder Omni-Search, Category Tree & Prioritas Varian (Issue #13 A1 & A4)
  console.log('7. Menguji query builder Omni-Search AI, pohon kategori & urutan varian habis/curah...');
  const qs = buildProductsQueryString({
    search: 'cat anti bocor dak',
    mode: 'hybrid',
    categoryId: 'cat-1',
    brand: 'Aquaproof',
    hasBarcode: false,
    stockStatus: 'out',
    limit: 50,
  });
  assert.ok(qs.includes('mode=hybrid'));
  assert.ok(qs.includes('hasBarcode=false'));
  assert.ok(qs.includes('stockStatus=out'));
  assert.ok(qs.includes('categoryId=cat-1'));
  assert.ok(qs.includes('brand=Aquaproof'));

  const tree: CategoryTreeNode[] = [
    {
      id: 'c1',
      name: 'Besi & Baja',
      parent_id: null,
      children: [{ id: 'c1a', name: 'Besi Beton', parent_id: 'c1', children: [] }],
    },
  ];
  const flattened = flattenCategoryTree(tree);
  assert.equal(flattened.length, 2);
  assert.equal(flattened[0].depth, 0);
  assert.equal(flattened[1].depth, 1);

  const mockProduct: CatalogProductItem = {
    id: 'p1',
    name: 'Besi Beton SNI',
    sku: 'BSI',
    barcode: null,
    category_id: 'c1a',
    category_name: 'Besi Beton',
    brand_id: null,
    brand: null,
    supplier_id: null,
    supplier_name: null,
    has_variants: true,
    is_active: true,
    total_stock: 20,
    total_reserved_stock: 0,
    total_available_stock: 20,
    variant_count: 2,
    has_low_stock: true,
    has_out_of_stock: true,
    has_unbarcoded_variant: true,
    variants: [
      { id: 'v1', variant_name: '12mm', sku: 'BSI-12', barcode: '8991', current_stock: 20, reserved_stock: 0, available_stock: 20, min_stock: 5, is_active: true, units: [] },
      { id: 'v2', variant_name: '10mm', sku: 'BSI-10', barcode: null, current_stock: 0, reserved_stock: 0, available_stock: 0, min_stock: 5, is_active: true, units: [] },
    ],
  };
  const outOrdered = getCatalogDisplayVariants(mockProduct, 'out');
  assert.equal(outOrdered[0].variant.id, 'v2', 'Varian stok 0 wajib tampil pertama pada tab Varian Habis');
  const bulkOrdered = getCatalogDisplayVariants(mockProduct, 'bulk');
  assert.equal(bulkOrdered[0].variant.id, 'v2', 'Varian tanpa barcode wajib tampil pertama pada tab Curah');
  console.log('   ✓ Query builder Omni-Search, pohon kategori & prioritas varian habis/curah valid.');

  // 8. Uji Idempotency Key, Normalisasi WhatsApp Sales & Query Builder Issue #14
  console.log('8. Menguji generator idempotency key, WhatsApp sales & query builder operasional...');
  const keyA = generateIdempotencyKey('restock');
  const keyB = generateIdempotencyKey('restock');
  assert.notEqual(keyA, keyB, 'Idempotency key baru harus unik');
  assert.ok(keyA.startsWith('mob-restock-') && keyA.length >= 20 && keyA.length <= 80);

  assert.equal(normalizeIndonesianPhoneToWa('0812-3456-7890'), '6281234567890');
  assert.equal(normalizeIndonesianPhoneToWa('+62 813 9988 7766'), '6281399887766');
  assert.equal(normalizeIndonesianPhoneToWa('123'), null);

  const mockSales: SupplierSalesItem = {
    id: 's1',
    supplier_id: 'sup1',
    name: 'Andi Sales',
    email: null,
    is_active: true,
    notes: null,
    phones: [
      { number: '021-5551234', label: 'Kantor', is_primary: false },
      { number: '0812-9000-1111', label: 'WhatsApp', is_primary: true },
    ],
  };
  assert.equal(pickBestSalesPhone(mockSales)?.number, '0812-9000-1111');
  const waUrl = buildWhatsAppUrl('0812-9000-1111', 'Halo tes stok');
  assert.equal(waUrl, 'https://wa.me/6281290001111?text=Halo%20tes%20stok');

  const movQs = buildMovementsQueryString({
    variantId: 'v-1',
    type: 'PURCHASE_RESTOCK',
    search: 'semen',
    limit: 30,
    offset: 0,
  });
  assert.ok(movQs.includes('variantId=v-1') && movQs.includes('type=PURCHASE_RESTOCK'));

  const resQs = buildReservationsQueryString({
    status: 'ACTIVE',
    deadlineStatus: 'overdue',
    search: 'TTP-2026',
  });
  assert.ok(resQs.includes('status=ACTIVE') && resQs.includes('deadlineStatus=overdue'));
  console.log('   ✓ Idempotency key, WhatsApp sales & query builder operasional akurat.');

  // 9. Uji Template HTML Bukti Serah Terima PDF & Label Mutasi (Issue #14 C3 & E1)
  console.log('9. Menguji generator HTML PDF bukti pickup (C3) & pemetaan label mutasi (E1)...');
  assert.equal(escapeHtml('<script>"&\'</script>'), '&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;');
  const mockReservation: ReservationDetailPayload = {
    id: 'res-1',
    reservation_code: 'TTP-20261129-A1B2',
    invoice_no: 'INV-009',
    customer_name: 'CV Bangun <Jaya>',
    customer_phone: '081200001111',
    customer_address: null,
    status: 'PARTIAL',
    pickup_deadline: '2026-12-02T00:00:00.000Z',
    notes: null,
    created_by: 'Kasir 1',
    is_overdue: false,
    is_due_soon: true,
    days_overdue: 0,
    days_remaining: 2,
    items: [],
    pickups: [],
    created_at: '2026-11-29T00:00:00.000Z',
  };
  const mockPickup: ReservationPickupRecord = {
    id: 'pk-1',
    receiver_name: 'Pak Slamet',
    vehicle_plate: 'B 9988 ZZZ',
    notes: 'Muat tahap 1',
    handed_by: 'Staf Gudang',
    picked_up_at: '2026-11-29T10:30:00.000Z',
    items: [
      {
        product_name: 'Semen Gresik',
        variant_name: '40kg',
        base_unit_name: 'Sak',
        qty_picked_up_base: 25,
        remaining_base_after: 15,
      },
    ],
  };
  const pdfHtml = buildPickupReceiptHtml(mockReservation, mockPickup);
  assert.ok(pdfHtml.includes('UD SAHABAT GUDANG'));
  assert.ok(pdfHtml.includes('TTP-20261129-A1B2'));
  assert.ok(pdfHtml.includes('CV Bangun &lt;Jaya&gt;'), 'Nama pelanggan wajib ter-escape HTML');
  assert.ok(pdfHtml.includes('Pak Slamet') && pdfHtml.includes('B 9988 ZZZ'));
  assert.ok(pdfHtml.includes('25 Sak') && pdfHtml.includes('15 Sak'));

  const safePdfName = buildSafeReceiptPdfFilename('TTP/2026 11#29-A1B2', '01950f00-abcd-7890-cdef');
  assert.equal(safePdfName, 'Bukti-Serah-Terima-TTP-2026-11-29-A1B2-90cdef.pdf');

  const waReceiptText = buildPickupReceiptWhatsappText(mockReservation, mockPickup);
  assert.ok(waReceiptText.includes('*BUKTI SERAH TERIMA BARANG — UD SAHABAT GUDANG*'));
  assert.ok(waReceiptText.includes('TTP-20261129-A1B2') && waReceiptText.includes('*25 Sak*'));

  assert.equal(getMovementMeta('PURCHASE_RESTOCK').shortLabel, 'Restock');
  assert.equal(getMovementMeta('RESERVATION_PICKUP').shortLabel, 'Pickup');
  assert.equal(formatSignedQtyChange(12.5), '+12,5');
  assert.equal(formatSignedQtyChange(-4), '-4');
  assert.equal(formatSignedQtyChange(0), '0');
  console.log('   ✓ Template PDF serah terima (HTML-safe) & label 11 tipe mutasi valid.');

  // 10. Uji Query Builder Goods Receipt, Idempotency GR, & Pesan WA Klaim Tolakan (Issue #15)
  console.log('10. Menguji query builder Goods Receipt, idempotency key GR & pesan WA tolakan (Issue #15)...');
  const grCreateKey = generateIdempotencyKey('gr-create');
  const grReceiveKey = generateIdempotencyKey('gr-receive');
  assert.ok(grCreateKey.startsWith('mob-gr-create-'));
  assert.ok(grReceiveKey.startsWith('mob-gr-receive-'));

  const grQs = buildGoodsReceiptsQueryString({
    status: 'ACTIVE',
    supplierId: 'sup-123',
    hasRejection: true,
    search: 'SJ-001',
    limit: 40,
    offset: 0,
  });
  assert.ok(
    grQs.includes('status=ACTIVE') &&
      grQs.includes('supplierId=sup-123') &&
      grQs.includes('hasRejection=true') &&
      grQs.includes('search=SJ-001')
  );

  const rejectWaMsg = buildGoodsReceiptRejectionWaMessage({
    salesName: 'Pak Agus',
    receiptCode: 'GR-20261130-ABCD',
    deliveryNoteNo: 'SJ-998',
    vehiclePlate: 'W 9123 UQ',
    rejectedItems: [
      {
        productName: 'Semen Tiga Roda',
        variantName: '40kg',
        qtyRejected: '5',
        unitName: 'Sak',
        reason: 'Kemasan basah terkena hujan',
      },
    ],
  });
  assert.ok(rejectWaMsg.includes('Halo Pak Agus'));
  assert.ok(rejectWaMsg.includes('*GR-20261130-ABCD*') && rejectWaMsg.includes('*SJ-998*'));
  assert.ok(rejectWaMsg.includes('Semen Tiga Roda — 40kg: *5 Sak* (Kemasan basah terkena hujan)'));
  console.log('   ✓ Query builder Goods Receipt, idempotency GR & pesan WA klaim tolakan akurat.');

  // 11. Uji Query Builder Stock Opname, RBAC Approver & Idempotency Key (Issue #16)
  console.log('11. Menguji query builder Stock Opname, RBAC approver & idempotency key (Issue #16)...');
  const opnSubmitKey = generateIdempotencyKey('opname-submit');
  const opnApproveKey = generateIdempotencyKey('opname-approve');
  assert.ok(opnSubmitKey.startsWith('mob-opname-submit-'));
  assert.ok(opnApproveKey.startsWith('mob-opname-approve-'));

  assert.equal(canApproveOpname([], 'owner'), true, 'Owner selalu dapat approve opname');
  assert.equal(
    canApproveOpname(['stock:adjust', 'master:write'], 'admin'),
    true,
    'Admin dengan stock:adjust dapat approve opname'
  );
  assert.equal(
    canApproveOpname(['stock:read', 'stock:adjust'], 'gudang'),
    false,
    'Staf gudang tidak boleh approve selisih opname'
  );
  assert.equal(
    canApproveOpname(['stock:read'], 'kasir'),
    false,
    'Kasir tidak boleh approve opname'
  );
  assert.equal(
    canApproveOpname(['stock:adjust', 'master:write'], 'kepala_gudang'),
    true,
    'Custom role dengan stock:adjust + master:write dapat approve opname'
  );

  const opnQs = buildOpnameSessionsQueryString({
    status: 'PENDING_APPROVAL',
    scopeType: 'ZONE',
    categoryId: 'cat-123',
    search: 'OPN-2026',
    limit: 25,
    offset: 5,
  });
  assert.ok(
    opnQs.includes('status=PENDING_APPROVAL') &&
      opnQs.includes('scopeType=ZONE') &&
      opnQs.includes('categoryId=cat-123') &&
      opnQs.includes('search=OPN-2026') &&
      opnQs.includes('limit=25') &&
      opnQs.includes('offset=5')
  );
  assert.equal(buildOpnameSessionsQueryString({ status: 'ALL', scopeType: 'ALL' }), '');
  console.log('   ✓ Query builder Stock Opname, RBAC approver & idempotency key opname akurat.');

  // 12. Uji Deep Link QR Lokasi, Query Builder Lokasi & Template Label PDF (Issue #18)
  console.log('12. Menguji deep link QR lokasi, query builder & template label PDF (Issue #18)...');
  assert.equal(buildLocationQrPayload('rak-pipa-b1'), 'udsahabat://l/RAK-PIPA-B1');
  const parsedLoc1 = parseWarehouseDeepLink('udsahabat://l/rak-pipa-b1');
  assert.deepEqual(parsedLoc1, {
    type: 'location',
    code: 'RAK-PIPA-B1',
    route: '/locations/RAK-PIPA-B1',
  });
  const parsedLoc2 = parseWarehouseDeepLink('bangunjaya://loc/zona-pasir');
  assert.deepEqual(parsedLoc2, {
    type: 'location',
    code: 'ZONA-PASIR',
    route: '/locations/ZONA-PASIR',
  });

  const locQs = buildWarehouseLocationsQueryString({
    search: 'pipa',
    locationType: 'RACK',
    zoneGroup: 'Gudang Depan',
    isActive: true,
    limit: 50,
    offset: 0,
  });
  assert.ok(
    locQs.includes('search=pipa') &&
      locQs.includes('locationType=RACK') &&
      locQs.includes('isActive=true') &&
      locQs.includes('limit=50')
  );
  assert.equal(buildWarehouseLocationsQueryString({ locationType: 'ALL' }), '');

  assert.equal(getLocationTypeLabel('YARD'), 'Area Curah / Yard');
  assert.equal(buildSafeLocationPdfFilename('RAK PIPA/B1'), 'Label-Lokasi-RAK-PIPA-B1.pdf');
  const locHtml = buildLocationLabelHtml({
    id: 'loc-1',
    code: 'RAK-PIPA-B1',
    name: 'Rak Pipa <Utama>',
    location_type: 'RACK',
    zone_group: 'Gudang Depan',
    description: null,
    is_active: true,
    qr_payload: 'udsahabat://l/RAK-PIPA-B1',
    variant_count: 1,
    low_stock_variant_count: 0,
    out_of_stock_variant_count: 0,
    created_by_user_id: null,
    created_by_name: 'Admin',
    created_at: '2026-11-30T00:00:00.000Z',
    updated_at: '2026-11-30T00:00:00.000Z',
    variants: [],
  });
  assert.ok(locHtml.includes('UD SAHABAT GUDANG'));
  assert.ok(locHtml.includes('RAK-PIPA-B1') && locHtml.includes('udsahabat://l/RAK-PIPA-B1'));
  assert.ok(locHtml.includes('Rak Pipa &lt;Utama&gt;'), 'Nama lokasi pada PDF wajib ter-escape HTML');
  console.log('   ✓ Deep link QR lokasi, query builder & template label PDF (HTML-safe) akurat.');

  // 13. Uji Push Notification Token Validator, Deep-Link Route Resolver & Query Builder (Issue #19)
  console.log('13. Menguji push token format, deep-link notifikasi & query builder (Issue #19)...');
  assert.equal(isValidExpoPushTokenFormat('ExponentPushToken[abc123XYZ_-98765]'), true);
  assert.equal(isValidExpoPushTokenFormat('ExpoPushToken[deviceToken_12345678]'), true);
  assert.equal(isValidExpoPushTokenFormat('not-a-valid-token'), false);

  assert.equal(
    resolveNotificationRoute('udsahabat://v/01950f00-1111-7222-8333-444455556666'),
    '/v/01950f00-1111-7222-8333-444455556666'
  );
  assert.equal(
    resolveNotificationRoute('udsahabat://r/TTP-20261130-ABCD'),
    '/r/TTP-20261130-ABCD'
  );
  assert.equal(resolveNotificationRoute('/opname/01950f00-aaaa'), '/opname/01950f00-aaaa');
  assert.equal(
    resolveNotificationRoute(null, { reservation_code: 'ttp-20261130-wxyz' }),
    '/r/TTP-20261130-WXYZ'
  );

  const notifQs = buildNotificationsQueryString({
    category: 'STOCK',
    unreadOnly: true,
    limit: 30,
    offset: 10,
  });
  assert.ok(
    notifQs.includes('category=STOCK') &&
      notifQs.includes('unreadOnly=true') &&
      notifQs.includes('limit=30') &&
      notifQs.includes('offset=10')
  );
  assert.equal(buildNotificationsQueryString({ category: 'ALL' }), '');

  const channelCfg = buildAndroidAlertChannelConfig();
  assert.equal(channelCfg.importance, 6, 'AndroidImportance.HIGH wajib bernilai enum 6');
  assert.equal('sound' in channelCfg, false, 'Channel Android tidak boleh mengirim sound: default tanpa audioAttributes');
  assert.equal(channelCfg.lightColor, '#FFD97706');

  const sanitizedNpe = sanitizePushRegistrationError(
    new Error(
      "Call to function 'ExpoNotificationChannelManager.setNotificationChannelAsync' has been rejected. Caused by: java.lang.NullPointerException"
    )
  );
  assert.equal(sanitizedNpe.status, 'expo-go-fallback');
  assert.equal(
    /NullPointerException|ExpoNotificationChannelManager/.test(sanitizedNpe.message),
    false,
    'Pesan error ke pengguna tidak boleh membocorkan stacktrace Java mentah'
  );
  console.log('   ✓ Validator Expo Push token, deep-link notifikasi, channel config & sanitasi error akurat.');

  // 14. Uji Kompresi Foto POD, Asset URL Resolver & PDF Bukti Serah Terima (Opsional Foto/TTD — Issue #17)
  console.log('14. Menguji utilitas foto POD, resolver URL media & PDF dengan/tanpa tanda tangan (Issue #17)...');
  const landscapeResize = computeResizeDimensions(4000, 3000, 1280);
  assert.deepEqual(landscapeResize, { width: 1280, height: 960 });
  const portraitResize = computeResizeDimensions(2000, 4000, 1280);
  assert.deepEqual(portraitResize, { width: 640, height: 1280 });
  const smallNoUpscale = computeResizeDimensions(800, 600, 1280);
  assert.deepEqual(smallNoUpscale, { width: 800, height: 600 });
  assert.equal(getPodCompressionPlans().length, 3);
  assert.equal(formatBytesCompact(184320), '180 KB');
  const galleryOpts = buildGalleryPickerOptions();
  assert.deepEqual(
    galleryOpts.mediaTypes,
    ['images'],
    'Wajib memakai array MediaType non-deprecated SDK 58'
  );

  assert.equal(
    resolveServerAssetUrl('/api/v1/media/abc/file?exp=1&sig=2', 'http://192.168.1.99:5000'),
    'http://192.168.1.99:5000/api/v1/media/abc/file?exp=1&sig=2'
  );
  assert.equal(
    resolveServerAssetUrl('/api/v1/media/abc/file', 'http://192.168.1.99:5000/api/v1'),
    'http://192.168.1.99:5000/api/v1/media/abc/file'
  );
  assert.equal(
    resolveServerAssetUrl('https://cdn.example.com/x.jpg', 'http://192.168.1.99:5000'),
    'https://cdn.example.com/x.jpg'
  );
  assert.equal(
    extractBase64FromDataUri('data:image/png;base64,iVBORw0KGgo='),
    'iVBORw0KGgo='
  );
  assert.equal(extractBase64FromDataUri('file:///tmp/x.jpg'), null);

  const mockResvForPdf: any = {
    id: 'resv-1',
    reservation_code: 'TTP-20261202-POD1',
    invoice_no: 'INV-001',
    customer_name: 'CV Bangun Maju',
    customer_phone: '08123456789',
    customer_address: null,
    status: 'PARTIAL',
    pickup_deadline: '2026-12-10T00:00:00.000Z',
    notes: null,
    created_by: 'Kasir',
    is_overdue: false,
    is_due_soon: false,
    days_overdue: 0,
    days_remaining: 8,
    items: [],
    pickups: [],
    created_at: '2026-12-02T00:00:00.000Z',
  };
  const mockPickupForPdf: any = {
    id: 'p-1',
    receiver_name: 'Pak Joko',
    vehicle_plate: 'B 1717 POD',
    notes: 'Muatan aman',
    handed_by: 'Staf Gudang',
    picked_up_at: '2026-12-02T10:00:00.000Z',
    items: [{ product_name: 'Semen', variant_name: '40kg', unit_name: 'Sak', qty_picked_up_base: 5 }],
  };

  const pdfWithoutPod = buildPickupReceiptHtml(mockResvForPdf, mockPickupForPdf);
  assert.equal(
    pdfWithoutPod.includes('<img class="sign-img"'),
    false,
    'Tanpa tanda tangan, PDF memakai garis tanda tangan kosong'
  );
  assert.equal(pdfWithoutPod.includes('Lampiran Foto Bukti Muatan'), false);

  const pdfWithPod = buildPickupReceiptHtml(mockResvForPdf, mockPickupForPdf, {
    signatureDataUri: 'data:image/png;base64,AAA',
    photoDataUri: 'data:image/jpeg;base64,BBB',
  });
  assert.ok(pdfWithPod.includes('data:image/png;base64,AAA'), 'PDF wajib menyematkan tanda tangan bila ada');
  assert.ok(pdfWithPod.includes('Lampiran Foto Bukti Muatan') && pdfWithPod.includes('data:image/jpeg;base64,BBB'));

  // Verifikasi pure-TS PNG encoder tanda tangan & non-throwing optional native check
  assert.equal(hasExpoNativeModule('ExpoApplication'), false);
  const sigDataUri = encodeStrokesToPngDataUri(
    [
      [
        { x: 20, y: 40 },
        { x: 140, y: 90 },
        { x: 210, y: 50 },
      ],
    ],
    300,
    180
  );
  assert.ok(sigDataUri.startsWith('data:image/png;base64,'));
  const sigPngBuf = Buffer.from(sigDataUri.slice('data:image/png;base64,'.length), 'base64');
  assert.deepEqual(
    Array.from(sigPngBuf.subarray(0, 8)),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'Encoder tanda tangan wajib menghasilkan magic bytes PNG valid'
  );
  console.log('   ✓ Kompresi foto POD, resolver URL media, encoder PNG murni & PDF opsional akurat.');

  // 19. Uji Sistem In-App APK Updater Berbasis GitHub Releases
  console.log('19. Menguji evaluator GitHub Releases In-App APK Updater (SemVer, ABI, SHA-256 & Force Update)...');
  assert.deepEqual(parseSemver('v1.3.0'), {
    major: 1,
    minor: 3,
    patch: 0,
    prerelease: null,
    normalized: '1.3.0',
  });
  assert.equal(compareSemver('1.4.0', '1.3.9'), 1);
  assert.equal(compareSemver('v1.3.0', '1.3.0'), 0);
  assert.equal(compareSemver('1.3.0-beta.1', '1.3.0'), -1);
  assert.equal(computeVersionCode('1.3.0'), 10300);
  assert.equal(computeVersionCode('2.12.5'), 21205);

  const parsedDir = parseReleaseDirective(
    '<!-- app-update: {"forceUpdate":true,"minSupportedVersion":"1.3.5"} -->\n\n### Fitur Baru\n- Scanner lebih cepat'
  );
  assert.equal(parsedDir.directive.forceUpdate, true);
  assert.equal(parsedDir.directive.minSupportedVersion, '1.3.5');
  assert.equal(parsedDir.cleanChangelog.includes('app-update'), false);
  assert.ok(parsedDir.cleanChangelog.includes('Scanner lebih cepat'));

  const sampleHash = 'a'.repeat(64);
  assert.equal(extractSha256Digest(`sha256:${sampleHash}`), sampleHash);
  assert.equal(
    extractSha256Digest(null, `**SHA-256:**\n\`${sampleHash}  ud-sahabat-v1.4.0.apk\``, 'ud-sahabat-v1.4.0.apk'),
    sampleHash
  );

  const selectedArm64 = selectBestApkAsset(
    [
      {
        id: 101,
        name: 'ud-sahabat-v1.4.0-armeabi-v7a.apk',
        size: 30_000_000,
        browser_download_url: 'https://example.com/v7a.apk',
      },
      {
        id: 102,
        name: 'ud-sahabat-v1.4.0-arm64-v8a.apk',
        size: 35_000_000,
        browser_download_url: 'https://example.com/arm64.apk',
        digest: `sha256:${sampleHash}`,
      },
      {
        id: 103,
        name: 'ud-sahabat-v1.4.0-universal.apk',
        size: 55_000_000,
        browser_download_url: 'https://example.com/universal.apk',
      },
    ],
    ['arm64 v8', 'armeabi-v7a']
  );
  assert.ok(selectedArm64);
  assert.equal(selectedArm64.id, 102);
  assert.equal(selectedArm64.matchedAbi, 'arm64-v8a');
  assert.equal(selectedArm64.sha256, sampleHash);

  const mockReleases: GitHubReleaseRaw[] = [
    {
      id: 4,
      tag_name: 'v1.5.0-rc.1',
      prerelease: true,
      body: 'Prerelease diabaikan secara default',
      assets: [{ id: 40, name: 'app.apk', size: 1000, browser_download_url: 'https://example.com/rc.apk' }],
    },
    {
      id: 3,
      tag_name: 'v1.4.2',
      name: 'UD Sahabat Gudang v1.4.2',
      body: '### Perbaikan Bug\n- Optimasi kamera barcode',
      assets: [
        {
          id: 30,
          name: 'ud-sahabat-gudang-v1.4.2.apk',
          size: 44_040_192,
          browser_download_url: 'https://example.com/1.4.2.apk',
          digest: `sha256:${sampleHash}`,
        },
      ],
    },
    {
      id: 2,
      tag_name: 'v1.4.0',
      name: 'UD Sahabat Gudang v1.4.0',
      body: '<!-- app-update: {"forceUpdate":true,"minSupportedVersion":"1.4.0"} -->\n- Migrasi skema API',
      assets: [
        {
          id: 20,
          name: 'ud-sahabat-gudang-v1.4.0.apk',
          size: 43_000_000,
          browser_download_url: 'https://example.com/1.4.0.apk',
        },
      ],
    },
  ];

  // Pengguna di v1.3.0 melompat langsung ke v1.4.2 -> tetap terdeteksi Force Update karena v1.4.0 wajib!
  const evalFrom130 = evaluateReleasesForUpdate(mockReleases, '1.3.0');
  assert.equal(evalFrom130.hasUpdate, true);
  assert.equal(evalFrom130.latestVersion, '1.4.2');
  assert.equal(evalFrom130.update?.isForceUpdate, true);
  assert.equal(evalFrom130.update?.minSupportedVersion, '1.4.0');

  // Pengguna di v1.4.0 ke v1.4.2 -> update opsional biasa (bukan Force Update)
  const evalFrom140 = evaluateReleasesForUpdate(mockReleases, '1.4.0');
  assert.equal(evalFrom140.hasUpdate, true);
  assert.equal(evalFrom140.update?.isForceUpdate, false);

  // Pengguna sudah di v1.4.2 -> sudah paling mutakhir
  const evalUpToDate = evaluateReleasesForUpdate(mockReleases, '1.4.2');
  assert.equal(evalUpToDate.hasUpdate, false);
  assert.equal(evalUpToDate.update, null);

  // Uji penyimpanan snooze & format ukuran berkas
  appUpdateCacheStore.snoozeVersion('1.4.2', 60_000);
  assert.equal(appUpdateCacheStore.isVersionSnoozed('1.4.2'), true);
  assert.equal(appUpdateCacheStore.isVersionSnoozed('1.4.3'), false);
  appUpdateCacheStore.clearSnooze();
  assert.equal(appUpdateCacheStore.isVersionSnoozed('1.4.2'), false);
  assert.equal(formatFileSizeLabel(44_040_192), '42.0 MB');
  assert.equal(buildCachedApkFilename('1.4.2', 'arm64-v8a'), 'ud-sahabat-gudang-v1.4.2-arm64-v8a.apk');
  console.log('   ✓ Evaluator GitHub Releases, seleksi ABI, SHA-256, & proteksi Force Update lintas versi akurat.');

  // 20. Uji Pemilih Gudang Aktif (MMKV), helper siteStock, & query builder siteId (Issue #32)
  console.log('20. Menguji preferensi gudang aktif, getVariantSiteStock, & query builder siteId (Issue #32)...');
  preferencesStore.setActiveSiteId('site-gudang-1');
  assert.equal(preferencesStore.getActiveSiteId(), 'site-gudang-1');
  preferencesStore.setActiveSiteId(null);
  assert.equal(preferencesStore.getActiveSiteId(), null);

  const mockSites = [
    { id: 'site-store', code: 'TOKO-UTAMA', name: 'Toko Utama', site_type: 'MAIN_STORE', is_default: true },
    { id: 'site-g2', code: 'GUDANG-2', name: 'Gudang 2', site_type: 'WAREHOUSE', is_default: false },
    { id: 'site-g1', code: 'GUDANG-1', name: 'Gudang 1', site_type: 'WAREHOUSE', is_default: false },
  ];
  const whSorted = sortWarehouseFirstSites(mockSites);
  assert.deepEqual(
    whSorted.map((s) => s.code),
    ['GUDANG-1', 'GUDANG-2', 'TOKO-UTAMA'],
    'Lokasi gudang tugas wajib diprioritaskan di depan Toko Utama'
  );
  const storeSorted = sortStoreFirstSites(mockSites);
  assert.equal(storeSorted[0].code, 'TOKO-UTAMA', 'Tujuan transfer wajib memprioritaskan Toko Utama');

  const multiSiteVariant = {
    current_stock: 50,
    reserved_stock: 4,
    available_stock: 46,
    site_stocks: [
      {
        site_id: 'site-store',
        site_code: 'TOKO-UTAMA',
        variant_id: 'var-1',
        current_stock: 5,
        reserved_stock: 4,
        soft_hold_stock: 0,
        available_stock: 1,
      },
      {
        site_id: 'site-g1',
        site_code: 'GUDANG-1',
        variant_id: 'var-1',
        current_stock: 45,
        reserved_stock: 0,
        soft_hold_stock: 0,
        available_stock: 45,
      },
    ],
  };

  const g1Stock = getVariantSiteStock(multiSiteVariant, 'site-g1');
  assert.equal(g1Stock.currentStock, 45);
  assert.equal(g1Stock.availableStock, 45);
  const storeStock = getVariantSiteStock(multiSiteVariant, 'site-store');
  assert.equal(storeStock.currentStock, 5);
  assert.equal(storeStock.availableStock, 1);
  const g2Stock = getVariantSiteStock(multiSiteVariant, 'site-g2');
  assert.equal(g2Stock.currentStock, 0);
  assert.equal(g2Stock.availableStock, 0);

  const mockCatalogProduct: CatalogProductItem = {
    id: 'prod-site-1',
    name: 'Semen Gresik',
    sku: 'SMN-GR',
    barcode: null,
    category_id: null,
    category_name: null,
    brand_id: null,
    brand: null,
    supplier_id: null,
    supplier_name: null,
    has_variants: false,
    variant_count: 1,
    is_active: true,
    total_stock: 50,
    total_reserved_stock: 4,
    total_available_stock: 46,
    has_low_stock: false,
    has_out_of_stock: false,
    variants: [
      {
        id: 'var-1',
        variant_name: '40 Kg',
        sku: 'SMN-GR-40',
        barcode: null,
        min_stock: 10,
        is_active: true,
        units: [{ id: 'u1', unit_name: 'Sak', conversion_factor: 1, is_base_unit: true, buy_price: null, sell_price: 62000, wholesale_price: null }],
        ...multiSiteVariant,
      },
    ],
  };
  const dispStore = getCatalogDisplayVariants(mockCatalogProduct, 'all', 'site-store');
  assert.equal(dispStore[0].availableStock, 1);
  assert.equal(dispStore[0].isLowStock, true);
  const dispG1 = getCatalogDisplayVariants(mockCatalogProduct, 'all', 'site-g1');
  assert.equal(dispG1[0].availableStock, 45);
  assert.equal(dispG1[0].isLowStock, false);

  assert.ok(buildMovementsQueryString({ siteId: 'site-g1' }).includes('siteId=site-g1'));
  assert.ok(buildReservationsQueryString({ siteId: 'site-g1' }).includes('siteId=site-g1'));
  assert.ok(buildGoodsReceiptsQueryString({ siteId: 'site-g1' }).includes('siteId=site-g1'));
  assert.ok(buildOpnameSessionsQueryString({ siteId: 'site-g1' }).includes('siteId=site-g1'));
  console.log('   ✓ Preferensi MMKV activeSiteId, helper stok per lokasi, & query builder siteId akurat.');

  // 11. Uji parser QR & query builder Tiket Ambil Kasir PKP-... (Issue #39)
  console.log('11. Menguji parser QR & query builder Tiket Ambil Kasir (PKP-...) (Issue #39)...');
  const pLinkScheme = parseWarehouseDeepLink('udsahabat://p/pkp-20261216-0001');
  assert.deepEqual(pLinkScheme, {
    type: 'pickup_ticket',
    code: 'PKP-20261216-0001',
    route: '/p/PKP-20261216-0001',
  });
  const pLinkLegacy = parseWarehouseDeepLink('bangunjaya://pickup/PKP-20261216-0002');
  assert.equal(pLinkLegacy?.route, '/p/PKP-20261216-0002');
  const pLinkRaw = parseWarehouseDeepLink('pkp-20261216-0003');
  assert.deepEqual(pLinkRaw, {
    type: 'pickup_ticket',
    code: 'PKP-20261216-0003',
    route: '/p/PKP-20261216-0003',
  });
  assert.equal(
    resolveNotificationRoute(null, { ticket_code: 'pkp-20261216-0004' }),
    '/p/PKP-20261216-0004'
  );
  const pkpQs = buildPickupTicketsQueryString({
    status: 'PENDING_PICKUP,PARTIAL_PICKUP',
    siteId: 'site-g1',
    search: 'PKP-20261216',
    page: 1,
    limit: 20,
  });
  assert.ok(pkpQs.includes('status=PENDING_PICKUP%2CPARTIAL_PICKUP') || pkpQs.includes('status=PENDING_PICKUP,PARTIAL_PICKUP'));
  assert.ok(pkpQs.includes('siteId=site-g1'));
  assert.ok(pkpQs.includes('search=PKP-20261216'));

  // Struk update sisa pengambilan bertahap PKP-... (Issue #56)
  const mockPartialTicket = {
    id: 'pkp-id-1',
    ticket_code: 'PKP-20261226-0001',
    order_id: 'ord-1',
    queue_code: 'P-20261226-001',
    customer_name: 'Pak Hendra',
    customer_phone: '081234567890',
    site_id: 'site-g1',
    site_code: 'GDG-01',
    site_name: 'Gudang Utara',
    status: 'PARTIAL_PICKUP' as const,
    items: [
      {
        order_item_id: 'oi-1',
        variant_id: 'var-1',
        product_name: 'Semen Gresik',
        variant_name: '40 Kg',
        unit_name: 'Sak',
        conversion_factor: 1,
        qty_unit: 10,
        qty_base: 10,
        qty_picked: 4,
        qty_remaining: 6,
        qty_picked_base: 4,
        qty_remaining_base: 6,
      },
      {
        order_item_id: 'oi-2',
        variant_id: 'var-2',
        product_name: 'Cat Avian',
        variant_name: '5 Kg',
        unit_name: 'Kaleng',
        conversion_factor: 1,
        qty_unit: 3,
        qty_base: 3,
        qty_picked: 0,
        qty_remaining: 3,
        qty_picked_base: 0,
        qty_remaining_base: 3,
      },
    ],
    handovers: [
      {
        id: 'ho-1',
        ticket_id: 'pkp-id-1',
        trip_number: 1,
        receiver_name: 'Supir Budi',
        photo_url: null,
        notes: 'Muat awal pickup',
        handed_by: 'u-1',
        handed_by_name: 'Agus Gudang',
        handed_at: '2026-12-26T08:00:00.000Z',
        created_at: '2026-12-26T08:00:00.000Z',
        items: [
          {
            id: 'hoi-1',
            handover_id: 'ho-1',
            order_item_id: 'oi-1',
            variant_id: 'var-1',
            product_name: 'Semen Gresik',
            variant_name: '40 Kg',
            unit_name: 'Sak',
            conversion_factor: 1,
            qty_unit: 4,
            qty_base: 4,
            qty_remaining_after: 6,
            qty_remaining_base_after: 6,
          },
        ],
      },
    ],
    trip_count: 1,
    created_at: '2026-12-26T07:00:00.000Z',
    updated_at: '2026-12-26T08:00:00.000Z',
  };
  const trip1Stub = buildWarehouseTicketHandoverReceiptStubs(
    mockPartialTicket,
    mockPartialTicket.handovers[0]
  );
  assert.equal(trip1Stub.reservation.status, 'PARTIAL');
  assert.equal(trip1Stub.pickup.items?.length, 2, 'Item belum dimuat yang masih sisa harus tetap muncul');
  const trip1Html = buildPickupReceiptHtml(trip1Stub.reservation, trip1Stub.pickup);
  assert.ok(trip1Html.includes('Tiket Ambil Kasir'));
  assert.ok(trip1Html.includes('PENGAMBILAN BERTAHAP (MASIH ADA SISA)'));
  assert.ok(trip1Html.includes('Sisa Belum Diambil'));
  assert.ok(trip1Html.includes('4 Sak') && trip1Html.includes('6 Sak'));
  assert.ok(trip1Html.includes('Trip #1'));
  const trip1Wa = buildPickupReceiptWhatsappText(trip1Stub.reservation, trip1Stub.pickup);
  assert.ok(trip1Wa.includes('PKP-20261226-0001'));
  assert.ok(trip1Wa.includes('Sisa belum diambil: 6 Sak'));
  assert.ok(trip1Wa.includes('Sisa belum diambil: 3 Kaleng'));
  console.log('   ✓ Parser QR PKP-..., deep link notifikasi, query builder multi-status, & struk update sisa akurat.');

  // 12. Uji parser QR, query builder & guard saldo bebas Kupon KPT-... (Issue #44)
  console.log('12. Menguji parser QR, query builder & guard saldo Kupon Titipan (KPT-...) (Issue #44)...');
  const kptScheme = parseWarehouseDeepLink('udsahabat://kpt/kpt-20261219-0001');
  assert.deepEqual(kptScheme, {
    type: 'reservation_coupon',
    code: 'KPT-20261219-0001',
    route: '/kpt/KPT-20261219-0001',
  });
  const kptLegacy = parseWarehouseDeepLink('bangunjaya://coupon/KPT-20261219-0002');
  assert.equal(kptLegacy?.route, '/kpt/KPT-20261219-0002');
  const kptSlash = parseWarehouseDeepLink('udsahabat:///kpt/KPT-20261219-0003');
  assert.equal(kptSlash?.route, '/kpt/KPT-20261219-0003');
  const kptRaw = parseWarehouseDeepLink('kpt-20261219-0004');
  assert.deepEqual(kptRaw, {
    type: 'reservation_coupon',
    code: 'KPT-20261219-0004',
    route: '/kpt/KPT-20261219-0004',
  });
  assert.equal(
    resolveNotificationRoute(null, { coupon_code: 'kpt-20261219-0005' }),
    '/kpt/KPT-20261219-0005'
  );
  const kptQs = buildReservationCouponsQueryString({
    status: 'PENDING_PICKUP',
    siteId: 'site-g1',
    reservationId: 'res-1',
    search: 'KPT-20261219',
    page: 1,
    limit: 20,
  });
  assert.ok(kptQs.includes('status=PENDING_PICKUP'));
  assert.ok(kptQs.includes('siteId=site-g1'));
  assert.ok(kptQs.includes('reservationId=res-1'));
  assert.ok(kptQs.includes('search=KPT-20261219'));

  // Guard saldo bebas TTP saat ada kupon aktif
  assert.equal(
    getReservationItemFreeBalanceBase({
      qty_reserved_base: 100,
      qty_picked_up_base: 20,
      remaining_base: 80,
      qty_active_coupons_base: 30,
    }),
    50
  );
  assert.equal(
    getReservationItemFreeBalanceBase({
      qty_reserved_base: 100,
      qty_picked_up_base: 20,
      remaining_base: 80,
      qty_active_coupons_base: 80,
      available_for_coupon_base: 0,
    }),
    0
  );
  assert.equal(
    formatCouponTtlRemaining(new Date(Date.now() - 60_000).toISOString()),
    'Sudah kadaluarsa'
  );
  console.log('   ✓ Parser QR KPT-..., notifikasi, query builder, & guard saldo bebas akurat.');

  console.log('\n✅ Semua pengujian Mobile Expo (termasuk In-App APK Updater) LULUS 100%!');
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian fondasi Mobile GAGAL:', err);
  process.exit(1);
});

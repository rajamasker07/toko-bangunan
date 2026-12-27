import assert from 'node:assert/strict';
import {
  ALL_PERMISSIONS,
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_CATALOG,
  canApproveOpname,
  canManageTargetRole,
  getAssignableRoles,
  getPermissionGroups,
  getRoleDisplayLabel,
  getRoleLevel,
  hasPermission,
  resolvePermissions,
} from '../rbac.js';
import { addQty, clampQty, parseDecimal, roundQty } from '../decimal.js';
import {
  formatDate,
  formatQty,
  formatRupiah,
  formatSignedQtyChange,
  formatStock,
} from '../format.js';
import {
  calculateLogisticsEstimate,
  convertFromUnit,
  flattenCategoryTree,
  sumMixedUnitQuantities,
} from '../unitConversion.js';
import {
  buildGoodsReceiptRejectionWaMessage,
  buildSupplierRestockOrderMessage,
  buildWhatsAppUrl,
  normalizeIndonesianPhoneToWa,
  pickBestSalesPhone,
} from '../whatsapp.js';
import { brandKey, normalizeBrandName } from '../brand.js';
import { validatePasswordStrength, validateUsernameFormat } from '../validation.js';
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
} from '../featureFlags.js';
import {
  STOCK_OPNAME_ITEM_COMMIT_STATUSES,
  STOCK_OPNAME_SCOPE_TYPES,
  WAREHOUSE_PICKUP_TICKET_STATUSES,
  type HandoverPickupTicketRequest,
  type QuickOpnameRequest,
  type QuickOpnameResponse,
  type SiteVariantStock,
  type StockOpnameItemCommitStatus,
  type WarehousePickupHandover,
  type WarehousePickupTicket,
  type WarehousePickupTicketStatus,
} from '../types/index.js';

function run(): void {
  console.log('🧪 Menguji @sahabat/shared...');

  // 1. RBAC catalog & permission semantics
  assert.equal(ALL_PERMISSIONS.length, 33);
  assert.equal(PERMISSION_CATALOG.length, 33);
  assert.ok(ALL_PERMISSIONS.includes('logs:read'));
  assert.ok(ALL_PERMISSIONS.includes('logs:manage'));
  assert.ok(ALL_PERMISSIONS.includes('orders:read'));
  assert.ok(ALL_PERMISSIONS.includes('orders:create'));
  assert.ok(ALL_PERMISSIONS.includes('orders:confirm'));
  assert.ok(ALL_PERMISSIONS.includes('orders:cancel'));
  assert.ok(ALL_PERMISSIONS.includes('transfers:create'));
  assert.ok(ALL_PERMISSIONS.includes('transfers:receive'));
  assert.ok(DEFAULT_ROLE_PERMISSIONS.kasir.includes('reservations:cancel'));
  assert.ok(DEFAULT_ROLE_PERMISSIONS.kasir.includes('orders:confirm'));
  assert.ok(DEFAULT_ROLE_PERMISSIONS.gudang.includes('transfers:create'));
  assert.ok(DEFAULT_ROLE_PERMISSIONS.pelayanan.includes('orders:create'));
  assert.ok(DEFAULT_ROLE_PERMISSIONS.pelayanan.includes('products:read'));
  assert.ok(DEFAULT_ROLE_PERMISSIONS.pelayanan.includes('stock:read'));
  assert.equal(DEFAULT_ROLE_PERMISSIONS.pelayanan.includes('products:view_buy_price'), false);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.pelayanan.includes('orders:confirm'), false);
  assert.equal(getRoleLevel('pelayanan'), 25);
  assert.equal(getRoleDisplayLabel('pelayanan'), 'Pelayanan / Pramuniaga');
  assert.ok(getPermissionGroups().length >= 10);

  // Strict mobile/backend semantics vs web fallbackOnEmpty
  assert.equal(hasPermission([], 'owner', 'products:view_buy_price'), true);
  assert.equal(hasPermission([], 'gudang', 'stock:adjust'), false);
  assert.equal(hasPermission(undefined, 'kasir', 'products:read'), false);
  assert.equal(
    hasPermission(undefined, 'kasir', 'reservations:cancel', { fallbackOnEmpty: true }),
    true
  );
  assert.equal(
    resolvePermissions([], 'kasir', { fallbackOnEmpty: true }).includes('reservations:cancel'),
    true
  );

  // Hierarchy & opname approval
  assert.equal(canManageTargetRole('admin', 'gudang'), true);
  assert.equal(canManageTargetRole('admin', 'pelayanan'), true);
  assert.equal(canManageTargetRole('admin', 'owner'), false);
  assert.deepEqual(getAssignableRoles('admin'), ['gudang', 'kasir', 'pelayanan']);
  assert.equal(canApproveOpname(['stock:adjust'], 'admin'), true);
  assert.equal(canApproveOpname(['stock:adjust'], 'gudang'), false);
  assert.equal(canApproveOpname(['stock:adjust', 'master:write'], 'supervisor'), true);

  // 2. Decimal & formatting
  assert.equal(roundQty(0.1 + 0.2), 0.3);
  assert.equal(Object.is(roundQty(-0.0001), 0), true);
  assert.equal(parseDecimal('12,25'), 12.25);
  assert.equal(addQty(1.15, 2.85), 4);
  assert.equal(clampQty(150, 0, 100), 100);
  assert.equal(formatQty(12.5), '12,5');
  assert.equal(formatStock(12.5), '12.50');
  assert.equal(formatSignedQtyChange(12.5), '+12,5');
  assert.equal(formatSignedQtyChange(-4), '-4');
  assert.equal(formatSignedQtyChange(0), '0');
  assert.equal(formatRupiah('62000'), 'Rp 62.000');
  assert.equal(formatDate('invalid-date'), '-');

  // 3. Multi-unit & logistics
  const units = [
    { id: 'u1', unit_name: 'Batang', conversion_factor: 1, is_base_unit: true, sell_price: 50000 },
    { id: 'u2', unit_name: 'Ikat', conversion_factor: 10, is_base_unit: false, sell_price: 490000 },
  ];
  const conv = convertFromUnit(3, 'u2', units);
  assert.equal(conv.baseQty, 30);
  const mixed = sumMixedUnitQuantities({ u1: 4, u2: 3 }, units);
  assert.equal(mixed.baseQty, 34);
  assert.equal(mixed.rows[1].breakdownLabel, '3 Ikat + 4 Batang');
  const logistics = calculateLogisticsEstimate(30, { weight: 40 });
  assert.equal(logistics.totalWeightKg, 1200);
  assert.equal(logistics.vehicle?.tier, 'engkel');
  assert.equal(
    flattenCategoryTree([{ id: 'c1', name: 'Semen', children: [{ id: 'c2', name: '40kg', parent_id: 'c1' }] }]).length,
    2
  );

  // 4. WhatsApp & brand & validation
  assert.equal(normalizeIndonesianPhoneToWa('0812-3456-7890'), '6281234567890');
  const picked = pickBestSalesPhone({
    phones: [
      { number: '08111111111', label: 'Telp' },
      { number: '08122222222', label: 'WhatsApp', is_primary: true },
    ],
  });
  assert.equal(picked?.number, '08122222222');
  assert.ok(buildWhatsAppUrl('081234567890', 'Halo')?.startsWith('https://wa.me/6281234567890?text='));
  assert.ok(
    buildSupplierRestockOrderMessage({
      supplierName: 'PT Semen',
      items: [{ productName: 'Semen', variantName: '40kg', qty: 10, baseUnit: 'Sak' }],
    }).includes('*10 Sak*')
  );
  const rejNoSupplier = buildGoodsReceiptRejectionWaMessage({
    salesName: 'Pak Agus',
    receiptCode: 'GR-1',
    rejectedItems: [{ productName: 'Semen', variantName: '40kg', qtyRejected: '2', unitName: 'Sak' }],
  });
  assert.ok(rejNoSupplier.includes('Halo Pak Agus'));
  const rejWithSupplier = buildGoodsReceiptRejectionWaMessage({
    supplierName: 'PT Jaya',
    receiptCode: 'GR-2',
    rejectedItems: [{ productName: 'Besi', variantName: '10mm', qtyRejected: '3', unitName: 'Batang' }],
  });
  assert.ok(rejWithSupplier.includes('Halo tim PT Jaya'));

  assert.equal(normalizeBrandName('  Tiga   Roda '), 'Tiga Roda');
  assert.equal(brandKey('Tiga-Roda.'), 'tigaroda');
  assert.equal(validatePasswordStrength('Sahabat123'), null);
  assert.notEqual(validatePasswordStrength('short'), null);
  assert.equal(validateUsernameFormat('staf.gudang_01'), null);

  // 5. Feature flags contract & defaults
  assert.deepEqual(FEATURE_FLAG_KEYS, ['kasir.transaction', 'gudang.warehouse_transfer']);
  assert.equal(FEATURE_FLAGS.KASIR_TRANSACTION, 'kasir.transaction');
  assert.equal(FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER, 'gudang.warehouse_transfer');
  assert.equal(DEFAULT_FEATURE_FLAGS['kasir.transaction'], true);
  assert.equal(DEFAULT_FEATURE_FLAGS['gudang.warehouse_transfer'], true);

  // 6. Partial pickup ticket statuses & handover log contract (Issue #54)
  assert.deepEqual(WAREHOUSE_PICKUP_TICKET_STATUSES, [
    'PENDING_PICKUP',
    'PARTIAL_PICKUP',
    'COMPLETED',
    'CANCELLED',
  ]);
  const partialStatus: WarehousePickupTicketStatus = 'PARTIAL_PICKUP';
  const sampleHandover: WarehousePickupHandover = {
    id: 'ho-1',
    ticket_id: 't-1',
    trip_number: 1,
    receiver_name: 'Pak Budi',
    photo_url: null,
    notes: 'Trip pertama',
    handed_by: 'u-1',
    handed_by_name: 'Staf Gudang',
    handed_at: '2026-12-26T00:00:00.000Z',
    created_at: '2026-12-26T00:00:00.000Z',
    items: [
      {
        id: 'hoi-1',
        handover_id: 'ho-1',
        order_item_id: 'oi-1',
        variant_id: 'v-1',
        unit_name: 'Sak',
        conversion_factor: 1,
        qty_unit: 5,
        qty_base: 5,
        qty_remaining_after: 5,
        qty_remaining_base_after: 5,
      },
    ],
  };
  const sampleTicket: WarehousePickupTicket = {
    id: 't-1',
    ticket_code: 'PKP-001',
    order_id: 'o-1',
    site_id: 's-1',
    status: partialStatus,
    items: [
      {
        order_item_id: 'oi-1',
        variant_id: 'v-1',
        unit_name: 'Sak',
        conversion_factor: 1,
        qty_unit: 10,
        qty_base: 10,
        qty_picked: 5,
        qty_remaining: 5,
        qty_picked_base: 5,
        qty_remaining_base: 5,
      },
    ],
    handovers: [sampleHandover],
    trip_count: 1,
    converted_reservation_id: null,
    converted_reservation_code: null,
    converted_at: null,
    created_at: '2026-12-26T00:00:00.000Z',
    updated_at: '2026-12-26T00:00:00.000Z',
  };
  const sampleHandoverReq: HandoverPickupTicketRequest = {
    receiver_name: 'Pak Budi',
    items: [{ order_item_id: 'oi-1', qty_unit: 5 }],
  };
  assert.equal(sampleTicket.status, 'PARTIAL_PICKUP');
  assert.equal(sampleTicket.handovers?.[0].trip_number, 1);
  assert.equal(sampleTicket.items[0].qty_remaining, 5);
  assert.equal(sampleHandoverReq.items?.[0].qty_unit, 5);

  // 7. Realtime Stock Opname & Quick Opname contracts (Issue #65)
  assert.ok(STOCK_OPNAME_SCOPE_TYPES.includes('QUICK'));
  assert.deepEqual(STOCK_OPNAME_ITEM_COMMIT_STATUSES, ['PENDING', 'COMMITTED', 'CONFLICT']);
  const commitStatus: StockOpnameItemCommitStatus = STOCK_OPNAME_ITEM_COMMIT_STATUSES[1];
  assert.equal(commitStatus, 'COMMITTED');

  const unverifiedSiteStock: SiteVariantStock = {
    site_id: 'site-1',
    variant_id: 'var-1',
    current_stock: -3,
    reserved_stock: 0,
    soft_hold_stock: 0,
    available_stock: -3,
    is_stock_verified: false,
    stock_verified_at: null,
    stock_verified_by: null,
  };
  assert.equal(unverifiedSiteStock.is_stock_verified, false);

  const quickReq: QuickOpnameRequest = {
    site_id: 'site-1',
    variant_id: 'var-1',
    counted_qty_base: 10,
    stock_at_count: 12,
  };
  const quickRes: QuickOpnameResponse = {
    session: {
      id: 'sess-1',
      session_code: 'QOP-001',
      title: 'Quick Opname',
      scope_type: 'QUICK',
      category_id: null,
      category_name: null,
      zone_name: null,
      is_blind_count: true,
      is_blind_masked: false,
      status: 'COMPLETED',
      notes: null,
      approval_threshold_snapshot: {
        abs_qty_threshold: 5,
        pct_threshold: 10,
        always_require_approval: false,
      },
      created_by_user_id: null,
      created_by_name: 'Gudang',
      submitted_by_user_id: null,
      submitted_by_name: null,
      submitted_at: null,
      submit_notes: null,
      reviewed_by_user_id: null,
      reviewed_by_name: null,
      reviewed_at: null,
      review_notes: null,
      committed_at: null,
      cancelled_at: null,
      cancel_reason: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      total_items: 1,
      counted_items: 1,
      uncounted_items: 0,
      items_with_variance: 1,
      items_requiring_approval: 0,
      total_variance_abs: 2,
    },
    item: {
      id: 'item-1',
      session_id: 'sess-1',
      product_id: 'prod-1',
      product_name: 'Semen',
      product_sku: 'SMN-01',
      category_name: null,
      variant_id: 'var-1',
      variant_name: '50kg',
      variant_sku: 'SMN-01-50',
      variant_barcode: null,
      base_unit: 'Sak',
      units: [],
      counted_qty_base: quickReq.counted_qty_base,
      count_breakdown: [],
      location_note: null,
      notes: null,
      counted_by_user_id: null,
      counted_by_name: 'Gudang',
      counted_at: new Date().toISOString(),
      system_stock_snapshot: 12,
      reserved_stock_snapshot: 0,
      live_current_stock: 11,
      live_reserved_stock: 0,
      variance_qty: -2,
      variance_pct: -16.67,
      requires_approval: false,
      below_live_reserved: false,
      base_buy_price: null,
      estimated_variance_buy_value: null,
      committed_previous_stock: 11,
      committed_stock_change: -2,
      committed_new_stock: 9,
      stock_movement_id: null,
      was_unverified_at_count: true,
      stock_at_count: 12,
      live_drift_since_count: -1,
      rebased_new_stock: 9,
      commit_status: 'COMMITTED',
      commit_conflict_reason: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    commit_status: 'COMMITTED',
    rebased_new_stock: 9,
    live_drift_since_count: -1,
    verified_now: true,
    requires_approval: false,
  };
  assert.equal(quickRes.commit_status, 'COMMITTED');
  assert.equal(quickRes.item.rebased_new_stock, 9);

  console.log('✅ Semua unit test @sahabat/shared LULUS!');
}

run();

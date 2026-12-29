export interface SystemVersionPayload {
  name: string;
  version: string;
  apiVersion: string;
  commit: string;
  releasedAt: string | null;
  startedAt: string;
  uptimeSeconds: number;
  environment: string;
}

export type AppVersionInfo = SystemVersionPayload;

// ============================================================
// Stock Movements & Adjustment Constants
// ============================================================

export const STOCK_ADJUSTMENT_MODES = ['SET', 'ADD', 'SUBTRACT'] as const;
export type StockAdjustmentMode = (typeof STOCK_ADJUSTMENT_MODES)[number];

export const MANUAL_STOCK_ACTION_TYPES = [
  'STOCK_OPNAME',
  'PURCHASE_RESTOCK',
  'SALE_DEDUCT',
  'DAMAGED_EXPIRED',
  'RETURN_IN',
  'RETURN_OUT',
  'MANUAL_ADJUSTMENT',
] as const;
export type ManualStockActionType = (typeof MANUAL_STOCK_ACTION_TYPES)[number];

export const SYSTEM_ONLY_STOCK_ACTION_TYPES = [
  'RESERVATION_HOLD',
  'RESERVATION_PICKUP',
  'RESERVATION_RELEASE',
  'VARIANT_MOVED',
  'GOODS_ISSUE_INTERNAL',
  'GOODS_ISSUE_VOID',
] as const;
export type SystemOnlyStockActionType = (typeof SYSTEM_ONLY_STOCK_ACTION_TYPES)[number];

export const STOCK_ACTION_TYPES = [
  ...MANUAL_STOCK_ACTION_TYPES,
  ...SYSTEM_ONLY_STOCK_ACTION_TYPES,
] as const;
export type StockActionType = (typeof STOCK_ACTION_TYPES)[number];

export const ALLOWED_MOVEMENTS_BY_MODE: Record<
  StockAdjustmentMode,
  readonly ManualStockActionType[]
> = {
  SET: ['STOCK_OPNAME', 'MANUAL_ADJUSTMENT'],
  ADD: ['PURCHASE_RESTOCK', 'RETURN_IN', 'STOCK_OPNAME', 'MANUAL_ADJUSTMENT'],
  SUBTRACT: ['DAMAGED_EXPIRED', 'RETURN_OUT', 'SALE_DEDUCT', 'STOCK_OPNAME', 'MANUAL_ADJUSTMENT'],
};

// ============================================================
// Goods Issue (Outbound Multi-Item — Issue #22)
// ============================================================

export const GOODS_ISSUE_TYPES = [
  'SALE_MANUAL',
  'PROJECT_DELIVERY',
  'INTERNAL_USE',
  'SAMPLE_PROMO',
] as const;
export type GoodsIssueType = (typeof GOODS_ISSUE_TYPES)[number];

export const GOODS_ISSUE_STATUSES = ['COMPLETED', 'VOIDED'] as const;
export type GoodsIssueStatus = (typeof GOODS_ISSUE_STATUSES)[number];

export interface GoodsIssueSummaryStats {
  today_count: number;
  today_sale_count: number;
  today_qty_base: number;
  week_count: number;
  total_completed: number;
  voided_count: number;
}
export type GoodsIssueSummary = GoodsIssueSummaryStats;

export interface GoodsIssueItemRecord {
  id: string;
  goods_issue_id?: string;
  product_id: string;
  product_name: string;
  category_name?: string | null;
  variant_id: string;
  variant_name: string;
  sku: string;
  barcode?: string | null;
  unit_name: string;
  base_unit_name?: string;
  conversion_factor: number;
  qty_input: number;
  qty_base: number;
  stock_before: number;
  stock_after: number;
  live_current_stock?: number;
  live_reserved_stock?: number;
  notes?: string | null;
  stock_movement_id?: string | null;
  void_stock_movement_id?: string | null;
}
export type GoodsIssueItem = GoodsIssueItemRecord;

export interface GoodsIssueDetailPayload {
  id: string;
  issue_code: string;
  site_id?: string | null;
  site_code?: string | null;
  site_name?: string | null;
  issue_type: GoodsIssueType;
  status: GoodsIssueStatus;
  recipient_name: string | null;
  manual_invoice_no: string | null;
  vehicle_plate: string | null;
  driver_name: string | null;
  notes: string | null;
  photo_url: string | null;
  signature_url: string | null;
  external_sale_id?: string | null;
  external_delivery_id?: string | null;
  issued_by_user_id: string | null;
  issued_by_name: string;
  issued_at: string;
  voided_by_user_id: string | null;
  voided_by_name: string | null;
  voided_at: string | null;
  void_reason: string | null;
  created_at: string;
  updated_at: string;
  item_count: number;
  total_qty_base: number;
  items: GoodsIssueItemRecord[];
}
export type GoodsIssueDetail = GoodsIssueDetailPayload;

export interface GoodsIssueListFilters {
  status?: 'ALL' | GoodsIssueStatus;
  siteId?: string;
  issueType?: 'ALL' | GoodsIssueType;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface GoodsIssueListResponse {
  items: GoodsIssueDetailPayload[];
  total: number;
  limit: number;
  offset: number;
}

export interface CreateGoodsIssueRequest {
  issue_type: GoodsIssueType;
  site_id?: string | null;
  recipient_name?: string;
  manual_invoice_no?: string;
  vehicle_plate?: string;
  driver_name?: string;
  notes?: string;
  photo_url?: string | null;
  signature_url?: string | null;
  items: Array<{
    variant_id: string;
    unit_name?: string;
    conversion_factor?: number;
    qty_input: number;
    qty_base?: number;
    notes?: string;
  }>;
}
export type CreateGoodsIssuePayload = CreateGoodsIssueRequest;

// ============================================================
// Inventory Analytics: Pusat Stok Kosong/Kritis & Stock Velocity (Issue #23)
// ============================================================

export type StockAlertSeverity = 'OUT_OF_STOCK' | 'RESERVED_DEPLETED' | 'LOW_STOCK';
export type StockAlertSeverityFilter = 'ALL' | StockAlertSeverity;

export type MovementClass =
  | 'FAST_MOVING'
  | 'MEDIUM_MOVING'
  | 'SLOW_MOVING'
  | 'DEAD_STOCK'
  | 'NO_STOCK_NO_HISTORY';
export type MovementClassFilter = 'ALL' | MovementClass;
export type VelocitySortBy = 'fastest' | 'critical_dos' | 'highest_demand' | 'dead_stock';

export interface SalesPhone {
  number: string;
  label?: string;
  is_primary?: boolean;
}
export type SalesPhoneItem = SalesPhone;

export interface RestockSupplierSalesContact {
  id: string;
  name: string;
  email: string | null;
  is_active: boolean;
  phones: SalesPhone[];
}

export interface StockAlertItem {
  variant_id: string;
  product_id: string;
  product_name: string;
  variant_name: string;
  sku: string | null;
  barcode: string | null;
  brand: string | null;
  category_id: string | null;
  category_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  supplier_phone: string | null;
  base_unit: string;
  current_stock: number;
  reserved_stock: number;
  available_stock: number;
  min_stock: number;
  severity: StockAlertSeverity;
  out_of_stock_since: string | null;
  days_out_of_stock: number | null;
  avg_daily_outflow_30d: number;
  days_of_supply: number | null;
  suggested_reorder_qty: number;
  base_buy_price: number | null;
  estimated_restock_cost: number | null;
  last_outbound_at: string | null;
  site_stocks?: SiteVariantStock[];
}

export type StoreReplenishmentSeverity = 'STORE_OUT_OF_STOCK' | 'STORE_LOW_STOCK';

export interface StoreReplenishmentWarehouseSource {
  site_id: string;
  site_code: string;
  site_name: string;
  current_stock: number;
  reserved_stock: number;
  soft_hold_stock: number;
  available_stock: number;
}

export interface StoreReplenishmentAlertItem {
  variant_id: string;
  product_id: string;
  product_name: string;
  variant_name: string;
  sku: string | null;
  barcode: string | null;
  brand: string | null;
  category_id: string | null;
  category_name: string | null;
  base_unit: string;
  min_stock: number;
  severity: StoreReplenishmentSeverity;
  main_store_site_id: string;
  main_store_site_code: string;
  main_store_site_name: string;
  store_current_stock: number;
  store_reserved_stock: number;
  store_soft_hold_stock: number;
  store_available_stock: number;
  warehouse_total_current_stock: number;
  warehouse_total_available_stock: number;
  warehouse_sources: StoreReplenishmentWarehouseSource[];
  avg_daily_outflow_30d: number;
  suggested_transfer_qty: number;
}

export interface StoreReplenishmentAlertsResponse {
  generated_at: string;
  target_cover_days: number;
  main_store_site: {
    id: string;
    code: string;
    name: string;
    site_type: StorageSiteType;
  } | null;
  warehouses: Array<{
    id: string;
    code: string;
    name: string;
  }>;
  summary: {
    total_items: number;
    store_out_of_stock_count: number;
    store_low_stock_count: number;
    warehouses_with_stock_count: number;
  };
  total: number;
  limit: number;
  offset: number;
  items: StoreReplenishmentAlertItem[];
}

export interface SupplierRestockGroup {
  supplier_id: string | null;
  supplier_name: string;
  supplier_code: string | null;
  supplier_phone: string | null;
  supplier_city: string | null;
  active_sales: RestockSupplierSalesContact[];
  out_of_stock_count: number;
  reserved_depleted_count: number;
  low_stock_count: number;
  total_items: number;
  total_suggested_qty: number;
  estimated_restock_cost: number | null;
  items: StockAlertItem[];
}

export interface StockAlertsResponse {
  generated_at: string;
  target_cover_days: number;
  include_buy_price: boolean;
  summary: {
    total_alerts: number;
    out_of_stock_count: number;
    reserved_depleted_count: number;
    low_stock_count: number;
    affected_suppliers_count: number;
    unassigned_supplier_items_count: number;
    total_estimated_restock_cost: number | null;
  };
  total: number;
  limit: number;
  offset: number;
  items: StockAlertItem[];
  supplier_groups: SupplierRestockGroup[];
}

export interface DailyStockFlowPoint {
  date: string;
  inflow_qty: number;
  demand_outflow_qty: number;
  non_sale_outflow_qty: number;
}

export interface VariantVelocityItem {
  variant_id: string;
  product_id: string;
  product_name: string;
  variant_name: string;
  sku: string | null;
  barcode: string | null;
  brand: string | null;
  category_id: string | null;
  category_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  base_unit: string;
  current_stock: number;
  reserved_stock: number;
  available_stock: number;
  min_stock: number;
  gross_demand_qty: number;
  void_reversal_qty: number;
  net_demand_qty: number;
  inflow_qty: number;
  non_sale_outflow_qty: number;
  outbound_tx_count: number;
  effective_period_days: number;
  stockout_days_in_period: number;
  in_stock_active_days: number;
  avg_daily_outflow: number;
  adjusted_daily_outflow: number;
  days_of_supply: number | null;
  movement_class: MovementClass;
  last_outbound_at: string | null;
  days_since_last_outbound: number | null;
  out_of_stock_since: string | null;
  days_out_of_stock: number | null;
  suggested_reorder_qty: number;
  base_buy_price: number | null;
  tied_up_capital_value: number | null;
  estimated_restock_cost: number | null;
}

export interface VelocityOverviewResponse {
  generated_at: string;
  period: {
    days: number;
    date_from: string;
    date_to: string;
  };
  target_cover_days: number;
  include_buy_price: boolean;
  summary: {
    total_variants_analyzed: number;
    fast_moving_count: number;
    medium_moving_count: number;
    slow_moving_count: number;
    dead_stock_count: number;
    no_stock_no_history_count: number;
    critical_dos_count: number;
    out_of_stock_count: number;
    total_net_demand_qty: number;
    total_inflow_qty: number;
    dead_stock_capital_value: number | null;
  };
  daily_trend: DailyStockFlowPoint[];
  total: number;
  limit: number;
  offset: number;
  items: VariantVelocityItem[];
}

export interface VariantVelocityDetailResponse {
  generated_at: string;
  period: {
    days: number;
    date_from: string;
    date_to: string;
  };
  target_cover_days: number;
  include_buy_price: boolean;
  variant: VariantVelocityItem;
  supplier_phone: string | null;
  active_sales: RestockSupplierSalesContact[];
  daily_trend: DailyStockFlowPoint[];
}

// ============================================================
// Goods Receipts (Penerimaan Barang per Nota/Truk — Issue #15 / #24)
// ============================================================

export interface SharedVariantUnitRecord {
  id: string;
  variant_id?: string;
  unit_name: string;
  conversion_factor: number | string;
  is_base_unit: boolean;
  buy_price?: number | string | null;
  sell_price: number | string;
  wholesale_price?: number | string | null;
}

export interface SharedSupplierSalesRecord {
  id: string;
  supplier_id: string;
  name: string;
  email: string | null;
  is_active: boolean;
  phones: SalesPhone[];
  notes?: string | null;
}

export const GOODS_RECEIPT_STATUSES = [
  'PENDING',
  'PARTIAL',
  'COMPLETED',
  'CLOSED_PARTIAL',
  'CANCELLED',
] as const;
export type GoodsReceiptStatus = (typeof GOODS_RECEIPT_STATUSES)[number];

export interface GoodsReceiptSummaryStats {
  active_count: number;
  pending_count: number;
  partial_count: number;
  completed_today_count: number;
  with_rejection_count: number;
}

export interface GoodsReceiptItemRecord<TUnit = SharedVariantUnitRecord> {
  id: string;
  goods_receipt_id?: string;
  product_id: string;
  product_name: string;
  product_has_variants?: boolean;
  product_barcode?: string | null;
  variant_id: string;
  variant_name: string;
  variant_sku?: string;
  barcode: string | null;
  effective_barcode?: string | null;
  current_stock?: number | string;
  unit_name: string;
  conversion_factor: number | string;
  base_unit_name: string;
  qty_expected_unit: number | string;
  qty_expected_base: number | string;
  qty_received_base: number | string;
  qty_rejected_base: number | string;
  remaining_base: number | string;
  rejection_reason: string | null;
  notes?: string | null;
  units?: TUnit[];
}

export interface GoodsReceiptEventItemRecord {
  item_id: string;
  product_id: string;
  product_name: string;
  variant_id: string;
  variant_name: string;
  unit_name: string;
  base_unit_name: string;
  qty_received_base: number | string;
  qty_rejected_base: number | string;
  rejection_reason?: string | null;
  remaining_base_after: number | string;
  stock_movement_id?: string | null;
}

export interface GoodsReceiptEventRecord {
  id: string;
  goods_receipt_id: string;
  driver_name: string | null;
  vehicle_plate: string | null;
  delivery_note_no: string | null;
  notes: string | null;
  received_by: string;
  user_id?: string | null;
  received_by_username?: string | null;
  items: GoodsReceiptEventItemRecord[];
  received_at: string;
}

export interface GoodsReceiptDetailPayload<
  TUnit = SharedVariantUnitRecord,
  TSales = SharedSupplierSalesRecord,
> {
  id: string;
  receipt_code: string;
  site_id?: string | null;
  site_code?: string | null;
  site_name?: string | null;
  supplier_id: string;
  supplier_name: string;
  supplier_code?: string | null;
  supplier_phone?: string | null;
  supplier_contact_person?: string | null;
  supplier_invoice_id?: string | null;
  supplier_invoice_number?: string | null;
  delivery_note_no: string | null;
  purchase_order_no: string | null;
  driver_name: string | null;
  vehicle_plate: string | null;
  status: GoodsReceiptStatus;
  notes: string | null;
  received_at: string | null;
  completed_at: string | null;
  closed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  user_id: string | null;
  created_by: string;
  created_by_username?: string | null;
  created_at: string;
  updated_at: string;
  item_count?: number;
  total_expected_base: number | string;
  total_received_base: number | string;
  total_rejected_base: number | string;
  total_remaining_base: number | string;
  items: GoodsReceiptItemRecord<TUnit>[];
  events?: GoodsReceiptEventRecord[];
  active_sales?: TSales[];
}
export type GoodsReceiptDetail<
  TUnit = SharedVariantUnitRecord,
  TSales = SharedSupplierSalesRecord,
> = GoodsReceiptDetailPayload<TUnit, TSales>;

export interface GoodsReceiptListFilters {
  status?: string;
  supplierId?: string;
  siteId?: string;
  hasRejection?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface CreateGoodsReceiptItemInput {
  variant_id: string;
  unit_name?: string;
  conversion_factor?: number;
  qty_expected_unit?: number;
  qty_expected_base?: number;
  qty_received_base?: number;
  qty_rejected_base?: number;
  rejection_reason?: string;
  notes?: string;
}

export interface CreateGoodsReceiptRequest {
  supplier_id: string;
  site_id?: string | null;
  supplier_invoice_id?: string;
  delivery_note_no?: string;
  purchase_order_no?: string;
  driver_name?: string;
  vehicle_plate?: string;
  notes?: string;
  items: CreateGoodsReceiptItemInput[];
}

export interface ReceiveGoodsReceiptItemInput {
  item_id: string;
  qty_received_base: number;
  qty_rejected_base: number;
  rejection_reason?: string;
  notes?: string;
}

export interface ReceiveGoodsReceiptRequest {
  items: ReceiveGoodsReceiptItemInput[];
  driver_name?: string;
  vehicle_plate?: string;
  delivery_note_no?: string;
  notes?: string;
  allow_over_receive?: boolean;
}

export interface AddGoodsReceiptItemRequest {
  variant_id: string;
  unit_name?: string;
  conversion_factor?: number;
  qty_expected_unit?: number;
  qty_expected_base?: number;
  notes?: string;
}

// ============================================================
// Stock Opname & Approval (Issue #16 / #24)
// ============================================================

export const STOCK_OPNAME_STATUSES = [
  'IN_PROGRESS',
  'PENDING_APPROVAL',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
] as const;
export type StockOpnameStatus = (typeof STOCK_OPNAME_STATUSES)[number];

export const STOCK_OPNAME_SCOPE_TYPES = [
  'CATEGORY',
  'ZONE',
  'LOW_STOCK',
  'CUSTOM',
  'QUICK',
] as const;
export type StockOpnameScopeType = (typeof STOCK_OPNAME_SCOPE_TYPES)[number];

export const STOCK_OPNAME_ITEM_COMMIT_STATUSES = [
  'PENDING',
  'COMMITTED',
  'CONFLICT',
] as const;
export type StockOpnameItemCommitStatus =
  (typeof STOCK_OPNAME_ITEM_COMMIT_STATUSES)[number];

export interface OpnameApprovalConfig {
  abs_qty_threshold: number;
  pct_threshold: number;
  always_require_approval: boolean;
}
export type OpnameApprovalThresholdConfig = OpnameApprovalConfig;

export const DEFAULT_OPNAME_APPROVAL_CONFIG: OpnameApprovalConfig = {
  abs_qty_threshold: 5,
  pct_threshold: 10,
  always_require_approval: false,
};

export interface StockOpnameCountBreakdownItem {
  unit_name: string;
  conversion_factor: number;
  qty_unit: number;
}
export type OpnameCountBreakdownItem = StockOpnameCountBreakdownItem;

export interface StockOpnameDashboardSummary {
  in_progress_count: number;
  pending_approval_count: number;
  completed_today_count: number;
  flagged_items_pending_count: number;
  can_approve: boolean;
  approval_config: OpnameApprovalConfig;
}

export interface StockOpnameSessionSummary {
  id: string;
  session_code: string;
  site_id?: string | null;
  site_code?: string | null;
  site_name?: string | null;
  title: string;
  scope_type: StockOpnameScopeType;
  category_id: string | null;
  category_name: string | null;
  zone_name: string | null;
  is_blind_count: boolean;
  is_blind_masked: boolean;
  status: StockOpnameStatus;
  notes: string | null;
  approval_threshold_snapshot: OpnameApprovalConfig;
  created_by_user_id: string | null;
  created_by_name: string;
  submitted_by_user_id: string | null;
  submitted_by_name: string | null;
  submitted_at: string | null;
  submit_notes: string | null;
  reviewed_by_user_id: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_notes: string | null;
  committed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  created_at: string;
  updated_at: string;
  total_items: number;
  counted_items: number;
  uncounted_items: number;
  items_with_variance: number | null;
  items_requiring_approval: number | null;
  total_variance_abs: number | null;
}

export interface StockOpnameItem<TUnit = SharedVariantUnitRecord> {
  id: string;
  session_id: string;
  product_id: string;
  product_name: string;
  product_sku: string;
  category_name: string | null;
  variant_id: string;
  variant_name: string;
  variant_sku: string;
  variant_barcode: string | null;
  base_unit: string;
  units: TUnit[];
  counted_qty_base: number | null;
  count_breakdown: StockOpnameCountBreakdownItem[];
  location_note: string | null;
  notes: string | null;
  counted_by_user_id: string | null;
  counted_by_name: string | null;
  counted_at: string | null;
  system_stock_snapshot: number | null;
  reserved_stock_snapshot: number | null;
  live_current_stock: number | null;
  live_reserved_stock: number | null;
  variance_qty: number | null;
  variance_pct: number | null;
  requires_approval: boolean | null;
  below_live_reserved: boolean | null;
  base_buy_price: number | null;
  estimated_variance_buy_value: number | null;
  committed_previous_stock: number | null;
  committed_stock_change: number | null;
  committed_new_stock: number | null;
  stock_movement_id: string | null;
  was_unverified_at_count?: boolean;
  stock_at_count?: number | null;
  live_drift_since_count?: number | null;
  rebased_new_stock?: number | null;
  commit_status?: StockOpnameItemCommitStatus;
  commit_conflict_reason?: string | null;
  created_at: string;
  updated_at: string;
}

export interface QuickOpnameRequest {
  site_id?: string | null;
  variant_id: string;
  counted_qty_base: number;
  count_breakdown?: StockOpnameCountBreakdownItem[];
  stock_at_count?: number | null;
  location_note?: string | null;
  notes?: string | null;
}

export interface QuickOpnameResponse<TUnit = SharedVariantUnitRecord> {
  session: StockOpnameSessionSummary;
  item: StockOpnameItem<TUnit>;
  commit_status: StockOpnameItemCommitStatus;
  rebased_new_stock: number | null;
  live_drift_since_count: number | null;
  verified_now: boolean;
  requires_approval: boolean;
}

export interface StockOpnameSessionDetail<TUnit = SharedVariantUnitRecord>
  extends StockOpnameSessionSummary {
  can_approve: boolean;
  items_below_reserved: number | null;
  estimated_net_variance_buy_value: number | null;
  items: StockOpnameItem<TUnit>[];
}

export interface StockOpnameListFilters {
  status?: string;
  siteId?: string;
  scopeType?: string;
  categoryId?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface StockOpnameListResponse {
  items: StockOpnameSessionSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface CreateStockOpnameSessionRequest {
  title: string;
  site_id?: string | null;
  scope_type: StockOpnameScopeType;
  category_id?: string | null;
  warehouse_location_id?: string | null;
  zone_name?: string | null;
  is_blind_count?: boolean;
  notes?: string | null;
  variant_ids?: string[];
}

export interface RecordOpnameItemCountRequest {
  counted_qty_base: number;
  count_breakdown?: StockOpnameCountBreakdownItem[];
  location_note?: string | null;
  notes?: string | null;
}

export interface SubmitStockOpnameRequest {
  submit_notes?: string | null;
}

export interface ApproveStockOpnameRequest {
  review_notes?: string | null;
}

export interface RejectStockOpnameRequest {
  review_notes: string;
}

// ============================================================
// Multi-Location Storage Sites & Site Stocks (Issue #28)
// ============================================================

export const STORAGE_SITE_TYPES = ['MAIN_STORE', 'WAREHOUSE'] as const;
export type StorageSiteType = (typeof STORAGE_SITE_TYPES)[number];

export interface StorageSite {
  id: string;
  code: string;
  name: string;
  site_type: StorageSiteType;
  is_default: boolean;
  is_active: boolean;
  allow_auto_allocation?: boolean;
  address: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  variant_count?: number;
  in_stock_variant_count?: number;
  total_current_stock?: number;
  total_reserved_stock?: number;
  total_soft_hold_stock?: number;
  location_count?: number;
}

export interface CreateStorageSiteRequest {
  code: string;
  name: string;
  site_type: StorageSiteType;
  is_default?: boolean;
  is_active?: boolean;
  allow_auto_allocation?: boolean;
  address?: string | null;
  notes?: string | null;
}

export interface UpdateStorageSiteRequest {
  code?: string;
  name?: string;
  site_type?: StorageSiteType;
  is_default?: boolean;
  is_active?: boolean;
  allow_auto_allocation?: boolean;
  address?: string | null;
  notes?: string | null;
}

export interface StorageSiteListFilters {
  search?: string;
  siteType?: StorageSiteType;
  isActive?: boolean;
}

export interface SiteVariantStock {
  id?: string;
  site_id: string;
  site_code?: string;
  site_name?: string;
  site_type?: StorageSiteType;
  site_is_default?: boolean;
  variant_id: string;
  product_id?: string;
  product_name?: string;
  variant_name?: string;
  sku?: string;
  base_unit?: string;
  current_stock: number;
  reserved_stock: number;
  soft_hold_stock: number;
  available_stock: number;
  is_stock_verified?: boolean;
  stock_verified_at?: string | null;
  stock_verified_by?: string | null;
  updated_at?: string;
}

export type StockTransferStatus = 'IN_TRANSIT' | 'COMPLETED' | 'CANCELLED';

export interface StockTransferItem {
  id: string;
  transfer_id: string;
  variant_id: string;
  product_id?: string;
  product_name?: string;
  variant_name?: string;
  sku?: string;
  base_unit?: string;
  unit_name: string;
  conversion_factor: number;
  qty_unit: number;
  qty_base: number;
  created_at?: string;
}

export interface StockTransfer {
  id: string;
  transfer_code: string;
  from_site_id: string;
  from_site_code?: string;
  from_site_name?: string;
  to_site_id: string;
  to_site_code?: string;
  to_site_name?: string;
  status: StockTransferStatus;
  notes?: string | null;
  sent_by?: string | null;
  sent_by_name?: string | null;
  received_by?: string | null;
  received_by_name?: string | null;
  receive_notes?: string | null;
  sent_at: string;
  received_at?: string | null;
  created_at?: string;
  updated_at?: string;
  item_count?: number;
  total_qty_base?: number;
  items?: StockTransferItem[];
}

export interface StockTransferSummary {
  in_transit_count: number;
  completed_today_count: number;
  completed_count: number;
  cancelled_count: number;
}

export interface StockTransferListFilters {
  status?: 'ALL' | StockTransferStatus;
  fromSiteId?: string;
  toSiteId?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export interface StockTransferListResponse {
  data: StockTransfer[];
  total: number;
  page: number;
  limit: number;
  summary: StockTransferSummary;
}

export interface CreateStockTransferItemRequest {
  variant_id: string;
  unit_name?: string;
  qty_unit: number;
}

export interface CreateStockTransferRequest {
  from_site_id: string;
  to_site_id: string;
  notes?: string | null;
  items: CreateStockTransferItemRequest[];
}

// ============================================================
// Service Orders (Nota Pesanan Pelayanan P-...) & Pickup Tickets (PKP-...) (Issue #33)
// ============================================================

export const SERVICE_ORDER_STATUSES = [
  'WAITING_CASHIER',
  'CONFIRMED',
  'CANCELLED',
  'EXPIRED',
] as const;
export type ServiceOrderStatus = (typeof SERVICE_ORDER_STATUSES)[number];

export const SERVICE_ORDER_FULFILLMENT_MODES = ['PICKUP_NOW', 'RESERVATION'] as const;
export type ServiceOrderFulfillmentMode = (typeof SERVICE_ORDER_FULFILLMENT_MODES)[number];

export const WAREHOUSE_PICKUP_TICKET_STATUSES = [
  'PENDING_PICKUP',
  'PARTIAL_PICKUP',
  'COMPLETED',
  'CANCELLED',
] as const;
export type WarehousePickupTicketStatus = (typeof WAREHOUSE_PICKUP_TICKET_STATUSES)[number];

export interface ServiceOrderConfig {
  soft_hold_ttl_minutes: number;
}

export const DEFAULT_SERVICE_ORDER_CONFIG: ServiceOrderConfig = {
  soft_hold_ttl_minutes: 120,
};

export interface ServiceOrderItem {
  id: string;
  order_id: string;
  variant_id: string;
  product_id?: string;
  product_name?: string;
  variant_name?: string;
  sku?: string | null;
  barcode?: string | null;
  base_unit?: string;
  fulfillment_site_id: string;
  fulfillment_site_code?: string;
  fulfillment_site_name?: string;
  fulfillment_site_type?: StorageSiteType;
  unit_name: string;
  conversion_factor: number;
  qty_unit: number;
  qty_base: number;
  sell_price?: number | null;
  notes?: string | null;
  created_at?: string;
}

export interface WarehousePickupTicketItem {
  order_item_id: string;
  variant_id: string;
  product_id?: string;
  product_name?: string;
  variant_name?: string;
  sku?: string | null;
  unit_name: string;
  base_unit?: string;
  conversion_factor: number;
  qty_unit: number;
  qty_base: number;
  qty_picked?: number;
  qty_remaining?: number;
  qty_picked_base?: number;
  qty_remaining_base?: number;
  notes?: string | null;
}

export interface WarehousePickupHandoverItem {
  id: string;
  handover_id: string;
  order_item_id: string;
  variant_id: string;
  product_id?: string;
  product_name?: string;
  variant_name?: string;
  sku?: string | null;
  unit_name: string;
  base_unit?: string;
  conversion_factor: number;
  qty_unit: number;
  qty_base: number;
  qty_remaining_after?: number;
  qty_remaining_base_after?: number;
  created_at?: string;
}

export interface WarehousePickupHandover {
  id: string;
  ticket_id: string;
  trip_number: number;
  receiver_name: string | null;
  photo_url: string | null;
  notes: string | null;
  handed_by: string | null;
  handed_by_name?: string | null;
  handed_at: string;
  created_at: string;
  items: WarehousePickupHandoverItem[];
}

export interface WarehousePickupTicket {
  id: string;
  ticket_code: string;
  order_id: string;
  queue_code?: string;
  customer_name?: string | null;
  customer_phone?: string | null;
  site_id: string;
  site_code?: string;
  site_name?: string;
  status: WarehousePickupTicketStatus;
  items: WarehousePickupTicketItem[];
  handovers?: WarehousePickupHandover[];
  trip_count?: number;
  converted_reservation_id?: string | null;
  converted_reservation_code?: string | null;
  converted_at?: string | null;
  notes?: string | null;
  receiver_name?: string | null;
  photo_url?: string | null;
  picked_up_at?: string | null;
  handed_by?: string | null;
  handed_by_name?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CompletePickupTicketRequest {
  receiver_name?: string | null;
  photo_url?: string | null;
  notes?: string | null;
}

export interface HandoverPickupTicketItemInput {
  order_item_id: string;
  qty_unit: number;
}

export interface HandoverPickupTicketRequest extends CompletePickupTicketRequest {
  /** Kosong atau tidak dikirim = serahkan seluruh sisa sekaligus (1 aksi). */
  items?: HandoverPickupTicketItemInput[];
}

export interface WarehousePickupTicketSiteSummary {
  site_id: string;
  site_code: string;
  site_name: string;
  pending_pickup_count: number;
  partial_pickup_count?: number;
  completed_today_count: number;
}

export interface WarehousePickupTicketSummary {
  pending_pickup_count: number;
  partial_pickup_count?: number;
  completed_today_count: number;
  completed_count: number;
  cancelled_count: number;
  by_site: WarehousePickupTicketSiteSummary[];
}

export interface WarehousePickupTicketListFilters {
  status?: 'ALL' | WarehousePickupTicketStatus | string;
  siteId?: string;
  orderId?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
}

export interface WarehousePickupTicketListResponse {
  data: WarehousePickupTicket[];
  total: number;
  page: number;
  limit: number;
  summary: WarehousePickupTicketSummary;
}

export interface ServiceOrderReservationRef {
  id: string;
  reservation_code: string;
  site_id: string;
  site_code?: string;
  site_name?: string;
}

export interface ServiceOrder {
  id: string;
  queue_code: string;
  queue_date: string;
  customer_name: string | null;
  customer_phone: string | null;
  status: ServiceOrderStatus;
  fulfillment_mode: ServiceOrderFulfillmentMode | null;
  expires_at: string;
  notes: string | null;
  cancel_reason?: string | null;
  reservation_refs?: ServiceOrderReservationRef[];
  created_by: string | null;
  created_by_name?: string | null;
  confirmed_by: string | null;
  confirmed_by_name?: string | null;
  confirmed_at: string | null;
  cancelled_by: string | null;
  cancelled_by_name?: string | null;
  cancelled_at: string | null;
  expired_at: string | null;
  created_at: string;
  updated_at: string;
  item_count?: number;
  total_qty_base?: number;
  items?: ServiceOrderItem[];
  pickup_tickets?: WarehousePickupTicket[];
}

export interface CreateServiceOrderItemInput {
  variant_id: string;
  fulfillment_site_id: string;
  unit_name?: string;
  qty_unit: number;
  notes?: string | null;
}

export interface CreateServiceOrderRequest {
  customer_name?: string | null;
  customer_phone?: string | null;
  notes?: string | null;
  pin?: string | null;
  items: CreateServiceOrderItemInput[];
}

export interface UpdateServiceOrderRequest {
  customer_name?: string | null;
  customer_phone?: string | null;
  notes?: string | null;
  items?: CreateServiceOrderItemInput[];
}

export interface ConfirmServiceOrderRequest {
  mode: ServiceOrderFulfillmentMode;
  customer_name?: string | null;
  customer_phone?: string | null;
  customer_address?: string | null;
  pickup_deadline?: string | null;
  notes?: string | null;
  items?: CreateServiceOrderItemInput[];
}

export interface ServiceOrderListFilters {
  status?: 'ALL' | ServiceOrderStatus;
  search?: string;
  queueDate?: string;
  dateFrom?: string;
  dateTo?: string;
  incompletePickupOnly?: boolean;
  page?: number;
  limit?: number;
}

export interface ServiceOrderSummaryStats {
  waiting_cashier_count: number;
  confirmed_today_count: number;
  cancelled_today_count: number;
  expired_today_count: number;
  pending_pickup_tickets_count: number;
}

export interface ServiceOrderListResponse {
  data: ServiceOrder[];
  total: number;
  page: number;
  limit: number;
  summary: ServiceOrderSummaryStats;
}

// ============================================================
// Reservation Pickup Coupons (KPT-...) (Issue #42)
// ============================================================

export const RESERVATION_PICKUP_COUPON_STATUSES = [
  'PENDING_PICKUP',
  'COMPLETED',
  'EXPIRED',
  'CANCELLED',
] as const;
export type ReservationPickupCouponStatus =
  (typeof RESERVATION_PICKUP_COUPON_STATUSES)[number];

export interface ReservationPickupCouponConfig {
  ttl_hours: number;
}

export const DEFAULT_RESERVATION_PICKUP_COUPON_CONFIG: ReservationPickupCouponConfig = {
  ttl_hours: 4,
};

export interface ReservationPickupCouponItem {
  id: string;
  coupon_id: string;
  reservation_item_id: string;
  product_id: string;
  product_name?: string;
  variant_id: string;
  variant_name?: string;
  sku?: string | null;
  unit_name: string;
  base_unit_name?: string;
  conversion_factor: number;
  qty_coupon_base: number;
  qty_actual_loaded_base: number | null;
  qty_unloaded_returned_base?: number | null;
  notes?: string | null;
  created_at?: string;
}

export interface ReservationPickupCoupon {
  id: string;
  coupon_code: string;
  reservation_id: string;
  reservation_code?: string;
  reservation_status?: string;
  reservation_available_for_coupon_base?: number;
  customer_name?: string | null;
  customer_phone?: string | null;
  site_id: string;
  site_code?: string;
  site_name?: string;
  site_type?: StorageSiteType;
  status: ReservationPickupCouponStatus;
  receiver_name: string;
  vehicle_plate?: string | null;
  notes?: string | null;
  expires_at: string;
  issued_by?: string | null;
  issued_by_name?: string | null;
  handed_by?: string | null;
  handed_by_name?: string | null;
  picked_up_at?: string | null;
  pickup_log_id?: string | null;
  photo_url?: string | null;
  signature_url?: string | null;
  cancel_reason?: string | null;
  cancelled_by?: string | null;
  cancelled_by_name?: string | null;
  cancelled_at?: string | null;
  expired_at?: string | null;
  created_at: string;
  updated_at: string;
  item_count?: number;
  total_qty_coupon_base?: number;
  total_qty_actual_loaded_base?: number | null;
  items?: ReservationPickupCouponItem[];
}

export interface ReservationPickupCouponSiteSummary {
  site_id: string;
  site_code: string;
  site_name: string;
  pending_pickup_count: number;
  completed_today_count: number;
}

export interface ReservationPickupCouponSummary {
  pending_pickup_count: number;
  completed_today_count: number;
  completed_count: number;
  expired_count: number;
  cancelled_count: number;
  by_site: ReservationPickupCouponSiteSummary[];
}

export interface ReservationPickupCouponListFilters {
  status?: 'ALL' | ReservationPickupCouponStatus | string;
  siteId?: string;
  reservationId?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
}

export interface ReservationPickupCouponListResponse {
  data: ReservationPickupCoupon[];
  total: number;
  page: number;
  limit: number;
  summary: ReservationPickupCouponSummary;
}

export interface IssueReservationPickupCouponItemInput {
  item_id: string;
  qty_coupon_base: number;
  notes?: string | null;
}

export interface IssueReservationPickupCouponRequest {
  receiver_name: string;
  vehicle_plate?: string | null;
  notes?: string | null;
  items: IssueReservationPickupCouponItemInput[];
  idempotency_key?: string;
}

export interface RedeemReservationPickupCouponItemInput {
  coupon_item_id?: string;
  reservation_item_id?: string;
  qty_actual_loaded_base: number;
}

export interface RedeemReservationPickupCouponRequest {
  receiver_name?: string | null;
  vehicle_plate?: string | null;
  notes?: string | null;
  photo_url?: string | null;
  signature_url?: string | null;
  items?: RedeemReservationPickupCouponItemInput[];
  idempotency_key?: string;
}

export interface CancelReservationPickupCouponRequest {
  cancel_reason?: string | null;
}

// ============================================================
// Auto Warehouse Allocation & Cart Soft Holds (Issue #73)
// ============================================================

export interface WarehouseAllocationItem {
  site_id: string;
  site_code: string;
  site_name: string;
  site_type?: StorageSiteType;
  qty_base: number;
  qty_unit?: number;
}

export interface ItemAllocationResult {
  variant_id: string;
  requested_qty_base: number;
  allocated_qty_base: number;
  shortage_qty_base: number;
  is_split: boolean;
  allocations: WarehouseAllocationItem[];
}

export const CART_SOFT_HOLD_STATUSES = [
  'ACTIVE',
  'RELEASED',
  'EXPIRED',
  'COMMITTED',
] as const;
export type CartSoftHoldStatus = (typeof CART_SOFT_HOLD_STATUSES)[number];

export interface CartSoftHold {
  id: string;
  cart_session_id: string;
  user_id: string | null;
  variant_id: string;
  site_id: string;
  site_code?: string;
  site_name?: string;
  qty_base: number;
  status: CartSoftHoldStatus;
  expires_at: string;
  released_at: string | null;
  committed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReserveCartSoftHoldRequest {
  cart_session_id: string;
  variant_id: string;
  qty_base: number;
}

export interface UpdateCartSoftHoldQtyRequest {
  cart_session_id: string;
  variant_id: string;
  qty_base: number;
}

export interface ReleaseCartSoftHoldRequest {
  cart_session_id: string;
  variant_id: string;
}

export interface ClearCartSoftHoldsRequest {
  cart_session_id: string;
}

export interface CartSoftHoldMutationResponse {
  cart_session_id: string;
  variant_id: string;
  ttl_minutes: number;
  expires_at: string;
  allocation: ItemAllocationResult;
  holds: CartSoftHold[];
}

export interface ReleaseCartSoftHoldResponse {
  cart_session_id: string;
  variant_id?: string;
  released_count: number;
}

export type UserRole = 'owner' | 'admin' | 'gudang' | 'kasir' | (string & {});

export type Permission =
  | 'dashboard:read'
  | 'products:read'
  | 'products:create'
  | 'products:update'
  | 'products:delete'
  | 'products:view_buy_price'
  | 'pricing:write'
  | 'pricing:analytics'
  | 'pricing:threshold'
  | 'master:read'
  | 'suppliers:read'
  | 'master:write'
  | 'master:delete'
  | 'stock:read'
  | 'stock:adjust'
  | 'users:read'
  | 'users:manage'
  | 'users:delete'
  | 'reservations:read'
  | 'reservations:create'
  | 'reservations:pickup'
  | 'reservations:cancel'
  | 'roles:manage'
  | 'data:import'
  | 'data:export'
  | 'logs:read'
  | 'logs:manage';

export interface AuthUser {
  id: string;
  username: string;
  email: string | null;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  last_login_at?: string | null;
}

export interface AuthSessionPayload {
  access_token: string;
  refresh_token: string;
  expires_in?: number;
  user: AuthUser;
  permissions: Permission[];
}

export interface AuthMePayload {
  user: AuthUser;
  permissions: Permission[];
}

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

export interface VariantUnitItem {
  id: string;
  variant_id?: string;
  unit_name: string;
  conversion_factor: number;
  is_base_unit: boolean;
  buy_price: number | null;
  sell_price: number;
  wholesale_price: number | null;
}

export interface VariantProductSummary {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  category_id: string | null;
  category_name: string | null;
  brand_id: string | null;
  brand: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  supplier_code?: string | null;
  description?: string | null;
  has_variants: boolean;
  is_active: boolean;
  min_stock_alert?: number | string | null;
  weight?: number | string | null;
  length?: number | string | null;
  width?: number | string | null;
  height?: number | string | null;
  material?: string | null;
  specifications?: string | null;
}

export interface VariantDetailPayload {
  id: string;
  product_id: string;
  variant_name: string;
  sku: string;
  barcode: string | null;
  current_stock: number;
  reserved_stock: number;
  available_stock: number;
  min_stock: number;
  is_low_stock: boolean;
  is_out_of_stock: boolean;
  is_active: boolean;
  attributes: Record<string, string>;
  units: VariantUnitItem[];
  locations?: VariantLocationTag[];
  product: VariantProductSummary;
  created_at?: string;
  updated_at?: string;
}

export interface BarcodeLookupMatch {
  product_id: string;
  product_name: string;
  variant_id: string | null;
  variant_name: string | null;
  matched_by: 'variant_barcode' | 'product_barcode';
}

export interface BarcodeLookupPayload {
  barcode: string;
  matched_by: 'variant_barcode' | 'product_barcode';
  is_ambiguous: boolean;
  matched_variant_id: string | null;
  matched_variant: {
    id: string;
    variant_name: string;
    sku: string;
    barcode: string | null;
    current_stock: number | string;
    reserved_stock: number | string;
    available_stock: number | string;
    min_stock: number | string;
    is_active: boolean;
    attributes?: Record<string, string>;
    units: VariantUnitItem[];
  } | null;
  product: VariantProductSummary & {
    variants?: Array<any>;
  };
  matches: BarcodeLookupMatch[];
}

export interface ReservationItemDetail {
  id: string;
  reservation_id: string;
  product_id: string;
  product_name: string;
  variant_id: string;
  variant_name: string;
  sku: string;
  barcode?: string | null;
  current_stock?: number | string;
  reserved_stock?: number | string;
  available_stock?: number | string;
  unit_name: string;
  base_unit_name?: string | null;
  conversion_factor: number | string;
  qty_ordered_unit: number | string;
  qty_reserved_base: number | string;
  qty_picked_up_base: number | string;
  remaining_base: number | string;
  qty_remaining_base: number | string;
}

export interface ReservationPickupItemRecord {
  item_id?: string;
  product_id?: string;
  product_name?: string;
  variant_id?: string;
  variant_name?: string;
  unit_name?: string;
  base_unit_name?: string;
  qty_picked_up_base?: number | string;
  qty_picked_up?: number | string;
  remaining_base_after?: number | string;
}

export type MediaUploadPurpose =
  | 'PICKUP_PHOTO'
  | 'PICKUP_SIGNATURE'
  | 'GOODS_RECEIPT_PHOTO'
  | 'GOODS_ISSUE_PHOTO'
  | 'GOODS_ISSUE_SIGNATURE';

export interface UploadedMediaResult {
  id: string;
  purpose: MediaUploadPurpose;
  url: string;
  signed_url: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export interface ReservationPickupRecord {
  id: string;
  reservation_id?: string;
  receiver_name: string;
  vehicle_plate: string | null;
  notes: string | null;
  handed_by: string | null;
  user_id?: string | null;
  handed_by_username?: string | null;
  photo_url?: string | null;
  signature_url?: string | null;
  picked_up_at: string;
  items: ReservationPickupItemRecord[];
}

export interface ReservationDetailPayload {
  id: string;
  reservation_code: string;
  invoice_no: string | null;
  customer_name: string;
  customer_phone: string | null;
  customer_address: string | null;
  status: 'PENDING' | 'PARTIAL' | 'COMPLETED' | 'CANCELLED' | 'CLOSED_PARTIAL';
  pickup_deadline: string;
  notes: string | null;
  created_by: string | null;
  is_overdue: boolean;
  is_due_soon: boolean;
  days_overdue: number;
  days_remaining: number;
  total_items_count?: number;
  total_reserved_base?: number | string;
  total_picked_up_base?: number | string;
  items: ReservationItemDetail[] | null;
  pickups: ReservationPickupRecord[] | null;
  created_at: string;
}

export type ProductSearchMode = 'hybrid' | 'keyword' | 'semantic';
export type ProductStockFilter = 'all' | 'low' | 'out' | 'normal';
export type ProductMatchType = 'exact' | 'hybrid' | 'semantic' | 'keyword';

export interface CategoryTreeNode {
  id: string;
  name: string;
  parent_id: string | null;
  description?: string | null;
  parent_name?: string | null;
  children?: CategoryTreeNode[];
}

export interface BrandItem {
  id: string;
  name: string;
  name_key?: string;
  product_count?: number;
}

export interface CatalogProductVariant {
  id: string;
  variant_name: string;
  sku: string;
  barcode: string | null;
  current_stock: number | string;
  reserved_stock: number | string;
  available_stock: number | string;
  min_stock: number | string;
  is_active: boolean;
  attributes?: Record<string, string>;
  units: VariantUnitItem[] | null;
  locations?: VariantLocationTag[] | null;
  created_at?: string;
  updated_at?: string;
}

export interface CatalogProductItem extends VariantProductSummary {
  total_stock: number | string;
  total_reserved_stock: number | string;
  total_available_stock: number | string;
  variant_count: number;
  has_low_stock: boolean;
  has_out_of_stock: boolean;
  has_unbarcoded_variant?: boolean;
  has_any_barcode?: boolean;
  match_type?: ProductMatchType;
  similarity_score?: number;
  matched_terms?: string[];
  effective_updated_at?: string;
  updated_at?: string;
  variants: CatalogProductVariant[] | null;
}

export interface ProductListFilters {
  search?: string;
  mode?: ProductSearchMode;
  categoryId?: string;
  brand?: string;
  stockStatus?: ProductStockFilter;
  saleStatus?: 'all' | 'active' | 'inactive';
  hasBarcode?: boolean;
  updatedSince?: string;
  limit?: number;
  offset?: number;
}

// ==========================================
// Issue #14: Core Warehouse Operations Types
// ==========================================

export type StockAdjustmentMode = 'SET' | 'ADD' | 'SUBTRACT';

export type ManualStockActionType =
  | 'STOCK_OPNAME'
  | 'PURCHASE_RESTOCK'
  | 'SALE_DEDUCT'
  | 'DAMAGED_EXPIRED'
  | 'RETURN_IN'
  | 'RETURN_OUT'
  | 'MANUAL_ADJUSTMENT';

export type StockActionType =
  | ManualStockActionType
  | 'RESERVATION_HOLD'
  | 'RESERVATION_PICKUP'
  | 'RESERVATION_RELEASE'
  | 'VARIANT_MOVED'
  | 'GOODS_ISSUE_INTERNAL'
  | 'GOODS_ISSUE_VOID';

export interface AdjustStockRequest {
  variant_id: string;
  adjustment_mode: StockAdjustmentMode;
  amount: number;
  movement_type: ManualStockActionType;
  reference_no?: string;
  notes: string;
  /** Opsional (Issue #20): validasi optimistik stok sebelum opname offline */
  expected_previous_stock?: number;
}

export interface AdjustStockResponse {
  movement_id: string;
  product_id: string;
  variant_id: string;
  product_name: string;
  variant_name: string;
  previous_stock: number;
  quantity_change: number;
  current_stock: number;
  reserved_stock: number;
  available_stock: number;
  movement_type: ManualStockActionType;
  reference_no: string | null;
  notes: string;
  created_by: string;
  user_id: string | null;
  price_updated?: boolean;
}

export interface StockMovementItem {
  id: string;
  product_id: string;
  variant_id: string;
  product_name: string;
  variant_name: string;
  variant_sku?: string;
  movement_type: StockActionType;
  previous_stock: number | string;
  quantity_change: number | string;
  current_stock: number | string;
  reference_no: string | null;
  notes: string | null;
  created_by: string | null;
  user_id?: string | null;
  created_by_username?: string | null;
  created_by_role?: string | null;
  created_at: string;
}

export interface StockMovementsListResponse {
  total: number;
  items: StockMovementItem[];
}

export interface StockMovementsFilters {
  variantId?: string;
  productId?: string;
  type?: StockActionType | 'ALL';
  search?: string;
  limit?: number;
  offset?: number;
}

export interface SalesPhoneItem {
  number: string;
  label?: string;
  is_primary?: boolean;
}

export interface SupplierSalesItem {
  id: string;
  supplier_id: string;
  name: string;
  email: string | null;
  is_active: boolean;
  phones: SalesPhoneItem[];
  notes: string | null;
}

export interface ReservationAlertStats {
  total_active: number;
  overdue_count: number;
  due_soon_count: number;
  total_items_held: number | string;
}

export interface ReservationListFilters {
  status?: string;
  search?: string;
  deadlineStatus?: 'all' | 'overdue' | 'due_soon' | 'on_track';
  limit?: number;
  offset?: number;
}

export interface ReservationListResponse {
  total: number;
  items: ReservationDetailPayload[];
  reservations?: ReservationDetailPayload[];
}

export interface PickupReservationItemInput {
  item_id: string;
  qty_picked_up_base: number;
}

export interface PickupReservationRequest {
  receiver_name: string;
  vehicle_plate?: string;
  notes?: string;
  photo_url?: string | null;
  signature_url?: string | null;
  items: PickupReservationItemInput[];
}

export interface DashboardLowStockItem {
  variant_id: string;
  variant_name: string;
  sku: string;
  current_stock: number | string;
  min_stock: number | string;
  product_id: string;
  product_name: string;
  category_name: string | null;
}

export interface DashboardSummaryPayload {
  total_products: number;
  total_variants: number;
  total_categories: number;
  total_brands: number;
  total_suppliers: number;
  total_sales: number;
  active_sales: number;
  low_stock_count: number;
  out_of_stock_count: number;
  recent_movements: StockMovementItem[];
  low_stock_items: DashboardLowStockItem[];
}

// ==========================================
// Issue #15 & #10: Goods Receipt & Quick Bind Barcode Types
// ==========================================

export interface SupplierOptionItem {
  id: string;
  name: string;
  code: string | null;
  contact_person: string | null;
  phone: string | null;
  city: string | null;
  is_active: boolean;
  product_count?: number;
  active_sales_count?: number;
}

export interface UpdateVariantRequest {
  variant_name?: string;
  sku?: string;
  barcode?: string | null;
  min_stock?: number;
  is_active?: boolean;
  attributes?: Record<string, string>;
}

export interface UpdateVariantResponse {
  id: string;
  product_id: string;
  variant_name: string;
  sku: string;
  barcode: string | null;
  current_stock: number | string;
  reserved_stock: number | string;
  min_stock: number | string;
  is_active: boolean;
  product_barcode_synced?: boolean;
}

export type GoodsReceiptStatus =
  | 'PENDING'
  | 'PARTIAL'
  | 'COMPLETED'
  | 'CLOSED_PARTIAL'
  | 'CANCELLED';

export interface GoodsReceiptSummaryStats {
  active_count: number;
  pending_count: number;
  partial_count: number;
  completed_today_count: number;
  with_rejection_count: number;
}

export interface GoodsReceiptItemRecord {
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
  units?: VariantUnitItem[];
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

export interface GoodsReceiptDetailPayload {
  id: string;
  receipt_code: string;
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
  items: GoodsReceiptItemRecord[];
  events?: GoodsReceiptEventRecord[];
  active_sales?: SupplierSalesItem[];
}

export interface GoodsReceiptListFilters {
  status?: string;
  supplierId?: string;
  hasRejection?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface GoodsReceiptListResponse {
  total: number;
  items: GoodsReceiptDetailPayload[];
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

// Issue #16: Sesi Stock Opname Terstruktur (Cycle Count, Blind Count, Batch Commit & Approval)
export type StockOpnameStatus =
  | 'IN_PROGRESS'
  | 'PENDING_APPROVAL'
  | 'COMPLETED'
  | 'REJECTED'
  | 'CANCELLED';

export type StockOpnameScopeType = 'CATEGORY' | 'ZONE' | 'LOW_STOCK' | 'CUSTOM';

export interface OpnameApprovalConfig {
  abs_qty_threshold: number;
  pct_threshold: number;
  always_require_approval: boolean;
}

export interface StockOpnameCountBreakdownItem {
  unit_name: string;
  conversion_factor: number;
  qty_unit: number;
}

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

export interface StockOpnameItem {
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
  units: VariantUnitItem[];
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
  created_at: string;
  updated_at: string;
}

export interface StockOpnameSessionDetail extends StockOpnameSessionSummary {
  can_approve: boolean;
  items_below_reserved: number | null;
  estimated_net_variance_buy_value: number | null;
  items: StockOpnameItem[];
}

export interface StockOpnameListFilters {
  status?: string;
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
  title?: string;
  scope_type: StockOpnameScopeType;
  category_id?: string;
  warehouse_location_id?: string;
  zone_name?: string;
  variant_ids?: string[];
  is_blind_count?: boolean;
  notes?: string;
  max_items?: number;
}

export interface RecordOpnameItemCountRequest {
  clear_count?: boolean;
  counted_qty_base?: number;
  count_breakdown?: StockOpnameCountBreakdownItem[];
  location_note?: string | null;
  notes?: string | null;
  expected_previous_stock?: number;
}

export interface SubmitStockOpnameRequest {
  allow_uncounted?: boolean;
  submit_notes?: string;
  enforce_expected_stock?: boolean;
  expected_stocks?: Record<string, number>;
}

export interface ApproveStockOpnameRequest {
  review_notes?: string;
}

export interface RejectStockOpnameRequest {
  review_notes: string;
  reopen?: boolean;
}

// Issue #18: Manajemen Lokasi Rak / Zona Gudang (Relasi Many-to-Many & Scan QR Lokasi)
export type WarehouseLocationType =
  | 'ZONE'
  | 'RACK'
  | 'BIN'
  | 'PALLET'
  | 'YARD'
  | 'DISPLAY';

export interface WarehouseLocationSummaryStats {
  active_locations_count: number;
  inactive_locations_count: number;
  zone_groups_count: number;
  mapped_variants_count: number;
  unmapped_variants_count: number;
}

export interface VariantLocationTag {
  assignment_id: string;
  location_id: string;
  code: string;
  name: string;
  location_type: WarehouseLocationType;
  zone_group: string | null;
  is_active: boolean;
  qr_payload: string;
  is_primary: boolean;
  placement_note: string | null;
  updated_by_name?: string;
  assigned_at?: string;
}

export interface WarehouseLocationItem {
  id: string;
  code: string;
  name: string;
  location_type: WarehouseLocationType;
  zone_group: string | null;
  description: string | null;
  is_active: boolean;
  qr_payload: string;
  variant_count: number;
  low_stock_variant_count: number;
  out_of_stock_variant_count: number;
  created_by_user_id: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface LocationAssignedVariant {
  assignment_id: string;
  variant_id: string;
  product_id: string;
  product_name: string;
  product_sku: string;
  category_name: string | null;
  variant_name: string;
  variant_sku: string;
  variant_barcode: string | null;
  base_unit: string;
  current_stock: number;
  reserved_stock: number;
  available_stock: number;
  min_stock: number;
  is_out_of_stock: boolean;
  is_low_stock: boolean;
  is_active: boolean;
  is_primary: boolean;
  placement_note: string | null;
  other_locations_count: number;
  base_buy_price: number | null;
  updated_by_name: string;
  assigned_at: string;
}

export interface WarehouseLocationDetail extends WarehouseLocationItem {
  variants: LocationAssignedVariant[];
}

export interface WarehouseLocationListFilters {
  search?: string;
  locationType?: string;
  zoneGroup?: string;
  isActive?: boolean;
  limit?: number;
  offset?: number;
}

export interface WarehouseLocationListResponse {
  items: WarehouseLocationItem[];
  total: number;
  limit: number;
  offset: number;
  zone_groups: string[];
}

export interface CreateWarehouseLocationRequest {
  code: string;
  name: string;
  location_type?: WarehouseLocationType;
  zone_group?: string;
  description?: string;
}

export interface UpdateWarehouseLocationRequest {
  code?: string;
  name?: string;
  location_type?: WarehouseLocationType;
  zone_group?: string | null;
  description?: string | null;
  is_active?: boolean;
}

export interface AssignVariantToLocationRequest {
  variant_id: string;
  is_primary?: boolean;
  placement_note?: string | null;
}

export interface SyncVariantLocationsRequest {
  locations: Array<{
    location_id: string;
    is_primary?: boolean;
    placement_note?: string | null;
  }>;
}

export interface MoveVariantLocationRequest {
  from_location_id: string;
  to_location_id: string;
  is_primary?: boolean;
  placement_note?: string | null;
}

export interface VariantLocationsResponse {
  variant_id: string;
  locations: VariantLocationTag[];
}

// Issue #19: Push Notification Stok Kritis, Titipan Overdue & Multi-Operator Shift PIN
export type NotificationCategory =
  | 'STOCK_OUT'
  | 'STOCK_LOW'
  | 'RESERVATION_OVERDUE'
  | 'RESERVATION_DUE_SOON'
  | 'OPNAME_PENDING_APPROVAL'
  | 'SYSTEM_TEST';

export interface NotificationLogItem {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  deep_link: string | null;
  payload: Record<string, unknown>;
  delivery_status: string;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

export interface NotificationListFilters {
  category?: string;
  unreadOnly?: boolean;
  limit?: number;
  offset?: number;
}

export interface NotificationListResponse {
  items: NotificationLogItem[];
  total: number;
  unread_count: number;
  limit: number;
  offset: number;
}

export interface NotificationUnreadCountPayload {
  unread_count: number;
  active_tokens_count: number;
}

export interface NotificationPreferencesPayload {
  user_id: string;
  stock_out_enabled: boolean;
  stock_low_enabled: boolean;
  reservation_overdue_enabled: boolean;
  reservation_due_soon_enabled: boolean;
  opname_approval_enabled: boolean;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  updated_at: string | null;
}

export interface UpdateNotificationPreferencesRequest {
  stock_out_enabled?: boolean;
  stock_low_enabled?: boolean;
  reservation_overdue_enabled?: boolean;
  reservation_due_soon_enabled?: boolean;
  opname_approval_enabled?: boolean;
  quiet_hours_start?: string | null;
  quiet_hours_end?: string | null;
}

export interface RegisteredPushTokenItem {
  id: string;
  expo_push_token: string;
  platform: 'android' | 'ios' | 'web';
  device_name: string | null;
  app_version: string | null;
  is_active: boolean;
  last_seen_at: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface RegisterPushTokenRequest {
  expo_push_token: string;
  platform: 'android' | 'ios' | 'web';
  device_name?: string;
  app_version?: string;
}

export interface SendTestNotificationResponse {
  notification_id: string;
  tokens_targeted: number;
  tokens_sent: number;
  delivery_status: string;
  error_message: string | null;
}

export interface RunNotificationCheckResponse {
  candidates_found: number;
  logs_created: number;
  push_messages_sent: number;
  push_messages_failed: number;
  skipped_cooldown: number;
  skipped_quiet_hours: number;
}

export interface ShiftPinStatusPayload {
  pin_configured: boolean;
  updated_at: string | null;
}

export interface ShiftOperatorItem {
  id: string;
  username: string;
  full_name: string;
  role: UserRole;
}

// ==========================================
// Issue #20: Mode Offline-First, Delta Sync, FIFO Outbox & Resolusi Konflik
// ==========================================

export type OfflineStorageEngine = 'sqlite' | 'mmkv' | 'localStorage' | 'memory';

export interface CatalogDeltaSyncPayload {
  server_time: string;
  sync_mode: 'full' | 'delta';
  updated_since: string | null;
  has_more: boolean;
  next_cursor: string | null;
  total_changed_products: number;
  products: CatalogProductItem[];
  deleted_product_ids: string[];
  deleted_variant_ids: string[];
  categories?: CategoryTreeNode[];
  brands?: BrandItem[];
}

export interface StockConflictRecentMovement {
  id: string;
  movement_type: string;
  previous_stock: number;
  quantity_change: number;
  current_stock: number;
  reference_no: string | null;
  notes: string | null;
  created_by: string;
  created_at: string;
}

export interface StockOpnameConflictDetails {
  conflict_type: 'STOCK_CHANGED_CONCURRENTLY' | 'OPNAME_SESSION_STOCK_CONFLICT';
  session_id?: string;
  session_code?: string;
  variant_id: string;
  product_id?: string;
  product_name: string;
  variant_name: string;
  sku: string;
  expected_previous_stock: number;
  server_current_stock: number;
  server_reserved_stock: number;
  server_available_stock: number;
  submitted_mode: StockAdjustmentMode;
  submitted_amount: number;
  offline_delta: number;
  suggested_delta_rebased_stock: number | null;
  recent_movements: StockConflictRecentMovement[];
  conflict_count?: number;
  conflicts?: StockOpnameConflictDetails[];
}

export type OutboxOperationType =
  | 'STOCK_ADJUST'
  | 'OPNAME_RECORD_ITEM'
  | 'OPNAME_SUBMIT'
  | 'RESERVATION_PICKUP'
  | 'GOODS_ISSUE_CREATE';

export type OutboxStatus = 'PENDING' | 'SYNCING' | 'CONFLICT' | 'FAILED' | 'SYNCED';

export type ConflictResolutionStrategy =
  | 'REBASE_DELTA'
  | 'USE_PHYSICAL_COUNT'
  | 'CUSTOM_VALUE'
  | 'KEEP_SERVER';

export interface OutboxLocalMediaAttachment {
  purpose: MediaUploadPurpose;
  uri: string;
  fileName: string;
  mimeType: string;
  base64?: string | null;
  uploadedUrl?: string | null;
}

export interface SyncOutboxItem {
  seq: number;
  id: string;
  idempotency_key: string;
  operation_type: OutboxOperationType;
  status: OutboxStatus;
  endpoint: string;
  method: 'POST' | 'PUT' | 'PATCH';
  entity_id: string | null;
  entity_label: string;
  summary_text: string;
  payload: Record<string, unknown>;
  expected_previous_stock: number | null;
  local_snapshot: {
    current_stock?: number;
    reserved_stock?: number;
    base_unit_name?: string;
    product_name?: string;
    variant_name?: string;
    sku?: string;
    session_id?: string;
    session_code?: string;
    reservation_id?: string;
    reservation_code?: string;
    pending_media?: {
      photo?: OutboxLocalMediaAttachment | null;
      signature?: OutboxLocalMediaAttachment | null;
    };
  } | null;
  conflict: StockOpnameConflictDetails | null;
  last_error: string | null;
  last_error_code: string | null;
  retry_count: number;
  next_retry_at: string | null;
  created_at: string;
  updated_at: string;
  synced_at: string | null;
}

export interface OfflineMirrorStats {
  storageEngine: OfflineStorageEngine;
  productCount: number;
  variantCount: number;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  serverOrigin: string | null;
}

// ==========================================
// Issue #22: Modul Barang Keluar (Goods Issue / Outbound Multi-Item)
// ==========================================

export type GoodsIssueType =
  | 'SALE_MANUAL'
  | 'PROJECT_DELIVERY'
  | 'INTERNAL_USE'
  | 'SAMPLE_PROMO';

export type GoodsIssueStatus = 'COMPLETED' | 'VOIDED';

export interface GoodsIssueSummaryStats {
  today_count: number;
  today_sale_count: number;
  today_qty_base: number;
  week_count: number;
  total_completed: number;
  voided_count: number;
}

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
}

export interface GoodsIssueDetailPayload {
  id: string;
  issue_code: string;
  issue_type: GoodsIssueType;
  status: GoodsIssueStatus;
  recipient_name: string | null;
  manual_invoice_no: string | null;
  vehicle_plate: string | null;
  driver_name: string | null;
  notes: string | null;
  photo_url: string | null;
  signature_url: string | null;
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

export interface GoodsIssueListFilters {
  status?: 'ALL' | GoodsIssueStatus;
  issueType?: 'ALL' | GoodsIssueType;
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

// Issue #23: Pusat Stok Kosong/Kritis & Analisa Kecepatan Habis Produk
export type StockAlertSeverity = 'OUT_OF_STOCK' | 'RESERVED_DEPLETED' | 'LOW_STOCK';

export type MovementClass =
  | 'FAST_MOVING'
  | 'MEDIUM_MOVING'
  | 'SLOW_MOVING'
  | 'DEAD_STOCK'
  | 'NO_STOCK_NO_HISTORY';

export interface RestockSupplierSalesContact {
  id: string;
  name: string;
  email: string | null;
  is_active: boolean;
  phones: SalesPhoneItem[];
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

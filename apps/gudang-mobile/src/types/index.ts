import type { Permission, UserRole } from '@sahabat/shared/rbac';
import type {
  GoodsReceiptDetailPayload as SharedGoodsReceiptDetailPayload,
  GoodsReceiptItemRecord as SharedGoodsReceiptItemRecord,
  ManualStockActionType,
  SalesPhoneItem,
  SiteVariantStock,
  StockActionType,
  StockAdjustmentMode,
  StockOpnameItem as SharedStockOpnameItem,
  StockOpnameSessionDetail as SharedStockOpnameSessionDetail,
  SystemVersionPayload,
  WarehousePickupTicket,
  WarehousePickupTicketStatus,
} from '@sahabat/shared/types';

export type {
  Permission,
  UserRole,
  SystemVersionPayload,
  StockAdjustmentMode,
  ManualStockActionType,
  StockActionType,
  SalesPhoneItem,
};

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
  site_stocks?: SiteVariantStock[];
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
    site_stocks?: SiteVariantStock[];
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
  qty_active_coupons_base?: number | string;
  available_for_coupon_base?: number | string;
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
  site_id?: string | null;
  site_code?: string | null;
  site_name?: string | null;
  site_type?: 'MAIN_STORE' | 'WAREHOUSE' | null;
  active_coupons_count?: number;
  total_active_coupons_base?: number | string;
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
  site_stocks?: SiteVariantStock[];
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
// Issue #14: Core Warehouse Operations Types (shared action types imported above)

export interface AdjustStockRequest {
  variant_id: string;
  site_id?: string;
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
  site_id?: string;
  site_code?: string;
  site_name?: string;
  site_previous_stock?: number;
  site_current_stock?: number;
  site_reserved_stock?: number;
  site_soft_hold_stock?: number;
  site_available_stock?: number;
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
  site_id?: string | null;
  site_code?: string | null;
  site_name?: string | null;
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
  siteId?: string;
  type?: StockActionType | 'ALL';
  search?: string;
  limit?: number;
  offset?: number;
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
  siteId?: string;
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

export type {
  GoodsReceiptStatus,
  GoodsReceiptSummaryStats,
  GoodsReceiptEventItemRecord,
  GoodsReceiptEventRecord,
  GoodsReceiptListFilters,
  CreateGoodsReceiptItemInput,
  CreateGoodsReceiptRequest,
  ReceiveGoodsReceiptItemInput,
  ReceiveGoodsReceiptRequest,
  AddGoodsReceiptItemRequest,
  StockOpnameStatus,
  StockOpnameScopeType,
  OpnameApprovalConfig,
  StockOpnameCountBreakdownItem,
  StockOpnameDashboardSummary,
  StockOpnameSessionSummary,
  StockOpnameListFilters,
  StockOpnameListResponse,
} from '@sahabat/shared/types';
import type {
  OpnameApprovalConfig,
  StockOpnameCountBreakdownItem,
  StockOpnameScopeType,
  StockOpnameSessionSummary,
} from '@sahabat/shared/types';

export type GoodsReceiptItemRecord = SharedGoodsReceiptItemRecord<VariantUnitItem>;
export type GoodsReceiptDetailPayload = SharedGoodsReceiptDetailPayload<
  VariantUnitItem,
  SupplierSalesItem
>;

export interface GoodsReceiptListResponse {
  total: number;
  items: GoodsReceiptDetailPayload[];
}

export type StockOpnameItem = SharedStockOpnameItem<VariantUnitItem>;
export type StockOpnameSessionDetail = SharedStockOpnameSessionDetail<VariantUnitItem>;

export interface CreateStockOpnameSessionRequest {
  title?: string;
  site_id?: string;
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
  stock_at_count?: number;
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

export interface QuickOpnameResponse {
  session: StockOpnameSessionSummary;
  item: StockOpnameItem;
  commit_status: 'PENDING' | 'COMMITTED' | 'CONFLICT';
  rebased_new_stock: number | null;
  live_drift_since_count: number | null;
  verified_now: boolean;
  requires_approval: boolean;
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
  site_id?: string;
  site_code?: string;
  site_name?: string;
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
  | 'QUICK_OPNAME'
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

// Issue #22 & #23 shared DTOs re-exported from @sahabat/shared/types
export type {
  GoodsIssueType,
  GoodsIssueStatus,
  GoodsIssueSummaryStats,
  GoodsIssueItemRecord,
  GoodsIssueDetailPayload,
  GoodsIssueListFilters,
  GoodsIssueListResponse,
  CreateGoodsIssueRequest,
  StockAlertSeverity,
  MovementClass,
  RestockSupplierSalesContact,
  StockAlertItem,
  SupplierRestockGroup,
  StockAlertsResponse,
  DailyStockFlowPoint,
  VariantVelocityItem,
  VariantVelocityDetailResponse,
  StorageSiteType,
  StorageSite,
  StorageSiteListFilters,
  SiteVariantStock,
  CreateStorageSiteRequest,
  UpdateStorageSiteRequest,
  StockTransferStatus,
  StockTransferItem,
  StockTransfer,
  StockTransferSummary,
  StockTransferListFilters,
  StockTransferListResponse,
  CreateStockTransferItemRequest,
  CreateStockTransferRequest,
  WarehousePickupTicketStatus,
  WarehousePickupTicketItem,
  WarehousePickupHandoverItem,
  WarehousePickupHandover,
  WarehousePickupTicket,
  CompletePickupTicketRequest,
  HandoverPickupTicketItemInput,
  HandoverPickupTicketRequest,
  ReservationPickupCouponStatus,
  ReservationPickupCouponConfig,
  ReservationPickupCouponItem,
  ReservationPickupCoupon,
  ReservationPickupCouponSiteSummary,
  ReservationPickupCouponSummary,
  ReservationPickupCouponListFilters,
  ReservationPickupCouponListResponse,
  RedeemReservationPickupCouponItemInput,
  RedeemReservationPickupCouponRequest,
  CancelReservationPickupCouponRequest,
} from '@sahabat/shared/types';

export interface PickupTicketListFilters {
  status?: 'ALL' | WarehousePickupTicketStatus | string;
  siteId?: string;
  orderId?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export interface PickupTicketListResponse {
  data: WarehousePickupTicket[];
  total: number;
  page: number;
  limit: number;
}

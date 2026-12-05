export interface Category {
  id: string;
  name: string;
  parent_id: string | null;
  parent_name?: string | null;
  description: string | null;
  created_at: string;
  updated_at: string;
  children?: Category[];
}

export interface Brand {
  id: string;
  name: string;
  name_key: string;
  created_at: string;
  updated_at: string;
  product_count?: number;
}

export interface UnitMaster {
  id: string;
  name: string;
  name_key: string;
  description?: string | null;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface SalesPhone {
  number: string;
  label?: string; // e.g. "WhatsApp", "HP Utama", "Telepon Kantor", "HP Pribadi"
  is_primary?: boolean;
}

export interface SupplierSales {
  id: string;
  supplier_id: string;
  name: string;
  email?: string | null;
  is_active: boolean;
  phones: SalesPhone[];
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export type InvoicePaymentStatus = 'UNPAID' | 'PARTIAL' | 'PAID' | 'OVERDUE';

export interface SupplierInvoice {
  id: string;
  supplier_id: string;
  invoice_number: string;
  purchase_order_no: string | null;
  invoice_date: string;
  due_date: string;
  total_amount: number | null;
  paid_amount: number | null;
  remaining_amount: number | null;
  status: InvoicePaymentStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
  days_until_due?: number;
  days_overdue?: number;
  is_overdue?: boolean;
  is_due_soon?: boolean;
}

export interface SupplierInvoiceSummary {
  total_invoices: number;
  unpaid_count: number;
  partial_count: number;
  paid_count: number;
  overdue_count: number;
  due_soon_count: number;
  total_invoice_amount: number | null;
  total_paid_amount: number | null;
  total_debt_amount: number | null;
}

export interface Supplier {
  id: string;
  name: string;
  code: string | null;
  contact_person: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  product_count?: number;
  active_product_count?: number;
  sales?: SupplierSales[];
  sales_count?: number;
  active_sales_count?: number;
  invoice_summary?: {
    total_invoices: number;
    unpaid_count: number;
    overdue_count: number;
    due_soon_count: number;
    total_debt_amount: number | null;
  };
}

export interface VariantUnit {
  id: string;
  unit_name: string;
  conversion_factor: number | string;
  is_base_unit: boolean;
  buy_price: number | string | null;
  sell_price: number | string;
  wholesale_price?: number | string | null;
}

export interface ProductVariant {
  id: string;
  variant_name: string;
  sku: string;
  barcode?: string | null;
  current_stock: number | string;
  reserved_stock?: number | string;
  available_stock?: number | string;
  min_stock: number | string;
  is_active?: boolean;
  attributes?: Record<string, string>;
  units: VariantUnit[];
}

export type ProductSearchMode = 'hybrid' | 'keyword' | 'semantic';
export type ProductMatchType = 'exact' | 'hybrid' | 'semantic' | 'keyword';

export interface EmbeddingStatusResponse {
  status: 'ready' | 'initializing' | 'downloading' | 'error';
  model_status: 'ready' | 'initializing' | 'downloading' | 'error';
  indexed_products: number;
  total_products: number;
  dimensions: number;
  model_name: string;
  cache_size: number;
  last_reindex_at: string | null;
  passage_version?: number;
  needs_reindex?: boolean;
  reranker_enabled?: boolean;
  reranker_status?: 'disabled' | 'initializing' | 'downloading' | 'ready' | 'error';
  reranker_model?: string | null;
  error?: string | null;
}

export interface ReindexEmbeddingsResponse {
  total: number;
  indexed: number;
  skipped: number;
  errors: number;
}

export interface Product {
  id: string;
  name: string;
  sku: string;
  barcode?: string | null;
  category_id?: string | null;
  category_name?: string | null;
  brand?: string | null;
  supplier_id?: string | null;
  supplier_name?: string | null;
  supplier_code?: string | null;
  description?: string | null;
  weight?: number | null;
  length?: number | null;
  width?: number | null;
  height?: number | null;
  material?: string | null;
  specifications?: string | null;
  min_stock_alert: number | string;
  is_active: boolean;
  has_variants: boolean;
  variant_options?: string[];
  total_stock: number | string;
  total_reserved_stock?: number | string;
  total_available_stock?: number | string;
  variant_count: number;
  has_low_stock?: boolean;
  has_out_of_stock?: boolean;
  variants: ProductVariant[];
  created_at: string;
  updated_at: string;
  // Metadata Pencarian Semantik & Hybrid
  match_type?: ProductMatchType;
  similarity_score?: number;
  rrf_score?: number;
  rerank_score?: number;
  matched_terms?: string[];
}

export interface StockMovement {
  id: string;
  product_id: string;
  variant_id: string;
  product_name: string;
  variant_name: string;
  variant_sku: string;
  movement_type: string;
  previous_stock: number | string;
  quantity_change: number | string;
  current_stock: number | string;
  reference_no: string | null;
  notes: string | null;
  user_id?: string | null;
  created_by: string;
  created_by_username?: string | null;
  created_by_role?: UserRole | null;
  created_at: string;
}

export interface DashboardSummary {
  total_products: number;
  total_variants: number;
  total_categories: number;
  total_brands?: number;
  total_suppliers?: number;
  total_sales?: number;
  active_sales?: number;
  low_stock_count: number;
  out_of_stock_count: number;
  recent_movements: StockMovement[];
  low_stock_items: Array<{
    variant_id: string;
    variant_name: string;
    sku: string;
    current_stock: number | string;
    min_stock: number | string;
    product_id: string;
    product_name: string;
    category_name?: string;
  }>;
  price_alerts_count?: number;
  critical_margin_count?: number;
  recent_price_changes?: PriceHistoryEntry[];
}

export type UserRole = 'owner' | 'admin' | 'gudang' | 'kasir' | string;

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
  | 'data:export';

export interface RoleDefinition {
  id: string;
  code: string;
  name: string;
  short_name: string;
  description?: string | null;
  badge_color: string;
  hierarchy_level: number;
  is_system: boolean;
  permissions: Permission[];
  user_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface PermissionCatalogItem {
  id?: string;
  code: Permission;
  name?: string;
  label: string;
  description?: string;
  module?: string;
  category?: string;
}

export interface PermissionGroup {
  id?: string;
  module?: string;
  category?: string;
  label: string;
  description?: string;
  permissions: PermissionCatalogItem[];
}

export interface AuthUser {
  id: string;
  username: string;
  email: string | null;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at?: string;
}

export interface AuthSessionPayload {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
  user: AuthUser;
  permissions: Permission[];
}

export interface AuthMePayload {
  user: AuthUser;
  permissions: Permission[];
}

export interface UsersSummaryMetrics {
  total: number;
  active: number;
  inactive: number;
  by_role: Record<string, number>;
}

export interface PaginatedUsersResponse {
  items: AuthUser[];
  total: number;
  page: number;
  limit: number;
  total_pages: number;
  summary: UsersSummaryMetrics;
}

export interface ReservationItem {
  id: string;
  reservation_id: string;
  product_id: string;
  variant_id: string;
  product_name: string;
  variant_name: string;
  sku: string;
  unit_name: string;
  conversion_factor: number;
  qty_ordered_unit: number;
  qty_reserved_base: number;
  qty_picked_up_base: number;
  qty_remaining_base: number;
  base_unit_name?: string;
}

export interface ReservationPickupItem {
  item_id: string;
  product_id?: string;
  product_name?: string;
  variant_id?: string;
  variant_name?: string;
  unit_name?: string;
  base_unit_name?: string;
  qty_picked_up_base: number;
  remaining_base_after?: number;
  /** @deprecated Legacy fallback untuk data historis lama */
  qty_picked_up?: number;
  [key: string]: any;
}

export interface ReservationPickup {
  id: string;
  reservation_id: string;
  receiver_name: string;
  vehicle_plate?: string | null;
  notes?: string | null;
  handed_by: string;
  user_id?: string | null;
  handed_by_username?: string | null;
  photo_url?: string | null;
  signature_url?: string | null;
  items: ReservationPickupItem[];
  picked_up_at: string;
}

export interface StockReservation {
  id: string;
  reservation_code: string;
  invoice_no?: string | null;
  customer_name: string;
  customer_phone?: string | null;
  customer_address?: string | null;
  status: 'PENDING' | 'PARTIAL' | 'COMPLETED' | 'CANCELLED' | 'CLOSED_PARTIAL';
  pickup_deadline: string;
  notes?: string | null;
  created_by: string;
  completed_at?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  settlement_type?: 'REFUND' | 'EXCHANGE' | 'DEPOSIT' | 'OTHER' | null;
  settlement_notes?: string | null;
  closed_at?: string | null;
  created_at: string;
  updated_at: string;
  items: ReservationItem[];
  pickups?: ReservationPickup[];
  is_overdue?: boolean;
  is_due_soon?: boolean;
  days_remaining?: number;
  days_overdue?: number;
  total_items_count?: number;
}

export interface ReservationAlertSummary {
  total_active: number;
  overdue_count: number;
  due_soon_count: number;
  total_items_held: number;
}

export type ImportEntityType = 'products' | 'suppliers' | 'categories' | 'brands';
export type ImportFileFormat = 'xlsx' | 'csv';
export type ImportDuplicateMode = 'skip' | 'upsert';
export type ImportRowStatus = 'valid' | 'warning' | 'error';
export type ImportRowAction = 'create' | 'update' | 'skip' | 'invalid';

export interface ImportCellIssue {
  severity: 'error' | 'warning';
  field?: string;
  code?: string;
  message: string;
}

export interface ImportAutoCreateDependencies {
  categories: string[];
  brands: string[];
  units: string[];
}

export interface ImportPreviewSummary {
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  warning_rows: number;
  to_create: number;
  to_update: number;
  to_skip: number;
  auto_create_dependencies?: ImportAutoCreateDependencies;
}

export interface ImportPreviewRow {
  row_number: number;
  status: ImportRowStatus;
  action: ImportRowAction;
  identifier?: string | null;
  label?: string | null;
  raw: Record<string, string | number | boolean | null>;
  normalized?: Record<string, unknown>;
  messages: ImportCellIssue[];
}

export interface ImportPreviewResult {
  entity: ImportEntityType;
  file_name: string;
  file_format: ImportFileFormat;
  mode: ImportDuplicateMode;
  file_hash?: string;
  summary: ImportPreviewSummary;
  columns: string[];
  rows: ImportPreviewRow[];
  truncated?: boolean;
}

export interface ImportCommitErrorItem {
  row_number: number;
  identifier?: string | null;
  field?: string;
  message: string;
}

export interface ImportCommitSummary {
  total_rows: number;
  processed_rows: number;
  created_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  auto_created?: {
    categories: number;
    brands: number;
    units: number;
  };
}

export interface ImportCommitResult {
  entity: ImportEntityType;
  mode: ImportDuplicateMode;
  committed: boolean;
  summary: ImportCommitSummary;
  errors: ImportCommitErrorItem[];
}

export type ExportEntityType =
  | 'products'
  | 'suppliers'
  | 'categories'
  | 'brands'
  | 'units'
  | 'supplier_invoices'
  | 'stock_movements'
  | 'reservations'
  | 'price_history';

export type ExportFileFormat = 'xlsx' | 'csv' | 'json';

export interface TableRecordCount {
  tableName: string;
  displayName: string;
  count: number;
  description: string;
}

export interface ExportStatsResponse {
  tables: TableRecordCount[];
  databaseSize: string;
  generatedAt: string;
  postgresVersion: string;
}

export interface RestoreDatabaseResult {
  success: boolean;
  message: string;
  tablesRestored: number;
  recordsRestored: number;
  executedAt: string;
}

export interface MoveVariantsPayload {
  variant_ids: string[];
  target_product_id: string;
  rename_map?: Record<string, string>;
  sku_map?: Record<string, string>;
  source_empty_action?: 'delete' | 'deactivate' | 'keep';
  notes?: string;
}

export interface MergeProductPayload {
  target_product_id: string;
  rename_map?: Record<string, string>;
  sku_map?: Record<string, string>;
  source_empty_action?: 'delete' | 'deactivate';
  notes?: string;
}

export interface PromoteVariantPayload {
  new_product_name: string;
  new_product_sku?: string;
  category_id?: string | null;
  brand_id?: string | null;
  brand?: string;
  supplier_id?: string | null;
  description?: string;
  min_stock_alert?: number;
  new_variant_name?: string;
  source_empty_action?: 'delete' | 'deactivate' | 'keep';
  notes?: string;
}

export interface RestructureResult {
  success: boolean;
  moved_count?: number;
  target_product_id?: string;
  target_product_name?: string;
  new_product_id?: string;
  new_product_name?: string;
  variant_id?: string;
  message: string;
}

export interface BulkMergeProductsPayload {
  source_product_ids: string[];
  target_mode: 'existing' | 'new';
  target_product_id?: string;
  target_product_name?: string;
  target_standard_variant_name?: string;
  new_product_name?: string;
  new_product_sku?: string;
  category_id?: string | null;
  brand_id?: string | null;
  brand?: string;
  supplier_id?: string | null;
  description?: string;
  min_stock_alert?: number;
  rename_map?: Record<string, string>;
  sku_map?: Record<string, string>;
  source_empty_action?: 'delete' | 'deactivate';
  notes?: string;
}

export interface BulkMergeResult {
  success: boolean;
  target_product_id: string;
  target_product_name: string;
  target_variant_count?: number;
  moved_variants_count: number;
  merged_source_count: number;
  deleted_source_product_ids: string[];
  updated_source_product_ids: string[];
  message: string;
}

export interface SimilarProductGroup {
  id: string;
  commonPrefix: string;
  categoryName?: string;
  brandName?: string;
  products: Product[];
  totalStock: number;
}

export type PriceChangeSource =
  | 'INITIAL_PRICE'
  | 'MANUAL_EDIT'
  | 'PURCHASE_RESTOCK'
  | 'BULK_UPDATE'
  | 'EXCEL_IMPORT'
  | 'SYSTEM_RESTRUCTURE';

export type PriceChangeDirection = 'UP' | 'DOWN' | 'UNCHANGED';

export interface PriceHistoryEntry {
  id: string;
  product_id: string;
  variant_id: string;
  variant_unit_id: string | null;
  unit_name: string;
  supplier_id: string | null;
  old_buy_price: number | null;
  new_buy_price: number | null;
  buy_price_diff: number | null;
  buy_price_percent_change: number | null;
  old_sell_price: number;
  new_sell_price: number;
  sell_price_diff: number;
  sell_price_percent_change: number;
  old_wholesale_price: number | null;
  new_wholesale_price: number | null;
  wholesale_price_diff: number | null;
  wholesale_price_percent_change: number | null;
  gross_margin_before: number | null;
  gross_margin_after: number | null;
  markup_before: number | null;
  markup_after: number | null;
  discount_pct?: number | null;
  discount_tiers?: number[];
  discount_amount?: number | null;
  tax_pct?: number | null;
  tax_amount?: number | null;
  additional_costs?: Array<{ name: string; amount: number }>;
  total_additional_cost?: number | null;
  change_direction: PriceChangeDirection;
  changed_fields: string[];
  change_source: PriceChangeSource;
  batch_id: string | null;
  reference_no: string | null;
  reason: string | null;
  user_id: string | null;
  created_by: string | null;
  created_by_username?: string | null;
  created_by_fullname?: string | null;
  created_by_role?: UserRole | null;
  created_at: string;
  product_name?: string;
  variant_name?: string;
  sku?: string;
  category_name?: string;
  supplier_name?: string;
}

export interface PriceTrendPoint {
  date: string;
  sell_price: number;
  buy_price: number | null;
  wholesale_price: number | null;
  gross_margin: number | null;
  markup: number | null;
  unit_name: string;
  reason?: string | null;
  change_source?: string;
  created_by?: string | null;
}

export interface VariantUnitPriceSummary {
  unit_id: string;
  unit_name: string;
  conversion_factor: number;
  is_base_unit: boolean;
  current_buy_price: number | null;
  current_sell_price: number;
  current_wholesale_price: number | null;
  current_gross_margin: number | null;
  current_markup: number | null;
  min_sell_price: number;
  max_sell_price: number;
  avg_sell_price: number;
  all_time_sell_diff: number;
  all_time_sell_percent_change: number;
  history_count: number;
  last_changed_at: string | null;
  last_changed_by: string | null;
  last_reason: string | null;
}

export interface VariantPriceAnalytics {
  variant: {
    id: string;
    variant_name: string;
    sku: string;
    barcode: string | null;
    product_id: string;
    product_name: string;
    category_name: string | null;
    supplier_name: string | null;
  };
  units_summary: VariantUnitPriceSummary[];
  time_series: PriceTrendPoint[];
  total_changes: number;
}

export interface ProductMarginTrendPoint {
  date: string;
  avg_sell_price: number;
  avg_buy_price: number | null;
  avg_margin: number | null;
  min_margin: number | null;
  max_margin: number | null;
  variants_count: number;
  changed_count: number;
  changed_variants: string[];
}

export interface ProductPriceAnalytics {
  product: {
    id: string;
    name: string;
    sku: string;
    category_name: string | null;
    supplier_name: string | null;
  };
  summary?: {
    total_variants: number;
    avg_gross_margin_pct: number | null;
    critical_alerts_count: number;
    warning_alerts_count: number;
    margin_threshold_pct: number;
  };
  variants_summary: Array<{
    variant_id: string;
    variant_name: string;
    sku: string;
    units: VariantUnitPriceSummary[];
  }>;
  time_series: PriceTrendPoint[];
  margin_time_series?: ProductMarginTrendPoint[];
  total_changes: number;
}

export interface MarginAlertItem {
  unit_id?: string;
  variant_id: string;
  variant_name: string;
  product_id: string;
  product_name: string;
  sku: string;
  variant_sku?: string;
  unit_name: string;
  buy_price: number | null;
  sell_price: number;
  wholesale_price?: number | null;
  gross_margin?: number | null;
  gross_margin_pct?: number | null;
  markup?: number | null;
  markup_pct?: number | null;
  alert_level?: 'CRITICAL' | 'WARNING';
  status: 'LOSS' | 'CRITICAL' | 'WARNING';
  category_name?: string | null;
  supplier_name?: string | null;
  current_stock?: number;
}

export interface PriceOverviewAnalytics {
  margin_threshold: number;
  margin_threshold_pct?: number;
  margin_alerts: MarginAlertItem[];
  top_increases: Array<{
    id?: string;
    variant_id: string;
    variant_name: string;
    product_id: string;
    product_name: string;
    sku: string;
    variant_sku?: string;
    unit_name: string;
    old_sell_price: number;
    new_sell_price: number;
    sell_price_diff: number;
    sell_price_change_pct?: number;
    sell_price_percent_change: number;
    gross_margin_before?: number | null;
    gross_margin_after?: number | null;
    created_at: string;
    date?: string;
  }>;
  supplier_inflation: Array<{
    supplier_id: string | null;
    supplier_name: string;
    change_count: number;
    increase_count?: number;
    avg_buy_percent_change: number;
    avg_increase_pct?: number;
    last_changed_at?: string;
  }>;
  category_inflation: Array<{
    category_id: string | null;
    category_name: string;
    change_count: number;
    sell_increase_count?: number;
    avg_sell_percent_change: number;
    avg_sell_increase_pct?: number;
    last_changed_at?: string;
  }>;
  summary: {
    total_price_changes_30d: number;
    price_increases_30d: number;
    price_decreases_30d: number;
    critical_margin_count: number;
    loss_making_count: number;
  };
}

export interface BulkPriceUpdatePayload {
  scope: 'ALL' | 'CATEGORY' | 'BRAND' | 'SUPPLIER' | 'PRODUCTS';
  category_id?: string;
  brand_id?: string;
  supplier_id?: string;
  product_ids?: string[];
  variant_ids?: string[];
  target_field: 'sell_price' | 'buy_price' | 'wholesale_price';
  target_units?: 'BASE_ONLY' | 'ALL_UNITS';
  adjustment_mode: 'PERCENT' | 'FIXED_AMOUNT' | 'SET_VALUE';
  value: number;
  rounding?: 'NONE' | 'FIVE_HUNDRED' | 'THOUSAND' | 'FIVE_THOUSAND';
  auto_maintain_margin?: boolean;
  manual_sell_adjustment_mode?: 'PERCENT' | 'FIXED_AMOUNT' | 'SET_VALUE';
  manual_sell_value?: number;
  discount_type?: 'PERCENT' | 'AMOUNT';
  discount_pct?: number;
  discount_tiers?: number[];
  discount_amount?: number;
  tax_type?: 'PERCENT' | 'AMOUNT';
  tax_pct?: number;
  tax_amount?: number;
  additional_costs?: Array<{ name: string; amount: number }>;
  total_additional_cost?: number;
  reason: string;
  reference_no?: string;
}

export interface BulkPricePreviewItem {
  product_id: string;
  product_name: string;
  variant_id: string;
  variant_name: string;
  unit_id: string;
  unit_name: string;
  conversion_factor?: number;
  is_base_unit?: boolean;
  current_buy_price: number;
  next_buy_price: number;
  current_sell_price: number;
  next_sell_price: number;
  current_wholesale_price: number | null;
  next_wholesale_price: number | null;
  current_margin: number | null;
  next_margin: number | null;
  discount_pct?: number;
  discount_tiers?: number[];
  discount_amount?: number;
  tax_pct?: number;
  tax_amount?: number;
  additional_costs?: Array<{ name: string; amount: number }>;
  total_additional_cost?: number;
  warning: string | null;
}

export interface BulkPricePreviewResponse {
  total_units_affected: number;
  items: BulkPricePreviewItem[];
  summary: {
    avg_margin_before: number;
    avg_margin_after: number;
    potential_losses_count: number;
  };
}

export interface PriceUpdateOnRestock {
  unit_id: string;
  new_buy_price?: number;
  new_sell_price?: number;
  new_wholesale_price?: number | null;
  reason?: string;
  reference_no?: string;
}

// Issue #22: Modul Barang Keluar (Goods Issue / Outbound Multi-Item)
export type GoodsIssueType =
  | 'SALE_MANUAL'
  | 'PROJECT_DELIVERY'
  | 'INTERNAL_USE'
  | 'SAMPLE_PROMO';

export type GoodsIssueStatus = 'COMPLETED' | 'VOIDED';

export interface GoodsIssueSummary {
  today_count: number;
  today_sale_count: number;
  today_qty_base: number;
  week_count: number;
  total_completed: number;
  voided_count: number;
}

export interface GoodsIssueItem {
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

export interface GoodsIssueDetail {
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
  items: GoodsIssueItem[];
}

export interface CreateGoodsIssuePayload {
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

// ============================================================
// Inventory Analytics: Pusat Stok Kosong/Kritis & Stock Velocity (Issue #23)
// ============================================================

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
// Goods Receipts (Monitoring Barang Masuk per Nota/Truk — Issue #24 / #15)
// ============================================================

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
  units?: VariantUnit[];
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

export interface GoodsReceiptDetail {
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
  active_sales?: SupplierSales[];
}

export interface GoodsReceiptListResponse {
  total: number;
  items: GoodsReceiptDetail[];
}

// ============================================================
// Stock Opname & Approval (Issue #24 / #16)
// ============================================================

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
  units: VariantUnit[];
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

export interface StockOpnameListResponse {
  items: StockOpnameSessionSummary[];
  total: number;
  limit: number;
  offset: number;
}





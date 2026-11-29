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
  items: ReservationItemDetail[] | null;
  pickups: Array<{
    id: string;
    receiver_name: string;
    vehicle_plate: string | null;
    notes: string | null;
    handed_by: string | null;
    picked_up_at: string;
    items: any[];
  }> | null;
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
  limit?: number;
  offset?: number;
}

import type { Permission, UserRole } from '@sahabat/shared/rbac';
import type {
  ConfirmServiceOrderRequest,
  CreateServiceOrderItemInput,
  CreateServiceOrderRequest,
  ServiceOrder,
  ServiceOrderConfig,
  ServiceOrderFulfillmentMode,
  ServiceOrderItem,
  ServiceOrderListFilters,
  ServiceOrderListResponse,
  ServiceOrderStatus,
  SiteVariantStock,
  StockTransfer,
  StockTransferItem,
  StockTransferListFilters,
  StockTransferListResponse,
  StockTransferStatus,
  StorageSite,
  StorageSiteType,
  UpdateServiceOrderRequest,
  WarehousePickupTicket,
} from '@sahabat/shared/types';

export type {
  Permission,
  UserRole,
  StorageSite,
  StorageSiteType,
  SiteVariantStock,
  ServiceOrder,
  ServiceOrderItem,
  ServiceOrderStatus,
  ServiceOrderConfig,
  ServiceOrderFulfillmentMode,
  ServiceOrderListFilters,
  ServiceOrderListResponse,
  CreateServiceOrderRequest,
  CreateServiceOrderItemInput,
  UpdateServiceOrderRequest,
  ConfirmServiceOrderRequest,
  WarehousePickupTicket,
  StockTransfer,
  StockTransferItem,
  StockTransferStatus,
  StockTransferListFilters,
  StockTransferListResponse,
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

export interface ShiftOperatorItem {
  id: string;
  username: string;
  full_name: string;
  role: UserRole;
}

export interface ShiftPinStatusPayload {
  has_pin: boolean;
  updated_at: string | null;
}

export interface CatalogVariantUnit {
  id: string;
  variant_id?: string;
  unit_name: string;
  conversion_factor: number;
  is_base_unit: boolean;
  sell_price: number;
  wholesale_price: number | null;
}

export interface CatalogVariant {
  id: string;
  variant_name: string;
  sku: string;
  barcode: string | null;
  current_stock: number;
  reserved_stock: number;
  available_stock: number;
  min_stock: number;
  is_active: boolean;
  attributes?: Record<string, string>;
  site_stocks?: SiteVariantStock[];
  units: CatalogVariantUnit[];
}

export interface CatalogProduct {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  category_id: string | null;
  category_name: string | null;
  brand: string | null;
  has_variants: boolean;
  is_active: boolean;
  weight?: number | string | null;
  length?: number | string | null;
  width?: number | string | null;
  height?: number | string | null;
  variants: CatalogVariant[];
}

export interface ProductListFilters {
  search?: string;
  mode?: 'hybrid' | 'keyword' | 'semantic';
  categoryId?: string;
  saleStatus?: 'all' | 'active' | 'inactive';
  limit?: number;
  offset?: number;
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
  matched_variant: CatalogVariant | null;
  product: CatalogProduct;
  matches: BarcodeLookupMatch[];
}

export interface OrderCartLine {
  key: string;
  productId: string;
  productName: string;
  variantId: string;
  variantName: string;
  sku: string;
  baseUnitName: string;
  units: CatalogVariantUnit[];
  unitName: string;
  conversionFactor: number;
  sellPrice: number;
  wholesalePrice: number | null;
  qtyUnit: number;
  fulfillmentSiteId: string;
  notes?: string;
}

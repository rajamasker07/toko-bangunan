import type { Permission, UserRole } from '@sahabat/shared/rbac';
import type {
  WarehouseAllocationItem,
  CartSoftHold,
  CartSoftHoldMutationResponse,
  ClearCartSoftHoldsRequest,
  ConfirmServiceOrderRequest,
  CreateServiceOrderItemInput,
  CreateServiceOrderRequest,
  IssueReservationPickupCouponRequest,
  ItemAllocationResult,
  CancelReservationPickupCouponRequest,
  ReleaseCartSoftHoldRequest,
  ReleaseCartSoftHoldResponse,
  ReservationPickupCoupon,
  ReservationPickupCouponItem,
  ReservationPickupCouponListFilters,
  ReservationPickupCouponListResponse,
  ReservationPickupCouponStatus,
  ReserveCartSoftHoldRequest,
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
  UpdateCartSoftHoldQtyRequest,
  UpdateServiceOrderRequest,
  WarehousePickupTicket,
} from '@sahabat/shared/types';

export type {
  Permission,
  UserRole,
  WarehouseAllocationItem,
  ItemAllocationResult,
  CartSoftHold,
  ReserveCartSoftHoldRequest,
  UpdateCartSoftHoldQtyRequest,
  ReleaseCartSoftHoldRequest,
  ClearCartSoftHoldsRequest,
  CartSoftHoldMutationResponse,
  ReleaseCartSoftHoldResponse,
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
  ReservationPickupCoupon,
  ReservationPickupCouponItem,
  ReservationPickupCouponStatus,
  ReservationPickupCouponListFilters,
  ReservationPickupCouponListResponse,
  IssueReservationPickupCouponRequest,
  CancelReservationPickupCouponRequest,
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
  allocations?: WarehouseAllocationItem[];
  holdExpiresAt?: string | null;
  holdError?: string | null;
  notes?: string;
}

export type ReservationStatus = 'PENDING' | 'PARTIAL' | 'COMPLETED' | 'CANCELLED';

export interface CashierReservationItem {
  id: string;
  reservation_id: string;
  product_id: string;
  product_name: string;
  variant_id: string;
  variant_name: string;
  sku: string | null;
  unit_name: string;
  base_unit_name?: string | null;
  conversion_factor: number;
  qty_ordered_unit: number;
  qty_reserved_base: number;
  qty_picked_up_base: number;
  remaining_base: number;
  qty_remaining_base?: number;
  qty_active_coupons_base?: number;
  available_for_coupon_base?: number;
}

export interface CashierReservationPickup {
  id: string;
  reservation_id: string;
  receiver_name: string;
  vehicle_plate?: string | null;
  notes?: string | null;
  handed_by?: string | null;
  user_id?: string | null;
  handed_by_username?: string | null;
  picked_up_at: string;
  items?: Array<{
    item_id?: string;
    product_name?: string;
    variant_name?: string;
    qty_picked_up_base?: number;
    unit_name?: string;
  }>;
}

export interface CashierReservation {
  id: string;
  reservation_code: string;
  site_id?: string | null;
  site_code?: string | null;
  site_name?: string | null;
  site_type?: StorageSiteType | null;
  customer_name: string;
  customer_phone?: string | null;
  customer_address?: string | null;
  invoice_no?: string | null;
  status: ReservationStatus;
  pickup_deadline: string;
  notes?: string | null;
  cancel_reason?: string | null;
  created_by?: string | null;
  created_at: string;
  updated_at?: string;
  is_overdue?: boolean;
  is_due_soon?: boolean;
  days_overdue?: number;
  days_remaining?: number;
  total_items_count?: number;
  total_reserved_base?: number;
  total_picked_up_base?: number;
  active_coupons_count?: number;
  total_active_coupons_base?: number;
  items?: CashierReservationItem[];
  coupons?: ReservationPickupCoupon[] | null;
  pickups?: CashierReservationPickup[];
}

export interface ReservationAlertStats {
  total_active: number;
  overdue_count: number;
  due_soon_count: number;
  total_items_held: number;
}

export interface ReservationListFilters {
  status?: string;
  siteId?: string;
  search?: string;
  deadlineStatus?: 'all' | 'overdue' | 'due_soon' | 'on_track';
  limit?: number;
  offset?: number;
}

export interface ReservationListPayload {
  total: number;
  items: CashierReservation[];
  reservations: CashierReservation[];
}

export interface PickupReservationInput {
  receiver_name: string;
  vehicle_plate?: string;
  notes?: string;
  items: Array<{
    item_id: string;
    qty_picked_up_base: number;
  }>;
}

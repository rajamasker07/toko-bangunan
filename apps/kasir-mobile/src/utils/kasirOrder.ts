import { parseDecimal, roundQty } from '@sahabat/shared/decimal';
import type {
  WarehouseAllocationItem,
  CashierReservation,
  CashierReservationItem,
  CatalogVariantUnit,
  CreateServiceOrderItemInput,
  OrderCartLine,
  ServiceOrder,
  ServiceOrderItem,
  StorageSite,
  WarehousePickupTicket,
} from '../types';

export interface CashierOrderDraftLine {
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
  qtyUnit: number;
  fulfillmentSiteId: string;
  allocations?: WarehouseAllocationItem[];
  holdExpiresAt?: string | null;
  holdError?: string | null;
  notes?: string;
}

export interface PickupReceiptBreakdown {
  mainStoreItems: ServiceOrderItem[];
  warehouseTickets: WarehousePickupTicket[];
  totalEstimatedSell: number;
}

export function mapServiceOrderToDraftLines(order: ServiceOrder): CashierOrderDraftLine[] {
  return (order.items || []).map((item, idx) => {
    const fallbackUnit: CatalogVariantUnit = {
      id: `order-unit-${item.id || idx}`,
      variant_id: item.variant_id,
      unit_name: item.unit_name,
      conversion_factor: Math.max(0.0001, parseDecimal(item.conversion_factor, 1)),
      is_base_unit:
        !item.base_unit || item.unit_name.toLowerCase() === item.base_unit.toLowerCase(),
      sell_price: parseDecimal(item.sell_price, 0),
      wholesale_price: null,
    };

    return {
      key: `${item.variant_id}::${item.unit_name}::${item.fulfillment_site_id}::${item.id || idx}`,
      productId: item.product_id || '',
      productName: item.product_name || 'Produk',
      variantId: item.variant_id,
      variantName: item.variant_name || 'Varian',
      sku: item.sku || '-',
      baseUnitName: item.base_unit || item.unit_name || 'Pcs',
      units: [fallbackUnit],
      unitName: item.unit_name,
      conversionFactor: Math.max(0.0001, parseDecimal(item.conversion_factor, 1)),
      sellPrice: parseDecimal(item.sell_price, 0),
      qtyUnit: Math.max(0.01, roundQty(parseDecimal(item.qty_unit, 1))),
      fulfillmentSiteId: item.fulfillment_site_id,
      notes: item.notes || undefined,
    };
  });
}

export function mapCartLineToDraftLine(line: OrderCartLine): CashierOrderDraftLine {
  return {
    key: line.key,
    productId: line.productId,
    productName: line.productName,
    variantId: line.variantId,
    variantName: line.variantName,
    sku: line.sku,
    baseUnitName: line.baseUnitName,
    units: line.units,
    unitName: line.unitName,
    conversionFactor: line.conversionFactor,
    sellPrice: line.sellPrice,
    qtyUnit: line.qtyUnit,
    fulfillmentSiteId: line.fulfillmentSiteId,
    notes: line.notes,
  };
}

export function toServiceOrderItemsPayload(
  lines: readonly Pick<
    CashierOrderDraftLine,
    'variantId' | 'fulfillmentSiteId' | 'unitName' | 'conversionFactor' | 'qtyUnit' | 'notes' | 'allocations'
  >[]
): CreateServiceOrderItemInput[] {
  const result: CreateServiceOrderItemInput[] = [];
  for (const line of lines) {
    const slices = line.allocations && line.allocations.length > 0 ? line.allocations : null;
    if (slices) {
      const factor = Math.max(0.0001, parseDecimal(line.conversionFactor, 1));
      for (const slice of slices) {
        const qtyInUnit = Math.max(0.01, roundQty(slice.qty_base / factor));
        result.push({
          variant_id: line.variantId,
          fulfillment_site_id: slice.site_id,
          unit_name: line.unitName,
          qty_unit: qtyInUnit,
          notes: line.notes?.trim() || null,
        });
      }
    } else {
      result.push({
        variant_id: line.variantId,
        fulfillment_site_id: line.fulfillmentSiteId,
        unit_name: line.unitName,
        qty_unit: Math.max(0.01, roundQty(line.qtyUnit)),
        notes: line.notes?.trim() || null,
      });
    }
  }
  return result;
}

export function buildPickupReceiptBreakdown(
  order: ServiceOrder,
  sites: readonly StorageSite[] = []
): PickupReceiptBreakdown {
  const siteTypeMap = new Map(sites.map((s) => [s.id, s.site_type]));
  const items = order.items || [];
  const mainStoreItems: ServiceOrderItem[] = [];
  let totalEstimatedSell = 0;

  for (const item of items) {
    const unitSell = parseDecimal(item.sell_price, 0);
    totalEstimatedSell += Math.round(parseDecimal(item.qty_unit, 0) * unitSell);
    const resolvedType = item.fulfillment_site_type || siteTypeMap.get(item.fulfillment_site_id);
    if (resolvedType === 'MAIN_STORE') {
      mainStoreItems.push(item);
    }
  }

  return {
    mainStoreItems,
    warehouseTickets: order.pickup_tickets || [],
    totalEstimatedSell,
  };
}

export function addDaysIsoDate(days: number, baseDate: Date = new Date()): string {
  const target = new Date(baseDate.getTime());
  target.setDate(target.getDate() + days);
  const yyyy = target.getFullYear();
  const mm = String(target.getMonth() + 1).padStart(2, '0');
  const dd = String(target.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function isValidIsoDateInput(value: string): boolean {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const parsed = new Date(`${trimmed}T23:59:59`);
  return Number.isFinite(parsed.getTime());
}

export function buildKptCouponQrPayload(couponCode: string): string {
  return `udsahabat://kpt/${String(couponCode || '').trim().toUpperCase()}`;
}

export function isWarehouseReservation(
  reservation?: Pick<CashierReservation, 'site_type'> | null
): boolean {
  return reservation?.site_type === 'WAREHOUSE';
}

export function getItemAvailableForCouponBase(
  item: Pick<
    CashierReservationItem,
    'remaining_base' | 'qty_active_coupons_base' | 'available_for_coupon_base'
  >
): number {
  if (
    typeof item.available_for_coupon_base === 'number' &&
    Number.isFinite(item.available_for_coupon_base)
  ) {
    return Math.max(0, roundQty(item.available_for_coupon_base));
  }
  const remaining = Math.max(0, roundQty(Number(item.remaining_base ?? 0)));
  const activeCoupons = Math.max(0, roundQty(Number(item.qty_active_coupons_base ?? 0)));
  return Math.max(0, roundQty(remaining - activeCoupons));
}

export interface ReservationCouponAvailability {
  totalRemainingBase: number;
  totalActiveCouponsBase: number;
  totalAvailableForCouponBase: number;
  canIssueCoupon: boolean;
}

export function getReservationCouponAvailability(
  reservation?: Pick<CashierReservation, 'items'> | null
): ReservationCouponAvailability {
  let totalRemainingBase = 0;
  let totalActiveCouponsBase = 0;
  let totalAvailableForCouponBase = 0;

  for (const item of reservation?.items || []) {
    totalRemainingBase = roundQty(
      totalRemainingBase + Math.max(0, roundQty(Number(item.remaining_base ?? 0)))
    );
    totalActiveCouponsBase = roundQty(
      totalActiveCouponsBase + Math.max(0, roundQty(Number(item.qty_active_coupons_base ?? 0)))
    );
    totalAvailableForCouponBase = roundQty(
      totalAvailableForCouponBase + getItemAvailableForCouponBase(item)
    );
  }

  return {
    totalRemainingBase,
    totalActiveCouponsBase,
    totalAvailableForCouponBase,
    canIssueCoupon: totalAvailableForCouponBase > 0,
  };
}

export function hasIncompletePickupTickets(
  order?: Pick<ServiceOrder, 'pickup_tickets'> | null
): boolean {
  const tickets = order?.pickup_tickets;
  if (!Array.isArray(tickets) || tickets.length === 0) return false;
  return tickets.some(
    (t) => t.status === 'PENDING_PICKUP' || t.status === 'PARTIAL_PICKUP'
  );
}

export function getPickupTicketStatusLabel(status: WarehousePickupTicket['status']): string {
  switch (status) {
    case 'PENDING_PICKUP':
      return 'MENUNGGU PENGAMBILAN';
    case 'PARTIAL_PICKUP':
      return 'AMBIL SEBAGIAN';
    case 'COMPLETED':
      return 'SELESAI';
    case 'CANCELLED':
      return 'DIBATALKAN';
    default:
      return status;
  }
}

export function getOrderDisplayStatusMeta(
  order: Pick<ServiceOrder, 'status' | 'pickup_tickets'>
): { label: string; bg: string; text: string } {
  switch (order.status) {
    case 'WAITING_CASHIER':
      return { label: 'MENUNGGU KASIR', bg: '#fef3c7', text: '#92400e' };
    case 'CONFIRMED': {
      const tickets = order.pickup_tickets || [];
      if (tickets.some((t) => t.status === 'PARTIAL_PICKUP')) {
        return { label: 'AMBIL SEBAGIAN', bg: '#dbeafe', text: '#1d4ed8' };
      }
      if (tickets.some((t) => t.status === 'PENDING_PICKUP')) {
        return { label: 'MENUNGGU PENGAMBILAN', bg: '#fef3c7', text: '#92400e' };
      }
      return { label: 'SELESAI', bg: '#dcfce7', text: '#166534' };
    }
    case 'CANCELLED':
      return { label: 'DIBATALKAN', bg: '#fee2e2', text: '#b91c1c' };
    case 'EXPIRED':
      return { label: 'KADALUARSA', bg: '#e2e8f0', text: '#475569' };
    default:
      return { label: order.status, bg: '#e2e8f0', text: '#334155' };
  }
}

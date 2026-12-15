import { parseDecimal, roundQty } from '@sahabat/shared/decimal';
import type {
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
    'variantId' | 'fulfillmentSiteId' | 'unitName' | 'qtyUnit' | 'notes'
  >[]
): CreateServiceOrderItemInput[] {
  return lines.map((line) => ({
    variant_id: line.variantId,
    fulfillment_site_id: line.fulfillmentSiteId,
    unit_name: line.unitName,
    qty_unit: Math.max(0.01, roundQty(line.qtyUnit)),
    notes: line.notes?.trim() || null,
  }));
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

import {
  calculateLogisticsEstimate,
  convertFromUnit,
  flattenCategoryTree,
  getBaseUnit,
  sumMixedUnitQuantities,
  type FlattenedCategoryItem,
  type LogisticsEstimate,
  type LogisticsVehicleRecommendation,
  type UnitConversionRow as SharedUnitConversionRow,
  type UnitConversionSummary as SharedUnitConversionSummary,
} from '@sahabat/shared/unit-conversion';
import { parseDecimal, roundQty } from './decimal';
import { getVariantSiteStock } from './siteStock';
import type {
  CatalogProductItem,
  CatalogProductVariant,
  VariantUnitItem,
} from '../types';

export {
  calculateLogisticsEstimate,
  convertFromUnit,
  flattenCategoryTree,
  sumMixedUnitQuantities,
  type FlattenedCategoryItem,
  type LogisticsEstimate,
  type LogisticsVehicleRecommendation,
};

export type UnitConversionRow = SharedUnitConversionRow<VariantUnitItem>;
export type UnitConversionSummary = SharedUnitConversionSummary<VariantUnitItem>;

export type CatalogSegment = 'all' | 'bulk' | 'out' | 'low';

export interface DisplayCatalogVariant {
  variant: CatalogProductVariant;
  currentStock: number;
  reservedStock: number;
  availableStock: number;
  minStock: number;
  isOutOfStock: boolean;
  isLowStock: boolean;
  isUnbarcoded: boolean;
  baseUnitName: string;
}

/**
 * Memproses daftar varian produk untuk tampilan kartu katalog sesuai segmen aktif:
 * - Di tab `out`, varian stok habis (`<= 0`) diprioritaskan paling atas.
 * - Di tab `bulk`, varian curah tanpa barcode diprioritaskan paling atas.
 */
export function getCatalogDisplayVariants(
  product: CatalogProductItem,
  segment: CatalogSegment,
  activeSiteId?: string | null
): DisplayCatalogVariant[] {
  const rawVariants = Array.isArray(product.variants) ? product.variants : [];
  const parentHasBarcode = Boolean(product.barcode && String(product.barcode).trim());

  const mapped: DisplayCatalogVariant[] = rawVariants.map((variant) => {
    const resolved = getVariantSiteStock(variant, activeSiteId);
    const currentStock = resolved.currentStock;
    const reservedStock = resolved.reservedStock;
    const availableStock = resolved.availableStock;
    const minStock = parseDecimal(variant.min_stock, 0);
    const isOutOfStock = currentStock <= 0;
    const isLowStock = !isOutOfStock && currentStock <= minStock;
    const variantHasBarcode = Boolean(variant.barcode && String(variant.barcode).trim());
    const isUnbarcoded = !variantHasBarcode && !parentHasBarcode;
    const units = Array.isArray(variant.units) ? variant.units : [];
    const baseUnit = getBaseUnit(units);

    return {
      variant,
      currentStock,
      reservedStock,
      availableStock,
      minStock,
      isOutOfStock,
      isLowStock,
      isUnbarcoded,
      baseUnitName: baseUnit?.unit_name || 'Unit',
    };
  });

  if (segment === 'out') {
    return mapped.sort((a, b) => Number(b.isOutOfStock) - Number(a.isOutOfStock));
  }
  if (segment === 'low') {
    return mapped.sort((a, b) => Number(b.isLowStock) - Number(a.isLowStock));
  }
  if (segment === 'bulk') {
    return mapped.sort((a, b) => Number(b.isUnbarcoded) - Number(a.isUnbarcoded));
  }
  return mapped;
}

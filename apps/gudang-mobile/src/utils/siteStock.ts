import { parseDecimal, roundQty } from './decimal';
import type { SiteVariantStock, StorageSite } from '../types';

export interface ResolvedVariantSiteStock {
  currentStock: number;
  reservedStock: number;
  softHoldStock: number;
  availableStock: number;
  hasSiteBreakdown: boolean;
  matchedSiteStock: SiteVariantStock | null;
}

/**
 * Mengurutkan lokasi penyimpanan dengan prioritas Gudang (`WAREHOUSE`) di depan
 * untuk staf lapangan UD Sahabat Gudang, lalu Toko Utama (`MAIN_STORE`).
 */
export function sortWarehouseFirstSites<
  T extends { site_type?: string; is_default?: boolean; name?: string; site_name?: string; code?: string },
>(sites: readonly T[]): T[] {
  return [...sites].sort((a, b) => {
    const aWh = a.site_type === 'WAREHOUSE' ? 0 : 1;
    const bWh = b.site_type === 'WAREHOUSE' ? 0 : 1;
    if (aWh !== bWh) return aWh - bWh;
    const aDef = a.is_default ? 0 : 1;
    const bDef = b.is_default ? 0 : 1;
    if (aDef !== bDef) return aDef - bDef;
    const aName = (a.site_name || a.name || a.code || '').toLowerCase();
    const bName = (b.site_name || b.name || b.code || '').toLowerCase();
    return aName.localeCompare(bName);
  });
}

/**
 * Mengurutkan lokasi tujuan transfer dengan prioritas `Toko Utama` (`MAIN_STORE`)
 * di depan untuk memudahkan pengiriman pengisian rak toko.
 */
export function sortStoreFirstSites<
  T extends { site_type?: string; is_default?: boolean; name?: string; site_name?: string; code?: string },
>(sites: readonly T[]): T[] {
  return [...sites].sort((a, b) => {
    const aStore = a.site_type === 'MAIN_STORE' ? 0 : 1;
    const bStore = b.site_type === 'MAIN_STORE' ? 0 : 1;
    if (aStore !== bStore) return aStore - bStore;
    const aDef = a.is_default ? 0 : 1;
    const bDef = b.is_default ? 0 : 1;
    if (aDef !== bDef) return aDef - bDef;
    const aName = (a.site_name || a.name || a.code || '').toLowerCase();
    const bName = (b.site_name || b.name || b.code || '').toLowerCase();
    return aName.localeCompare(bName);
  });
}

/**
 * Mengekstrak stok lokal untuk `activeSiteId` dari `variant.site_stocks` jika tersedia,
 * dengan fallback aman ke saldo agregat jika `site_stocks` belum dimuat atau `activeSiteId` kosong.
 */
export function getVariantSiteStock(
  variant:
    | {
        current_stock?: number | string | null;
        reserved_stock?: number | string | null;
        available_stock?: number | string | null;
        site_stocks?: SiteVariantStock[] | null;
      }
    | null
    | undefined,
  activeSiteId?: string | null
): ResolvedVariantSiteStock {
  if (!variant) {
    return {
      currentStock: 0,
      reservedStock: 0,
      softHoldStock: 0,
      availableStock: 0,
      hasSiteBreakdown: false,
      matchedSiteStock: null,
    };
  }

  const siteStocks = Array.isArray(variant.site_stocks) ? variant.site_stocks : [];
  const hasSiteBreakdown = siteStocks.length > 0;
  const targetId = activeSiteId?.trim();

  if (targetId && hasSiteBreakdown) {
    const matched =
      siteStocks.find((s) => s.site_id === targetId || s.site_code === targetId) ?? null;
    if (matched) {
      const currentStock = parseDecimal(matched.current_stock, 0);
      const reservedStock = parseDecimal(matched.reserved_stock, 0);
      const softHoldStock = parseDecimal(matched.soft_hold_stock, 0);
      const availableStock = parseDecimal(
        matched.available_stock,
        roundQty(currentStock - reservedStock - softHoldStock)
      );
      return {
        currentStock,
        reservedStock,
        softHoldStock,
        availableStock,
        hasSiteBreakdown: true,
        matchedSiteStock: matched,
      };
    }

    return {
      currentStock: 0,
      reservedStock: 0,
      softHoldStock: 0,
      availableStock: 0,
      hasSiteBreakdown: true,
      matchedSiteStock: null,
    };
  }

  const currentStock = parseDecimal(variant.current_stock, 0);
  const reservedStock = parseDecimal(variant.reserved_stock, 0);
  const availableStock = parseDecimal(
    variant.available_stock,
    roundQty(currentStock - reservedStock)
  );
  return {
    currentStock,
    reservedStock,
    softHoldStock: 0,
    availableStock,
    hasSiteBreakdown,
    matchedSiteStock: null,
  };
}

export function getSiteTypeLabel(siteType?: StorageSite['site_type'] | null): string {
  return siteType === 'MAIN_STORE' ? 'Toko Utama' : 'Gudang';
}

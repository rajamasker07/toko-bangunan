import { parseDecimal, roundQty } from '@sahabat/shared/decimal';
import type { CatalogVariant, SiteVariantStock, StorageSite, StorageSiteType } from '../types';

export interface VariantSiteStockRow {
  site_id: string;
  site_code: string;
  site_name: string;
  site_type: StorageSiteType;
  is_default: boolean;
  current_stock: number;
  reserved_stock: number;
  soft_hold_stock: number;
  available_stock: number;
  is_stock_verified: boolean;
}

export function sortStorageSites<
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

export function resolveMainStoreSite(sites: readonly StorageSite[]): StorageSite | null {
  const active = sites.filter((s) => s.is_active !== false);
  const pool = active.length > 0 ? active : sites;
  if (pool.length === 0) return null;
  return (
    pool.find((s) => s.site_type === 'MAIN_STORE') ||
    pool.find((s) => s.is_default) ||
    pool[0]
  );
}

function normalizeAvailableStock(row: SiteVariantStock): number {
  const cur = parseDecimal(row.current_stock, 0);
  const res = parseDecimal(row.reserved_stock, 0);
  const soft = parseDecimal(row.soft_hold_stock, 0);
  const computed = roundQty(cur - res - soft);
  return row.is_stock_verified === false ? computed : Math.max(0, computed);
}

export function buildVariantSiteStockRows(
  variant: Pick<CatalogVariant, 'current_stock' | 'reserved_stock' | 'available_stock' | 'site_stocks'>,
  sites: readonly StorageSite[]
): VariantSiteStockRow[] {
  const activeSites = sortStorageSites(sites.filter((s) => s.is_active !== false));
  const siteMap = new Map<string, StorageSite>();
  for (const s of activeSites) {
    siteMap.set(s.id, s);
  }

  const bySite = new Map<string, VariantSiteStockRow>();
  for (const row of variant.site_stocks || []) {
    if (!row?.site_id) continue;
    const meta = siteMap.get(row.site_id);
    const cur = roundQty(parseDecimal(row.current_stock, 0));
    const res = roundQty(parseDecimal(row.reserved_stock, 0));
    const soft = roundQty(parseDecimal(row.soft_hold_stock, 0));
    const avail = normalizeAvailableStock(row);

    const existing = bySite.get(row.site_id);
    if (existing) {
      existing.current_stock = roundQty(existing.current_stock + cur);
      existing.reserved_stock = roundQty(existing.reserved_stock + res);
      existing.soft_hold_stock = roundQty(existing.soft_hold_stock + soft);
      existing.is_stock_verified = existing.is_stock_verified && Boolean(row.is_stock_verified);
      const recomputed = roundQty(
        existing.current_stock - existing.reserved_stock - existing.soft_hold_stock
      );
      existing.available_stock = existing.is_stock_verified ? Math.max(0, recomputed) : recomputed;
    } else {
      bySite.set(row.site_id, {
        site_id: row.site_id,
        site_code: row.site_code || meta?.code || '-',
        site_name: row.site_name || meta?.name || row.site_code || 'Lokasi',
        site_type: (row.site_type || meta?.site_type || 'WAREHOUSE') as StorageSiteType,
        is_default: Boolean(row.site_is_default ?? meta?.is_default),
        current_stock: cur,
        reserved_stock: res,
        soft_hold_stock: soft,
        available_stock: avail,
        is_stock_verified: Boolean(row.is_stock_verified),
      });
    }
  }

  // Fallback jika varian legacy belum punya row di site_variant_stocks
  const hasExplicitSiteStocks = bySite.size > 0;
  const fallbackMainSite = resolveMainStoreSite(activeSites);

  for (const site of activeSites) {
    if (bySite.has(site.id)) continue;
    const isFallbackTarget = !hasExplicitSiteStocks && fallbackMainSite?.id === site.id;
    const cur = isFallbackTarget ? Math.max(0, roundQty(parseDecimal(variant.current_stock, 0))) : 0;
    const res = isFallbackTarget ? Math.max(0, roundQty(parseDecimal(variant.reserved_stock, 0))) : 0;
    const avail = isFallbackTarget
      ? Math.max(0, roundQty(parseDecimal(variant.available_stock, cur - res)))
      : 0;

    bySite.set(site.id, {
      site_id: site.id,
      site_code: site.code,
      site_name: site.name,
      site_type: site.site_type,
      is_default: Boolean(site.is_default),
      current_stock: cur,
      reserved_stock: res,
      soft_hold_stock: 0,
      available_stock: avail,
      is_stock_verified: false,
    });
  }

  return sortStorageSites(Array.from(bySite.values()));
}

export function pickDefaultFulfillmentSiteId(
  rows: readonly VariantSiteStockRow[],
  requiredBaseQty = 1
): string {
  const sorted = sortStorageSites(rows);
  if (sorted.length === 0) return '';

  const mainStore = sorted.find((r) => r.site_type === 'MAIN_STORE');
  if (mainStore && (!mainStore.is_stock_verified || mainStore.available_stock >= requiredBaseQty)) {
    return mainStore.site_id;
  }

  const warehouseEnough = sorted.find(
    (r) => r.site_type === 'WAREHOUSE' && r.available_stock >= requiredBaseQty
  );
  if (warehouseEnough) {
    return warehouseEnough.site_id;
  }

  const anyPositive = sorted.find((r) => r.available_stock > 0);
  if (anyPositive) {
    return anyPositive.site_id;
  }

  return mainStore?.site_id || sorted[0].site_id;
}

export function summarizeTotalAvailableStock(rows: readonly VariantSiteStockRow[]): {
  totalAvailable: number;
  hasUnverified: boolean;
} {
  let totalAvailable = 0;
  let hasUnverified = false;
  for (const r of rows) {
    if (!r.is_stock_verified) {
      hasUnverified = true;
    }
    totalAvailable = roundQty(totalAvailable + Math.max(0, r.available_stock));
  }
  return { totalAvailable, hasUnverified };
}

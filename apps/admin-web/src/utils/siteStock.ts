import type { Product, ProductVariant, SiteVariantStock, StorageSite } from '../types';

export interface SiteStockSummaryEntry {
  site_id: string;
  site_code: string;
  site_name: string;
  site_type: 'MAIN_STORE' | 'WAREHOUSE';
  is_default: boolean;
  current_stock: number;
  reserved_stock: number;
  soft_hold_stock: number;
  available_stock: number;
}

export interface StoreLowWithWarehouseBackup {
  hasStoreLowWarning: boolean;
  storeAvailable: number;
  warehouseAvailable: number;
  mainStoreName: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Mengurutkan lokasi penyimpanan: Toko Utama (MAIN_STORE) / Default di depan,
 * lalu Gudang secara alfabetis.
 */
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

function normalizeSiteEntriesFromStocks(
  siteStocks: readonly SiteVariantStock[] | undefined,
  storageSites?: readonly StorageSite[]
): SiteStockSummaryEntry[] {
  const siteMetaMap = new Map<string, StorageSite>();
  for (const s of storageSites || []) {
    siteMetaMap.set(s.id, s);
  }

  const bySite = new Map<string, SiteStockSummaryEntry>();
  for (const row of siteStocks || []) {
    if (!row?.site_id) continue;
    const meta = siteMetaMap.get(row.site_id);
    const existing = bySite.get(row.site_id);
    const cur = Number(row.current_stock || 0);
    const res = Number(row.reserved_stock || 0);
    const soft = Number(row.soft_hold_stock || 0);
    const avail = Number.isFinite(Number(row.available_stock))
      ? Number(row.available_stock)
      : cur - res - soft;

    if (existing) {
      existing.current_stock = round2(existing.current_stock + cur);
      existing.reserved_stock = round2(existing.reserved_stock + res);
      existing.soft_hold_stock = round2(existing.soft_hold_stock + soft);
      existing.available_stock = round2(existing.available_stock + avail);
    } else {
      bySite.set(row.site_id, {
        site_id: row.site_id,
        site_code: row.site_code || meta?.code || '-',
        site_name: row.site_name || meta?.name || row.site_code || 'Lokasi',
        site_type: (row.site_type || meta?.site_type || 'WAREHOUSE') as 'MAIN_STORE' | 'WAREHOUSE',
        is_default: Boolean(row.site_is_default ?? meta?.is_default),
        current_stock: round2(cur),
        reserved_stock: round2(res),
        soft_hold_stock: round2(soft),
        available_stock: round2(avail),
      });
    }
  }

  // Sertakan lokasi aktif dari master agar breakdown tetap informatif meskipun saldo 0
  for (const site of storageSites || []) {
    if (site.is_active === false) continue;
    if (!bySite.has(site.id)) {
      bySite.set(site.id, {
        site_id: site.id,
        site_code: site.code,
        site_name: site.name,
        site_type: site.site_type,
        is_default: site.is_default,
        current_stock: 0,
        reserved_stock: 0,
        soft_hold_stock: 0,
        available_stock: 0,
      });
    }
  }

  return sortStorageSites(Array.from(bySite.values()));
}

/**
 * Rincian agregat stok per lokasi untuk satu varian.
 */
export function getVariantSiteStockBreakdown(
  variant: Pick<ProductVariant, 'site_stocks'>,
  storageSites?: readonly StorageSite[]
): SiteStockSummaryEntry[] {
  return normalizeSiteEntriesFromStocks(variant.site_stocks, storageSites);
}

/**
 * Rincian agregat stok per lokasi untuk seluruh varian dalam satu produk.
 */
export function getProductSiteStockBreakdown(
  product: Pick<Product, 'variants'>,
  storageSites?: readonly StorageSite[]
): SiteStockSummaryEntry[] {
  const allRows: SiteVariantStock[] = [];
  for (const v of product.variants || []) {
    if (Array.isArray(v.site_stocks)) {
      allRows.push(...v.site_stocks);
    }
  }
  return normalizeSiteEntriesFromStocks(allRows, storageSites);
}

/**
 * Mengambil angka stok & status kondisi varian (global atau spesifik satu lokasi).
 */
export function getVariantStockMetricsForSite(
  variant: ProductVariant,
  siteId?: string
): {
  current: number;
  reserved: number;
  softHold: number;
  available: number;
  minStock: number;
  isOut: boolean;
  isLow: boolean;
} {
  const minStock = Number(variant.min_stock || 0);
  if (!siteId) {
    const current = round2(Number(variant.current_stock || 0));
    const reserved = round2(Number((variant as any).reserved_stock || 0));
    const softHold = round2(
      (variant.site_stocks || []).reduce((acc, s) => acc + Number(s.soft_hold_stock || 0), 0)
    );
    const available = round2(
      Number((variant as any).available_stock ?? current - reserved - softHold)
    );
    const isOut = current <= 0;
    const isLow = !isOut && minStock > 0 && current <= minStock;
    return { current, reserved, softHold, available, minStock, isOut, isLow };
  }

  const row = (variant.site_stocks || []).find((s) => s.site_id === siteId);
  const current = round2(Number(row?.current_stock || 0));
  const reserved = round2(Number(row?.reserved_stock || 0));
  const softHold = round2(Number(row?.soft_hold_stock || 0));
  const available = round2(
    row && Number.isFinite(Number(row.available_stock))
      ? Number(row.available_stock)
      : current - reserved - softHold
  );
  const isOut = current <= 0;
  const isLow = !isOut && minStock > 0 && current <= minStock;
  return { current, reserved, softHold, available, minStock, isOut, isLow };
}

/**
 * Mengambil metrik stok produk (global atau spesifik satu lokasi) untuk filter & tampilan daftar produk.
 */
export function getProductStockMetricsForSite(
  product: Product,
  siteId?: string,
  storageSites?: readonly StorageSite[]
): {
  current: number;
  reserved: number;
  available: number;
  minAlert: number;
  isOut: boolean;
  isLow: boolean;
  breakdown: SiteStockSummaryEntry[];
} {
  const breakdown = getProductSiteStockBreakdown(product, storageSites);
  const minAlert = Number(product.min_stock_alert || 0);

  if (!siteId) {
    const current = round2(Number(product.total_stock || 0));
    const reserved = round2(
      Number(
        (product as any).total_reserved_stock ??
          (product as any).reserved_stock ??
          (product.variants || []).reduce((sum, v) => sum + Number((v as any).reserved_stock || 0), 0)
      )
    );
    const available = round2(
      Number(
        (product as any).total_available_stock ??
          (product as any).available_stock ??
          Math.max(0, current - reserved)
      )
    );
    const isOut = current <= 0;
    const isLow = Boolean(product.has_low_stock && current > 0);
    return { current, reserved, available, minAlert, isOut, isLow, breakdown };
  }

  const entry = breakdown.find((b) => b.site_id === siteId);
  const current = round2(entry?.current_stock || 0);
  const reserved = round2(entry?.reserved_stock || 0);
  const available = round2(entry?.available_stock || 0);
  const variants = product.variants || [];
  const hasAnyLowVariant = variants.some((v) => {
    const m = getVariantStockMetricsForSite(v, siteId);
    return m.isLow || (current > 0 && m.isOut && m.minStock > 0);
  });
  const isOut = current <= 0;
  const isLow = !isOut && (hasAnyLowVariant || (minAlert > 0 && current <= minAlert));

  return { current, reserved, available, minAlert, isOut, isLow, breakdown };
}

/**
 * Mendeteksi apakah stok Toko Utama menipis/habis sementara Gudang masih punya stok bebas.
 */
export function checkStoreLowWithWarehouseBackup(
  entries: readonly SiteStockSummaryEntry[],
  minStock: number
): StoreLowWithWarehouseBackup {
  const mainStore = entries.find((e) => e.site_type === 'MAIN_STORE');
  if (!mainStore) {
    return {
      hasStoreLowWarning: false,
      storeAvailable: 0,
      warehouseAvailable: 0,
      mainStoreName: 'Toko Utama',
    };
  }

  const warehouseAvailable = round2(
    entries
      .filter((e) => e.site_type === 'WAREHOUSE' && e.site_id !== mainStore.site_id)
      .reduce((sum, e) => sum + Math.max(0, e.available_stock), 0)
  );

  const isStoreCritical =
    mainStore.available_stock <= 0 ||
    (minStock > 0 && mainStore.available_stock <= minStock);

  return {
    hasStoreLowWarning: isStoreCritical && warehouseAvailable > 0,
    storeAvailable: mainStore.available_stock,
    warehouseAvailable,
    mainStoreName: mainStore.site_name,
  };
}

/**
 * Mengecek apakah varian memiliki stok yang belum terverifikasi opname (Belum Opname)
 * secara global atau pada lokasi tertentu.
 */
export function isVariantUnverifiedAtSite(
  variant: Pick<ProductVariant, 'site_stocks'>,
  siteId?: string
): boolean {
  const rows = variant.site_stocks || [];
  if (!siteId) {
    return rows.some((s) => s.is_stock_verified === false);
  }
  const row = rows.find((s) => s.site_id === siteId);
  return row ? row.is_stock_verified === false : false;
}

/**
 * Mengecek apakah produk memiliki minimal satu varian berstatus Belum Opname
 * secara global atau pada lokasi tertentu.
 */
export function hasUnverifiedStock(
  product: Pick<Product, 'variants'>,
  siteId?: string
): boolean {
  return (product.variants || []).some((v) => isVariantUnverifiedAtSite(v, siteId));
}

export interface SiteVerificationProgressEntry {
  site_id: string;
  site_code: string;
  site_name: string;
  site_type: 'MAIN_STORE' | 'WAREHOUSE';
  verified_count: number;
  unverified_count: number;
  total_count: number;
  progress_pct: number;
}

/**
 * Menghitung progres verifikasi opname (Terverifikasi vs Belum Opname) per lokasi penyimpanan.
 */
export function computeSiteVerificationProgress(
  products: readonly Pick<Product, 'variants'>[],
  storageSites: readonly StorageSite[]
): SiteVerificationProgressEntry[] {
  const activeSites = sortStorageSites(storageSites.filter((s) => s.is_active !== false));
  const counts = new Map<string, { verified: number; unverified: number }>();
  for (const site of activeSites) {
    counts.set(site.id, { verified: 0, unverified: 0 });
  }

  for (const product of products) {
    for (const variant of product.variants || []) {
      for (const row of variant.site_stocks || []) {
        const entry = counts.get(row.site_id);
        if (!entry) continue;
        if (row.is_stock_verified === false) {
          entry.unverified += 1;
        } else {
          entry.verified += 1;
        }
      }
    }
  }

  return activeSites.map((site) => {
    const c = counts.get(site.id) || { verified: 0, unverified: 0 };
    const total = c.verified + c.unverified;
    return {
      site_id: site.id,
      site_code: site.code,
      site_name: site.name,
      site_type: site.site_type,
      verified_count: c.verified,
      unverified_count: c.unverified,
      total_count: total,
      progress_pct: total > 0 ? Math.round((c.verified / total) * 100) : 0,
    };
  });
}

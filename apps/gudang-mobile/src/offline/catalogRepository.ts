/**
 * Repository cermin katalog lokal di atas `OfflineDatabaseAdapter` (SQLite / fallback).
 * Menyediakan:
 * - Penerapan batch Delta Sync & penghapusan tombstones
 * - Pencarian lokal offline (teks multi-token, exact barcode/SKU/UUID, segmen bulk/out/low, kategori & merek)
 * - Lookup barcode/QR offline instan
 * - Pembacaan detail varian offline dengan overlay mutasi `sync_outbox` tertunda
 */

import { parseDecimal, roundQty } from '../utils/decimal';
import {
  getOfflineDb,
  type OfflineDatabaseAdapter,
  type StoredProductRow,
  type StoredVariantRow,
} from './localDb';
import type {
  BarcodeLookupMatch,
  BarcodeLookupPayload,
  BrandItem,
  CatalogDeltaSyncPayload,
  CatalogProductItem,
  CatalogProductVariant,
  CategoryTreeNode,
  OfflineMirrorStats,
  ProductListFilters,
  SiteVariantStock,
  SyncOutboxItem,
  VariantDetailPayload,
} from '../types';

const META_KEYS = {
  LAST_SYNC_AT: 'catalog_last_sync_at',
  SERVER_ORIGIN: 'catalog_server_origin',
  CAN_VIEW_BUY_PRICE: 'catalog_can_view_buy_price',
  CATEGORIES_JSON: 'catalog_categories_json',
  BRANDS_JSON: 'catalog_brands_json',
  LAST_SYNC_ERROR: 'catalog_last_sync_error',
} as const;

const SAFETY_OVERLAP_MS = 2_000;

function buildProductSearchText(product: CatalogProductItem): string {
  const parts: string[] = [
    product.name || '',
    product.sku || '',
    product.barcode || '',
    product.brand || '',
    product.category_name || '',
    product.supplier_name || '',
    product.material || '',
    product.specifications || '',
  ];
  for (const v of product.variants || []) {
    parts.push(v.variant_name || '', v.sku || '', v.barcode || '');
    if (v.attributes && typeof v.attributes === 'object') {
      for (const val of Object.values(v.attributes)) {
        if (val) parts.push(String(val));
      }
    }
  }
  return parts.join(' ').toLowerCase();
}

function toStoredRows(product: CatalogProductItem): {
  productRow: StoredProductRow;
  variantRows: StoredVariantRow[];
} {
  const nowIso = new Date().toISOString();
  const effectiveUpdatedAt = product.effective_updated_at || product.updated_at || nowIso;
  const variants = Array.isArray(product.variants) ? product.variants : [];

  const hasUnbarcodedVariant =
    product.has_unbarcoded_variant !== undefined
      ? Boolean(product.has_unbarcoded_variant)
      : variants.length > 0
        ? variants.some(
            (v) => !(v.barcode && v.barcode.trim()) && !(product.barcode && product.barcode.trim())
          )
        : !(product.barcode && product.barcode.trim());

  const hasAnyBarcode =
    product.has_any_barcode !== undefined
      ? Boolean(product.has_any_barcode)
      : Boolean(product.barcode && product.barcode.trim()) ||
        variants.some((v) => Boolean(v.barcode && v.barcode.trim()));

  const productRow: StoredProductRow = {
    id: product.id,
    name: product.name,
    sku: product.sku,
    barcode: product.barcode ?? null,
    category_id: product.category_id ?? null,
    brand_lower: (product.brand || '').trim().toLowerCase(),
    is_active: product.is_active ? 1 : 0,
    has_low_stock: product.has_low_stock ? 1 : 0,
    has_out_of_stock: product.has_out_of_stock ? 1 : 0,
    has_unbarcoded_variant: hasUnbarcodedVariant ? 1 : 0,
    has_any_barcode: hasAnyBarcode ? 1 : 0,
    search_text: buildProductSearchText(product),
    raw_json: JSON.stringify(product),
    updated_at: effectiveUpdatedAt,
  };

  const variantRows: StoredVariantRow[] = variants.map((v) => {
    const cs = parseDecimal(v.current_stock, 0);
    const rs = parseDecimal(v.reserved_stock, 0);
    const avail = roundQty(cs - rs);
    const minStock = parseDecimal(v.min_stock, 0);
    return {
      id: v.id,
      product_id: product.id,
      variant_name: v.variant_name,
      sku: v.sku,
      barcode: v.barcode ?? null,
      current_stock: cs,
      reserved_stock: rs,
      available_stock: avail,
      min_stock: minStock,
      is_active: v.is_active ? 1 : 0,
      raw_json: JSON.stringify({
        ...v,
        product_id: product.id,
        current_stock: cs,
        reserved_stock: rs,
        available_stock: avail,
        min_stock: minStock,
      }),
      updated_at: v.updated_at || effectiveUpdatedAt,
    };
  });

  return { productRow, variantRows };
}

function collectDescendantCategoryIds(
  nodes: CategoryTreeNode[],
  targetId: string
): Set<string> {
  const result = new Set<string>([targetId]);

  const walkAddAll = (node: CategoryTreeNode) => {
    result.add(node.id);
    for (const child of node.children || []) {
      walkAddAll(child);
    }
  };

  const findNode = (list: CategoryTreeNode[]): CategoryTreeNode | null => {
    for (const node of list) {
      if (node.id === targetId) return node;
      if (node.children?.length) {
        const found = findNode(node.children);
        if (found) return found;
      }
    }
    return null;
  };

  const found = findNode(nodes);
  if (found) walkAddAll(found);
  return result;
}

export interface LocalVariantOverlayInfo {
  variant: VariantDetailPayload;
  pendingOutboxCount: number;
  conflictOutboxCount: number;
  projectedStockDelta: number;
  baseMirroredStock: number;
}

export function createCatalogRepository(db: OfflineDatabaseAdapter) {
  return {
    getDb(): OfflineDatabaseAdapter {
      return db;
    },

    /**
     * Pastikan cermin lokal sesuai dengan server origin & hak akses `buy_price` operator aktif.
     * Jika berbeda (mis. ganti server LAN atau ganti operator dari owner -> gudang), bersihkan cermin
     * agar HPP tidak pernah bocor dari cache sebelumnya.
     */
    async ensureMirrorContext(params: {
      serverOrigin: string;
      canViewBuyPrice: boolean;
    }): Promise<boolean> {
      await db.init();
      const savedOrigin = await db.getMeta(META_KEYS.SERVER_ORIGIN);
      const savedBuyAccess = await db.getMeta(META_KEYS.CAN_VIEW_BUY_PRICE);
      const buyAccessStr = params.canViewBuyPrice ? '1' : '0';

      if (
        (savedOrigin && savedOrigin !== params.serverOrigin) ||
        (savedBuyAccess !== null && savedBuyAccess !== buyAccessStr)
      ) {
        await db.clearCatalogMirror();
        await db.setMeta(META_KEYS.SERVER_ORIGIN, params.serverOrigin);
        await db.setMeta(META_KEYS.CAN_VIEW_BUY_PRICE, buyAccessStr);
        return true; // mirror di-reset
      }

      if (!savedOrigin) {
        await db.setMeta(META_KEYS.SERVER_ORIGIN, params.serverOrigin);
      }
      if (savedBuyAccess === null) {
        await db.setMeta(META_KEYS.CAN_VIEW_BUY_PRICE, buyAccessStr);
      }
      return false;
    },

    async getDeltaUpdatedSince(): Promise<string | undefined> {
      await db.init();
      const raw = await db.getMeta(META_KEYS.LAST_SYNC_AT);
      if (!raw) return undefined;
      const ms = Date.parse(raw);
      if (Number.isNaN(ms)) return undefined;
      return new Date(Math.max(0, ms - SAFETY_OVERLAP_MS)).toISOString();
    },

    async applyDeltaSyncBatch(
      payload: CatalogDeltaSyncPayload,
      context: { serverOrigin: string; canViewBuyPrice: boolean; isFinalPage: boolean }
    ): Promise<void> {
      await db.init();

      const productRows: StoredProductRow[] = [];
      const variantRows: StoredVariantRow[] = [];

      for (const product of payload.products || []) {
        const mapped = toStoredRows(product);
        productRows.push(mapped.productRow);
        variantRows.push(...mapped.variantRows);
      }

      await db.upsertCatalogBatch(
        productRows,
        variantRows,
        payload.deleted_product_ids || [],
        payload.deleted_variant_ids || []
      );

      if (payload.categories !== undefined) {
        await db.setMeta(META_KEYS.CATEGORIES_JSON, JSON.stringify(payload.categories));
      }
      if (payload.brands !== undefined) {
        await db.setMeta(META_KEYS.BRANDS_JSON, JSON.stringify(payload.brands));
      }

      await db.setMeta(META_KEYS.SERVER_ORIGIN, context.serverOrigin);
      await db.setMeta(META_KEYS.CAN_VIEW_BUY_PRICE, context.canViewBuyPrice ? '1' : '0');
      await db.deleteMeta(META_KEYS.LAST_SYNC_ERROR);

      if (context.isFinalPage) {
        await db.setMeta(META_KEYS.LAST_SYNC_AT, payload.server_time);
      }
    },

    async recordSyncError(message: string | null): Promise<void> {
      await db.init();
      if (message) {
        await db.setMeta(META_KEYS.LAST_SYNC_ERROR, message);
      } else {
        await db.deleteMeta(META_KEYS.LAST_SYNC_ERROR);
      }
    },

    async getStats(): Promise<OfflineMirrorStats> {
      await db.init();
      const [counts, lastSyncAt, lastSyncError, serverOrigin] = await Promise.all([
        db.getMirrorCounts(),
        db.getMeta(META_KEYS.LAST_SYNC_AT),
        db.getMeta(META_KEYS.LAST_SYNC_ERROR),
        db.getMeta(META_KEYS.SERVER_ORIGIN),
      ]);
      return {
        storageEngine: db.engine,
        productCount: counts.productCount,
        variantCount: counts.variantCount,
        lastSyncAt,
        lastSyncError,
        serverOrigin,
      };
    },

    async getCachedCategories(): Promise<CategoryTreeNode[]> {
      await db.init();
      const raw = await db.getMeta(META_KEYS.CATEGORIES_JSON);
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    },

    async getCachedBrands(): Promise<BrandItem[]> {
      await db.init();
      const raw = await db.getMeta(META_KEYS.BRANDS_JSON);
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    },

    async searchLocalProducts(filters?: ProductListFilters): Promise<CatalogProductItem[]> {
      await db.init();
      const rows = await db.getAllProducts();
      if (rows.length === 0) return [];

      let allowedCategories: Set<string> | null = null;
      if (filters?.categoryId) {
        const tree = await this.getCachedCategories();
        allowedCategories = collectDescendantCategoryIds(tree, filters.categoryId);
      }

      const brandFilter = filters?.brand?.trim().toLowerCase() || '';
      const rawSearch = (filters?.search || '').trim();
      const searchLower = rawSearch.toLowerCase();
      const searchTokens = searchLower
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean);

      const exactMatches: CatalogProductItem[] = [];
      const tokenMatches: Array<{ item: CatalogProductItem; score: number }> = [];

      for (const row of rows) {
        if (filters?.saleStatus === 'active' && row.is_active !== 1) continue;
        if (filters?.saleStatus === 'inactive' && row.is_active !== 0) continue;

        if (allowedCategories && (!row.category_id || !allowedCategories.has(row.category_id))) {
          continue;
        }
        if (brandFilter && row.brand_lower !== brandFilter) continue;

        if (filters?.hasBarcode === false && row.has_unbarcoded_variant !== 1) continue;
        if (filters?.hasBarcode === true && row.has_any_barcode !== 1) continue;

        let parsed: CatalogProductItem;
        try {
          parsed = JSON.parse(row.raw_json) as CatalogProductItem;
        } catch {
          continue;
        }

        if (filters?.stockStatus && filters.stockStatus !== 'all') {
          const totalStock = parseDecimal(parsed.total_stock, 0);
          if (filters.stockStatus === 'low' && !(parsed.has_low_stock && totalStock > 0)) continue;
          if (filters.stockStatus === 'out' && !(parsed.has_out_of_stock || totalStock <= 0)) {
            continue;
          }
          if (
            filters.stockStatus === 'normal' &&
            (parsed.has_low_stock || parsed.has_out_of_stock || totalStock <= 0)
          ) {
            continue;
          }
        }

        if (searchTokens.length === 0) {
          tokenMatches.push({ item: parsed, score: 1 });
          continue;
        }

        // Prioritaskan exact match pada barcode, SKU, atau UUID produk/varian
        const prodBarcode = (row.barcode || '').trim().toLowerCase();
        const prodSku = (row.sku || '').trim().toLowerCase();
        const isProdExact =
          row.id.toLowerCase() === searchLower ||
          prodBarcode === searchLower ||
          prodSku === searchLower;

        const exactVariant = (parsed.variants || []).find((v) => {
          const vbc = (v.barcode || '').trim().toLowerCase();
          const vsku = (v.sku || '').trim().toLowerCase();
          return (
            v.id.toLowerCase() === searchLower ||
            vbc === searchLower ||
            vsku === searchLower
          );
        });

        if (isProdExact || exactVariant) {
          exactMatches.push({
            ...parsed,
            match_type: 'exact',
            similarity_score: 1,
          });
          continue;
        }

        // Pencocokan semua token di search_text
        const allMatch = searchTokens.every((tok) => row.search_text.includes(tok));
        if (!allMatch) continue;

        const nameLower = row.name.toLowerCase();
        let score = 50;
        if (nameLower.startsWith(searchLower)) score += 60;
        else if (nameLower.includes(searchLower)) score += 30;
        for (const tok of searchTokens) {
          if (nameLower.includes(tok)) score += 10;
        }
        tokenMatches.push({
          item: { ...parsed, match_type: 'keyword' },
          score,
        });
      }

      tokenMatches.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.item.name.localeCompare(b.item.name);
      });

      let combined = [...exactMatches, ...tokenMatches.map((x) => x.item)];
      const offset = filters?.offset && filters.offset > 0 ? filters.offset : 0;
      const limit = filters?.limit && filters.limit > 0 ? filters.limit : undefined;
      if (limit !== undefined) {
        combined = combined.slice(offset, offset + limit);
      } else if (offset > 0) {
        combined = combined.slice(offset);
      }
      return combined;
    },

    async lookupBarcodeLocal(rawCode: string): Promise<BarcodeLookupPayload | null> {
      await db.init();
      const trimmed = rawCode.trim();
      if (!trimmed) return null;
      const codeLower = trimmed.toLowerCase();

      const matchedVariants = await db.findVariantsByCode(codeLower);
      if (matchedVariants.length > 0) {
        const primaryRow = matchedVariants[0];
        const prodRow = await db.getProductById(primaryRow.product_id);
        if (!prodRow) return null;

        const product = JSON.parse(prodRow.raw_json) as CatalogProductItem;
        const primaryVar = JSON.parse(primaryRow.raw_json) as CatalogProductVariant;

        const matches: BarcodeLookupMatch[] = [];
        for (const mv of matchedVariants) {
          const pRow =
            mv.product_id === prodRow.id ? prodRow : await db.getProductById(mv.product_id);
          matches.push({
            product_id: mv.product_id,
            product_name: pRow?.name || product.name,
            variant_id: mv.id,
            variant_name: mv.variant_name,
            matched_by: 'variant_barcode',
          });
        }

        return {
          barcode: trimmed,
          matched_by: 'variant_barcode',
          is_ambiguous: matches.length > 1,
          matched_variant_id: primaryRow.id,
          matched_variant: {
            id: primaryVar.id,
            variant_name: primaryVar.variant_name,
            sku: primaryVar.sku,
            barcode: primaryVar.barcode ?? null,
            current_stock: primaryRow.current_stock,
            reserved_stock: primaryRow.reserved_stock,
            available_stock: primaryRow.available_stock,
            min_stock: primaryRow.min_stock,
            is_active: primaryRow.is_active === 1,
            attributes: primaryVar.attributes || {},
            units: primaryVar.units || [],
          },
          product: { ...product, variants: product.variants ?? undefined },
          matches,
        };
      }

      const matchedProducts = await db.findProductsByCode(codeLower);
      if (matchedProducts.length > 0) {
        const prodRow = matchedProducts[0];
        const product = JSON.parse(prodRow.raw_json) as CatalogProductItem;
        const variants = product.variants || [];
        const singleVar = variants.length === 1 ? variants[0] : null;

        return {
          barcode: trimmed,
          matched_by: 'product_barcode',
          is_ambiguous: matchedProducts.length > 1 || variants.length > 1,
          matched_variant_id: singleVar?.id ?? null,
          matched_variant: singleVar
            ? {
                id: singleVar.id,
                variant_name: singleVar.variant_name,
                sku: singleVar.sku,
                barcode: singleVar.barcode ?? null,
                current_stock: singleVar.current_stock,
                reserved_stock: singleVar.reserved_stock,
                available_stock: singleVar.available_stock,
                min_stock: singleVar.min_stock,
                is_active: singleVar.is_active,
                attributes: singleVar.attributes || {},
                units: singleVar.units || [],
              }
            : null,
          product: { ...product, variants: product.variants ?? undefined },
          matches: matchedProducts.map((mp) => ({
            product_id: mp.id,
            product_name: mp.name,
            variant_id: null,
            variant_name: null,
            matched_by: 'product_barcode',
          })),
        };
      }

      return null;
    },

    async getLocalVariantWithOverlay(variantId: string): Promise<LocalVariantOverlayInfo | null> {
      await db.init();
      const varRow = await db.getVariantById(variantId);
      if (!varRow) return null;
      const prodRow = await db.getProductById(varRow.product_id);
      if (!prodRow) return null;

      const parsedVar = JSON.parse(varRow.raw_json) as CatalogProductVariant;
      const parsedProd = JSON.parse(prodRow.raw_json) as CatalogProductItem;

      // Hitung overlay antrean outbox untuk varian ini agar badge stok tertunda akurat
      const activeOutbox = await db.listOutbox(['PENDING', 'SYNCING', 'CONFLICT']);
      const variantQueue: SyncOutboxItem[] = activeOutbox.filter(
        (it) => it.operation_type === 'STOCK_ADJUST' && it.entity_id === variantId
      );

      let pendingCount = 0;
      let conflictCount = 0;
      let deltaTotal = 0;
      for (const q of variantQueue) {
        if (q.status === 'CONFLICT') conflictCount += 1;
        else pendingCount += 1;

        const mode = String(q.payload.adjustment_mode || '');
        const amt = parseDecimal(q.payload.amount as number, 0);
        if (mode === 'ADD') deltaTotal = roundQty(deltaTotal + amt);
        else if (mode === 'SUBTRACT') deltaTotal = roundQty(deltaTotal - amt);
        else if (mode === 'SET' && q.expected_previous_stock !== null) {
          deltaTotal = roundQty(deltaTotal + (amt - q.expected_previous_stock));
        }
      }

      const currentStock = roundQty(varRow.current_stock);
      const reservedStock = roundQty(varRow.reserved_stock);
      const availableStock = roundQty(currentStock - reservedStock);
      const minStock = roundQty(varRow.min_stock);

      const variant: VariantDetailPayload = {
        id: varRow.id,
        product_id: varRow.product_id,
        variant_name: varRow.variant_name,
        sku: varRow.sku,
        barcode: varRow.barcode,
        current_stock: currentStock,
        reserved_stock: reservedStock,
        available_stock: availableStock,
        min_stock: minStock,
        is_low_stock: currentStock <= minStock,
        is_out_of_stock: currentStock <= 0,
        is_active: varRow.is_active === 1,
        attributes: parsedVar.attributes || {},
        site_stocks: parsedVar.site_stocks || [],
        units: parsedVar.units || [],
        locations: parsedVar.locations || [],
        product: {
          id: parsedProd.id,
          name: parsedProd.name,
          sku: parsedProd.sku,
          barcode: parsedProd.barcode,
          category_id: parsedProd.category_id,
          category_name: parsedProd.category_name,
          brand_id: parsedProd.brand_id,
          brand: parsedProd.brand,
          supplier_id: parsedProd.supplier_id,
          supplier_name: parsedProd.supplier_name,
          supplier_code: parsedProd.supplier_code,
          description: parsedProd.description,
          has_variants: parsedProd.has_variants,
          is_active: parsedProd.is_active,
          min_stock_alert: parsedProd.min_stock_alert,
          weight: parsedProd.weight,
          length: parsedProd.length,
          width: parsedProd.width,
          height: parsedProd.height,
          material: parsedProd.material,
          specifications: parsedProd.specifications,
        },
        created_at: parsedVar.created_at,
        updated_at: varRow.updated_at,
      };

      return {
        variant,
        pendingOutboxCount: pendingCount,
        conflictOutboxCount: conflictCount,
        projectedStockDelta: deltaTotal,
        baseMirroredStock: currentStock,
      };
    },

    async getLocalVariantById(variantId: string): Promise<VariantDetailPayload | null> {
      const overlay = await this.getLocalVariantWithOverlay(variantId);
      return overlay ? overlay.variant : null;
    },

    /**
     * Perbarui cermin lokal segera saat layar online menerima detail varian terbaru.
     */
    async updateVariantStockFromServer(
      variantId: string,
      currentStock: number,
      reservedStock: number,
      siteStocks?: SiteVariantStock[]
    ): Promise<void> {
      await db.updateVariantStockLocal(
        variantId,
        roundQty(currentStock),
        roundQty(reservedStock),
        new Date().toISOString(),
        siteStocks
      );
    },

    async clearMirror(): Promise<void> {
      await db.clearCatalogMirror();
    },
  };
}

export type CatalogRepository = ReturnType<typeof createCatalogRepository>;

export const catalogRepository = createCatalogRepository(getOfflineDb());

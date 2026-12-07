import type { Pool, PoolClient } from 'pg';
import { pool, query } from '../config/db.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { BrandService } from './brandService.js';
import { CategoryService } from './categoryService.js';
import { PriceHistoryService } from './priceHistoryService.js';
import { EmbeddingService, type SemanticSearchResult } from './embeddingService.js';
import { RerankerService } from './rerankerService.js';
import { buildProductPassage, hasWholeTerm, scoreKeywordMatch } from '../utils/searchSynonyms.js';
import {
  analyzeSearchQuery,
  evaluateAttributeCompatibility,
  isProductHeadCompatible,
} from '../utils/searchQueryAnalyzer.js';
import { logger } from '../utils/logger.js';
import { AppHttpError } from '../utils/errors.js';
import { isValidUuid } from '../utils/idempotency.js';
import {
  SiteStockService,
  buildVariantSiteStocksSubquerySql,
  normalizeSiteStocksArray,
} from './siteStockService.js';

type Queryable = Pool | PoolClient;

export interface CreateUnitInput {
  unit_name: string;
  conversion_factor?: number;
  is_base_unit?: boolean;
  buy_price?: number;
  sell_price: number;
  wholesale_price?: number | null;
}

export interface CreateVariantInput {
  variant_name: string;
  sku?: string;
  barcode?: string;
  site_id?: string;
  initial_stock?: number;
  min_stock?: number;
  attributes?: Record<string, string>;
  units: CreateUnitInput[];
}

export interface CreateProductInput {
  name: string;
  sku?: string;
  barcode?: string;
  site_id?: string;
  category_id?: string | null;
  brand_id?: string | null; // ID merek dari master `brands`
  brand?: string;           // atau nama merek -> otomatis cari/buat (anti-duplikat)
  supplier_id?: string | null; // ID supplier dari master `suppliers`
  description?: string;
  min_stock_alert?: number;
  has_variants?: boolean;
  variant_options?: string[]; // Daftar nama atribut dinamis (e.g. ['Kemasan', 'Warna'])
  // Dimensi & spesifikasi fisik toko bangunan
  weight?: number | null;
  length?: number | null;
  width?: number | null;
  height?: number | null;
  material?: string | null;
  specifications?: string | null;
  // If simple product (has_variants = false)
  initial_stock?: number;
  min_stock?: number;
  base_unit_name?: string;
  buy_price?: number;
  sell_price?: number;
  wholesale_price?: number;
  units?: CreateUnitInput[];
  // If multi-variant (has_variants = true)
  variants?: CreateVariantInput[];
}

/**
 * Menyensor harga beli (buy_price: null) untuk role tanpa izin (kasir, gudang)
 * dan menghapus array vektor mentah (embedding) & embedding_text dari HTTP response
 */
export function sanitizeAndRedactProduct<
  T extends {
    embedding?: any;
    embedding_text?: any;
    variants?: Array<{ units?: Array<Record<string, any>> }>;
  }
>(product: T, includeBuyPrice: boolean): T {
  if (!product) return product;

  // Hapus array vektor mentah (384 float) dan teks passage internal dari payload HTTP
  const { embedding, embedding_text, ...sanitized } = product as any;

  if (!Array.isArray(sanitized?.variants)) {
    return sanitized as T;
  }

  return {
    ...sanitized,
    variants: sanitized.variants.map((variant: any) => ({
      ...variant,
      ...(variant.site_stocks !== undefined
        ? { site_stocks: normalizeSiteStocksArray(variant.site_stocks, variant.id) }
        : {}),
      units:
        !includeBuyPrice && Array.isArray(variant.units)
          ? variant.units.map((unit: any) => ({ ...unit, buy_price: null }))
          : variant.units,
    })),
  } as T;
}

export class ProductService {
  /**
   * Lookup instan berbasis index B-Tree PostgreSQL untuk UUID (`variant.id` / `product.id`),
   * `barcode`, dan `sku` tanpa melakukan full-table scan pada tabel `products` (Issue #6).
   */
  private static async findExactCodeOrUuidMatches(rawSearch: string): Promise<{
    mode: 'uuid' | 'code' | 'none';
    productIds: string[];
    matchedVariantByProduct: Map<string, string>;
  }> {
    const cleaned = rawSearch.trim();
    const matchedVariantByProduct = new Map<string, string>();
    if (!cleaned) {
      return { mode: 'none', productIds: [], matchedVariantByProduct };
    }

    const isUuidQuery: boolean = isValidUuid(cleaned as unknown);
    if (isUuidQuery) {
      const uuidRes = await query(
        `SELECT product_id, matched_variant_id FROM (
           SELECT pv.product_id, pv.id AS matched_variant_id, 1 AS prio
           FROM product_variants pv
           WHERE pv.id = $1::uuid
           UNION ALL
           SELECT p.id AS product_id, NULL::uuid AS matched_variant_id, 2 AS prio
           FROM products p
           WHERE p.id = $1::uuid
         ) u
         ORDER BY prio ASC`,
        [cleaned.toLowerCase()]
      );
      const productIds: string[] = [];
      for (const row of uuidRes.rows) {
        if (!productIds.includes(row.product_id)) {
          productIds.push(row.product_id);
        }
        if (row.matched_variant_id && !matchedVariantByProduct.has(row.product_id)) {
          matchedVariantByProduct.set(row.product_id, row.matched_variant_id);
        }
      }
      return { mode: 'uuid', productIds, matchedVariantByProduct };
    }

    // Hanya jalankan fast-path kode untuk token tunggal tanpa spasi (kandidat barcode / SKU)
    if (cleaned.length < 2 || /\s/.test(cleaned)) {
      return { mode: 'none', productIds: [], matchedVariantByProduct };
    }

    const codeRes = await query(
      `SELECT product_id, matched_variant_id FROM (
         SELECT pv.product_id, pv.id AS matched_variant_id, 1 AS prio
         FROM product_variants pv
         WHERE pv.barcode IS NOT NULL AND BTRIM(pv.barcode) <> '' AND LOWER(BTRIM(pv.barcode)) = LOWER($1)
         UNION ALL
         SELECT p.id AS product_id, NULL::uuid AS matched_variant_id, 2 AS prio
         FROM products p
         WHERE p.barcode IS NOT NULL AND BTRIM(p.barcode) <> '' AND LOWER(BTRIM(p.barcode)) = LOWER($1)
         UNION ALL
         SELECT pv.product_id, pv.id AS matched_variant_id, 3 AS prio
         FROM product_variants pv
         WHERE pv.sku IS NOT NULL AND BTRIM(pv.sku) <> '' AND LOWER(BTRIM(pv.sku)) = LOWER($1)
         UNION ALL
         SELECT p.id AS product_id, NULL::uuid AS matched_variant_id, 4 AS prio
         FROM products p
         WHERE p.sku IS NOT NULL AND BTRIM(p.sku) <> '' AND LOWER(BTRIM(p.sku)) = LOWER($1)
       ) c
       ORDER BY prio ASC`,
      [cleaned]
    );

    if (codeRes.rows.length === 0) {
      return { mode: 'none', productIds: [], matchedVariantByProduct };
    }

    const productIds: string[] = [];
    for (const row of codeRes.rows) {
      if (!productIds.includes(row.product_id)) {
        productIds.push(row.product_id);
      }
      if (row.matched_variant_id && !matchedVariantByProduct.has(row.product_id)) {
        matchedVariantByProduct.set(row.product_id, row.matched_variant_id);
      }
    }
    return { mode: 'code', productIds, matchedVariantByProduct };
  }

  /**
   * List all products with variant counts, total stock, category info, and low stock status
   * Mendukung Hybrid Semantic Search (BM25 Keyword + Xenova/multilingual-e5-small + RRF)
   */
  static async getProducts(
    filters?: {
      search?: string;
      searchMode?: 'hybrid' | 'keyword' | 'semantic';
      mode?: 'hybrid' | 'keyword' | 'semantic';
      categoryId?: string;
      brand?: string;
      stockStatus?: 'all' | 'low' | 'out' | 'normal';
      saleStatus?: 'all' | 'active' | 'inactive';
      hasBarcode?: boolean;
      updatedSince?: string;
      limit?: number;
      offset?: number;
      minScore?: number;
    },
    options?: { includeBuyPrice?: boolean; waitForReranker?: boolean }
  ) {
    const searchMode = filters?.searchMode || filters?.mode || 'keyword';
    const rawSearch = (filters?.search || '').trim();
    const isSearching = rawSearch.length > 0;
    const preAnalyzed = isSearching ? analyzeSearchQuery(rawSearch) : null;

    let parsedUpdatedSince: Date | null = null;
    if (filters?.updatedSince !== undefined && String(filters.updatedSince).trim() !== '') {
      const candidate = new Date(String(filters.updatedSince).trim());
      if (Number.isNaN(candidate.getTime())) {
        throw new AppHttpError(
          400,
          'Format parameter updated_since tidak valid. Gunakan timestamp ISO-8601 (mis. 2026-01-01T00:00:00.000Z).',
          'INVALID_UPDATED_SINCE'
        );
      }
      parsedUpdatedSince = candidate;
    }

    // Issue #6: Jalankan lookup index B-Tree sebelum query utama agar scan barcode, SKU,
    // maupun `variant.id` / `product.id` tidak melakukan full-table scan di PostgreSQL/Node.js.
    let exactMatchLookup: {
      mode: 'uuid' | 'code' | 'none';
      productIds: string[];
      matchedVariantByProduct: Map<string, string>;
    } = { mode: 'none', productIds: [], matchedVariantByProduct: new Map() };

    if (isSearching) {
      exactMatchLookup = await this.findExactCodeOrUuidMatches(rawSearch);
      // Jika input valid UUID namun tidak ditemukan di DB, langsung kembalikan kosong tanpa full scan
      if (exactMatchLookup.mode === 'uuid' && exactMatchLookup.productIds.length === 0) {
        return [];
      }
    }

    const params: any[] = [];
    const conditions: string[] = [];

    const canRestrictToExactSqlIds =
      exactMatchLookup.productIds.length > 0 &&
      (exactMatchLookup.mode === 'uuid' ||
        preAnalyzed?.intentType === 'code_or_sku' ||
        !preAnalyzed?.headNoun);

    if (canRestrictToExactSqlIds) {
      params.push(exactMatchLookup.productIds);
      conditions.push(`p.id = ANY($${params.length}::uuid[])`);
    }

    if (filters?.categoryId) {
      params.push(filters.categoryId);
      // Include child categories recursively
      conditions.push(`p.category_id IN (
        WITH RECURSIVE cat_tree AS (
          SELECT id FROM categories WHERE id = $${params.length}
          UNION ALL
          SELECT c.id FROM categories c JOIN cat_tree ct ON c.parent_id = ct.id
        )
        SELECT id FROM cat_tree
      )`);
    }

    if (filters?.brand) {
      params.push(filters.brand.toLowerCase());
      conditions.push(`LOWER(b.name) = $${params.length}`);
    }

    if (filters?.saleStatus && filters.saleStatus !== 'all') {
      if (filters.saleStatus === 'active') {
        conditions.push(`p.is_active = TRUE`);
      } else if (filters.saleStatus === 'inactive') {
        conditions.push(`p.is_active = FALSE`);
      }
    }

    if (parsedUpdatedSince) {
      params.push(parsedUpdatedSince.toISOString());
      const tsParam = `$${params.length}::timestamptz`;
      conditions.push(`(
        p.updated_at >= ${tsParam}
        OR EXISTS (
          SELECT 1 FROM product_variants pv_ts
          WHERE pv_ts.product_id = p.id AND pv_ts.updated_at >= ${tsParam}
        )
        OR EXISTS (
          SELECT 1 FROM variant_units vu_ts
          JOIN product_variants pv_vu ON pv_vu.id = vu_ts.variant_id
          WHERE pv_vu.product_id = p.id AND vu_ts.updated_at >= ${tsParam}
        )
        OR EXISTS (
          SELECT 1 FROM variant_locations vl_ts
          JOIN product_variants pv_vl ON pv_vl.id = vl_ts.variant_id
          WHERE pv_vl.product_id = p.id AND vl_ts.updated_at >= ${tsParam}
        )
        OR EXISTS (
          SELECT 1 FROM site_variant_stocks svs_ts
          JOIN product_variants pv_svs ON pv_svs.id = svs_ts.variant_id
          WHERE pv_svs.product_id = p.id AND svs_ts.updated_at >= ${tsParam}
        )
      )`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const sql = `
      SELECT 
        p.*,
        c.name as category_name,
        b.name as brand,
        s.name as supplier_name,
        s.code as supplier_code,
        COALESCE(SUM(pv.current_stock), 0)::numeric as total_stock,
        COALESCE(SUM(COALESCE(pv.reserved_stock, 0)), 0)::numeric as total_reserved_stock,
        COALESCE(SUM(pv.current_stock - COALESCE(pv.reserved_stock, 0)), 0)::numeric as total_available_stock,
        COUNT(pv.id)::int as variant_count,
        BOOL_OR(pv.current_stock <= pv.min_stock) as has_low_stock,
        BOOL_OR(pv.current_stock <= 0) as has_out_of_stock,
        COALESCE(
          BOOL_OR(NULLIF(BTRIM(pv.barcode), '') IS NULL AND NULLIF(BTRIM(p.barcode), '') IS NULL),
          NULLIF(BTRIM(p.barcode), '') IS NULL
        ) as has_unbarcoded_variant,
        (
          NULLIF(BTRIM(p.barcode), '') IS NOT NULL
          OR COALESCE(BOOL_OR(NULLIF(BTRIM(pv.barcode), '') IS NOT NULL), FALSE)
        ) as has_any_barcode,
        (
          SELECT json_agg(
            json_build_object(
              'id', pv2.id,
              'variant_name', pv2.variant_name,
              'sku', pv2.sku,
              'barcode', pv2.barcode,
              'current_stock', pv2.current_stock,
              'reserved_stock', COALESCE(pv2.reserved_stock, 0),
              'available_stock', (pv2.current_stock - COALESCE(pv2.reserved_stock, 0)),
              'min_stock', pv2.min_stock,
              'is_active', pv2.is_active,
              'attributes', COALESCE(pv2.attributes, '{}'::jsonb),
              'site_stocks', ${buildVariantSiteStocksSubquerySql('pv2')},
              'units', (
                SELECT json_agg(
                  json_build_object(
                    'id', vu.id,
                    'unit_name', vu.unit_name,
                    'conversion_factor', vu.conversion_factor,
                    'is_base_unit', vu.is_base_unit,
                    'buy_price', vu.buy_price,
                    'sell_price', vu.sell_price,
                    'wholesale_price', vu.wholesale_price
                  ) ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
                ) FROM variant_units vu WHERE vu.variant_id = pv2.id
              )
            ) ORDER BY pv2.created_at ASC
          )
          FROM product_variants pv2
          WHERE pv2.product_id = p.id
        ) as variants
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN brands b ON p.brand_id = b.id
      LEFT JOIN suppliers s ON p.supplier_id = s.id
      LEFT JOIN product_variants pv ON p.id = pv.product_id
      ${whereClause}
      GROUP BY p.id, c.name, b.name, s.name, s.code
      ORDER BY p.created_at DESC
    `;

    const res = await query(sql, params);
    let rows = res.rows;

    if (filters?.stockStatus && filters.stockStatus !== 'all') {
      if (filters.stockStatus === 'low') {
        rows = rows.filter((r) => r.has_low_stock && Number(r.total_stock) > 0);
      } else if (filters.stockStatus === 'out') {
        // Issue #9: cek stok habis di level per-varian (bukan hanya total stok produk induk)
        rows = rows.filter((r) => Boolean(r.has_out_of_stock) || Number(r.total_stock) <= 0);
      } else if (filters.stockStatus === 'normal') {
        rows = rows.filter((r) => !r.has_low_stock && !r.has_out_of_stock && Number(r.total_stock) > 0);
      }
    }

    if (typeof filters?.hasBarcode === 'boolean') {
      if (filters.hasBarcode === false) {
        // Issue #9 / A4: material curah / tanpa barcode pabrik pada induk maupun minimal 1 varian
        rows = rows.filter((r) => {
          if (Array.isArray(r.variants) && r.variants.length > 0) {
            return Boolean(r.has_unbarcoded_variant);
          }
          return !(r.barcode && String(r.barcode).trim());
        });
      } else {
        rows = rows.filter((r) => Boolean(r.has_any_barcode));
      }
    }

    // Jika ada parameter kueri pencarian, terapkan Query Intent Routing + Hybrid Gating + RRF + Guard + Reranker
    if (isSearching) {
      const qLower = rawSearch.toLowerCase();
      const productIds = rows.map((r) => r.id);
      const analyzed = preAnalyzed || analyzeSearchQuery(rawSearch);

      // 1. Keyword scoring (Word-Boundary + Exact Synonyms + Fuzzy Typo; Intent Synonyms hanya untuk hybrid/semantic)
      const kwMap = new Map<
        string,
        {
          score: number;
          directScore: number;
          matchedTerms: string[];
          isExact: boolean;
        }
      >();
      let hasExactMatch = false;
      let strongKwCount = 0;

      for (const p of rows) {
        const kw = scoreKeywordMatch(p, rawSearch, {
          includeIntentSynonyms:
            searchMode !== 'keyword' && analyzed.intentType === 'descriptive_intent',
          includeFuzzy: true,
        });
        const pId = String(p.id || '').toLowerCase();
        const pSku = (p.sku || '').trim().toLowerCase();
        const pBarcode = (p.barcode || '').trim().toLowerCase();
        const pName = (p.name || '').trim().toLowerCase();
        const variantExact =
          Array.isArray(p.variants) &&
          p.variants.some(
            (v: any) =>
              (v.id && String(v.id).toLowerCase() === qLower) ||
              (v.sku && String(v.sku).trim().toLowerCase() === qLower) ||
              (v.barcode && String(v.barcode).trim().toLowerCase() === qLower)
          );
        const isExact =
          pId === qLower ||
          pSku === qLower ||
          pBarcode === qLower ||
          pName === qLower ||
          variantExact;
        if (isExact) hasExactMatch = true;
        if (isExact || kw.directScore >= 140) strongKwCount++;

        kwMap.set(p.id, {
          score: isExact ? Math.max(kw.score, 500) : kw.score,
          directScore: isExact ? Math.max(kw.directScore, 500) : kw.directScore,
          matchedTerms: kw.matchedTerms,
          isExact,
        });
      }

      // 2. Hybrid Gating: Tentukan bobot dinamis, topK, dan Z-score multiplier berdasarkan intentType
      let shouldRunSemantic = searchMode !== 'keyword' && !canRestrictToExactSqlIds;
      let wKw = 1.0;
      let wSem = 0.0;
      let semTopK = 12;
      let semZMultiplier = EmbeddingService.Z_SCORE_MULTIPLIER;
      let semRelativeGap = EmbeddingService.RAW_CUTOFF_RELATIVE_GAP;

      if (searchMode === 'hybrid') {
        if (analyzed.intentType === 'code_or_sku') {
          // SKU / Barcode: jangan nyalakan semantik jika sudah ada kecocokan langsung
          shouldRunSemantic = strongKwCount === 0 && !hasExactMatch;
          wKw = 1.0;
          wSem = shouldRunSemantic ? 0.5 : 0.0;
          semTopK = 5;
          semZMultiplier = 2.0;
          semRelativeGap = 0.020;
        } else if (analyzed.intentType === 'short_exact') {
          if (strongKwCount >= 3) {
            wKw = 1.0;
            wSem = 0.35;
            semTopK = 8;
            semZMultiplier = 1.9;
            semRelativeGap = 0.022;
          } else {
            wKw = 1.0;
            wSem = 0.75;
            semTopK = 12;
            semZMultiplier = 1.65;
            semRelativeGap = 0.028;
          }
        } else if (analyzed.intentType === 'attribute_specific') {
          wKw = 1.0;
          wSem = 0.60;
          semTopK = 12;
          semZMultiplier = 1.7;
          semRelativeGap = 0.026;
        } else {
          // descriptive_intent (kueri masalah/kebutuhan >= 2 kata)
          wKw = 0.85;
          wSem = 1.0;
          semTopK = 15;
          semZMultiplier = 1.6;
          semRelativeGap = 0.028;
        }
      } else if (searchMode === 'semantic') {
        wKw = 0.25;
        wSem = 1.0;
        semTopK = 15;
        semZMultiplier = 1.65;
        semRelativeGap = 0.028;
      }

      // 3. Semantic vector search dengan Adaptive Z-Score Cutoff
      const semanticMap = new Map<string, SemanticSearchResult>();
      if (shouldRunSemantic) {
        try {
          const semResults = await EmbeddingService.searchSimilarProducts(rawSearch, {
            candidateIds: productIds,
            topK: semTopK,
            minSimilarity: filters?.minScore,
            hasExactMatch: hasExactMatch || strongKwCount >= 3,
            zMultiplier: semZMultiplier,
            relativeGap: semRelativeGap,
          });
          for (const s of semResults) {
            semanticMap.set(s.productId, s);
          }
        } catch (err: any) {
          logger.warn('AI_EMBEDDING', `Gagal pencarian semantik, melanjutkan dengan leksikal: ${err.message}`);
        }
      }

      // 4. Peringkatkan urutan keyword (Dense Ranking: skor sama mendapat peringkat sama)
      const sortedByKw = [...rows]
        .map((p) => ({ id: p.id, score: kwMap.get(p.id)?.score || 0 }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score);

      const kwRankMap = new Map<string, number>();
      let currentRank = 1;
      for (let i = 0; i < sortedByKw.length; i++) {
        if (i > 0 && sortedByKw[i].score < sortedByKw[i - 1].score) {
          currentRank = i + 1;
        }
        kwRankMap.set(sortedByKw[i].id, currentRank);
      }

      // 5. Hitung Skor RRF + Hard Attribute Guard + Head-Noun Guard
      const k = 60;
      let scoredProducts: Array<any> = [];

      for (const p of rows) {
        const kw = kwMap.get(p.id);
        const sem = semanticMap.get(p.id);
        const kwRank = kwRankMap.get(p.id);
        const semRank = sem?.rank;

        const kwScore = kw?.score || 0;
        const directScore = kw?.directScore || 0;
        const isExact = Boolean(kw?.isExact);

        // Abaikan produk yang sama sekali tidak cocok leksikal maupun semantik
        if (kwScore <= 0 && !sem) {
          continue;
        }

        // Di mode semantic murni: jika tidak lolos semantik DAN hanya kecocokan leksikal lemah, abaikan
        if (searchMode === 'semantic' && !sem && !isExact && directScore < 160) {
          continue;
        }

        // Di mode hybrid saat sudah ada banyak kecocokan leksikal kuat untuk kueri pendek,
        // syaratkan kandidat murni semantik (directScore === 0) punya zScore sangat tinggi
        if (
          searchMode === 'hybrid' &&
          analyzed.intentType === 'short_exact' &&
          strongKwCount >= 3 &&
          kwScore === 0 &&
          sem &&
          sem.zScore < 2.2
        ) {
          continue;
        }

        // Evaluasi Hard Attribute Guard (ukuran/dimensi/berat spesifik seperti 10mm, 1/2", 40kg)
        const variantNamesText = Array.isArray(p.variants)
          ? p.variants.map((v: any) => v.variant_name || '').join(' ')
          : '';
        const productAttrText = `${p.name || ''} ${p.specifications || ''} ${variantNamesText}`;
        const attrCheck = analyzed.hasNumericConstraint
          ? evaluateAttributeCompatibility(analyzed.attributes, productAttrText)
          : { status: 'neutral' as const, matchedCount: 0, conflictCount: 0 };

        if (analyzed.hasNumericConstraint && attrCheck.status === 'conflict' && !isExact) {
          // Drop kandidat murni semantik yang ukurannya bertentangan
          if (directScore === 0 || (searchMode === 'semantic' && !kwRank)) {
            continue;
          }
        }

        // Evaluasi Indonesian Head-Noun Guard (Hukum DM: "cat besi" -> inti "cat", "besi 10mm" -> inti "besi")
        // Menolak produk yang tipe utamanya berbeda (misal "Cat Besi" / "Mata Bor Besi" untuk kueri "besi 10mm")
        let headNounMatched = true;
        if (analyzed.headNoun && analyzed.headNounVariants.length > 0 && !isExact) {
          headNounMatched = isProductHeadCompatible(
            analyzed.headNounVariants,
            p.name || '',
            p.category_name
          );

          // Drop kandidat murni semantik yang tidak cocok kata inti utamanya
          if (!headNounMatched && directScore === 0) {
            continue;
          }
        }

        // Reciprocal Rank Fusion (hitung dengan presisi floating point penuh)
        let rawRrfScore = 0;
        if (kwRank) {
          rawRrfScore += wKw * (1 / (k + kwRank));
        }
        if (semRank) {
          rawRrfScore += wSem * (1 / (k + semRank));
        }

        // Penyesuaian skor dari Hard Attribute Guard
        if (analyzed.hasNumericConstraint) {
          if (attrCheck.status === 'match') {
            rawRrfScore += 0.012;
          } else if (attrCheck.status === 'conflict' && !isExact) {
            rawRrfScore *= 0.25;
          }
        }

        // Penyesuaian skor dari Head-Noun Guard (turunkan drastis jika hanya cocok kata penjelas)
        if (!headNounMatched && !isExact) {
          rawRrfScore *= 0.18;
        }

        // Exact match boost (SKU / Barcode / Nama persis mendapat prioritas tertinggi mutlak)
        if (isExact) {
          rawRrfScore += 1000;
        }

        // Tentukan match_type & similarity_score
        let matchType: 'exact' | 'hybrid' | 'semantic' | 'keyword' = 'keyword';
        let displayScore = 0.70;

        if (isExact) {
          matchType = 'exact';
          displayScore = 1.0;
        } else if (kwScore > 0 && sem) {
          matchType = 'hybrid';
          displayScore = sem.similarityScore;
        } else if (sem) {
          matchType = 'semantic';
          displayScore = sem.similarityScore;
        } else {
          matchType = 'keyword';
          displayScore = Math.min(0.99, Math.round((0.70 + Math.min(kwScore, 300) / 1000) * 100) / 100);
        }

        scoredProducts.push({
          ...p,
          matched_variant_id: exactMatchLookup.matchedVariantByProduct.get(p.id) ?? null,
          match_type: matchType,
          similarity_score: displayScore,
          rrf_score: Math.round(rawRrfScore * 10000) / 10000,
          _raw_rrf_score: rawRrfScore,
          _kw_score: kwScore,
          _direct_score: directScore,
          _is_exact: isExact,
          _head_noun_matched: headNounMatched,
          _attr_status: attrCheck.status,
          matched_terms: kw?.matchedTerms || [],
        });
      }

      // Post-filter Head-Noun Guard:
      // Jika kueri memiliki Head-Noun (misal "cat besi") dan ada produk yang cocok Head-Noun tersebut,
      // buang kandidat non-eksak yang tidak cocok Head-Noun (misal "Besi Beton") agar tidak mengotori hasil.
      if (analyzed.headNoun && scoredProducts.some((item) => item._head_noun_matched)) {
        scoredProducts = scoredProducts.filter(
          (item) => item._is_exact || item._head_noun_matched
        );
      }

      // Post-filter Hard Attribute Guard:
      // Jika kueri mensyaratkan ukuran spesifik dan ada produk yang ukurannya cocok persis,
      // buang kandidat yang ukurannya jelas bertentangan (misal "pipa 4 inch" tidak menampilkan "pipa 1/2 inch").
      if (
        analyzed.hasNumericConstraint &&
        scoredProducts.some((item) => item._attr_status === 'match')
      ) {
        scoredProducts = scoredProducts.filter(
          (item) => item._is_exact || item._attr_status !== 'conflict'
        );
      }

      const sortScored = (list: Array<any>) => {
        list.sort((a, b) => {
          if (b._raw_rrf_score !== a._raw_rrf_score) {
            return b._raw_rrf_score - a._raw_rrf_score;
          }
          if (b._kw_score !== a._kw_score) {
            return b._kw_score - a._kw_score;
          }
          if ((b.similarity_score || 0) !== (a.similarity_score || 0)) {
            return (b.similarity_score || 0) - (a.similarity_score || 0);
          }
          return a.name.localeCompare(b.name);
        });
      };

      // Urutkan sementara sebelum Tahap 3 (Cross-Encoder Reranker)
      sortScored(scoredProducts);

      // 6. Tahap 3: Local Cross-Encoder Reranker (Two-Stage Retrieval, jika RERANKER_ENABLED=true)
      const isSingleStrongDirect =
        scoredProducts.length === 1 &&
        (scoredProducts[0]._is_exact || scoredProducts[0]._direct_score >= 200);

      if (
        searchMode !== 'keyword' &&
        RerankerService.isEnabled() &&
        scoredProducts.length > 0 &&
        !isSingleStrongDirect &&
        !(analyzed.intentType === 'code_or_sku' && hasExactMatch)
      ) {
        const topKForRerank = RerankerService.getTopK();
        const minRerankScore = RerankerService.getMinScore();
        const rerankSlice = scoredProducts.slice(0, topKForRerank);

        const rerankInput = rerankSlice.map((item) => ({
          id: item.id,
          text: EmbeddingService.getPassageText(item.id) || buildProductPassage(item),
        }));

        const rerankScores = await RerankerService.rerank(rawSearch, rerankInput, {
          waitForLoad: options?.waitForReranker,
        });

        if (rerankScores && rerankScores.size > 0) {
          // Normalisasi skor RRF non-exact untuk digabung proporsional dengan skor sigmoid Cross-Encoder
          const nonExactRrfValues = rerankSlice
            .filter((item) => !item._is_exact)
            .map((item) => item._raw_rrf_score);
          const maxRrf = nonExactRrfValues.length > 0 ? Math.max(...nonExactRrfValues, 0.0001) : 1;

          const rerankedList: Array<any> = [];
          for (const item of scoredProducts) {
            const rr = rerankScores.get(item.id);
            if (!rr) {
              // Pertahankan item di luar Top-K HANYA jika punya kecocokan leksikal langsung yang kuat
              if (item._is_exact || item._direct_score >= 120) {
                rerankedList.push(item);
              }
              continue;
            }

            // Hard Drop: buang kandidat murni semantik / tidak terkoroborasi yang ditolak Cross-Encoder
            // (Contoh: "obat sakit kepala" -> "Damdex Obat Cor" memiliki _kw_score = 0 & rr.score < 0.25 -> DROP)
            // Kandidat hybrid yang terkoroborasi kamus domain + E5 tetap dipertahankan & diurutkan ulang.
            if (!item._is_exact && item._kw_score < 35 && rr.score < minRerankScore) {
              continue;
            }

            const baseNorm = item._is_exact ? 1 : item._raw_rrf_score / maxRrf;
            const blended = item._is_exact
              ? 1000 + rr.score
              : 0.45 * baseNorm + 0.55 * rr.score;

            const calibratedDisplay = item._is_exact
              ? 1.0
              : Math.min(
                  0.99,
                  Math.max(
                    item.similarity_score && rr.score < minRerankScore ? item.similarity_score : 0.60,
                    Math.round(rr.score * 100) / 100
                  )
                );

            rerankedList.push({
              ...item,
              rerank_score: rr.score,
              similarity_score:
                item.match_type === 'semantic' || item.match_type === 'hybrid'
                  ? calibratedDisplay
                  : item.similarity_score,
              rrf_score: Math.round(blended * 10000) / 10000,
              _raw_rrf_score: blended,
            });
          }

          scoredProducts = rerankedList;
          sortScored(scoredProducts);
        }
      }

      // Bersihkan properti penunjang sorting internal
      rows = scoredProducts.map(
        ({
          _raw_rrf_score,
          _kw_score,
          _direct_score,
          _is_exact,
          _head_noun_matched,
          _attr_status,
          ...rest
        }) => rest
      );
    }

    if (filters?.limit && filters.limit > 0) {
      const offset = filters.offset && filters.offset > 0 ? filters.offset : 0;
      rows = rows.slice(offset, offset + filters.limit);
    }

    const includeBuyPrice = options?.includeBuyPrice ?? true;
    return rows.map((row) => sanitizeAndRedactProduct(row, includeBuyPrice));
  }

  /**
   * Delta Sync Katalog Efisien untuk Cermin SQLite Mobile (Issue #20):
   * - Mengambil `server_time` langsung dari PostgreSQL agar bebas clock skew perangkat.
   * - Mendukung full bootstrap sync (tanpa `updated_since`) maupun delta sync (`?updated_since=`).
   * - Keyset cursor pagination `(effective_updated_at, p.id)` agar stabil dan cepat.
   * - Mengembalikan `deleted_product_ids` & `deleted_variant_ids` dari `catalog_tombstones`.
   */
  static async getCatalogDeltaSync(
    params?: {
      updatedSince?: string;
      cursor?: string;
      limit?: number;
      includeMasters?: boolean;
    },
    options?: { includeBuyPrice?: boolean }
  ) {
    const includeBuyPrice = options?.includeBuyPrice ?? true;

    let parsedUpdatedSince: Date | null = null;
    if (params?.updatedSince !== undefined && String(params.updatedSince).trim() !== '') {
      const candidate = new Date(String(params.updatedSince).trim());
      if (Number.isNaN(candidate.getTime())) {
        throw new AppHttpError(
          400,
          'Format parameter updated_since tidak valid. Gunakan timestamp ISO-8601.',
          'INVALID_UPDATED_SINCE'
        );
      }
      parsedUpdatedSince = candidate;
    }

    let parsedCursor: { updated_at: string; id: string } | null = null;
    if (params?.cursor !== undefined && String(params.cursor).trim() !== '') {
      try {
        const decoded = JSON.parse(
          Buffer.from(String(params.cursor).trim(), 'base64url').toString('utf8')
        );
        const cursorDate = new Date(String(decoded?.updated_at ?? ''));
        const cursorId = String(decoded?.id ?? '').trim();
        if (Number.isNaN(cursorDate.getTime()) || !isValidUuid(cursorId)) {
          throw new Error('Invalid cursor structure');
        }
        parsedCursor = { updated_at: cursorDate.toISOString(), id: cursorId };
      } catch {
        throw new AppHttpError(400, 'Format parameter cursor tidak valid.', 'INVALID_SYNC_CURSOR');
      }
    }

    const rawLimit = params?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(Math.floor(rawLimit), 500)
        : 250;

    const syncMode: 'full' | 'delta' = parsedUpdatedSince ? 'delta' : 'full';
    const shouldIncludeMasters =
      params?.includeMasters !== undefined
        ? params.includeMasters
        : !parsedCursor && syncMode === 'full';

    // Ambil server_time DB terlebih dahulu agar perubahan paralel tidak terlewat
    const timeRes = await query('SELECT CURRENT_TIMESTAMP AS server_time');
    const serverTime = new Date(timeRes.rows[0].server_time).toISOString();

    const queryParams: any[] = [];
    const whereParts: string[] = [];

    if (parsedUpdatedSince) {
      queryParams.push(parsedUpdatedSince.toISOString());
      whereParts.push(`effective_updated_at >= $${queryParams.length}::timestamptz`);
    }

    if (parsedCursor) {
      queryParams.push(parsedCursor.updated_at);
      const tsIdx = queryParams.length;
      queryParams.push(parsedCursor.id);
      const idIdx = queryParams.length;
      whereParts.push(`(effective_updated_at, id) > ($${tsIdx}::timestamptz, $${idIdx}::uuid)`);
    }

    const filterClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
    const limitPlusOne = limit + 1;

    // CTE menghitung effective_updated_at per produk (mencakup produk, varian, satuan, & lokasi rak)
    const baseCte = `
      WITH product_changes AS (
        SELECT
          p.id,
          GREATEST(
            p.updated_at,
            COALESCE(
              (SELECT MAX(pv_t.updated_at) FROM product_variants pv_t WHERE pv_t.product_id = p.id),
              p.updated_at
            ),
            COALESCE(
              (
                SELECT MAX(vu_t.updated_at)
                FROM variant_units vu_t
                JOIN product_variants pv_u ON pv_u.id = vu_t.variant_id
                WHERE pv_u.product_id = p.id
              ),
              p.updated_at
            ),
            COALESCE(
              (
                SELECT MAX(vl_t.updated_at)
                FROM variant_locations vl_t
                JOIN product_variants pv_l ON pv_l.id = vl_t.variant_id
                WHERE pv_l.product_id = p.id
              ),
              p.updated_at
            ),
            COALESCE(
              (
                SELECT MAX(svs_t.updated_at)
                FROM site_variant_stocks svs_t
                JOIN product_variants pv_s ON pv_s.id = svs_t.variant_id
                WHERE pv_s.product_id = p.id
              ),
              p.updated_at
            )
          ) AS effective_updated_at
        FROM products p
      )
    `;

    // Hitung total berubah (hanya berdasarkan updated_since, bukan cursor) untuk progress UI
    const countParams: any[] = [];
    const countWhere = parsedUpdatedSince
      ? (() => {
          countParams.push(parsedUpdatedSince.toISOString());
          return `WHERE effective_updated_at >= $1::timestamptz`;
        })()
      : '';

    const countRes = await query(
      `${baseCte} SELECT COUNT(*)::int AS total FROM product_changes ${countWhere}`,
      countParams
    );
    const totalChangedProducts = Number(countRes.rows[0]?.total || 0);

    queryParams.push(limitPlusOne);
    const limitIdx = queryParams.length;

    const pageRes = await query(
      `
      ${baseCte},
      selected_page AS (
        SELECT id, effective_updated_at
        FROM product_changes
        ${filterClause}
        ORDER BY effective_updated_at ASC, id ASC
        LIMIT $${limitIdx}
      )
      SELECT
        p.*,
        sp.effective_updated_at,
        c.name AS category_name,
        b.name AS brand,
        s.name AS supplier_name,
        s.code AS supplier_code,
        COALESCE(SUM(pv.current_stock), 0)::numeric AS total_stock,
        COALESCE(SUM(COALESCE(pv.reserved_stock, 0)), 0)::numeric AS total_reserved_stock,
        COALESCE(SUM(pv.current_stock - COALESCE(pv.reserved_stock, 0)), 0)::numeric AS total_available_stock,
        COUNT(pv.id)::int AS variant_count,
        COALESCE(BOOL_OR(pv.current_stock <= pv.min_stock), FALSE) AS has_low_stock,
        COALESCE(BOOL_OR(pv.current_stock <= 0), FALSE) AS has_out_of_stock,
        COALESCE(
          BOOL_OR(NULLIF(BTRIM(pv.barcode), '') IS NULL AND NULLIF(BTRIM(p.barcode), '') IS NULL),
          NULLIF(BTRIM(p.barcode), '') IS NULL
        ) AS has_unbarcoded_variant,
        (
          NULLIF(BTRIM(p.barcode), '') IS NOT NULL
          OR COALESCE(BOOL_OR(NULLIF(BTRIM(pv.barcode), '') IS NOT NULL), FALSE)
        ) AS has_any_barcode,
        COALESCE(
          (
            SELECT json_agg(
              json_build_object(
                'id', pv2.id,
                'product_id', pv2.product_id,
                'variant_name', pv2.variant_name,
                'sku', pv2.sku,
                'barcode', pv2.barcode,
                'current_stock', pv2.current_stock,
                'reserved_stock', COALESCE(pv2.reserved_stock, 0),
                'available_stock', (pv2.current_stock - COALESCE(pv2.reserved_stock, 0)),
                'min_stock', pv2.min_stock,
                'is_active', pv2.is_active,
                'attributes', COALESCE(pv2.attributes, '{}'::jsonb),
                'created_at', pv2.created_at,
                'updated_at', pv2.updated_at,
                'site_stocks', ${buildVariantSiteStocksSubquerySql('pv2')},
                'units', COALESCE(
                  (
                    SELECT json_agg(
                      json_build_object(
                        'id', vu.id,
                        'variant_id', vu.variant_id,
                        'unit_name', vu.unit_name,
                        'conversion_factor', vu.conversion_factor,
                        'is_base_unit', vu.is_base_unit,
                        'buy_price', vu.buy_price,
                        'sell_price', vu.sell_price,
                        'wholesale_price', vu.wholesale_price
                      ) ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
                    )
                    FROM variant_units vu
                    WHERE vu.variant_id = pv2.id
                  ),
                  '[]'::json
                ),
                'locations', COALESCE(
                  (
                    SELECT json_agg(
                      json_build_object(
                        'assignment_id', vl.id,
                        'location_id', wl.id,
                        'code', wl.code,
                        'name', wl.name,
                        'location_type', wl.location_type,
                        'zone_group', wl.zone_group,
                        'is_active', wl.is_active,
                        'is_primary', vl.is_primary,
                        'placement_note', vl.placement_note
                      ) ORDER BY vl.is_primary DESC, wl.is_active DESC, wl.code ASC
                    )
                    FROM variant_locations vl
                    JOIN warehouse_locations wl ON wl.id = vl.location_id
                    WHERE vl.variant_id = pv2.id
                  ),
                  '[]'::json
                )
              ) ORDER BY pv2.created_at ASC
            )
            FROM product_variants pv2
            WHERE pv2.product_id = p.id
          ),
          '[]'::json
        ) AS variants
      FROM selected_page sp
      JOIN products p ON p.id = sp.id
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN brands b ON p.brand_id = b.id
      LEFT JOIN suppliers s ON p.supplier_id = s.id
      LEFT JOIN product_variants pv ON p.id = pv.product_id
      GROUP BY p.id, sp.effective_updated_at, c.name, b.name, s.name, s.code
      ORDER BY sp.effective_updated_at ASC, p.id ASC
      `,
      queryParams
    );

    const hasMore = pageRes.rows.length > limit;
    const slicedRows = hasMore ? pageRes.rows.slice(0, limit) : pageRes.rows;

    let nextCursor: string | null = null;
    if (hasMore && slicedRows.length > 0) {
      const last = slicedRows[slicedRows.length - 1];
      nextCursor = Buffer.from(
        JSON.stringify({
          updated_at: new Date(last.effective_updated_at).toISOString(),
          id: last.id,
        }),
        'utf8'
      ).toString('base64url');
    }

    const products = slicedRows.map((row) => {
      const sanitized = sanitizeAndRedactProduct(row, includeBuyPrice);
      return {
        ...sanitized,
        effective_updated_at: new Date(row.effective_updated_at).toISOString(),
      };
    });

    // Ambil tombstones untuk mode delta pada halaman pertama (tanpa cursor)
    let deletedProductIds: string[] = [];
    let deletedVariantIds: string[] = [];
    if (parsedUpdatedSince && !parsedCursor) {
      const tombRes = await query(
        `SELECT DISTINCT entity_type, entity_id
         FROM catalog_tombstones
         WHERE deleted_at >= $1::timestamptz`,
        [parsedUpdatedSince.toISOString()]
      );
      for (const t of tombRes.rows as Array<{ entity_type: string; entity_id: string }>) {
        if (t.entity_type === 'product') {
          deletedProductIds.push(t.entity_id);
        } else if (t.entity_type === 'variant') {
          deletedVariantIds.push(t.entity_id);
        }
      }
    }

    const [categories, brands] = shouldIncludeMasters
      ? await Promise.all([CategoryService.getAllCategories(true), BrandService.getAll()])
      : [undefined, undefined];

    return {
      server_time: serverTime,
      sync_mode: syncMode,
      updated_since: parsedUpdatedSince ? parsedUpdatedSince.toISOString() : null,
      has_more: hasMore,
      next_cursor: nextCursor,
      total_changed_products: totalChangedProducts,
      products,
      deleted_product_ids: deletedProductIds,
      deleted_variant_ids: deletedVariantIds,
      ...(categories !== undefined ? { categories } : {}),
      ...(brands !== undefined ? { brands } : {}),
    };
  }

  /**
   * Get single product detail by ID with all variants & unit pricing
   */
  static async getProductById(id: string, options?: { includeBuyPrice?: boolean }) {
    const sql = `
      SELECT 
        p.*,
        c.name as category_name,
        b.name as brand,
        (
          SELECT json_agg(
            json_build_object(
              'id', pv.id,
              'variant_name', pv.variant_name,
              'sku', pv.sku,
              'barcode', pv.barcode,
              'current_stock', pv.current_stock,
              'reserved_stock', COALESCE(pv.reserved_stock, 0),
              'available_stock', (pv.current_stock - COALESCE(pv.reserved_stock, 0)),
              'min_stock', pv.min_stock,
              'is_active', pv.is_active,
              'attributes', COALESCE(pv.attributes, '{}'::jsonb),
              'site_stocks', ${buildVariantSiteStocksSubquerySql('pv')},
              'units', (
                SELECT json_agg(
                  json_build_object(
                    'id', vu.id,
                    'unit_name', vu.unit_name,
                    'conversion_factor', vu.conversion_factor,
                    'is_base_unit', vu.is_base_unit,
                    'buy_price', vu.buy_price,
                    'sell_price', vu.sell_price,
                    'wholesale_price', vu.wholesale_price
                  ) ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
                ) FROM variant_units vu WHERE vu.variant_id = pv.id
              )
            ) ORDER BY pv.created_at ASC
          )
          FROM product_variants pv
          WHERE pv.product_id = p.id
        ) as variants,
        s.name as supplier_name,
        s.code as supplier_code
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN brands b ON p.brand_id = b.id
      LEFT JOIN suppliers s ON p.supplier_id = s.id
      WHERE p.id = $1
      GROUP BY p.id, c.name, b.name, s.name, s.code
    `;
    const res = await query(sql, [id]);
    const row = res.rows[0] || null;
    if (!row) return null;
    return sanitizeAndRedactProduct(row, options?.includeBuyPrice ?? true);
  }

  /**
   * Instant barcode lookup menggunakan functional B-Tree index (LOWER(BTRIM(barcode))).
   * Prioritas: product_variants.barcode -> products.barcode.
   */
  static async getProductByBarcode(
    rawCode: string,
    options?: { includeBuyPrice?: boolean }
  ) {
    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    if (!code) {
      throw new AppHttpError(400, 'Kode barcode wajib diisi.', 'INVALID_BARCODE');
    }

    const [variantHitsRes, productHitsRes] = await Promise.all([
      query(
        `SELECT pv.id AS variant_id, pv.product_id, pv.variant_name, pv.sku AS variant_sku,
                pv.barcode AS variant_barcode, pv.is_active AS variant_active,
                p.name AS product_name, p.is_active AS product_active
         FROM product_variants pv
         JOIN products p ON p.id = pv.product_id
         WHERE pv.barcode IS NOT NULL
           AND BTRIM(pv.barcode) <> ''
           AND LOWER(BTRIM(pv.barcode)) = LOWER(BTRIM($1))
         ORDER BY pv.is_active DESC, p.is_active DESC, pv.created_at ASC`,
        [code]
      ),
      query(
        `SELECT p.id AS product_id, p.name AS product_name, p.sku AS product_sku,
                p.barcode AS product_barcode, p.is_active AS product_active
         FROM products p
         WHERE p.barcode IS NOT NULL
           AND BTRIM(p.barcode) <> ''
           AND LOWER(BTRIM(p.barcode)) = LOWER(BTRIM($1))
         ORDER BY p.is_active DESC, p.created_at ASC`,
        [code]
      ),
    ]);

    const matches: Array<{
      product_id: string;
      product_name: string;
      variant_id: string | null;
      variant_name: string | null;
      matched_by: 'variant_barcode' | 'product_barcode';
    }> = [];
    const seenProductIdsFromVariants = new Set<string>();

    for (const row of variantHitsRes.rows) {
      seenProductIdsFromVariants.add(row.product_id);
      matches.push({
        product_id: row.product_id,
        product_name: row.product_name,
        variant_id: row.variant_id,
        variant_name: row.variant_name,
        matched_by: 'variant_barcode',
      });
    }

    for (const row of productHitsRes.rows) {
      // Hindari duplikasi jika produk sederhana memiliki barcode sama di products & product_variants
      if (seenProductIdsFromVariants.has(row.product_id)) {
        continue;
      }
      matches.push({
        product_id: row.product_id,
        product_name: row.product_name,
        variant_id: null,
        variant_name: null,
        matched_by: 'product_barcode',
      });
    }

    if (matches.length === 0) {
      return null;
    }

    const primary = matches[0];
    const product = await this.getProductById(primary.product_id, options);
    if (!product) {
      return null;
    }

    const variantsList: any[] = Array.isArray((product as any).variants)
      ? (product as any).variants
      : [];

    let matchedVariant: any = null;
    if (primary.variant_id) {
      matchedVariant = variantsList.find((v) => v.id === primary.variant_id) || null;
    } else {
      const activeVariants = variantsList.filter((v) => v.is_active !== false);
      if (activeVariants.length === 1) {
        matchedVariant = activeVariants[0];
      } else if (variantsList.length === 1) {
        matchedVariant = variantsList[0];
      }
    }

    return {
      barcode: code,
      matched_by: primary.matched_by,
      is_ambiguous: matches.length > 1,
      matched_variant_id: matchedVariant ? matchedVariant.id : null,
      matched_variant: matchedVariant,
      product,
      matches,
    };
  }

  /**
   * Helper to generate unique SKU if not provided
   */
  private static generateSKU(prefix: string): string {
    const cleanPrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4) || 'PRD';
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    return `${cleanPrefix}-${Date.now().toString().slice(-4)}${randomSuffix}`;
  }

  /**
   * Tentukan brand_id produk:
   * - `brand_id` dikirim  -> dipakai langsung (null/'' = tanpa merek)
   * - `brand` (nama) dikirim -> cari merek setara atau buat baru (tidak pernah menduplikasi)
   * - keduanya tidak dikirim -> undefined (tidak diubah)
   */
  private static async resolveBrandId(
    data: { brand_id?: string | null; brand?: string | null },
    db: Queryable
  ): Promise<string | null | undefined> {
    if (data.brand_id !== undefined) return data.brand_id || null;
    if (data.brand !== undefined) {
      if (!data.brand || !String(data.brand).trim()) return null;
      const { brand } = await BrandService.findOrCreate(String(data.brand), db);
      return brand.id;
    }
    return undefined;
  }

  /**
   * Create product: handles single-variant (auto-create variant) or multi-variant
   */
  static async createProduct(
    data: CreateProductInput,
    options?: {
      userId?: string | null;
      createdBy?: string;
      allowBuyPrice?: boolean;
    }
  ) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const allowBuyPrice = options?.allowBuyPrice ?? true;
      const actorId = options?.userId || null;
      const actorName = (options?.createdBy || 'Admin').slice(0, 100);

      const productId = generateUUIDv7();
      const productSku = data.sku || this.generateSKU(data.name);

      const hasVariants = Boolean(
        (data.has_variants || (data.variants && data.variants.length > 0)) &&
        data.variants &&
        data.variants.length > 0
      );

      // Resolve merek: pakai brand_id jika ada, atau cari/buat dari nama (anti-duplikat)
      const brandId = await this.resolveBrandId(data, client);
      const defaultOrRequestedSite = await SiteStockService.resolveTargetSite(client, data.site_id);

      // 1. Insert Product
      await client.query(
        `INSERT INTO products (
          id, name, sku, barcode, category_id, brand_id, supplier_id, description, min_stock_alert, has_variants,
          weight, length, width, height, material, specifications, variant_options
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          productId,
          data.name,
          productSku,
          data.barcode || null,
          data.category_id || null,
          brandId ?? null,
          data.supplier_id || null,
          data.description || null,
          data.min_stock_alert ?? 5,
          hasVariants,
          data.weight !== undefined && data.weight !== null ? Number(data.weight) : null,
          data.length !== undefined && data.length !== null ? Number(data.length) : null,
          data.width !== undefined && data.width !== null ? Number(data.width) : null,
          data.height !== undefined && data.height !== null ? Number(data.height) : null,
          data.material ? String(data.material).trim() : null,
          data.specifications ? String(data.specifications).trim() : null,
          JSON.stringify(data.variant_options || []),
        ]
      );

      // 2. Insert Variants
      if (!hasVariants) {
        // "produk yang tidak memiliki variant. otomatis membuat 1 variant."
        const variantId = generateUUIDv7();
        const variantSku = `${productSku}-STD`;
        const initialStock = Number(data.initial_stock) || 0;
        const minStock = Number(data.min_stock ?? data.min_stock_alert ?? 5);

        await client.query(
          `INSERT INTO product_variants (id, product_id, variant_name, sku, barcode, current_stock, min_stock, attributes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [variantId, productId, 'Standar', variantSku, data.barcode || null, initialStock, minStock, '{}']
        );

        // Satuan harga for single variant
        const baseUnitName = data.base_unit_name || 'Pcs';
        const buyPrice = allowBuyPrice ? Number(data.buy_price) || 0 : 0;
        const sellPrice = Number(data.sell_price) || 0;
        const wholesalePrice = data.wholesale_price ? Number(data.wholesale_price) : null;

        // If multiple units passed for single variant:
        const unitsToInsert = (data.units && data.units.length > 0)
          ? data.units
          : [{
              unit_name: baseUnitName,
              conversion_factor: 1,
              is_base_unit: true,
              buy_price: buyPrice,
              sell_price: sellPrice,
              wholesale_price: wholesalePrice
            }];

        for (const u of unitsToInsert) {
          const unitId = generateUUIDv7();
          await client.query(
            `INSERT INTO variant_units (
              id, variant_id, unit_name, conversion_factor, is_base_unit, buy_price, sell_price, wholesale_price
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              unitId,
              variantId,
              u.unit_name,
              Number(u.conversion_factor) || 1,
              Boolean(u.is_base_unit),
              allowBuyPrice ? Number(u.buy_price) || 0 : 0,
              Number(u.sell_price) || 0,
              u.wholesale_price ? Number(u.wholesale_price) : null
            ]
          );

          await PriceHistoryService.recordChange(client, {
            productId,
            variantId,
            variantUnitId: unitId,
            unitName: u.unit_name,
            supplierId: data.supplier_id || null,
            newBuyPrice: allowBuyPrice ? Number(u.buy_price) || 0 : 0,
            newSellPrice: Number(u.sell_price) || 0,
            newWholesalePrice: u.wholesale_price ? Number(u.wholesale_price) : null,
            changeSource: 'INITIAL_PRICE',
            referenceNo: `INIT-${productSku}`,
            reason: 'Harga awal produk baru',
            userId: actorId,
            createdBy: actorName,
          });
        }

        // Inisialisasi saldo site_variant_stocks + agregat product_variants + log INITIAL_STOCK (jika > 0)
        await SiteStockService.initializeVariantSiteStock(client, {
          productId,
          variantId,
          initialStock,
          targetSite: defaultOrRequestedSite,
          recordMovementIfPositive: true,
          referenceNo: `INIT-${productSku}`,
          notes: 'Stok awal produk baru',
          createdBy: actorName,
          userId: actorId,
        });
      } else {
        // Multi-variant creation
        for (let idx = 0; idx < data.variants!.length; idx++) {
          const v = data.variants![idx];
          const variantId = generateUUIDv7();
          const variantSku = v.sku || `${productSku}-V${idx + 1}`;
          const initialStock = Number(v.initial_stock) || 0;
          const minStock = Number(v.min_stock ?? data.min_stock_alert ?? 5);

          await client.query(
            `INSERT INTO product_variants (id, product_id, variant_name, sku, barcode, current_stock, min_stock, attributes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [variantId, productId, v.variant_name, variantSku, v.barcode || null, initialStock, minStock, JSON.stringify(v.attributes || {})]
          );

          // Units for this variant
          if (v.units && v.units.length > 0) {
            for (const u of v.units) {
              const unitId = generateUUIDv7();
              await client.query(
                `INSERT INTO variant_units (
                  id, variant_id, unit_name, conversion_factor, is_base_unit, buy_price, sell_price, wholesale_price
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [
                  unitId,
                  variantId,
                  u.unit_name,
                  Number(u.conversion_factor) || 1,
                  Boolean(u.is_base_unit),
                  allowBuyPrice ? Number(u.buy_price) || 0 : 0,
                  Number(u.sell_price) || 0,
                  u.wholesale_price ? Number(u.wholesale_price) : null
                ]
              );

              await PriceHistoryService.recordChange(client, {
                productId,
                variantId,
                variantUnitId: unitId,
                unitName: u.unit_name,
                supplierId: data.supplier_id || null,
                newBuyPrice: allowBuyPrice ? Number(u.buy_price) || 0 : 0,
                newSellPrice: Number(u.sell_price) || 0,
                newWholesalePrice: u.wholesale_price ? Number(u.wholesale_price) : null,
                changeSource: 'INITIAL_PRICE',
                referenceNo: `INIT-${variantSku}`,
                reason: 'Harga awal varian baru',
                userId: actorId,
                createdBy: actorName,
              });
            }
          }

          // Inisialisasi saldo site_variant_stocks + agregat product_variants + log INITIAL_STOCK (jika > 0)
          const variantSite = v.site_id
            ? await SiteStockService.resolveTargetSite(client, v.site_id)
            : defaultOrRequestedSite;
          await SiteStockService.initializeVariantSiteStock(client, {
            productId,
            variantId,
            initialStock,
            targetSite: variantSite,
            recordMovementIfPositive: true,
            referenceNo: `INIT-${variantSku}`,
            notes: 'Stok awal varian baru',
            createdBy: actorName,
            userId: actorId,
          });
        }
      }

      await client.query('COMMIT');

      // Sinkronisasi embedding AI di latar belakang (non-blocking)
      EmbeddingService.syncProductEmbedding(productId).catch((err) => {
        logger.warn('AI_EMBEDDING', `Sync embedding background createProduct error: ${err.message}`);
      });

      return this.getProductById(productId, { includeBuyPrice: allowBuyPrice });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Update Product basic info
   */
  static async updateProduct(
    id: string,
    data: {
      name?: string;
      sku?: string;
      barcode?: string;
      category_id?: string | null;
      brand_id?: string | null;
      brand?: string | null;
      supplier_id?: string | null;
      description?: string;
      min_stock_alert?: number;
      is_active?: boolean;
      weight?: number | null;
      length?: number | null;
      width?: number | null;
      height?: number | null;
      material?: string | null;
      specifications?: string | null;
      variant_options?: string[];
    },
    options?: { includeBuyPrice?: boolean; waitForReranker?: boolean }
  ) {
    const fields: string[] = [];
    const values: any[] = [];

    const brandId = await this.resolveBrandId(data, pool);
    if (brandId !== undefined) {
      values.push(brandId);
      fields.push(`brand_id = $${values.length}`);
    }

    if (data.supplier_id !== undefined) {
      values.push(data.supplier_id || null);
      fields.push(`supplier_id = $${values.length}`);
    }

    if (data.name !== undefined) {
      values.push(data.name);
      fields.push(`name = $${values.length}`);
    }
    if (data.sku !== undefined) {
      values.push(data.sku);
      fields.push(`sku = $${values.length}`);
    }
    if (data.barcode !== undefined) {
      values.push(data.barcode);
      fields.push(`barcode = $${values.length}`);
    }
    if (data.category_id !== undefined) {
      values.push(data.category_id);
      fields.push(`category_id = $${values.length}`);
    }
    if (data.description !== undefined) {
      values.push(data.description);
      fields.push(`description = $${values.length}`);
    }
    if (data.min_stock_alert !== undefined) {
      values.push(data.min_stock_alert);
      fields.push(`min_stock_alert = $${values.length}`);
    }
    if (data.is_active !== undefined) {
      values.push(data.is_active);
      fields.push(`is_active = $${values.length}`);
    }
    if (data.weight !== undefined) {
      values.push(data.weight !== null ? Number(data.weight) : null);
      fields.push(`weight = $${values.length}`);
    }
    if (data.length !== undefined) {
      values.push(data.length !== null ? Number(data.length) : null);
      fields.push(`length = $${values.length}`);
    }
    if (data.width !== undefined) {
      values.push(data.width !== null ? Number(data.width) : null);
      fields.push(`width = $${values.length}`);
    }
    if (data.height !== undefined) {
      values.push(data.height !== null ? Number(data.height) : null);
      fields.push(`height = $${values.length}`);
    }
    if (data.material !== undefined) {
      values.push(data.material ? String(data.material).trim() : null);
      fields.push(`material = $${values.length}`);
    }
    if (data.specifications !== undefined) {
      values.push(data.specifications ? String(data.specifications).trim() : null);
      fields.push(`specifications = $${values.length}`);
    }
    if (data.variant_options !== undefined) {
      values.push(JSON.stringify(data.variant_options || []));
      fields.push(`variant_options = $${values.length}`);
    }

    if (fields.length === 0) return this.getProductById(id, options);

    values.push(id);
    fields.push('updated_at = CURRENT_TIMESTAMP');

    const sql = `UPDATE products SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`;
    await query(sql, values);

    // Sinkronisasi embedding AI di latar belakang (non-blocking)
    EmbeddingService.syncProductEmbedding(id).catch((err) => {
      logger.warn('AI_EMBEDDING', `Sync embedding background updateProduct error: ${err.message}`);
    });

    return this.getProductById(id, options);
  }

  /**
   * Delete product
   */
  static async deleteProduct(id: string) {
    const res = await query('DELETE FROM products WHERE id = $1 RETURNING *', [id]);
    EmbeddingService.removeProductFromIndex(id);
    return res.rows[0];
  }

  /**
   * Toggle product sale status (is_active: masih dijual vs sudah tidak dijual)
   */
  static async toggleProductStatus(id: string, options?: { includeBuyPrice?: boolean }) {
    const res = await query(
      `UPDATE products 
       SET is_active = NOT is_active, updated_at = CURRENT_TIMESTAMP 
       WHERE id = $1 
       RETURNING *`,
      [id]
    );
    if (!res.rows[0]) throw new Error('Produk tidak ditemukan');

    EmbeddingService.syncProductEmbedding(id).catch((err) => {
      logger.warn('AI_EMBEDDING', `Sync embedding background toggleProductStatus error: ${err.message}`);
    });

    return this.getProductById(id, options);
  }
}

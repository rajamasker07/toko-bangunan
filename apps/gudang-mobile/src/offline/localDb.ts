/**
 * Lapisan database lokal Offline-First (Issue #20):
 * - Driver utama: `expo-sqlite` (WAL mode + migrasi `PRAGMA user_version`) ketika modul native
 *   `ExpoSQLite` tersedia (Expo Go SDK 58 / Dev Build APK terbaru).
 * - Driver fallback: `react-native-mmkv` / Web `localStorage` / in-memory Map ketika dijalankan
 *   pada APK Dev Build lama tanpa `ExpoSQLite`, Expo Web, atau unit test Node (`tsx`).
 */

import { hasExpoNativeModule } from '../utils/optionalNative';
import { getNamedKVStore, type SyncKVStore } from '../storage/preferences';
import type {
  CatalogProductItem,
  OfflineStorageEngine,
  OutboxStatus,
  SiteVariantStock,
  SyncOutboxItem,
} from '../types';

export interface StoredProductRow {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  category_id: string | null;
  brand_lower: string;
  is_active: number;
  has_low_stock: number;
  has_out_of_stock: number;
  has_unbarcoded_variant: number;
  has_any_barcode: number;
  search_text: string;
  raw_json: string;
  updated_at: string;
}

export interface StoredVariantRow {
  id: string;
  product_id: string;
  variant_name: string;
  sku: string;
  barcode: string | null;
  current_stock: number;
  reserved_stock: number;
  available_stock: number;
  min_stock: number;
  is_active: number;
  raw_json: string;
  updated_at: string;
}

export interface EnqueueOutboxInput {
  id: string;
  idempotency_key: string;
  operation_type: SyncOutboxItem['operation_type'];
  status?: OutboxStatus;
  endpoint: string;
  method: SyncOutboxItem['method'];
  entity_id: string | null;
  entity_label: string;
  summary_text: string;
  payload: Record<string, unknown>;
  expected_previous_stock: number | null;
  local_snapshot: SyncOutboxItem['local_snapshot'];
  conflict?: SyncOutboxItem['conflict'];
  last_error?: string | null;
  last_error_code?: string | null;
}

export interface UpdateOutboxPatch {
  status?: OutboxStatus;
  idempotency_key?: string;
  payload?: Record<string, unknown>;
  expected_previous_stock?: number | null;
  local_snapshot?: SyncOutboxItem['local_snapshot'];
  conflict?: SyncOutboxItem['conflict'];
  last_error?: string | null;
  last_error_code?: string | null;
  retry_count?: number;
  next_retry_at?: string | null;
  summary_text?: string;
  synced_at?: string | null;
}

export interface OfflineDatabaseAdapter {
  readonly engine: OfflineStorageEngine;
  init(): Promise<void>;

  // Metadata
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;
  deleteMeta(key: string): Promise<void>;

  // Catalog mirror
  upsertCatalogBatch(
    products: StoredProductRow[],
    variants: StoredVariantRow[],
    deletedProductIds: string[],
    deletedVariantIds: string[]
  ): Promise<void>;
  getAllProducts(): Promise<StoredProductRow[]>;
  getProductById(productId: string): Promise<StoredProductRow | null>;
  getVariantById(variantId: string): Promise<StoredVariantRow | null>;
  getVariantsByProductId(productId: string): Promise<StoredVariantRow[]>;
  findVariantsByCode(codeLower: string): Promise<StoredVariantRow[]>;
  findProductsByCode(codeLower: string): Promise<StoredProductRow[]>;
  updateVariantStockLocal(
    variantId: string,
    currentStock: number,
    reservedStock: number,
    updatedAt: string,
    siteStocks?: SiteVariantStock[]
  ): Promise<void>;
  getMirrorCounts(): Promise<{ productCount: number; variantCount: number }>;
  clearCatalogMirror(): Promise<void>;

  // FIFO Sync Outbox
  enqueueOutbox(input: EnqueueOutboxInput): Promise<SyncOutboxItem>;
  listOutbox(statuses?: OutboxStatus[]): Promise<SyncOutboxItem[]>;
  getOutboxById(id: string): Promise<SyncOutboxItem | null>;
  updateOutbox(id: string, patch: UpdateOutboxPatch): Promise<SyncOutboxItem | null>;
  deleteOutbox(id: string): Promise<void>;
  pruneSyncedOutbox(olderThanIso: string): Promise<number>;
  clearAllOutbox(): Promise<void>;
}

const SCHEMA_VERSION = 1;
const DB_NAME = 'udsahabat_gudang_offline_v1.db';

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapSqlRowToOutboxItem(row: any): SyncOutboxItem {
  return {
    seq: Number(row.seq),
    id: String(row.id),
    idempotency_key: String(row.idempotency_key),
    operation_type: row.operation_type,
    status: row.status,
    endpoint: String(row.endpoint),
    method: row.method,
    entity_id: row.entity_id ?? null,
    entity_label: String(row.entity_label),
    summary_text: String(row.summary_text),
    payload: parseJsonSafe<Record<string, unknown>>(row.payload_json, {}),
    expected_previous_stock:
      row.expected_previous_stock !== null && row.expected_previous_stock !== undefined
        ? Number(row.expected_previous_stock)
        : null,
    local_snapshot: parseJsonSafe(row.local_snapshot_json, null),
    conflict: parseJsonSafe(row.conflict_json, null),
    last_error: row.last_error ?? null,
    last_error_code: row.last_error_code ?? null,
    retry_count: Number(row.retry_count || 0),
    next_retry_at: row.next_retry_at ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    synced_at: row.synced_at ?? null,
  };
}

/**
 * Driver SQLite native menggunakan `expo-sqlite` (WAL mode + migrasi user_version).
 */
class ExpoSQLiteAdapter implements OfflineDatabaseAdapter {
  readonly engine: OfflineStorageEngine = 'sqlite';
  private db: any = null;
  private initPromise: Promise<void> | null = null;

  async init(): Promise<void> {
    if (this.db) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const SQLite = require('expo-sqlite');
      const db = await SQLite.openDatabaseAsync(DB_NAME);

      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
      `);

      const verRow = await db.getFirstAsync('PRAGMA user_version');
      const currentVersion = Number(verRow?.user_version ?? 0);

      if (currentVersion < SCHEMA_VERSION) {
        await db.execAsync(`
          CREATE TABLE IF NOT EXISTS sync_meta (
            key TEXT PRIMARY KEY NOT NULL,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS catalog_products (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            sku TEXT NOT NULL,
            barcode TEXT,
            category_id TEXT,
            brand_lower TEXT NOT NULL DEFAULT '',
            is_active INTEGER NOT NULL DEFAULT 1,
            has_low_stock INTEGER NOT NULL DEFAULT 0,
            has_out_of_stock INTEGER NOT NULL DEFAULT 0,
            has_unbarcoded_variant INTEGER NOT NULL DEFAULT 0,
            has_any_barcode INTEGER NOT NULL DEFAULT 0,
            search_text TEXT NOT NULL DEFAULT '',
            raw_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_local_products_category ON catalog_products(category_id);
          CREATE INDEX IF NOT EXISTS idx_local_products_active ON catalog_products(is_active);
          CREATE INDEX IF NOT EXISTS idx_local_products_barcode ON catalog_products(LOWER(barcode));
          CREATE INDEX IF NOT EXISTS idx_local_products_sku ON catalog_products(LOWER(sku));

          CREATE TABLE IF NOT EXISTS catalog_variants (
            id TEXT PRIMARY KEY NOT NULL,
            product_id TEXT NOT NULL,
            variant_name TEXT NOT NULL,
            sku TEXT NOT NULL,
            barcode TEXT,
            current_stock REAL NOT NULL DEFAULT 0,
            reserved_stock REAL NOT NULL DEFAULT 0,
            available_stock REAL NOT NULL DEFAULT 0,
            min_stock REAL NOT NULL DEFAULT 0,
            is_active INTEGER NOT NULL DEFAULT 1,
            raw_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_local_variants_product ON catalog_variants(product_id);
          CREATE INDEX IF NOT EXISTS idx_local_variants_barcode ON catalog_variants(LOWER(barcode));
          CREATE INDEX IF NOT EXISTS idx_local_variants_sku ON catalog_variants(LOWER(sku));

          CREATE TABLE IF NOT EXISTS sync_outbox (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            id TEXT UNIQUE NOT NULL,
            idempotency_key TEXT UNIQUE NOT NULL,
            operation_type TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'PENDING',
            endpoint TEXT NOT NULL,
            method TEXT NOT NULL,
            entity_id TEXT,
            entity_label TEXT NOT NULL,
            summary_text TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            expected_previous_stock REAL,
            local_snapshot_json TEXT,
            conflict_json TEXT,
            last_error TEXT,
            last_error_code TEXT,
            retry_count INTEGER NOT NULL DEFAULT 0,
            next_retry_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            synced_at TEXT
          );
          CREATE INDEX IF NOT EXISTS idx_sync_outbox_status_seq ON sync_outbox(status, seq ASC);
          CREATE INDEX IF NOT EXISTS idx_sync_outbox_entity_seq ON sync_outbox(entity_id, seq ASC);

          PRAGMA user_version = ${SCHEMA_VERSION};
        `);
      }

      this.db = db;
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  private async ensureDb(): Promise<any> {
    if (!this.db) await this.init();
    return this.db;
  }

  async getMeta(key: string): Promise<string | null> {
    const db = await this.ensureDb();
    const row = await db.getFirstAsync('SELECT value FROM sync_meta WHERE key = ?', [key]);
    return row ? String(row.value) : null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    const db = await this.ensureDb();
    await db.runAsync(
      `INSERT INTO sync_meta (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, new Date().toISOString()]
    );
  }

  async deleteMeta(key: string): Promise<void> {
    const db = await this.ensureDb();
    await db.runAsync('DELETE FROM sync_meta WHERE key = ?', [key]);
  }

  async upsertCatalogBatch(
    products: StoredProductRow[],
    variants: StoredVariantRow[],
    deletedProductIds: string[],
    deletedVariantIds: string[]
  ): Promise<void> {
    const db = await this.ensureDb();
    await db.withTransactionAsync(async () => {
      for (const pid of deletedProductIds) {
        await db.runAsync('DELETE FROM catalog_variants WHERE product_id = ?', [pid]);
        await db.runAsync('DELETE FROM catalog_products WHERE id = ?', [pid]);
      }
      for (const vid of deletedVariantIds) {
        await db.runAsync('DELETE FROM catalog_variants WHERE id = ?', [vid]);
      }

      for (const p of products) {
        await db.runAsync(
          `INSERT INTO catalog_products (
             id, name, sku, barcode, category_id, brand_lower,
             is_active, has_low_stock, has_out_of_stock,
             has_unbarcoded_variant, has_any_barcode, search_text, raw_json, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             sku = excluded.sku,
             barcode = excluded.barcode,
             category_id = excluded.category_id,
             brand_lower = excluded.brand_lower,
             is_active = excluded.is_active,
             has_low_stock = excluded.has_low_stock,
             has_out_of_stock = excluded.has_out_of_stock,
             has_unbarcoded_variant = excluded.has_unbarcoded_variant,
             has_any_barcode = excluded.has_any_barcode,
             search_text = excluded.search_text,
             raw_json = excluded.raw_json,
             updated_at = excluded.updated_at`,
          [
            p.id,
            p.name,
            p.sku,
            p.barcode,
            p.category_id,
            p.brand_lower,
            p.is_active,
            p.has_low_stock,
            p.has_out_of_stock,
            p.has_unbarcoded_variant,
            p.has_any_barcode,
            p.search_text,
            p.raw_json,
            p.updated_at,
          ]
        );
        // Sinkronisasi ulang daftar varian produk agar varian yang dihapus/dipindah bersih
        await db.runAsync('DELETE FROM catalog_variants WHERE product_id = ?', [p.id]);
      }

      for (const v of variants) {
        await db.runAsync(
          `INSERT INTO catalog_variants (
             id, product_id, variant_name, sku, barcode,
             current_stock, reserved_stock, available_stock, min_stock,
             is_active, raw_json, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             product_id = excluded.product_id,
             variant_name = excluded.variant_name,
             sku = excluded.sku,
             barcode = excluded.barcode,
             current_stock = excluded.current_stock,
             reserved_stock = excluded.reserved_stock,
             available_stock = excluded.available_stock,
             min_stock = excluded.min_stock,
             is_active = excluded.is_active,
             raw_json = excluded.raw_json,
             updated_at = excluded.updated_at`,
          [
            v.id,
            v.product_id,
            v.variant_name,
            v.sku,
            v.barcode,
            v.current_stock,
            v.reserved_stock,
            v.available_stock,
            v.min_stock,
            v.is_active,
            v.raw_json,
            v.updated_at,
          ]
        );
      }
    });
  }

  async getAllProducts(): Promise<StoredProductRow[]> {
    const db = await this.ensureDb();
    return (await db.getAllAsync('SELECT * FROM catalog_products ORDER BY name ASC')) || [];
  }

  async getProductById(productId: string): Promise<StoredProductRow | null> {
    const db = await this.ensureDb();
    const row = await db.getFirstAsync('SELECT * FROM catalog_products WHERE id = ?', [productId]);
    return row || null;
  }

  async getVariantById(variantId: string): Promise<StoredVariantRow | null> {
    const db = await this.ensureDb();
    const row = await db.getFirstAsync('SELECT * FROM catalog_variants WHERE id = ?', [variantId]);
    return row || null;
  }

  async getVariantsByProductId(productId: string): Promise<StoredVariantRow[]> {
    const db = await this.ensureDb();
    return (
      (await db.getAllAsync('SELECT * FROM catalog_variants WHERE product_id = ?', [productId])) ||
      []
    );
  }

  async findVariantsByCode(codeLower: string): Promise<StoredVariantRow[]> {
    const db = await this.ensureDb();
    return (
      (await db.getAllAsync(
        `SELECT * FROM catalog_variants
         WHERE LOWER(TRIM(COALESCE(barcode, ''))) = ?
            OR LOWER(TRIM(COALESCE(sku, ''))) = ?
            OR LOWER(id) = ?`,
        [codeLower, codeLower, codeLower]
      )) || []
    );
  }

  async findProductsByCode(codeLower: string): Promise<StoredProductRow[]> {
    const db = await this.ensureDb();
    return (
      (await db.getAllAsync(
        `SELECT * FROM catalog_products
         WHERE LOWER(TRIM(COALESCE(barcode, ''))) = ?
            OR LOWER(TRIM(COALESCE(sku, ''))) = ?
            OR LOWER(id) = ?`,
        [codeLower, codeLower, codeLower]
      )) || []
    );
  }

  async updateVariantStockLocal(
    variantId: string,
    currentStock: number,
    reservedStock: number,
    updatedAt: string,
    siteStocks?: SiteVariantStock[]
  ): Promise<void> {
    const db = await this.ensureDb();
    const available = Math.round((currentStock - reservedStock) * 100) / 100;
    const row = await db.getFirstAsync('SELECT * FROM catalog_variants WHERE id = ?', [variantId]);
    if (!row) return;

    const parsed = parseJsonSafe<any>(row.raw_json, null);
    if (parsed) {
      parsed.current_stock = currentStock;
      parsed.reserved_stock = reservedStock;
      parsed.available_stock = available;
      parsed.updated_at = updatedAt;
      if (Array.isArray(siteStocks)) {
        parsed.site_stocks = siteStocks;
      }
    }

    await db.runAsync(
      `UPDATE catalog_variants
       SET current_stock = ?, reserved_stock = ?, available_stock = ?, raw_json = ?, updated_at = ?
       WHERE id = ?`,
      [
        currentStock,
        reservedStock,
        available,
        parsed ? JSON.stringify(parsed) : row.raw_json,
        updatedAt,
        variantId,
      ]
    );

    // Perbarui juga ringkasan varian di baris catalog_products terkait
    const prodRow = await db.getFirstAsync('SELECT * FROM catalog_products WHERE id = ?', [
      row.product_id,
    ]);
    if (prodRow) {
      const prodObj = parseJsonSafe<CatalogProductItem | null>(prodRow.raw_json, null);
      if (prodObj && Array.isArray(prodObj.variants)) {
        let totalStock = 0;
        let totalReserved = 0;
        let hasLow = false;
        let hasOut = false;
        prodObj.variants = prodObj.variants.map((v) => {
          const next =
            v.id === variantId
              ? {
                  ...v,
                  current_stock: currentStock,
                  reserved_stock: reservedStock,
                  available_stock: available,
                  updated_at: updatedAt,
                  ...(Array.isArray(siteStocks) ? { site_stocks: siteStocks } : {}),
                }
              : v;
          const cs = Number(next.current_stock) || 0;
          const rs = Number(next.reserved_stock) || 0;
          const ms = Number(next.min_stock) || 0;
          totalStock += cs;
          totalReserved += rs;
          if (cs <= ms) hasLow = true;
          if (cs <= 0) hasOut = true;
          return next;
        });
        prodObj.total_stock = Math.round(totalStock * 100) / 100;
        prodObj.total_reserved_stock = Math.round(totalReserved * 100) / 100;
        prodObj.total_available_stock = Math.round((totalStock - totalReserved) * 100) / 100;
        prodObj.has_low_stock = hasLow;
        prodObj.has_out_of_stock = hasOut;

        await db.runAsync(
          `UPDATE catalog_products
           SET has_low_stock = ?, has_out_of_stock = ?, raw_json = ?, updated_at = ?
           WHERE id = ?`,
          [hasLow ? 1 : 0, hasOut ? 1 : 0, JSON.stringify(prodObj), updatedAt, row.product_id]
        );
      }
    }
  }

  async getMirrorCounts(): Promise<{ productCount: number; variantCount: number }> {
    const db = await this.ensureDb();
    const p = await db.getFirstAsync('SELECT COUNT(*) AS cnt FROM catalog_products');
    const v = await db.getFirstAsync('SELECT COUNT(*) AS cnt FROM catalog_variants');
    return {
      productCount: Number(p?.cnt ?? 0),
      variantCount: Number(v?.cnt ?? 0),
    };
  }

  async clearCatalogMirror(): Promise<void> {
    const db = await this.ensureDb();
    await db.withTransactionAsync(async () => {
      await db.runAsync('DELETE FROM catalog_variants');
      await db.runAsync('DELETE FROM catalog_products');
      await db.runAsync(
        `DELETE FROM sync_meta WHERE key IN (
          'catalog_last_sync_at', 'catalog_server_origin', 'catalog_can_view_buy_price',
          'catalog_categories_json', 'catalog_brands_json', 'catalog_last_sync_error'
        )`
      );
    });
  }

  async enqueueOutbox(input: EnqueueOutboxInput): Promise<SyncOutboxItem> {
    const db = await this.ensureDb();
    const now = new Date().toISOString();
    const status: OutboxStatus = input.status ?? 'PENDING';
    await db.runAsync(
      `INSERT INTO sync_outbox (
         id, idempotency_key, operation_type, status, endpoint, method,
         entity_id, entity_label, summary_text, payload_json,
         expected_previous_stock, local_snapshot_json, conflict_json,
         last_error, last_error_code, retry_count, next_retry_at,
         created_at, updated_at, synced_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, NULL)`,
      [
        input.id,
        input.idempotency_key,
        input.operation_type,
        status,
        input.endpoint,
        input.method,
        input.entity_id,
        input.entity_label,
        input.summary_text,
        JSON.stringify(input.payload),
        input.expected_previous_stock,
        input.local_snapshot ? JSON.stringify(input.local_snapshot) : null,
        input.conflict ? JSON.stringify(input.conflict) : null,
        input.last_error ?? null,
        input.last_error_code ?? null,
        now,
        now,
      ]
    );
    const created = await db.getFirstAsync('SELECT * FROM sync_outbox WHERE id = ?', [input.id]);
    return mapSqlRowToOutboxItem(created);
  }

  async listOutbox(statuses?: OutboxStatus[]): Promise<SyncOutboxItem[]> {
    const db = await this.ensureDb();
    if (statuses && statuses.length > 0) {
      const placeholders = statuses.map(() => '?').join(', ');
      const rows =
        (await db.getAllAsync(
          `SELECT * FROM sync_outbox WHERE status IN (${placeholders}) ORDER BY seq ASC`,
          statuses
        )) || [];
      return rows.map(mapSqlRowToOutboxItem);
    }
    const rows = (await db.getAllAsync('SELECT * FROM sync_outbox ORDER BY seq ASC')) || [];
    return rows.map(mapSqlRowToOutboxItem);
  }

  async getOutboxById(id: string): Promise<SyncOutboxItem | null> {
    const db = await this.ensureDb();
    const row = await db.getFirstAsync('SELECT * FROM sync_outbox WHERE id = ?', [id]);
    return row ? mapSqlRowToOutboxItem(row) : null;
  }

  async updateOutbox(id: string, patch: UpdateOutboxPatch): Promise<SyncOutboxItem | null> {
    const db = await this.ensureDb();
    const sets: string[] = ['updated_at = ?'];
    const params: any[] = [new Date().toISOString()];

    if (patch.status !== undefined) {
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (patch.idempotency_key !== undefined) {
      sets.push('idempotency_key = ?');
      params.push(patch.idempotency_key);
    }
    if (patch.payload !== undefined) {
      sets.push('payload_json = ?');
      params.push(JSON.stringify(patch.payload));
    }
    if (patch.expected_previous_stock !== undefined) {
      sets.push('expected_previous_stock = ?');
      params.push(patch.expected_previous_stock);
    }
    if (patch.local_snapshot !== undefined) {
      sets.push('local_snapshot_json = ?');
      params.push(patch.local_snapshot ? JSON.stringify(patch.local_snapshot) : null);
    }
    if (patch.conflict !== undefined) {
      sets.push('conflict_json = ?');
      params.push(patch.conflict ? JSON.stringify(patch.conflict) : null);
    }
    if (patch.last_error !== undefined) {
      sets.push('last_error = ?');
      params.push(patch.last_error);
    }
    if (patch.last_error_code !== undefined) {
      sets.push('last_error_code = ?');
      params.push(patch.last_error_code);
    }
    if (patch.retry_count !== undefined) {
      sets.push('retry_count = ?');
      params.push(patch.retry_count);
    }
    if (patch.next_retry_at !== undefined) {
      sets.push('next_retry_at = ?');
      params.push(patch.next_retry_at);
    }
    if (patch.summary_text !== undefined) {
      sets.push('summary_text = ?');
      params.push(patch.summary_text);
    }
    if (patch.synced_at !== undefined) {
      sets.push('synced_at = ?');
      params.push(patch.synced_at);
    }

    params.push(id);
    await db.runAsync(`UPDATE sync_outbox SET ${sets.join(', ')} WHERE id = ?`, params);
    return this.getOutboxById(id);
  }

  async deleteOutbox(id: string): Promise<void> {
    const db = await this.ensureDb();
    await db.runAsync('DELETE FROM sync_outbox WHERE id = ?', [id]);
  }

  async pruneSyncedOutbox(olderThanIso: string): Promise<number> {
    const db = await this.ensureDb();
    const res = await db.runAsync(
      `DELETE FROM sync_outbox WHERE status = 'SYNCED' AND synced_at IS NOT NULL AND synced_at < ?`,
      [olderThanIso]
    );
    return Number(res?.changes ?? 0);
  }

  async clearAllOutbox(): Promise<void> {
    const db = await this.ensureDb();
    await db.runAsync('DELETE FROM sync_outbox');
  }
}

/**
 * Driver fallback berbasis KV Store (MMKV / Web localStorage / Memory) dengan semantik FIFO identik.
 * Dipakai otomatis bila binary APK Dev Build lama belum menyertakan modul native `ExpoSQLite`,
 * atau pada Expo Web & unit test Node (`tsx`).
 */
export class FallbackOfflineAdapter implements OfflineDatabaseAdapter {
  readonly engine: OfflineStorageEngine;
  private kv: SyncKVStore | null;
  private initialized = false;
  private meta = new Map<string, string>();
  private products = new Map<string, StoredProductRow>();
  private variants = new Map<string, StoredVariantRow>();
  private outbox: SyncOutboxItem[] = [];
  private nextSeq = 1;

  constructor(options?: { kv?: SyncKVStore | null; engine?: OfflineStorageEngine }) {
    if (options && 'kv' in options) {
      this.kv = options.kv ?? null;
      this.engine = options.engine ?? 'memory';
    } else {
      const named = getNamedKVStore('udsahabat-gudang-offline-fallback');
      this.kv = named.store;
      this.engine = named.engine;
    }
  }

  private persistState(): void {
    if (!this.kv) return;
    try {
      this.kv.set('meta_json', JSON.stringify(Object.fromEntries(this.meta.entries())));
      this.kv.set('products_json', JSON.stringify(Array.from(this.products.values())));
      this.kv.set('variants_json', JSON.stringify(Array.from(this.variants.values())));
      this.kv.set('outbox_json', JSON.stringify(this.outbox));
      this.kv.set('outbox_next_seq', this.nextSeq);
    } catch {
      // Abaikan quota error pada storage kecil
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    if (!this.kv) return;

    const rawMeta = parseJsonSafe<Record<string, string>>(this.kv.getString('meta_json'), {});
    for (const [k, v] of Object.entries(rawMeta)) {
      this.meta.set(k, v);
    }

    const rawProds = parseJsonSafe<StoredProductRow[]>(this.kv.getString('products_json'), []);
    for (const p of rawProds) {
      if (p?.id) this.products.set(p.id, p);
    }

    const rawVars = parseJsonSafe<StoredVariantRow[]>(this.kv.getString('variants_json'), []);
    for (const v of rawVars) {
      if (v?.id) this.variants.set(v.id, v);
    }

    const rawOutbox = parseJsonSafe<SyncOutboxItem[]>(this.kv.getString('outbox_json'), []);
    this.outbox = Array.isArray(rawOutbox) ? rawOutbox.sort((a, b) => a.seq - b.seq) : [];
    const maxSeq = this.outbox.reduce((max, item) => Math.max(max, item.seq), 0);
    const savedNext = this.kv.getNumber('outbox_next_seq') ?? 1;
    this.nextSeq = Math.max(savedNext, maxSeq + 1);
  }

  async getMeta(key: string): Promise<string | null> {
    await this.init();
    return this.meta.get(key) ?? null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    await this.init();
    this.meta.set(key, value);
    this.persistState();
  }

  async deleteMeta(key: string): Promise<void> {
    await this.init();
    this.meta.delete(key);
    this.persistState();
  }

  async upsertCatalogBatch(
    products: StoredProductRow[],
    variants: StoredVariantRow[],
    deletedProductIds: string[],
    deletedVariantIds: string[]
  ): Promise<void> {
    await this.init();
    for (const pid of deletedProductIds) {
      this.products.delete(pid);
      for (const [vid, v] of this.variants.entries()) {
        if (v.product_id === pid) this.variants.delete(vid);
      }
    }
    for (const vid of deletedVariantIds) {
      this.variants.delete(vid);
    }
    for (const p of products) {
      this.products.set(p.id, p);
      for (const [vid, v] of this.variants.entries()) {
        if (v.product_id === p.id) this.variants.delete(vid);
      }
    }
    for (const v of variants) {
      this.variants.set(v.id, v);
    }
    this.persistState();
  }

  async getAllProducts(): Promise<StoredProductRow[]> {
    await this.init();
    return Array.from(this.products.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  async getProductById(productId: string): Promise<StoredProductRow | null> {
    await this.init();
    return this.products.get(productId) ?? null;
  }

  async getVariantById(variantId: string): Promise<StoredVariantRow | null> {
    await this.init();
    return this.variants.get(variantId) ?? null;
  }

  async getVariantsByProductId(productId: string): Promise<StoredVariantRow[]> {
    await this.init();
    return Array.from(this.variants.values()).filter((v) => v.product_id === productId);
  }

  async findVariantsByCode(codeLower: string): Promise<StoredVariantRow[]> {
    await this.init();
    return Array.from(this.variants.values()).filter((v) => {
      const bc = (v.barcode || '').trim().toLowerCase();
      const sku = (v.sku || '').trim().toLowerCase();
      return bc === codeLower || sku === codeLower || v.id.toLowerCase() === codeLower;
    });
  }

  async findProductsByCode(codeLower: string): Promise<StoredProductRow[]> {
    await this.init();
    return Array.from(this.products.values()).filter((p) => {
      const bc = (p.barcode || '').trim().toLowerCase();
      const sku = (p.sku || '').trim().toLowerCase();
      return bc === codeLower || sku === codeLower || p.id.toLowerCase() === codeLower;
    });
  }

  async updateVariantStockLocal(
    variantId: string,
    currentStock: number,
    reservedStock: number,
    updatedAt: string,
    siteStocks?: SiteVariantStock[]
  ): Promise<void> {
    await this.init();
    const row = this.variants.get(variantId);
    if (!row) return;
    const available = Math.round((currentStock - reservedStock) * 100) / 100;
    const parsed = parseJsonSafe<any>(row.raw_json, null);
    if (parsed) {
      parsed.current_stock = currentStock;
      parsed.reserved_stock = reservedStock;
      parsed.available_stock = available;
      parsed.updated_at = updatedAt;
      if (Array.isArray(siteStocks)) {
        parsed.site_stocks = siteStocks;
      }
    }
    this.variants.set(variantId, {
      ...row,
      current_stock: currentStock,
      reserved_stock: reservedStock,
      available_stock: available,
      raw_json: parsed ? JSON.stringify(parsed) : row.raw_json,
      updated_at: updatedAt,
    });

    const prodRow = this.products.get(row.product_id);
    if (prodRow) {
      const prodObj = parseJsonSafe<CatalogProductItem | null>(prodRow.raw_json, null);
      if (prodObj && Array.isArray(prodObj.variants)) {
        let totalStock = 0;
        let totalReserved = 0;
        let hasLow = false;
        let hasOut = false;
        prodObj.variants = prodObj.variants.map((v) => {
          const next =
            v.id === variantId
              ? {
                  ...v,
                  current_stock: currentStock,
                  reserved_stock: reservedStock,
                  available_stock: available,
                  updated_at: updatedAt,
                  ...(Array.isArray(siteStocks) ? { site_stocks: siteStocks } : {}),
                }
              : v;
          const cs = Number(next.current_stock) || 0;
          const rs = Number(next.reserved_stock) || 0;
          const ms = Number(next.min_stock) || 0;
          totalStock += cs;
          totalReserved += rs;
          if (cs <= ms) hasLow = true;
          if (cs <= 0) hasOut = true;
          return next;
        });
        prodObj.total_stock = Math.round(totalStock * 100) / 100;
        prodObj.total_reserved_stock = Math.round(totalReserved * 100) / 100;
        prodObj.total_available_stock = Math.round((totalStock - totalReserved) * 100) / 100;
        prodObj.has_low_stock = hasLow;
        prodObj.has_out_of_stock = hasOut;

        this.products.set(row.product_id, {
          ...prodRow,
          has_low_stock: hasLow ? 1 : 0,
          has_out_of_stock: hasOut ? 1 : 0,
          raw_json: JSON.stringify(prodObj),
          updated_at: updatedAt,
        });
      }
    }

    this.persistState();
  }

  async getMirrorCounts(): Promise<{ productCount: number; variantCount: number }> {
    await this.init();
    return {
      productCount: this.products.size,
      variantCount: this.variants.size,
    };
  }

  async clearCatalogMirror(): Promise<void> {
    await this.init();
    this.products.clear();
    this.variants.clear();
    for (const k of [
      'catalog_last_sync_at',
      'catalog_server_origin',
      'catalog_can_view_buy_price',
      'catalog_categories_json',
      'catalog_brands_json',
      'catalog_last_sync_error',
    ]) {
      this.meta.delete(k);
    }
    this.persistState();
  }

  async enqueueOutbox(input: EnqueueOutboxInput): Promise<SyncOutboxItem> {
    await this.init();
    const now = new Date().toISOString();
    const item: SyncOutboxItem = {
      seq: this.nextSeq++,
      id: input.id,
      idempotency_key: input.idempotency_key,
      operation_type: input.operation_type,
      status: input.status ?? 'PENDING',
      endpoint: input.endpoint,
      method: input.method,
      entity_id: input.entity_id,
      entity_label: input.entity_label,
      summary_text: input.summary_text,
      payload: { ...input.payload },
      expected_previous_stock: input.expected_previous_stock,
      local_snapshot: input.local_snapshot ?? null,
      conflict: input.conflict ?? null,
      last_error: input.last_error ?? null,
      last_error_code: input.last_error_code ?? null,
      retry_count: 0,
      next_retry_at: null,
      created_at: now,
      updated_at: now,
      synced_at: null,
    };
    this.outbox.push(item);
    this.persistState();
    return { ...item };
  }

  async listOutbox(statuses?: OutboxStatus[]): Promise<SyncOutboxItem[]> {
    await this.init();
    const filtered =
      statuses && statuses.length > 0
        ? this.outbox.filter((it) => statuses.includes(it.status))
        : this.outbox;
    return filtered.slice().sort((a, b) => a.seq - b.seq).map((it) => ({ ...it }));
  }

  async getOutboxById(id: string): Promise<SyncOutboxItem | null> {
    await this.init();
    const found = this.outbox.find((it) => it.id === id);
    return found ? { ...found } : null;
  }

  async updateOutbox(id: string, patch: UpdateOutboxPatch): Promise<SyncOutboxItem | null> {
    await this.init();
    const idx = this.outbox.findIndex((it) => it.id === id);
    if (idx === -1) return null;
    const prev = this.outbox[idx];
    const next: SyncOutboxItem = {
      ...prev,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.idempotency_key !== undefined ? { idempotency_key: patch.idempotency_key } : {}),
      ...(patch.payload !== undefined ? { payload: { ...patch.payload } } : {}),
      ...(patch.expected_previous_stock !== undefined
        ? { expected_previous_stock: patch.expected_previous_stock }
        : {}),
      ...(patch.local_snapshot !== undefined ? { local_snapshot: patch.local_snapshot } : {}),
      ...(patch.conflict !== undefined ? { conflict: patch.conflict } : {}),
      ...(patch.last_error !== undefined ? { last_error: patch.last_error } : {}),
      ...(patch.last_error_code !== undefined ? { last_error_code: patch.last_error_code } : {}),
      ...(patch.retry_count !== undefined ? { retry_count: patch.retry_count } : {}),
      ...(patch.next_retry_at !== undefined ? { next_retry_at: patch.next_retry_at } : {}),
      ...(patch.summary_text !== undefined ? { summary_text: patch.summary_text } : {}),
      ...(patch.synced_at !== undefined ? { synced_at: patch.synced_at } : {}),
      updated_at: new Date().toISOString(),
    };
    this.outbox[idx] = next;
    this.persistState();
    return { ...next };
  }

  async deleteOutbox(id: string): Promise<void> {
    await this.init();
    this.outbox = this.outbox.filter((it) => it.id !== id);
    this.persistState();
  }

  async pruneSyncedOutbox(olderThanIso: string): Promise<number> {
    await this.init();
    const before = this.outbox.length;
    this.outbox = this.outbox.filter(
      (it) => !(it.status === 'SYNCED' && it.synced_at && it.synced_at < olderThanIso)
    );
    const removed = before - this.outbox.length;
    if (removed > 0) this.persistState();
    return removed;
  }

  async clearAllOutbox(): Promise<void> {
    await this.init();
    this.outbox = [];
    this.persistState();
  }
}

let activeAdapter: OfflineDatabaseAdapter | null = null;

export function createInMemoryOfflineDbAdapter(): OfflineDatabaseAdapter {
  return new FallbackOfflineAdapter({ kv: null, engine: 'memory' });
}

export function getOfflineDb(): OfflineDatabaseAdapter {
  if (activeAdapter) return activeAdapter;

  if (hasExpoNativeModule('ExpoSQLite')) {
    activeAdapter = new ExpoSQLiteAdapter();
  } else {
    activeAdapter = new FallbackOfflineAdapter();
  }
  return activeAdapter;
}

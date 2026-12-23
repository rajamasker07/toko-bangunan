import type { Pool, PoolClient } from 'pg';
import { pool } from '../config/db.js';
import { hasPermission } from '../config/rbac.js';
import type {
  ImportBatchHistoryItem,
  ImportBatchListResponse,
  ImportCommitSummary,
  ImportDuplicateMode,
  ImportEntityType,
  ImportRollbackConflictItem,
  ImportRollbackKeptDependency,
  ImportRollbackResult,
  ImportRollbackSummary,
  ImportSnapshotAction,
  ImportSnapshotTable,
} from '../types/import.js';
import { AppHttpError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { EmbeddingService } from './embeddingService.js';
import type { ImportChangeRecord } from './import/shared.js';

type Queryable = Pool | PoolClient;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSERT_CHUNK_SIZE = 500;

const ALLOWED_TABLES = new Set<ImportSnapshotTable>([
  'products',
  'product_variants',
  'variant_units',
  'price_history',
  'stock_movements',
  'suppliers',
  'supplier_sales',
  'categories',
  'brands',
  'units',
]);

const SKIP_RESTORE_COLUMNS = new Set([
  'id',
  'created_at',
  'updated_at',
  'embedding',
  'embedding_text',
  'embedding_updated_at',
]);

const SKIP_DIFF_COLUMNS = new Set([
  'embedding',
  'embedding_text',
  'embedding_updated_at',
]);

const NUMERIC_COLUMNS = new Set([
  'min_stock_alert',
  'min_stock',
  'current_stock',
  'reserved_stock',
  'weight',
  'length',
  'width',
  'height',
  'conversion_factor',
  'buy_price',
  'sell_price',
  'wholesale_price',
]);

const TIMESTAMP_COLUMNS = new Set(['created_at', 'updated_at']);

const JSON_COLUMNS = new Set(['attributes', 'variant_options', 'phones']);

export function canRoleRollbackBatch(
  role: string,
  entity: ImportEntityType,
  mode: ImportDuplicateMode,
  summary?: Partial<ImportCommitSummary> | null
): { allowed: boolean; reason: string | null } {
  if (!hasPermission(role, 'data:import')) {
    return { allowed: false, reason: 'Memerlukan izin "data:import".' };
  }

  if (entity === 'products') {
    if (!hasPermission(role, 'products:create')) {
      return { allowed: false, reason: 'Memerlukan izin "products:create".' };
    }
    const needsUpdate = mode === 'upsert' || Number(summary?.updated_count ?? 0) > 0;
    if (needsUpdate && !hasPermission(role, 'products:update')) {
      return { allowed: false, reason: 'Memerlukan izin "products:update".' };
    }
    return { allowed: true, reason: null };
  }

  if (!hasPermission(role, 'master:write')) {
    return { allowed: false, reason: 'Memerlukan izin "master:write".' };
  }
  return { allowed: true, reason: null };
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function normalizeColumnValue(col: string, val: unknown): unknown {
  if (val === undefined || val === null) return null;
  if (TIMESTAMP_COLUMNS.has(col)) {
    const t = val instanceof Date ? val.getTime() : Date.parse(String(val));
    return Number.isFinite(t) ? t : String(val);
  }
  if (NUMERIC_COLUMNS.has(col)) {
    const n = Number(val);
    return Number.isFinite(n) ? Number(n.toFixed(6)) : String(val);
  }
  if (JSON_COLUMNS.has(col)) {
    const parsed = typeof val === 'string' ? JSON.parse(val) : val;
    return stableStringify(parsed);
  }
  if (typeof val === 'boolean') return val;
  return val;
}

function findDriftedColumns(
  currentRow: Record<string, unknown>,
  afterData: Record<string, unknown>
): string[] {
  const drifted: string[] = [];
  for (const [col, expectedRaw] of Object.entries(afterData)) {
    if (SKIP_DIFF_COLUMNS.has(col)) continue;
    const actualRaw = currentRow[col];
    const expected = normalizeColumnValue(col, expectedRaw);
    const actual = normalizeColumnValue(col, actualRaw);
    if (expected !== actual) {
      drifted.push(col);
    }
  }
  return drifted;
}

interface StoredBatchItem {
  seq: number;
  table_name: ImportSnapshotTable;
  record_id: string;
  action: ImportSnapshotAction;
  identifier: string | null;
  label: string | null;
  before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown> | null;
}

export class ImportRollbackService {
  /**
   * Saves the batch metadata and ordered snapshot items inside the import commit transaction.
   */
  static async persistBatchSnapshots(
    client: PoolClient,
    input: {
      batchId: string;
      entity: ImportEntityType;
      mode: ImportDuplicateMode;
      fileName: string | null;
      summary: ImportCommitSummary;
      userId: string | null;
      createdBy: string;
      records: ImportChangeRecord[];
    }
  ): Promise<{ batch_id: string; created_at: string; expires_at: string; remaining_seconds: number }> {
    const batchRes = await client.query(
      `INSERT INTO import_batches (
         id, entity, mode, file_name, status, summary, user_id, created_by
       ) VALUES ($1, $2, $3, $4, 'committed', $5::jsonb, $6, $7)
       RETURNING
         id,
         created_at,
         expires_at,
         GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (expires_at - CURRENT_TIMESTAMP))))::int AS remaining_seconds`,
      [
        input.batchId,
        input.entity,
        input.mode,
        input.fileName ? input.fileName.slice(0, 255) : null,
        JSON.stringify(input.summary),
        input.userId || null,
        (input.createdBy || 'Admin').slice(0, 100),
      ]
    );

    for (let i = 0; i < input.records.length; i += INSERT_CHUNK_SIZE) {
      const chunk = input.records.slice(i, i + INSERT_CHUNK_SIZE);
      await client.query(
        `INSERT INTO import_batch_items (
           batch_id, seq, table_name, record_id, action, identifier, label, before_data, after_data
         )
         VALUES ${chunk
           .map((_, idx) => {
             const b = idx * 9;
             return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}::jsonb, $${b + 9}::jsonb)`;
           })
           .join(', ')}`,
        chunk.flatMap((rec) => [
          input.batchId,
          rec.seq,
          rec.table_name,
          rec.record_id,
          rec.action,
          rec.identifier,
          rec.label,
          rec.before_data ? JSON.stringify(rec.before_data) : null,
          rec.after_data ? JSON.stringify(rec.after_data) : null,
        ])
      );
    }

    const row = batchRes.rows[0];
    return {
      batch_id: row.id,
      created_at: new Date(row.created_at).toISOString(),
      expires_at: new Date(row.expires_at).toISOString(),
      remaining_seconds: Number(row.remaining_seconds ?? 1800),
    };
  }

  /**
   * Deletes `import_batch_items` for expired or already rolled-back batches while
   * keeping `import_batches` history metadata permanently.
   */
  static async purgeExpiredSnapshots(db: Queryable = pool): Promise<{ purged_batches: number }> {
    const res = await db.query(`
      WITH expired AS (
        SELECT id
        FROM import_batches
        WHERE snapshots_purged_at IS NULL
          AND (expires_at <= CURRENT_TIMESTAMP OR status = 'rolled_back')
      ),
      deleted AS (
        DELETE FROM import_batch_items
        WHERE batch_id IN (SELECT id FROM expired)
      )
      UPDATE import_batches
      SET snapshots_purged_at = CURRENT_TIMESTAMP
      WHERE id IN (SELECT id FROM expired)
      RETURNING id
    `);
    return { purged_batches: res.rowCount ?? 0 };
  }

  static async listBatches(
    params: { entity?: ImportEntityType; page?: number; limit?: number },
    actorRole: string
  ): Promise<ImportBatchListResponse> {
    try {
      await this.purgeExpiredSnapshots();
    } catch (err: any) {
      logger.warn('IMPORT_ROLLBACK', `Lazy purge snapshot import gagal: ${err?.message || err}`);
    }

    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const offset = (page - 1) * limit;

    const conditions: string[] = [];
    const queryParams: unknown[] = [];
    if (params.entity) {
      queryParams.push(params.entity);
      conditions.push(`entity = $${queryParams.length}`);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total, CURRENT_TIMESTAMP AS server_time FROM import_batches ${whereClause}`,
      queryParams
    );
    const total = Number(countRes.rows[0]?.total ?? 0);
    const serverTime = countRes.rows[0]?.server_time
      ? new Date(countRes.rows[0].server_time).toISOString()
      : new Date().toISOString();

    const listParams = [...queryParams, limit, offset];
    const rowsRes = await pool.query(
      `SELECT
         id, entity, mode, file_name, status, summary, user_id, created_by,
         created_at, expires_at,
         GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (expires_at - CURRENT_TIMESTAMP))))::int AS remaining_seconds,
         rolled_back_at, rolled_back_by, rollback_summary, snapshots_purged_at
       FROM import_batches
       ${whereClause}
       ORDER BY created_at DESC
       LIMIT $${queryParams.length + 1} OFFSET $${queryParams.length + 2}`,
      listParams
    );

    const items: ImportBatchHistoryItem[] = rowsRes.rows.map((row: any) => {
      const remaining = Number(row.remaining_seconds ?? 0);
      const perm = canRoleRollbackBatch(actorRole, row.entity, row.mode, row.summary);
      let canRollback = false;
      let cannotReason: string | null = null;

      if (row.status === 'rolled_back') {
        cannotReason = 'Batch sudah di-rollback.';
      } else if (remaining <= 0 || row.snapshots_purged_at) {
        cannotReason = 'Batas waktu rollback 30 menit telah berakhir.';
      } else if (!perm.allowed) {
        cannotReason = perm.reason;
      } else {
        canRollback = true;
      }

      return {
        id: row.id,
        entity: row.entity,
        mode: row.mode,
        file_name: row.file_name ?? null,
        status: row.status,
        summary: row.summary,
        user_id: row.user_id ?? null,
        created_by: row.created_by,
        created_at: new Date(row.created_at).toISOString(),
        expires_at: new Date(row.expires_at).toISOString(),
        remaining_seconds: row.status === 'committed' ? remaining : 0,
        can_rollback: canRollback,
        cannot_rollback_reason: cannotReason,
        rolled_back_at: row.rolled_back_at ? new Date(row.rolled_back_at).toISOString() : null,
        rolled_back_by: row.rolled_back_by ?? null,
        rollback_summary: row.rollback_summary ?? null,
        snapshots_purged_at: row.snapshots_purged_at
          ? new Date(row.snapshots_purged_at).toISOString()
          : null,
      };
    });

    return { items, total, page, limit, server_time: serverTime };
  }

  private static async fetchRowsByIds(
    client: PoolClient,
    table: ImportSnapshotTable,
    ids: string[]
  ): Promise<Map<string, Record<string, unknown>>> {
    const map = new Map<string, Record<string, unknown>>();
    if (ids.length === 0 || !ALLOWED_TABLES.has(table)) return map;
    const res = await client.query(`SELECT * FROM ${table} WHERE id = ANY($1::uuid[])`, [ids]);
    for (const row of res.rows as Record<string, unknown>[]) {
      map.set(String(row.id), row);
    }
    return map;
  }

  private static async collectConflicts(
    client: PoolClient,
    batchCreatedAt: Date,
    items: StoredBatchItem[]
  ): Promise<ImportRollbackConflictItem[]> {
    const conflicts: ImportRollbackConflictItem[] = [];
    const seenConflict = new Set<string>();

    const addConflict = (
      item: Pick<StoredBatchItem, 'table_name' | 'record_id' | 'identifier' | 'label'>,
      reason: string
    ) => {
      const key = `${item.table_name}:${item.record_id}:${reason}`;
      if (seenConflict.has(key)) return;
      seenConflict.add(key);
      conflicts.push({
        table: item.table_name,
        record_id: item.record_id,
        identifier: item.identifier,
        label: item.label,
        reason,
      });
    };

    const nonAutoItems = items.filter((i) => i.action !== 'auto_create');
    const byTable = new Map<ImportSnapshotTable, StoredBatchItem[]>();
    const itemByKey = new Map<string, StoredBatchItem>();

    for (const item of nonAutoItems) {
      itemByKey.set(`${item.table_name}:${item.record_id}`, item);
      const list = byTable.get(item.table_name) ?? [];
      list.push(item);
      byTable.set(item.table_name, list);
    }

    const idsOf = (table: ImportSnapshotTable, action?: ImportSnapshotAction) =>
      (byTable.get(table) ?? [])
        .filter((i) => (action ? i.action === action : true))
        .map((i) => i.record_id);

    // 1. Drift check (manual edit / overwrite by newer import / deleted row)
    for (const [table, tableItems] of byTable.entries()) {
      const ids = tableItems.map((i) => i.record_id);
      const currentRows = await this.fetchRowsByIds(client, table, ids);
      const isImmutableLog = table === 'price_history' || table === 'stock_movements';

      for (const item of tableItems) {
        const current = currentRows.get(item.record_id);
        if (!current) {
          if (!isImmutableLog) {
            addConflict(item, 'Data sudah dihapus secara manual setelah import.');
          }
          continue;
        }
        if (!isImmutableLog && item.after_data) {
          const drifted = findDriftedColumns(current, item.after_data);
          if (drifted.length > 0) {
            const cols = drifted.filter((c) => c !== 'updated_at');
            const detail = cols.length > 0 ? ` (${cols.slice(0, 4).join(', ')})` : '';
            addConflict(
              item,
              `Data sudah diubah setelah import${detail}.`
            );
          }
        }
      }
    }

    // 2. Downstream transaction / FK usage checks
    const allProductIds = idsOf('products');
    const createdProductIds = idsOf('products', 'create');
    const allVariantIds = idsOf('product_variants');
    const createdVariantIds = idsOf('product_variants', 'create');
    const updatedVariantIds = idsOf('product_variants', 'update');
    const allVariantUnitIds = idsOf('variant_units');
    const allMovementIds = idsOf('stock_movements');
    const allPriceHistoryIds = idsOf('price_history');

    // Products: extra variants added outside batch
    if (allProductIds.length > 0) {
      const extraVars = await client.query(
        `SELECT product_id, sku FROM product_variants
         WHERE product_id = ANY($1::uuid[])
           AND NOT (id = ANY($2::uuid[]))
           AND created_at >= $3`,
        [allProductIds, allVariantIds, batchCreatedAt]
      );
      for (const row of extraVars.rows) {
        const item = itemByKey.get(`products:${row.product_id}`);
        if (item) addConflict(item, `Sudah memiliki varian baru (${row.sku}) di luar batch ini.`);
      }

      const extraMovements = await client.query(
        `SELECT DISTINCT product_id FROM stock_movements
         WHERE product_id = ANY($1::uuid[])
           AND NOT (id = ANY($2::uuid[]))
           AND created_at >= $3`,
        [allProductIds, allMovementIds, batchCreatedAt]
      );
      for (const row of extraMovements.rows) {
        const item = itemByKey.get(`products:${row.product_id}`);
        if (item) addConflict(item, 'Sudah memiliki mutasi stok baru setelah import.');
      }

      const extraPrices = await client.query(
        `SELECT DISTINCT product_id FROM price_history
         WHERE product_id = ANY($1::uuid[])
           AND NOT (id = ANY($2::uuid[]))
           AND created_at >= $3`,
        [allProductIds, allPriceHistoryIds, batchCreatedAt]
      );
      for (const row of extraPrices.rows) {
        const item = itemByKey.get(`products:${row.product_id}`);
        if (item) addConflict(item, 'Sudah memiliki perubahan harga baru setelah import.');
      }
    }

    if (createdProductIds.length > 0) {
      const prodRefQueries: Array<{ sql: string; reason: string }> = [
        {
          sql: `SELECT DISTINCT product_id FROM goods_receipt_items WHERE product_id = ANY($1::uuid[])`,
          reason: 'Sudah digunakan pada penerimaan barang (goods receipt).',
        },
        {
          sql: `SELECT DISTINCT product_id FROM goods_issue_items WHERE product_id = ANY($1::uuid[])`,
          reason: 'Sudah digunakan pada barang keluar (goods issue).',
        },
        {
          sql: `SELECT DISTINCT product_id FROM stock_reservation_items WHERE product_id = ANY($1::uuid[])`,
          reason: 'Sudah digunakan pada reservasi/titip barang.',
        },
        {
          sql: `SELECT DISTINCT product_id FROM reservation_pickup_coupon_items WHERE product_id = ANY($1::uuid[])`,
          reason: 'Sudah digunakan pada kupon pengambilan titipan.',
        },
        {
          sql: `SELECT DISTINCT product_id FROM stock_opname_items WHERE product_id = ANY($1::uuid[])`,
          reason: 'Sudah digunakan pada sesi stock opname.',
        },
      ];
      for (const q of prodRefQueries) {
        const res = await client.query(q.sql, [createdProductIds]);
        for (const row of res.rows) {
          const item = itemByKey.get(`products:${row.product_id}`);
          if (item) addConflict(item, q.reason);
        }
      }
    }

    // Created variants: any downstream reference blocks delete
    if (createdVariantIds.length > 0) {
      const varRefQueries: Array<{ sql: string; reason: string }> = [
        {
          sql: `SELECT DISTINCT variant_id FROM service_order_items WHERE variant_id = ANY($1::uuid[])`,
          reason: 'Varian sudah digunakan pada nota pesanan pelayanan.',
        },
        {
          sql: `SELECT DISTINCT variant_id FROM stock_transfer_items WHERE variant_id = ANY($1::uuid[])`,
          reason: 'Varian sudah digunakan pada transfer stok antar-lokasi.',
        },
        {
          sql: `SELECT DISTINCT variant_id FROM goods_receipt_items WHERE variant_id = ANY($1::uuid[])`,
          reason: 'Varian sudah digunakan pada penerimaan barang.',
        },
        {
          sql: `SELECT DISTINCT variant_id FROM goods_issue_items WHERE variant_id = ANY($1::uuid[])`,
          reason: 'Varian sudah digunakan pada barang keluar.',
        },
        {
          sql: `SELECT DISTINCT variant_id FROM stock_reservation_items WHERE variant_id = ANY($1::uuid[])`,
          reason: 'Varian sudah digunakan pada reservasi/titip barang.',
        },
        {
          sql: `SELECT DISTINCT variant_id FROM reservation_pickup_coupon_items WHERE variant_id = ANY($1::uuid[])`,
          reason: 'Varian sudah digunakan pada kupon pengambilan titipan.',
        },
        {
          sql: `SELECT DISTINCT variant_id FROM stock_opname_items WHERE variant_id = ANY($1::uuid[])`,
          reason: 'Varian sudah digunakan pada sesi stock opname.',
        },
        {
          sql: `SELECT DISTINCT variant_id FROM site_variant_stocks
                WHERE variant_id = ANY($1::uuid[])
                  AND (current_stock > 0 OR reserved_stock > 0 OR soft_hold_stock > 0)`,
          reason: 'Varian sudah memiliki saldo stok di lokasi penyimpanan.',
        },
        {
          sql: `SELECT DISTINCT variant_id FROM variant_locations WHERE variant_id = ANY($1::uuid[])`,
          reason: 'Varian sudah ditempatkan di lokasi rak gudang.',
        },
      ];
      for (const q of varRefQueries) {
        const res = await client.query(q.sql, [createdVariantIds]);
        for (const row of res.rows) {
          const item = itemByKey.get(`product_variants:${row.variant_id}`);
          if (item) addConflict(item, q.reason);
        }
      }

      const extraUnits = await client.query(
        `SELECT variant_id, unit_name FROM variant_units
         WHERE variant_id = ANY($1::uuid[])
           AND NOT (id = ANY($2::uuid[]))`,
        [createdVariantIds, allVariantUnitIds]
      );
      for (const row of extraUnits.rows) {
        const item = itemByKey.get(`product_variants:${row.variant_id}`);
        if (item) addConflict(item, `Sudah memiliki satuan tambahan (${row.unit_name}) di luar batch ini.`);
      }
    }

    // Updated variants: only new transactions/units created after batch
    if (updatedVariantIds.length > 0) {
      const updVarRefQueries: Array<{ sql: string; reason: string }> = [
        {
          sql: `SELECT DISTINCT variant_id FROM service_order_items
                WHERE variant_id = ANY($1::uuid[]) AND created_at >= $2`,
          reason: 'Varian sudah digunakan pada nota pesanan baru setelah import.',
        },
        {
          sql: `SELECT DISTINCT variant_id FROM stock_transfer_items
                WHERE variant_id = ANY($1::uuid[]) AND created_at >= $2`,
          reason: 'Varian sudah digunakan pada transfer stok baru setelah import.',
        },
        {
          sql: `SELECT DISTINCT variant_id FROM stock_movements
                WHERE variant_id = ANY($1::uuid[]) AND created_at >= $2 AND NOT (id = ANY($3::uuid[]))`,
          reason: 'Varian sudah memiliki mutasi stok baru setelah import.',
        },
      ];
      for (const q of updVarRefQueries) {
        const hasThird = q.sql.includes('$3');
        const res = await client.query(
          q.sql,
          hasThird
            ? [updatedVariantIds, batchCreatedAt, allMovementIds]
            : [updatedVariantIds, batchCreatedAt]
        );
        for (const row of res.rows) {
          const item = itemByKey.get(`product_variants:${row.variant_id}`);
          if (item) addConflict(item, q.reason);
        }
      }
    }

    // Suppliers
    const createdSupplierIds = idsOf('suppliers', 'create');
    const allSupplierIds = idsOf('suppliers');
    const allSalesIds = idsOf('supplier_sales');
    if (createdSupplierIds.length > 0) {
      const suppRefQueries: Array<{ sql: string; reason: string }> = [
        {
          sql: `SELECT DISTINCT supplier_id FROM products WHERE supplier_id = ANY($1::uuid[])`,
          reason: 'Supplier sudah terhubung ke data produk.',
        },
        {
          sql: `SELECT DISTINCT supplier_id FROM goods_receipts WHERE supplier_id = ANY($1::uuid[])`,
          reason: 'Supplier sudah digunakan pada penerimaan barang.',
        },
        {
          sql: `SELECT DISTINCT supplier_id FROM supplier_invoices WHERE supplier_id = ANY($1::uuid[])`,
          reason: 'Supplier sudah digunakan pada faktur pembelian.',
        },
        {
          sql: `SELECT DISTINCT supplier_id FROM price_history WHERE supplier_id = ANY($1::uuid[])`,
          reason: 'Supplier sudah direferensikan pada riwayat harga.',
        },
      ];
      for (const q of suppRefQueries) {
        const res = await client.query(q.sql, [createdSupplierIds]);
        for (const row of res.rows) {
          const item = itemByKey.get(`suppliers:${row.supplier_id}`);
          if (item) addConflict(item, q.reason);
        }
      }
    }
    if (allSupplierIds.length > 0) {
      const extraSales = await client.query(
        `SELECT supplier_id, name FROM supplier_sales
         WHERE supplier_id = ANY($1::uuid[])
           AND NOT (id = ANY($2::uuid[]))
           AND created_at >= $3`,
        [allSupplierIds, allSalesIds, batchCreatedAt]
      );
      for (const row of extraSales.rows) {
        const item = itemByKey.get(`suppliers:${row.supplier_id}`);
        if (item) addConflict(item, `Sudah memiliki kontak sales baru (${row.name}) setelah import.`);
      }
    }

    // Categories (action = 'create')
    const createdCatIds = idsOf('categories', 'create');
    const allCatIdsInBatch = items
      .filter((i) => i.table_name === 'categories')
      .map((i) => i.record_id);
    if (createdCatIds.length > 0) {
      const catProducts = await client.query(
        `SELECT DISTINCT category_id FROM products WHERE category_id = ANY($1::uuid[])`,
        [createdCatIds]
      );
      for (const row of catProducts.rows) {
        const item = itemByKey.get(`categories:${row.category_id}`);
        if (item) addConflict(item, 'Kategori sudah digunakan oleh produk.');
      }
      const catChildren = await client.query(
        `SELECT DISTINCT parent_id FROM categories
         WHERE parent_id = ANY($1::uuid[])
           AND NOT (id = ANY($2::uuid[]))`,
        [createdCatIds, allCatIdsInBatch]
      );
      for (const row of catChildren.rows) {
        const item = itemByKey.get(`categories:${row.parent_id}`);
        if (item) addConflict(item, 'Kategori sudah memiliki sub-kategori baru di luar batch ini.');
      }
      const catOpname = await client.query(
        `SELECT DISTINCT category_id FROM stock_opname_sessions WHERE category_id = ANY($1::uuid[])`,
        [createdCatIds]
      );
      for (const row of catOpname.rows) {
        const item = itemByKey.get(`categories:${row.category_id}`);
        if (item) addConflict(item, 'Kategori sudah digunakan pada sesi stock opname.');
      }
    }

    // Brands (action = 'create')
    const createdBrandIds = idsOf('brands', 'create');
    if (createdBrandIds.length > 0) {
      const brandProducts = await client.query(
        `SELECT DISTINCT brand_id FROM products WHERE brand_id = ANY($1::uuid[])`,
        [createdBrandIds]
      );
      for (const row of brandProducts.rows) {
        const item = itemByKey.get(`brands:${row.brand_id}`);
        if (item) addConflict(item, 'Merek sudah digunakan oleh produk.');
      }
    }

    return conflicts;
  }

  private static async restoreRow(
    client: PoolClient,
    table: ImportSnapshotTable,
    recordId: string,
    beforeData: Record<string, unknown>
  ): Promise<void> {
    const entries = Object.entries(beforeData).filter(([col]) => !SKIP_RESTORE_COLUMNS.has(col));
    if (entries.length === 0) return;

    const setClauses = entries.map(([col], idx) => {
      const cast = JSON_COLUMNS.has(col) ? '::jsonb' : '';
      return `${col} = $${idx + 1}${cast}`;
    });
    const values = entries.map(([col, val]) =>
      JSON_COLUMNS.has(col) && val !== null && val !== undefined
        ? JSON.stringify(val)
        : val
    );

    if (table === 'products') {
      setClauses.push(
        `updated_at = CURRENT_TIMESTAMP`,
        `embedding = NULL`,
        `embedding_text = NULL`,
        `embedding_updated_at = NULL`
      );
    } else if (table !== 'price_history' && table !== 'stock_movements') {
      setClauses.push(`updated_at = CURRENT_TIMESTAMP`);
    }

    values.push(recordId);
    await client.query(
      `UPDATE ${table} SET ${setClauses.join(', ')} WHERE id = $${values.length}`,
      values
    );
  }

  private static async tryDeleteAutoCreated(
    client: PoolClient,
    item: StoredBatchItem
  ): Promise<ImportRollbackKeptDependency | null> {
    const currentRes = await client.query(`SELECT * FROM ${item.table_name} WHERE id = $1`, [
      item.record_id,
    ]);
    const current = currentRes.rows[0] as Record<string, unknown> | undefined;
    if (!current) {
      return null;
    }

    const label = item.label || item.identifier || item.record_id;
    const table = item.table_name as 'categories' | 'brands' | 'units';

    if (item.after_data && findDriftedColumns(current, item.after_data).length > 0) {
      return {
        table,
        id: item.record_id,
        label,
        reason: 'Sudah diubah secara manual setelah import.',
      };
    }

    if (table === 'brands') {
      const ref = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM products WHERE brand_id = $1`,
        [item.record_id]
      );
      if (Number(ref.rows[0]?.cnt ?? 0) > 0) {
        return { table, id: item.record_id, label, reason: 'Masih digunakan oleh produk lain.' };
      }
    } else if (table === 'categories') {
      const refProd = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM products WHERE category_id = $1`,
        [item.record_id]
      );
      const refChild = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM categories WHERE parent_id = $1`,
        [item.record_id]
      );
      const refOpname = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM stock_opname_sessions WHERE category_id = $1`,
        [item.record_id]
      );
      if (
        Number(refProd.rows[0]?.cnt ?? 0) > 0 ||
        Number(refChild.rows[0]?.cnt ?? 0) > 0 ||
        Number(refOpname.rows[0]?.cnt ?? 0) > 0
      ) {
        return {
          table,
          id: item.record_id,
          label,
          reason: 'Masih digunakan oleh produk, sub-kategori, atau stock opname.',
        };
      }
    } else if (table === 'units') {
      const nameKey = String(current.name_key || '').trim().toLowerCase();
      if (nameKey) {
        const refUnit = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM variant_units
           WHERE LOWER(REGEXP_REPLACE(unit_name, '[^a-z0-9]', '', 'gi')) = $1`,
          [nameKey]
        );
        if (Number(refUnit.rows[0]?.cnt ?? 0) > 0) {
          return {
            table,
            id: item.record_id,
            label,
            reason: 'Masih digunakan oleh satuan varian produk lain.',
          };
        }
      }
    }

    await client.query(`DELETE FROM ${table} WHERE id = $1`, [item.record_id]);
    return null;
  }

  static async rollbackBatch(
    batchId: string,
    actor: { role: string; userId?: string | null; actorName: string }
  ): Promise<ImportRollbackResult> {
    if (!UUID_REGEX.test(batchId)) {
      throw new AppHttpError(400, 'Format ID batch import tidak valid.', 'INVALID_BATCH_ID');
    }

    const client = await pool.connect();
    let entity: ImportEntityType = 'products';
    const deletedProductIds: string[] = [];

    try {
      await client.query('BEGIN');

      const batchRes = await client.query(
        `SELECT
           id, entity, mode, status, summary, created_at, expires_at, snapshots_purged_at,
           (CURRENT_TIMESTAMP <= expires_at) AS within_window
         FROM import_batches
         WHERE id = $1
         FOR UPDATE`,
        [batchId]
      );

      if (batchRes.rows.length === 0) {
        throw new AppHttpError(404, 'Riwayat batch import tidak ditemukan.', 'IMPORT_BATCH_NOT_FOUND');
      }

      const batch = batchRes.rows[0];
      entity = batch.entity as ImportEntityType;

      const perm = canRoleRollbackBatch(actor.role, entity, batch.mode, batch.summary);
      if (!perm.allowed) {
        throw new AppHttpError(
          403,
          perm.reason || 'Anda tidak memiliki izin untuk melakukan rollback batch ini.',
          'FORBIDDEN'
        );
      }

      if (batch.status === 'rolled_back') {
        throw new AppHttpError(
          409,
          'Batch import ini sudah pernah di-rollback sebelumnya.',
          'IMPORT_ALREADY_ROLLED_BACK'
        );
      }

      if (!batch.within_window || batch.snapshots_purged_at) {
        // Ensure expired snapshot is purged right away if not yet purged.
        if (!batch.snapshots_purged_at) {
          await client.query(`DELETE FROM import_batch_items WHERE batch_id = $1`, [batchId]);
          await client.query(
            `UPDATE import_batches SET snapshots_purged_at = CURRENT_TIMESTAMP WHERE id = $1`,
            [batchId]
          );
          await client.query('COMMIT');
        } else {
          await client.query('ROLLBACK');
        }
        throw new AppHttpError(
          410,
          'Batas waktu rollback 30 menit telah berakhir dan snapshot sudah dibersihkan.',
          'IMPORT_ROLLBACK_EXPIRED'
        );
      }

      const itemsRes = await client.query(
        `SELECT seq, table_name, record_id, action, identifier, label, before_data, after_data
         FROM import_batch_items
         WHERE batch_id = $1
         ORDER BY seq DESC`,
        [batchId]
      );
      const items = itemsRes.rows as StoredBatchItem[];

      const conflicts = await this.collectConflicts(
        client,
        new Date(batch.created_at),
        items
      );
      if (conflicts.length > 0) {
        throw new AppHttpError(
          409,
          `Rollback dibatalkan karena ditemukan ${conflicts.length} data yang sudah berubah atau digunakan transaksi lain.`,
          'IMPORT_ROLLBACK_CONFLICT',
          { conflict_count: conflicts.length, conflicts }
        );
      }

      const rollbackSummary: ImportRollbackSummary = {
        deleted_count: 0,
        restored_count: 0,
        deleted_auto_created_count: 0,
        kept_auto_created_count: 0,
        by_table: {},
        kept_auto_created: [],
      };
      const bump = (table: string, kind: 'deleted' | 'restored') => {
        if (!rollbackSummary.by_table[table]) {
          rollbackSummary.by_table[table] = { deleted: 0, restored: 0 };
        }
        rollbackSummary.by_table[table][kind]++;
      };

      // Pre-step: demote is_base_unit on touched variants before restoring variant_units
      const touchedUnitVariantIds = new Set<string>();
      for (const item of items) {
        if (
          item.table_name === 'variant_units' &&
          item.action === 'update' &&
          item.before_data &&
          item.before_data.variant_id
        ) {
          touchedUnitVariantIds.add(String(item.before_data.variant_id));
        }
      }
      if (touchedUnitVariantIds.size > 0) {
        await client.query(
          `UPDATE variant_units SET is_base_unit = FALSE
           WHERE variant_id = ANY($1::uuid[]) AND is_base_unit = TRUE`,
          [Array.from(touchedUnitVariantIds)]
        );
      }

      // Pass 1: reverse create & update mutations (seq DESC)
      for (const item of items) {
        if (item.action === 'auto_create') continue;
        if (!ALLOWED_TABLES.has(item.table_name)) continue;

        if (item.action === 'create') {
          await client.query(`DELETE FROM ${item.table_name} WHERE id = $1`, [item.record_id]);
          if (item.table_name === 'products') {
            deletedProductIds.push(item.record_id);
          }
          rollbackSummary.deleted_count++;
          bump(item.table_name, 'deleted');
        } else if (item.action === 'update' && item.before_data) {
          await this.restoreRow(client, item.table_name, item.record_id, item.before_data);
          rollbackSummary.restored_count++;
          bump(item.table_name, 'restored');
        }
      }

      // Pass 2: conditionally remove auto-created master records (seq DESC -> child before parent)
      for (const item of items) {
        if (item.action !== 'auto_create') continue;
        if (
          item.table_name !== 'categories' &&
          item.table_name !== 'brands' &&
          item.table_name !== 'units'
        ) {
          continue;
        }
        const kept = await this.tryDeleteAutoCreated(client, item);
        if (kept) {
          rollbackSummary.kept_auto_created_count++;
          rollbackSummary.kept_auto_created.push(kept);
        } else {
          rollbackSummary.deleted_auto_created_count++;
          bump(item.table_name, 'deleted');
        }
      }

      // Purge snapshots and mark batch rolled_back
      await client.query(`DELETE FROM import_batch_items WHERE batch_id = $1`, [batchId]);
      const updatedBatch = await client.query(
        `UPDATE import_batches
         SET status = 'rolled_back',
             rolled_back_at = CURRENT_TIMESTAMP,
             rolled_back_by = $2,
             rolled_back_user_id = $3,
             rollback_summary = $4::jsonb,
             snapshots_purged_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING rolled_back_at, rolled_back_by`,
        [batchId, (actor.actorName || 'Admin').slice(0, 100), actor.userId || null, JSON.stringify(rollbackSummary)]
      );

      await client.query('COMMIT');

      if (entity === 'products') {
        for (const pid of deletedProductIds) {
          EmbeddingService.removeProductFromIndex(pid);
        }
        EmbeddingService.initializeInBackground().catch(() => {});
      }

      return {
        batch_id: batchId,
        entity,
        status: 'rolled_back',
        rolled_back_at: new Date(updatedBatch.rows[0].rolled_back_at).toISOString(),
        rolled_back_by: updatedBatch.rows[0].rolled_back_by,
        rollback_summary: rollbackSummary,
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore if transaction already closed (e.g. expired purge branch)
      }
      throw error;
    } finally {
      client.release();
    }
  }
}

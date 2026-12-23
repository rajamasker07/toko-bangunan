import type { Pool, PoolClient } from 'pg';
import type {
  ImportCellIssue,
  ImportCommitErrorItem,
  ImportPreviewRow,
  ImportPreviewSummary,
  ImportRowAction,
  ImportRowStatus,
  ImportSnapshotAction,
  ImportSnapshotTable,
} from '../../types/import.js';
import { generateUUIDv7 } from '../../utils/uuid.js';
import { normalizeWhitespace } from '../../utils/spreadsheetParser.js';

export type Queryable = Pool | PoolClient;

export interface ImportChangeRecord {
  seq: number;
  table_name: ImportSnapshotTable;
  record_id: string;
  action: ImportSnapshotAction;
  identifier: string | null;
  label: string | null;
  before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown> | null;
}

const EXCLUDED_SNAPSHOT_COLUMNS = new Set([
  'embedding',
  'embedding_text',
  'embedding_updated_at',
]);

/**
 * Normalizes a database row into a compact JSON-safe snapshot while omitting
 * background-mutated AI embedding columns that should never cause rollback conflicts.
 */
export function sanitizeSnapshotRow(
  row: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (EXCLUDED_SNAPSHOT_COLUMNS.has(key)) continue;
    if (value instanceof Date) {
      out[key] = value.toISOString();
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Collects ordered DB mutations during an import commit transaction so they can
 * be persisted to `import_batch_items` and cleanly reversed on rollback.
 * Automatically deduplicates repeated mutations on the same (table_name, record_id).
 */
export class ImportChangeCollector {
  private seqCounter = 0;
  private records: ImportChangeRecord[] = [];
  private indexByKey = new Map<string, number>();

  record(input: {
    table: ImportSnapshotTable;
    id: string;
    action: ImportSnapshotAction;
    identifier?: string | null;
    label?: string | null;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  }): void {
    const key = `${input.table}:${input.id}`;
    const existingIdx = this.indexByKey.get(key);
    const cleanBefore = sanitizeSnapshotRow(input.before);
    const cleanAfter = sanitizeSnapshotRow(input.after);

    if (existingIdx !== undefined) {
      const existing = this.records[existingIdx];
      // Preserve original action (create / auto_create stays create/auto_create)
      // and preserve original before_data for updates touched more than once.
      if (cleanAfter) {
        existing.after_data = cleanAfter;
      }
      if (input.identifier) existing.identifier = input.identifier;
      if (input.label) existing.label = input.label;
      return;
    }

    const record: ImportChangeRecord = {
      seq: ++this.seqCounter,
      table_name: input.table,
      record_id: input.id,
      action: input.action,
      identifier: input.identifier ? String(input.identifier).slice(0, 255) : null,
      label: input.label ? String(input.label).slice(0, 255) : null,
      before_data: input.action === 'update' ? cleanBefore : null,
      after_data: cleanAfter,
    };
    this.indexByKey.set(key, this.records.length);
    this.records.push(record);
  }

  hasChanges(): boolean {
    return this.records.length > 0;
  }

  getRecords(): ImportChangeRecord[] {
    return [...this.records];
  }

  getLastSeq(): number {
    return this.seqCounter;
  }
}

export interface ExistingCategoryRow {
  id: string;
  name: string;
  parent_id: string | null;
  description: string | null;
}

export function deriveRowStatus(
  action: ImportRowAction,
  messages: ImportCellIssue[]
): ImportRowStatus {
  if (action === 'invalid' || messages.some((m) => m.severity === 'error')) {
    return 'error';
  }
  if (messages.some((m) => m.severity === 'warning')) {
    return 'warning';
  }
  return 'valid';
}

/**
 * Membersihkan nilai raw spreadsheet agar tidak menyertakan key bernilai null, undefined,
 * atau string kosong. Ini mereduksi ukuran payload JSON hingga 70-80% pada ribuan baris,
 * mencegah browser mengalami lag/freeze saat mem-parsing respons preview.
 */
export function cleanRawSpreadsheetValues(
  values?: Record<string, unknown> | null
): Record<string, string | number | boolean | null> {
  if (!values) return {};
  const cleaned: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(values)) {
    if (v !== null && v !== undefined && String(v).trim() !== '') {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        cleaned[k] = v;
      } else {
        cleaned[k] = String(v);
      }
    }
  }
  return cleaned;
}

export function buildPreviewSummary(
  rows: ImportPreviewRow[],
  autoCreate?: { categories: string[]; brands: string[]; units: string[] }
): ImportPreviewSummary {
  let valid_rows = 0;
  let error_rows = 0;
  let warning_rows = 0;
  let to_create = 0;
  let to_update = 0;
  let to_skip = 0;

  for (const row of rows) {
    if (row.status === 'error') {
      error_rows++;
    } else {
      valid_rows++;
      if (row.status === 'warning') {
        warning_rows++;
      }
      if (row.action === 'create') to_create++;
      else if (row.action === 'update') to_update++;
      else if (row.action === 'skip') to_skip++;
    }
  }

  return {
    total_rows: rows.length,
    valid_rows,
    error_rows,
    warning_rows,
    to_create,
    to_update,
    to_skip,
    ...(autoCreate ? { auto_create_dependencies: autoCreate } : {}),
  };
}

export function extractCommitErrorsFromPreview(rows: ImportPreviewRow[]): ImportCommitErrorItem[] {
  const errors: ImportCommitErrorItem[] = [];
  for (const row of rows) {
    for (const msg of row.messages) {
      if (msg.severity === 'error') {
        errors.push({
          row_number: row.row_number,
          identifier: row.identifier ?? null,
          field: msg.field,
          message: msg.message,
        });
      }
    }
  }
  return errors;
}

/**
 * Registry in-memory & transaksional untuk resolusi hierarki kategori berdasarkan nama/path.
 * Mendukung mode simulasi (dry-run read-only) maupun mode persist (commit di dalam PoolClient).
 */
export class CategoryRegistry {
  private byId = new Map<string, ExistingCategoryRow>();
  private byParentAndLowerName = new Map<string, ExistingCategoryRow>();
  private byLowerName = new Map<string, ExistingCategoryRow[]>();
  private virtualCounter = 0;
  private autoCreatedPaths: string[] = [];

  constructor(existingRows: ExistingCategoryRow[]) {
    for (const row of existingRows) {
      this.registerRow(row);
    }
  }

  static async load(db: Queryable): Promise<CategoryRegistry> {
    const res = await db.query(
      'SELECT id, name, parent_id, description FROM categories ORDER BY name ASC'
    );
    return new CategoryRegistry(res.rows as ExistingCategoryRow[]);
  }

  private makeParentKey(parentId: string | null, name: string): string {
    return `${parentId ?? 'ROOT'}::${normalizeWhitespace(name).toLowerCase()}`;
  }

  private registerRow(row: ExistingCategoryRow): void {
    this.byId.set(row.id, row);
    const key = this.makeParentKey(row.parent_id, row.name);
    this.byParentAndLowerName.set(key, row);

    const lower = normalizeWhitespace(row.name).toLowerCase();
    const list = this.byLowerName.get(lower) ?? [];
    if (!list.some((item) => item.id === row.id)) {
      list.push(row);
      this.byLowerName.set(lower, list);
    }
  }

  getById(id: string): ExistingCategoryRow | undefined {
    return this.byId.get(id);
  }

  findByParentAndName(parentId: string | null, name: string): ExistingCategoryRow | undefined {
    return this.byParentAndLowerName.get(this.makeParentKey(parentId, name));
  }

  findAllByLowerName(name: string): ExistingCategoryRow[] {
    return this.byLowerName.get(normalizeWhitespace(name).toLowerCase()) ?? [];
  }

  getFullPath(categoryId: string): string {
    const parts: string[] = [];
    const visited = new Set<string>();
    let currentId: string | null = categoryId;

    while (currentId && !visited.has(currentId)) {
      visited.add(currentId);
      const node = this.byId.get(currentId);
      if (!node) break;
      parts.unshift(node.name);
      currentId = node.parent_id;
    }

    return parts.join(' > ');
  }

  getAutoCreatedPaths(): string[] {
    return [...this.autoCreatedPaths];
  }

  /**
   * Pastikan node kategori dengan (parentId, name) ada; buat jika belum ada.
   * Jika db === null -> simulasi read-only (dry-run).
   */
  async ensureCategoryNode(
    parentId: string | null,
    rawName: string,
    description: string | null,
    db: Queryable | null,
    recordAsAutoCreated = true,
    collector?: ImportChangeCollector | null
  ): Promise<{ category: ExistingCategoryRow; created: boolean }> {
    const name = normalizeWhitespace(rawName);
    const existing = this.findByParentAndName(parentId, name);
    if (existing) {
      return { category: existing, created: false };
    }

    let createdRow: ExistingCategoryRow;
    let rawInserted: Record<string, unknown> | null = null;
    if (db) {
      const id = generateUUIDv7();
      const inserted = await db.query(
        `INSERT INTO categories (id, name, parent_id, description)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [id, name, parentId, description]
      );
      rawInserted = inserted.rows[0] as Record<string, unknown>;
      createdRow = rawInserted as unknown as ExistingCategoryRow;
    } else {
      this.virtualCounter++;
      createdRow = {
        id: `virtual-cat-${this.virtualCounter}`,
        name,
        parent_id: parentId,
        description,
      };
    }

    this.registerRow(createdRow);
    const fullPath = this.getFullPath(createdRow.id);
    if (recordAsAutoCreated) {
      if (!this.autoCreatedPaths.includes(fullPath)) {
        this.autoCreatedPaths.push(fullPath);
      }
    }

    if (db && collector && rawInserted) {
      collector.record({
        table: 'categories',
        id: createdRow.id,
        action: recordAsAutoCreated ? 'auto_create' : 'create',
        identifier: fullPath,
        label: createdRow.name,
        after: rawInserted,
      });
    }

    return { category: createdRow, created: true };
  }

  /**
   * Resolve string kategori atau path induk (e.g. "Bahan Bangunan Dasar > Semen & Mortar").
   * Untuk segmen tunggal tanpa ">", cek kecocokan root dulu, lalu kecocokan unik di tree
   * sebelum membuat kategori baru di root.
   */
  async resolveCategoryPath(
    rawPath: string,
    db: Queryable | null,
    recordAsAutoCreated = true,
    collector?: ImportChangeCollector | null
  ): Promise<
    | { ok: true; category: ExistingCategoryRow; autoCreatedCount: number }
    | { ok: false; error: string }
  > {
    const rawSegments = rawPath.split('>').map((s) => normalizeWhitespace(s));
    if (rawSegments.length === 0 || rawSegments.some((s) => !s)) {
      return {
        ok: false,
        error: `Format path kategori tidak valid ("${rawPath}"). Gunakan pemisah " > " tanpa segmen kosong.`,
      };
    }

    for (const seg of rawSegments) {
      if (seg.length > 100) {
        return {
          ok: false,
          error: `Nama segmen kategori "${seg.slice(0, 30)}..." melebihi batas 100 karakter.`,
        };
      }
    }

    if (rawSegments.length === 1) {
      const singleName = rawSegments[0];
      const atRoot = this.findByParentAndName(null, singleName);
      if (atRoot) {
        return { ok: true, category: atRoot, autoCreatedCount: 0 };
      }

      const anywhere = this.findAllByLowerName(singleName);
      if (anywhere.length === 1) {
        return { ok: true, category: anywhere[0], autoCreatedCount: 0 };
      }
      if (anywhere.length > 1) {
        return {
          ok: false,
          error: `Kategori "${singleName}" ditemukan di beberapa cabang berbeda. Tuliskan path lengkapnya (contoh: "Induk > ${singleName}").`,
        };
      }

      const { category, created } = await this.ensureCategoryNode(
        null,
        singleName,
        null,
        db,
        recordAsAutoCreated,
        collector
      );
      return { ok: true, category, autoCreatedCount: created ? 1 : 0 };
    }

    let currentParentId: string | null = null;
    let lastCategory: ExistingCategoryRow | null = null;
    let autoCreatedCount = 0;

    for (const seg of rawSegments) {
      const { category, created } = await this.ensureCategoryNode(
        currentParentId,
        seg,
        null,
        db,
        recordAsAutoCreated,
        collector
      );
      if (created) autoCreatedCount++;
      currentParentId = category.id;
      lastCategory = category;
    }

    return { ok: true, category: lastCategory!, autoCreatedCount };
  }

  async updateDescription(
    id: string,
    name: string,
    description: string | null,
    db: Queryable | null,
    collector?: ImportChangeCollector | null
  ): Promise<void> {
    const existing = this.byId.get(id);
    if (!existing) return;

    const nextName = normalizeWhitespace(name);
    if (db) {
      let beforeRow: Record<string, unknown> | null = null;
      if (collector) {
        const beforeRes = await db.query('SELECT * FROM categories WHERE id = $1', [id]);
        beforeRow = (beforeRes.rows[0] as Record<string, unknown>) || null;
      }
      const updated = await db.query(
        `UPDATE categories
         SET name = $1, description = $2, updated_at = CURRENT_TIMESTAMP
         WHERE id = $3
         RETURNING *`,
        [nextName, description, id]
      );
      if (collector && beforeRow && updated.rows[0]) {
        collector.record({
          table: 'categories',
          id,
          action: 'update',
          identifier: this.getFullPath(id),
          label: nextName,
          before: beforeRow,
          after: updated.rows[0] as Record<string, unknown>,
        });
      }
    }

    const oldKey = this.makeParentKey(existing.parent_id, existing.name);
    this.byParentAndLowerName.delete(oldKey);
    existing.name = nextName;
    existing.description = description;
    this.registerRow(existing);
  }
}

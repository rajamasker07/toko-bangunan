export type ImportEntityType = 'products' | 'suppliers' | 'categories' | 'brands';
export type ImportFileFormat = 'xlsx' | 'csv';
export type ImportDuplicateMode = 'skip' | 'upsert';
export type ImportRowStatus = 'valid' | 'warning' | 'error';
export type ImportRowAction = 'create' | 'update' | 'skip' | 'invalid';

export interface ImportCellIssue {
  severity: 'error' | 'warning';
  field?: string;
  code?: string;
  message: string;
}

export interface ImportAutoCreateDependencies {
  categories: string[];
  brands: string[];
  units: string[];
}

export interface ImportPreviewSummary {
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  warning_rows: number;
  to_create: number;
  to_update: number;
  to_skip: number;
  auto_create_dependencies?: ImportAutoCreateDependencies;
}

export interface ImportPreviewRow {
  row_number: number;
  status: ImportRowStatus;
  action: ImportRowAction;
  identifier?: string | null;
  label?: string | null;
  raw: Record<string, string | number | boolean | null>;
  normalized?: Record<string, unknown>;
  messages: ImportCellIssue[];
}

export interface ImportPreviewResult {
  entity: ImportEntityType;
  file_name: string;
  file_format: ImportFileFormat;
  mode: ImportDuplicateMode;
  summary: ImportPreviewSummary;
  columns: string[];
  rows: ImportPreviewRow[];
  truncated?: boolean;
}

export interface ImportCommitErrorItem {
  row_number: number;
  identifier?: string | null;
  field?: string;
  message: string;
}

export interface ImportCommitSummary {
  total_rows: number;
  processed_rows: number;
  created_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  auto_created?: {
    categories: number;
    brands: number;
    units: number;
  };
}

export interface ImportCommitResult {
  entity: ImportEntityType;
  mode: ImportDuplicateMode;
  committed: boolean;
  summary: ImportCommitSummary;
  errors: ImportCommitErrorItem[];
  batch_id?: string | null;
  created_at?: string | null;
  expires_at?: string | null;
  remaining_seconds?: number;
}

export type ImportBatchStatus = 'committed' | 'rolled_back';
export type ImportSnapshotAction = 'create' | 'update' | 'auto_create';
export type ImportSnapshotTable =
  | 'products'
  | 'product_variants'
  | 'variant_units'
  | 'price_history'
  | 'stock_movements'
  | 'suppliers'
  | 'supplier_sales'
  | 'categories'
  | 'brands'
  | 'units';

export interface ImportRollbackKeptDependency {
  table: 'categories' | 'brands' | 'units';
  id: string;
  label: string;
  reason: string;
}

export interface ImportRollbackSummary {
  deleted_count: number;
  restored_count: number;
  deleted_auto_created_count: number;
  kept_auto_created_count: number;
  by_table: Record<string, { deleted: number; restored: number }>;
  kept_auto_created: ImportRollbackKeptDependency[];
}

export interface ImportRollbackConflictItem {
  table: string;
  record_id: string;
  identifier: string | null;
  label: string | null;
  reason: string;
}

export interface ImportBatchHistoryItem {
  id: string;
  entity: ImportEntityType;
  mode: ImportDuplicateMode;
  file_name: string | null;
  status: ImportBatchStatus;
  summary: ImportCommitSummary;
  user_id: string | null;
  created_by: string;
  created_at: string;
  expires_at: string;
  remaining_seconds: number;
  can_rollback: boolean;
  cannot_rollback_reason: string | null;
  rolled_back_at: string | null;
  rolled_back_by: string | null;
  rollback_summary: ImportRollbackSummary | null;
  snapshots_purged_at: string | null;
}

export interface ImportBatchListResponse {
  items: ImportBatchHistoryItem[];
  total: number;
  page: number;
  limit: number;
  server_time: string;
}

export interface ImportRollbackResult {
  batch_id: string;
  entity: ImportEntityType;
  status: 'rolled_back';
  rolled_back_at: string;
  rolled_back_by: string;
  rollback_summary: ImportRollbackSummary;
}

export interface ImportExecutionContext {
  userId?: string | null;
  createdBy: string;
  allowBuyPrice: boolean;
  allowPricingWrite: boolean;
  filename?: string | null;
}

export interface ParsedSpreadsheetRow {
  row_number: number;
  values: Record<string, string | number | boolean | null>;
}

export interface ParsedSpreadsheet {
  headers: string[];
  rows: ParsedSpreadsheetRow[];
}

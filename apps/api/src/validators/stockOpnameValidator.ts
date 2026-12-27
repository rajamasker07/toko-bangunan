import { AppHttpError } from '../utils/errors.js';
import { isValidUuid, validateOptionalIdempotencyKey } from '../utils/idempotency.js';
import { validateOptionalSiteIdentifier } from '../services/siteStockService.js';
import { roundStockQty } from './stockValidator.js';

export const STOCK_OPNAME_STATUSES = [
  'IN_PROGRESS',
  'PENDING_APPROVAL',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
] as const;
export type StockOpnameStatus = (typeof STOCK_OPNAME_STATUSES)[number];

export const STOCK_OPNAME_SCOPE_TYPES = [
  'CATEGORY',
  'ZONE',
  'LOW_STOCK',
  'CUSTOM',
  'QUICK',
] as const;
export type StockOpnameScopeType = (typeof STOCK_OPNAME_SCOPE_TYPES)[number];

export interface OpnameApprovalThresholdConfig {
  abs_qty_threshold: number;
  pct_threshold: number;
  always_require_approval: boolean;
}

export const DEFAULT_OPNAME_APPROVAL_CONFIG: OpnameApprovalThresholdConfig = {
  abs_qty_threshold: 10,
  pct_threshold: 10,
  always_require_approval: false,
};

export interface OpnameCountBreakdownItem {
  unit_name: string;
  conversion_factor: number;
  qty_unit: number;
}

export interface ValidatedCreateOpnameSessionInput {
  title?: string;
  site_id?: string;
  scope_type: StockOpnameScopeType;
  category_id?: string;
  warehouse_location_id?: string;
  zone_name?: string;
  variant_ids: string[];
  is_blind_count: boolean;
  notes?: string;
  max_items: number;
}

export interface ValidatedAddOpnameItemInput {
  variant_id: string;
  location_note?: string;
  notes?: string;
}

export interface ValidatedRecordOpnameItemInput {
  clear_count: boolean;
  counted_qty_base: number | null;
  count_breakdown: OpnameCountBreakdownItem[];
  location_note?: string | null;
  notes?: string | null;
  expected_previous_stock?: number;
  stock_at_count?: number;
}

export interface ValidatedQuickOpnameInput {
  site_id?: string;
  variant_id: string;
  counted_qty_base: number;
  count_breakdown: OpnameCountBreakdownItem[];
  stock_at_count?: number;
  location_note?: string | null;
  notes?: string | null;
}

export interface ValidatedSubmitOpnameInput {
  allow_uncounted: boolean;
  submit_notes?: string;
  idempotency_key?: string;
  enforce_expected_stock?: boolean;
  expected_stocks?: Record<string, number>;
}

export interface ValidatedApproveOpnameInput {
  review_notes?: string;
  idempotency_key?: string;
}

export interface ValidatedRejectOpnameInput {
  review_notes: string;
  reopen: boolean;
}

export interface ValidatedCancelOpnameInput {
  cancel_reason: string;
}

const MAX_STOCK_NUMERIC = 9_999_999_999.99;

function parseFiniteNumber(raw: unknown): number | null {
  if (raw === undefined || raw === null || typeof raw === 'boolean') return null;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return null;
    const parsed = Number(raw.replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  return null;
}

function normalizeOptionalString(
  raw: unknown,
  fieldLabel: string,
  maxLength: number
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new AppHttpError(400, `${fieldLabel} harus berupa teks.`, 'INVALID_INPUT');
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) {
    throw new AppHttpError(
      400,
      `${fieldLabel} maksimal ${maxLength} karakter.`,
      'INVALID_INPUT'
    );
  }
  return trimmed;
}

function normalizeNullableString(
  raw: unknown,
  fieldLabel: string,
  maxLength: number
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    throw new AppHttpError(400, `${fieldLabel} harus berupa teks.`, 'INVALID_INPUT');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new AppHttpError(
      400,
      `${fieldLabel} maksimal ${maxLength} karakter.`,
      'INVALID_INPUT'
    );
  }
  return trimmed;
}

export function normalizeOpnameConfig(raw: unknown): OpnameApprovalThresholdConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_OPNAME_APPROVAL_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const absQty = parseFiniteNumber(obj.abs_qty_threshold);
  const pct = parseFiniteNumber(obj.pct_threshold);
  return {
    abs_qty_threshold:
      absQty !== null && absQty >= 0 && absQty <= 1_000_000
        ? roundStockQty(absQty)
        : DEFAULT_OPNAME_APPROVAL_CONFIG.abs_qty_threshold,
    pct_threshold:
      pct !== null && pct >= 0 && pct <= 1000
        ? roundStockQty(pct)
        : DEFAULT_OPNAME_APPROVAL_CONFIG.pct_threshold,
    always_require_approval: Boolean(obj.always_require_approval),
  };
}

export function computeItemVariance(
  systemStock: number,
  countedQty: number,
  config: OpnameApprovalThresholdConfig
): {
  variance_qty: number;
  variance_pct: number | null;
  requires_approval: boolean;
} {
  const sys = roundStockQty(systemStock);
  const counted = roundStockQty(countedQty);
  const varianceQty = roundStockQty(counted - sys);
  const absVariance = Math.abs(varianceQty);

  const variancePct =
    sys > 0 ? roundStockQty((varianceQty / sys) * 100) : null;

  let requiresApproval = false;
  if (absVariance > 0) {
    const exceedsAbs =
      config.abs_qty_threshold > 0 && absVariance >= config.abs_qty_threshold;
    const exceedsPct =
      variancePct !== null &&
      config.pct_threshold > 0 &&
      Math.abs(variancePct) >= config.pct_threshold;
    requiresApproval = exceedsAbs || exceedsPct;
  }

  return {
    variance_qty: varianceQty,
    variance_pct: variancePct,
    requires_approval: requiresApproval,
  };
}

export function validateOpnameConfigInput(raw: unknown): OpnameApprovalThresholdConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload pengaturan opname tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const absQty = parseFiniteNumber(obj.abs_qty_threshold);
  if (absQty === null || absQty < 0 || absQty > 1_000_000) {
    throw new AppHttpError(
      400,
      'abs_qty_threshold harus berupa angka antara 0 hingga 1.000.000.',
      'INVALID_CONFIG'
    );
  }
  const pct = parseFiniteNumber(obj.pct_threshold);
  if (pct === null || pct < 0 || pct > 1000) {
    throw new AppHttpError(
      400,
      'pct_threshold harus berupa angka antara 0 hingga 1000 (%).',
      'INVALID_CONFIG'
    );
  }
  if (
    obj.always_require_approval !== undefined &&
    typeof obj.always_require_approval !== 'boolean'
  ) {
    throw new AppHttpError(
      400,
      'always_require_approval harus berupa boolean (true/false).',
      'INVALID_CONFIG'
    );
  }
  return {
    abs_qty_threshold: roundStockQty(absQty),
    pct_threshold: roundStockQty(pct),
    always_require_approval: Boolean(obj.always_require_approval),
  };
}

export function validateCreateOpnameSessionInput(raw: unknown): ValidatedCreateOpnameSessionInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload pembuatan sesi opname tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;

  const scopeRaw =
    typeof obj.scope_type === 'string' && obj.scope_type.trim()
      ? obj.scope_type.trim().toUpperCase()
      : 'CATEGORY';

  if (!(STOCK_OPNAME_SCOPE_TYPES as readonly string[]).includes(scopeRaw)) {
    throw new AppHttpError(
      400,
      `scope_type tidak valid. Pilih salah satu: ${STOCK_OPNAME_SCOPE_TYPES.join(', ')}.`,
      'INVALID_SCOPE_TYPE'
    );
  }
  const scopeType = scopeRaw as StockOpnameScopeType;

  const title = normalizeOptionalString(obj.title, 'Judul sesi opname', 180);
  const notes = normalizeOptionalString(obj.notes, 'Catatan sesi', 1000);
  const zoneName = normalizeOptionalString(obj.zone_name, 'Nama zona/area', 120);

  let categoryId: string | undefined;
  if (obj.category_id !== undefined && obj.category_id !== null && String(obj.category_id).trim() !== '') {
    const trimmed = String(obj.category_id).trim();
    if (!isValidUuid(trimmed)) {
      throw new AppHttpError(400, 'Format category_id tidak valid.', 'INVALID_CATEGORY_ID');
    }
    categoryId = trimmed;
  }

  let warehouseLocationId: string | undefined;
  if (
    obj.warehouse_location_id !== undefined &&
    obj.warehouse_location_id !== null &&
    String(obj.warehouse_location_id).trim() !== ''
  ) {
    const trimmedLoc = String(obj.warehouse_location_id).trim();
    if (!isValidUuid(trimmedLoc)) {
      throw new AppHttpError(
        400,
        'Format warehouse_location_id tidak valid.',
        'INVALID_LOCATION_ID'
      );
    }
    warehouseLocationId = trimmedLoc;
  }

  if (scopeType === 'CATEGORY' && !categoryId) {
    throw new AppHttpError(
      400,
      'Kategori wajib dipilih untuk sesi opname bertipe CATEGORY.',
      'CATEGORY_REQUIRED'
    );
  }

  if (scopeType === 'ZONE' && !zoneName && !warehouseLocationId) {
    throw new AppHttpError(
      400,
      'Nama zona/area gudang atau lokasi rak wajib diisi untuk sesi opname bertipe ZONE.',
      'ZONE_REQUIRED'
    );
  }

  const variantIds: string[] = [];
  if (obj.variant_ids !== undefined) {
    if (!Array.isArray(obj.variant_ids)) {
      throw new AppHttpError(400, 'variant_ids harus berupa array UUID.', 'INVALID_VARIANT_IDS');
    }
    if (obj.variant_ids.length > 500) {
      throw new AppHttpError(
        400,
        'Maksimal 500 varian dapat dimasukkan sekaligus saat membuat sesi opname.',
        'TOO_MANY_ITEMS'
      );
    }
    const seen = new Set<string>();
    for (const item of obj.variant_ids) {
      if (typeof item !== 'string' || !isValidUuid(item.trim())) {
        throw new AppHttpError(400, 'Terdapat UUID varian yang tidak valid di variant_ids.', 'INVALID_VARIANT_ID');
      }
      const id = item.trim();
      if (!seen.has(id)) {
        seen.add(id);
        variantIds.push(id);
      }
    }
  }

  const isBlindCount =
    obj.is_blind_count === undefined ? true : Boolean(obj.is_blind_count);

  let maxItems = 250;
  if (obj.max_items !== undefined && obj.max_items !== null) {
    const parsedMax = parseFiniteNumber(obj.max_items);
    if (parsedMax === null || !Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 500) {
      throw new AppHttpError(400, 'max_items harus berupa bilangan bulat 1–500.', 'INVALID_INPUT');
    }
    maxItems = parsedMax;
  }

  const siteId = validateOptionalSiteIdentifier(obj.site_id);

  return {
    title,
    ...(siteId ? { site_id: siteId } : {}),
    scope_type: scopeType,
    category_id: categoryId,
    warehouse_location_id: warehouseLocationId,
    zone_name: zoneName,
    variant_ids: variantIds,
    is_blind_count: isBlindCount,
    notes,
    max_items: maxItems,
  };
}

export function validateAddOpnameItemInput(raw: unknown): ValidatedAddOpnameItemInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload tambah item opname tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const variantId = typeof obj.variant_id === 'string' ? obj.variant_id.trim() : '';
  if (!isValidUuid(variantId)) {
    throw new AppHttpError(400, 'variant_id wajib berupa UUID yang valid.', 'INVALID_VARIANT_ID');
  }
  return {
    variant_id: variantId,
    location_note: normalizeOptionalString(obj.location_note, 'Catatan lokasi rak', 120),
    notes: normalizeOptionalString(obj.notes, 'Catatan item', 500),
  };
}

export function validateRecordOpnameItemInput(raw: unknown): ValidatedRecordOpnameItemInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload pencatatan hitung opname tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const clearCount = Boolean(obj.clear_count);
  const locationNote = normalizeNullableString(obj.location_note, 'Catatan lokasi rak', 120);
  const notes = normalizeNullableString(obj.notes, 'Catatan hitung', 500);

  if (clearCount) {
    return {
      clear_count: true,
      counted_qty_base: null,
      count_breakdown: [],
      location_note: locationNote,
      notes,
    };
  }

  const breakdown: OpnameCountBreakdownItem[] = [];
  if (obj.count_breakdown !== undefined && obj.count_breakdown !== null) {
    if (!Array.isArray(obj.count_breakdown)) {
      throw new AppHttpError(
        400,
        'count_breakdown harus berupa array satuan hitung campuran.',
        'INVALID_COUNT_BREAKDOWN'
      );
    }
    if (obj.count_breakdown.length > 20) {
      throw new AppHttpError(
        400,
        'count_breakdown maksimal berisi 20 baris satuan.',
        'INVALID_COUNT_BREAKDOWN'
      );
    }
    for (const entry of obj.count_breakdown) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new AppHttpError(400, 'Format baris count_breakdown tidak valid.', 'INVALID_COUNT_BREAKDOWN');
      }
      const row = entry as Record<string, unknown>;
      const unitName = normalizeOptionalString(row.unit_name, 'Nama satuan breakdown', 50);
      if (!unitName) {
        throw new AppHttpError(400, 'unit_name pada count_breakdown wajib diisi.', 'INVALID_COUNT_BREAKDOWN');
      }
      const conv = parseFiniteNumber(row.conversion_factor);
      if (conv === null || conv <= 0 || conv > 1_000_000) {
        throw new AppHttpError(
          400,
          'conversion_factor pada count_breakdown harus angka > 0.',
          'INVALID_COUNT_BREAKDOWN'
        );
      }
      const qtyUnit = parseFiniteNumber(row.qty_unit);
      if (qtyUnit === null || qtyUnit < 0 || qtyUnit > MAX_STOCK_NUMERIC) {
        throw new AppHttpError(
          400,
          'qty_unit pada count_breakdown harus angka >= 0.',
          'INVALID_COUNT_BREAKDOWN'
        );
      }
      breakdown.push({
        unit_name: unitName,
        conversion_factor: Number(conv.toFixed(4)),
        qty_unit: roundStockQty(qtyUnit),
      });
    }
  }

  const parsedDirectQty =
    obj.counted_qty_base !== undefined && obj.counted_qty_base !== null
      ? parseFiniteNumber(obj.counted_qty_base)
      : null;

  if (obj.counted_qty_base !== undefined && obj.counted_qty_base !== null && parsedDirectQty === null) {
    throw new AppHttpError(
      400,
      'counted_qty_base harus berupa angka valid (>= 0).',
      'INVALID_COUNT_QTY'
    );
  }

  let finalCountedQty: number;
  if (breakdown.length > 0) {
    const sumFromBreakdown = roundStockQty(
      breakdown.reduce((acc, row) => acc + row.qty_unit * row.conversion_factor, 0)
    );
    if (parsedDirectQty !== null) {
      const roundedDirect = roundStockQty(parsedDirectQty);
      if (Math.abs(roundedDirect - sumFromBreakdown) > 0.02) {
        throw new AppHttpError(
          400,
          `counted_qty_base (${roundedDirect}) tidak cocok dengan total rincian multi-satuan (${sumFromBreakdown}).`,
          'COUNT_BREAKDOWN_MISMATCH'
        );
      }
      finalCountedQty = roundedDirect;
    } else {
      finalCountedQty = sumFromBreakdown;
    }
  } else if (parsedDirectQty !== null) {
    finalCountedQty = roundStockQty(parsedDirectQty);
  } else {
    throw new AppHttpError(
      400,
      'counted_qty_base atau count_breakdown wajib diisi.',
      'INVALID_COUNT_QTY'
    );
  }

  if (finalCountedQty < 0 || finalCountedQty > MAX_STOCK_NUMERIC) {
    throw new AppHttpError(
      400,
      'Jumlah fisik terhitung tidak boleh negatif atau melebihi batas maksimum stok.',
      'INVALID_COUNT_QTY'
    );
  }

  let expectedPreviousStock: number | undefined;
  if (obj.expected_previous_stock !== undefined && obj.expected_previous_stock !== null) {
    const parsedExpected = parseFiniteNumber(obj.expected_previous_stock);
    if (
      parsedExpected === null ||
      Math.abs(parsedExpected) > MAX_STOCK_NUMERIC
    ) {
      throw new AppHttpError(
        400,
        'Nilai expected_previous_stock tidak valid.',
        'INVALID_EXPECTED_PREVIOUS_STOCK'
      );
    }
    expectedPreviousStock = roundStockQty(parsedExpected);
  }

  let stockAtCount: number | undefined;
  if (obj.stock_at_count !== undefined && obj.stock_at_count !== null) {
    const parsedStockAtCount = parseFiniteNumber(obj.stock_at_count);
    if (
      parsedStockAtCount === null ||
      Math.abs(parsedStockAtCount) > MAX_STOCK_NUMERIC
    ) {
      throw new AppHttpError(
        400,
        'Nilai stock_at_count tidak valid.',
        'INVALID_STOCK_AT_COUNT'
      );
    }
    stockAtCount = roundStockQty(parsedStockAtCount);
  }

  return {
    clear_count: false,
    counted_qty_base: finalCountedQty,
    count_breakdown: breakdown,
    location_note: locationNote,
    notes,
    ...(expectedPreviousStock !== undefined
      ? { expected_previous_stock: expectedPreviousStock }
      : {}),
    ...(stockAtCount !== undefined ? { stock_at_count: stockAtCount } : {}),
  };
}

export function validateQuickOpnameInput(raw: unknown): ValidatedQuickOpnameInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload Quick Opname tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const variantId = typeof obj.variant_id === 'string' ? obj.variant_id.trim() : '';
  if (!isValidUuid(variantId)) {
    throw new AppHttpError(400, 'variant_id wajib berupa UUID yang valid.', 'INVALID_VARIANT_ID');
  }
  const siteId = validateOptionalSiteIdentifier(obj.site_id);
  const recorded = validateRecordOpnameItemInput({
    ...obj,
    clear_count: false,
  });
  return {
    ...(siteId ? { site_id: siteId } : {}),
    variant_id: variantId,
    counted_qty_base: recorded.counted_qty_base!,
    count_breakdown: recorded.count_breakdown,
    ...(recorded.stock_at_count !== undefined
      ? { stock_at_count: recorded.stock_at_count }
      : recorded.expected_previous_stock !== undefined
        ? { stock_at_count: recorded.expected_previous_stock }
        : {}),
    location_note: recorded.location_note,
    notes: recorded.notes,
  };
}

export function validateSubmitOpnameInput(raw: unknown): ValidatedSubmitOpnameInput {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const idempotencyKey = validateOptionalIdempotencyKey(obj.idempotency_key);
  const enforceExpectedStock = Boolean(obj.enforce_expected_stock);

  let expectedStocks: Record<string, number> | undefined;
  if (obj.expected_stocks !== undefined && obj.expected_stocks !== null) {
    if (typeof obj.expected_stocks !== 'object' || Array.isArray(obj.expected_stocks)) {
      throw new AppHttpError(
        400,
        'expected_stocks harus berupa objek peta { [variant_id]: angka_stok }.',
        'INVALID_EXPECTED_PREVIOUS_STOCK'
      );
    }
    expectedStocks = {};
    for (const [vid, rawVal] of Object.entries(obj.expected_stocks as Record<string, unknown>)) {
      const trimmedVid = vid.trim();
      if (!isValidUuid(trimmedVid)) {
        throw new AppHttpError(
          400,
          `Kunci variant_id pada expected_stocks tidak valid: "${vid}".`,
          'INVALID_VARIANT_ID'
        );
      }
      const parsed = parseFiniteNumber(rawVal);
      if (parsed === null || parsed < 0 || parsed > MAX_STOCK_NUMERIC) {
        throw new AppHttpError(
          400,
          `Nilai expected_stocks untuk varian ${trimmedVid} harus angka >= 0.`,
          'INVALID_EXPECTED_PREVIOUS_STOCK'
        );
      }
      expectedStocks[trimmedVid] = roundStockQty(parsed);
    }
  }

  return {
    allow_uncounted: Boolean(obj.allow_uncounted),
    submit_notes: normalizeOptionalString(obj.submit_notes, 'Catatan submit opname', 1000),
    idempotency_key: idempotencyKey,
    ...(enforceExpectedStock ? { enforce_expected_stock: true } : {}),
    ...(expectedStocks ? { expected_stocks: expectedStocks } : {}),
  };
}

export function validateApproveOpnameInput(raw: unknown): ValidatedApproveOpnameInput {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const idempotencyKey = validateOptionalIdempotencyKey(obj.idempotency_key);
  return {
    review_notes: normalizeOptionalString(obj.review_notes, 'Catatan approval', 1000),
    idempotency_key: idempotencyKey,
  };
}

export function validateRejectOpnameInput(raw: unknown): ValidatedRejectOpnameInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Alasan penolakan (review_notes) wajib diisi.', 'REVIEW_NOTES_REQUIRED');
  }
  const obj = raw as Record<string, unknown>;
  const reviewNotes = normalizeOptionalString(obj.review_notes, 'Catatan penolakan', 1000);
  if (!reviewNotes || reviewNotes.length < 3) {
    throw new AppHttpError(
      400,
      'Catatan penolakan minimal 3 karakter agar petugas gudang mengetahui alasan koreksi.',
      'REVIEW_NOTES_REQUIRED'
    );
  }
  const reopen = obj.reopen === undefined ? true : Boolean(obj.reopen);
  return {
    review_notes: reviewNotes,
    reopen,
  };
}

export function validateCancelOpnameInput(raw: unknown): ValidatedCancelOpnameInput {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const reason = normalizeOptionalString(obj.cancel_reason, 'Alasan pembatalan', 1000);
  return {
    cancel_reason: reason || 'Dibatalkan oleh operator',
  };
}

import { AppHttpError } from '../utils/errors.js';
import { isValidUuid, validateOptionalIdempotencyKey } from '../utils/idempotency.js';
import { validateOptionalSiteIdentifier } from '../services/siteStockService.js';
import { roundStockQty } from './stockValidator.js';

export const GOODS_ISSUE_TYPES = [
  'SALE_MANUAL',       // Penjualan / nota manual (dihitung ke velocity penjualan)
  'PROJECT_DELIVERY',  // Kirim proyek / borongan (dihitung ke velocity penjualan)
  'INTERNAL_USE',      // Pemakaian internal toko/gudang (non-penjualan)
  'SAMPLE_PROMO',      // Sampel / promosi / bonus (non-penjualan)
] as const;
export type GoodsIssueType = (typeof GOODS_ISSUE_TYPES)[number];

export const GOODS_ISSUE_STATUSES = ['COMPLETED', 'VOIDED'] as const;
export type GoodsIssueStatus = (typeof GOODS_ISSUE_STATUSES)[number];

export interface ValidatedGoodsIssueItemInput {
  variant_id: string;
  unit_name?: string;
  conversion_factor?: number;
  qty_input: number;
  qty_base?: number;
  notes?: string;
}

export interface ValidatedCreateGoodsIssueInput {
  issue_type: GoodsIssueType;
  site_id?: string;
  recipient_name?: string;
  manual_invoice_no?: string;
  vehicle_plate?: string;
  driver_name?: string;
  notes?: string;
  photo_url?: string | null;
  signature_url?: string | null;
  external_sale_id?: string | null;
  external_delivery_id?: string | null;
  items: ValidatedGoodsIssueItemInput[];
  idempotency_key?: string;
}

export interface ValidatedVoidGoodsIssueInput {
  void_reason: string;
  idempotency_key?: string;
}

const MAX_STOCK_NUMERIC = 9_999_999_999.99;

function parseFiniteNumber(raw: unknown): number | null {
  if (raw === undefined || raw === null || typeof raw === 'boolean') return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed.replace(',', '.'));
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

function normalizeOptionalUuid(raw: unknown, fieldLabel: string): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    throw new AppHttpError(400, `${fieldLabel} harus berupa UUID yang valid.`, 'INVALID_INPUT');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isValidUuid(trimmed)) {
    throw new AppHttpError(400, `Format ${fieldLabel} tidak valid.`, 'INVALID_INPUT');
  }
  return trimmed;
}

export function validateCreateGoodsIssueInput(raw: unknown): ValidatedCreateGoodsIssueInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload barang keluar tidak valid.', 'INVALID_PAYLOAD');
  }

  const obj = raw as Record<string, unknown>;

  const rawType = typeof obj.issue_type === 'string' ? obj.issue_type.trim().toUpperCase() : 'SALE_MANUAL';
  if (!(GOODS_ISSUE_TYPES as readonly string[]).includes(rawType)) {
    throw new AppHttpError(
      400,
      `Tipe barang keluar (issue_type) tidak valid. Pilihan resmi: ${GOODS_ISSUE_TYPES.join(', ')}.`,
      'INVALID_ISSUE_TYPE'
    );
  }
  const issueType = rawType as GoodsIssueType;

  if (!Array.isArray(obj.items) || obj.items.length === 0) {
    throw new AppHttpError(
      400,
      'Daftar barang keluar (items) wajib berisi minimal 1 item.',
      'EMPTY_GOODS_ISSUE_ITEMS'
    );
  }
  if (obj.items.length > 200) {
    throw new AppHttpError(
      400,
      'Maksimal 200 baris item dalam satu dokumen barang keluar.',
      'TOO_MANY_ITEMS'
    );
  }

  const items: ValidatedGoodsIssueItemInput[] = [];
  for (let i = 0; i < obj.items.length; i++) {
    const entry = obj.items[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new AppHttpError(400, `Format item ke-${i + 1} tidak valid.`, 'INVALID_ITEM');
    }
    const row = entry as Record<string, unknown>;
    const variantId = typeof row.variant_id === 'string' ? row.variant_id.trim() : '';
    if (!isValidUuid(variantId)) {
      throw new AppHttpError(
        400,
        `Format variant_id pada item ke-${i + 1} tidak valid.`,
        'INVALID_VARIANT_ID'
      );
    }

    const unitName = normalizeOptionalString(row.unit_name, `Satuan item ke-${i + 1}`, 50);

    let conversionFactor: number | undefined;
    if (row.conversion_factor !== undefined && row.conversion_factor !== null) {
      const parsedConv = parseFiniteNumber(row.conversion_factor);
      if (parsedConv === null || parsedConv <= 0 || parsedConv > 1_000_000) {
        throw new AppHttpError(
          400,
          `Faktor konversi satuan pada item ke-${i + 1} harus lebih besar dari 0.`,
          'INVALID_CONVERSION_FACTOR'
        );
      }
      conversionFactor = Number(parsedConv.toFixed(4));
    }

    const rawQtyInput = row.qty_input !== undefined ? row.qty_input : row.qty_base;
    const parsedQtyInput = parseFiniteNumber(rawQtyInput);
    if (parsedQtyInput === null || parsedQtyInput <= 0 || parsedQtyInput > MAX_STOCK_NUMERIC) {
      throw new AppHttpError(
        400,
        `Jumlah keluar pada item ke-${i + 1} harus berupa angka lebih besar dari 0.`,
        'INVALID_QTY'
      );
    }
    const qtyInput = roundStockQty(parsedQtyInput);
    if (qtyInput <= 0) {
      throw new AppHttpError(
        400,
        `Jumlah keluar pada item ke-${i + 1} minimal 0.01.`,
        'INVALID_QTY'
      );
    }

    let qtyBase: number | undefined;
    if (row.qty_base !== undefined && row.qty_base !== null) {
      const parsedQtyBase = parseFiniteNumber(row.qty_base);
      if (parsedQtyBase === null || parsedQtyBase <= 0 || parsedQtyBase > MAX_STOCK_NUMERIC) {
        throw new AppHttpError(
          400,
          `Jumlah satuan dasar (qty_base) pada item ke-${i + 1} harus > 0.`,
          'INVALID_QTY'
        );
      }
      qtyBase = roundStockQty(parsedQtyBase);
    } else if (conversionFactor !== undefined) {
      qtyBase = roundStockQty(qtyInput * conversionFactor);
    }

    if (qtyBase !== undefined && (qtyBase <= 0 || qtyBase > MAX_STOCK_NUMERIC)) {
      throw new AppHttpError(
        400,
        `Hasil konversi satuan dasar item ke-${i + 1} tidak valid.`,
        'INVALID_QTY'
      );
    }

    items.push({
      variant_id: variantId,
      unit_name: unitName,
      conversion_factor: conversionFactor,
      qty_input: qtyInput,
      qty_base: qtyBase,
      notes: normalizeOptionalString(row.notes, `Catatan item ke-${i + 1}`, 300),
    });
  }

  let photoUrl: string | null | undefined;
  if (obj.photo_url !== undefined) {
    photoUrl = obj.photo_url === null ? null : normalizeOptionalString(obj.photo_url, 'photo_url', 500) ?? null;
  }
  let signatureUrl: string | null | undefined;
  if (obj.signature_url !== undefined) {
    signatureUrl =
      obj.signature_url === null ? null : normalizeOptionalString(obj.signature_url, 'signature_url', 500) ?? null;
  }

  const siteId = validateOptionalSiteIdentifier(obj.site_id);

  return {
    issue_type: issueType,
    ...(siteId ? { site_id: siteId } : {}),
    recipient_name: normalizeOptionalString(obj.recipient_name, 'Nama pembeli / penerima', 150),
    manual_invoice_no: normalizeOptionalString(obj.manual_invoice_no, 'Nomor nota manual', 100),
    vehicle_plate: normalizeOptionalString(obj.vehicle_plate, 'Plat kendaraan', 40)?.toUpperCase(),
    driver_name: normalizeOptionalString(obj.driver_name, 'Nama supir / pengambil', 100),
    notes: normalizeOptionalString(obj.notes, 'Catatan barang keluar', 1000),
    photo_url: photoUrl,
    signature_url: signatureUrl,
    external_sale_id: normalizeOptionalUuid(obj.external_sale_id, 'external_sale_id'),
    external_delivery_id: normalizeOptionalUuid(obj.external_delivery_id, 'external_delivery_id'),
    items,
    idempotency_key: validateOptionalIdempotencyKey(obj.idempotency_key),
  };
}

export function validateVoidGoodsIssueInput(raw: unknown): ValidatedVoidGoodsIssueInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(
      400,
      'Alasan pembatalan (void_reason) wajib diisi.',
      'VOID_REASON_REQUIRED'
    );
  }
  const obj = raw as Record<string, unknown>;
  const reason = normalizeOptionalString(obj.void_reason ?? obj.reason, 'Alasan pembatalan', 1000);
  if (!reason || reason.length < 3) {
    throw new AppHttpError(
      400,
      'Alasan pembatalan dokumen barang keluar minimal 3 karakter untuk jejak audit.',
      'VOID_REASON_REQUIRED'
    );
  }
  return {
    void_reason: reason,
    idempotency_key: validateOptionalIdempotencyKey(obj.idempotency_key),
  };
}

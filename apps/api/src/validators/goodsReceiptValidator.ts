import { AppHttpError } from '../utils/errors.js';
import { isValidUuid, validateOptionalIdempotencyKey } from '../utils/idempotency.js';
import { validateOptionalSiteIdentifier } from '../services/siteStockService.js';
import { roundStockQty } from './stockValidator.js';

export const GOODS_RECEIPT_STATUSES = [
  'PENDING',
  'PARTIAL',
  'COMPLETED',
  'CLOSED_PARTIAL',
  'CANCELLED',
] as const;
export type GoodsReceiptStatus = (typeof GOODS_RECEIPT_STATUSES)[number];

const MAX_QTY_NUMERIC = 9_999_999_999.99;

function parseNonNegativeNumber(raw: unknown, fieldLabel: string, code: string): number {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw === 'boolean' || (typeof raw === 'string' && raw.trim() === '')) {
    throw new AppHttpError(400, `${fieldLabel} harus berupa angka >= 0.`, code);
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > MAX_QTY_NUMERIC) {
    throw new AppHttpError(400, `${fieldLabel} harus berupa angka valid >= 0.`, code);
  }
  return roundStockQty(num);
}

function parseOptionalString(
  raw: unknown,
  maxLen: number,
  fieldLabel: string,
  code: string
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new AppHttpError(400, `${fieldLabel} harus berupa teks.`, code);
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxLen) {
    throw new AppHttpError(
      400,
      `${fieldLabel} maksimal ${maxLen} karakter.`,
      code
    );
  }
  return trimmed.length > 0 ? trimmed : null;
}

export interface ValidatedCreateGoodsReceiptItem {
  variant_id: string;
  unit_name?: string | null;
  conversion_factor?: number | null;
  qty_expected_unit?: number | null;
  qty_expected_base?: number | null;
  qty_received_base: number;
  qty_rejected_base: number;
  rejection_reason: string | null;
  notes: string | null;
}

export interface ValidatedCreateGoodsReceiptInput {
  supplier_id: string;
  site_id: string | null;
  supplier_invoice_id: string | null;
  delivery_note_no: string | null;
  purchase_order_no: string | null;
  driver_name: string | null;
  vehicle_plate: string | null;
  notes: string | null;
  items: ValidatedCreateGoodsReceiptItem[];
  idempotency_key?: string;
}

export interface ValidatedReceiveGoodsReceiptItem {
  item_id: string;
  qty_received_base: number;
  qty_rejected_base: number;
  rejection_reason: string | null;
  notes: string | null;
}

export interface ValidatedReceiveGoodsReceiptInput {
  items: ValidatedReceiveGoodsReceiptItem[];
  driver_name: string | null;
  vehicle_plate: string | null;
  delivery_note_no: string | null;
  notes: string | null;
  allow_over_receive: boolean;
  idempotency_key?: string;
}

export interface ValidatedAddGoodsReceiptItemInput {
  variant_id: string;
  unit_name?: string | null;
  conversion_factor?: number | null;
  qty_expected_unit?: number | null;
  qty_expected_base?: number | null;
  notes: string | null;
}

export function validateCreateGoodsReceiptInput(raw: unknown): ValidatedCreateGoodsReceiptInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload penerimaan barang tidak valid.', 'INVALID_PAYLOAD');
  }

  const body = raw as Record<string, unknown>;

  if (!isValidUuid(body.supplier_id)) {
    throw new AppHttpError(
      400,
      'Format ID supplier (supplier_id) tidak valid atau kosong.',
      'INVALID_SUPPLIER_ID'
    );
  }
  const supplierId = String(body.supplier_id).trim();

  let supplierInvoiceId: string | null = null;
  if (body.supplier_invoice_id !== undefined && body.supplier_invoice_id !== null && body.supplier_invoice_id !== '') {
    if (!isValidUuid(body.supplier_invoice_id)) {
      throw new AppHttpError(
        400,
        'Format ID nota supplier (supplier_invoice_id) tidak valid.',
        'INVALID_SUPPLIER_INVOICE_ID'
      );
    }
    supplierInvoiceId = String(body.supplier_invoice_id).trim();
  }

  const deliveryNoteNo = parseOptionalString(
    body.delivery_note_no,
    100,
    'Nomor surat jalan (delivery_note_no)',
    'INVALID_DELIVERY_NOTE_NO'
  );
  const purchaseOrderNo = parseOptionalString(
    body.purchase_order_no,
    100,
    'Nomor PO (purchase_order_no)',
    'INVALID_PURCHASE_ORDER_NO'
  );
  const driverName = parseOptionalString(
    body.driver_name,
    150,
    'Nama supir (driver_name)',
    'INVALID_DRIVER_NAME'
  );
  const rawPlate = parseOptionalString(
    body.vehicle_plate,
    50,
    'Plat kendaraan (vehicle_plate)',
    'INVALID_VEHICLE_PLATE'
  );
  const vehiclePlate = rawPlate ? rawPlate.toUpperCase() : null;
  const notes = parseOptionalString(body.notes, 1000, 'Catatan (notes)', 'INVALID_NOTES');

  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new AppHttpError(
      400,
      'Daftar barang penerimaan (items) minimal harus berisi 1 item.',
      'EMPTY_RECEIPT_ITEMS'
    );
  }

  const seenVariantIds = new Set<string>();
  const validatedItems: ValidatedCreateGoodsReceiptItem[] = [];

  for (let idx = 0; idx < body.items.length; idx++) {
    const rawItem = body.items[idx];
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new AppHttpError(
        400,
        `Item penerimaan ke-${idx + 1} tidak valid.`,
        'INVALID_RECEIPT_ITEM'
      );
    }
    const it = rawItem as Record<string, unknown>;
    if (!isValidUuid(it.variant_id)) {
      throw new AppHttpError(
        400,
        `Format variant_id pada item ke-${idx + 1} tidak valid.`,
        'INVALID_VARIANT_ID'
      );
    }
    const variantId = String(it.variant_id).trim();
    if (seenVariantIds.has(variantId.toLowerCase())) {
      throw new AppHttpError(
        400,
        'Varian yang sama tidak boleh didaftarkan lebih dari satu kali dalam satu dokumen penerimaan.',
        'DUPLICATE_RECEIPT_VARIANT'
      );
    }
    seenVariantIds.add(variantId.toLowerCase());

    const unitName = parseOptionalString(
      it.unit_name,
      50,
      `Nama satuan item ke-${idx + 1}`,
      'INVALID_UNIT_NAME'
    );

    let conversionFactor: number | null = null;
    if (it.conversion_factor !== undefined && it.conversion_factor !== null) {
      const cf = Number(it.conversion_factor);
      if (!Number.isFinite(cf) || cf <= 0 || cf > 1_000_000) {
        throw new AppHttpError(
          400,
          `Faktor konversi (conversion_factor) item ke-${idx + 1} harus > 0.`,
          'INVALID_CONVERSION_FACTOR'
        );
      }
      conversionFactor = Number(cf.toFixed(4));
    }

    const qtyExpectedUnit =
      it.qty_expected_unit !== undefined && it.qty_expected_unit !== null
        ? parseNonNegativeNumber(
            it.qty_expected_unit,
            `Jumlah surat jalan (qty_expected_unit) item ke-${idx + 1}`,
            'INVALID_ITEM_QUANTITY'
          )
        : null;

    const qtyExpectedBase =
      it.qty_expected_base !== undefined && it.qty_expected_base !== null
        ? parseNonNegativeNumber(
            it.qty_expected_base,
            `Jumlah dasar surat jalan (qty_expected_base) item ke-${idx + 1}`,
            'INVALID_ITEM_QUANTITY'
          )
        : null;

    const qtyReceivedBase = parseNonNegativeNumber(
      it.qty_received_base,
      `Jumlah diterima (qty_received_base) item ke-${idx + 1}`,
      'INVALID_ITEM_QUANTITY'
    );
    const qtyRejectedBase = parseNonNegativeNumber(
      it.qty_rejected_base,
      `Jumlah ditolak/rusak (qty_rejected_base) item ke-${idx + 1}`,
      'INVALID_ITEM_QUANTITY'
    );

    const rejectionReason = parseOptionalString(
      it.rejection_reason,
      500,
      `Alasan penolakan item ke-${idx + 1}`,
      'INVALID_REJECTION_REASON'
    );

    if (qtyRejectedBase > 0 && !rejectionReason) {
      throw new AppHttpError(
        400,
        `Alasan penolakan (rejection_reason) wajib diisi untuk item ke-${idx + 1} karena memiliki jumlah rusak/ditolak (${qtyRejectedBase}).`,
        'REJECTION_REASON_REQUIRED'
      );
    }

    const hasExpected =
      (qtyExpectedUnit !== null && qtyExpectedUnit > 0) ||
      (qtyExpectedBase !== null && qtyExpectedBase > 0);
    const hasImmediate = qtyReceivedBase > 0 || qtyRejectedBase > 0;

    if (!hasExpected && !hasImmediate) {
      throw new AppHttpError(
        400,
        `Item ke-${idx + 1} harus memiliki jumlah surat jalan atau jumlah diterima/ditolak lebih dari 0.`,
        'INVALID_ITEM_QUANTITY'
      );
    }

    const itemNotes = parseOptionalString(
      it.notes,
      500,
      `Catatan item ke-${idx + 1}`,
      'INVALID_NOTES'
    );

    validatedItems.push({
      variant_id: variantId,
      unit_name: unitName,
      conversion_factor: conversionFactor,
      qty_expected_unit: qtyExpectedUnit,
      qty_expected_base: qtyExpectedBase,
      qty_received_base: qtyReceivedBase,
      qty_rejected_base: qtyRejectedBase,
      rejection_reason: rejectionReason,
      notes: itemNotes,
    });
  }

  const idempotencyKey = validateOptionalIdempotencyKey(body.idempotency_key);
  const siteId = validateOptionalSiteIdentifier(body.site_id) ?? null;

  return {
    supplier_id: supplierId,
    site_id: siteId,
    supplier_invoice_id: supplierInvoiceId,
    delivery_note_no: deliveryNoteNo,
    purchase_order_no: purchaseOrderNo,
    driver_name: driverName,
    vehicle_plate: vehiclePlate,
    notes,
    items: validatedItems,
    idempotency_key: idempotencyKey,
  };
}

export function validateReceiveGoodsReceiptInput(raw: unknown): ValidatedReceiveGoodsReceiptInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload proses bongkar barang tidak valid.', 'INVALID_PAYLOAD');
  }

  const body = raw as Record<string, unknown>;

  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new AppHttpError(
      400,
      'Daftar item yang dibongkar (items) tidak boleh kosong.',
      'EMPTY_RECEIVE_ITEMS'
    );
  }

  const seenItemIds = new Set<string>();
  const validatedItems: ValidatedReceiveGoodsReceiptItem[] = [];

  for (let idx = 0; idx < body.items.length; idx++) {
    const rawItem = body.items[idx];
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new AppHttpError(
        400,
        `Item bongkar ke-${idx + 1} tidak valid.`,
        'INVALID_RECEIVE_ITEM'
      );
    }
    const it = rawItem as Record<string, unknown>;
    if (!isValidUuid(it.item_id)) {
      throw new AppHttpError(
        400,
        `Format item_id pada baris ke-${idx + 1} tidak valid.`,
        'INVALID_RECEIPT_ITEM_ID'
      );
    }
    const itemId = String(it.item_id).trim();
    if (seenItemIds.has(itemId.toLowerCase())) {
      throw new AppHttpError(
        400,
        'Item penerimaan yang sama tidak boleh dikirim dua kali dalam satu sesi bongkar.',
        'DUPLICATE_RECEIVE_ITEM'
      );
    }
    seenItemIds.add(itemId.toLowerCase());

    const qtyReceivedBase = parseNonNegativeNumber(
      it.qty_received_base ?? it.qty_received,
      `Jumlah bagus diterima (qty_received_base) baris ke-${idx + 1}`,
      'INVALID_RECEIVE_QUANTITY'
    );
    const qtyRejectedBase = parseNonNegativeNumber(
      it.qty_rejected_base ?? it.qty_rejected,
      `Jumlah rusak ditolak (qty_rejected_base) baris ke-${idx + 1}`,
      'INVALID_RECEIVE_QUANTITY'
    );

    if (qtyReceivedBase <= 0 && qtyRejectedBase <= 0) {
      throw new AppHttpError(
        400,
        `Baris bongkar ke-${idx + 1} harus memiliki qty diterima atau qty ditolak > 0.`,
        'INVALID_RECEIVE_QUANTITY'
      );
    }

    const rejectionReason = parseOptionalString(
      it.rejection_reason,
      500,
      `Alasan penolakan baris ke-${idx + 1}`,
      'INVALID_REJECTION_REASON'
    );

    if (qtyRejectedBase > 0 && !rejectionReason) {
      throw new AppHttpError(
        400,
        `Alasan penolakan (rejection_reason) wajib diisi ketika terdapat barang rusak/ditolak di truk (${qtyRejectedBase}).`,
        'REJECTION_REASON_REQUIRED'
      );
    }

    const itemNotes = parseOptionalString(
      it.notes,
      500,
      `Catatan baris ke-${idx + 1}`,
      'INVALID_NOTES'
    );

    validatedItems.push({
      item_id: itemId,
      qty_received_base: qtyReceivedBase,
      qty_rejected_base: qtyRejectedBase,
      rejection_reason: rejectionReason,
      notes: itemNotes,
    });
  }

  const driverName = parseOptionalString(
    body.driver_name,
    150,
    'Nama supir (driver_name)',
    'INVALID_DRIVER_NAME'
  );
  const rawPlate = parseOptionalString(
    body.vehicle_plate,
    50,
    'Plat kendaraan (vehicle_plate)',
    'INVALID_VEHICLE_PLATE'
  );
  const vehiclePlate = rawPlate ? rawPlate.toUpperCase() : null;
  const deliveryNoteNo = parseOptionalString(
    body.delivery_note_no,
    100,
    'Nomor surat jalan (delivery_note_no)',
    'INVALID_DELIVERY_NOTE_NO'
  );
  const notes = parseOptionalString(body.notes, 1000, 'Catatan sesi bongkar', 'INVALID_NOTES');
  const allowOverReceive = Boolean(body.allow_over_receive);
  const idempotencyKey = validateOptionalIdempotencyKey(body.idempotency_key);

  return {
    items: validatedItems,
    driver_name: driverName,
    vehicle_plate: vehiclePlate,
    delivery_note_no: deliveryNoteNo,
    notes,
    allow_over_receive: allowOverReceive,
    idempotency_key: idempotencyKey,
  };
}

export function validateAddGoodsReceiptItemInput(raw: unknown): ValidatedAddGoodsReceiptItemInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload tambah item penerimaan tidak valid.', 'INVALID_PAYLOAD');
  }
  const body = raw as Record<string, unknown>;
  if (!isValidUuid(body.variant_id)) {
    throw new AppHttpError(400, 'Format variant_id tidak valid.', 'INVALID_VARIANT_ID');
  }

  const unitName = parseOptionalString(body.unit_name, 50, 'Nama satuan', 'INVALID_UNIT_NAME');
  let conversionFactor: number | null = null;
  if (body.conversion_factor !== undefined && body.conversion_factor !== null) {
    const cf = Number(body.conversion_factor);
    if (!Number.isFinite(cf) || cf <= 0 || cf > 1_000_000) {
      throw new AppHttpError(
        400,
        'Faktor konversi (conversion_factor) harus > 0.',
        'INVALID_CONVERSION_FACTOR'
      );
    }
    conversionFactor = Number(cf.toFixed(4));
  }

  const qtyExpectedUnit =
    body.qty_expected_unit !== undefined && body.qty_expected_unit !== null
      ? parseNonNegativeNumber(
          body.qty_expected_unit,
          'Jumlah surat jalan (qty_expected_unit)',
          'INVALID_ITEM_QUANTITY'
        )
      : null;

  const qtyExpectedBase =
    body.qty_expected_base !== undefined && body.qty_expected_base !== null
      ? parseNonNegativeNumber(
          body.qty_expected_base,
          'Jumlah dasar surat jalan (qty_expected_base)',
          'INVALID_ITEM_QUANTITY'
        )
      : null;

  if (
    (qtyExpectedUnit === null || qtyExpectedUnit <= 0) &&
    (qtyExpectedBase === null || qtyExpectedBase <= 0)
  ) {
    throw new AppHttpError(
      400,
      'Jumlah barang pada surat jalan harus lebih dari 0.',
      'INVALID_ITEM_QUANTITY'
    );
  }

  const notes = parseOptionalString(body.notes, 500, 'Catatan item', 'INVALID_NOTES');

  return {
    variant_id: String(body.variant_id).trim(),
    unit_name: unitName,
    conversion_factor: conversionFactor,
    qty_expected_unit: qtyExpectedUnit,
    qty_expected_base: qtyExpectedBase,
    notes,
  };
}

export function validateClosePartialGoodsReceiptInput(raw: unknown): { notes: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload tutup parsial tidak valid.', 'INVALID_PAYLOAD');
  }
  const body = raw as Record<string, unknown>;
  const notes = parseOptionalString(
    body.notes,
    1000,
    'Catatan penyelesaian parsial (notes)',
    'INVALID_NOTES'
  );
  if (!notes) {
    throw new AppHttpError(
      400,
      'Catatan alasan penutupan parsial (notes) wajib diisi.',
      'INVALID_NOTES'
    );
  }
  return { notes };
}

export function validateCancelGoodsReceiptInput(raw: unknown): { reason: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload pembatalan tidak valid.', 'INVALID_PAYLOAD');
  }
  const body = raw as Record<string, unknown>;
  const reason = parseOptionalString(
    body.reason ?? body.cancel_reason ?? body.notes,
    1000,
    'Alasan pembatalan (reason)',
    'INVALID_CANCEL_REASON'
  );
  if (!reason) {
    throw new AppHttpError(
      400,
      'Alasan pembatalan dokumen penerimaan (reason) wajib diisi.',
      'INVALID_CANCEL_REASON'
    );
  }
  return { reason };
}

import { z } from 'zod';
import { roundStockQty } from '@sahabat/shared/decimal';
import {
  ALLOWED_MOVEMENTS_BY_MODE,
  MANUAL_STOCK_ACTION_TYPES,
  STOCK_ACTION_TYPES,
  STOCK_ADJUSTMENT_MODES,
  SYSTEM_ONLY_STOCK_ACTION_TYPES,
  type ManualStockActionType,
  type StockActionType,
  type StockAdjustmentMode,
  type SystemOnlyStockActionType,
} from '@sahabat/shared/types';
import { AppHttpError } from '../utils/errors.js';
import { validateOptionalIdempotencyKey } from '../utils/idempotency.js';
import { validateOptionalSiteIdentifier } from '../services/siteStockService.js';

export {
  STOCK_ADJUSTMENT_MODES,
  MANUAL_STOCK_ACTION_TYPES,
  SYSTEM_ONLY_STOCK_ACTION_TYPES,
  STOCK_ACTION_TYPES,
  ALLOWED_MOVEMENTS_BY_MODE,
  roundStockQty,
  type StockAdjustmentMode,
  type ManualStockActionType,
  type SystemOnlyStockActionType,
  type StockActionType,
};

const MAX_STOCK_NUMERIC_ABS = 9_999_999_999.99; // NUMERIC(12, 2) max

const uuidSchema = z.string().trim().uuid();

const optionalNonNegNumberSchema = z
  .union([z.number(), z.string()])
  .transform((val, ctx) => {
    if (typeof val === 'string' && val.trim() === '') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Nilai harga tidak valid' });
      return z.NEVER;
    }
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Nilai harga harus berupa angka >= 0' });
      return z.NEVER;
    }
    return num;
  });

const optionalNullableNonNegNumberSchema = z
  .union([optionalNonNegNumberSchema, z.null()])
  .optional();

export const priceUpdateOnRestockSchema = z.object({
  unit_id: z.string().trim().min(1, 'unit_id pada price_update wajib diisi'),
  buy_price: optionalNonNegNumberSchema.optional(),
  new_buy_price: optionalNonNegNumberSchema.optional(),
  sell_price: optionalNonNegNumberSchema.optional(),
  new_sell_price: optionalNonNegNumberSchema.optional(),
  wholesale_price: optionalNullableNonNegNumberSchema,
  new_wholesale_price: optionalNullableNonNegNumberSchema,
  reason: z.string().trim().max(500, 'Alasan perubahan harga maksimal 500 karakter').optional(),
  reference_no: z.string().trim().max(100, 'Nomor referensi harga maksimal 100 karakter').optional(),
});

export type PriceUpdateOnRestock = z.infer<typeof priceUpdateOnRestockSchema>;

export interface ValidatedAdjustStockInput {
  variant_id: string;
  site_id?: string;
  adjustment_mode: StockAdjustmentMode;
  amount: number;
  movement_type: ManualStockActionType;
  reference_no?: string;
  notes: string;
  price_update?: PriceUpdateOnRestock;
  idempotency_key?: string;
  expected_previous_stock?: number;
}



function parseFiniteAmount(rawAmount: unknown): number | null {
  if (rawAmount === undefined || rawAmount === null || typeof rawAmount === 'boolean') {
    return null;
  }
  if (typeof rawAmount === 'string') {
    if (rawAmount.trim() === '') return null;
    const parsed = Number(rawAmount);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof rawAmount === 'number') {
    return Number.isFinite(rawAmount) ? rawAmount : null;
  }
  return null;
}

/**
 * Validasi ketat & normalisasi payload penyesuaian stok manual.
 * Digunakan bersama oleh StockController (HTTP boundary) dan StockService (defense-in-depth).
 */
export function validateAdjustStockInput(raw: unknown): ValidatedAdjustStockInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload penyesuaian stok tidak valid.', 'INVALID_PAYLOAD');
  }

  const body = raw as Record<string, unknown>;

  // 1. Validasi variant_id (UUID)
  const variantIdParsed = uuidSchema.safeParse(body.variant_id);
  if (!variantIdParsed.success) {
    throw new AppHttpError(
      400,
      'Format ID varian produk (variant_id) tidak valid atau kosong.',
      'INVALID_VARIANT_ID'
    );
  }
  const variantId = variantIdParsed.data;

  // 2. Validasi enum adjustment_mode (exact SET | ADD | SUBTRACT)
  if (
    typeof body.adjustment_mode !== 'string' ||
    !(STOCK_ADJUSTMENT_MODES as readonly string[]).includes(body.adjustment_mode)
  ) {
    throw new AppHttpError(
      400,
      `Mode penyesuaian (adjustment_mode) tidak valid. Harus salah satu dari: ${STOCK_ADJUSTMENT_MODES.join(', ')}.`,
      'INVALID_ADJUSTMENT_MODE'
    );
  }
  const adjustmentMode = body.adjustment_mode as StockAdjustmentMode;

  // 3. Validasi enum movement_type (katalog 11 tipe, tolak 4 tipe sistem, cek kompatibilitas mode)
  if (typeof body.movement_type !== 'string' || body.movement_type.trim() === '') {
    throw new AppHttpError(
      400,
      `Tipe mutasi stok (movement_type) wajib diisi. Tipe yang diizinkan: ${MANUAL_STOCK_ACTION_TYPES.join(', ')}.`,
      'INVALID_MOVEMENT_TYPE'
    );
  }
  const rawMovementType = body.movement_type;

  if ((SYSTEM_ONLY_STOCK_ACTION_TYPES as readonly string[]).includes(rawMovementType)) {
    throw new AppHttpError(
      400,
      `Tipe mutasi "${rawMovementType}" dikelola otomatis oleh sistem (reservasi/restrukturisasi) dan tidak dapat digunakan pada penyesuaian stok manual.`,
      'SYSTEM_MOVEMENT_NOT_ALLOWED'
    );
  }

  if (!(STOCK_ACTION_TYPES as readonly string[]).includes(rawMovementType)) {
    throw new AppHttpError(
      400,
      `Tipe mutasi "${rawMovementType}" tidak dikenal. Tipe yang valid untuk penyesuaian stok: ${MANUAL_STOCK_ACTION_TYPES.join(', ')}.`,
      'INVALID_MOVEMENT_TYPE'
    );
  }

  const movementType = rawMovementType as ManualStockActionType;
  const allowedForMode = ALLOWED_MOVEMENTS_BY_MODE[adjustmentMode];
  if (!allowedForMode.includes(movementType)) {
    throw new AppHttpError(
      400,
      `Tipe mutasi "${movementType}" tidak sesuai dengan mode "${adjustmentMode}". Tipe yang diizinkan untuk mode ${adjustmentMode}: ${allowedForMode.join(', ')}.`,
      'INCOMPATIBLE_MOVEMENT_MODE'
    );
  }

  // 4. Validasi amount
  const parsedAmount = parseFiniteAmount(body.amount);
  if (parsedAmount === null) {
    throw new AppHttpError(
      400,
      'Jumlah penyesuaian stok (amount) harus berupa angka yang valid.',
      'INVALID_STOCK_AMOUNT'
    );
  }

  if (Math.abs(parsedAmount) > MAX_STOCK_NUMERIC_ABS) {
    throw new AppHttpError(
      400,
      'Jumlah penyesuaian stok melebihi batas maksimal yang didukung sistem.',
      'INVALID_STOCK_AMOUNT'
    );
  }

  if (adjustmentMode === 'SET' && parsedAmount < 0) {
    throw new AppHttpError(
      400,
      'Jumlah stok opname (mode SET) tidak boleh bernilai negatif.',
      'INVALID_STOCK_AMOUNT'
    );
  }

  if ((adjustmentMode === 'ADD' || adjustmentMode === 'SUBTRACT') && parsedAmount <= 0) {
    throw new AppHttpError(
      400,
      `Jumlah stok untuk mode ${adjustmentMode} harus lebih besar dari 0.`,
      'INVALID_STOCK_AMOUNT'
    );
  }

  const roundedAmount = roundStockQty(parsedAmount);
  if ((adjustmentMode === 'ADD' || adjustmentMode === 'SUBTRACT') && roundedAmount <= 0) {
    throw new AppHttpError(
      400,
      `Jumlah stok untuk mode ${adjustmentMode} minimal 0.01.`,
      'INVALID_STOCK_AMOUNT'
    );
  }

  // 5. Validasi notes (wajib non-kosong setelah trim)
  if (typeof body.notes !== 'string' || body.notes.trim().length === 0) {
    throw new AppHttpError(
      400,
      'Catatan alasan penyesuaian stok (notes) wajib diisi.',
      'INVALID_NOTES'
    );
  }
  const notes = body.notes.trim();
  if (notes.length > 1000) {
    throw new AppHttpError(
      400,
      'Catatan alasan penyesuaian stok maksimal 1000 karakter.',
      'INVALID_NOTES'
    );
  }

  // 6. Validasi reference_no (opsional)
  let referenceNo: string | undefined;
  if (body.reference_no !== undefined && body.reference_no !== null) {
    if (typeof body.reference_no !== 'string') {
      throw new AppHttpError(
        400,
        'Nomor referensi (reference_no) harus berupa teks.',
        'INVALID_REFERENCE_NO'
      );
    }
    const trimmedRef = body.reference_no.trim();
    if (trimmedRef.length > 100) {
      throw new AppHttpError(
        400,
        'Nomor referensi (reference_no) maksimal 100 karakter.',
        'INVALID_REFERENCE_NO'
      );
    }
    if (trimmedRef.length > 0) {
      referenceNo = trimmedRef;
    }
  }

  // 7. Validasi price_update (opsional)
  let priceUpdate: PriceUpdateOnRestock | undefined;
  if (body.price_update !== undefined && body.price_update !== null) {
    const parsedPriceUpdate = priceUpdateOnRestockSchema.safeParse(body.price_update);
    if (!parsedPriceUpdate.success) {
      throw new AppHttpError(
        400,
        parsedPriceUpdate.error.issues[0]?.message || 'Data pembaruan harga (price_update) tidak valid.',
        'INVALID_PRICE_UPDATE'
      );
    }
    priceUpdate = parsedPriceUpdate.data;
  }

  // 8. Validasi idempotency_key (opsional)
  const idempotencyKey = validateOptionalIdempotencyKey(body.idempotency_key);

  // 9. Validasi expected_previous_stock (opsional — validasi optimistik untuk sync opname offline Issue #20)
  let expectedPreviousStock: number | undefined;
  if (body.expected_previous_stock !== undefined && body.expected_previous_stock !== null) {
    const parsedExpected = parseFiniteAmount(body.expected_previous_stock);
    if (
      parsedExpected === null ||
      parsedExpected < 0 ||
      Math.abs(parsedExpected) > MAX_STOCK_NUMERIC_ABS
    ) {
      throw new AppHttpError(
        400,
        'Nilai expected_previous_stock tidak valid (harus berupa angka >= 0).',
        'INVALID_EXPECTED_PREVIOUS_STOCK'
      );
    }
    expectedPreviousStock = roundStockQty(parsedExpected);
  }

  // 10. Validasi site_id opsional (UUID atau kode lokasi, fallback ke site default di service)
  const siteId = validateOptionalSiteIdentifier(body.site_id);

  return {
    variant_id: variantId,
    ...(siteId ? { site_id: siteId } : {}),
    adjustment_mode: adjustmentMode,
    amount: roundedAmount,
    movement_type: movementType,
    reference_no: referenceNo,
    notes,
    price_update: priceUpdate,
    idempotency_key: idempotencyKey,
    ...(expectedPreviousStock !== undefined
      ? { expected_previous_stock: expectedPreviousStock }
      : {}),
  };
}

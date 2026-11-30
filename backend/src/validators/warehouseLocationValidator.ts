import { AppHttpError } from '../utils/errors.js';
import { isValidUuid } from '../utils/idempotency.js';

export const WAREHOUSE_LOCATION_TYPES = [
  'ZONE',
  'RACK',
  'BIN',
  'PALLET',
  'YARD',
  'DISPLAY',
] as const;
export type WarehouseLocationType = (typeof WAREHOUSE_LOCATION_TYPES)[number];

export interface ValidatedCreateLocationInput {
  code: string;
  name: string;
  location_type: WarehouseLocationType;
  zone_group?: string;
  description?: string;
}

export interface ValidatedUpdateLocationInput {
  code?: string;
  name?: string;
  location_type?: WarehouseLocationType;
  zone_group?: string | null;
  description?: string | null;
  is_active?: boolean;
}

export interface ValidatedAssignVariantLocationInput {
  variant_id: string;
  is_primary?: boolean;
  placement_note?: string | null;
}

export interface ValidatedSyncVariantLocationEntry {
  location_id: string;
  is_primary: boolean;
  placement_note: string | null;
}

export interface ValidatedSyncVariantLocationsInput {
  locations: ValidatedSyncVariantLocationEntry[];
}

export interface ValidatedMoveVariantLocationInput {
  from_location_id: string;
  to_location_id: string;
  is_primary?: boolean;
  placement_note?: string | null;
}

const LOCATION_CODE_REGEX = /^[A-Z0-9][A-Z0-9_-]{1,59}$/;

export function normalizeLocationCode(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AppHttpError(400, 'Kode lokasi (code) wajib berupa teks.', 'INVALID_LOCATION_CODE');
  }
  const normalized = raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '-');
  if (!LOCATION_CODE_REGEX.test(normalized)) {
    throw new AppHttpError(
      400,
      'Kode lokasi harus 2–60 karakter alfanumerik, strip (-), atau garis bawah (_) tanpa simbol khusus. Contoh: RAK-PIPA-B1 atau ZONA-PASIR.',
      'INVALID_LOCATION_CODE'
    );
  }
  return normalized;
}

function normalizeOptionalString(
  raw: unknown,
  label: string,
  maxLength: number
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new AppHttpError(400, `${label} harus berupa teks.`, 'INVALID_INPUT');
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) {
    throw new AppHttpError(400, `${label} maksimal ${maxLength} karakter.`, 'INVALID_INPUT');
  }
  return trimmed;
}

function normalizeNullableString(
  raw: unknown,
  label: string,
  maxLength: number
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    throw new AppHttpError(400, `${label} harus berupa teks.`, 'INVALID_INPUT');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new AppHttpError(400, `${label} maksimal ${maxLength} karakter.`, 'INVALID_INPUT');
  }
  return trimmed;
}

function normalizeLocationType(raw: unknown, fallback?: WarehouseLocationType): WarehouseLocationType {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (fallback) return fallback;
    return 'RACK';
  }
  if (typeof raw !== 'string') {
    throw new AppHttpError(400, 'location_type harus berupa teks.', 'INVALID_LOCATION_TYPE');
  }
  const upper = raw.trim().toUpperCase();
  if (!(WAREHOUSE_LOCATION_TYPES as readonly string[]).includes(upper)) {
    throw new AppHttpError(
      400,
      `Tipe lokasi tidak valid. Pilih salah satu: ${WAREHOUSE_LOCATION_TYPES.join(', ')}.`,
      'INVALID_LOCATION_TYPE'
    );
  }
  return upper as WarehouseLocationType;
}

export function validateCreateLocationInput(raw: unknown): ValidatedCreateLocationInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload pembuatan lokasi gudang tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const code = normalizeLocationCode(obj.code);
  const name = normalizeOptionalString(obj.name, 'Nama lokasi', 150);
  if (!name || name.length < 2) {
    throw new AppHttpError(400, 'Nama lokasi wajib diisi (minimal 2 karakter).', 'INVALID_LOCATION_NAME');
  }
  const locationType = normalizeLocationType(obj.location_type, 'RACK');
  const zoneGroup = normalizeOptionalString(obj.zone_group, 'Grup zona / area', 100);
  const description = normalizeOptionalString(obj.description, 'Deskripsi lokasi', 1000);

  return {
    code,
    name,
    location_type: locationType,
    zone_group: zoneGroup,
    description,
  };
}

export function validateUpdateLocationInput(raw: unknown): ValidatedUpdateLocationInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload pembaruan lokasi gudang tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const result: ValidatedUpdateLocationInput = {};

  if (obj.code !== undefined) {
    result.code = normalizeLocationCode(obj.code);
  }
  if (obj.name !== undefined) {
    const name = normalizeOptionalString(obj.name, 'Nama lokasi', 150);
    if (!name || name.length < 2) {
      throw new AppHttpError(400, 'Nama lokasi minimal 2 karakter.', 'INVALID_LOCATION_NAME');
    }
    result.name = name;
  }
  if (obj.location_type !== undefined) {
    result.location_type = normalizeLocationType(obj.location_type);
  }
  if (obj.zone_group !== undefined) {
    result.zone_group = normalizeNullableString(obj.zone_group, 'Grup zona / area', 100) ?? null;
  }
  if (obj.description !== undefined) {
    result.description = normalizeNullableString(obj.description, 'Deskripsi lokasi', 1000) ?? null;
  }
  if (obj.is_active !== undefined) {
    if (typeof obj.is_active !== 'boolean') {
      throw new AppHttpError(400, 'is_active harus berupa boolean.', 'INVALID_INPUT');
    }
    result.is_active = obj.is_active;
  }

  if (Object.keys(result).length === 0) {
    throw new AppHttpError(400, 'Tidak ada perubahan field yang dikirim.', 'EMPTY_UPDATE');
  }
  return result;
}

export function validateAssignVariantLocationInput(
  raw: unknown
): ValidatedAssignVariantLocationInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload penandaan varian ke lokasi tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const variantId = typeof obj.variant_id === 'string' ? obj.variant_id.trim() : '';
  if (!isValidUuid(variantId)) {
    throw new AppHttpError(400, 'variant_id wajib berupa UUID yang valid.', 'INVALID_VARIANT_ID');
  }
  if (obj.is_primary !== undefined && typeof obj.is_primary !== 'boolean') {
    throw new AppHttpError(400, 'is_primary harus berupa boolean.', 'INVALID_INPUT');
  }

  return {
    variant_id: variantId,
    is_primary: obj.is_primary as boolean | undefined,
    placement_note: normalizeNullableString(obj.placement_note, 'Catatan penempatan', 160),
  };
}

export function validateSyncVariantLocationsInput(
  raw: unknown
): ValidatedSyncVariantLocationsInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload sinkronisasi lokasi varian tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.locations)) {
    throw new AppHttpError(400, 'Field locations harus berupa array.', 'INVALID_INPUT');
  }
  if (obj.locations.length > 30) {
    throw new AppHttpError(
      400,
      'Satu varian maksimal dapat ditautkan ke 30 lokasi sekaligus.',
      'TOO_MANY_LOCATIONS'
    );
  }

  const seen = new Set<string>();
  const entries: ValidatedSyncVariantLocationEntry[] = [];

  for (const item of obj.locations) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new AppHttpError(400, 'Format item lokasi tidak valid.', 'INVALID_INPUT');
    }
    const row = item as Record<string, unknown>;
    const locationId = typeof row.location_id === 'string' ? row.location_id.trim() : '';
    if (!isValidUuid(locationId)) {
      throw new AppHttpError(
        400,
        'Setiap item pada locations wajib memiliki location_id UUID yang valid.',
        'INVALID_LOCATION_ID'
      );
    }
    if (seen.has(locationId)) continue;
    seen.add(locationId);

    entries.push({
      location_id: locationId,
      is_primary: Boolean(row.is_primary),
      placement_note:
        normalizeNullableString(row.placement_note, 'Catatan penempatan', 160) ?? null,
    });
  }

  // Pastikan maksimal 1 lokasi utama; jika ada lokasi tetapi tidak satu pun bertanda primary, jadikan item pertama utama
  if (entries.length > 0) {
    let primaryFound = false;
    for (const e of entries) {
      if (e.is_primary) {
        if (!primaryFound) {
          primaryFound = true;
        } else {
          e.is_primary = false;
        }
      }
    }
    if (!primaryFound) {
      entries[0].is_primary = true;
    }
  }

  return { locations: entries };
}

export function validateMoveVariantLocationInput(
  raw: unknown
): ValidatedMoveVariantLocationInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload pemindahan lokasi varian tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const fromId = typeof obj.from_location_id === 'string' ? obj.from_location_id.trim() : '';
  const toId = typeof obj.to_location_id === 'string' ? obj.to_location_id.trim() : '';

  if (!isValidUuid(fromId)) {
    throw new AppHttpError(400, 'from_location_id wajib berupa UUID yang valid.', 'INVALID_LOCATION_ID');
  }
  if (!isValidUuid(toId)) {
    throw new AppHttpError(400, 'to_location_id wajib berupa UUID yang valid.', 'INVALID_LOCATION_ID');
  }
  if (fromId === toId) {
    throw new AppHttpError(
      400,
      'Lokasi asal dan lokasi tujuan tidak boleh sama.',
      'SAME_LOCATION_MOVE'
    );
  }
  if (obj.is_primary !== undefined && typeof obj.is_primary !== 'boolean') {
    throw new AppHttpError(400, 'is_primary harus berupa boolean.', 'INVALID_INPUT');
  }

  return {
    from_location_id: fromId,
    to_location_id: toId,
    is_primary: obj.is_primary as boolean | undefined,
    placement_note: normalizeNullableString(obj.placement_note, 'Catatan penempatan', 160),
  };
}

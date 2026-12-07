import {
  STORAGE_SITE_TYPES,
  type CreateStorageSiteRequest,
  type StorageSiteType,
  type UpdateStorageSiteRequest,
} from '@sahabat/shared/types';
import { AppHttpError } from '../utils/errors.js';

const SITE_CODE_REGEX = /^[A-Z0-9][A-Z0-9_-]{1,49}$/;

export function normalizeSiteCode(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AppHttpError(400, 'Kode lokasi (code) wajib berupa teks.', 'INVALID_SITE_CODE');
  }
  const normalized = raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '-');

  if (!SITE_CODE_REGEX.test(normalized)) {
    throw new AppHttpError(
      400,
      'Kode lokasi harus 2–50 karakter alfanumerik, strip (-), atau garis bawah (_) tanpa spasi/simbol khusus. Contoh: TOKO-UTAMA, GUDANG-2.',
      'INVALID_SITE_CODE'
    );
  }
  return normalized;
}

function validateSiteType(raw: unknown): StorageSiteType {
  if (typeof raw !== 'string') {
    throw new AppHttpError(
      400,
      `Tipe lokasi wajib salah satu dari: ${STORAGE_SITE_TYPES.join(', ')}.`,
      'INVALID_SITE_TYPE'
    );
  }
  const normalized = raw.trim().toUpperCase();
  if (!(STORAGE_SITE_TYPES as readonly string[]).includes(normalized)) {
    throw new AppHttpError(
      400,
      `Tipe lokasi "${raw}" tidak valid. Gunakan: ${STORAGE_SITE_TYPES.join(', ')}.`,
      'INVALID_SITE_TYPE'
    );
  }
  return normalized as StorageSiteType;
}

function normalizeOptionalNullableString(
  raw: unknown,
  fieldLabel: string,
  maxLength: number
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    throw new AppHttpError(400, `${fieldLabel} harus berupa teks.`, 'INVALID_FIELD_TYPE');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new AppHttpError(
      400,
      `${fieldLabel} maksimal ${maxLength} karakter.`,
      'FIELD_TOO_LONG'
    );
  }
  return trimmed;
}

export function validateCreateStorageSite(body: unknown): CreateStorageSiteRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppHttpError(400, 'Payload lokasi penyimpanan tidak valid.', 'INVALID_PAYLOAD');
  }
  const record = body as Record<string, unknown>;

  const code = normalizeSiteCode(record.code);
  if (typeof record.name !== 'string' || record.name.trim().length < 2 || record.name.trim().length > 150) {
    throw new AppHttpError(
      400,
      'Nama lokasi (name) wajib 2–150 karakter.',
      'INVALID_SITE_NAME'
    );
  }
  const name = record.name.trim();
  const site_type = validateSiteType(record.site_type);

  const is_default =
    record.is_default === undefined ? false : Boolean(record.is_default);
  const is_active =
    record.is_active === undefined ? true : Boolean(record.is_active);

  if (is_default && !is_active) {
    throw new AppHttpError(
      400,
      'Lokasi default tidak boleh dibuat dalam keadaan nonaktif.',
      'INVALID_SITE_CONFIG'
    );
  }

  const address = normalizeOptionalNullableString(record.address, 'Alamat lokasi', 500) ?? null;
  const notes = normalizeOptionalNullableString(record.notes, 'Catatan lokasi', 500) ?? null;

  return {
    code,
    name,
    site_type,
    is_default,
    is_active,
    address,
    notes,
  };
}

export function validateUpdateStorageSite(body: unknown): UpdateStorageSiteRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppHttpError(400, 'Payload pembaruan lokasi tidak valid.', 'INVALID_PAYLOAD');
  }
  const record = body as Record<string, unknown>;
  const update: UpdateStorageSiteRequest = {};

  if (record.code !== undefined) {
    update.code = normalizeSiteCode(record.code);
  }
  if (record.name !== undefined) {
    if (
      typeof record.name !== 'string' ||
      record.name.trim().length < 2 ||
      record.name.trim().length > 150
    ) {
      throw new AppHttpError(
        400,
        'Nama lokasi (name) wajib 2–150 karakter.',
        'INVALID_SITE_NAME'
      );
    }
    update.name = record.name.trim();
  }
  if (record.site_type !== undefined) {
    update.site_type = validateSiteType(record.site_type);
  }
  if (record.is_default !== undefined) {
    if (typeof record.is_default !== 'boolean') {
      throw new AppHttpError(400, 'is_default wajib bernilai boolean.', 'INVALID_FIELD_TYPE');
    }
    update.is_default = record.is_default;
  }
  if (record.is_active !== undefined) {
    if (typeof record.is_active !== 'boolean') {
      throw new AppHttpError(400, 'is_active wajib bernilai boolean.', 'INVALID_FIELD_TYPE');
    }
    update.is_active = record.is_active;
  }
  if (record.address !== undefined) {
    update.address = normalizeOptionalNullableString(record.address, 'Alamat lokasi', 500) ?? null;
  }
  if (record.notes !== undefined) {
    update.notes = normalizeOptionalNullableString(record.notes, 'Catatan lokasi', 500) ?? null;
  }

  if (Object.keys(update).length === 0) {
    throw new AppHttpError(400, 'Tidak ada data lokasi yang diubah.', 'EMPTY_UPDATE');
  }

  return update;
}

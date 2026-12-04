import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { pool, query } from '../config/db.js';
import { env } from '../config/env.js';
import { detectAndValidateImageFormat } from '../middleware/upload.js';
import { AppHttpError } from '../utils/errors.js';
import { isValidUuid } from '../utils/idempotency.js';
import { generateUUIDv7 } from '../utils/uuid.js';

export type MediaUploadPurpose =
  | 'PICKUP_PHOTO'
  | 'PICKUP_SIGNATURE'
  | 'GOODS_RECEIPT_PHOTO'
  | 'GOODS_ISSUE_PHOTO'
  | 'GOODS_ISSUE_SIGNATURE';

const ALLOWED_PURPOSES = new Set<MediaUploadPurpose>([
  'PICKUP_PHOTO',
  'PICKUP_SIGNATURE',
  'GOODS_RECEIPT_PHOTO',
  'GOODS_ISSUE_PHOTO',
  'GOODS_ISSUE_SIGNATURE',
]);

const INTERNAL_MEDIA_PATH_REGEX =
  /^\/api(?:\/v1)?\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/file(?:\?.*)?$/i;

export interface MediaUploadRecord {
  id: string;
  purpose: MediaUploadPurpose;
  original_filename: string | null;
  storage_rel_path: string;
  mime_type: string;
  size_bytes: number;
  uploaded_by_user_id: string | null;
  created_at: string;
}

export interface SavedMediaUploadResult {
  id: string;
  purpose: MediaUploadPurpose;
  /** Path kanonik relatif tanpa query signature untuk disimpan ke kolom database */
  url: string;
  /** URL siap tampil dengan HMAC signature berumur terbatas */
  signed_url: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export class MediaService {
  static parsePurpose(rawPurpose: unknown): MediaUploadPurpose {
    const normalized = String(rawPurpose ?? 'PICKUP_PHOTO')
      .trim()
      .toUpperCase() as MediaUploadPurpose;
    if (!ALLOWED_PURPOSES.has(normalized)) {
      throw new AppHttpError(
        400,
        'Nilai purpose media tidak valid. Gunakan PICKUP_PHOTO, PICKUP_SIGNATURE, atau GOODS_RECEIPT_PHOTO.',
        'INVALID_MEDIA_PURPOSE'
      );
    }
    return normalized;
  }

  static buildCanonicalMediaPath(mediaId: string): string {
    return `/api/v1/media/${mediaId}/file`;
  }

  static extractMediaIdFromUrl(rawUrl: string | null | undefined): string | null {
    if (typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    const match = trimmed.match(INTERNAL_MEDIA_PATH_REGEX);
    if (!match) return null;
    const candidate = match[1].toLowerCase();
    return isValidUuid(candidate) ? candidate : null;
  }

  private static computeSignature(mediaId: string, expUnixSeconds: number): string {
    return crypto
      .createHmac('sha256', env.jwtAccessSecret)
      .update(`pod-media:${mediaId.toLowerCase()}:${expUnixSeconds}`)
      .digest('hex')
      .slice(0, 32);
  }

  static signMediaUrl(
    rawUrl: string | null | undefined,
    ttlSeconds: number = env.uploads.signedUrlTtlSeconds
  ): string | null {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const mediaId = this.extractMediaIdFromUrl(rawUrl);
    if (!mediaId) return null;

    const exp = Math.floor(Date.now() / 1000) + Math.max(60, Math.floor(ttlSeconds));
    const sig = this.computeSignature(mediaId, exp);
    return `${this.buildCanonicalMediaPath(mediaId)}?exp=${exp}&sig=${sig}`;
  }

  static verifyMediaSignature(
    mediaId: string,
    rawExp: unknown,
    rawSig: unknown
  ): boolean {
    if (!isValidUuid(mediaId)) return false;
    const expNum = Number(rawExp);
    const sig = typeof rawSig === 'string' ? rawSig.trim() : '';
    if (!Number.isInteger(expNum) || !sig || sig.length !== 32) {
      return false;
    }
    const nowUnix = Math.floor(Date.now() / 1000);
    if (expNum < nowUnix) {
      return false;
    }

    const expected = this.computeSignature(mediaId, expNum);
    const providedBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (providedBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
  }

  static resolveSafeDiskPath(storageRelPath: string): string {
    const rootDir = path.resolve(env.uploads.storageDir);
    const resolved = path.resolve(rootDir, storageRelPath);
    if (resolved !== rootDir && !resolved.startsWith(rootDir + path.sep)) {
      throw new AppHttpError(403, 'Akses path file tidak diizinkan.', 'INVALID_STORAGE_PATH');
    }
    return resolved;
  }

  /**
   * Memvalidasi magic bytes gambar (baik dari multipart `req.file` maupun JSON `data_base64`),
   * menulis file ke disk terstruktur (uploads/pod/YYYY/MM/<uuid>.<ext>),
   * dan mencatat metadata audit di tabel media_uploads.
   */
  static async saveUploadedImage(
    fileOrBase64:
      | Express.Multer.File
      | { buffer: Buffer; originalname?: string }
      | undefined,
    rawPurpose: unknown,
    uploadedByUserId: string | null
  ): Promise<SavedMediaUploadResult> {
    if (!fileOrBase64 || !fileOrBase64.buffer) {
      throw new AppHttpError(
        400,
        'File gambar wajib dikirim (melalui field "file" multipart atau "data_base64" JSON).',
        'MISSING_IMAGE_FILE'
      );
    }

    const purpose = this.parsePurpose(rawPurpose);
    const detected = detectAndValidateImageFormat(fileOrBase64.buffer);
    const id = generateUUIDv7();
    const now = new Date();
    const year = String(now.getUTCFullYear());
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const relPath = path.posix.join('pod', year, month, `${id}${detected.ext}`);
    const fullPath = this.resolveSafeDiskPath(relPath);

    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, fileOrBase64.buffer);

    const safeOrigName = fileOrBase64.originalname
      ? path.basename(fileOrBase64.originalname).slice(0, 255)
      : `${id}${detected.ext}`;

    try {
      const res = await query(
        `INSERT INTO media_uploads (
          id, purpose, original_filename, storage_rel_path, mime_type, size_bytes, uploaded_by_user_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING created_at`,
        [
          id,
          purpose,
          safeOrigName,
          relPath,
          detected.mimeType,
          fileOrBase64.buffer.length,
          uploadedByUserId,
        ]
      );

      const canonicalUrl = this.buildCanonicalMediaPath(id);
      const signedUrl = this.signMediaUrl(canonicalUrl) || canonicalUrl;

      return {
        id,
        purpose,
        url: canonicalUrl,
        signed_url: signedUrl,
        mime_type: detected.mimeType,
        size_bytes: fileOrBase64.buffer.length,
        created_at: res.rows[0]?.created_at ?? now.toISOString(),
      };
    } catch (err) {
      // Bersihkan file di disk bila insert database gagal
      await fs.unlink(fullPath).catch(() => {});
      throw err;
    }
  }

  /**
   * Memvalidasi bahwa URL/ID media bukti yang dilampirkan pada pickup benar-benar merujuk
   * ke media internal milik sistem (anti SSRF / anti injeksi URL eksternal).
   * Mengembalikan path kanonik `/api/v1/media/<id>/file` atau `null` bila opsional/kosong.
   */
  static async resolveOptionalInternalMediaPath(
    rawUrlOrId: unknown,
    allowedPurposes: MediaUploadPurpose[],
    db: Pool | PoolClient = pool
  ): Promise<string | null> {
    if (rawUrlOrId === undefined || rawUrlOrId === null) {
      return null;
    }
    if (typeof rawUrlOrId !== 'string') {
      throw new AppHttpError(400, 'URL bukti media harus berupa string atau null.', 'INVALID_MEDIA_URL');
    }
    const trimmed = rawUrlOrId.trim();
    if (!trimmed) {
      return null;
    }

    const mediaId = isValidUuid(trimmed)
      ? trimmed.toLowerCase()
      : this.extractMediaIdFromUrl(trimmed);

    if (!mediaId) {
      throw new AppHttpError(
        400,
        'Referensi bukti foto/tanda tangan tidak valid. Unggah gambar melalui /api/v1/media/upload terlebih dahulu.',
        'INVALID_MEDIA_URL'
      );
    }

    const res = await db.query(
      'SELECT id, purpose FROM media_uploads WHERE id = $1 LIMIT 1',
      [mediaId]
    );
    if (res.rows.length === 0) {
      throw new AppHttpError(
        404,
        'File bukti media tidak ditemukan di server. Silakan unggah ulang gambar.',
        'MEDIA_NOT_FOUND'
      );
    }

    const foundPurpose = res.rows[0].purpose as MediaUploadPurpose;
    if (allowedPurposes.length > 0 && !allowedPurposes.includes(foundPurpose)) {
      throw new AppHttpError(
        400,
        `Kategori file media (${foundPurpose}) tidak sesuai dengan field yang dituju.`,
        'MEDIA_PURPOSE_MISMATCH'
      );
    }

    return this.buildCanonicalMediaPath(mediaId);
  }

  static async getMediaFileRecord(mediaId: string): Promise<{
    record: MediaUploadRecord;
    fullPath: string;
  }> {
    if (!isValidUuid(mediaId)) {
      throw new AppHttpError(400, 'Format ID media tidak valid.', 'INVALID_MEDIA_ID');
    }

    const res = await query(
      `SELECT id, purpose, original_filename, storage_rel_path, mime_type, size_bytes, uploaded_by_user_id, created_at
       FROM media_uploads
       WHERE id = $1
       LIMIT 1`,
      [mediaId.toLowerCase()]
    );

    const record = res.rows[0] as MediaUploadRecord | undefined;
    if (!record) {
      throw new AppHttpError(404, 'File bukti media tidak ditemukan.', 'MEDIA_NOT_FOUND');
    }

    const fullPath = this.resolveSafeDiskPath(record.storage_rel_path);
    try {
      await fs.access(fullPath);
    } catch {
      throw new AppHttpError(404, 'Berkas fisik bukti media tidak ditemukan di penyimpanan.', 'MEDIA_FILE_MISSING');
    }

    return { record, fullPath };
  }
}

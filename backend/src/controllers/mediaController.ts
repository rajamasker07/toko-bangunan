import type { Request, Response } from 'express';
import { query } from '../config/db.js';
import { MediaService } from '../services/mediaService.js';
import { AppHttpError, sendErrorResponse } from '../utils/errors.js';
import { verifyAccessToken } from '../utils/jwt.js';

async function hasValidBearerAuth(req: Request): Promise<boolean> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return false;

  try {
    const payload = verifyAccessToken(token);
    const res = await query(
      `SELECT u.is_active, u.token_version, s.revoked_at, s.expires_at
       FROM users u
       JOIN user_sessions s ON s.id = $2 AND s.user_id = u.id
       WHERE u.id = $1
       LIMIT 1`,
      [payload.sub, payload.sid]
    );
    const row = res.rows[0];
    if (!row) return false;
    if (!row.is_active) return false;
    if (Number(row.token_version) !== Number(payload.tv)) return false;
    if (row.revoked_at !== null) return false;
    if (!row.expires_at || new Date(row.expires_at).getTime() <= Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

function decodeBase64ImagePayload(rawBase64: unknown): Buffer {
  if (typeof rawBase64 !== 'string' || !rawBase64.trim()) {
    throw new AppHttpError(
      400,
      'Field data_base64 wajib berupa string base64 gambar yang valid.',
      'MISSING_IMAGE_FILE'
    );
  }
  const trimmed = rawBase64.trim();
  const commaIdx = trimmed.indexOf(',');
  const cleanBase64 =
    trimmed.startsWith('data:') && commaIdx !== -1
      ? trimmed.slice(commaIdx + 1).replace(/\s+/g, '')
      : trimmed.replace(/\s+/g, '');

  if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
    throw new AppHttpError(
      400,
      'Format string base64 gambar tidak valid.',
      'INVALID_BASE64_IMAGE'
    );
  }

  return Buffer.from(cleanBase64, 'base64');
}

export class MediaController {
  static async upload(req: Request, res: Response) {
    try {
      const purpose = req.body?.purpose ?? req.query?.purpose ?? 'PICKUP_PHOTO';
      const uploadInput = req.file
        ? req.file
        : req.body?.data_base64 !== undefined
          ? {
              buffer: decodeBase64ImagePayload(req.body.data_base64),
              originalname:
                typeof req.body?.file_name === 'string' ? req.body.file_name : undefined,
            }
          : undefined;

      const saved = await MediaService.saveUploadedImage(
        uploadInput,
        purpose,
        req.user?.id ?? null
      );

      res.status(201).json({
        success: true,
        data: saved,
        message: 'Gambar bukti berhasil diunggah.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async serveFile(req: Request, res: Response) {
    try {
      const mediaId = String(req.params.id ?? '').trim().toLowerCase();
      const exp = req.query.exp;
      const sig = req.query.sig;

      const sigValid = MediaService.verifyMediaSignature(mediaId, exp, sig);
      const bearerValid = sigValid ? false : await hasValidBearerAuth(req);

      if (!sigValid && !bearerValid) {
        throw new AppHttpError(
          401,
          'Akses file bukti media memerlukan tautan bertanda tangan yang valid atau sesi login aktif.',
          'MEDIA_ACCESS_DENIED'
        );
      }

      const { record, fullPath } = await MediaService.getMediaFileRecord(mediaId);

      res.setHeader('Content-Type', record.mime_type);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.sendFile(fullPath, (err) => {
        if (err && !res.headersSent) {
          sendErrorResponse(
            res,
            new AppHttpError(404, 'Gagal membaca file bukti media.', 'MEDIA_READ_ERROR')
          );
        }
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

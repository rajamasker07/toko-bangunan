import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool, query } from '../config/db.js';
import { env } from '../config/env.js';
import { getPermissionsForRole } from '../config/rbac.js';
import type { AuthTokensResponse, UserPublic, UserRole } from '../types/auth.js';
import { AppHttpError } from '../utils/errors.js';
import {
  generateRefreshToken,
  parseRefreshToken,
  safeCompareSha256Hex,
  signAccessToken,
} from '../utils/jwt.js';
import { logger } from '../utils/logger.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { validateShiftPin } from '../validators/notificationValidator.js';

export const USER_PUBLIC_COLUMNS = `
  id, username, email, full_name, role, is_active,
  must_change_password, (quick_pin_hash IS NOT NULL) AS has_pin,
  last_login_at, created_at, updated_at
`;

export const POS_PIN_ALLOWED_ROLES = new Set(['kasir', 'admin', 'owner']);

export function computePinLookup(pin: string): string {
  return crypto
    .createHmac('sha256', env.jwtAccessSecret)
    .update(`sahabat-pin:${pin}`)
    .digest('hex');
}

interface UserRow extends UserPublic {
  password_hash: string;
  token_version: number;
}

interface GraceCacheEntry {
  userId: string;
  prevHash: string;
  currentHash: string;
  rawRefreshToken: string;
  expiresAtMs: number;
}

const MAX_GRACE_CACHE_ENTRIES = 5000;
const graceTokenCache = new Map<string, GraceCacheEntry>();

function pruneExpiredGraceCache(nowMs = Date.now()): void {
  for (const [sid, entry] of graceTokenCache.entries()) {
    if (entry.expiresAtMs <= nowMs) {
      graceTokenCache.delete(sid);
    }
  }
  while (graceTokenCache.size >= MAX_GRACE_CACHE_ENTRIES) {
    const oldestKey = graceTokenCache.keys().next().value;
    if (!oldestKey) break;
    graceTokenCache.delete(oldestKey);
  }
}

function clearGraceCacheForSession(sessionId: string): void {
  graceTokenCache.delete(sessionId);
}

function clearGraceCacheForUser(userId: string): void {
  for (const [sid, entry] of graceTokenCache.entries()) {
    if (entry.userId === userId) {
      graceTokenCache.delete(sid);
    }
  }
}

// Constant-time timing mitigation hash when user is not found
const DUMMY_SCRYPT_HASH =
  'scrypt$16384$8$1$00112233445566778899aabbccddeeff$' + '00'.repeat(64);

function toUserPublic(row: UserRow | UserPublic): UserPublic {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    full_name: row.full_name,
    role: row.role,
    is_active: row.is_active,
    must_change_password: row.must_change_password,
    has_pin: row.has_pin !== undefined ? Boolean(row.has_pin) : undefined,
    last_login_at: row.last_login_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function refreshExpiresAt(): Date {
  return new Date(Date.now() + env.jwtRefreshTtlDays * 24 * 60 * 60 * 1000);
}

function buildAuthResponse(
  userRow: UserRow,
  sessionId: string,
  refreshTokenRaw: string
): AuthTokensResponse {
  const { token, expiresIn } = signAccessToken({
    sub: userRow.id,
    sid: sessionId,
    tv: Number(userRow.token_version),
    role: userRow.role as UserRole,
  });

  return {
    access_token: token,
    refresh_token: refreshTokenRaw,
    token_type: 'Bearer',
    expires_in: expiresIn,
    user: toUserPublic(userRow),
    permissions: getPermissionsForRole(userRow.role as UserRole),
  };
}

export function mapUserUniqueViolation(error: unknown): never {
  const pgErr = error as { code?: string; constraint?: string };
  if (pgErr?.code === '23505') {
    if (pgErr.constraint?.includes('email')) {
      throw new AppHttpError(409, 'Email sudah terdaftar pada pengguna lain.');
    }
    throw new AppHttpError(409, 'Username sudah digunakan oleh pengguna lain.');
  }
  throw error;
}

export class AuthService {
  static async login(
    identifier: string,
    password: string,
    meta: { userAgent?: string; ipAddress?: string }
  ): Promise<AuthTokensResponse> {
    const normalized = identifier.trim().toLowerCase();
    const userRes = await query(
      `SELECT ${USER_PUBLIC_COLUMNS}, password_hash, token_version
       FROM users
       WHERE LOWER(username) = $1 OR (email IS NOT NULL AND LOWER(email) = $1)
       LIMIT 1`,
      [normalized]
    );

    const userRow = userRes.rows[0] as UserRow | undefined;
    if (!userRow) {
      await verifyPassword(password, DUMMY_SCRYPT_HASH);
      throw new AppHttpError(401, 'Username/email atau password salah.', 'INVALID_CREDENTIALS');
    }

    const passwordValid = await verifyPassword(password, userRow.password_hash);
    if (!passwordValid) {
      throw new AppHttpError(401, 'Username/email atau password salah.', 'INVALID_CREDENTIALS');
    }

    if (!userRow.is_active) {
      throw new AppHttpError(
        403,
        'Akun Anda sedang dinonaktifkan. Hubungi Owner atau Admin.',
        'ACCOUNT_INACTIVE'
      );
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const updatedUserRes = await client.query(
        `UPDATE users
         SET last_login_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING ${USER_PUBLIC_COLUMNS}, password_hash, token_version`,
        [userRow.id]
      );
      const updatedUser = updatedUserRes.rows[0] as UserRow;

      // Keep session table tidy by removing old expired/revoked rows for this user
      await client.query(
        `DELETE FROM user_sessions
         WHERE user_id = $1
           AND (expires_at < CURRENT_TIMESTAMP - INTERVAL '7 days'
                OR (revoked_at IS NOT NULL AND revoked_at < CURRENT_TIMESTAMP - INTERVAL '7 days'))`,
        [userRow.id]
      );

      const sessionId = generateUUIDv7();
      const refresh = generateRefreshToken(sessionId);
      const expiresAt = refreshExpiresAt();

      await client.query(
        `INSERT INTO user_sessions (
           id, user_id, refresh_token_hash, user_agent, ip_address, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          sessionId,
          userRow.id,
          refresh.tokenHash,
          meta.userAgent ? meta.userAgent.slice(0, 255) : null,
          meta.ipAddress ? meta.ipAddress.slice(0, 64) : null,
          expiresAt,
        ]
      );

      await client.query('COMMIT');
      return buildAuthResponse(updatedUser, sessionId, refresh.rawToken);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Helper pengujian untuk menyimulasikan cold-cache (misalnya pasca server restart di tengah grace window).
   */
  static clearGraceCacheForTesting(sessionId?: string): void {
    if (sessionId) {
      clearGraceCacheForSession(sessionId);
      return;
    }
    graceTokenCache.clear();
  }

  static async refresh(rawRefreshToken: string): Promise<AuthTokensResponse> {
    const parsed = parseRefreshToken(rawRefreshToken);
    if (!parsed) {
      throw new AppHttpError(401, 'Refresh token tidak valid.', 'INVALID_REFRESH_TOKEN');
    }

    const graceWindowMs = env.jwtRefreshGraceWindowSeconds * 1000;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const sessionRes = await client.query(
        `SELECT id,
                user_id,
                refresh_token_hash,
                previous_refresh_token_hash,
                rotated_at,
                EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - rotated_at)) * 1000 AS rotation_age_ms,
                expires_at,
                revoked_at
         FROM user_sessions
         WHERE id = $1
         FOR UPDATE`,
        [parsed.sessionId]
      );

      const session = sessionRes.rows[0] as
        | {
            id: string;
            user_id: string;
            refresh_token_hash: string;
            previous_refresh_token_hash: string | null;
            rotated_at: string | Date | null;
            rotation_age_ms: string | number | null;
            expires_at: string | Date;
            revoked_at: string | Date | null;
          }
        | undefined;

      if (!session) {
        await client.query('COMMIT');
        throw new AppHttpError(401, 'Sesi tidak ditemukan. Silakan login kembali.', 'SESSION_REVOKED');
      }

      const nowMs = Date.now();
      const isRevoked = session.revoked_at !== null;
      const isCurrentMatch =
        !isRevoked && safeCompareSha256Hex(session.refresh_token_hash, parsed.secretHash);

      const rotationAgeMs =
        session.rotation_age_ms !== null && session.rotation_age_ms !== undefined
          ? Math.max(0, Number(session.rotation_age_ms))
          : null;

      const isGraceMatch =
        !isRevoked &&
        !isCurrentMatch &&
        graceWindowMs > 0 &&
        session.previous_refresh_token_hash !== null &&
        rotationAgeMs !== null &&
        Number.isFinite(rotationAgeMs) &&
        rotationAgeMs <= graceWindowMs &&
        safeCompareSha256Hex(session.previous_refresh_token_hash, parsed.secretHash);

      if (!isCurrentMatch && !isGraceMatch) {
        // Replay of a revoked, expired-grace, or tampered refresh token: revoke all user sessions & bump token_version
        await AuthService.revokeAllUserSessions(client, session.user_id);
        await client.query('COMMIT');
        logger.warn('SECURITY', 'Refresh token replay terdeteksi; seluruh sesi pengguna dicabut', {
          sessionId: session.id,
          userId: session.user_id,
          revoked: isRevoked,
          rotationAgeMs,
          graceWindowMs,
        });
        throw new AppHttpError(
          401,
          'Refresh token telah digunakan atau tidak valid. Silakan login kembali.',
          'TOKEN_REPLAY_DETECTED'
        );
      }

      if (new Date(session.expires_at).getTime() <= nowMs) {
        await client.query(
          `UPDATE user_sessions
           SET revoked_at = CURRENT_TIMESTAMP,
               previous_refresh_token_hash = NULL,
               rotated_at = NULL
           WHERE id = $1`,
          [session.id]
        );
        await client.query('COMMIT');
        clearGraceCacheForSession(session.id);
        throw new AppHttpError(401, 'Sesi login telah kedaluwarsa. Silakan login kembali.', 'TOKEN_EXPIRED');
      }

      const userRes = await client.query(
        `SELECT ${USER_PUBLIC_COLUMNS}, password_hash, token_version
         FROM users WHERE id = $1`,
        [session.user_id]
      );
      const userRow = userRes.rows[0] as UserRow | undefined;

      if (!userRow || !userRow.is_active) {
        await client.query(
          `UPDATE user_sessions
           SET revoked_at = CURRENT_TIMESTAMP,
               previous_refresh_token_hash = NULL,
               rotated_at = NULL
           WHERE id = $1`,
          [session.id]
        );
        await client.query('COMMIT');
        clearGraceCacheForSession(session.id);
        throw new AppHttpError(
          401,
          'Sesi dihentikan karena akun tidak aktif.',
          'ACCOUNT_INACTIVE'
        );
      }

      pruneExpiredGraceCache(nowMs);

      if (isGraceMatch) {
        const cached = graceTokenCache.get(session.id);
        const isCacheHit = Boolean(
          cached &&
            cached.expiresAtMs > nowMs &&
            safeCompareSha256Hex(cached.prevHash, parsed.secretHash) &&
            safeCompareSha256Hex(cached.currentHash, session.refresh_token_hash)
        );

        logger.warn(
          'AUTH',
          'Refresh token grace window digunakan untuk toleransi retry jaringan atau request paralel',
          {
            sessionId: session.id,
            userId: session.user_id,
            rotationAgeMs: rotationAgeMs !== null ? Math.round(rotationAgeMs) : null,
            graceWindowMs,
            cacheHit: isCacheHit,
          }
        );

        if (isCacheHit && cached) {
          await client.query('COMMIT');
          return buildAuthResponse(userRow, session.id, cached.rawRefreshToken);
        }

        // Cold-cache fallback (e.g., server restarted mid-grace-window):
        // Rotate current refresh token without resetting previous_refresh_token_hash or rotated_at
        // so the original grace window cannot be extended indefinitely.
        const fallbackRotated = generateRefreshToken(session.id);
        const nextExpiresAt = refreshExpiresAt();

        await client.query(
          `UPDATE user_sessions
           SET refresh_token_hash = $1, expires_at = $2
           WHERE id = $3`,
          [fallbackRotated.tokenHash, nextExpiresAt, session.id]
        );

        await client.query('COMMIT');

        const remainingGraceMs = Math.max(0, graceWindowMs - (rotationAgeMs ?? 0));
        if (remainingGraceMs > 0) {
          graceTokenCache.set(session.id, {
            userId: session.user_id,
            prevHash: parsed.secretHash,
            currentHash: fallbackRotated.tokenHash,
            rawRefreshToken: fallbackRotated.rawToken,
            expiresAtMs: Date.now() + remainingGraceMs,
          });
        }

        return buildAuthResponse(userRow, session.id, fallbackRotated.rawToken);
      }

      const rotated = generateRefreshToken(session.id);
      const nextExpiresAt = refreshExpiresAt();

      await client.query(
        `UPDATE user_sessions
         SET previous_refresh_token_hash = refresh_token_hash,
             refresh_token_hash = $1,
             rotated_at = CURRENT_TIMESTAMP,
             expires_at = $2
         WHERE id = $3`,
        [rotated.tokenHash, nextExpiresAt, session.id]
      );

      await client.query('COMMIT');

      if (graceWindowMs > 0) {
        graceTokenCache.set(session.id, {
          userId: session.user_id,
          prevHash: session.refresh_token_hash,
          currentHash: rotated.tokenHash,
          rawRefreshToken: rotated.rawToken,
          expiresAtMs: Date.now() + graceWindowMs,
        });
      } else {
        clearGraceCacheForSession(session.id);
      }

      return buildAuthResponse(userRow, session.id, rotated.rawToken);
    } catch (err) {
      if (!(err instanceof AppHttpError)) {
        await client.query('ROLLBACK');
      }
      throw err;
    } finally {
      client.release();
    }
  }

  static async logout(sessionId: string): Promise<void> {
    clearGraceCacheForSession(sessionId);
    await query(
      `UPDATE user_sessions
       SET revoked_at = CURRENT_TIMESTAMP,
           previous_refresh_token_hash = NULL,
           rotated_at = NULL
       WHERE id = $1 AND revoked_at IS NULL`,
      [sessionId]
    );
  }

  static async logoutAll(userId: string): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await AuthService.revokeAllUserSessions(client, userId);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Shared helper: increment token_version and revoke all active sessions for a user inside a tx.
   */
  static async revokeAllUserSessions(client: PoolClient, userId: string): Promise<void> {
    clearGraceCacheForUser(userId);
    await client.query(
      `UPDATE users
       SET token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [userId]
    );
    await client.query(
      `UPDATE user_sessions
       SET revoked_at = CURRENT_TIMESTAMP,
           previous_refresh_token_hash = NULL,
           rotated_at = NULL
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId]
    );
  }

  static async getMe(userId: string): Promise<{ user: UserPublic; permissions: ReturnType<typeof getPermissionsForRole> }> {
    const res = await query(
      `SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = $1`,
      [userId]
    );
    const user = res.rows[0] as UserPublic | undefined;
    if (!user) {
      throw new AppHttpError(404, 'Pengguna tidak ditemukan.');
    }
    return {
      user,
      permissions: getPermissionsForRole(user.role),
    };
  }

  static async updateProfile(
    userId: string,
    input: { full_name?: string; email?: string | null }
  ): Promise<UserPublic> {
    const fields: string[] = [];
    const values: unknown[] = [];

    if (input.full_name !== undefined) {
      values.push(input.full_name.trim());
      fields.push(`full_name = $${values.length}`);
    }

    if (input.email !== undefined) {
      if (input.email) {
        const dup = await query(
          `SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND id <> $2`,
          [input.email, userId]
        );
        if (dup.rows.length > 0) {
          throw new AppHttpError(409, 'Email sudah terdaftar pada pengguna lain.');
        }
      }
      values.push(input.email || null);
      fields.push(`email = $${values.length}`);
    }

    if (fields.length === 0) {
      const me = await this.getMe(userId);
      return me.user;
    }

    fields.push('updated_at = CURRENT_TIMESTAMP');
    values.push(userId);

    try {
      const res = await query(
        `UPDATE users SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING ${USER_PUBLIC_COLUMNS}`,
        values
      );
      if (!res.rows[0]) {
        throw new AppHttpError(404, 'Pengguna tidak ditemukan.');
      }
      return res.rows[0] as UserPublic;
    } catch (err) {
      mapUserUniqueViolation(err);
    }
  }

  static async changePassword(
    userId: string,
    sessionId: string,
    input: { current_password: string; new_password: string },
    meta: { userAgent?: string; ipAddress?: string }
  ): Promise<AuthTokensResponse> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const userRes = await client.query(
        `SELECT ${USER_PUBLIC_COLUMNS}, password_hash, token_version
         FROM users WHERE id = $1 FOR UPDATE`,
        [userId]
      );
      const userRow = userRes.rows[0] as UserRow | undefined;
      if (!userRow) {
        throw new AppHttpError(404, 'Pengguna tidak ditemukan.');
      }

      const validCurrent = await verifyPassword(input.current_password, userRow.password_hash);
      if (!validCurrent) {
        throw new AppHttpError(400, 'Password saat ini tidak sesuai.', 'INVALID_CURRENT_PASSWORD');
      }

      const nextHash = await hashPassword(input.new_password);
      const updatedRes = await client.query(
        `UPDATE users
         SET password_hash = $1,
             must_change_password = FALSE,
             token_version = token_version + 1,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2
         RETURNING ${USER_PUBLIC_COLUMNS}, password_hash, token_version`,
        [nextHash, userId]
      );
      const updatedUser = updatedRes.rows[0] as UserRow;

      // Revoke all other sessions immediately (and invalidate any grace window)
      await client.query(
        `UPDATE user_sessions
         SET revoked_at = CURRENT_TIMESTAMP,
             previous_refresh_token_hash = NULL,
             rotated_at = NULL
         WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
        [userId, sessionId]
      );

      // Rotate refresh token on current active session so this client stays logged in
      const rotated = generateRefreshToken(sessionId);
      const nextExpiresAt = refreshExpiresAt();
      const updatedSession = await client.query(
        `UPDATE user_sessions
         SET refresh_token_hash = $1,
             previous_refresh_token_hash = NULL,
             rotated_at = NULL,
             expires_at = $2
         WHERE id = $3 AND user_id = $4 AND revoked_at IS NULL
         RETURNING id`,
        [rotated.tokenHash, nextExpiresAt, sessionId, userId]
      );

      let activeSessionId = sessionId;
      let activeRefreshRaw = rotated.rawToken;
      if (updatedSession.rows.length === 0) {
        activeSessionId = generateUUIDv7();
        const fresh = generateRefreshToken(activeSessionId);
        activeRefreshRaw = fresh.rawToken;
        await client.query(
          `INSERT INTO user_sessions (
             id, user_id, refresh_token_hash, user_agent, ip_address, expires_at
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            activeSessionId,
            userId,
            fresh.tokenHash,
            meta.userAgent ? meta.userAgent.slice(0, 255) : null,
            meta.ipAddress ? meta.ipAddress.slice(0, 64) : null,
            nextExpiresAt,
          ]
        );
      }

      await client.query('COMMIT');
      clearGraceCacheForUser(userId);
      return buildAuthResponse(updatedUser, activeSessionId, activeRefreshRaw);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Status konfigurasi Shift PIN (Multi-Operator HP bersama — Issue #19 F1)
   */
  static async getShiftPinStatus(userId: string) {
    const res = await query(
      'SELECT quick_pin_hash IS NOT NULL AS pin_configured, quick_pin_updated_at FROM users WHERE id = $1 LIMIT 1',
      [userId]
    );
    if (res.rows.length === 0) {
      throw new AppHttpError(404, 'Akun pengguna tidak ditemukan.', 'USER_NOT_FOUND');
    }
    return {
      pin_configured: Boolean(res.rows[0].pin_configured),
      updated_at: res.rows[0].quick_pin_updated_at
        ? new Date(res.rows[0].quick_pin_updated_at).toISOString()
        : null,
    };
  }

  /**
   * Atur atau perbarui Shift PIN 6 digit (membutuhkan verifikasi password akun saat ini).
   */
  static async setShiftPin(userId: string, currentPassword: string, rawPin: unknown) {
    if (!currentPassword || typeof currentPassword !== 'string') {
      throw new AppHttpError(
        400,
        'Password akun saat ini wajib diisi untuk mengatur Shift PIN.',
        'PASSWORD_REQUIRED'
      );
    }
    const pin = validateShiftPin(rawPin);

    const userRes = await query(
      'SELECT id, password_hash, is_active FROM users WHERE id = $1 LIMIT 1',
      [userId]
    );
    const row = userRes.rows[0];
    if (!row || !row.is_active) {
      throw new AppHttpError(404, 'Akun pengguna tidak aktif atau tidak ditemukan.', 'USER_NOT_FOUND');
    }

    const valid = await verifyPassword(currentPassword, row.password_hash);
    if (!valid) {
      throw new AppHttpError(401, 'Password akun saat ini salah.', 'INVALID_PASSWORD');
    }

    const pinHash = await hashPassword(pin);
    const pinLookup = computePinLookup(pin);

    const dupRes = await query(
      `SELECT id FROM users
       WHERE is_active = TRUE
         AND quick_pin_lookup = $1
         AND id <> $2
       LIMIT 1`,
      [pinLookup, userId]
    );
    if (dupRes.rows.length > 0) {
      throw new AppHttpError(
        409,
        'PIN ini sudah digunakan oleh staf aktif lain. Gunakan kombinasi 6 digit lain.',
        'PIN_ALREADY_USED'
      );
    }

    try {
      await query(
        `UPDATE users
         SET quick_pin_hash = $2,
             quick_pin_lookup = $3,
             quick_pin_updated_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [userId, pinHash, pinLookup]
      );
    } catch (err: any) {
      if (err?.code === '23505') {
        throw new AppHttpError(
          409,
          'PIN ini sudah digunakan oleh staf aktif lain. Gunakan kombinasi 6 digit lain.',
          'PIN_ALREADY_USED'
        );
      }
      throw err;
    }

    return {
      pin_configured: true,
      updated_at: new Date().toISOString(),
    };
  }

  /**
   * Resolusi user pelayanan (kasir/admin/owner) hanya dari 6 digit PIN unik.
   */
  static async resolveCashierByPin(rawPin: unknown): Promise<{
    id: string;
    username: string;
    full_name: string;
    role: UserRole;
  }> {
    const pin = validateShiftPin(rawPin);
    const pinLookup = computePinLookup(pin);

    const lookupRes = await query(
      `SELECT id, username, full_name, role, is_active, quick_pin_hash
       FROM users
       WHERE is_active = TRUE
         AND quick_pin_lookup = $1
       LIMIT 1`,
      [pinLookup]
    );

    let matchedRow = lookupRes.rows[0] as
      | {
          id: string;
          username: string;
          full_name: string;
          role: UserRole;
          is_active: boolean;
          quick_pin_hash: string | null;
        }
      | undefined;

    if (!matchedRow) {
      // Fallback untuk user lama yang punya quick_pin_hash sebelum kolom quick_pin_lookup ada
      const legacyRes = await query(
        `SELECT id, username, full_name, role, is_active, quick_pin_hash
         FROM users
         WHERE is_active = TRUE
           AND quick_pin_hash IS NOT NULL
           AND quick_pin_lookup IS NULL`
      );
      for (const candidate of legacyRes.rows) {
        const ok = await verifyPassword(pin, candidate.quick_pin_hash);
        if (ok) {
          matchedRow = candidate;
          break;
        }
      }
    }

    if (!matchedRow || !matchedRow.quick_pin_hash) {
      await verifyPassword(pin, DUMMY_SCRYPT_HASH);
      throw new AppHttpError(
        401,
        'PIN tidak dikenali atau belum diaktifkan.',
        'INVALID_POS_PIN'
      );
    }

    const pinValid = await verifyPassword(pin, matchedRow.quick_pin_hash);
    if (!pinValid) {
      throw new AppHttpError(401, 'PIN tidak dikenali atau salah.', 'INVALID_POS_PIN');
    }

    if (!POS_PIN_ALLOWED_ROLES.has(String(matchedRow.role).toLowerCase())) {
      throw new AppHttpError(
        403,
        `Akun "${matchedRow.full_name}" (role: ${matchedRow.role}) tidak diizinkan memproses transaksi kasir/pelayanan.`,
        'ROLE_NOT_ALLOWED_FOR_POS_PIN'
      );
    }

    return {
      id: matchedRow.id,
      username: matchedRow.username,
      full_name: matchedRow.full_name,
      role: matchedRow.role,
    };
  }

  /**
   * Nonaktifkan / hapus Shift PIN akun sendiri.
   */
  static async removeShiftPin(userId: string, currentPassword: string) {
    if (!currentPassword || typeof currentPassword !== 'string') {
      throw new AppHttpError(
        400,
        'Password akun saat ini wajib diisi untuk menonaktifkan Shift PIN.',
        'PASSWORD_REQUIRED'
      );
    }

    const userRes = await query(
      'SELECT id, password_hash FROM users WHERE id = $1 LIMIT 1',
      [userId]
    );
    const row = userRes.rows[0];
    if (!row) {
      throw new AppHttpError(404, 'Akun pengguna tidak ditemukan.', 'USER_NOT_FOUND');
    }

    const valid = await verifyPassword(currentPassword, row.password_hash);
    if (!valid) {
      throw new AppHttpError(401, 'Password akun saat ini salah.', 'INVALID_PASSWORD');
    }

    await query(
      `UPDATE users
       SET quick_pin_hash = NULL,
           quick_pin_lookup = NULL,
           quick_pin_updated_at = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [userId]
    );

    return { pin_configured: false, updated_at: null };
  }

  /**
   * Daftar operator aktif yang telah mengaktifkan Shift PIN untuk layar Ganti Operator pada HP bersama.
   */
  static async listShiftOperators() {
    const res = await query(
      `SELECT id, username, full_name, role
       FROM users
       WHERE is_active = TRUE
         AND quick_pin_hash IS NOT NULL
       ORDER BY full_name ASC, username ASC`
    );
    return res.rows.map((r: any) => ({
      id: r.id,
      username: r.username,
      full_name: r.full_name,
      role: r.role as UserRole,
    }));
  }

  /**
   * Ganti operator aktif pada perangkat gudang bersama menggunakan username + Shift PIN 6 digit.
   */
  static async switchOperatorByPin(
    username: string,
    rawPin: unknown,
    meta: { userAgent?: string; ipAddress?: string; previousSessionId?: string }
  ): Promise<AuthTokensResponse> {
    const normalized = typeof username === 'string' ? username.trim().toLowerCase() : '';
    if (!normalized) {
      throw new AppHttpError(400, 'Username operator tujuan wajib dipilih.', 'INVALID_INPUT');
    }
    const pin = validateShiftPin(rawPin);

    const userRes = await query(
      `SELECT ${USER_PUBLIC_COLUMNS}, password_hash, token_version, quick_pin_hash
       FROM users
       WHERE LOWER(username) = $1
       LIMIT 1`,
      [normalized]
    );

    const userRow = userRes.rows[0] as (UserRow & { quick_pin_hash: string | null }) | undefined;
    if (!userRow || !userRow.is_active || !userRow.quick_pin_hash) {
      await verifyPassword(pin, DUMMY_SCRYPT_HASH);
      throw new AppHttpError(
        401,
        'Operator tidak valid atau belum mengaktifkan Shift PIN.',
        'INVALID_SHIFT_PIN'
      );
    }

    const pinValid = await verifyPassword(pin, userRow.quick_pin_hash);
    if (!pinValid) {
      throw new AppHttpError(401, 'Shift PIN salah. Silakan coba lagi.', 'INVALID_SHIFT_PIN');
    }

    const sessionId = generateUUIDv7();
    const { rawToken, tokenHash } = generateRefreshToken(sessionId);
    const expiresAt = refreshExpiresAt();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (meta.previousSessionId) {
        await client.query(
          `UPDATE user_sessions
           SET revoked_at = CURRENT_TIMESTAMP,
               previous_refresh_token_hash = NULL,
               rotated_at = NULL
           WHERE id = $1 AND revoked_at IS NULL`,
          [meta.previousSessionId]
        );
        clearGraceCacheForSession(meta.previousSessionId);
      }

      await client.query(
        `INSERT INTO user_sessions (
           id, user_id, refresh_token_hash, user_agent, ip_address, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          sessionId,
          userRow.id,
          tokenHash,
          meta.userAgent ? meta.userAgent.slice(0, 255) : null,
          meta.ipAddress ? meta.ipAddress.slice(0, 64) : null,
          expiresAt,
        ]
      );

      await client.query(
        'UPDATE users SET last_login_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [userRow.id]
      );

      await client.query('COMMIT');
      return buildAuthResponse(userRow, sessionId, rawToken);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

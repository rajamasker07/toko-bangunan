import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Parse duration string like "15m", "8h", "7d", "900s", or numeric seconds into seconds.
 */
function parseDurationToSeconds(raw: string | undefined, fallbackSeconds: number): number {
  if (!raw) return fallbackSeconds;
  const trimmed = raw.trim().toLowerCase();
  if (/^\d+$/.test(trimmed)) {
    const val = Number(trimmed);
    return val > 0 ? val : fallbackSeconds;
  }

  const match = trimmed.match(/^(\d+)(s|m|h|d)$/);
  if (!match) return fallbackSeconds;

  const amount = Number(match[1]);
  const unit = match[2];
  const multipliers: Record<string, number> = {
    s: 1,
    m: 60,
    h: 3600,
    d: 86400,
  };
  return amount > 0 ? amount * multipliers[unit] : fallbackSeconds;
}

function resolveJwtAccessSecret(): string {
  const configured = process.env.JWT_ACCESS_SECRET?.trim() || '';
  const isProd = process.env.NODE_ENV === 'production';

  if (configured.length >= 32) {
    return configured;
  }

  if (isProd) {
    throw new Error(
      'JWT_ACCESS_SECRET wajib diisi minimal 32 karakter saat NODE_ENV=production.'
    );
  }

  // Issue #7: Di mode development, bila JWT_ACCESS_SECRET belum diisi di `.env`,
  // simpan/baca secret dev lokal di `.cache/dev-jwt-secret` (diabaikan .gitignore)
  // agar sesi aplikasi mobile tidak ter-reset setiap kali `tsx watch` me-restart server.
  const devCacheDir = path.resolve(process.cwd(), '.cache');
  const devSecretFile = path.join(devCacheDir, 'dev-jwt-secret');
  try {
    if (fs.existsSync(devSecretFile)) {
      const cached = fs.readFileSync(devSecretFile, 'utf8').trim();
      if (cached.length >= 32) {
        console.warn(
          '⚠️  JWT_ACCESS_SECRET belum diset (>= 32 karakter) di .env; memakai secret dev persisten dari .cache/dev-jwt-secret. Disarankan mengisi JWT_ACCESS_SECRET di backend/.env.'
        );
        return cached;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(devCacheDir, { recursive: true });
    fs.writeFileSync(devSecretFile, generated, { mode: 0o600 });
    console.warn(
      '⚠️  JWT_ACCESS_SECRET belum diset (>= 32 karakter) di .env; membuat secret dev persisten di .cache/dev-jwt-secret agar sesi mobile tidak logout saat restart.'
    );
    return generated;
  } catch {
    console.warn(
      '⚠️  JWT_ACCESS_SECRET belum diisi (minimal 32 karakter); memakai secret ephemeral dev sementara.'
    );
    return crypto.randomBytes(32).toString('hex');
  }
}

function resolveCorsOrigins(): string[] {
  const raw = process.env.CORS_ORIGIN?.trim();
  if (!raw) {
    return ['http://localhost:3000', 'http://localhost:5173'];
  }
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

const refreshDaysRaw = Number(process.env.JWT_REFRESH_TTL_DAYS || 7);
const pushIntervalRaw = Number(process.env.PUSH_SCHEDULER_INTERVAL_MINUTES || 15);
const pushCooldownRaw = Number(process.env.PUSH_ALERT_COOLDOWN_HOURS || 6);
const maxPodImageBytesRaw = Number(process.env.MAX_POD_IMAGE_BYTES || 2 * 1024 * 1024);
const mediaSignedTtlRaw = Number(process.env.MEDIA_SIGNED_URL_TTL_SECONDS || 86400);

function resolveRefreshGraceWindowSeconds(): number {
  const raw = process.env.JWT_REFRESH_GRACE_WINDOW_SECONDS?.trim().toLowerCase();
  if (!raw) return 15;
  if (raw === '0' || raw === '0s') return 0;
  const parsed = parseDurationToSeconds(raw, 15);
  return Math.min(Math.max(parsed, 0), 120);
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT || 5000),
  jwtAccessSecret: resolveJwtAccessSecret(),
  jwtAccessTtlSeconds: parseDurationToSeconds(process.env.JWT_ACCESS_EXPIRES_IN, 15 * 60),
  jwtRefreshTtlDays: Number.isFinite(refreshDaysRaw) && refreshDaysRaw > 0 ? refreshDaysRaw : 7,
  jwtRefreshGraceWindowSeconds: resolveRefreshGraceWindowSeconds(),
  corsOrigins: resolveCorsOrigins(),
  pushNotifications: {
    schedulerEnabled: process.env.PUSH_SCHEDULER_ENABLED !== 'false',
    intervalMinutes:
      Number.isFinite(pushIntervalRaw) && pushIntervalRaw >= 1
        ? Math.min(Math.floor(pushIntervalRaw), 1440)
        : 15,
    cooldownHours:
      Number.isFinite(pushCooldownRaw) && pushCooldownRaw >= 1
        ? Math.min(Math.floor(pushCooldownRaw), 168)
        : 6,
    expoAccessToken: process.env.EXPO_ACCESS_TOKEN?.trim() || null,
  },
  uploads: {
    storageDir: process.env.UPLOAD_STORAGE_DIR?.trim()
      ? path.resolve(process.env.UPLOAD_STORAGE_DIR.trim())
      : path.resolve(process.cwd(), 'uploads'),
    maxImageSizeBytes:
      Number.isFinite(maxPodImageBytesRaw) && maxPodImageBytesRaw >= 64 * 1024
        ? Math.min(Math.floor(maxPodImageBytesRaw), 10 * 1024 * 1024)
        : 2 * 1024 * 1024,
    signedUrlTtlSeconds:
      Number.isFinite(mediaSignedTtlRaw) && mediaSignedTtlRaw >= 60
        ? Math.min(Math.floor(mediaSignedTtlRaw), 7 * 86400)
        : 86400,
  },
  githubReleases: {
    repo: (process.env.GITHUB_RELEASE_REPO || 'rajamasker07/toko-bangunan').trim(),
    token: process.env.GITHUB_RELEASE_TOKEN?.trim() || null,
    minSupportedMobileVersion: process.env.MIN_SUPPORTED_MOBILE_VERSION?.trim() || null,
  },
  bootstrapOwner: {
    username: (process.env.BOOTSTRAP_OWNER_USERNAME || 'owner').trim().toLowerCase(),
    fullName: (process.env.BOOTSTRAP_OWNER_NAME || 'Pemilik Toko').trim(),
    email: process.env.BOOTSTRAP_OWNER_EMAIL?.trim().toLowerCase() || null,
    password: process.env.BOOTSTRAP_OWNER_PASSWORD?.trim() || null,
    forcePasswordChange: process.env.BOOTSTRAP_FORCE_PASSWORD_CHANGE !== 'false',
  },
} as const;

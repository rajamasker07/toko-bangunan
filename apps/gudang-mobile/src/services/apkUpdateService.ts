import { getServerOrigin } from './apiClient';
import { appUpdateCacheStore } from '../storage/preferences';
import { getPlatformOS, hasExpoNativeModule } from '../utils/optionalNative';
import {
  buildCachedApkFilename,
  compareSemver,
  evaluateReleasesForUpdate,
  normalizeVersionTag,
  type AvailableAppUpdate,
  type EvaluatedReleaseCheck,
  type GitHubReleaseRaw,
} from '../utils/appUpdater';

const DEFAULT_GITHUB_REPO = 'rajamasker07/toko-bangunan';
const AUTO_CHECK_COOLDOWN_MS = 15 * 60 * 1000; // 15 menit untuk pengecekan otomatis startup
const APK_CACHE_DIR_NAME = 'apk-updates';
const APK_MIME_TYPE = 'application/vnd.android.package-archive';
const KEEP_AWAKE_TAG = 'udsahabat-apk-updater';
const REQUEST_TIMEOUT_MS = 12_000;

export interface InstalledAppMetadata {
  version: string;
  commit: string;
  githubRepo: string;
}

export interface ApkDownloadProgress {
  bytesWritten: number;
  totalBytes: number;
  percent: number;
}

export interface ReleaseCheckResponse extends EvaluatedReleaseCheck {
  source: 'github' | 'github-cache' | 'backend-proxy';
  checkedAt: number;
  githubRepo: string;
}

export interface InstallApkResult {
  launched: boolean;
  usedFallbackBrowser: boolean;
  needsUnknownSourcePermission: boolean;
  errorMessage?: string;
}

export function getInstalledAppMetadata(): InstalledAppMetadata {
  let version = '1.3.0';
  let commit = 'dev';
  let githubRepo =
    (typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_GITHUB_REPO?.trim()) ||
    DEFAULT_GITHUB_REPO;

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ConstantsModule = require('expo-constants');
    const Constants = ConstantsModule?.default ?? ConstantsModule;
    const extra = Constants?.expoConfig?.extra ?? {};

    if (typeof extra.appVersion === 'string' && extra.appVersion.trim()) {
      version = extra.appVersion.trim();
    } else if (
      typeof Constants?.expoConfig?.version === 'string' &&
      Constants.expoConfig.version.trim()
    ) {
      version = Constants.expoConfig.version.trim();
    }

    if (typeof extra.appCommit === 'string' && extra.appCommit.trim()) {
      commit = extra.appCommit.trim();
    }

    if (typeof extra.githubRepo === 'string' && extra.githubRepo.trim()) {
      githubRepo = extra.githubRepo.trim();
    }
  } catch {
    // Gunakan nilai fallback pada lingkungan non-Expo
  }

  return {
    version,
    commit,
    githubRepo,
  };
}

export function getDeviceSupportedAbis(): string[] {
  if (!hasExpoNativeModule('ExpoDevice')) {
    return [];
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Device = require('expo-device');
    const archs = Device?.supportedCpuArchitectures;
    return Array.isArray(archs) ? archs.map((a: unknown) => String(a)) : [];
  } catch {
    return [];
  }
}

export async function checkCanRequestPackageInstalls(): Promise<boolean> {
  if (getPlatformOS() !== 'android' || !hasExpoNativeModule('ExpoDevice')) {
    return true;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Device = require('expo-device');
    if (typeof Device?.isSideLoadingEnabledAsync === 'function') {
      return Boolean(await Device.isSideLoadingEnabledAsync());
    }
    return true;
  } catch {
    // Jika binary lama belum punya REQUEST_INSTALL_PACKAGES di manifest, isSideLoadingEnabledAsync melempar error
    return true;
  }
}

export async function openInstallUnknownAppsSettings(): Promise<void> {
  try {
    const Linking = await import('expo-linking');
    if (getPlatformOS() === 'android' && typeof Linking.sendIntent === 'function') {
      try {
        await Linking.sendIntent('android.settings.MANAGE_UNKNOWN_APP_SOURCES');
        return;
      } catch {
        // Fallback ke pengaturan umum aplikasi
      }
    }
    await Linking.openSettings();
  } catch {
    // Abaikan bila gagal membuka pengaturan sistem
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

interface BackendProxyPayload {
  success?: boolean;
  data?: {
    repo?: string;
    privateProxy?: boolean;
    minSupportedMobileVersion?: string | null;
    releases?: GitHubReleaseRaw[];
  };
}

async function fetchReleasesFromBackendProxy(): Promise<{
  releases: GitHubReleaseRaw[];
  privateProxy: boolean;
  minSupportedMobileVersion: string | null;
}> {
  const origin = getServerOrigin();
  const res = await fetchWithTimeout(`${origin}/api/v1/app-update/releases`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    throw new Error(`Server tidak dapat memuat info rilis GitHub (HTTP ${res.status}).`);
  }

  const body = (await res.json()) as BackendProxyPayload;
  const releases = Array.isArray(body?.data?.releases) ? body.data.releases : [];
  return {
    releases,
    privateProxy: body?.data?.privateProxy === true,
    minSupportedMobileVersion: body?.data?.minSupportedMobileVersion ?? null,
  };
}

/**
 * Mengecek rilis terbaru dari GitHub Releases (dengan dukungan caching ETag untuk menghemat rate limit,
 * serta fallback otomatis ke proxy `apps/api` jika repositori bersifat privat atau rate-limited).
 */
export async function fetchLatestUpdateInfo(options?: {
  forceNetwork?: boolean;
}): Promise<ReleaseCheckResponse> {
  const forceNetwork = options?.forceNetwork === true;
  const meta = getInstalledAppMetadata();
  const supportedAbis = getDeviceSupportedAbis();
  const now = Date.now();

  const cachedJson = appUpdateCacheStore.getCachedReleasesJson();
  const lastCheckedAt = appUpdateCacheStore.getLastCheckedAt();

  // Gunakan cache lokal jika masih dalam masa tenang pengecekan otomatis (15 menit)
  if (
    !forceNetwork &&
    cachedJson &&
    lastCheckedAt &&
    now - lastCheckedAt < AUTO_CHECK_COOLDOWN_MS
  ) {
    try {
      const parsed = JSON.parse(cachedJson) as GitHubReleaseRaw[];
      const evaluated = evaluateReleasesForUpdate(parsed, meta.version, { supportedAbis });
      return {
        ...evaluated,
        source: 'github-cache',
        checkedAt: lastCheckedAt,
        githubRepo: meta.githubRepo,
      };
    } catch {
      // Lanjut fetch jaringan bila cache rusak
    }
  }

  const githubApiUrl = `https://api.github.com/repos/${meta.githubRepo}/releases?per_page=10`;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const savedEtag = appUpdateCacheStore.getEtag();
  if (!forceNetwork && savedEtag && cachedJson) {
    headers['If-None-Match'] = savedEtag;
  }

  try {
    const ghRes = await fetchWithTimeout(githubApiUrl, {
      method: 'GET',
      headers,
    });

    if (ghRes.status === 304 && cachedJson) {
      appUpdateCacheStore.setLastCheckedAt(now);
      const parsed = JSON.parse(cachedJson) as GitHubReleaseRaw[];
      const evaluated = evaluateReleasesForUpdate(parsed, meta.version, { supportedAbis });
      return {
        ...evaluated,
        source: 'github-cache',
        checkedAt: now,
        githubRepo: meta.githubRepo,
      };
    }

    if (ghRes.ok) {
      const rawText = await ghRes.text();
      const parsed = JSON.parse(rawText) as GitHubReleaseRaw[];
      if (!Array.isArray(parsed)) {
        throw new Error('Format respons GitHub Releases tidak valid.');
      }

      const newEtag = ghRes.headers.get('etag');
      appUpdateCacheStore.saveCachedReleases(newEtag, rawText, now);

      const evaluated = evaluateReleasesForUpdate(parsed, meta.version, { supportedAbis });
      return {
        ...evaluated,
        source: 'github',
        checkedAt: now,
        githubRepo: meta.githubRepo,
      };
    }

    // Jika 404 (repo privat) atau 403/429 (rate limit IP), coba lewat backend proxy
    if (ghRes.status === 404 || ghRes.status === 403 || ghRes.status === 429) {
      const proxyData = await fetchReleasesFromBackendProxy();
      const origin = getServerOrigin();
      const evaluated = evaluateReleasesForUpdate(proxyData.releases, meta.version, {
        supportedAbis,
        serverMinSupportedVersion: proxyData.minSupportedMobileVersion,
      });

      if (evaluated.update && proxyData.privateProxy && evaluated.update.apk.id > 0) {
        evaluated.update = {
          ...evaluated.update,
          apk: {
            ...evaluated.update.apk,
            downloadUrl: `${origin}/api/v1/app-update/assets/${evaluated.update.apk.id}`,
          },
        };
      }

      appUpdateCacheStore.setLastCheckedAt(now);
      return {
        ...evaluated,
        source: 'backend-proxy',
        checkedAt: now,
        githubRepo: meta.githubRepo,
      };
    }

    throw new Error(`Gagal memeriksa GitHub Releases (HTTP ${ghRes.status}).`);
  } catch (ghErr: any) {
    // Fallback terakhir: coba backend proxy (berguna bila HP hanya terhubung ke server yang mem-proxy internet)
    try {
      const proxyData = await fetchReleasesFromBackendProxy();
      const origin = getServerOrigin();
      const evaluated = evaluateReleasesForUpdate(proxyData.releases, meta.version, {
        supportedAbis,
        serverMinSupportedVersion: proxyData.minSupportedMobileVersion,
      });

      if (evaluated.update && proxyData.privateProxy && evaluated.update.apk.id > 0) {
        evaluated.update = {
          ...evaluated.update,
          apk: {
            ...evaluated.update.apk,
            downloadUrl: `${origin}/api/v1/app-update/assets/${evaluated.update.apk.id}`,
          },
        };
      }

      appUpdateCacheStore.setLastCheckedAt(now);
      return {
        ...evaluated,
        source: 'backend-proxy',
        checkedAt: now,
        githubRepo: meta.githubRepo,
      };
    } catch {
      const message =
        ghErr instanceof Error && ghErr.name === 'AbortError'
          ? 'Waktu koneksi ke server GitHub Releases habis (timeout).'
          : ghErr?.message || 'Tidak dapat terhubung ke GitHub Releases.';
      throw new Error(message);
    }
  }
}

/**
 * Menghapus berkas APK lama di folder cache `Paths.cache/apk-updates` yang versinya
 * sudah sama atau lebih rendah dari versi aplikasi yang sedang berjalan saat ini.
 */
export async function cleanupStaleCachedApks(currentVersion?: string): Promise<void> {
  if (getPlatformOS() !== 'android' || !hasExpoNativeModule('FileSystem')) {
    return;
  }

  try {
    const { Directory, File, Paths } = await import('expo-file-system');
    const activeVersion = currentVersion ?? getInstalledAppMetadata().version;
    const updatesDir = new Directory(Paths.cache, APK_CACHE_DIR_NAME);
    if (!updatesDir.exists) return;

    const entries = updatesDir.list();
    for (const entry of entries) {
      if (!(entry instanceof File)) continue;
      const name = entry.name || '';
      if (!name.toLowerCase().endsWith('.apk')) continue;

      const verMatch = /v(\d+\.\d+\.\d+)/i.exec(name);
      if (!verMatch) {
        try {
          entry.delete();
        } catch {
          // ignore
        }
        continue;
      }

      const fileVer = normalizeVersionTag(verMatch[1]);
      if (!fileVer || compareSemver(fileVer, activeVersion) <= 0) {
        try {
          entry.delete();
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // Jangan ganggu jalannya aplikasi bila pembersihan cache gagal
  }
}

/**
 * Memeriksa apakah APK target sudah terunduh secara utuh dan terverifikasi di cache lokal.
 */
export async function getVerifiedCachedApkUri(
  update: AvailableAppUpdate
): Promise<string | null> {
  if (getPlatformOS() !== 'android' || !hasExpoNativeModule('FileSystem')) {
    return null;
  }

  try {
    const { Directory, File, Paths } = await import('expo-file-system');
    const updatesDir = new Directory(Paths.cache, APK_CACHE_DIR_NAME);
    if (!updatesDir.exists) return null;

    const fileName = buildCachedApkFilename(update.latestVersion, update.apk.matchedAbi);
    const candidate = new File(updatesDir, fileName);
    if (!candidate.exists || candidate.size <= 0) return null;

    if (update.apk.sizeBytes > 0 && candidate.size !== update.apk.sizeBytes) {
      return null;
    }

    if (update.apk.sha256) {
      const actualHash = (await candidate.digest('SHA-256')).trim().toLowerCase();
      if (actualHash !== update.apk.sha256.toLowerCase()) {
        try {
          candidate.delete();
        } catch {
          // ignore
        }
        return null;
      }
    }

    return candidate.uri;
  } catch {
    return null;
  }
}

async function setUpdaterKeepAwake(active: boolean): Promise<void> {
  try {
    const KeepAwake = await import('expo-keep-awake');
    if (active && typeof KeepAwake.activateKeepAwakeAsync === 'function') {
      await KeepAwake.activateKeepAwakeAsync(KEEP_AWAKE_TAG);
    } else if (!active && typeof KeepAwake.deactivateKeepAwake === 'function') {
      await KeepAwake.deactivateKeepAwake(KEEP_AWAKE_TAG);
    }
  } catch {
    // Abaikan di lingkungan non-native
  }
}

/**
 * Mengunduh berkas `.apk` rilis dari GitHub Releases ke `Paths.cache/apk-updates/`,
 * memantau progres unduhan byte-per-byte, serta memverifikasi integritas SHA-256.
 */
export function startApkDownloadTask(
  update: AvailableAppUpdate,
  callbacks?: {
    onProgress?: (progress: ApkDownloadProgress) => void;
    onVerifying?: () => void;
  }
): {
  promise: Promise<string>;
  cancel: () => void;
} {
  let cancelled = false;
  let cancelNativeTask: (() => void) | null = null;

  const cancel = () => {
    cancelled = true;
    if (cancelNativeTask) {
      try {
        cancelNativeTask();
      } catch {
        // ignore
      }
    }
  };

  const promise = (async (): Promise<string> => {
    if (getPlatformOS() !== 'android') {
      throw new Error(
        'Pengunduh dan pemasang internal .apk hanya didukung pada perangkat Android.'
      );
    }

    if (!hasExpoNativeModule('FileSystem')) {
      throw new Error('Modul penyimpanan berkas native (ExpoFileSystem) tidak tersedia.');
    }

    // 1. Gunakan file cache jika sebelumnya sudah selesai diunduh dan lolos verifikasi SHA-256
    const existingUri = await getVerifiedCachedApkUri(update);
    if (existingUri) {
      callbacks?.onProgress?.({
        bytesWritten: update.apk.sizeBytes,
        totalBytes: update.apk.sizeBytes,
        percent: 100,
      });
      return existingUri;
    }

    await setUpdaterKeepAwake(true);

    try {
      const { Directory, File, Paths } = await import('expo-file-system');
      const updatesDir = new Directory(Paths.cache, APK_CACHE_DIR_NAME);
      if (!updatesDir.exists) {
        updatesDir.create({ intermediates: true, idempotent: true });
      }

      const fileName = buildCachedApkFilename(update.latestVersion, update.apk.matchedAbi);
      const targetFile = new File(updatesDir, fileName);
      if (targetFile.exists) {
        try {
          targetFile.delete();
        } catch {
          // ignore
        }
      }

      if (cancelled) {
        throw new Error('Unduhan dibatalkan oleh pengguna.');
      }

      const expectedTotal = update.apk.sizeBytes;
      const downloadTask = File.createDownloadTask(update.apk.downloadUrl, targetFile, {
        sessionType: 'foreground',
        onProgress: ({ bytesWritten, totalBytes }) => {
          const effectiveTotal = totalBytes > 0 ? totalBytes : expectedTotal;
          const percent =
            effectiveTotal > 0
              ? Math.min(100, Math.max(0, Math.round((bytesWritten / effectiveTotal) * 100)))
              : 0;
          callbacks?.onProgress?.({
            bytesWritten,
            totalBytes: effectiveTotal,
            percent,
          });
        },
      });

      cancelNativeTask = () => {
        downloadTask.cancel();
        downloadTask.release();
      };

      let downloadedFile: InstanceType<typeof File> | null = null;
      try {
        downloadedFile = await downloadTask.downloadAsync();
      } finally {
        downloadTask.release();
        cancelNativeTask = null;
      }

      if (cancelled || !downloadedFile) {
        if (targetFile.exists) {
          try {
            targetFile.delete();
          } catch {
            // ignore
          }
        }
        throw new Error('Unduhan pembaruan dibatalkan.');
      }

      if (!downloadedFile.exists || downloadedFile.size <= 0) {
        throw new Error('Berkas APK hasil unduhan kosong atau gagal disimpan.');
      }

      if (expectedTotal > 0 && downloadedFile.size !== expectedTotal) {
        try {
          downloadedFile.delete();
        } catch {
          // ignore
        }
        throw new Error(
          `Ukuran berkas APK tidak utuh (${downloadedFile.size} dari ${expectedTotal} byte). Silakan coba unduh ulang.`
        );
      }

      // 2. Verifikasi integritas checksum SHA-256 secara streaming
      if (update.apk.sha256) {
        callbacks?.onVerifying?.();
        const computedSha256 = (await downloadedFile.digest('SHA-256')).trim().toLowerCase();
        const expectedSha256 = update.apk.sha256.trim().toLowerCase();
        if (computedSha256 !== expectedSha256) {
          try {
            downloadedFile.delete();
          } catch {
            // ignore
          }
          throw new Error(
            'Verifikasi keamanan SHA-256 gagal (berkas APK rusak saat diunduh). Silakan ulangi unduhan.'
          );
        }
      }

      return downloadedFile.uri;
    } finally {
      await setUpdaterKeepAwake(false);
    }
  })();

  return { promise, cancel };
}

/**
 * Membuka dialog instalasi pembaruan paket Android menggunakan FileSystemFileProvider (`content://`)
 * bawaan `expo-file-system`, dengan fallback ke browser sistem apabila binary aplikasi lama belum
 * menyertakan izin `REQUEST_INSTALL_PACKAGES` / `<queries>`.
 */
export async function launchAndroidApkInstaller(
  apkFileUri: string,
  fallbackDownloadUrl?: string
): Promise<InstallApkResult> {
  if (getPlatformOS() !== 'android') {
    if (fallbackDownloadUrl) {
      const Linking = await import('expo-linking');
      await Linking.openURL(fallbackDownloadUrl);
      return {
        launched: true,
        usedFallbackBrowser: true,
        needsUnknownSourcePermission: false,
      };
    }
    return {
      launched: false,
      usedFallbackBrowser: false,
      needsUnknownSourcePermission: false,
      errorMessage: 'Pemasangan APK langsung hanya tersedia di Android.',
    };
  }

  const canInstall = await checkCanRequestPackageInstalls();

  try {
    const { File } = await import('expo-file-system');
    const apkFile = new File(apkFileUri);
    if (!apkFile.exists) {
      return {
        launched: false,
        usedFallbackBrowser: false,
        needsUnknownSourcePermission: !canInstall,
        errorMessage: 'Berkas APK tidak ditemukan di penyimpanan sementara. Silakan unduh ulang.',
      };
    }

    await apkFile.preview({
      mimeType: APK_MIME_TYPE,
    });

    return {
      launched: true,
      usedFallbackBrowser: false,
      needsUnknownSourcePermission: !canInstall,
    };
  } catch (previewErr: any) {
    // Fallback aman untuk APK versi lama (sebelum AndroidManifest memiliki <queries> package-archive)
    if (fallbackDownloadUrl) {
      try {
        const Linking = await import('expo-linking');
        await Linking.openURL(fallbackDownloadUrl);
        return {
          launched: true,
          usedFallbackBrowser: true,
          needsUnknownSourcePermission: !canInstall,
        };
      } catch {
        // Lanjut laporkan error asli di bawah
      }
    }

    return {
      launched: false,
      usedFallbackBrowser: false,
      needsUnknownSourcePermission: !canInstall,
      errorMessage:
        previewErr?.message ||
        'Gagal memanggil penginstal paket Android. Pastikan izin "Instal aplikasi tidak dikenal" telah diaktifkan.',
    };
  }
}

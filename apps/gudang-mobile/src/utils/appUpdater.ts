/**
 * Utilitas murni (pure functions) untuk evaluasi versi SemVer, ekstraksi metadata
 * GitHub Releases (termasuk flag Force Update & minSupportedVersion), pemilihan aset APK
 * berdasarkan arsitektur CPU (ABI), dan verifikasi format digest SHA-256.
 */

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
  normalized: string;
}

export interface GitHubReleaseAssetRaw {
  id: number;
  name: string;
  content_type?: string | null;
  size: number;
  browser_download_url: string;
  url?: string | null;
  digest?: string | null;
  state?: string | null;
}

export interface GitHubReleaseRaw {
  id: number;
  tag_name: string;
  name?: string | null;
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  created_at?: string | null;
  html_url?: string | null;
  assets?: GitHubReleaseAssetRaw[] | null;
}

export interface ReleaseUpdateDirective {
  forceUpdate: boolean;
  minSupportedVersion: string | null;
}

export interface SelectedApkAsset {
  id: number;
  name: string;
  downloadUrl: string;
  apiAssetUrl: string | null;
  sizeBytes: number;
  sha256: string | null;
  matchedAbi: string | null;
}

export type ForceUpdateReason =
  | 'release_flag'
  | 'min_version'
  | 'skipped_mandatory_release';

export interface AvailableAppUpdate {
  currentVersion: string;
  latestVersion: string;
  releaseTag: string;
  releaseTitle: string;
  publishedAt: string | null;
  htmlUrl: string | null;
  changelog: string;
  isForceUpdate: boolean;
  forceReason: ForceUpdateReason | null;
  minSupportedVersion: string | null;
  apk: SelectedApkAsset;
}

export interface EvaluatedReleaseCheck {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string | null;
  update: AvailableAppUpdate | null;
}

const SEMVER_EXTRACT_REGEX =
  /^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

const KNOWN_ANDROID_ABIS = ['arm64-v8a', 'armeabi-v7a', 'x86_64', 'x86'] as const;

const APP_UPDATE_COMMENT_REGEX = /<!--\s*app-update:\s*(\{[\s\S]*?\})\s*-->/gi;
const HTML_COMMENT_REGEX = /<!--[\s\S]*?-->/g;
const FORCE_BRACKET_TAG_REGEX = /\[(?:FORCE_UPDATE|WAJIB_UPDATE|MANDATORY_UPDATE)\]/i;
const MIN_VERSION_INLINE_REGEX = /(?:min_supported_version|min_version)\s*[:=]\s*[vV]?(\d+\.\d+\.\d+)/i;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

export function parseSemver(raw: string | null | undefined): ParsedSemver | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const match = SEMVER_EXTRACT_REGEX.exec(trimmed);
  if (!match) return null;

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }

  const prerelease = match[4] ? match[4].trim() : null;
  return {
    major,
    minor,
    patch,
    prerelease,
    normalized: prerelease
      ? `${major}.${minor}.${patch}-${prerelease}`
      : `${major}.${minor}.${patch}`,
  };
}

export function normalizeVersionTag(raw: string | null | undefined): string | null {
  const parsed = parseSemver(raw);
  return parsed ? parsed.normalized : null;
}

/**
 * Membandingkan dua string SemVer:
 * - > 0 bila `a > b`
 * - < 0 bila `a < b`
 * - 0 bila `a === b`
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  // Rilis stabil lebih tinggi daripada prerelease pada angka X.Y.Z yang sama
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (pa.prerelease && pb.prerelease) {
    return pa.prerelease.localeCompare(pb.prerelease);
  }
  return 0;
}

export function computeVersionCode(semver: string): number {
  const parsed = parseSemver(semver);
  if (!parsed) return 10000;
  return parsed.major * 10000 + parsed.minor * 100 + parsed.patch;
}

/**
 * Mengekstrak direktif kontrol pembaruan dari body rilis GitHub dan membersihkan komentar HTML
 * agar catatan rilis tampil bersih di layar aplikasi.
 */
export function parseReleaseDirective(rawBody: string | null | undefined): {
  directive: ReleaseUpdateDirective;
  cleanChangelog: string;
} {
  const body = typeof rawBody === 'string' ? rawBody : '';
  let forceUpdate = false;
  let minSupportedVersion: string | null = null;

  // 1. Cek JSON terstruktur di komentar HTML: <!-- app-update: {"forceUpdate":true,"minSupportedVersion":"1.3.0"} -->
  APP_UPDATE_COMMENT_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = APP_UPDATE_COMMENT_REGEX.exec(body)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed === 'object') {
        if (parsed.forceUpdate === true || parsed.mandatory === true) {
          forceUpdate = true;
        }
        const candidateMin =
          typeof parsed.minSupportedVersion === 'string'
            ? parsed.minSupportedVersion
            : typeof parsed.minVersion === 'string'
              ? parsed.minVersion
              : null;
        const normalizedMin = normalizeVersionTag(candidateMin);
        if (
          normalizedMin &&
          (!minSupportedVersion || compareSemver(normalizedMin, minSupportedVersion) > 0)
        ) {
          minSupportedVersion = normalizedMin;
        }
      }
    } catch {
      // Abaikan komentar JSON yang tidak valid
    }
  }

  // 2. Cek tag teks eksplisit [FORCE_UPDATE] / [WAJIB_UPDATE] atau min_version: X.Y.Z
  if (FORCE_BRACKET_TAG_REGEX.test(body)) {
    forceUpdate = true;
  }
  const inlineMinMatch = MIN_VERSION_INLINE_REGEX.exec(body);
  if (inlineMinMatch) {
    const normalizedInline = normalizeVersionTag(inlineMinMatch[1]);
    if (
      normalizedInline &&
      (!minSupportedVersion || compareSemver(normalizedInline, minSupportedVersion) > 0)
    ) {
      minSupportedVersion = normalizedInline;
    }
  }

  const stripped = body
    .replace(HTML_COMMENT_REGEX, '')
    .replace(/\[(?:FORCE_UPDATE|WAJIB_UPDATE|MANDATORY_UPDATE)\]/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const cleanChangelog =
    stripped.length > 0
      ? stripped
      : 'Pembaruan peningkatan stabilitas, performa, dan perbaikan operasional aplikasi gudang.';

  return {
    directive: {
      forceUpdate,
      minSupportedVersion,
    },
    cleanChangelog,
  };
}

/**
 * Normalisasi daftar arsitektur CPU dari `expo-device` (`Device.supportedCpuArchitectures`)
 * menjadi nama ABI standar Android dalam urutan prioritas perangkat.
 */
export function normalizeDeviceAbis(rawArchitectures?: readonly string[] | null): string[] {
  if (!Array.isArray(rawArchitectures) || rawArchitectures.length === 0) {
    return [];
  }

  const result: string[] = [];
  const pushUnique = (abi: string) => {
    if (!result.includes(abi)) result.push(abi);
  };

  for (const raw of rawArchitectures) {
    const item = String(raw || '').trim().toLowerCase();
    if (!item) continue;

    if (item.includes('arm64') || item.includes('aarch64') || item === 'arm64-v8a') {
      pushUnique('arm64-v8a');
    } else if (item.includes('armeabi-v7a') || item.includes('armv7') || item === 'armeabi') {
      pushUnique('armeabi-v7a');
    } else if (item.includes('x86_64') || item.includes('x86-64') || item.includes('amd64')) {
      pushUnique('x86_64');
    } else if (item === 'x86' || item.includes('i686') || item.includes('i386')) {
      pushUnique('x86');
    }
  }

  return result;
}

/**
 * Mengekstrak checksum SHA-256 (64 karakter hex lowercase) dari field `asset.digest` GitHub API
 * (`"sha256:..."`) atau dari daftar checksum di catatan rilis bila tersedia.
 */
export function extractSha256Digest(
  rawDigest?: string | null,
  releaseBody?: string | null,
  assetName?: string | null
): string | null {
  if (typeof rawDigest === 'string' && rawDigest.trim()) {
    const trimmed = rawDigest.trim();
    const withoutPrefix = trimmed.toLowerCase().startsWith('sha256:')
      ? trimmed.slice('sha256:'.length).trim()
      : trimmed;
    if (SHA256_HEX_REGEX.test(withoutPrefix)) {
      return withoutPrefix.toLowerCase();
    }
  }

  if (typeof releaseBody === 'string' && releaseBody.trim() && assetName) {
    const escapedName = assetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Pola umum `sha256sum`: `<64-hex>  nama-file.apk` atau `nama-file.apk: <64-hex>`
    const lineBeforeRegex = new RegExp(`\\b([a-fA-F0-9]{64})\\s+\\*?${escapedName}\\b`);
    const m1 = lineBeforeRegex.exec(releaseBody);
    if (m1) return m1[1].toLowerCase();

    const lineAfterRegex = new RegExp(`${escapedName}[^a-fA-F0-9\\n]{1,20}([a-fA-F0-9]{64})\\b`);
    const m2 = lineAfterRegex.exec(releaseBody);
    if (m2) return m2[1].toLowerCase();
  }

  return null;
}

function detectAssetAbi(fileName: string): (typeof KNOWN_ANDROID_ABIS)[number] | null {
  const lower = fileName.toLowerCase();
  // Cek x86_64 sebelum x86 agar tidak salah cocok substring
  if (lower.includes('arm64-v8a') || lower.includes('arm64_v8a')) return 'arm64-v8a';
  if (lower.includes('armeabi-v7a') || lower.includes('armeabi_v7a')) return 'armeabi-v7a';
  if (lower.includes('x86_64')) return 'x86_64';
  if (/(?:^|[-_.])x86(?:[-_.]|\.apk$)/.test(lower)) return 'x86';
  return null;
}

/**
 * Memilih aset `.apk` terbaik dari rilis GitHub:
 * 1. Cocok dengan ABI utama perangkat (`arm64-v8a`, dll.) jika tersedia APK split per ABI.
 * 2. Fallback ke APK universal (berlabel `universal` atau tidak memiliki label ABI spesifik).
 * 3. Fallback ke aset `.apk` pertama yang valid.
 */
export function selectBestApkAsset(
  assets: readonly GitHubReleaseAssetRaw[] | null | undefined,
  supportedAbis?: readonly string[] | null,
  releaseBody?: string | null
): SelectedApkAsset | null {
  if (!Array.isArray(assets) || assets.length === 0) return null;

  const apkAssets = assets.filter((a) => {
    if (!a || typeof a.name !== 'string' || typeof a.browser_download_url !== 'string') {
      return false;
    }
    if (a.state && a.state !== 'uploaded') {
      return false;
    }
    return a.name.trim().toLowerCase().endsWith('.apk') && a.browser_download_url.trim().length > 0;
  });

  if (apkAssets.length === 0) return null;

  const normalizedAbis = normalizeDeviceAbis(supportedAbis);
  let chosen: GitHubReleaseAssetRaw | undefined;
  let matchedAbi: string | null = null;

  for (const abi of normalizedAbis) {
    const hit = apkAssets.find((asset) => detectAssetAbi(asset.name) === abi);
    if (hit) {
      chosen = hit;
      matchedAbi = abi;
      break;
    }
  }

  if (!chosen) {
    // Cari universal APK (tanpa tag ABI spesifik atau mengandung kata "universal")
    const universalHit =
      apkAssets.find(
        (asset) =>
          asset.name.toLowerCase().includes('universal') && detectAssetAbi(asset.name) === null
      ) ?? apkAssets.find((asset) => detectAssetAbi(asset.name) === null);

    if (universalHit) {
      chosen = universalHit;
      matchedAbi = null;
    }
  }

  if (!chosen) {
    // Hanya jika perangkat tidak melaporkan ABI (misal pengujian non-native) ambil APK pertama
    const firstApk = apkAssets[0];
    if (normalizedAbis.length === 0 && firstApk) {
      chosen = firstApk;
      matchedAbi = detectAssetAbi(firstApk.name);
    } else {
      // Hindari memasang APK dengan ABI yang pasti tidak didukung perangkat
      return null;
    }
  }

  if (!chosen) {
    return null;
  }

  return {
    id: Number(chosen.id),
    name: chosen.name.trim(),
    downloadUrl: chosen.browser_download_url.trim(),
    apiAssetUrl: typeof chosen.url === 'string' && chosen.url.trim() ? chosen.url.trim() : null,
    sizeBytes: Number.isFinite(chosen.size) && chosen.size > 0 ? Number(chosen.size) : 0,
    sha256: extractSha256Digest(chosen.digest, releaseBody, chosen.name),
    matchedAbi,
  };
}

/**
 * Mengevaluasi daftar rilis GitHub terhadap versi aplikasi yang sedang terpasang.
 * Mendukung deteksi Force Update lintas versi (jika pengguna melompati rilis wajib).
 */
export function evaluateReleasesForUpdate(
  releases: readonly GitHubReleaseRaw[] | null | undefined,
  currentVersion: string,
  options?: {
    supportedAbis?: readonly string[] | null;
    includePrerelease?: boolean;
    serverMinSupportedVersion?: string | null;
  }
): EvaluatedReleaseCheck {
  const normalizedCurrent = normalizeVersionTag(currentVersion) ?? currentVersion.trim();

  if (!Array.isArray(releases) || releases.length === 0) {
    return {
      hasUpdate: false,
      currentVersion: normalizedCurrent,
      latestVersion: null,
      update: null,
    };
  }

  const includePrerelease = options?.includePrerelease === true;

  const validCandidates = releases
    .filter((rel) => {
      if (!rel || rel.draft) return false;
      if (!includePrerelease && rel.prerelease) return false;
      return true;
    })
    .map((rel) => {
      const version =
        normalizeVersionTag(rel.tag_name) ?? normalizeVersionTag(rel.name ?? undefined);
      if (!version) return null;
      const apk = selectBestApkAsset(rel.assets, options?.supportedAbis, rel.body);
      if (!apk) return null;
      const { directive, cleanChangelog } = parseReleaseDirective(rel.body);
      return {
        raw: rel,
        version,
        apk,
        directive,
        cleanChangelog,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => compareSemver(b.version, a.version));

  if (validCandidates.length === 0) {
    return {
      hasUpdate: false,
      currentVersion: normalizedCurrent,
      latestVersion: null,
      update: null,
    };
  }

  const latest = validCandidates[0];
  if (compareSemver(latest.version, normalizedCurrent) <= 0) {
    return {
      hasUpdate: false,
      currentVersion: normalizedCurrent,
      latestVersion: latest.version,
      update: null,
    };
  }

  // Evaluasi apakah pembaruan ini bersifat Wajib (Force Update)
  let isForceUpdate = false;
  let forceReason: ForceUpdateReason | null = null;
  let effectiveMinVersion: string | null = latest.directive.minSupportedVersion;

  const serverMin = normalizeVersionTag(options?.serverMinSupportedVersion);
  if (serverMin && (!effectiveMinVersion || compareSemver(serverMin, effectiveMinVersion) > 0)) {
    effectiveMinVersion = serverMin;
  }

  // Periksa seluruh rilis yang lebih baru dari currentVersion (termasuk versi yang dilompati)
  const newerReleases = validCandidates.filter(
    (c) => compareSemver(c.version, normalizedCurrent) > 0
  );

  for (const rel of newerReleases) {
    if (
      rel.directive.minSupportedVersion &&
      (!effectiveMinVersion ||
        compareSemver(rel.directive.minSupportedVersion, effectiveMinVersion) > 0)
    ) {
      effectiveMinVersion = rel.directive.minSupportedVersion;
    }
  }

  if (latest.directive.forceUpdate) {
    isForceUpdate = true;
    forceReason = 'release_flag';
  } else if (effectiveMinVersion && compareSemver(normalizedCurrent, effectiveMinVersion) < 0) {
    isForceUpdate = true;
    forceReason = 'min_version';
  } else if (newerReleases.some((r) => r.version !== latest.version && r.directive.forceUpdate)) {
    isForceUpdate = true;
    forceReason = 'skipped_mandatory_release';
  }

  const releaseTitle =
    typeof latest.raw.name === 'string' && latest.raw.name.trim()
      ? latest.raw.name.trim()
      : `Rilis v${latest.version}`;

  return {
    hasUpdate: true,
    currentVersion: normalizedCurrent,
    latestVersion: latest.version,
    update: {
      currentVersion: normalizedCurrent,
      latestVersion: latest.version,
      releaseTag: latest.raw.tag_name,
      releaseTitle,
      publishedAt: latest.raw.published_at ?? latest.raw.created_at ?? null,
      htmlUrl: latest.raw.html_url ?? null,
      changelog: latest.cleanChangelog,
      isForceUpdate,
      forceReason,
      minSupportedVersion: effectiveMinVersion,
      apk: latest.apk,
    },
  };
}

export function formatFileSizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Ukuran tidak diketahui';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function buildCachedApkFilename(version: string, abi?: string | null): string {
  const safeVersion = version.trim().replace(/[^0-9A-Za-z._-]/g, '_');
  const safeAbi = abi ? `-${abi.replace(/[^0-9A-Za-z._-]/g, '_')}` : '';
  return `ud-sahabat-gudang-v${safeVersion}${safeAbi}.apk`;
}

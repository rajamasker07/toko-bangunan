import { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import { env } from '../config/env.js';
import { AppHttpError, sendErrorResponse } from '../utils/errors.js';

interface CachedReleasesState {
  repo: string;
  etag: string | null;
  fetchedAtMs: number;
  releases: any[];
}

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 menit in-memory cache
const GITHUB_TIMEOUT_MS = 12_000;

let cachedState: CachedReleasesState | null = null;

function validateRepoSlug(repo: string): string {
  const trimmed = repo.trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    throw new AppHttpError(
      500,
      'Konfigurasi GITHUB_RELEASE_REPO tidak valid (harus format owner/repo).',
      'INVALID_GITHUB_REPO_CONFIG'
    );
  }
  return trimmed;
}

function buildGitHubHeaders(accept: string, etag?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    'User-Agent': 'TokoBangunan-AppUpdaterProxy/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (env.githubReleases.token) {
    headers.Authorization = `Bearer ${env.githubReleases.token}`;
  }
  if (etag) {
    headers['If-None-Match'] = etag;
  }
  return headers;
}

async function fetchGitHubReleasesCached(forceRefresh = false): Promise<any[]> {
  const repo = validateRepoSlug(env.githubReleases.repo);
  const now = Date.now();

  if (
    !forceRefresh &&
    cachedState &&
    cachedState.repo === repo &&
    now - cachedState.fetchedAtMs < CACHE_TTL_MS
  ) {
    return cachedState.releases;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GITHUB_TIMEOUT_MS);

  try {
    const etagToUse =
      !forceRefresh && cachedState?.repo === repo ? cachedState.etag : null;
    const url = `https://api.github.com/repos/${repo}/releases?per_page=10`;
    const ghRes = await fetch(url, {
      method: 'GET',
      headers: buildGitHubHeaders('application/vnd.github+json', etagToUse),
      signal: controller.signal,
    });

    if (ghRes.status === 304 && cachedState && cachedState.repo === repo) {
      cachedState.fetchedAtMs = now;
      return cachedState.releases;
    }

    if (!ghRes.ok) {
      throw new AppHttpError(
        ghRes.status === 404 ? 404 : 502,
        ghRes.status === 404
          ? 'Repositori atau rilis GitHub tidak ditemukan (jika repo privat, set GITHUB_RELEASE_TOKEN di server).'
          : `GitHub API mengembalikan HTTP ${ghRes.status}.`,
        'GITHUB_RELEASE_FETCH_FAILED'
      );
    }

    const parsed = await ghRes.json();
    if (!Array.isArray(parsed)) {
      throw new AppHttpError(
        502,
        'Respons daftar rilis dari GitHub tidak berformat array.',
        'GITHUB_RELEASE_INVALID_PAYLOAD'
      );
    }

    cachedState = {
      repo,
      etag: ghRes.headers.get('etag'),
      fetchedAtMs: now,
      releases: parsed,
    };

    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

export class AppUpdateController {
  /**
   * GET /api/app-update/releases
   * Proxy ringan daftar rilis GitHub (mendukung repo privat via GITHUB_RELEASE_TOKEN & caching 5 menit).
   */
  static async listReleases(req: Request, res: Response) {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const releases = await fetchGitHubReleasesCached(forceRefresh);

      res.json({
        success: true,
        data: {
          repo: env.githubReleases.repo,
          privateProxy: Boolean(env.githubReleases.token),
          minSupportedMobileVersion: env.githubReleases.minSupportedMobileVersion,
          releases,
        },
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  /**
   * GET /api/app-update/assets/:assetId
   * Streaming unduhan berkas .apk dari GitHub Releases untuk repositori privat
   * tanpa mengekspos GITHUB_RELEASE_TOKEN ke perangkat klien.
   */
  static async downloadAsset(req: Request, res: Response) {
    try {
      const rawId = String(req.params.assetId ?? '').trim();
      if (!/^\d+$/.test(rawId)) {
        throw new AppHttpError(400, 'ID aset rilis tidak valid.', 'INVALID_ASSET_ID');
      }
      const assetId = Number(rawId);

      // Verifikasi bahwa assetId benar-benar milik file .apk pada rilis resmi repo ini (cegah open-proxy)
      let releases = await fetchGitHubReleasesCached(false);
      let matchedAsset = releases
        .flatMap((r) => (Array.isArray(r?.assets) ? r.assets : []))
        .find((a) => Number(a?.id) === assetId);

      if (!matchedAsset) {
        releases = await fetchGitHubReleasesCached(true);
        matchedAsset = releases
          .flatMap((r) => (Array.isArray(r?.assets) ? r.assets : []))
          .find((a) => Number(a?.id) === assetId);
      }

      if (
        !matchedAsset ||
        typeof matchedAsset.name !== 'string' ||
        !matchedAsset.name.toLowerCase().endsWith('.apk')
      ) {
        throw new AppHttpError(
          404,
          'Berkas APK rilis tidak ditemukan pada repositori resmi.',
          'APK_ASSET_NOT_FOUND'
        );
      }

      // Jika tidak memakai token repo privat, cukup redirect ke CDN publik GitHub
      if (!env.githubReleases.token && typeof matchedAsset.browser_download_url === 'string') {
        res.redirect(302, matchedAsset.browser_download_url);
        return;
      }

      const repo = validateRepoSlug(env.githubReleases.repo);
      const assetApiUrl = `https://api.github.com/repos/${repo}/releases/assets/${assetId}`;
      const upstream = await fetch(assetApiUrl, {
        method: 'GET',
        headers: buildGitHubHeaders('application/octet-stream'),
        redirect: 'follow',
      });

      if (!upstream.ok || !upstream.body) {
        throw new AppHttpError(
          502,
          `Gagal mengunduh berkas APK dari GitHub (HTTP ${upstream.status}).`,
          'APK_DOWNLOAD_UPSTREAM_FAILED'
        );
      }

      const safeFilename = matchedAsset.name.replace(/[^0-9A-Za-z._-]/g, '_');
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const contentLength = upstream.headers.get('content-length');
      if (contentLength) {
        res.setHeader('Content-Length', contentLength);
      } else if (Number.isFinite(matchedAsset.size) && matchedAsset.size > 0) {
        res.setHeader('Content-Length', String(matchedAsset.size));
      }

      const nodeStream = Readable.fromWeb(upstream.body as any);
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          res.destroy();
        }
      });
      nodeStream.pipe(res);
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

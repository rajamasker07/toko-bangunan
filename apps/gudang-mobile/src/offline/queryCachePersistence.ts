/**
 * Persistensi cache `@tanstack/react-query` menggunakan `react-native-mmkv` (dengan fallback aman)
 * serta integrasi `onlineManager` dengan `@react-native-community/netinfo` (Issue #20).
 */

import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { getNamedKVStore } from '../storage/preferences';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 jam
const MAX_SERIALIZED_CACHE_BYTES = 2 * 1024 * 1024; // 2 MB batas aman MMKV/localStorage

const PERSISTABLE_QUERY_PREFIXES = new Set([
  'dashboard-summary',
  'reservation-alerts',
  'goods-receipts-summary',
  'stock-opnames-summary',
  'warehouse-locations-summary',
  'categories-tree',
  'brands-list',
  'stock-opnames-list',
  'stock-opname-detail',
  'warehouse-locations-list',
  'reservations-list',
  'reservation-code',
  'variant-detail',
]);

interface PersistedQueryEntry {
  queryKey: readonly unknown[];
  data: unknown;
  dataUpdatedAt: number;
}

interface PersistedQuerySnapshot {
  version: 1;
  savedAt: number;
  entries: PersistedQueryEntry[];
}

function getCacheStore() {
  return getNamedKVStore('udsahabat-gudang-query-cache').store;
}

function buildCacheKey(namespace: string): string {
  return `rq_snapshot_v1:${namespace}`;
}

export function configureTanStackOnlineManager(): () => void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const NetInfoModule = require('@react-native-community/netinfo');
    const NetInfo = NetInfoModule?.default ?? NetInfoModule;
    if (typeof NetInfo?.addEventListener === 'function') {
      const unsubscribe = NetInfo.addEventListener((state: any) => {
        const isOnline =
          state.isConnected !== false && state.isInternetReachable !== false;
        onlineManager.setOnline(Boolean(isOnline));
      });
      return () => {
        try {
          unsubscribe();
        } catch {
          // ignore
        }
      };
    }
  } catch {
    // Non-native / Node test
  }
  return () => {};
}

export function hydrateQueryClientFromCache(
  queryClient: QueryClient,
  namespace: string
): number {
  if (!namespace) return 0;
  try {
    const raw = getCacheStore().getString(buildCacheKey(namespace));
    if (!raw) return 0;

    const parsed = JSON.parse(raw) as PersistedQuerySnapshot;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
      return 0;
    }

    const now = Date.now();
    if (now - parsed.savedAt > CACHE_TTL_MS) {
      getCacheStore().delete(buildCacheKey(namespace));
      return 0;
    }

    let restored = 0;
    for (const entry of parsed.entries) {
      if (!Array.isArray(entry.queryKey) || entry.queryKey.length === 0) continue;
      if (now - entry.dataUpdatedAt > CACHE_TTL_MS) continue;
      const existing = queryClient.getQueryData(entry.queryKey);
      if (existing === undefined && entry.data !== undefined) {
        queryClient.setQueryData(entry.queryKey, entry.data, {
          updatedAt: entry.dataUpdatedAt,
        });
        restored += 1;
      }
    }
    return restored;
  } catch {
    return 0;
  }
}

export function persistQueryClientToCache(
  queryClient: QueryClient,
  namespace: string
): number {
  if (!namespace) return 0;
  try {
    const now = Date.now();
    const allQueries = queryClient.getQueryCache().getAll();
    const entries: PersistedQueryEntry[] = [];

    for (const q of allQueries) {
      const firstKey = Array.isArray(q.queryKey) ? String(q.queryKey[0] ?? '') : '';
      if (!PERSISTABLE_QUERY_PREFIXES.has(firstKey)) continue;
      if (q.state.status !== 'success' || q.state.data === undefined) continue;
      if (now - q.state.dataUpdatedAt > CACHE_TTL_MS) continue;

      entries.push({
        queryKey: q.queryKey,
        data: q.state.data,
        dataUpdatedAt: q.state.dataUpdatedAt,
      });
    }

    const snapshot: PersistedQuerySnapshot = {
      version: 1,
      savedAt: now,
      entries,
    };

    const serialized = JSON.stringify(snapshot);
    if (serialized.length > MAX_SERIALIZED_CACHE_BYTES) {
      // Pangkas entri detail terlama jika melewati batas 2MB
      const trimmed = entries
        .sort((a, b) => b.dataUpdatedAt - a.dataUpdatedAt)
        .slice(0, Math.max(10, Math.floor(entries.length * 0.6)));
      getCacheStore().set(
        buildCacheKey(namespace),
        JSON.stringify({ version: 1, savedAt: now, entries: trimmed })
      );
      return trimmed.length;
    }

    getCacheStore().set(buildCacheKey(namespace), serialized);
    return entries.length;
  } catch {
    return 0;
  }
}

export function clearPersistedQueryCache(namespace: string): void {
  if (!namespace) return;
  try {
    getCacheStore().delete(buildCacheKey(namespace));
  } catch {
    // ignore
  }
}

export function subscribeQueryClientPersistence(
  queryClient: QueryClient,
  namespace: string,
  debounceMs = 1500
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event?.type !== 'updated') return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      persistQueryClientToCache(queryClient, namespace);
    }, debounceMs);
  });

  return () => {
    if (timer) clearTimeout(timer);
    unsubscribe();
  };
}

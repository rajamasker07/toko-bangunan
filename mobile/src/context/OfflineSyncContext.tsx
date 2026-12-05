import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from './AuthContext';
import { getServerOrigin } from '../services/apiClient';
import { catalogRepository } from '../offline/catalogRepository';
import {
  createSyncEngine,
  type DeltaSyncSummary,
  type FlushOutboxSummary,
} from '../offline/syncEngine';
import {
  clearPersistedQueryCache,
  configureTanStackOnlineManager,
  hydrateQueryClientFromCache,
  subscribeQueryClientPersistence,
} from '../offline/queryCachePersistence';
import type {
  AdjustStockRequest,
  ConflictResolutionStrategy,
  CreateGoodsIssueRequest,
  OfflineMirrorStats,
  OutboxLocalMediaAttachment,
  PickupReservationRequest,
  RecordOpnameItemCountRequest,
  StockOpnameConflictDetails,
  SubmitStockOpnameRequest,
  SyncOutboxItem,
} from '../types';

interface OfflineSyncContextValue {
  isOffline: boolean;
  connectionType: string;
  isSyncing: boolean;
  isCatalogSyncing: boolean;
  outboxItems: SyncOutboxItem[];
  pendingCount: number;
  conflictCount: number;
  failedCount: number;
  syncedCount: number;
  mirrorStats: OfflineMirrorStats;
  lastFlushSummary: FlushOutboxSummary | null;
  lastCatalogError: string | null;

  refreshLocalState: () => Promise<void>;
  syncNow: (options?: { forceFullCatalog?: boolean }) => Promise<{
    flush: FlushOutboxSummary | null;
    catalog: DeltaSyncSummary | null;
  }>;
  syncCatalog: (forceFull?: boolean) => Promise<DeltaSyncSummary | null>;

  enqueueStockAdjust: (input: {
    payload: AdjustStockRequest;
    idempotencyKey: string;
    entityLabel: string;
    summaryText: string;
    localSnapshot: {
      current_stock: number;
      reserved_stock: number;
      base_unit_name: string;
      product_name: string;
      variant_name: string;
      sku: string;
    };
    conflict?: StockOpnameConflictDetails | null;
    lastError?: string | null;
    lastErrorCode?: string | null;
  }) => Promise<SyncOutboxItem>;

  enqueueOpnameRecordItem: (input: {
    sessionId: string;
    sessionCode: string;
    variantId: string;
    payload: RecordOpnameItemCountRequest;
    entityLabel: string;
    summaryText: string;
    localSnapshot: {
      current_stock?: number;
      reserved_stock?: number;
      base_unit_name?: string;
      product_name?: string;
      variant_name?: string;
      sku?: string;
      session_id: string;
      session_code: string;
    };
    conflict?: StockOpnameConflictDetails | null;
    lastError?: string | null;
    lastErrorCode?: string | null;
  }) => Promise<SyncOutboxItem>;

  enqueueOpnameSubmit: (input: {
    sessionId: string;
    sessionCode: string;
    payload: SubmitStockOpnameRequest;
    idempotencyKey: string;
    entityLabel: string;
    summaryText: string;
    conflict?: StockOpnameConflictDetails | null;
    lastError?: string | null;
    lastErrorCode?: string | null;
  }) => Promise<SyncOutboxItem>;

  enqueueReservationPickup: (input: {
    reservationId: string;
    reservationCode: string;
    payload: PickupReservationRequest;
    idempotencyKey: string;
    entityLabel: string;
    summaryText: string;
    pendingMedia?: {
      photo?: OutboxLocalMediaAttachment | null;
      signature?: OutboxLocalMediaAttachment | null;
    };
  }) => Promise<SyncOutboxItem>;

  enqueueGoodsIssueCreate: (input: {
    payload: CreateGoodsIssueRequest;
    idempotencyKey: string;
    entityLabel: string;
    summaryText: string;
    pendingMedia?: {
      photo?: OutboxLocalMediaAttachment | null;
      signature?: OutboxLocalMediaAttachment | null;
    };
  }) => Promise<SyncOutboxItem>;

  resolveConflict: (
    outboxId: string,
    strategy: ConflictResolutionStrategy,
    options?: { customAmount?: number }
  ) => Promise<{ resolved: boolean; flushSummary?: FlushOutboxSummary }>;
  retryFailedItem: (outboxId: string) => Promise<void>;
  discardOutboxItem: (outboxId: string) => Promise<void>;
}

const DEFAULT_MIRROR_STATS: OfflineMirrorStats = {
  storageEngine: catalogRepository.getDb().engine,
  productCount: 0,
  variantCount: 0,
  lastSyncAt: null,
  lastSyncError: null,
  serverOrigin: null,
};

const OfflineSyncContext = createContext<OfflineSyncContextValue | undefined>(undefined);

const AUTO_DELTA_SYNC_INTERVAL_MS = 5 * 60_000; // 5 menit saat foreground & online

export const OfflineSyncProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isAuthenticated, can } = useAuth();
  const queryClient = useQueryClient();

  const [isOffline, setIsOffline] = useState(false);
  const [connectionType, setConnectionType] = useState<string>('unknown');
  const [isSyncing, setIsSyncing] = useState(false);
  const [isCatalogSyncing, setIsCatalogSyncing] = useState(false);
  const [outboxItems, setOutboxItems] = useState<SyncOutboxItem[]>([]);
  const [mirrorStats, setMirrorStats] = useState<OfflineMirrorStats>(DEFAULT_MIRROR_STATS);
  const [lastFlushSummary, setLastFlushSummary] = useState<FlushOutboxSummary | null>(null);
  const [lastCatalogError, setLastCatalogError] = useState<string | null>(null);

  const isOfflineRef = useRef(isOffline);
  isOfflineRef.current = isOffline;
  const prevOfflineRef = useRef<boolean | null>(null);
  const lastNamespaceRef = useRef<string | null>(null);

  const canViewBuyPrice = can('products:view_buy_price');
  const canReadProducts = can('products:read');

  const refreshLocalStateRef = useRef<() => Promise<void>>(async () => {});

  const engine = useMemo(
    () =>
      createSyncEngine({
        onChange: () => {
          void refreshLocalStateRef.current();
        },
      }),
    []
  );

  const refreshLocalState = useCallback(async () => {
    try {
      const [items, stats] = await Promise.all([
        engine.listOutbox(),
        catalogRepository.getStats(),
      ]);
      setOutboxItems(items);
      setMirrorStats(stats);
      setLastCatalogError(stats.lastSyncError);
    } catch {
      // Abaikan error sementara saat startup
    }
  }, [engine]);

  refreshLocalStateRef.current = refreshLocalState;

  const invalidateAfterSync = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['catalog-products'] }),
      queryClient.invalidateQueries({ queryKey: ['variant-detail'] }),
      queryClient.invalidateQueries({ queryKey: ['variant-movements'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
      queryClient.invalidateQueries({ queryKey: ['stock-opnames-list'] }),
      queryClient.invalidateQueries({ queryKey: ['stock-opname-detail'] }),
      queryClient.invalidateQueries({ queryKey: ['stock-opnames-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['reservations-list'] }),
      queryClient.invalidateQueries({ queryKey: ['reservation-code'] }),
      queryClient.invalidateQueries({ queryKey: ['reservation-alerts'] }),
      queryClient.invalidateQueries({ queryKey: ['goods-issues-list'] }),
      queryClient.invalidateQueries({ queryKey: ['goods-issues-summary'] }),
    ]);
  }, [queryClient]);

  const syncCatalog = useCallback(
    async (forceFull = false): Promise<DeltaSyncSummary | null> => {
      if (!isAuthenticated || !canReadProducts || isOfflineRef.current) {
        return null;
      }
      setIsCatalogSyncing(true);
      setLastCatalogError(null);
      try {
        const result = await engine.runCatalogDeltaSync({
          serverOrigin: getServerOrigin(),
          canViewBuyPrice,
          forceFull,
        });
        await refreshLocalState();
        // Perbarui cache kategori/merek jika ikut ditarik
        const [cats, brands] = await Promise.all([
          catalogRepository.getCachedCategories(),
          catalogRepository.getCachedBrands(),
        ]);
        if (cats.length > 0) {
          queryClient.setQueryData(['categories-tree'], cats);
        }
        if (brands.length > 0) {
          queryClient.setQueryData(['brands-list'], brands);
        }
        return result;
      } catch (err: any) {
        const msg = err?.message || 'Gagal sinkronisasi delta katalog.';
        setLastCatalogError(msg);
        await refreshLocalState();
        return null;
      } finally {
        setIsCatalogSyncing(false);
      }
    },
    [isAuthenticated, canReadProducts, engine, canViewBuyPrice, refreshLocalState, queryClient]
  );

  const syncNow = useCallback(
    async (options?: { forceFullCatalog?: boolean }) => {
      if (!isAuthenticated || isOfflineRef.current) {
        return { flush: null, catalog: null };
      }

      setIsSyncing(true);
      let flush: FlushOutboxSummary | null = null;
      let catalog: DeltaSyncSummary | null = null;
      try {
        flush = await engine.flushOutbox({ ignoreBackoff: true });
        setLastFlushSummary(flush);
        if (flush.synced > 0) {
          await invalidateAfterSync();
        }
        if (!flush.stoppedOnNetworkError && canReadProducts) {
          catalog = await syncCatalog(Boolean(options?.forceFullCatalog));
        }
        await refreshLocalState();
      } finally {
        setIsSyncing(false);
      }
      return { flush, catalog };
    },
    [isAuthenticated, engine, invalidateAfterSync, canReadProducts, syncCatalog, refreshLocalState]
  );

  // 1. Hubungkan NetInfo ke state reaktif & TanStack Query onlineManager
  useEffect(() => {
    const unsubOnlineManager = configureTanStackOnlineManager();
    const unsubscribe = NetInfo.addEventListener((state) => {
      const offline = state.isConnected === false || state.isInternetReachable === false;
      setConnectionType(state.type || 'unknown');
      setIsOffline(Boolean(offline));

      const wasOffline = prevOfflineRef.current;
      prevOfflineRef.current = Boolean(offline);

      // Reconnect otomatis: flush outbox FIFO dulu, lalu delta sync katalog!
      if (wasOffline === true && !offline && isAuthenticated) {
        void syncNow();
      }
    });

    return () => {
      unsubscribe();
      unsubOnlineManager();
    };
  }, [isAuthenticated, syncNow]);

  // 2. Hydrate & persist cache TanStack Query per userId + serverOrigin (MMKV)
  useEffect(() => {
    if (!isAuthenticated || !user?.id) {
      if (lastNamespaceRef.current) {
        clearPersistedQueryCache(lastNamespaceRef.current);
        lastNamespaceRef.current = null;
      }
      return;
    }

    const ns = `${user.id}@${getServerOrigin()}`;
    lastNamespaceRef.current = ns;
    hydrateQueryClientFromCache(queryClient, ns);
    const unsubPersist = subscribeQueryClientPersistence(queryClient, ns);

    void (async () => {
      await catalogRepository.ensureMirrorContext({
        serverOrigin: getServerOrigin(),
        canViewBuyPrice,
      });
      await refreshLocalState();
      if (!isOfflineRef.current) {
        await syncNow();
      }
    })();

    return () => {
      unsubPersist();
    };
  }, [isAuthenticated, user?.id, canViewBuyPrice, queryClient, refreshLocalState, syncNow]);

  // 3. Delta sync berkala saat aplikasi aktif & online
  useEffect(() => {
    if (!isAuthenticated) return;
    const interval = setInterval(() => {
      if (!isOfflineRef.current && AppState.currentState === 'active') {
        void syncNow();
      }
    }, AUTO_DELTA_SYNC_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [isAuthenticated, syncNow]);

  const enqueueStockAdjust = useCallback<OfflineSyncContextValue['enqueueStockAdjust']>(
    async (input) => {
      const item = await engine.enqueueStockAdjust(input);
      await refreshLocalState();
      await queryClient.invalidateQueries({ queryKey: ['variant-detail', input.payload.variant_id] });
      await queryClient.invalidateQueries({ queryKey: ['catalog-products'] });
      return item;
    },
    [engine, refreshLocalState, queryClient]
  );

  const enqueueOpnameRecordItem = useCallback<OfflineSyncContextValue['enqueueOpnameRecordItem']>(
    async (input) => {
      const item = await engine.enqueueOpnameRecordItem(input);
      await refreshLocalState();
      return item;
    },
    [engine, refreshLocalState]
  );

  const enqueueOpnameSubmit = useCallback<OfflineSyncContextValue['enqueueOpnameSubmit']>(
    async (input) => {
      const item = await engine.enqueueOpnameSubmit(input);
      await refreshLocalState();
      return item;
    },
    [engine, refreshLocalState]
  );

  const enqueueReservationPickup = useCallback<OfflineSyncContextValue['enqueueReservationPickup']>(
    async (input) => {
      const item = await engine.enqueueReservationPickup(input);
      await refreshLocalState();
      return item;
    },
    [engine, refreshLocalState]
  );

  const enqueueGoodsIssueCreate = useCallback<OfflineSyncContextValue['enqueueGoodsIssueCreate']>(
    async (input) => {
      const item = await engine.enqueueGoodsIssueCreate(input);
      await refreshLocalState();
      await queryClient.invalidateQueries({ queryKey: ['variant-detail'] });
      await queryClient.invalidateQueries({ queryKey: ['catalog-products'] });
      return item;
    },
    [engine, refreshLocalState, queryClient]
  );

  const resolveConflict = useCallback<OfflineSyncContextValue['resolveConflict']>(
    async (outboxId, strategy, options) => {
      const res = await engine.resolveConflict(outboxId, strategy, {
        customAmount: options?.customAmount,
        flushIfOnline: !isOfflineRef.current,
      });
      await refreshLocalState();
      if (res.flushSummary?.synced || strategy === 'KEEP_SERVER') {
        await invalidateAfterSync();
      }
      return res;
    },
    [engine, refreshLocalState, invalidateAfterSync]
  );

  const retryFailedItem = useCallback(
    async (outboxId: string) => {
      await engine.retryFailedItem(outboxId);
      await refreshLocalState();
      if (!isOfflineRef.current) {
        await syncNow();
      }
    },
    [engine, refreshLocalState, syncNow]
  );

  const discardOutboxItem = useCallback(
    async (outboxId: string) => {
      await engine.discardOutboxItem(outboxId);
      await refreshLocalState();
      await invalidateAfterSync();
    },
    [engine, refreshLocalState, invalidateAfterSync]
  );

  const counts = useMemo(() => {
    let pending = 0;
    let conflict = 0;
    let failed = 0;
    let synced = 0;
    for (const it of outboxItems) {
      if (it.status === 'PENDING' || it.status === 'SYNCING') pending += 1;
      else if (it.status === 'CONFLICT') conflict += 1;
      else if (it.status === 'FAILED') failed += 1;
      else if (it.status === 'SYNCED') synced += 1;
    }
    return { pending, conflict, failed, synced };
  }, [outboxItems]);

  const value = useMemo<OfflineSyncContextValue>(
    () => ({
      isOffline,
      connectionType,
      isSyncing,
      isCatalogSyncing,
      outboxItems,
      pendingCount: counts.pending,
      conflictCount: counts.conflict,
      failedCount: counts.failed,
      syncedCount: counts.synced,
      mirrorStats,
      lastFlushSummary,
      lastCatalogError,
      refreshLocalState,
      syncNow,
      syncCatalog,
      enqueueStockAdjust,
      enqueueOpnameRecordItem,
      enqueueOpnameSubmit,
      enqueueReservationPickup,
      enqueueGoodsIssueCreate,
      resolveConflict,
      retryFailedItem,
      discardOutboxItem,
    }),
    [
      isOffline,
      connectionType,
      isSyncing,
      isCatalogSyncing,
      outboxItems,
      counts,
      mirrorStats,
      lastFlushSummary,
      lastCatalogError,
      refreshLocalState,
      syncNow,
      syncCatalog,
      enqueueStockAdjust,
      enqueueOpnameRecordItem,
      enqueueOpnameSubmit,
      enqueueReservationPickup,
      enqueueGoodsIssueCreate,
      resolveConflict,
      retryFailedItem,
      discardOutboxItem,
    ]
  );

  return <OfflineSyncContext.Provider value={value}>{children}</OfflineSyncContext.Provider>;
};

export function useOfflineSync(): OfflineSyncContextValue {
  const ctx = useContext(OfflineSyncContext);
  if (!ctx) {
    throw new Error('useOfflineSync harus dipanggil di dalam <OfflineSyncProvider>');
  }
  return ctx;
}

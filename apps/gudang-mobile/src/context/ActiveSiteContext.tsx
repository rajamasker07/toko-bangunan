import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from './AuthContext';
import { mobileApi } from '../services/apiClient';
import { preferencesStore } from '../storage/preferences';
import { sortWarehouseFirstSites } from '../utils/siteStock';
import type { StorageSite } from '../types';

function readCachedSites(): StorageSite[] {
  try {
    const raw = preferencesStore.getCachedSitesJson();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return sortWarehouseFirstSites(parsed.filter((s) => s?.id && s?.is_active !== false));
    }
    return [];
  } catch {
    return [];
  }
}

function writeCachedSites(sites: StorageSite[]): void {
  try {
    preferencesStore.setCachedSitesJson(JSON.stringify(sites));
  } catch {
    // ignore storage errors
  }
}

interface ActiveSiteContextValue {
  sites: StorageSite[];
  activeSiteId: string | null;
  activeSite: StorageSite | null;
  loadingSites: boolean;
  pickerVisible: boolean;
  pickerRequired: boolean;
  openSitePicker: () => void;
  closeSitePicker: () => void;
  selectActiveSite: (siteId: string) => void;
  refreshSites: () => Promise<void>;
}

const ActiveSiteContext = createContext<ActiveSiteContextValue | undefined>(undefined);

export const ActiveSiteProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isHydrating, user } = useAuth();
  const queryClient = useQueryClient();

  const [sites, setSites] = useState<StorageSite[]>(() => readCachedSites());
  const [activeSiteId, setActiveSiteId] = useState<string | null>(() =>
    preferencesStore.getActiveSiteId()
  );
  const [loadingSites, setLoadingSites] = useState(false);
  const [pickerVisible, setPickerVisible] = useState(false);

  const activeSiteIdRef = useRef<string | null>(activeSiteId);
  activeSiteIdRef.current = activeSiteId;

  const applyResolvedSites = useCallback((rawList: StorageSite[]) => {
    const activeOnly = sortWarehouseFirstSites(
      rawList.filter((s) => s?.id && s.is_active !== false)
    );
    setSites(activeOnly);
    writeCachedSites(activeOnly);

    if (activeOnly.length === 0) return;

    const currentId = activeSiteIdRef.current;
    const stillValid = currentId && activeOnly.some((s) => s.id === currentId);
    if (stillValid) return;

    if (activeOnly.length === 1) {
      const sole = activeOnly[0].id;
      setActiveSiteId(sole);
      preferencesStore.setActiveSiteId(sole);
      setPickerVisible(false);
      return;
    }

    // Beberapa lokasi tersedia namun staf belum memilih lokasi tugas (atau lokasi lama nonaktif):
    // buka modal pemilih lokasi otomatis saat masuk Beranda agar mutasi tepat sasaran.
    setActiveSiteId(null);
    preferencesStore.setActiveSiteId(null);
    setPickerVisible(true);
  }, []);

  const refreshSites = useCallback(async () => {
    if (!isAuthenticated) return;
    setLoadingSites(true);
    try {
      const list = await mobileApi.getSites({ isActive: true });
      if (Array.isArray(list)) {
        applyResolvedSites(list);
      }
    } catch {
      // Offline fallback: gunakan daftar lokasi tersimpan di MMKV
      const cached = readCachedSites();
      if (cached.length > 0) {
        applyResolvedSites(cached);
      }
    } finally {
      setLoadingSites(false);
    }
  }, [isAuthenticated, applyResolvedSites]);

  useEffect(() => {
    if (isHydrating) return;
    if (!isAuthenticated) {
      setPickerVisible(false);
      return;
    }
    void refreshSites();
  }, [isAuthenticated, isHydrating, user?.id, refreshSites]);

  const selectActiveSite = useCallback(
    (siteId: string) => {
      const clean = siteId.trim();
      if (!clean) return;
      const changed = clean !== activeSiteIdRef.current;
      setActiveSiteId(clean);
      preferencesStore.setActiveSiteId(clean);
      setPickerVisible(false);
      if (changed) {
        void queryClient.invalidateQueries();
      }
    },
    [queryClient]
  );

  const openSitePicker = useCallback(() => {
    setPickerVisible(true);
    if (isAuthenticated) {
      void refreshSites();
    }
  }, [isAuthenticated, refreshSites]);

  const pickerRequired = sites.length > 1 && !activeSiteId;

  const closeSitePicker = useCallback(() => {
    if (pickerRequired) return;
    setPickerVisible(false);
  }, [pickerRequired]);

  const activeSite = useMemo(() => {
    if (!activeSiteId) return null;
    return sites.find((s) => s.id === activeSiteId) ?? null;
  }, [sites, activeSiteId]);

  const value = useMemo<ActiveSiteContextValue>(
    () => ({
      sites,
      activeSiteId,
      activeSite,
      loadingSites,
      pickerVisible,
      pickerRequired,
      openSitePicker,
      closeSitePicker,
      selectActiveSite,
      refreshSites,
    }),
    [
      sites,
      activeSiteId,
      activeSite,
      loadingSites,
      pickerVisible,
      pickerRequired,
      openSitePicker,
      closeSitePicker,
      selectActiveSite,
      refreshSites,
    ]
  );

  return <ActiveSiteContext.Provider value={value}>{children}</ActiveSiteContext.Provider>;
};

export function useActiveSite(): ActiveSiteContextValue {
  const ctx = useContext(ActiveSiteContext);
  if (!ctx) {
    throw new Error('useActiveSite harus dipakai di dalam ActiveSiteProvider');
  }
  return ctx;
}

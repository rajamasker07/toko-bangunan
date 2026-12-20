import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import {
  DEFAULT_FEATURE_FLAGS,
  type FeatureFlag,
  type FeatureFlagKey,
} from '@sahabat/shared/feature-flags';
import { kasirApi } from '../services/apiClient';
import { useAuth } from './AuthContext';

export const DEFAULT_MAINTENANCE_MESSAGE =
  'Fitur sedang dinonaktifkan sementara untuk pemeliharaan.';

type FlagStateMap = Record<FeatureFlagKey, { enabled: boolean; message: string | null }>;

function createDefaultFlagMap(): FlagStateMap {
  return {
    'kasir.transaction': {
      enabled: DEFAULT_FEATURE_FLAGS['kasir.transaction'],
      message: null,
    },
    'gudang.warehouse_transfer': {
      enabled: DEFAULT_FEATURE_FLAGS['gudang.warehouse_transfer'],
      message: null,
    },
  };
}

function mergeFeatureFlags(prev: FlagStateMap, list: FeatureFlag[]): FlagStateMap {
  const next: FlagStateMap = { ...prev };
  for (const item of list) {
    if (item && item.key in next) {
      next[item.key] = {
        enabled: Boolean(item.enabled),
        message: item.message?.trim() ? item.message.trim() : null,
      };
    }
  }
  return next;
}

interface FeatureFlagContextValue {
  flags: FlagStateMap;
  isLoading: boolean;
  isEnabled: (key: FeatureFlagKey) => boolean;
  getMessage: (key: FeatureFlagKey) => string;
  refresh: () => Promise<void>;
  markDisabled: (key: FeatureFlagKey, message?: string | null) => void;
}

const FeatureFlagContext = createContext<FeatureFlagContextValue | null>(null);

export const FeatureFlagProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { isAuthenticated, user } = useAuth();
  const [flags, setFlags] = useState<FlagStateMap>(() => createDefaultFlagMap());
  const [isLoading, setIsLoading] = useState(false);
  const appStateRef = useRef<string>(AppState.currentState || 'active');

  const refresh = useCallback(async () => {
    if (!isAuthenticated) return;
    setIsLoading(true);
    try {
      const list = await kasirApi.getFeatureFlags();
      if (Array.isArray(list)) {
        setFlags((prev) => mergeFeatureFlags(prev, list));
      }
    } catch {
      // Pertahankan state terakhir / default aman (enabled: true) saat offline atau timeout.
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated]);

  // Fetch saat app dibuka dengan sesi aktif, login baru, atau ganti staf PIN.
  useEffect(() => {
    if (!isAuthenticated) {
      setFlags(createDefaultFlagMap());
      return;
    }
    void refresh();
  }, [isAuthenticated, user?.id, refresh]);

  // Refetch saat aplikasi kembali dari background (resume).
  useEffect(() => {
    if (!isAuthenticated) return;
    const subscription = AppState.addEventListener('change', (nextState) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;
      if (prevState.match(/inactive|background/) && nextState === 'active') {
        void refresh();
      }
    });
    return () => {
      subscription.remove();
    };
  }, [isAuthenticated, refresh]);

  const isEnabled = useCallback(
    (key: FeatureFlagKey) => flags[key]?.enabled ?? DEFAULT_FEATURE_FLAGS[key] ?? true,
    [flags]
  );

  const getMessage = useCallback(
    (key: FeatureFlagKey) => flags[key]?.message || DEFAULT_MAINTENANCE_MESSAGE,
    [flags]
  );

  const markDisabled = useCallback((key: FeatureFlagKey, message?: string | null) => {
    setFlags((prev) => ({
      ...prev,
      [key]: {
        enabled: false,
        message: message?.trim() ? message.trim() : prev[key]?.message || null,
      },
    }));
  }, []);

  const value = useMemo<FeatureFlagContextValue>(
    () => ({
      flags,
      isLoading,
      isEnabled,
      getMessage,
      refresh,
      markDisabled,
    }),
    [flags, isLoading, isEnabled, getMessage, refresh, markDisabled]
  );

  return (
    <FeatureFlagContext.Provider value={value}>{children}</FeatureFlagContext.Provider>
  );
};

export function useFeatureFlags(): FeatureFlagContextValue {
  const ctx = useContext(FeatureFlagContext);
  if (!ctx) {
    throw new Error('useFeatureFlags wajib digunakan di dalam FeatureFlagProvider');
  }
  return ctx;
}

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
import * as LocalAuthentication from 'expo-local-authentication';
import {
  ApiError,
  clearAuthTokens,
  getAccessToken,
  getRefreshToken,
  isNetworkOfflineError,
  mobileApi,
  setAuthTokens,
  setTokensRefreshedHandler,
  setUnauthorizedHandler,
} from '../services/apiClient';
import { getNamedKVStore, preferencesStore } from '../storage/preferences';
import { MAX_PIN_ATTEMPTS, quickPinManager } from '../utils/quickPin';
import {
  registerDeviceForPushNotifications,
  unregisterDevicePushToken,
  type PushRegistrationState,
} from '../utils/pushNotifications';
import { hasAnyPermission, hasPermission } from '../utils/rbac';
import type { AuthMePayload, AuthSessionPayload, AuthUser, Permission } from '../types';

const SESSION_CACHE_KEY = 'cached_auth_me_v1';

function readCachedAuthMe(): AuthMePayload | null {
  try {
    const raw = getNamedKVStore('udsahabat-gudang-session-cache').store.getString(SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthMePayload;
    if (parsed?.user?.id && Array.isArray(parsed?.permissions)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedAuthMe(payload: AuthMePayload): void {
  try {
    getNamedKVStore('udsahabat-gudang-session-cache').store.set(
      SESSION_CACHE_KEY,
      JSON.stringify(payload)
    );
  } catch {
    // ignore
  }
}

function clearCachedAuthMe(): void {
  try {
    getNamedKVStore('udsahabat-gudang-session-cache').store.delete(SESSION_CACHE_KEY);
  } catch {
    // ignore
  }
}

interface AuthContextValue {
  user: AuthUser | null;
  permissions: Permission[];
  isAuthenticated: boolean;
  isHydrating: boolean;
  hydrationError: string | null;
  isLocked: boolean;
  pinEnabled: boolean;
  biometricEnabled: boolean;
  biometricSupported: boolean;
  failedPinAttempts: number;
  pushRegistration: PushRegistrationState | null;
  login: (identifier: string, password: string) => Promise<AuthSessionPayload>;
  switchOperatorWithPin: (username: string, pin: string) => Promise<AuthSessionPayload>;
  refreshPushRegistration: () => Promise<PushRegistrationState>;
  logout: (options?: { allDevices?: boolean }) => Promise<void>;
  retryHydration: () => Promise<void>;
  lockSession: () => void;
  unlockWithPin: (pin: string) => Promise<{ ok: boolean; remainingAttempts: number; lockedOut?: boolean }>;
  unlockWithBiometric: () => Promise<boolean>;
  configureQuickPin: (pin: string) => Promise<void>;
  disableQuickPin: () => Promise<void>;
  toggleBiometric: (enabled: boolean) => Promise<boolean>;
  can: (permission: Permission) => boolean;
  canAny: (perms: readonly Permission[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [isHydrating, setIsHydrating] = useState<boolean>(true);
  const [hydrationError, setHydrationError] = useState<string | null>(null);

  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [pinEnabled, setPinEnabled] = useState<boolean>(() => preferencesStore.getAll().pinEnabled);
  const [biometricEnabled, setBiometricEnabled] = useState<boolean>(
    () => preferencesStore.getAll().biometricEnabled
  );
  const [biometricSupported, setBiometricSupported] = useState<boolean>(false);
  const [failedPinAttempts, setFailedPinAttempts] = useState<number>(0);
  const [pushRegistration, setPushRegistration] = useState<PushRegistrationState | null>(null);

  const backgroundTimestampRef = useRef<number | null>(null);
  const appStateRef = useRef<AppStateStatus>((AppState.currentState as AppStateStatus) || 'active');

  const checkBiometricSupport = useCallback(async () => {
    try {
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = await LocalAuthentication.isEnrolledAsync();
      setBiometricSupported(hasHardware && isEnrolled);
    } catch {
      setBiometricSupported(false);
    }
  }, []);

  const resetLocalSession = useCallback(async () => {
    await clearAuthTokens();
    clearCachedAuthMe();
    setUser(null);
    setPermissions([]);
    setIsLocked(false);
    setFailedPinAttempts(0);
    setHydrationError(null);
  }, []);

  const applySession = useCallback(async (session: AuthSessionPayload) => {
    await setAuthTokens(session.access_token, session.refresh_token);
    writeCachedAuthMe({ user: session.user, permissions: session.permissions || [] });
    setUser(session.user);
    setPermissions(session.permissions || []);
    setHydrationError(null);
    setIsLocked(false);
    setFailedPinAttempts(0);
  }, []);

  const hydrateSession = useCallback(async () => {
    setIsHydrating(true);
    setHydrationError(null);

    const prefs = preferencesStore.getAll();
    let effectivePin = false;

    try {
      await checkBiometricSupport();
      const [accessToken, refreshToken, hasPin] = await Promise.all([
        getAccessToken(),
        getRefreshToken(),
        quickPinManager.hasConfiguredPin(),
      ]);

      effectivePin = prefs.pinEnabled && hasPin;
      setPinEnabled(effectivePin);
      setBiometricEnabled(prefs.biometricEnabled);

      if (!accessToken && !refreshToken) {
        await resetLocalSession();
        return;
      }

      if (accessToken) {
        const me = await mobileApi.getMe();
        writeCachedAuthMe({ user: me.user, permissions: me.permissions || [] });
        setUser(me.user);
        setPermissions(me.permissions || []);
      } else if (refreshToken) {
        const refreshed = await mobileApi.refresh(refreshToken);
        await applySession(refreshed);
      }

      // Jika Quick PIN atau Biometrik aktif, kunci sesi saat cold-start agar HP gudang tetap aman
      if (effectivePin || prefs.biometricEnabled) {
        setIsLocked(true);
      }
    } catch (err: unknown) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        await resetLocalSession();
      } else if (isNetworkOfflineError(err)) {
        // Issue #20: Offline Session Hydration — izinkan masuk memakai snapshot profil lokal
        // bila perangkat memiliki token tersimpan dan berada di area blank-spot sinyal.
        const cached = readCachedAuthMe();
        if (cached) {
          setUser(cached.user);
          setPermissions(cached.permissions || []);
          setHydrationError(null);
          if (effectivePin || prefs.biometricEnabled) {
            setIsLocked(true);
          }
        } else {
          setHydrationError(
            err instanceof Error
              ? err.message
              : 'Gagal menghubungi server gudang saat memverifikasi sesi.'
          );
        }
      } else {
        setHydrationError(
          err instanceof Error
            ? err.message
            : 'Gagal menghubungi server gudang saat memverifikasi sesi.'
        );
      }
    } finally {
      setIsHydrating(false);
    }
  }, [applySession, checkBiometricSupport, resetLocalSession]);

  useEffect(() => {
    setTokensRefreshedHandler((session) => {
      writeCachedAuthMe({ user: session.user, permissions: session.permissions || [] });
      setUser(session.user);
      setPermissions(session.permissions || []);
    });

    setUnauthorizedHandler(() => {
      clearCachedAuthMe();
      setUser(null);
      setPermissions([]);
      setIsLocked(false);
      setHydrationError(null);
    });

    return () => {
      setTokensRefreshedHandler(null);
      setUnauthorizedHandler(null);
    };
  }, []);

  useEffect(() => {
    hydrateSession();
  }, [hydrateSession]);

  // Auto-lock ketika aplikasi kembali dari background melewati ambang autoLockMinutes
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;

      if (nextState === 'background' || nextState === 'inactive') {
        if (!backgroundTimestampRef.current) {
          backgroundTimestampRef.current = Date.now();
        }
      } else if (nextState === 'active' && prevState !== 'active') {
        const leftAt = backgroundTimestampRef.current;
        backgroundTimestampRef.current = null;

        if (user && (pinEnabled || biometricEnabled) && leftAt) {
          const timeoutMinutes = preferencesStore.getAll().autoLockMinutes;
          const elapsedMs = Date.now() - leftAt;
          if (timeoutMinutes > 0 && elapsedMs >= timeoutMinutes * 60_000) {
            setIsLocked(true);
          }
        }
      }
    });

    return () => subscription.remove();
  }, [user, pinEnabled, biometricEnabled]);

  const refreshPushRegistration = useCallback(async (): Promise<PushRegistrationState> => {
    const res = await registerDeviceForPushNotifications();
    setPushRegistration(res);
    return res;
  }, []);

  // Otomatis daftarkan Expo Push Token saat user terautentikasi
  useEffect(() => {
    if (!user?.id) {
      setPushRegistration(null);
      return;
    }
    void refreshPushRegistration();
  }, [user?.id, refreshPushRegistration]);

  const login = useCallback(
    async (identifier: string, password: string) => {
      const session = await mobileApi.login(identifier.trim(), password);
      await applySession(session);
      return session;
    },
    [applySession]
  );

  const switchOperatorWithPin = useCallback(
    async (username: string, pin: string) => {
      const session = await mobileApi.switchOperatorByPin(username.trim(), pin);
      await applySession(session);
      return session;
    },
    [applySession]
  );

  const logout = useCallback(
    async (options?: { allDevices?: boolean }) => {
      try {
        await unregisterDevicePushToken();
        const token = await getAccessToken();
        if (token) {
          if (options?.allDevices) {
            await mobileApi.logoutAll();
          } else {
            await mobileApi.logout();
          }
        }
      } catch {
        // Best-effort revocation; selalu bersihkan sesi lokal
      } finally {
        setPushRegistration(null);
        await resetLocalSession();
      }
    },
    [resetLocalSession]
  );

  const lockSession = useCallback(() => {
    if (user && (pinEnabled || biometricEnabled)) {
      setIsLocked(true);
      setFailedPinAttempts(0);
    }
  }, [user, pinEnabled, biometricEnabled]);

  const unlockWithPin = useCallback(
    async (pin: string) => {
      const valid = await quickPinManager.verifyPin(pin);
      if (valid) {
        setIsLocked(false);
        setFailedPinAttempts(0);
        return { ok: true, remainingAttempts: MAX_PIN_ATTEMPTS };
      }

      const nextAttempts = failedPinAttempts + 1;
      setFailedPinAttempts(nextAttempts);
      const remaining = Math.max(0, MAX_PIN_ATTEMPTS - nextAttempts);

      if (nextAttempts >= MAX_PIN_ATTEMPTS) {
        // Pengaman anti brute-force: bersihkan Quick PIN & paksa login ulang dengan password
        await quickPinManager.clearPin();
        preferencesStore.setBiometricEnabled(false);
        setPinEnabled(false);
        setBiometricEnabled(false);
        await resetLocalSession();
        return { ok: false, remainingAttempts: 0, lockedOut: true };
      }

      return { ok: false, remainingAttempts: remaining };
    },
    [failedPinAttempts, resetLocalSession]
  );

  const unlockWithBiometric = useCallback(async () => {
    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Buka Kunci UD Sahabat Gudang',
        cancelLabel: 'Gunakan PIN',
        fallbackLabel: 'Gunakan Sandi Perangkat',
        disableDeviceFallback: false,
      });
      if (result.success) {
        setIsLocked(false);
        setFailedPinAttempts(0);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, []);

  const configureQuickPin = useCallback(async (pin: string) => {
    await quickPinManager.setPin(pin);
    setPinEnabled(true);
    setFailedPinAttempts(0);
  }, []);

  const disableQuickPin = useCallback(async () => {
    await quickPinManager.clearPin();
    setPinEnabled(false);
    setFailedPinAttempts(0);
    if (!biometricEnabled) {
      setIsLocked(false);
    }
  }, [biometricEnabled]);

  const toggleBiometric = useCallback(
    async (enabled: boolean) => {
      if (!enabled) {
        preferencesStore.setBiometricEnabled(false);
        setBiometricEnabled(false);
        return true;
      }
      await checkBiometricSupport();
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Konfirmasi Biometrik UD Sahabat Gudang',
        cancelLabel: 'Batal',
      });
      if (result.success) {
        preferencesStore.setBiometricEnabled(true);
        setBiometricEnabled(true);
        return true;
      }
      return false;
    },
    [checkBiometricSupport]
  );

  const can = useCallback(
    (permission: Permission) => hasPermission(permissions, user?.role, permission),
    [permissions, user?.role]
  );

  const canAny = useCallback(
    (perms: readonly Permission[]) => hasAnyPermission(permissions, user?.role, perms),
    [permissions, user?.role]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      permissions,
      isAuthenticated: Boolean(user),
      isHydrating,
      hydrationError,
      isLocked,
      pinEnabled,
      biometricEnabled,
      biometricSupported,
      failedPinAttempts,
      pushRegistration,
      login,
      switchOperatorWithPin,
      refreshPushRegistration,
      logout,
      retryHydration: hydrateSession,
      lockSession,
      unlockWithPin,
      unlockWithBiometric,
      configureQuickPin,
      disableQuickPin,
      toggleBiometric,
      can,
      canAny,
    }),
    [
      user,
      permissions,
      isHydrating,
      hydrationError,
      isLocked,
      pinEnabled,
      biometricEnabled,
      biometricSupported,
      failedPinAttempts,
      pushRegistration,
      login,
      switchOperatorWithPin,
      refreshPushRegistration,
      logout,
      hydrateSession,
      lockSession,
      unlockWithPin,
      unlockWithBiometric,
      configureQuickPin,
      disableQuickPin,
      toggleBiometric,
      can,
      canAny,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth harus dipanggil di dalam AuthProvider');
  }
  return ctx;
}

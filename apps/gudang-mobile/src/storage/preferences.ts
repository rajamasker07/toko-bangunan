/**
 * Penyimpanan preferensi sinkron cepat menggunakan react-native-mmkv pada Expo Dev Build native,
 * dengan fallback in-memory otomatis untuk Expo Go / unit test non-native.
 */

export type ThemeMode = 'light' | 'dark' | 'outdoor';

export interface MobilePreferences {
  serverUrl: string;
  themeMode: ThemeMode;
  pinEnabled: boolean;
  biometricEnabled: boolean;
  autoLockMinutes: number;
  soundEnabled: boolean;
  hapticsEnabled: boolean;
  keepAwakeEnabled: boolean;
}

export interface SyncKVStore {
  getString(key: string): string | undefined;
  set(key: string, value: string | boolean | number): void;
  getBoolean(key: string): boolean | undefined;
  getNumber(key: string): number | undefined;
  delete(key: string): void;
}

export type KVEngineKind = 'mmkv' | 'localStorage' | 'memory';

const memStore = new Map<string, string | boolean | number>();

function createMemoryKVStore(): SyncKVStore {
  return {
    getString(key) {
      const v = memStore.get(key);
      return typeof v === 'string' ? v : undefined;
    },
    set(key, value) {
      memStore.set(key, value);
    },
    getBoolean(key) {
      const v = memStore.get(key);
      return typeof v === 'boolean' ? v : undefined;
    },
    getNumber(key) {
      const v = memStore.get(key);
      return typeof v === 'number' ? v : undefined;
    },
    delete(key) {
      memStore.delete(key);
    },
  };
}

let kvInstance: SyncKVStore | null = null;

function createWebLocalStorageKVStore(): SyncKVStore | null {
  try {
    if (typeof document !== 'undefined' && typeof window !== 'undefined' && window.localStorage) {
      const storage = window.localStorage;
      const prefix = 'udsahabat_pref:';
      return {
        getString(key) {
          const val = storage.getItem(prefix + key);
          return val !== null ? val : undefined;
        },
        set(key, value) {
          storage.setItem(prefix + key, String(value));
        },
        getBoolean(key) {
          const raw = storage.getItem(prefix + key);
          if (raw === null) return undefined;
          return raw === 'true';
        },
        getNumber(key) {
          const raw = storage.getItem(prefix + key);
          if (raw === null) return undefined;
          const num = Number(raw);
          return Number.isFinite(num) ? num : undefined;
        },
        delete(key) {
          storage.removeItem(prefix + key);
        },
      };
    }
  } catch {
    return null;
  }
  return null;
}

function isNitroMMKVSupported(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ConstantsModule = require('expo-constants');
    const Constants = ConstantsModule?.default ?? ConstantsModule;
    // Di Expo Go, modul native kustom (NitroModules / MMKV) tidak tersedia — hindari require()
    // agar Metro/Hermes tidak memicu LogBox error saat inisialisasi modul.
    if (Constants?.executionEnvironment === 'storeClient' || Constants?.appOwnership === 'expo') {
      return false;
    }

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rn = require('react-native');
    const getTurboModule = rn?.TurboModuleRegistry?.get;
    if (typeof getTurboModule === 'function') {
      return getTurboModule('NitroModules') != null;
    }
  } catch {
    return false;
  }
  return false;
}

function getKVStore(): SyncKVStore {
  if (kvInstance) return kvInstance;

  if (isNitroMMKVSupported()) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mmkvModule = require('react-native-mmkv');
      if (typeof mmkvModule?.createMMKV === 'function') {
        const mmkv = mmkvModule.createMMKV({ id: 'udsahabat-gudang-prefs' });
        kvInstance = {
          getString: (k) => mmkv.getString(k),
          set: (k, v) => mmkv.set(k, v),
          getBoolean: (k) => mmkv.getBoolean(k),
          getNumber: (k) => mmkv.getNumber(k),
          delete: (k) => (typeof mmkv.remove === 'function' ? mmkv.remove(k) : mmkv.delete(k)),
        };
        return kvInstance;
      }
      if (typeof mmkvModule?.MMKV === 'function') {
        const mmkv = new mmkvModule.MMKV({ id: 'udsahabat-gudang-prefs' });
        kvInstance = {
          getString: (k) => mmkv.getString(k),
          set: (k, v) => mmkv.set(k, v),
          getBoolean: (k) => mmkv.getBoolean(k),
          getNumber: (k) => mmkv.getNumber(k),
          delete: (k) => mmkv.delete(k),
        };
        return kvInstance;
      }
    } catch {
      // Fallback aman ke localStorage / memory store
    }
  }

  kvInstance = createWebLocalStorageKVStore() ?? createMemoryKVStore();
  return kvInstance;
}

const namedKvInstances = new Map<string, { store: SyncKVStore; engine: KVEngineKind }>();

export function getNamedKVStore(id: string): { store: SyncKVStore; engine: KVEngineKind } {
  const existing = namedKvInstances.get(id);
  if (existing) return existing;

  if (isNitroMMKVSupported()) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mmkvModule = require('react-native-mmkv');
      if (typeof mmkvModule?.createMMKV === 'function') {
        const mmkv = mmkvModule.createMMKV({ id });
        const wrapped: { store: SyncKVStore; engine: KVEngineKind } = {
          engine: 'mmkv',
          store: {
            getString: (k) => mmkv.getString(k),
            set: (k, v) => mmkv.set(k, v),
            getBoolean: (k) => mmkv.getBoolean(k),
            getNumber: (k) => mmkv.getNumber(k),
            delete: (k) => (typeof mmkv.remove === 'function' ? mmkv.remove(k) : mmkv.delete(k)),
          },
        };
        namedKvInstances.set(id, wrapped);
        return wrapped;
      }
      if (typeof mmkvModule?.MMKV === 'function') {
        const mmkv = new mmkvModule.MMKV({ id });
        const wrapped: { store: SyncKVStore; engine: KVEngineKind } = {
          engine: 'mmkv',
          store: {
            getString: (k) => mmkv.getString(k),
            set: (k, v) => mmkv.set(k, v),
            getBoolean: (k) => mmkv.getBoolean(k),
            getNumber: (k) => mmkv.getNumber(k),
            delete: (k) => mmkv.delete(k),
          },
        };
        namedKvInstances.set(id, wrapped);
        return wrapped;
      }
    } catch {
      // fallback ke localStorage / memory
    }
  }

  try {
    if (typeof document !== 'undefined' && typeof window !== 'undefined' && window.localStorage) {
      const storage = window.localStorage;
      const prefix = `${id}:`;
      const wrapped: { store: SyncKVStore; engine: KVEngineKind } = {
        engine: 'localStorage',
        store: {
          getString(key) {
            const val = storage.getItem(prefix + key);
            return val !== null ? val : undefined;
          },
          set(key, value) {
            storage.setItem(prefix + key, String(value));
          },
          getBoolean(key) {
            const raw = storage.getItem(prefix + key);
            if (raw === null) return undefined;
            return raw === 'true';
          },
          getNumber(key) {
            const raw = storage.getItem(prefix + key);
            if (raw === null) return undefined;
            const num = Number(raw);
            return Number.isFinite(num) ? num : undefined;
          },
          delete(key) {
            storage.removeItem(prefix + key);
          },
        },
      };
      namedKvInstances.set(id, wrapped);
      return wrapped;
    }
  } catch {
    // fallback ke memory
  }

  const localMap = new Map<string, string | boolean | number>();
  const wrapped: { store: SyncKVStore; engine: KVEngineKind } = {
    engine: 'memory',
    store: {
      getString: (k) => {
        const v = localMap.get(k);
        return typeof v === 'string' ? v : undefined;
      },
      set: (k, v) => {
        localMap.set(k, v);
      },
      getBoolean: (k) => {
        const v = localMap.get(k);
        return typeof v === 'boolean' ? v : undefined;
      },
      getNumber: (k) => {
        const v = localMap.get(k);
        return typeof v === 'number' ? v : undefined;
      },
      delete: (k) => {
        localMap.delete(k);
      },
    },
  };
  namedKvInstances.set(id, wrapped);
  return wrapped;
}

export const PREF_KEYS = {
  SERVER_URL: 'pref_server_url',
  THEME_MODE: 'pref_theme_mode',
  PIN_ENABLED: 'pref_pin_enabled',
  BIOMETRIC_ENABLED: 'pref_biometric_enabled',
  AUTO_LOCK_MINUTES: 'pref_auto_lock_minutes',
  SOUND_ENABLED: 'pref_sound_enabled',
  HAPTICS_ENABLED: 'pref_haptics_enabled',
  KEEP_AWAKE_ENABLED: 'pref_keep_awake_enabled',
  UPDATE_ETAG: 'pref_update_etag',
  UPDATE_CACHED_RELEASES_JSON: 'pref_update_cached_releases_json',
  UPDATE_LAST_CHECKED_AT: 'pref_update_last_checked_at',
  UPDATE_DISMISSED_VERSION: 'pref_update_dismissed_version',
  UPDATE_DISMISSED_UNTIL: 'pref_update_dismissed_until',
  ACTIVE_SITE_ID: 'pref_active_site_id',
  CACHED_SITES_JSON: 'pref_cached_sites_json',
} as const;

export const DEFAULT_PREFERENCES: MobilePreferences = {
  serverUrl: '',
  themeMode: 'light', // Selaras dengan desain frontend (tersedia light, dark, & outdoor kontras tinggi)
  pinEnabled: false,
  biometricEnabled: false,
  autoLockMinutes: 5,
  soundEnabled: true,
  hapticsEnabled: true,
  keepAwakeEnabled: true,
};

export const preferencesStore = {
  getAll(): MobilePreferences {
    const kv = getKVStore();
    const rawTheme = kv.getString(PREF_KEYS.THEME_MODE);
    const themeMode: ThemeMode =
      rawTheme === 'dark' || rawTheme === 'outdoor' || rawTheme === 'light'
        ? rawTheme
        : DEFAULT_PREFERENCES.themeMode;

    return {
      serverUrl: kv.getString(PREF_KEYS.SERVER_URL) ?? DEFAULT_PREFERENCES.serverUrl,
      themeMode,
      pinEnabled: kv.getBoolean(PREF_KEYS.PIN_ENABLED) ?? DEFAULT_PREFERENCES.pinEnabled,
      biometricEnabled:
        kv.getBoolean(PREF_KEYS.BIOMETRIC_ENABLED) ?? DEFAULT_PREFERENCES.biometricEnabled,
      autoLockMinutes:
        kv.getNumber(PREF_KEYS.AUTO_LOCK_MINUTES) ?? DEFAULT_PREFERENCES.autoLockMinutes,
      soundEnabled: kv.getBoolean(PREF_KEYS.SOUND_ENABLED) ?? DEFAULT_PREFERENCES.soundEnabled,
      hapticsEnabled:
        kv.getBoolean(PREF_KEYS.HAPTICS_ENABLED) ?? DEFAULT_PREFERENCES.hapticsEnabled,
      keepAwakeEnabled:
        kv.getBoolean(PREF_KEYS.KEEP_AWAKE_ENABLED) ?? DEFAULT_PREFERENCES.keepAwakeEnabled,
    };
  },

  setServerUrl(url: string): void {
    getKVStore().set(PREF_KEYS.SERVER_URL, url.trim().replace(/\/+$/, ''));
  },

  setThemeMode(mode: ThemeMode): void {
    getKVStore().set(PREF_KEYS.THEME_MODE, mode);
  },

  setPinEnabled(enabled: boolean): void {
    getKVStore().set(PREF_KEYS.PIN_ENABLED, enabled);
  },

  setBiometricEnabled(enabled: boolean): void {
    getKVStore().set(PREF_KEYS.BIOMETRIC_ENABLED, enabled);
  },

  setAutoLockMinutes(minutes: number): void {
    getKVStore().set(PREF_KEYS.AUTO_LOCK_MINUTES, minutes);
  },

  setSoundEnabled(enabled: boolean): void {
    getKVStore().set(PREF_KEYS.SOUND_ENABLED, enabled);
  },

  setHapticsEnabled(enabled: boolean): void {
    getKVStore().set(PREF_KEYS.HAPTICS_ENABLED, enabled);
  },

  setKeepAwakeEnabled(enabled: boolean): void {
    getKVStore().set(PREF_KEYS.KEEP_AWAKE_ENABLED, enabled);
  },

  getActiveSiteId(): string | null {
    const raw = getKVStore().getString(PREF_KEYS.ACTIVE_SITE_ID)?.trim();
    return raw ? raw : null;
  },

  setActiveSiteId(siteId: string | null): void {
    const kv = getKVStore();
    const clean = siteId?.trim();
    if (clean) {
      kv.set(PREF_KEYS.ACTIVE_SITE_ID, clean);
    } else {
      kv.delete(PREF_KEYS.ACTIVE_SITE_ID);
    }
  },

  getCachedSitesJson(): string | null {
    return getKVStore().getString(PREF_KEYS.CACHED_SITES_JSON) ?? null;
  },

  setCachedSitesJson(rawJson: string | null): void {
    const kv = getKVStore();
    if (rawJson) {
      kv.set(PREF_KEYS.CACHED_SITES_JSON, rawJson);
    } else {
      kv.delete(PREF_KEYS.CACHED_SITES_JSON);
    }
  },
};

export const UPDATE_SNOOZE_DURATION_MS = 12 * 60 * 60 * 1000; // 12 jam

export const appUpdateCacheStore = {
  getEtag(): string | null {
    return getKVStore().getString(PREF_KEYS.UPDATE_ETAG) ?? null;
  },

  getCachedReleasesJson(): string | null {
    return getKVStore().getString(PREF_KEYS.UPDATE_CACHED_RELEASES_JSON) ?? null;
  },

  saveCachedReleases(etag: string | null, rawJson: string, checkedAtMs: number = Date.now()): void {
    const kv = getKVStore();
    if (etag) {
      kv.set(PREF_KEYS.UPDATE_ETAG, etag);
    } else {
      kv.delete(PREF_KEYS.UPDATE_ETAG);
    }
    kv.set(PREF_KEYS.UPDATE_CACHED_RELEASES_JSON, rawJson);
    kv.set(PREF_KEYS.UPDATE_LAST_CHECKED_AT, checkedAtMs);
  },

  setLastCheckedAt(checkedAtMs: number = Date.now()): void {
    getKVStore().set(PREF_KEYS.UPDATE_LAST_CHECKED_AT, checkedAtMs);
  },

  getLastCheckedAt(): number | null {
    const val = getKVStore().getNumber(PREF_KEYS.UPDATE_LAST_CHECKED_AT);
    return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
  },

  snoozeVersion(version: string, durationMs: number = UPDATE_SNOOZE_DURATION_MS): void {
    const kv = getKVStore();
    kv.set(PREF_KEYS.UPDATE_DISMISSED_VERSION, version.trim());
    kv.set(PREF_KEYS.UPDATE_DISMISSED_UNTIL, Date.now() + Math.max(0, durationMs));
  },

  isVersionSnoozed(version: string, nowMs: number = Date.now()): boolean {
    const kv = getKVStore();
    const dismissedVer = kv.getString(PREF_KEYS.UPDATE_DISMISSED_VERSION);
    const dismissedUntil = kv.getNumber(PREF_KEYS.UPDATE_DISMISSED_UNTIL);
    if (!dismissedVer || !dismissedUntil) return false;
    return dismissedVer === version.trim() && nowMs < dismissedUntil;
  },

  clearSnooze(): void {
    const kv = getKVStore();
    kv.delete(PREF_KEYS.UPDATE_DISMISSED_VERSION);
    kv.delete(PREF_KEYS.UPDATE_DISMISSED_UNTIL);
  },
};

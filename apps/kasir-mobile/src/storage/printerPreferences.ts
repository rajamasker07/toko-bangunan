/**
 * Penyimpanan preferensi printer thermal Bluetooth berbasis react-native-mmkv
 * dengan fallback aman ke localStorage (web) / memory (Expo Go & unit test).
 */

export type ThermalPaperWidth = 58 | 80;
export type ThermalQrMode = 'raster' | 'native';

export interface ThermalPrinterPreferences {
  printerAddress: string | null;
  printerName: string | null;
  paperWidth: ThermalPaperWidth;
  qrMode: ThermalQrMode;
  autoPrintOnConfirm: boolean;
}

interface SyncKVStore {
  getString(key: string): string | undefined;
  set(key: string, value: string | boolean | number): void;
  getBoolean(key: string): boolean | undefined;
  getNumber(key: string): number | undefined;
  delete(key: string): void;
}

const KEYS = {
  printerAddress: 'kasir_printer_address',
  printerName: 'kasir_printer_name',
  paperWidth: 'kasir_printer_paper_width',
  qrMode: 'kasir_printer_qr_mode',
  autoPrintOnConfirm: 'kasir_printer_auto_print',
} as const;

export const DEFAULT_THERMAL_PRINTER_PREFERENCES: ThermalPrinterPreferences = {
  printerAddress: null,
  printerName: null,
  paperWidth: 58,
  qrMode: 'raster',
  autoPrintOnConfirm: true,
};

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

function createWebLocalStorageKVStore(): SyncKVStore | null {
  try {
    if (typeof document !== 'undefined' && typeof window !== 'undefined' && window.localStorage) {
      const storage = window.localStorage;
      const prefix = 'udsahabat_kasir_printer:';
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

let kvInstance: SyncKVStore | null = null;

function getKVStore(): SyncKVStore {
  if (kvInstance) return kvInstance;

  if (isNitroMMKVSupported()) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mmkvModule = require('react-native-mmkv');
      if (typeof mmkvModule?.createMMKV === 'function') {
        const mmkv = mmkvModule.createMMKV({ id: 'udsahabat-kasir-printer' });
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
        const mmkv = new mmkvModule.MMKV({ id: 'udsahabat-kasir-printer' });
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
      // Fallback ke localStorage / memory store
    }
  }

  kvInstance = createWebLocalStorageKVStore() ?? createMemoryKVStore();
  return kvInstance;
}

export function loadPrinterPreferences(): ThermalPrinterPreferences {
  const store = getKVStore();
  const rawAddress = store.getString(KEYS.printerAddress)?.trim() || null;
  const rawName = store.getString(KEYS.printerName)?.trim() || null;
  const rawWidth = store.getNumber(KEYS.paperWidth);
  const rawQrMode = store.getString(KEYS.qrMode);
  const rawAutoPrint = store.getBoolean(KEYS.autoPrintOnConfirm);

  return {
    printerAddress: rawAddress,
    printerName: rawName,
    paperWidth: rawWidth === 80 ? 80 : 58,
    qrMode: rawQrMode === 'native' ? 'native' : 'raster',
    autoPrintOnConfirm:
      rawAutoPrint !== undefined ? rawAutoPrint : DEFAULT_THERMAL_PRINTER_PREFERENCES.autoPrintOnConfirm,
  };
}

export function savePrinterPreferences(
  patch: Partial<ThermalPrinterPreferences>
): ThermalPrinterPreferences {
  const store = getKVStore();
  const current = loadPrinterPreferences();
  const next: ThermalPrinterPreferences = {
    ...current,
    ...patch,
  };

  if (next.printerAddress) {
    store.set(KEYS.printerAddress, next.printerAddress);
  } else {
    store.delete(KEYS.printerAddress);
  }

  if (next.printerName) {
    store.set(KEYS.printerName, next.printerName);
  } else {
    store.delete(KEYS.printerName);
  }

  store.set(KEYS.paperWidth, next.paperWidth);
  store.set(KEYS.qrMode, next.qrMode);
  store.set(KEYS.autoPrintOnConfirm, next.autoPrintOnConfirm);

  return next;
}

export function clearSavedPrinterDevice(): ThermalPrinterPreferences {
  return savePrinterPreferences({
    printerAddress: null,
    printerName: null,
  });
}

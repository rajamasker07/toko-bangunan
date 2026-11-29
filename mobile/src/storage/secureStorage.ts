/**
 * Wrapper terenkripsi berbasis expo-secure-store (Android Keystore / iOS Keychain)
 * dengan fallback aman untuk lingkungan unit test Node/Web.
 */

export interface SecureStorageBackend {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

const memoryFallback = new Map<string, string>();
let resolvedBackend: SecureStorageBackend | null = null;

function createMemoryBackend(): SecureStorageBackend {
  return {
    async getItem(key: string) {
      return memoryFallback.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      memoryFallback.set(key, value);
    },
    async deleteItem(key: string) {
      memoryFallback.delete(key);
    },
  };
}

async function getBackend(): Promise<SecureStorageBackend> {
  if (resolvedBackend) return resolvedBackend;

  try {
    const SecureStore = await import('expo-secure-store');
    if (
      typeof SecureStore.getItemAsync === 'function' &&
      typeof SecureStore.setItemAsync === 'function' &&
      typeof SecureStore.deleteItemAsync === 'function'
    ) {
      const available =
        typeof SecureStore.isAvailableAsync === 'function'
          ? await SecureStore.isAvailableAsync()
          : true;
      if (available) {
        resolvedBackend = {
          getItem: (key) => SecureStore.getItemAsync(key),
          setItem: (key, value) => SecureStore.setItemAsync(key, value),
          deleteItem: (key) => SecureStore.deleteItemAsync(key),
        };
        return resolvedBackend;
      }
    }
  } catch {
    // Fallback ke sessionStorage (Expo Web) atau memory backend (Node test runner)
  }

  try {
    if (typeof document !== 'undefined' && typeof window !== 'undefined' && window.sessionStorage) {
      const storage = window.sessionStorage;
      resolvedBackend = {
        async getItem(key: string) {
          return storage.getItem(key);
        },
        async setItem(key: string, value: string) {
          storage.setItem(key, value);
        },
        async deleteItem(key: string) {
          storage.removeItem(key);
        },
      };
      return resolvedBackend;
    }
  } catch {
    // Abaikan jika sessionStorage diblokir browser
  }

  resolvedBackend = createMemoryBackend();
  return resolvedBackend;
}

export function setSecureStorageBackendForTest(backend: SecureStorageBackend | null): void {
  resolvedBackend = backend;
}

export const SECURE_KEYS = {
  ACCESS_TOKEN: 'udsahabat_access_token',
  REFRESH_TOKEN: 'udsahabat_refresh_token',
  PIN_HASH: 'udsahabat_quick_pin_hash',
  PIN_SALT: 'udsahabat_quick_pin_salt',
} as const;

export const secureStorage = {
  async getItem(key: string): Promise<string | null> {
    const backend = await getBackend();
    return backend.getItem(key);
  },
  async setItem(key: string, value: string): Promise<void> {
    const backend = await getBackend();
    await backend.setItem(key, value);
  },
  async deleteItem(key: string): Promise<void> {
    const backend = await getBackend();
    await backend.deleteItem(key);
  },
};

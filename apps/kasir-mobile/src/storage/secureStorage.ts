/**
 * Penyimpanan kredensial JWT terenkripsi berbasis expo-secure-store
 * dengan fallback aman untuk Expo Web dan environment unit test Node.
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
    // Fallback ke sessionStorage (Web) atau memory backend (Node test runner)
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
    // Abaikan jika sessionStorage diblokir
  }

  resolvedBackend = createMemoryBackend();
  return resolvedBackend;
}

export function setSecureStorageBackendForTest(backend: SecureStorageBackend | null): void {
  resolvedBackend = backend;
}

export const KASIR_SECURE_KEYS = {
  ACCESS_TOKEN: 'kasir_access_token',
  REFRESH_TOKEN: 'kasir_refresh_token',
  USER_CACHE: 'kasir_user_cache',
  API_BASE_URL: 'kasir_api_base_url',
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

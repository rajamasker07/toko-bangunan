import { SECURE_KEYS, secureStorage } from '../storage/secureStorage';
import { preferencesStore } from '../storage/preferences';

export const PIN_LENGTH = 6;
export const MAX_PIN_ATTEMPTS = 5;

async function sha256Hex(input: string): Promise<string> {
  try {
    const ExpoCrypto = await import('expo-crypto');
    if (typeof ExpoCrypto.digestStringAsync === 'function') {
      return ExpoCrypto.digestStringAsync(ExpoCrypto.CryptoDigestAlgorithm.SHA256, input);
    }
  } catch {
    // Fallback ke Node crypto saat berjalan di CLI test runner
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeCrypto = require('node:crypto');
  return nodeCrypto.createHash('sha256').update(input).digest('hex');
}

async function generateRandomSalt(): Promise<string> {
  try {
    const ExpoCrypto = await import('expo-crypto');
    if (typeof ExpoCrypto.getRandomBytesAsync === 'function') {
      const bytes = await ExpoCrypto.getRandomBytesAsync(16);
      return Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeCrypto = require('node:crypto');
  return nodeCrypto.randomBytes(16).toString('hex');
}

export function isValidPinFormat(pin: string): boolean {
  return /^\d{4,6}$/.test(pin.trim());
}

export const quickPinManager = {
  async setPin(pin: string): Promise<void> {
    const trimmed = pin.trim();
    if (!isValidPinFormat(trimmed)) {
      throw new Error('Quick PIN harus terdiri dari 4 sampai 6 digit angka.');
    }
    const salt = await generateRandomSalt();
    const hash = await sha256Hex(`${salt}:${trimmed}`);
    await Promise.all([
      secureStorage.setItem(SECURE_KEYS.PIN_SALT, salt),
      secureStorage.setItem(SECURE_KEYS.PIN_HASH, hash),
    ]);
    preferencesStore.setPinEnabled(true);
  },

  async verifyPin(pin: string): Promise<boolean> {
    const trimmed = pin.trim();
    const [salt, storedHash] = await Promise.all([
      secureStorage.getItem(SECURE_KEYS.PIN_SALT),
      secureStorage.getItem(SECURE_KEYS.PIN_HASH),
    ]);
    if (!salt || !storedHash) return false;
    const candidateHash = await sha256Hex(`${salt}:${trimmed}`);
    return candidateHash === storedHash;
  },

  async hasConfiguredPin(): Promise<boolean> {
    const [salt, hash] = await Promise.all([
      secureStorage.getItem(SECURE_KEYS.PIN_SALT),
      secureStorage.getItem(SECURE_KEYS.PIN_HASH),
    ]);
    return Boolean(salt && hash);
  },

  async clearPin(): Promise<void> {
    await Promise.all([
      secureStorage.deleteItem(SECURE_KEYS.PIN_SALT),
      secureStorage.deleteItem(SECURE_KEYS.PIN_HASH),
    ]);
    preferencesStore.setPinEnabled(false);
  },
};

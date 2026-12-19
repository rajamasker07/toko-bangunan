import type { BluetoothPrinterDevice } from './src/ThermalPrinter.types';

export type { BluetoothPrinterDevice };

interface NativeThermalPrinterModule {
  isSupported(): boolean;
  isBluetoothEnabled(): boolean;
  isConnected(): boolean;
  getConnectedAddress(): string | null;
  getPairedDevices(): Promise<BluetoothPrinterDevice[]>;
  scanDevices(timeoutMs?: number): Promise<BluetoothPrinterDevice[]>;
  pairDevice(address: string): Promise<boolean>;
  connect(address: string): Promise<boolean>;
  disconnect(): Promise<boolean>;
  writeBase64(address: string, base64Data: string): Promise<boolean>;
}

let cachedNativeModule: NativeThermalPrinterModule | null | undefined;

function getNativeModule(): NativeThermalPrinterModule | null {
  if (cachedNativeModule !== undefined) return cachedNativeModule;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Platform } = require('react-native');
    if (Platform?.OS !== 'android') {
      cachedNativeModule = null;
      return null;
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { requireOptionalNativeModule } = require('expo-modules-core');
    if (typeof requireOptionalNativeModule === 'function') {
      cachedNativeModule = requireOptionalNativeModule('ThermalPrinter') as NativeThermalPrinterModule | null;
      return cachedNativeModule;
    }
  } catch {
    // Expo Go / web / Node test environment without native module
  }
  cachedNativeModule = null;
  return null;
}

export function isNativeThermalPrinterAvailable(): boolean {
  const mod = getNativeModule();
  if (!mod) return false;
  try {
    return mod.isSupported();
  } catch {
    return false;
  }
}

export function isBluetoothEnabled(): boolean {
  const mod = getNativeModule();
  if (!mod) return false;
  try {
    return mod.isBluetoothEnabled();
  } catch {
    return false;
  }
}

export function isThermalPrinterConnected(): boolean {
  const mod = getNativeModule();
  if (!mod) return false;
  try {
    return mod.isConnected();
  } catch {
    return false;
  }
}

export function getConnectedPrinterAddress(): string | null {
  const mod = getNativeModule();
  if (!mod) return null;
  try {
    return mod.getConnectedAddress();
  } catch {
    return null;
  }
}

export async function getPairedBluetoothPrinters(): Promise<BluetoothPrinterDevice[]> {
  const mod = getNativeModule();
  if (!mod) return [];
  return mod.getPairedDevices();
}

export async function scanBluetoothPrinters(timeoutMs = 7000): Promise<BluetoothPrinterDevice[]> {
  const mod = getNativeModule();
  if (!mod) return [];
  return mod.scanDevices(timeoutMs);
}

export async function pairBluetoothPrinter(address: string): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  return mod.pairDevice(address);
}

export async function connectBluetoothPrinter(address: string): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) {
    throw new Error('Modul printer thermal native tidak tersedia di lingkungan ini.');
  }
  return mod.connect(address);
}

export async function disconnectBluetoothPrinter(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return true;
  return mod.disconnect();
}

export async function writeBase64ToBluetoothPrinter(
  address: string,
  base64Data: string
): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) {
    throw new Error('Modul printer thermal native tidak tersedia di lingkungan ini.');
  }
  return mod.writeBase64(address, base64Data);
}

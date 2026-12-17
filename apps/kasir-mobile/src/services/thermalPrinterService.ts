import {
  connectBluetoothPrinter,
  disconnectBluetoothPrinter,
  getConnectedPrinterAddress,
  getPairedBluetoothPrinters,
  isBluetoothEnabled,
  isNativeThermalPrinterAvailable,
  isThermalPrinterConnected,
  pairBluetoothPrinter,
  scanBluetoothPrinters,
  writeBase64ToBluetoothPrinter,
  type BluetoothPrinterDevice,
} from '../../modules/thermal-printer';
import {
  loadPrinterPreferences,
  type ThermalPrinterPreferences,
} from '../storage/printerPreferences';
import type { ThermalPrintSlip } from '../utils/escposReceipt';

export type PrintExecutionMethod = 'bluetooth' | 'fallback_system';

export interface PrintExecutionResult {
  ok: boolean;
  method: PrintExecutionMethod;
  slipCount: number;
  printerName?: string | null;
  fallbackReason?: string;
  error?: string;
}

export type SystemHtmlPrinterFn = (html: string) => Promise<void>;

async function defaultSystemHtmlPrinter(html: string): Promise<void> {
  const Print = await import('expo-print');
  await Print.printAsync({ html });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function requestAndroidBluetoothPermissions(): Promise<{
  granted: boolean;
  message?: string;
}> {
  let Platform: any;
  let PermissionsAndroid: any;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rn = require('react-native');
    Platform = rn.Platform;
    PermissionsAndroid = rn.PermissionsAndroid;
  } catch {
    return { granted: false, message: 'Bluetooth thermal hanya tersedia di Android.' };
  }

  if (Platform?.OS !== 'android') {
    return { granted: false, message: 'Bluetooth thermal hanya tersedia di Android.' };
  }

  const sdkVersion = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version) || 0;
  try {
    if (sdkVersion >= 31) {
      const result = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      ]);
      const connectOk =
        result[PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT] ===
        PermissionsAndroid.RESULTS.GRANTED;
      const scanOk =
        result[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN] ===
        PermissionsAndroid.RESULTS.GRANTED;
      if (!connectOk || !scanOk) {
        return {
          granted: false,
          message: 'Izin Bluetooth Connect & Scan diperlukan untuk mencari dan mencetak ke printer.',
        };
      }
      return { granted: true };
    }

    const locResult = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
    );
    if (locResult !== PermissionsAndroid.RESULTS.GRANTED) {
      return {
        granted: false,
        message: 'Izin Lokasi diperlukan pada Android <= 11 untuk memindai printer Bluetooth.',
      };
    }
    return { granted: true };
  } catch (err: any) {
    return {
      granted: false,
      message: err?.message || 'Gagal meminta izin Bluetooth Android.',
    };
  }
}

export function getBluetoothHardwareStatus(): {
  supported: boolean;
  enabled: boolean;
  connected: boolean;
  connectedAddress: string | null;
} {
  return {
    supported: isNativeThermalPrinterAvailable(),
    enabled: isBluetoothEnabled(),
    connected: isThermalPrinterConnected(),
    connectedAddress: getConnectedPrinterAddress(),
  };
}

export async function listPairedPrintersSafe(): Promise<BluetoothPrinterDevice[]> {
  if (!isNativeThermalPrinterAvailable()) return [];
  const perm = await requestAndroidBluetoothPermissions();
  if (!perm.granted) return [];
  return getPairedBluetoothPrinters();
}

export async function scanNearbyPrintersSafe(timeoutMs = 7000): Promise<BluetoothPrinterDevice[]> {
  if (!isNativeThermalPrinterAvailable()) return [];
  const perm = await requestAndroidBluetoothPermissions();
  if (!perm.granted) {
    throw new Error(perm.message || 'Izin Bluetooth belum diberikan.');
  }
  if (!isBluetoothEnabled()) {
    throw new Error('Bluetooth tablet sedang nonaktif. Aktifkan Bluetooth terlebih dahulu.');
  }
  return scanBluetoothPrinters(timeoutMs);
}

export async function pairAndConnectPrinter(address: string): Promise<boolean> {
  const perm = await requestAndroidBluetoothPermissions();
  if (!perm.granted) {
    throw new Error(perm.message || 'Izin Bluetooth belum diberikan.');
  }
  const bonded = await pairBluetoothPrinter(address);
  if (!bonded) {
    throw new Error('Gagal melakukan pairing dengan printer Bluetooth.');
  }
  return connectBluetoothPrinter(address);
}

export async function disconnectActivePrinter(): Promise<void> {
  await disconnectBluetoothPrinter();
}

/**
 * Orkestrasi cetak utama dengan Fallback Anti-Macet:
 * 1. Jika `forceFallback` false dan printer Bluetooth tersimpan + aktif, kirim ESC/POS per slip.
 * 2. Jika printer mati/terputus/tidak tersedia, otomatis alihkan ke `expo-print` (PDF/sistem).
 */
export async function executeThermalPrintWithFallback(params: {
  slips: readonly ThermalPrintSlip[];
  fallbackHtml: string;
  forceFallback?: boolean;
  preferencesOverride?: ThermalPrinterPreferences;
  printHtmlFn?: SystemHtmlPrinterFn;
  nativeAdapterOverride?: {
    isSupported: () => boolean;
    isEnabled: () => boolean;
    connect: (address: string) => Promise<boolean>;
    writeBase64: (address: string, base64: string) => Promise<boolean>;
  };
}): Promise<PrintExecutionResult> {
  const {
    slips,
    fallbackHtml,
    forceFallback = false,
    preferencesOverride,
    printHtmlFn = defaultSystemHtmlPrinter,
    nativeAdapterOverride,
  } = params;

  if (slips.length === 0) {
    return {
      ok: false,
      method: 'fallback_system',
      slipCount: 0,
      error: 'Tidak ada potongan struk untuk dicetak.',
    };
  }

  const prefs = preferencesOverride ?? loadPrinterPreferences();
  const btSupported = nativeAdapterOverride
    ? nativeAdapterOverride.isSupported()
    : isNativeThermalPrinterAvailable();
  const btEnabled = nativeAdapterOverride
    ? nativeAdapterOverride.isEnabled()
    : isBluetoothEnabled();
  const connectFn = nativeAdapterOverride
    ? nativeAdapterOverride.connect
    : connectBluetoothPrinter;
  const writeFn = nativeAdapterOverride
    ? nativeAdapterOverride.writeBase64
    : writeBase64ToBluetoothPrinter;

  let fallbackReason: string | undefined;

  if (!forceFallback && prefs.printerAddress && btSupported && btEnabled) {
    try {
      await connectFn(prefs.printerAddress);
      for (let i = 0; i < slips.length; i += 1) {
        await writeFn(prefs.printerAddress, slips[i].base64);
        if (i < slips.length - 1) {
          await sleep(180);
        }
      }
      return {
        ok: true,
        method: 'bluetooth',
        slipCount: slips.length,
        printerName: prefs.printerName || prefs.printerAddress,
      };
    } catch (err: any) {
      fallbackReason =
        err?.message || 'Koneksi printer Bluetooth terputus, beralih ke cetak sistem/PDF.';
    }
  } else if (!forceFallback) {
    if (!prefs.printerAddress) {
      fallbackReason = 'Printer Bluetooth belum dipilih — membuka cetak sistem/PDF.';
    } else if (!btSupported) {
      fallbackReason = 'Perangkat ini memakai mode cetak sistem/PDF.';
    } else if (!btEnabled) {
      fallbackReason = 'Bluetooth nonaktif — membuka cetak sistem/PDF.';
    }
  }

  try {
    await printHtmlFn(fallbackHtml);
    return {
      ok: true,
      method: 'fallback_system',
      slipCount: slips.length,
      printerName: prefs.printerName,
      fallbackReason,
    };
  } catch (err: any) {
    return {
      ok: false,
      method: 'fallback_system',
      slipCount: slips.length,
      fallbackReason,
      error: err?.message || 'Gagal membuka dialog cetak sistem / PDF.',
    };
  }
}

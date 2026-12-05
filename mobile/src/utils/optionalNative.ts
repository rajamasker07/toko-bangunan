/**
 * Pemeriksa ketersediaan modul native Expo secara non-throwing menggunakan
 * `requireOptionalNativeModule` dari `expo-modules-core`.
 *
 * Penting: Di mode `__DEV__`, Metro menjalankan `guardedLoadModule` yang otomatis
 * memicu RedBox `Uncaught Error: Cannot find native module '...'` apabila sebuah paket
 * memanggil `requireNativeModule(...)` pada saat evaluasi modul pertama kali — meskipun
 * pemanggil membungkus `require(...)` dengan `try/catch`.
 * Memeriksa lewat `requireOptionalNativeModule` terlebih dahulu mencegah `require(...)`
 * dipanggil bila binary APK Dev Build lama belum menyertakan modul native tersebut.
 */

export function getPlatformOS(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const RN = require('react-native');
    return RN?.Platform?.OS ?? 'node';
  } catch {
    return 'node';
  }
}

export function hasExpoNativeModule(nativeModuleName: string): boolean {
  const os = getPlatformOS();
  if (os === 'node') {
    return false;
  }
  if (os === 'web') {
    // Di Web, modul-modul dengan implementasi `.web.js` tidak memakai native registry Android/iOS
    return (
      nativeModuleName === 'ExpoImageManipulator' ||
      nativeModuleName === 'ExponentImagePicker'
    );
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ModulesCore = require('expo-modules-core');
    if (typeof ModulesCore?.requireOptionalNativeModule === 'function') {
      return ModulesCore.requireOptionalNativeModule(nativeModuleName) != null;
    }
    return false;
  } catch {
    return false;
  }
}

export function hasRNViewShotNativeModule(): boolean {
  const os = getPlatformOS();
  if (os !== 'android' && os !== 'ios') return false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { TurboModuleRegistry, NativeModules } = require('react-native');
    const mod = TurboModuleRegistry?.get?.('RNViewShot') ?? NativeModules?.RNViewShot;
    return mod != null;
  } catch {
    return false;
  }
}

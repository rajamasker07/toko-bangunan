import { parseWarehouseDeepLink } from './deepLink';
import { hasExpoNativeModule } from './optionalNative';
import { mobileApi } from '../services/apiClient';

export type PushRegistrationState =
  | { status: 'registered'; token: string; message: string }
  | { status: 'expo-go-fallback'; token: null; message: string }
  | { status: 'unsupported'; token: null; message: string }
  | { status: 'denied'; token: null; message: string }
  | { status: 'error'; token: null; message: string };

const EXPO_TOKEN_REGEX = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9\-_+=./]{8,200}\]$/;

export function isValidExpoPushTokenFormat(token: string | null | undefined): boolean {
  return typeof token === 'string' && EXPO_TOKEN_REGEX.test(token.trim());
}

/**
 * Mengubah payload `deep_link` dari notifikasi push atau kotak masuk menjadi route Expo Router.
 * Mendukung `udsahabat://v/:id`, `udsahabat://r/:code`, `udsahabat://l/:code`, dan path internal `/opname/:id`, `/notifications`.
 */
export function resolveNotificationRoute(
  deepLink: string | null | undefined,
  payload?: Record<string, unknown> | null
): string | null {
  if (typeof deepLink === 'string' && deepLink.trim()) {
    const trimmed = deepLink.trim();
    const parsed = parseWarehouseDeepLink(trimmed);
    if (parsed?.route) {
      return parsed.route;
    }
    if (trimmed.startsWith('/')) {
      return trimmed;
    }
  }

  if (payload && typeof payload === 'object') {
    if (typeof payload.variant_id === 'string' && payload.variant_id.trim()) {
      return `/v/${encodeURIComponent(payload.variant_id.trim())}`;
    }
    if (typeof payload.reservation_code === 'string' && payload.reservation_code.trim()) {
      return `/r/${encodeURIComponent(payload.reservation_code.trim().toUpperCase())}`;
    }
    if (typeof payload.coupon_code === 'string' && payload.coupon_code.trim()) {
      return `/kpt/${encodeURIComponent(payload.coupon_code.trim().toUpperCase())}`;
    }
    if (typeof payload.ticket_code === 'string' && payload.ticket_code.trim()) {
      return `/p/${encodeURIComponent(payload.ticket_code.trim().toUpperCase())}`;
    }
    if (typeof payload.session_id === 'string' && payload.session_id.trim()) {
      return `/opname/${encodeURIComponent(payload.session_id.trim())}`;
    }
  }

  return null;
}

let cachedRegisteredToken: string | null = null;

function safeRequire(moduleName: string): any {
  try {
    if (moduleName === 'react-native') return require('react-native');
    if (moduleName === 'expo') return require('expo');
    if (moduleName === 'expo-constants') return require('expo-constants');
    if (moduleName === 'expo-device') {
      if (!hasExpoNativeModule('ExpoDevice')) return null;
      return require('expo-device');
    }
    if (moduleName === 'expo-notifications') {
      // `expo-notifications` mengimpor `expo-application` secara top-level yang memanggil
      // `requireNativeModule('ExpoApplication')`. Cek via `requireOptionalNativeModule` terlebih dahulu
      // agar Metro `guardedLoadModule` tidak memunculkan RedBox Uncaught Error pada APK Dev Build lama.
      if (!hasExpoNativeModule('ExpoApplication')) return null;
      return require('expo-notifications');
    }
    return null;
  } catch {
    return null;
  }
}

export function isExpoGoRuntime(): boolean {
  const ExpoPkg = safeRequire('expo');
  if (typeof ExpoPkg?.isRunningInExpoGo === 'function') {
    try {
      if (ExpoPkg.isRunningInExpoGo()) return true;
    } catch {
      // Lanjut cek fallback Constants
    }
  }
  const Constants = safeRequire('expo-constants');
  const executionEnv = Constants?.default?.executionEnvironment ?? Constants?.executionEnvironment;
  return executionEnv === 'storeClient';
}

/**
 * Konfigurasi Android Notification Channel yang aman dari NullPointerException:
 * - JANGAN mengirim `sound: 'default'` tanpa `audioAttributes`, karena pada AndroidXNotificationsChannelManager
 *   hal tersebut memanggil `channel.setSound(uri, null)` dan melempar NullPointerException.
 *   Membiarkan properti `sound` kosong secara otomatis memakai suara & AudioAttributes default Android OS.
 * - Nilai enum `AndroidImportance.HIGH` pada expo-notifications adalah `6`.
 */
export function buildAndroidAlertChannelConfig(notificationsModule?: any) {
  const highImportance =
    typeof notificationsModule?.AndroidImportance?.HIGH === 'number'
      ? notificationsModule.AndroidImportance.HIGH
      : 6;
  return {
    name: 'Peringatan Gudang & Titipan',
    importance: highImportance,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#FFD97706',
  };
}

export function sanitizePushRegistrationError(err: unknown): PushRegistrationState {
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');
  const isNativeModuleMismatch =
    /NullPointerException|ExpoNotificationChannelManager|UnavailabilityError|Cannot find native module/i.test(
      rawMessage
    );

  if (typeof __DEV__ !== 'undefined' && __DEV__ && rawMessage) {
    console.warn('[pushNotifications] Registrasi push gagal:', rawMessage);
  }

  if (isNativeModuleMismatch) {
    return {
      status: 'expo-go-fallback',
      token: null,
      message:
        'Modul notifikasi native perangkat belum sinkron dengan build saat ini. Kotak Masuk Notifikasi (In-App Alerts) tetap aktif.',
    };
  }

  return {
    status: 'error',
    token: null,
    message: 'Gagal mendaftarkan perangkat untuk Push Notification. Coba tekan Sinkron Token lagi.',
  };
}

export function configureForegroundNotificationHandler(): void {
  const Notifications = safeRequire('expo-notifications');
  if (!Notifications?.setNotificationHandler) return;

  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
      }),
    });
  } catch {
    // Abaikan di lingkungan web/test
  }
}

/**
 * Mendaftarkan perangkat ke Expo Push Notification dan menyimpan token ke backend.
 * Aman dijalankan di Expo Go (tidak crash; jatuh ke mode In-App Alert Inbox).
 */
export async function registerDeviceForPushNotifications(): Promise<PushRegistrationState> {
  const RN = safeRequire('react-native');
  const platformOS: string = RN?.Platform?.OS ?? 'node';

  if (platformOS !== 'android' && platformOS !== 'ios') {
    return {
      status: 'unsupported',
      token: null,
      message: 'Remote Push Notification hanya aktif di perangkat Android/iOS.',
    };
  }

  const Constants = safeRequire('expo-constants');
  if (isExpoGoRuntime()) {
    return {
      status: 'expo-go-fallback',
      token: null,
      message:
        'Mode Expo Go terdeteksi: remote push Android memerlukan Expo Dev Build. Kotak Masuk Notifikasi (In-App Alerts) tetap aktif.',
    };
  }

  const Device = safeRequire('expo-device');
  if (Device && Device.isDevice === false) {
    return {
      status: 'unsupported',
      token: null,
      message: 'Emulator/Simulator tidak mendukung Expo Push Token. Gunakan perangkat fisik.',
    };
  }

  const Notifications = safeRequire('expo-notifications');
  if (!Notifications?.getPermissionsAsync) {
    return {
      status: 'expo-go-fallback',
      token: null,
      message:
        'Build aplikasi saat ini belum menyertakan modul push native terbaru (jalankan rebuild Dev Build untuk remote push). Kotak Masuk Notifikasi (In-App Alerts) tetap aktif.',
    };
  }

  try {
    if (platformOS === 'android' && typeof Notifications.setNotificationChannelAsync === 'function') {
      try {
        await Notifications.setNotificationChannelAsync(
          'warehouse-alerts',
          buildAndroidAlertChannelConfig(Notifications)
        );
      } catch (channelErr) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn(
            '[pushNotifications] Gagal membuat channel Android warehouse-alerts (lanjut memakai channel default):',
            channelErr instanceof Error ? channelErr.message : String(channelErr)
          );
        }
      }
    }

    const permRes = await Notifications.getPermissionsAsync();
    let finalStatus = permRes?.status;
    if (finalStatus !== 'granted') {
      const reqRes = await Notifications.requestPermissionsAsync();
      finalStatus = reqRes?.status;
    }

    if (finalStatus !== 'granted') {
      return {
        status: 'denied',
        token: null,
        message: 'Izin notifikasi ditolak di perangkat. Aktifkan lewat Pengaturan sistem HP.',
      };
    }

    const expoConfig = Constants?.default?.expoConfig ?? Constants?.expoConfig;
    const easConfig = Constants?.default?.easConfig ?? Constants?.easConfig;
    const projectId: string | undefined =
      easConfig?.projectId || expoConfig?.extra?.eas?.projectId || undefined;

    if (!projectId) {
      return {
        status: 'expo-go-fallback',
        token: null,
        message:
          'EXPO_PUBLIC_EAS_PROJECT_ID belum diatur untuk remote push. Kotak Masuk Notifikasi (In-App Alerts) tetap aktif.',
      };
    }

    const tokenRes = await Notifications.getExpoPushTokenAsync({ projectId });
    const pushToken: string | undefined = tokenRes?.data;
    if (!pushToken || !isValidExpoPushTokenFormat(pushToken)) {
      return {
        status: 'error',
        token: null,
        message: 'Expo Push Token tidak valid atau gagal diperoleh.',
      };
    }

    await mobileApi.registerPushToken({
      expo_push_token: pushToken,
      platform: platformOS as 'android' | 'ios',
      device_name: Device?.deviceName || Device?.modelName || undefined,
      app_version: expoConfig?.version || undefined,
    });

    cachedRegisteredToken = pushToken;
    return {
      status: 'registered',
      token: pushToken,
      message: 'Perangkat terdaftar untuk menerima Push Notification.',
    };
  } catch (err: unknown) {
    return sanitizePushRegistrationError(err);
  }
}

export async function unregisterDevicePushToken(): Promise<void> {
  if (!cachedRegisteredToken) return;
  const tokenToRevoke = cachedRegisteredToken;
  cachedRegisteredToken = null;
  try {
    await mobileApi.revokePushToken(tokenToRevoke);
  } catch {
    // Abaikan jika token sudah dicabut atau jaringan offline saat logout
  }
}

export function subscribeNotificationTaps(
  onNavigate: (route: string) => void
): () => void {
  const Notifications = safeRequire('expo-notifications');
  if (!Notifications?.addNotificationResponseReceivedListener) {
    return () => {};
  }

  try {
    // Cold-start notification tap
    if (Notifications.getLastNotificationResponseAsync) {
      Notifications.getLastNotificationResponseAsync()
        .then((resp: any) => {
          const data = resp?.notification?.request?.content?.data;
          const route = resolveNotificationRoute(data?.deep_link, data);
          if (route) onNavigate(route);
        })
        .catch(() => {});
    }

    const sub = Notifications.addNotificationResponseReceivedListener((response: any) => {
      const data = response?.notification?.request?.content?.data;
      const route = resolveNotificationRoute(data?.deep_link, data);
      if (route) onNavigate(route);
    });

    return () => {
      try {
        sub?.remove?.();
      } catch {}
    };
  } catch {
    return () => {};
  }
}

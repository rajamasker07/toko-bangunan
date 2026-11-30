import { parseWarehouseDeepLink } from './deepLink';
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
    if (moduleName === 'expo-notifications') return require('expo-notifications');
    if (moduleName === 'expo-device') return require('expo-device');
    if (moduleName === 'expo-constants') return require('expo-constants');
    return null;
  } catch {
    return null;
  }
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
  const executionEnv = Constants?.default?.executionEnvironment ?? Constants?.executionEnvironment;
  if (executionEnv === 'storeClient') {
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
      status: 'unsupported',
      token: null,
      message: 'Modul expo-notifications belum tersedia pada build ini.',
    };
  }

  try {
    if (platformOS === 'android' && Notifications.setNotificationChannelAsync) {
      await Notifications.setNotificationChannelAsync('warehouse-alerts', {
        name: 'Peringatan Gudang & Titipan',
        importance: Notifications.AndroidImportance?.HIGH ?? 4,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#d97706',
        sound: 'default',
      });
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
  } catch (err: any) {
    return {
      status: 'error',
      token: null,
      message: err?.message || 'Gagal mendaftarkan perangkat untuk Push Notification.',
    };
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

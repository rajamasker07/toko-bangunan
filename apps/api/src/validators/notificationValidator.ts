import { AppHttpError } from '../utils/errors.js';

export const PUSH_PLATFORMS = ['android', 'ios', 'web'] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

export const NOTIFICATION_CATEGORIES = [
  'STOCK_OUT',
  'STOCK_LOW',
  'RESERVATION_OVERDUE',
  'RESERVATION_DUE_SOON',
  'OPNAME_PENDING_APPROVAL',
  'SYSTEM_TEST',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export interface ValidatedRegisterPushTokenInput {
  expo_push_token: string;
  platform: PushPlatform;
  device_name?: string;
  app_version?: string;
}

export interface ValidatedNotificationPreferencesInput {
  stock_out_enabled?: boolean;
  stock_low_enabled?: boolean;
  reservation_overdue_enabled?: boolean;
  reservation_due_soon_enabled?: boolean;
  opname_approval_enabled?: boolean;
  quiet_hours_start?: string | null;
  quiet_hours_end?: string | null;
}

const EXPO_TOKEN_REGEX = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9\-_+=./]{8,200}\]$/;
const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const SHIFT_PIN_REGEX = /^\d{6}$/;

export function isValidExpoPushToken(raw: unknown): raw is string {
  return typeof raw === 'string' && EXPO_TOKEN_REGEX.test(raw.trim());
}

export function validateRegisterPushTokenInput(raw: unknown): ValidatedRegisterPushTokenInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload registrasi push token tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const token = typeof obj.expo_push_token === 'string' ? obj.expo_push_token.trim() : '';
  if (!isValidExpoPushToken(token)) {
    throw new AppHttpError(
      400,
      'Format expo_push_token tidak valid (harus berformat ExponentPushToken[...]).',
      'INVALID_PUSH_TOKEN'
    );
  }

  const platformRaw =
    typeof obj.platform === 'string' ? obj.platform.trim().toLowerCase() : 'android';
  if (!(PUSH_PLATFORMS as readonly string[]).includes(platformRaw)) {
    throw new AppHttpError(
      400,
      `Platform tidak valid. Gunakan salah satu: ${PUSH_PLATFORMS.join(', ')}.`,
      'INVALID_PLATFORM'
    );
  }

  const deviceName =
    typeof obj.device_name === 'string' && obj.device_name.trim()
      ? obj.device_name.trim().slice(0, 120)
      : undefined;
  const appVersion =
    typeof obj.app_version === 'string' && obj.app_version.trim()
      ? obj.app_version.trim().slice(0, 30)
      : undefined;

  return {
    expo_push_token: token,
    platform: platformRaw as PushPlatform,
    device_name: deviceName,
    app_version: appVersion,
  };
}

export function validateRevokePushTokenInput(raw: unknown): { expo_push_token: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'expo_push_token wajib dikirim untuk pencabutan.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const token = typeof obj.expo_push_token === 'string' ? obj.expo_push_token.trim() : '';
  if (!token || token.length > 255) {
    throw new AppHttpError(400, 'expo_push_token tidak valid.', 'INVALID_PUSH_TOKEN');
  }
  return { expo_push_token: token };
}

export function validateNotificationPreferencesInput(
  raw: unknown
): ValidatedNotificationPreferencesInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppHttpError(400, 'Payload preferensi notifikasi tidak valid.', 'INVALID_INPUT');
  }
  const obj = raw as Record<string, unknown>;
  const result: ValidatedNotificationPreferencesInput = {};

  const boolFields = [
    'stock_out_enabled',
    'stock_low_enabled',
    'reservation_overdue_enabled',
    'reservation_due_soon_enabled',
    'opname_approval_enabled',
  ] as const;

  for (const field of boolFields) {
    if (obj[field] !== undefined) {
      if (typeof obj[field] !== 'boolean') {
        throw new AppHttpError(400, `${field} harus berupa boolean.`, 'INVALID_INPUT');
      }
      result[field] = obj[field] as boolean;
    }
  }

  for (const timeField of ['quiet_hours_start', 'quiet_hours_end'] as const) {
    if (obj[timeField] !== undefined) {
      if (obj[timeField] === null || obj[timeField] === '') {
        result[timeField] = null;
      } else if (typeof obj[timeField] === 'string' && TIME_HHMM_REGEX.test(obj[timeField].trim())) {
        result[timeField] = obj[timeField].trim();
      } else {
        throw new AppHttpError(
          400,
          `${timeField} harus berformat HH:MM (24 jam, contoh 21:00) atau null.`,
          'INVALID_QUIET_HOURS'
        );
      }
    }
  }

  return result;
}

export function validateShiftPin(rawPin: unknown): string {
  const pin = typeof rawPin === 'string' ? rawPin.trim() : '';
  if (!SHIFT_PIN_REGEX.test(pin)) {
    throw new AppHttpError(
      400,
      'PIN Shift harus terdiri dari tepat 6 digit angka (0–9).',
      'INVALID_PIN_FORMAT'
    );
  }
  return pin;
}

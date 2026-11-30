import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

export interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  sound?: 'default' | null;
  priority?: 'default' | 'normal' | 'high';
  channelId?: string;
}

export interface ExpoPushTicketResult {
  to: string;
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  errorCode?: string;
}

export type ExpoPushTransport = (
  messages: ExpoPushMessage[]
) => Promise<ExpoPushTicketResult[]>;

const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';
const EXPO_MAX_CHUNK_SIZE = 100;

async function defaultHttpTransport(
  messages: ExpoPushMessage[]
): Promise<ExpoPushTicketResult[]> {
  if (messages.length === 0) return [];

  const results: ExpoPushTicketResult[] = [];
  for (let i = 0; i < messages.length; i += EXPO_MAX_CHUNK_SIZE) {
    const chunk = messages.slice(i, i + EXPO_MAX_CHUNK_SIZE);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Accept-Encoding': 'gzip, deflate',
      'Content-Type': 'application/json',
    };
    if (env.pushNotifications.expoAccessToken) {
      headers.Authorization = `Bearer ${env.pushNotifications.expoAccessToken}`;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12_000);
      const response = await fetch(EXPO_PUSH_ENDPOINT, {
        method: 'POST',
        headers,
        body: JSON.stringify(chunk),
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      const json: any = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(json?.data)) {
        const errMsg =
          json?.errors?.[0]?.message || `Expo Push HTTP ${response.status}`;
        for (const msg of chunk) {
          results.push({
            to: msg.to,
            status: 'error',
            message: errMsg,
            errorCode: 'HTTP_ERROR',
          });
        }
        continue;
      }

      chunk.forEach((msg, idx) => {
        const ticket = json.data[idx];
        if (ticket?.status === 'ok') {
          results.push({
            to: msg.to,
            status: 'ok',
            id: typeof ticket.id === 'string' ? ticket.id : undefined,
          });
        } else {
          results.push({
            to: msg.to,
            status: 'error',
            message: ticket?.message || 'Gagal mengirim notifikasi ke Expo Push Service',
            errorCode: ticket?.details?.error || 'EXPO_ERROR',
          });
        }
      });
    } catch (err: any) {
      logger.warn('PUSH', `Gagal menghubungi Expo Push API: ${err?.message || err}`);
      for (const msg of chunk) {
        results.push({
          to: msg.to,
          status: 'error',
          message: err?.message || 'Network error menghubungi Expo Push API',
          errorCode: 'NETWORK_ERROR',
        });
      }
    }
  }

  return results;
}

let activeTransport: ExpoPushTransport = defaultHttpTransport;

export const ExpoPushClient = {
  async send(messages: ExpoPushMessage[]): Promise<ExpoPushTicketResult[]> {
    return activeTransport(messages);
  },

  setTransportForTest(customTransport: ExpoPushTransport | null): void {
    activeTransport = customTransport ?? defaultHttpTransport;
  },
};

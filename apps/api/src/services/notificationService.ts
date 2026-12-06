import { query } from '../config/db.js';
import { env } from '../config/env.js';
import { hasPermission } from '../config/rbac.js';
import type { UserRole } from '../types/auth.js';
import { AppHttpError } from '../utils/errors.js';
import { isValidUuid } from '../utils/idempotency.js';
import { logger } from '../utils/logger.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { roundStockQty } from '../validators/stockValidator.js';
import {
  validateNotificationPreferencesInput,
  validateRegisterPushTokenInput,
  validateRevokePushTokenInput,
  type NotificationCategory,
} from '../validators/notificationValidator.js';
import { ExpoPushClient, type ExpoPushMessage } from './expoPushClient.js';
import { canApproveOpname } from './stockOpnameService.js';

export interface NotificationPreferencesRecord {
  user_id: string;
  stock_out_enabled: boolean;
  stock_low_enabled: boolean;
  reservation_overdue_enabled: boolean;
  reservation_due_soon_enabled: boolean;
  opname_approval_enabled: boolean;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  updated_at: string | null;
}

interface AlertCandidate {
  category: Exclude<NotificationCategory, 'SYSTEM_TEST'>;
  dedupeKey: string;
  title: string;
  body: string;
  deepLink: string;
  payload: Record<string, unknown>;
}

const DEFAULT_PREFS = {
  stock_out_enabled: true,
  stock_low_enabled: true,
  reservation_overdue_enabled: true,
  reservation_due_soon_enabled: true,
  opname_approval_enabled: true,
  quiet_hours_start: '21:00' as string | null,
  quiet_hours_end: '07:00' as string | null,
};

function parseMinutes(hhmm: string | null | undefined): number | null {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const parts = hhmm.trim().split(':');
  if (parts.length !== 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return null;
  return h * 60 + m;
}

export function isWithinQuietHours(
  startHHMM: string | null | undefined,
  endHHMM: string | null | undefined,
  now = new Date()
): boolean {
  const start = parseMinutes(startHHMM);
  const end = parseMinutes(endHHMM);
  if (start === null || end === null || start === end) return false;

  const current = now.getHours() * 60 + now.getMinutes();
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight quiet hours (mis. 21:00 -> 07:00)
  return current >= start || current < end;
}

export class NotificationService {
  static async listUserTokens(userId: string) {
    const res = await query(
      `SELECT id, expo_push_token, platform, device_name, app_version,
              is_active, last_seen_at, last_error, created_at, updated_at
       FROM user_push_tokens
       WHERE user_id = $1
       ORDER BY is_active DESC, last_seen_at DESC`,
      [userId]
    );
    return res.rows.map((r: any) => ({
      id: r.id,
      expo_push_token: r.expo_push_token,
      platform: r.platform,
      device_name: r.device_name ?? null,
      app_version: r.app_version ?? null,
      is_active: Boolean(r.is_active),
      last_seen_at: new Date(r.last_seen_at).toISOString(),
      last_error: r.last_error ?? null,
      created_at: new Date(r.created_at).toISOString(),
      updated_at: new Date(r.updated_at).toISOString(),
    }));
  }

  /**
   * Registrasi / perbarui Expo Push Token.
   * Jika perangkat yang sama berganti akun operator, kepemilikan token dipindahkan ke user aktif.
   */
  static async registerToken(userId: string, rawInput: unknown) {
    const input = validateRegisterPushTokenInput(rawInput);

    const existing = await query(
      'SELECT id FROM user_push_tokens WHERE expo_push_token = $1 LIMIT 1',
      [input.expo_push_token]
    );

    if (existing.rows.length > 0) {
      const id = existing.rows[0].id as string;
      const updated = await query(
        `UPDATE user_push_tokens
         SET user_id = $2,
             platform = $3,
             device_name = COALESCE($4, device_name),
             app_version = COALESCE($5, app_version),
             is_active = TRUE,
             last_error = NULL,
             last_seen_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING id, user_id, expo_push_token, platform, device_name, app_version,
                   is_active, last_seen_at, last_error, created_at, updated_at`,
        [id, userId, input.platform, input.device_name ?? null, input.app_version ?? null]
      );
      return updated.rows[0];
    }

    const id = generateUUIDv7();
    const inserted = await query(
      `INSERT INTO user_push_tokens (
         id, user_id, expo_push_token, platform, device_name, app_version, is_active
       ) VALUES ($1, $2, $3, $4, $5, $6, TRUE)
       RETURNING id, user_id, expo_push_token, platform, device_name, app_version,
                 is_active, last_seen_at, last_error, created_at, updated_at`,
      [id, userId, input.expo_push_token, input.platform, input.device_name ?? null, input.app_version ?? null]
    );
    return inserted.rows[0];
  }

  static async revokeToken(userId: string, rawInput: unknown) {
    const input = validateRevokePushTokenInput(rawInput);
    const res = await query(
      `UPDATE user_push_tokens
       SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP
       WHERE expo_push_token = $1 AND user_id = $2
       RETURNING id`,
      [input.expo_push_token, userId]
    );
    return {
      revoked: (res.rowCount ?? 0) > 0,
      expo_push_token: input.expo_push_token,
    };
  }

  static async getPreferences(userId: string): Promise<NotificationPreferencesRecord> {
    const res = await query(
      'SELECT * FROM user_notification_preferences WHERE user_id = $1 LIMIT 1',
      [userId]
    );
    if (res.rows.length === 0) {
      return {
        user_id: userId,
        ...DEFAULT_PREFS,
        updated_at: null,
      };
    }
    const r = res.rows[0];
    return {
      user_id: r.user_id,
      stock_out_enabled: Boolean(r.stock_out_enabled),
      stock_low_enabled: Boolean(r.stock_low_enabled),
      reservation_overdue_enabled: Boolean(r.reservation_overdue_enabled),
      reservation_due_soon_enabled: Boolean(r.reservation_due_soon_enabled),
      opname_approval_enabled: Boolean(r.opname_approval_enabled),
      quiet_hours_start: r.quiet_hours_start ?? null,
      quiet_hours_end: r.quiet_hours_end ?? null,
      updated_at: r.updated_at ? new Date(r.updated_at).toISOString() : null,
    };
  }

  static async updatePreferences(
    userId: string,
    rawInput: unknown
  ): Promise<NotificationPreferencesRecord> {
    const patch = validateNotificationPreferencesInput(rawInput);
    const current = await this.getPreferences(userId);
    const merged = {
      stock_out_enabled: patch.stock_out_enabled ?? current.stock_out_enabled,
      stock_low_enabled: patch.stock_low_enabled ?? current.stock_low_enabled,
      reservation_overdue_enabled:
        patch.reservation_overdue_enabled ?? current.reservation_overdue_enabled,
      reservation_due_soon_enabled:
        patch.reservation_due_soon_enabled ?? current.reservation_due_soon_enabled,
      opname_approval_enabled: patch.opname_approval_enabled ?? current.opname_approval_enabled,
      quiet_hours_start:
        patch.quiet_hours_start !== undefined
          ? patch.quiet_hours_start
          : current.quiet_hours_start,
      quiet_hours_end:
        patch.quiet_hours_end !== undefined ? patch.quiet_hours_end : current.quiet_hours_end,
    };

    await query(
      `INSERT INTO user_notification_preferences (
         user_id, stock_out_enabled, stock_low_enabled,
         reservation_overdue_enabled, reservation_due_soon_enabled,
         opname_approval_enabled, quiet_hours_start, quiet_hours_end, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)
       ON CONFLICT (user_id) DO UPDATE SET
         stock_out_enabled = EXCLUDED.stock_out_enabled,
         stock_low_enabled = EXCLUDED.stock_low_enabled,
         reservation_overdue_enabled = EXCLUDED.reservation_overdue_enabled,
         reservation_due_soon_enabled = EXCLUDED.reservation_due_soon_enabled,
         opname_approval_enabled = EXCLUDED.opname_approval_enabled,
         quiet_hours_start = EXCLUDED.quiet_hours_start,
         quiet_hours_end = EXCLUDED.quiet_hours_end,
         updated_at = CURRENT_TIMESTAMP`,
      [
        userId,
        merged.stock_out_enabled,
        merged.stock_low_enabled,
        merged.reservation_overdue_enabled,
        merged.reservation_due_soon_enabled,
        merged.opname_approval_enabled,
        merged.quiet_hours_start,
        merged.quiet_hours_end,
      ]
    );

    return this.getPreferences(userId);
  }

  static async getUnreadCount(userId: string) {
    const res = await query(
      `SELECT COUNT(*)::int AS unread_count
       FROM notification_logs
       WHERE user_id = $1 AND read_at IS NULL`,
      [userId]
    );
    const tokRes = await query(
      `SELECT COUNT(*)::int AS active_tokens
       FROM user_push_tokens
       WHERE user_id = $1 AND is_active = TRUE`,
      [userId]
    );
    return {
      unread_count: Number(res.rows[0]?.unread_count || 0),
      active_tokens_count: Number(tokRes.rows[0]?.active_tokens || 0),
    };
  }

  static async listNotifications(
    userId: string,
    filters?: {
      category?: string;
      unreadOnly?: boolean;
      limit?: number;
      offset?: number;
    }
  ) {
    const params: any[] = [userId];
    const conditions: string[] = ['user_id = $1'];

    if (filters?.unreadOnly) {
      conditions.push('read_at IS NULL');
    }
    if (filters?.category && filters.category.toUpperCase() !== 'ALL') {
      const cat = filters.category.trim().toUpperCase();
      if (cat === 'STOCK') {
        conditions.push(`category IN ('STOCK_OUT', 'STOCK_LOW')`);
      } else if (cat === 'RESERVATION') {
        conditions.push(`category IN ('RESERVATION_OVERDUE', 'RESERVATION_DUE_SOON')`);
      } else {
        params.push(cat);
        conditions.push(`category = $${params.length}`);
      }
    }

    const where = `WHERE ${conditions.join(' AND ')}`;
    const limit = Math.min(Math.max(Number(filters?.limit) || 40, 1), 100);
    const offset = Math.max(Number(filters?.offset) || 0, 0);

    const countRes = await query(
      `SELECT COUNT(*)::int AS total FROM notification_logs ${where}`,
      params
    );
    const unreadRes = await query(
      `SELECT COUNT(*)::int AS unread FROM notification_logs WHERE user_id = $1 AND read_at IS NULL`,
      [userId]
    );
    const rowsRes = await query(
      `SELECT * FROM notification_logs ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );

    const items = rowsRes.rows.map((r: any) => ({
      id: r.id,
      category: r.category as NotificationCategory,
      title: r.title,
      body: r.body,
      deep_link: r.deep_link ?? null,
      payload: r.payload || {},
      delivery_status: r.delivery_status,
      is_read: r.read_at !== null,
      read_at: r.read_at ? new Date(r.read_at).toISOString() : null,
      created_at: new Date(r.created_at).toISOString(),
    }));

    return {
      items,
      total: Number(countRes.rows[0]?.total || 0),
      unread_count: Number(unreadRes.rows[0]?.unread || 0),
      limit,
      offset,
    };
  }

  static async markAsRead(userId: string, notificationId: string) {
    if (!isValidUuid(notificationId)) {
      throw new AppHttpError(400, 'Format ID notifikasi tidak valid.', 'INVALID_NOTIFICATION_ID');
    }
    const res = await query(
      `UPDATE notification_logs
       SET read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
       WHERE id = $1 AND user_id = $2
       RETURNING id, read_at`,
      [notificationId.trim(), userId]
    );
    if (res.rows.length === 0) {
      throw new AppHttpError(404, 'Notifikasi tidak ditemukan.', 'NOTIFICATION_NOT_FOUND');
    }
    return {
      id: res.rows[0].id,
      read_at: new Date(res.rows[0].read_at).toISOString(),
    };
  }

  static async markAllAsRead(userId: string) {
    const res = await query(
      `UPDATE notification_logs
       SET read_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND read_at IS NULL`,
      [userId]
    );
    return { marked_count: res.rowCount ?? 0 };
  }

  /**
   * Kirim notifikasi uji instan ke semua perangkat aktif milik user ini + simpan ke inbox.
   */
  static async sendTestNotification(userId: string, fullName: string) {
    const tokensRes = await query(
      `SELECT expo_push_token FROM user_push_tokens
       WHERE user_id = $1 AND is_active = TRUE`,
      [userId]
    );
    const tokens = tokensRes.rows.map((r: any) => r.expo_push_token as string);

    const logId = generateUUIDv7();
    const title = 'Uji Notifikasi UD Sahabat Gudang';
    const body = `Halo ${fullName}, jalur notifikasi alert gudang aktif dan siap menerima peringatan stok kritis & titipan.`;
    const deepLink = '/notifications';

    let deliveryStatus = tokens.length > 0 ? 'PENDING' : 'NO_TOKEN';
    let ticketId: string | null = null;
    let errMsg: string | null = null;
    let sentCount = 0;

    if (tokens.length > 0) {
      const tickets = await ExpoPushClient.send(
        tokens.map((to) => ({
          to,
          title,
          body,
          sound: 'default',
          priority: 'high',
          channelId: 'warehouse-alerts',
          data: {
            notification_id: logId,
            category: 'SYSTEM_TEST',
            deep_link: deepLink,
          },
        }))
      );

      for (const t of tickets) {
        if (t.status === 'ok') {
          sentCount++;
          if (!ticketId && t.id) ticketId = t.id;
        } else {
          errMsg = t.message || t.errorCode || 'Push error';
          if (t.errorCode === 'DeviceNotRegistered') {
            await this.deactivateToken(t.to, t.message || 'DeviceNotRegistered');
          }
        }
      }

      deliveryStatus = sentCount > 0 ? 'SENT' : 'FAILED';
    }

    await query(
      `INSERT INTO notification_logs (
         id, user_id, category, dedupe_key, title, body, deep_link,
         payload, delivery_status, expo_ticket_id, error_message
       ) VALUES ($1, $2, 'SYSTEM_TEST', $3, $4, $5, $6, $7::jsonb, $8, $9, $10)`,
      [
        logId,
        userId,
        `test:${logId}`,
        title,
        body,
        deepLink,
        JSON.stringify({ type: 'test' }),
        deliveryStatus,
        ticketId,
        errMsg,
      ]
    );

    return {
      notification_id: logId,
      tokens_targeted: tokens.length,
      tokens_sent: sentCount,
      delivery_status: deliveryStatus,
      error_message: errMsg,
    };
  }

  /**
   * Pindai seluruh kondisi kritis (Stok Habis/Menipis, Titipan Overdue/Due Soon, Opname Pending Approval)
   * lalu kirim ke user yang berhak sesuai RBAC, preferensi, quiet hours, dan cooldown anti-spam.
   */
  static async runAlertScanAndDispatch(options?: {
    ignoreQuietHours?: boolean;
    forceCooldown?: boolean;
    now?: Date;
  }) {
    const now = options?.now ?? new Date();
    const cooldownHours = env.pushNotifications.cooldownHours;

    // 1. Kumpulkan kandidat alert aktif dari DB
    const candidates = await this.collectAlertCandidates();
    if (candidates.length === 0) {
      return {
        candidates_found: 0,
        logs_created: 0,
        push_messages_sent: 0,
        push_messages_failed: 0,
        skipped_cooldown: 0,
        skipped_quiet_hours: 0,
      };
    }

    // 2. Ambil seluruh user aktif + preferensi + push tokens
    const usersRes = await query(`
      SELECT
        u.id,
        u.username,
        u.full_name,
        u.role,
        p.stock_out_enabled,
        p.stock_low_enabled,
        p.reservation_overdue_enabled,
        p.reservation_due_soon_enabled,
        p.opname_approval_enabled,
        p.quiet_hours_start,
        p.quiet_hours_end
      FROM users u
      LEFT JOIN user_notification_preferences p ON p.user_id = u.id
      WHERE u.is_active = TRUE
    `);

    const tokensRes = await query(`
      SELECT user_id, expo_push_token
      FROM user_push_tokens
      WHERE is_active = TRUE
    `);
    const tokensByUser = new Map<string, string[]>();
    for (const row of tokensRes.rows) {
      const list = tokensByUser.get(row.user_id) || [];
      list.push(row.expo_push_token);
      tokensByUser.set(row.user_id, list);
    }

    // 3. Ambil dedupe_key yang masih dalam masa cooldown
    const recentDedupeSet = new Set<string>();
    if (!options?.forceCooldown) {
      const recentRes = await query(
        `SELECT user_id, dedupe_key
         FROM notification_logs
         WHERE created_at >= (CURRENT_TIMESTAMP - ($1 || ' hours')::interval)`,
        [String(cooldownHours)]
      );
      for (const r of recentRes.rows) {
        recentDedupeSet.add(`${r.user_id}::${r.dedupe_key}`);
      }
    }

    let logsCreated = 0;
    let skippedCooldown = 0;
    let skippedQuietHours = 0;
    const pendingDispatches: Array<{
      logId: string;
      message: ExpoPushMessage;
    }> = [];

    for (const u of usersRes.rows) {
      const role = u.role as UserRole;
      const canStock = hasPermission(role, 'stock:read');
      const canRes = hasPermission(role, 'reservations:read');
      const canApprove = canApproveOpname(role);

      const prefs = {
        stock_out_enabled: u.stock_out_enabled ?? DEFAULT_PREFS.stock_out_enabled,
        stock_low_enabled: u.stock_low_enabled ?? DEFAULT_PREFS.stock_low_enabled,
        reservation_overdue_enabled:
          u.reservation_overdue_enabled ?? DEFAULT_PREFS.reservation_overdue_enabled,
        reservation_due_soon_enabled:
          u.reservation_due_soon_enabled ?? DEFAULT_PREFS.reservation_due_soon_enabled,
        opname_approval_enabled:
          u.opname_approval_enabled ?? DEFAULT_PREFS.opname_approval_enabled,
        quiet_hours_start:
          u.quiet_hours_start !== undefined ? u.quiet_hours_start : DEFAULT_PREFS.quiet_hours_start,
        quiet_hours_end:
          u.quiet_hours_end !== undefined ? u.quiet_hours_end : DEFAULT_PREFS.quiet_hours_end,
      };

      const inQuiet =
        !options?.ignoreQuietHours &&
        isWithinQuietHours(prefs.quiet_hours_start, prefs.quiet_hours_end, now);

      const userTokens = tokensByUser.get(u.id) || [];

      for (const cand of candidates) {
        if (!this.isUserEligibleForCategory(cand.category, { canStock, canRes, canApprove }, prefs)) {
          continue;
        }

        const dedupeComposite = `${u.id}::${cand.dedupeKey}`;
        if (recentDedupeSet.has(dedupeComposite)) {
          skippedCooldown++;
          continue;
        }
        recentDedupeSet.add(dedupeComposite);

        const logId = generateUUIDv7();
        const initialStatus = inQuiet
          ? 'SKIPPED_QUIET'
          : userTokens.length > 0
            ? 'PENDING'
            : 'NO_TOKEN';

        if (inQuiet) {
          skippedQuietHours++;
        }

        await query(
          `INSERT INTO notification_logs (
             id, user_id, category, dedupe_key, title, body, deep_link,
             payload, delivery_status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
          [
            logId,
            u.id,
            cand.category,
            cand.dedupeKey,
            cand.title,
            cand.body,
            cand.deepLink,
            JSON.stringify(cand.payload),
            initialStatus,
          ]
        );
        logsCreated++;

        if (!inQuiet && userTokens.length > 0) {
          for (const token of userTokens) {
            pendingDispatches.push({
              logId,
              message: {
                to: token,
                title: cand.title,
                body: cand.body,
                sound: 'default',
                priority: 'high',
                channelId: 'warehouse-alerts',
                data: {
                  notification_id: logId,
                  category: cand.category,
                  deep_link: cand.deepLink,
                  ...cand.payload,
                },
              },
            });
          }
        }
      }
    }

    let pushSent = 0;
    let pushFailed = 0;

    if (pendingDispatches.length > 0) {
      const tickets = await ExpoPushClient.send(pendingDispatches.map((d) => d.message));
      const deactivatedInBatch = new Set<string>();
      const logOutcome = new Map<
        string,
        { sent: boolean; ticketId: string | null; error: string | null }
      >();

      for (let i = 0; i < pendingDispatches.length; i++) {
        const dispatch = pendingDispatches[i];
        const ticket = tickets[i];
        const prev = logOutcome.get(dispatch.logId) || {
          sent: false,
          ticketId: null,
          error: null,
        };

        if (ticket?.status === 'ok') {
          pushSent++;
          prev.sent = true;
          if (!prev.ticketId && ticket.id) prev.ticketId = ticket.id;
        } else {
          pushFailed++;
          prev.error = ticket?.message || ticket?.errorCode || 'Push failed';
          if (
            ticket?.errorCode === 'DeviceNotRegistered' &&
            !deactivatedInBatch.has(dispatch.message.to)
          ) {
            deactivatedInBatch.add(dispatch.message.to);
            await this.deactivateToken(dispatch.message.to, prev.error);
          }
        }
        logOutcome.set(dispatch.logId, prev);
      }

      for (const [logId, outcome] of logOutcome.entries()) {
        await query(
          `UPDATE notification_logs
           SET delivery_status = $2,
               expo_ticket_id = COALESCE($3, expo_ticket_id),
               error_message = $4
           WHERE id = $1`,
          [logId, outcome.sent ? 'SENT' : 'FAILED', outcome.ticketId, outcome.sent ? null : outcome.error]
        );
      }
    }

    return {
      candidates_found: candidates.length,
      logs_created: logsCreated,
      push_messages_sent: pushSent,
      push_messages_failed: pushFailed,
      skipped_cooldown: skippedCooldown,
      skipped_quiet_hours: skippedQuietHours,
    };
  }

  private static isUserEligibleForCategory(
    category: AlertCandidate['category'],
    caps: { canStock: boolean; canRes: boolean; canApprove: boolean },
    prefs: typeof DEFAULT_PREFS
  ): boolean {
    switch (category) {
      case 'STOCK_OUT':
        return caps.canStock && prefs.stock_out_enabled;
      case 'STOCK_LOW':
        return caps.canStock && prefs.stock_low_enabled;
      case 'RESERVATION_OVERDUE':
        return caps.canRes && prefs.reservation_overdue_enabled;
      case 'RESERVATION_DUE_SOON':
        return caps.canRes && prefs.reservation_due_soon_enabled;
      case 'OPNAME_PENDING_APPROVAL':
        return caps.canApprove && prefs.opname_approval_enabled;
      default:
        return false;
    }
  }

  private static async deactivateToken(token: string, reason: string) {
    try {
      await query(
        `UPDATE user_push_tokens
         SET is_active = FALSE, last_error = $2, updated_at = CURRENT_TIMESTAMP
         WHERE expo_push_token = $1`,
        [token, reason.slice(0, 500)]
      );
      logger.warn('PUSH', `Menonaktifkan Expo push token tidak terdaftar: ${token.slice(0, 28)}...`);
    } catch {
      // ignore cleanup error
    }
  }

  private static async collectAlertCandidates(): Promise<AlertCandidate[]> {
    const candidates: AlertCandidate[] = [];

    // 1. Varian Stok Habis & Menipis (bebas jual <= 0 atau <= min_stock)
    const stockRes = await query(`
      SELECT
        pv.id AS variant_id,
        pv.variant_name,
        pv.sku,
        pv.current_stock,
        COALESCE(pv.reserved_stock, 0) AS reserved_stock,
        pv.min_stock,
        p.name AS product_name,
        COALESCE(
          (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE ORDER BY vu.created_at ASC LIMIT 1),
          'Unit'
        ) AS base_unit
      FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      WHERE p.is_active = TRUE
        AND pv.is_active = TRUE
        AND (pv.current_stock - COALESCE(pv.reserved_stock, 0)) <= pv.min_stock
      ORDER BY (pv.current_stock - COALESCE(pv.reserved_stock, 0)) ASC, p.name ASC
      LIMIT 25
    `);

    for (const r of stockRes.rows) {
      const avail = roundStockQty(Number(r.current_stock || 0) - Number(r.reserved_stock || 0));
      const minStock = roundStockQty(Number(r.min_stock || 0));
      const isOut = avail <= 0;
      const category = isOut ? 'STOCK_OUT' : 'STOCK_LOW';
      const label = `${r.product_name} (${r.variant_name})`;
      candidates.push({
        category,
        dedupeKey: `${category}:${r.variant_id}`,
        title: isOut ? `Stok Habis: ${r.product_name}` : `Stok Menipis: ${r.product_name}`,
        body: isOut
          ? `${label} (SKU ${r.sku}) bebas jual 0 ${r.base_unit}. Segera jadwalkan restock.`
          : `${label} sisa bebas jual ${avail} ${r.base_unit} (batas min. ${minStock} ${r.base_unit}).`,
        deepLink: `udsahabat://v/${r.variant_id}`,
        payload: {
          variant_id: r.variant_id,
          sku: r.sku,
          available_stock: avail,
          min_stock: minStock,
        },
      });
    }

    // 2. Titipan Barang Overdue & Due Soon (<= 24 jam)
    const resRows = await query(`
      SELECT
        sr.id,
        sr.reservation_code,
        sr.customer_name,
        sr.pickup_deadline,
        sr.status,
        (sr.pickup_deadline < CURRENT_TIMESTAMP) AS is_overdue
      FROM stock_reservations sr
      WHERE sr.status IN ('PENDING', 'PARTIAL')
        AND sr.pickup_deadline <= (CURRENT_TIMESTAMP + INTERVAL '24 hours')
      ORDER BY sr.pickup_deadline ASC
      LIMIT 25
    `);

    for (const r of resRows.rows) {
      const isOverdue = Boolean(r.is_overdue);
      const category = isOverdue ? 'RESERVATION_OVERDUE' : 'RESERVATION_DUE_SOON';
      candidates.push({
        category,
        dedupeKey: `${category}:${r.reservation_code}`,
        title: isOverdue
          ? `Titipan Overdue: ${r.reservation_code}`
          : `Titipan Segera Jatuh Tempo: ${r.reservation_code}`,
        body: isOverdue
          ? `Titipan a.n. ${r.customer_name} sudah melewati batas waktu ambil. Hubungi pelanggan atau cek gudang.`
          : `Titipan a.n. ${r.customer_name} jatuh tempo dalam < 24 jam. Siapkan muatan pengambilan.`,
        deepLink: `udsahabat://r/${r.reservation_code}`,
        payload: {
          reservation_id: r.id,
          reservation_code: r.reservation_code,
          customer_name: r.customer_name,
        },
      });
    }

    // 3. Sesi Stock Opname Menunggu Approval (Issue #16)
    const opnRows = await query(`
      SELECT id, session_code, title, submitted_by_name
      FROM stock_opname_sessions
      WHERE status = 'PENDING_APPROVAL'
      ORDER BY submitted_at ASC
      LIMIT 15
    `);

    for (const r of opnRows.rows) {
      candidates.push({
        category: 'OPNAME_PENDING_APPROVAL',
        dedupeKey: `OPNAME_PENDING_APPROVAL:${r.id}`,
        title: `Approval Opname: ${r.session_code}`,
        body: `${r.title} disubmit oleh ${r.submitted_by_name || 'Staf Gudang'} dan menunggu persetujuan selisih.`,
        deepLink: `/opname/${r.id}`,
        payload: {
          session_id: r.id,
          session_code: r.session_code,
        },
      });
    }

    return candidates;
  }
}

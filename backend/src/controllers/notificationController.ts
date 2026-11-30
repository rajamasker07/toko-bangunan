import type { Request, Response } from 'express';
import { env } from '../config/env.js';
import { NotificationService } from '../services/notificationService.js';
import { canApproveOpname } from '../services/stockOpnameService.js';
import { AppHttpError, sendErrorResponse } from '../utils/errors.js';

export class NotificationController {
  static async list(req: Request, res: Response) {
    try {
      const { category, unreadOnly, limit, offset } = req.query;
      const data = await NotificationService.listNotifications(req.user!.id, {
        category: typeof category === 'string' ? category : undefined,
        unreadOnly: unreadOnly === 'true' || unreadOnly === '1',
        limit: limit !== undefined ? Number(limit) : undefined,
        offset: offset !== undefined ? Number(offset) : undefined,
      });
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async unreadCount(req: Request, res: Response) {
    try {
      const data = await NotificationService.getUnreadCount(req.user!.id);
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async markAsRead(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const data = await NotificationService.markAsRead(req.user!.id, id);
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async markAllAsRead(req: Request, res: Response) {
    try {
      const data = await NotificationService.markAllAsRead(req.user!.id);
      res.json({
        success: true,
        data,
        message: 'Seluruh notifikasi ditandai sudah dibaca.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async listTokens(req: Request, res: Response) {
    try {
      const data = await NotificationService.listUserTokens(req.user!.id);
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async registerToken(req: Request, res: Response) {
    try {
      const data = await NotificationService.registerToken(req.user!.id, req.body);
      res.status(201).json({
        success: true,
        data,
        message: 'Token push notification perangkat berhasil didaftarkan.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async revokeToken(req: Request, res: Response) {
    try {
      const rawToken =
        req.body?.expo_push_token ??
        req.query?.expo_push_token ??
        req.query?.token;
      const data = await NotificationService.revokeToken(req.user!.id, {
        expo_push_token: rawToken,
      });
      res.json({
        success: true,
        data,
        message: 'Token push notification perangkat berhasil dicabut.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async getPreferences(req: Request, res: Response) {
    try {
      const data = await NotificationService.getPreferences(req.user!.id);
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async updatePreferences(req: Request, res: Response) {
    try {
      const data = await NotificationService.updatePreferences(req.user!.id, req.body);
      res.json({
        success: true,
        data,
        message: 'Preferensi notifikasi berhasil disimpan.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async sendTest(req: Request, res: Response) {
    try {
      if (env.isProduction) {
        throw new AppHttpError(
          404,
          'Endpoint uji notifikasi tidak tersedia pada mode production.',
          'NOT_FOUND'
        );
      }

      const data = await NotificationService.sendTestNotification(
        req.user!.id,
        req.user!.full_name
      );
      res.json({
        success: true,
        data,
        message:
          data.tokens_targeted > 0
            ? `Notifikasi uji dikirim ke ${data.tokens_sent}/${data.tokens_targeted} perangkat.`
            : 'Notifikasi uji tersimpan di kotak masuk aplikasi (belum ada push token Expo Dev Build terdaftar).',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async runCheck(req: Request, res: Response) {
    try {
      if (!canApproveOpname(req.user!.role)) {
        throw new AppHttpError(
          403,
          'Hanya Admin atau Owner yang dapat memicu pemindaian alert notifikasi secara manual.',
          'ADMIN_ONLY'
        );
      }

      const ignoreQuietHours = req.body?.ignore_quiet_hours !== false;
      const forceCooldown = Boolean(req.body?.force_cooldown);
      const data = await NotificationService.runAlertScanAndDispatch({
        ignoreQuietHours,
        forceCooldown,
      });
      res.json({
        success: true,
        data,
        message: `Pemindaian selesai: ${data.candidates_found} kondisi terdeteksi, ${data.logs_created} alert baru dicatat.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

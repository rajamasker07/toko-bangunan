import type { Request, Response } from 'express';
import { AuthService } from '../services/authService.js';
import { sendErrorResponse } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import {
  changePasswordSchema,
  formatZodError,
  loginSchema,
  refreshTokenSchema,
  updateProfileSchema,
} from '../validators/authValidator.js';

export class AuthController {
  static async login(req: Request, res: Response): Promise<void> {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      logger.warn('AUTH', 'Login gagal: input data tidak valid', { error: formatZodError(parsed.error) });
      res.status(400).json({ success: false, message: formatZodError(parsed.error) });
      return;
    }

    try {
      const result = await AuthService.login(parsed.data.identifier, parsed.data.password, {
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip || req.socket.remoteAddress,
      });

      logger.info('AUTH', `User "${result.user.username}" (${result.user.role}) berhasil login`, {
        userId: result.user.id,
        role: result.user.role,
      });

      res.json({
        success: true,
        message: 'Login berhasil',
        data: result,
      });
    } catch (err: any) {
      logger.warn('AUTH', `Percobaan login gagal untuk "${parsed.data.identifier}": ${err?.message || 'Unauthorized'}`, {
        identifier: parsed.data.identifier,
        ip: req.ip,
      });
      sendErrorResponse(res, err);
    }
  }

  static async refresh(req: Request, res: Response): Promise<void> {
    try {
      const parsed = refreshTokenSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ success: false, message: formatZodError(parsed.error) });
        return;
      }

      const result = await AuthService.refresh(parsed.data.refresh_token);
      res.json({
        success: true,
        message: 'Sesi berhasil diperbarui',
        data: result,
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }

  static async logout(req: Request, res: Response): Promise<void> {
    try {
      await AuthService.logout(req.user!.session_id);
      res.json({ success: true, message: 'Logout berhasil' });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }

  static async logoutAll(req: Request, res: Response): Promise<void> {
    try {
      await AuthService.logoutAll(req.user!.id);
      res.json({
        success: true,
        message: 'Seluruh sesi perangkat berhasil dihentikan',
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }

  static async me(req: Request, res: Response): Promise<void> {
    try {
      const result = await AuthService.getMe(req.user!.id);
      res.json({ success: true, data: result });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }

  static async updateProfile(req: Request, res: Response): Promise<void> {
    try {
      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ success: false, message: formatZodError(parsed.error) });
        return;
      }

      const user = await AuthService.updateProfile(req.user!.id, parsed.data);
      res.json({
        success: true,
        message: 'Profil berhasil diperbarui',
        data: user,
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }

  static async changePassword(req: Request, res: Response): Promise<void> {
    try {
      const parsed = changePasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ success: false, message: formatZodError(parsed.error) });
        return;
      }

      const result = await AuthService.changePassword(
        req.user!.id,
        req.user!.session_id,
        parsed.data,
        {
          userAgent: req.headers['user-agent'],
          ipAddress: req.ip || req.socket.remoteAddress,
        }
      );

      res.json({
        success: true,
        message: 'Password berhasil diperbarui',
        data: result,
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }

  static async getShiftPinStatus(req: Request, res: Response): Promise<void> {
    try {
      const data = await AuthService.getShiftPinStatus(req.user!.id);
      res.json({ success: true, data });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }

  static async setShiftPin(req: Request, res: Response): Promise<void> {
    try {
      const currentPassword = String(req.body?.current_password ?? '');
      const data = await AuthService.setShiftPin(req.user!.id, currentPassword, req.body?.pin);
      res.json({
        success: true,
        message: 'Shift PIN 6 digit berhasil disimpan.',
        data,
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }

  static async removeShiftPin(req: Request, res: Response): Promise<void> {
    try {
      const currentPassword = String(req.body?.current_password ?? '');
      const data = await AuthService.removeShiftPin(req.user!.id, currentPassword);
      res.json({
        success: true,
        message: 'Shift PIN berhasil dinonaktifkan.',
        data,
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }

  static async listShiftOperators(_req: Request, res: Response): Promise<void> {
    try {
      const data = await AuthService.listShiftOperators();
      res.json({ success: true, data });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }

  static async switchOperatorByPin(req: Request, res: Response): Promise<void> {
    try {
      const username = String(req.body?.username ?? req.body?.identifier ?? '');
      const result = await AuthService.switchOperatorByPin(username, req.body?.pin, {
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip || req.socket.remoteAddress,
        previousSessionId: req.user?.session_id,
      });

      logger.info(
        'AUTH',
        `Ganti operator shift via PIN: "${req.user?.username}" -> "${result.user.username}" (${result.user.role})`,
        {
          fromUserId: req.user?.id,
          toUserId: result.user.id,
          role: result.user.role,
        }
      );

      res.json({
        success: true,
        message: `Berhasil beralih ke operator ${result.user.full_name}`,
        data: result,
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  }
}

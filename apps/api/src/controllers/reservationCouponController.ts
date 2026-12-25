import type { Request, Response } from 'express';
import { ReservationCouponService } from '../services/reservationCouponService.js';
import { sendErrorResponse } from '../utils/errors.js';
import { resolveIdempotencyKey } from '../utils/idempotency.js';

function resolveActor(req: Request): { userId: string | null; fullName: string } {
  const userId = req.user?.id ?? null;
  const fullName =
    (req.user?.full_name || req.user?.username || 'Admin').trim().slice(0, 100) || 'Admin';
  return { userId, fullName };
}

export class ReservationCouponController {
  static async getConfig(_req: Request, res: Response) {
    try {
      const data = await ReservationCouponService.getConfig();
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async updateConfig(req: Request, res: Response) {
    try {
      const actor = resolveActor(req);
      const data = await ReservationCouponService.updateConfig(
        req.body?.ttl_hours,
        actor.userId
      );
      res.json({
        success: true,
        data,
        message: `Masa berlaku kupon pengambilan titipan (KPT-...) diperbarui menjadi ${data.ttl_hours} jam.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async issue(req: Request, res: Response) {
    try {
      const actor = resolveActor(req);
      const idempotencyKey = resolveIdempotencyKey(req);
      const created = await ReservationCouponService.issueCoupon(
        String(req.params.id ?? ''),
        {
          ...(req.body || {}),
          ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
        },
        actor
      );
      const isReplayed = Boolean((created as any)?._idempotent_replayed);
      if (typeof res.setHeader === 'function') {
        res.setHeader('X-Idempotent-Replayed', isReplayed ? 'true' : 'false');
      }
      res.status(isReplayed ? 200 : 201).json({
        success: true,
        data: created,
        message: `Kupon pengambilan gudang ${created.coupon_code} berhasil diterbitkan.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async list(req: Request, res: Response) {
    try {
      const result = await ReservationCouponService.listCoupons({
        status: req.query.status as any,
        siteId:
          typeof (req.query.siteId ?? req.query.site_id) === 'string'
            ? String(req.query.siteId ?? req.query.site_id)
            : undefined,
        reservationId:
          typeof (req.query.reservationId ?? req.query.reservation_id) === 'string'
            ? String(req.query.reservationId ?? req.query.reservation_id)
            : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        dateFrom:
          typeof (req.query.dateFrom ?? req.query.date_from) === 'string'
            ? String(req.query.dateFrom ?? req.query.date_from)
            : undefined,
        dateTo:
          typeof (req.query.dateTo ?? req.query.date_to) === 'string'
            ? String(req.query.dateTo ?? req.query.date_to)
            : undefined,
        page: req.query.page ? Number(req.query.page) : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      });
      res.json({ success: true, ...result });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async getById(req: Request, res: Response) {
    try {
      const coupon = await ReservationCouponService.getCouponById(String(req.params.id ?? ''));
      if (!coupon) {
        res.status(404).json({
          success: false,
          code: 'RESERVATION_COUPON_NOT_FOUND',
          message: 'Kupon pengambilan titipan tidak ditemukan.',
        });
        return;
      }
      res.json({ success: true, data: coupon });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async getByCode(req: Request, res: Response) {
    try {
      const coupon = await ReservationCouponService.getCouponByCode(String(req.params.code ?? ''));
      if (!coupon) {
        res.status(404).json({
          success: false,
          code: 'RESERVATION_COUPON_NOT_FOUND',
          message: 'Kupon pengambilan titipan dengan kode tersebut tidak ditemukan.',
        });
        return;
      }
      res.json({ success: true, data: coupon });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async cancel(req: Request, res: Response) {
    try {
      const actor = resolveActor(req);
      const reason = req.body?.cancel_reason ?? req.body?.reason ?? null;
      const cancelled = await ReservationCouponService.cancelCoupon(
        String(req.params.id ?? ''),
        typeof reason === 'string' ? reason : null,
        actor
      );
      res.json({
        success: true,
        data: cancelled,
        message: `Kupon ${cancelled.coupon_code} dibatalkan dan kunci saldo dikembalikan ke reservasi.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async redeem(req: Request, res: Response) {
    try {
      const actor = resolveActor(req);
      const idempotencyKey = resolveIdempotencyKey(req);
      const completed = await ReservationCouponService.redeemCoupon(
        String(req.params.id ?? ''),
        {
          ...(req.body || {}),
          ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
        },
        actor
      );
      const isReplayed = Boolean((completed as any)?._idempotent_replayed);
      if (typeof res.setHeader === 'function') {
        res.setHeader('X-Idempotent-Replayed', isReplayed ? 'true' : 'false');
      }
      res.json({
        success: true,
        data: completed,
        message: `Kupon ${completed.coupon_code} selesai ditebus dan stok fisik gudang telah dipotong.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

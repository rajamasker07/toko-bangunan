import type { Request, Response } from 'express';
import { AuthService } from '../services/authService.js';
import { ServiceOrderService } from '../services/serviceOrderService.js';
import { sendErrorResponse } from '../utils/errors.js';
import { resolveIdempotencyKey } from '../utils/idempotency.js';

function resolveActor(req: Request): { userId: string | null; fullName: string } {
  const userId = req.user?.id ?? null;
  const fullName =
    (req.user?.full_name || req.user?.username || 'Admin').trim().slice(0, 100) || 'Admin';
  return { userId, fullName };
}

export class ServiceOrderController {
  static async getConfig(_req: Request, res: Response) {
    try {
      const data = await ServiceOrderService.getConfig();
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async updateConfig(req: Request, res: Response) {
    try {
      const actor = resolveActor(req);
      const data = await ServiceOrderService.updateConfig(
        req.body?.soft_hold_ttl_minutes,
        actor.userId
      );
      res.json({
        success: true,
        data,
        message: `Durasi soft-hold nota pelayanan diperbarui menjadi ${data.soft_hold_ttl_minutes} menit.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async list(req: Request, res: Response) {
    try {
      const incompleteRaw = String(
        req.query.incompletePickupOnly ?? req.query.incomplete_pickup_only ?? ''
      )
        .trim()
        .toLowerCase();
      const result = await ServiceOrderService.listOrders({
        status: req.query.status as any,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        queueDate:
          typeof (req.query.queueDate ?? req.query.queue_date) === 'string'
            ? String(req.query.queueDate ?? req.query.queue_date)
            : undefined,
        dateFrom:
          typeof (req.query.dateFrom ?? req.query.date_from) === 'string'
            ? String(req.query.dateFrom ?? req.query.date_from)
            : undefined,
        dateTo:
          typeof (req.query.dateTo ?? req.query.date_to) === 'string'
            ? String(req.query.dateTo ?? req.query.date_to)
            : undefined,
        incompletePickupOnly: incompleteRaw === 'true' || incompleteRaw === '1',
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
      const order = await ServiceOrderService.getOrderById(String(req.params.id ?? ''));
      if (!order) {
        res.status(404).json({
          success: false,
          code: 'SERVICE_ORDER_NOT_FOUND',
          message: 'Nota pesanan tidak ditemukan.',
        });
        return;
      }
      res.json({ success: true, data: order });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async getByCode(req: Request, res: Response) {
    try {
      const queueDate =
        typeof (req.query.queueDate ?? req.query.queue_date) === 'string'
          ? String(req.query.queueDate ?? req.query.queue_date)
          : undefined;
      const order = await ServiceOrderService.getOrderByCode(
        String(req.params.code ?? ''),
        queueDate
      );
      if (!order) {
        res.status(404).json({
          success: false,
          code: 'SERVICE_ORDER_NOT_FOUND',
          message: 'Nota pesanan dengan kode tersebut tidak ditemukan.',
        });
        return;
      }
      res.json({ success: true, data: order });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async create(req: Request, res: Response) {
    try {
      let actor = resolveActor(req);
      const rawPin = req.body?.pin;
      if (rawPin !== undefined && rawPin !== null && String(rawPin).trim() !== '') {
        const cashier = await AuthService.resolveCashierByPin(rawPin);
        actor = {
          userId: cashier.id,
          fullName: cashier.full_name || cashier.username,
        };
      }
      const created = await ServiceOrderService.createOrder(req.body || {}, actor);
      res.status(201).json({
        success: true,
        data: created,
        message: `Nota pesanan pelayanan ${created.queue_code} berhasil dibuat.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async update(req: Request, res: Response) {
    try {
      const updated = await ServiceOrderService.updateOrder(
        String(req.params.id ?? ''),
        req.body || {}
      );
      res.json({
        success: true,
        data: updated,
        message: `Nota pesanan ${updated.queue_code} berhasil diperbarui.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async confirm(req: Request, res: Response) {
    try {
      const actor = resolveActor(req);
      const confirmed = await ServiceOrderService.confirmOrder(
        String(req.params.id ?? ''),
        req.body || {},
        actor
      );
      const ticketCount = confirmed.pickup_tickets?.length ?? 0;
      const reservationCodes = (confirmed.reservation_refs || [])
        .map((r) => r.reservation_code)
        .join(', ');

      const detailMsg =
        confirmed.fulfillment_mode === 'RESERVATION'
          ? `Nota ${confirmed.queue_code} dikonfirmasi menjadi Reservasi (${reservationCodes}).`
          : ticketCount > 0
            ? `Nota ${confirmed.queue_code} dikonfirmasi: stok Toko Utama dipotong & ${ticketCount} tiket ambil gudang (PKP) diterbitkan.`
            : `Nota ${confirmed.queue_code} dikonfirmasi dan stok Toko Utama telah dipotong.`;

      res.json({
        success: true,
        data: confirmed,
        message: detailMsg,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async cancel(req: Request, res: Response) {
    try {
      const actor = resolveActor(req);
      const reason = req.body?.cancel_reason ?? req.body?.reason ?? null;
      const cancelled = await ServiceOrderService.cancelOrder(
        String(req.params.id ?? ''),
        typeof reason === 'string' ? reason : null,
        actor
      );
      res.json({
        success: true,
        data: cancelled,
        message: `Nota ${cancelled.queue_code} dibatalkan dan soft-hold stok telah dilepaskan.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async listPickupTickets(req: Request, res: Response) {
    try {
      const result = await ServiceOrderService.listPickupTickets({
        status: req.query.status as any,
        siteId:
          typeof (req.query.siteId ?? req.query.site_id) === 'string'
            ? String(req.query.siteId ?? req.query.site_id)
            : undefined,
        orderId:
          typeof (req.query.orderId ?? req.query.order_id) === 'string'
            ? String(req.query.orderId ?? req.query.order_id)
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

  static async getPickupTicketByCode(req: Request, res: Response) {
    try {
      const ticket = await ServiceOrderService.getPickupTicketByCode(
        String(req.params.code ?? '')
      );
      if (!ticket) {
        res.status(404).json({
          success: false,
          code: 'PICKUP_TICKET_NOT_FOUND',
          message: 'Tiket ambil gudang tidak ditemukan.',
        });
        return;
      }
      res.json({ success: true, data: ticket });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async handoverPickupTicket(req: Request, res: Response) {
    try {
      const actor = resolveActor(req);
      const idempotencyKey = resolveIdempotencyKey(req);
      const updated = await ServiceOrderService.handoverPickupTicket(
        String(req.params.id ?? ''),
        req.body || {},
        actor,
        { key: idempotencyKey, userId: actor.userId }
      );
      const replayed = Boolean((updated as any)?._idempotent_replayed);
      const msg =
        updated.status === 'COMPLETED'
          ? `Tiket ambil gudang ${updated.ticket_code} selesai muat dan stok fisik telah dipotong.`
          : `Serah terima bertahap tiket ${updated.ticket_code} berhasil (trip #${updated.trip_count ?? 1}). Sisa barang masih ditahan.`;
      res.json({
        success: true,
        data: updated,
        ...(replayed ? { idempotent_replay: true } : {}),
        message: msg,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async completePickupTicket(req: Request, res: Response) {
    try {
      const actor = resolveActor(req);
      const idempotencyKey = resolveIdempotencyKey(req);
      const completed = await ServiceOrderService.completePickupTicket(
        String(req.params.id ?? ''),
        req.body || {},
        actor,
        { key: idempotencyKey, userId: actor.userId }
      );
      const replayed = Boolean((completed as any)?._idempotent_replayed);
      res.json({
        success: true,
        data: completed,
        ...(replayed ? { idempotent_replay: true } : {}),
        message: `Tiket ambil gudang ${completed.ticket_code} selesai muat dan stok fisik telah dipotong.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

import { Request, Response } from 'express';
import { GoodsIssueService } from '../services/goodsIssueService.js';
import { sendErrorResponse } from '../utils/errors.js';
import { resolveIdempotencyKey } from '../utils/idempotency.js';

export class GoodsIssueController {
  static async summary(_req: Request, res: Response) {
    try {
      const data = await GoodsIssueService.getSummary();
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async list(req: Request, res: Response) {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const siteId =
        typeof (req.query.siteId ?? req.query.site_id) === 'string'
          ? String(req.query.siteId ?? req.query.site_id)
          : undefined;
      const issueType =
        typeof (req.query.issueType ?? req.query.issue_type) === 'string'
          ? String(req.query.issueType ?? req.query.issue_type)
          : undefined;
      const dateFrom =
        typeof (req.query.dateFrom ?? req.query.date_from) === 'string'
          ? String(req.query.dateFrom ?? req.query.date_from)
          : undefined;
      const dateTo =
        typeof (req.query.dateTo ?? req.query.date_to) === 'string'
          ? String(req.query.dateTo ?? req.query.date_to)
          : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const offset = req.query.offset ? Number(req.query.offset) : undefined;

      const data = await GoodsIssueService.listGoodsIssues({
        status,
        siteId,
        issueType,
        dateFrom,
        dateTo,
        search,
        limit,
        offset,
      });
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async getById(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const data = await GoodsIssueService.getGoodsIssueByIdOrCode(id);
      if (!data) {
        return res.status(404).json({
          success: false,
          code: 'GOODS_ISSUE_NOT_FOUND',
          message: 'Dokumen barang keluar tidak ditemukan.',
        });
      }
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async create(req: Request, res: Response) {
    try {
      const idempotencyKey = resolveIdempotencyKey(req);
      const payload = {
        ...(req.body && typeof req.body === 'object' ? req.body : {}),
        ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
      };

      const data = await GoodsIssueService.createGoodsIssue(payload, {
        userId: req.user!.id,
        fullName: req.user!.full_name,
      });

      const isReplayed = Boolean((data as any)?._idempotent_replayed);
      if (typeof res.setHeader === 'function') {
        res.setHeader('X-Idempotent-Replayed', isReplayed ? 'true' : 'false');
      }

      res.status(isReplayed ? 200 : 201).json({
        success: true,
        data,
        message: isReplayed
          ? `Dokumen barang keluar ${data.issue_code} sudah tercatat sebelumnya.`
          : `Dokumen barang keluar ${data.issue_code} berhasil disimpan.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async voidIssue(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const idempotencyKey = resolveIdempotencyKey(req);
      const payload = {
        ...(req.body && typeof req.body === 'object' ? req.body : {}),
        ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
      };

      const data = await GoodsIssueService.voidGoodsIssue(id, payload, {
        userId: req.user!.id,
        fullName: req.user!.full_name,
      });

      const isReplayed = Boolean((data as any)?._idempotent_replayed);
      if (typeof res.setHeader === 'function') {
        res.setHeader('X-Idempotent-Replayed', isReplayed ? 'true' : 'false');
      }

      res.json({
        success: true,
        data,
        message: `Dokumen barang keluar ${data.issue_code} berhasil dibatalkan dan stok dikembalikan.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

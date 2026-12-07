import type { Request, Response } from 'express';
import { hasPermission } from '../config/rbac.js';
import { GoodsReceiptService } from '../services/goodsReceiptService.js';
import { sendErrorResponse } from '../utils/errors.js';
import { resolveIdempotencyKey } from '../utils/idempotency.js';

export class GoodsReceiptController {
  static async summary(_req: Request, res: Response) {
    try {
      const data = await GoodsReceiptService.getSummary();
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async list(req: Request, res: Response) {
    try {
      const { status, supplierId, hasRejection, search, limit, offset } = req.query;
      const siteId = req.query.siteId ?? req.query.site_id;
      const result = await GoodsReceiptService.listGoodsReceipts({
        status: typeof status === 'string' ? status : undefined,
        supplierId: typeof supplierId === 'string' ? supplierId : undefined,
        siteId: typeof siteId === 'string' ? siteId : undefined,
        hasRejection:
          hasRejection === 'true' || hasRejection === '1'
            ? true
            : hasRejection === 'false' || hasRejection === '0'
              ? false
              : undefined,
        search: typeof search === 'string' ? search : undefined,
        limit: limit !== undefined ? Number(limit) : undefined,
        offset: offset !== undefined ? Number(offset) : undefined,
      });

      res.json({
        success: true,
        data: result,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async getById(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const receipt = await GoodsReceiptService.getGoodsReceiptByIdOrCode(id, {
        includeBuyPrice,
      });

      if (!receipt) {
        return res.status(404).json({
          success: false,
          code: 'RECEIPT_NOT_FOUND',
          message: 'Dokumen penerimaan barang tidak ditemukan.',
        });
      }

      res.json({ success: true, data: receipt });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async create(req: Request, res: Response) {
    try {
      const idempotencyKey = resolveIdempotencyKey(req);
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const payload =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? { ...req.body, ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}) }
          : req.body;

      const created = await GoodsReceiptService.createGoodsReceipt(payload, {
        userId: req.user!.id,
        fullName: req.user!.full_name,
        includeBuyPrice,
      });

      const isReplayed = Boolean((created as any)?._idempotent_replayed);
      if (idempotencyKey) {
        res.setHeader('X-Idempotent-Replayed', isReplayed ? 'true' : 'false');
      }

      res.status(isReplayed ? 200 : 201).json({
        success: true,
        data: created,
        message: 'Dokumen penerimaan barang berhasil disimpan.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async receive(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const idempotencyKey = resolveIdempotencyKey(req);
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const payload =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? { ...req.body, ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}) }
          : req.body;

      const updated = await GoodsReceiptService.receiveGoodsReceipt(id, payload, {
        userId: req.user!.id,
        fullName: req.user!.full_name,
        includeBuyPrice,
      });

      const isReplayed = Boolean((updated as any)?._idempotent_replayed);
      if (idempotencyKey) {
        res.setHeader('X-Idempotent-Replayed', isReplayed ? 'true' : 'false');
      }

      res.json({
        success: true,
        data: updated,
        message: 'Bongkar & penerimaan barang berhasil dicatat.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async addItem(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const updated = await GoodsReceiptService.addGoodsReceiptItem(id, req.body, {
        userId: req.user!.id,
        fullName: req.user!.full_name,
        includeBuyPrice,
      });

      res.status(201).json({
        success: true,
        data: updated,
        message: 'Item berhasil ditambahkan ke dokumen penerimaan.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async closePartial(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const updated = await GoodsReceiptService.closePartialGoodsReceipt(id, req.body, {
        userId: req.user!.id,
        fullName: req.user!.full_name,
        includeBuyPrice,
      });

      res.json({
        success: true,
        data: updated,
        message: 'Dokumen penerimaan parsial berhasil ditutup.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async cancel(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const updated = await GoodsReceiptService.cancelGoodsReceipt(id, req.body, {
        userId: req.user!.id,
        fullName: req.user!.full_name,
        includeBuyPrice,
      });

      res.json({
        success: true,
        data: updated,
        message: 'Dokumen penerimaan barang berhasil dibatalkan.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

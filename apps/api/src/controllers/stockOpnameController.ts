import type { Request, Response } from 'express';
import { StockOpnameService } from '../services/stockOpnameService.js';
import { sendErrorResponse } from '../utils/errors.js';
import { resolveIdempotencyKey } from '../utils/idempotency.js';

function getActor(req: Request) {
  return {
    userId: req.user!.id,
    fullName: req.user!.full_name,
    role: req.user!.role,
  };
}

export class StockOpnameController {
  static async getConfig(_req: Request, res: Response) {
    try {
      const data = await StockOpnameService.getConfig();
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async updateConfig(req: Request, res: Response) {
    try {
      const data = await StockOpnameService.updateConfig(req.body, getActor(req));
      res.json({
        success: true,
        data,
        message: 'Pengaturan ambang batas approval stock opname berhasil diperbarui.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async summary(req: Request, res: Response) {
    try {
      const data = await StockOpnameService.getSummary(getActor(req));
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async list(req: Request, res: Response) {
    try {
      const { status, scopeType, categoryId, search, limit, offset } = req.query;
      const siteId = req.query.siteId ?? req.query.site_id;
      const dateFrom = req.query.dateFrom ?? req.query.date_from;
      const dateTo = req.query.dateTo ?? req.query.date_to;
      const data = await StockOpnameService.listSessions(
        {
          status: typeof status === 'string' ? status : undefined,
          siteId: typeof siteId === 'string' ? siteId : undefined,
          scopeType: typeof scopeType === 'string' ? scopeType : undefined,
          categoryId: typeof categoryId === 'string' ? categoryId : undefined,
          search: typeof search === 'string' ? search : undefined,
          dateFrom: typeof dateFrom === 'string' ? dateFrom : undefined,
          dateTo: typeof dateTo === 'string' ? dateTo : undefined,
          limit: limit !== undefined ? Number(limit) : undefined,
          offset: offset !== undefined ? Number(offset) : undefined,
        },
        getActor(req)
      );
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async listVarianceItems(req: Request, res: Response) {
    try {
      const { status, search, limit, offset, onlyVariance } = req.query;
      const siteId = req.query.siteId ?? req.query.site_id;
      const sessionId = req.query.sessionId ?? req.query.session_id;
      const dateFrom = req.query.dateFrom ?? req.query.date_from;
      const dateTo = req.query.dateTo ?? req.query.date_to;
      const data = await StockOpnameService.listVarianceItems(
        {
          status: typeof status === 'string' ? status : undefined,
          siteId: typeof siteId === 'string' ? siteId : undefined,
          sessionId: typeof sessionId === 'string' ? sessionId : undefined,
          dateFrom: typeof dateFrom === 'string' ? dateFrom : undefined,
          dateTo: typeof dateTo === 'string' ? dateTo : undefined,
          onlyVariance:
            onlyVariance === 'true' || onlyVariance === '1'
              ? true
              : onlyVariance === 'false' || onlyVariance === '0'
                ? false
                : undefined,
          search: typeof search === 'string' ? search : undefined,
          limit: limit !== undefined ? Number(limit) : undefined,
          offset: offset !== undefined ? Number(offset) : undefined,
        },
        getActor(req)
      );
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async getById(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const session = await StockOpnameService.getSessionByIdOrCode(id, getActor(req));
      if (!session) {
        return res.status(404).json({
          success: false,
          code: 'OPNAME_SESSION_NOT_FOUND',
          message: 'Sesi stock opname tidak ditemukan.',
        });
      }
      res.json({ success: true, data: session });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async create(req: Request, res: Response) {
    try {
      const created = await StockOpnameService.createSession(req.body, getActor(req));
      res.status(201).json({
        success: true,
        data: created,
        message: 'Sesi stock opname berhasil dibuat.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async quick(req: Request, res: Response) {
    try {
      const result = await StockOpnameService.quickOpname(req.body, getActor(req));
      const msg =
        result.commit_status === 'CONFLICT'
          ? 'Stok berubah saat opname sehingga hasil akhir tidak valid. Silakan hitung ulang item ini.'
          : result.requires_approval
            ? 'Quick opname disimpan dan menunggu persetujuan Admin/Owner karena selisih di atas ambang batas.'
            : 'Quick opname selesai dan stok berhasil diperbarui.';
      res.status(201).json({
        success: true,
        data: result,
        message: msg,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async addItem(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const updated = await StockOpnameService.addItemToSession(id, req.body, getActor(req));
      res.status(201).json({
        success: true,
        data: updated,
        message: 'Varian berhasil ditambahkan ke sesi opname.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async recordItemCount(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const variantId = String(req.params.variantId ?? '').trim();
      const updated = await StockOpnameService.recordItemCount(
        id,
        variantId,
        req.body,
        getActor(req)
      );
      res.json({
        success: true,
        data: updated,
        message: 'Hasil hitung fisik berhasil disimpan.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async submit(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const idempotencyKey = resolveIdempotencyKey(req);
      const payload =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? { ...req.body, ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}) }
          : idempotencyKey
            ? { idempotency_key: idempotencyKey }
            : {};

      const updated = await StockOpnameService.submitSession(id, payload, getActor(req));

      const isReplayed = Boolean((updated as any)?._idempotent_replayed);
      if (idempotencyKey) {
        res.setHeader('X-Idempotent-Replayed', isReplayed ? 'true' : 'false');
      }

      res.json({
        success: true,
        data: updated,
        message:
          updated.status === 'PENDING_APPROVAL'
            ? 'Sesi opname disubmit dan menunggu persetujuan Admin/Owner karena terdapat selisih di atas ambang batas.'
            : 'Sesi opname selesai dan penyesuaian stok telah dicommit.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async approve(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const idempotencyKey = resolveIdempotencyKey(req);
      const payload =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? { ...req.body, ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}) }
          : idempotencyKey
            ? { idempotency_key: idempotencyKey }
            : {};

      const updated = await StockOpnameService.approveSession(id, payload, getActor(req));

      const isReplayed = Boolean((updated as any)?._idempotent_replayed);
      if (idempotencyKey) {
        res.setHeader('X-Idempotent-Replayed', isReplayed ? 'true' : 'false');
      }

      res.json({
        success: true,
        data: updated,
        message: 'Sesi stock opname disetujui dan seluruh perubahan stok berhasil dicommit.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async reject(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const updated = await StockOpnameService.rejectSession(id, req.body, getActor(req));
      res.json({
        success: true,
        data: updated,
        message:
          updated.status === 'IN_PROGRESS'
            ? 'Sesi dikembalikan ke staf gudang untuk hitung ulang.'
            : 'Sesi stock opname ditolak secara permanen tanpa mengubah stok.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async cancel(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const updated = await StockOpnameService.cancelSession(id, req.body, getActor(req));
      res.json({
        success: true,
        data: updated,
        message: 'Sesi stock opname dibatalkan.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

import { Request, Response } from 'express';
import { canApproveOpname } from '@sahabat/shared/rbac';
import { getPermissionsForRole, hasPermission } from '../config/rbac.js';
import { SiteStockService } from '../services/siteStockService.js';
import { StockService } from '../services/stockService.js';
import { AppHttpError, sendErrorResponse } from '../utils/errors.js';
import { resolveIdempotencyKey } from '../utils/idempotency.js';
import { validateAdjustStockInput } from '../validators/stockValidator.js';

export class StockController {
  static async adjust(req: Request, res: Response) {
    try {
      const idempotencyKey = resolveIdempotencyKey(req);
      const validated = validateAdjustStockInput({
        ...(req.body && typeof req.body === 'object' ? req.body : {}),
        ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
      });

      const allowBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const canWritePricing = hasPermission(req.user!.role, 'pricing:write');

      const result = await StockService.adjustStock({
        variant_id: validated.variant_id,
        site_id: validated.site_id,
        adjustment_mode: validated.adjustment_mode,
        amount: validated.amount,
        movement_type: validated.movement_type,
        notes: validated.notes,
        reference_no: validated.reference_no,
        user_id: req.user!.id,
        created_by: req.user!.full_name,
        price_update: canWritePricing ? validated.price_update : undefined,
        allow_buy_price: allowBuyPrice,
        idempotency_key: validated.idempotency_key,
        expected_previous_stock: validated.expected_previous_stock,
      });

      const isReplayed = Boolean((result as any)?._idempotent_replayed);
      if (typeof res.setHeader === 'function') {
        res.setHeader('X-Idempotent-Replayed', isReplayed ? 'true' : 'false');
      }

      res.json({ success: true, data: result, message: 'Penyesuaian stok berhasil disimpan!' });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async movements(req: Request, res: Response) {
    try {
      const variantId = req.query.variantId as string;
      const productId = req.query.productId as string;
      const siteId = (req.query.siteId ?? req.query.site_id) as string | undefined;
      const type = req.query.type as string;
      const search = req.query.search as string;
      const dateFrom =
        typeof (req.query.dateFrom ?? req.query.date_from) === 'string'
          ? String(req.query.dateFrom ?? req.query.date_from)
          : undefined;
      const dateTo =
        typeof (req.query.dateTo ?? req.query.date_to) === 'string'
          ? String(req.query.dateTo ?? req.query.date_to)
          : undefined;
      const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;
      const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;

      const result = await StockService.getStockMovements({
        variantId,
        productId,
        siteId,
        type,
        search,
        dateFrom,
        dateTo,
        limit,
        offset
      });

      res.json({ success: true, data: result });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async resetVerification(req: Request, res: Response) {
    try {
      const user = req.user!;
      const perms = getPermissionsForRole(user.role);
      if (!canApproveOpname(perms, user.role)) {
        throw new AppHttpError(
          403,
          'Hanya Admin/Owner yang berwenang mereset status verifikasi opname stok.',
          'FORBIDDEN_RESET_STOCK_VERIFICATION'
        );
      }

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const result = await SiteStockService.resetSiteStockVerification({
        variantId: body.variant_id,
        siteId: body.site_id,
        actorName: user.full_name,
        userId: user.id,
        reason: typeof body.reason === 'string' ? body.reason : null,
      });

      res.json({
        success: true,
        data: result,
        message: `Status stok di ${result.site.name} berhasil direset menjadi Belum Opname.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

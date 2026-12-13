import { Request, Response } from 'express';
import { hasPermission } from '../config/rbac.js';
import { InventoryAnalyticsService } from '../services/inventoryAnalyticsService.js';
import { sendErrorResponse } from '../utils/errors.js';
import {
  stockAlertsQuerySchema,
  storeReplenishmentQuerySchema,
  variantVelocityQuerySchema,
  velocityQuerySchema,
} from '../validators/inventoryAnalyticsValidator.js';

export class InventoryAnalyticsController {
  /**
   * GET /api/v1/inventory-analytics/stock-alerts
   */
  static async getStockAlerts(req: Request, res: Response) {
    try {
      const parsed = stockAlertsQuerySchema.parse(req.query);
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const data = await InventoryAnalyticsService.getStockAlerts(parsed, { includeBuyPrice });
      res.json({ success: true, data });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }

  /**
   * GET /api/v1/inventory-analytics/store-replenishment
   */
  static async getStoreReplenishmentAlerts(req: Request, res: Response) {
    try {
      const parsed = storeReplenishmentQuerySchema.parse(req.query);
      const data = await InventoryAnalyticsService.getStoreReplenishmentAlerts(parsed);
      res.json({ success: true, data });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }

  /**
   * GET /api/v1/inventory-analytics/velocity
   */
  static async getVelocityOverview(req: Request, res: Response) {
    try {
      const parsed = velocityQuerySchema.parse(req.query);
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const data = await InventoryAnalyticsService.getVelocityOverview(parsed, { includeBuyPrice });
      res.json({ success: true, data });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }

  /**
   * GET /api/v1/inventory-analytics/variants/:variantId
   */
  static async getVariantVelocity(req: Request, res: Response) {
    try {
      const variantId = String(req.params.variantId || '').trim();
      const parsed = variantVelocityQuerySchema.parse(req.query);
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const data = await InventoryAnalyticsService.getVariantVelocityDetail(variantId, parsed, {
        includeBuyPrice,
      });
      res.json({ success: true, data });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }

  /**
   * GET /api/v1/inventory-analytics/export/restock
   */
  static async exportRestock(req: Request, res: Response) {
    try {
      const parsed = stockAlertsQuerySchema.parse(req.query);
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const { buffer, filename } = await InventoryAnalyticsService.exportRestockWorkbook(parsed, {
        includeBuyPrice,
      });
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }

  /**
   * GET /api/v1/inventory-analytics/export/velocity
   */
  static async exportVelocity(req: Request, res: Response) {
    try {
      const parsed = velocityQuerySchema.parse(req.query);
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const { buffer, filename } = await InventoryAnalyticsService.exportVelocityWorkbook(parsed, {
        includeBuyPrice,
      });
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }
}

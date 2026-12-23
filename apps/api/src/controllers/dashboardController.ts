import { Request, Response } from 'express';
import { hasPermission } from '../config/rbac.js';
import { DashboardService } from '../services/dashboardService.js';

export class DashboardController {
  static async summary(req: Request, res: Response) {
    try {
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const hasAnalytics = hasPermission(req.user!.role, 'pricing:analytics');
      const rawSiteId = req.query.siteId ?? req.query.site_id;
      const siteId = typeof rawSiteId === 'string' && rawSiteId.trim() ? rawSiteId.trim() : undefined;
      const summary = await DashboardService.getSummary({ includeBuyPrice, hasAnalytics, siteId });
      res.json({ success: true, data: summary });
    } catch (error: any) {
      res.status(500).json({ success: false, message: error.message });
    }
  }
}

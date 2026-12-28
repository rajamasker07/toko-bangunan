import type { Request, Response } from 'express';
import { WarehouseAllocationService } from '../services/warehouseAllocationService.js';
import { sendErrorResponse } from '../utils/errors.js';

export class CartSoftHoldController {
  static async reserve(req: Request, res: Response) {
    try {
      const data = await WarehouseAllocationService.reserveCartSoftHold(
        req.body,
        req.user?.id ?? null
      );
      res.status(200).json({ success: true, data });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }

  static async updateQty(req: Request, res: Response) {
    try {
      const data = await WarehouseAllocationService.updateCartSoftHoldQty(
        req.body,
        req.user?.id ?? null
      );
      res.status(200).json({ success: true, data });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }

  static async release(req: Request, res: Response) {
    try {
      const data = await WarehouseAllocationService.releaseCartSoftHold(req.body);
      res.status(200).json({ success: true, data });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }

  static async clear(req: Request, res: Response) {
    try {
      const data = await WarehouseAllocationService.clearCartSoftHolds(req.body);
      res.status(200).json({ success: true, data });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }

  static async listBySession(req: Request, res: Response) {
    try {
      const data = await WarehouseAllocationService.listCartSoftHolds(
        String(req.params.cartSessionId ?? '')
      );
      res.status(200).json({ success: true, data });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  }
}

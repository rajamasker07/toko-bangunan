import type { Request, Response } from 'express';
import { hasPermission } from '../config/rbac.js';
import { WarehouseLocationService } from '../services/warehouseLocationService.js';
import { sendErrorResponse } from '../utils/errors.js';

function getActor(req: Request) {
  return {
    userId: req.user!.id,
    fullName: req.user!.full_name,
  };
}

export class WarehouseLocationController {
  static async summary(_req: Request, res: Response) {
    try {
      const data = await WarehouseLocationService.getSummary();
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async list(req: Request, res: Response) {
    try {
      const { search, locationType, zoneGroup, isActive, limit, offset } = req.query;
      const data = await WarehouseLocationService.listLocations({
        search: typeof search === 'string' ? search : undefined,
        locationType: typeof locationType === 'string' ? locationType : undefined,
        zoneGroup: typeof zoneGroup === 'string' ? zoneGroup : undefined,
        isActive:
          isActive === 'true' || isActive === '1'
            ? true
            : isActive === 'false' || isActive === '0'
              ? false
              : undefined,
        limit: limit !== undefined ? Number(limit) : undefined,
        offset: offset !== undefined ? Number(offset) : undefined,
      });
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async getById(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const data = await WarehouseLocationService.getLocationByIdOrCode(id, {
        includeBuyPrice,
        search,
      });

      if (!data) {
        return res.status(404).json({
          success: false,
          code: 'LOCATION_NOT_FOUND',
          message: 'Lokasi rak / zona gudang tidak ditemukan.',
        });
      }

      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async create(req: Request, res: Response) {
    try {
      const data = await WarehouseLocationService.createLocation(req.body, getActor(req));
      res.status(201).json({
        success: true,
        data,
        message: `Lokasi gudang "${data.code}" berhasil dibuat.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async update(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const data = await WarehouseLocationService.updateLocation(id, req.body);
      res.json({
        success: true,
        data,
        message: 'Informasi lokasi gudang berhasil diperbarui.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async toggleStatus(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const data = await WarehouseLocationService.toggleLocationStatus(id);
      res.json({
        success: true,
        data,
        message: data.is_active
          ? `Lokasi "${data.code}" diaktifkan kembali.`
          : `Lokasi "${data.code}" dinonaktifkan.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async delete(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const force = req.query.force === 'true' || req.query.force === '1';
      const data = await WarehouseLocationService.deleteLocation(id, force);
      res.json({
        success: true,
        data,
        message: `Lokasi gudang "${data.code}" berhasil dihapus.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async assignVariant(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const data = await WarehouseLocationService.assignVariantToLocation(
        id,
        req.body,
        getActor(req),
        includeBuyPrice
      );
      res.status(201).json({
        success: true,
        data,
        message: 'Varian berhasil ditandai ke lokasi gudang.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async unassignVariant(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const variantId = String(req.params.variantId ?? '').trim();
      const includeBuyPrice = hasPermission(req.user!.role, 'products:view_buy_price');
      const data = await WarehouseLocationService.unassignVariantFromLocation(
        id,
        variantId,
        includeBuyPrice
      );
      res.json({
        success: true,
        data,
        message: 'Varian berhasil dilepas dari lokasi gudang.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async getVariantLocations(req: Request, res: Response) {
    try {
      const variantId = String(req.params.variantId ?? '').trim();
      const locations = await WarehouseLocationService.getVariantLocations(variantId);
      res.json({
        success: true,
        data: { variant_id: variantId, locations },
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async syncVariantLocations(req: Request, res: Response) {
    try {
      const variantId = String(req.params.variantId ?? '').trim();
      const data = await WarehouseLocationService.syncVariantLocations(
        variantId,
        req.body,
        getActor(req)
      );
      res.json({
        success: true,
        data,
        message: 'Daftar lokasi varian berhasil diperbarui.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async moveVariantLocation(req: Request, res: Response) {
    try {
      const variantId = String(req.params.variantId ?? '').trim();
      const data = await WarehouseLocationService.moveVariantLocation(
        variantId,
        req.body,
        getActor(req)
      );
      res.json({
        success: true,
        data,
        message: 'Varian berhasil dipindahkan ke lokasi tujuan.',
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

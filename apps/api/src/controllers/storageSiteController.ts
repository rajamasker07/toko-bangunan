import type { Request, Response } from 'express';
import { STORAGE_SITE_TYPES, type StorageSiteType } from '@sahabat/shared/types';
import { StorageSiteService } from '../services/storageSiteService.js';
import { AppHttpError, sendErrorResponse } from '../utils/errors.js';
import {
  validateCreateStorageSite,
  validateUpdateStorageSite,
} from '../validators/storageSiteValidator.js';

export class StorageSiteController {
  static async list(req: Request, res: Response) {
    try {
      const { search, siteType, isActive } = req.query;
      let parsedSiteType: StorageSiteType | undefined;
      if (typeof siteType === 'string' && siteType.trim()) {
        const normalized = siteType.trim().toUpperCase();
        if (!(STORAGE_SITE_TYPES as readonly string[]).includes(normalized)) {
          throw new AppHttpError(
            400,
            `Filter siteType tidak valid. Gunakan: ${STORAGE_SITE_TYPES.join(', ')}.`,
            'INVALID_SITE_TYPE'
          );
        }
        parsedSiteType = normalized as StorageSiteType;
      }

      const data = await StorageSiteService.listSites({
        search: typeof search === 'string' ? search : undefined,
        siteType: parsedSiteType,
        isActive:
          isActive === 'true' || isActive === '1'
            ? true
            : isActive === 'false' || isActive === '0'
              ? false
              : undefined,
      });
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async getById(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const data = await StorageSiteService.getSiteByIdOrCode(id);
      if (!data) {
        return res.status(404).json({
          success: false,
          code: 'SITE_NOT_FOUND',
          message: 'Lokasi penyimpanan tidak ditemukan.',
        });
      }
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async listStocks(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const { search, onlyInStock, limit, offset } = req.query;
      const data = await StorageSiteService.listSiteStocks(id, {
        search: typeof search === 'string' ? search : undefined,
        onlyInStock: onlyInStock === 'true' || onlyInStock === '1',
        limit: limit !== undefined ? Number(limit) : undefined,
        offset: offset !== undefined ? Number(offset) : undefined,
      });
      res.json({ success: true, data });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async create(req: Request, res: Response) {
    try {
      const validated = validateCreateStorageSite(req.body);
      const data = await StorageSiteService.createSite(validated);
      res.status(201).json({
        success: true,
        data,
        message: `Titik lokasi "${data.name}" (${data.code}) berhasil dibuat.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }

  static async update(req: Request, res: Response) {
    try {
      const id = String(req.params.id ?? '').trim();
      const validated = validateUpdateStorageSite(req.body);
      const data = await StorageSiteService.updateSite(id, validated);
      res.json({
        success: true,
        data,
        message: `Titik lokasi "${data.name}" (${data.code}) berhasil diperbarui.`,
      });
    } catch (error: unknown) {
      sendErrorResponse(res, error);
    }
  }
}

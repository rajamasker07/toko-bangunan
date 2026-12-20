import type { Request, Response } from 'express';
import { z } from 'zod';
import { FeatureFlagService, isFeatureFlagKey } from '../services/featureFlagService.js';
import { sendErrorResponse } from '../utils/errors.js';

const updateFeatureFlagSchema = z.object({
  enabled: z.boolean(),
  message: z.string().trim().max(500).nullable().optional(),
});

export const FeatureFlagController = {
  async list(_req: Request, res: Response): Promise<void> {
    try {
      const flags = await FeatureFlagService.listFeatureFlags();
      res.json({ success: true, data: flags });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  },

  async update(req: Request, res: Response): Promise<void> {
    try {
      const key = String(req.params.key || '').trim();
      if (!isFeatureFlagKey(key)) {
        res.status(400).json({
          success: false,
          code: 'INVALID_FEATURE_FLAG',
          message: `Feature flag "${key}" tidak dikenali.`,
        });
        return;
      }

      const parsed = updateFeatureFlagSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Payload feature flag tidak valid.',
          errors: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const updated = await FeatureFlagService.updateFeatureFlag(
        key,
        parsed.data,
        req.user?.id ?? null
      );
      res.json({ success: true, data: updated });
    } catch (error) {
      sendErrorResponse(res, error);
    }
  },
};

import type { NextFunction, Request, Response } from 'express';
import type { FeatureFlagKey } from '@sahabat/shared/feature-flags';
import { FeatureFlagService } from '../services/featureFlagService.js';

const DEFAULT_DISABLED_MESSAGE =
  'Fitur sedang dinonaktifkan sementara untuk pemeliharaan.';

/**
 * Reject requests with HTTP 503 when the specified feature flag is disabled.
 */
export function requireFeature(key: FeatureFlagKey) {
  return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const flag = await FeatureFlagService.getFeatureFlag(key);
      const enabled = flag ? flag.enabled : FeatureFlagService.getDefaultEnabled(key);
      if (!enabled) {
        res.status(503).json({
          success: false,
          code: 'FEATURE_DISABLED',
          feature: key,
          message: flag?.message || DEFAULT_DISABLED_MESSAGE,
        });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

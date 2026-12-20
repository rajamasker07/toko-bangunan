import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  type FeatureFlag,
  type FeatureFlagKey,
  type UpdateFeatureFlagPayload,
} from '@sahabat/shared/feature-flags';
import { query } from '../config/db.js';

interface FeatureFlagRow {
  key: string;
  enabled: boolean;
  message: string | null;
  updated_at: Date | string;
  updated_by: string | null;
}

function mapRow(row: FeatureFlagRow): FeatureFlag {
  return {
    key: row.key as FeatureFlagKey,
    enabled: Boolean(row.enabled),
    message: row.message ?? null,
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
    updated_by: row.updated_by ?? null,
  };
}

export function isFeatureFlagKey(value: string): value is FeatureFlagKey {
  return (FEATURE_FLAG_KEYS as readonly string[]).includes(value);
}

export const FeatureFlagService = {
  async listFeatureFlags(): Promise<FeatureFlag[]> {
    const result = await query(
      `SELECT key, enabled, message, updated_at, updated_by
       FROM feature_flags
       ORDER BY key ASC`
    );
    return (result.rows as FeatureFlagRow[]).map(mapRow);
  },

  async getFeatureFlag(key: FeatureFlagKey): Promise<FeatureFlag | null> {
    const result = await query(
      `SELECT key, enabled, message, updated_at, updated_by
       FROM feature_flags
       WHERE key = $1`,
      [key]
    );
    const row = result.rows[0] as FeatureFlagRow | undefined;
    return row ? mapRow(row) : null;
  },

  async updateFeatureFlag(
    key: FeatureFlagKey,
    payload: UpdateFeatureFlagPayload,
    updatedBy?: string | null
  ): Promise<FeatureFlag> {
    const message = payload.message === undefined ? null : payload.message;
    const result = await query(
      `INSERT INTO feature_flags (key, enabled, message, updated_at, updated_by)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP, $4)
       ON CONFLICT (key) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         message = EXCLUDED.message,
         updated_at = CURRENT_TIMESTAMP,
         updated_by = EXCLUDED.updated_by
       RETURNING key, enabled, message, updated_at, updated_by`,
      [key, payload.enabled, message, updatedBy ?? null]
    );
    return mapRow(result.rows[0] as FeatureFlagRow);
  },

  getDefaultEnabled(key: FeatureFlagKey): boolean {
    return DEFAULT_FEATURE_FLAGS[key] ?? true;
  },
};

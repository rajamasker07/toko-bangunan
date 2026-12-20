export const FEATURE_FLAG_KEYS = [
  'kasir.transaction',
  'gudang.warehouse_transfer',
] as const;

export type FeatureFlagKey = (typeof FEATURE_FLAG_KEYS)[number];

export const FEATURE_FLAGS = {
  KASIR_TRANSACTION: 'kasir.transaction',
  GUDANG_WAREHOUSE_TRANSFER: 'gudang.warehouse_transfer',
} as const satisfies Record<string, FeatureFlagKey>;

export interface FeatureFlag {
  key: FeatureFlagKey;
  enabled: boolean;
  description?: string | null;
  updated_at?: string;
  updated_by?: string | null;
}

export interface UpdateFeatureFlagPayload {
  enabled: boolean;
  description?: string | null;
}

export const DEFAULT_FEATURE_FLAGS: Record<FeatureFlagKey, boolean> = {
  'kasir.transaction': true,
  'gudang.warehouse_transfer': true,
};

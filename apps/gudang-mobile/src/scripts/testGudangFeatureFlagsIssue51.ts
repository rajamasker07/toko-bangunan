import assert from 'node:assert/strict';
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAGS,
  type FeatureFlag,
  type FeatureFlagKey,
} from '@sahabat/shared/feature-flags';
import { ApiError, isFeatureDisabledError } from '../services/apiClient';

function mergeFlags(
  prev: Record<FeatureFlagKey, { enabled: boolean; message: string | null }>,
  list: FeatureFlag[]
) {
  const next = { ...prev };
  for (const item of list) {
    if (item && item.key in next) {
      next[item.key] = {
        enabled: Boolean(item.enabled),
        message: item.message?.trim() ? item.message.trim() : null,
      };
    }
  }
  return next;
}

async function runTests() {
  console.log('Testing Gudang Feature Flags (Issue #51)...');

  // 1. Default safe values
  const defaults: Record<FeatureFlagKey, { enabled: boolean; message: string | null }> = {
    'kasir.transaction': {
      enabled: DEFAULT_FEATURE_FLAGS['kasir.transaction'],
      message: null,
    },
    'gudang.warehouse_transfer': {
      enabled: DEFAULT_FEATURE_FLAGS['gudang.warehouse_transfer'],
      message: null,
    },
  };
  assert.equal(defaults[FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER].enabled, true);

  // 2. Merge API response
  const merged = mergeFlags(defaults, [
    {
      key: FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER,
      enabled: false,
      message: '  Sedang audit stok gudang.  ',
    },
  ]);
  assert.equal(merged[FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER].enabled, false);
  assert.equal(
    merged[FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER].message,
    'Sedang audit stok gudang.'
  );

  // 3. Re-enable clears maintenance block
  const reenabled = mergeFlags(merged, [
    {
      key: FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER,
      enabled: true,
      message: undefined,
    },
  ]);
  assert.equal(reenabled[FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER].enabled, true);

  // 4. Error helper detects 503 FEATURE_DISABLED
  assert.equal(
    isFeatureDisabledError(new ApiError('Maintenance', 503, 'FEATURE_DISABLED')),
    true
  );
  assert.equal(isFeatureDisabledError({ status: 503 }), true);
  assert.equal(isFeatureDisabledError({ code: 'FEATURE_DISABLED' }), true);
  assert.equal(isFeatureDisabledError(new ApiError('Server error', 500, 'INTERNAL')), false);
  assert.equal(isFeatureDisabledError(null), false);

  console.log('All Gudang Feature Flags (Issue #51) checks passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

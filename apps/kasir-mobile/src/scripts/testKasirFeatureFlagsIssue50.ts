import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_FEATURE_FLAGS, FEATURE_FLAGS } from '@sahabat/shared/feature-flags';
import { ApiError, isFeatureDisabledError } from '../services/apiClient';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KASIR_ROOT = path.resolve(__dirname, '../..');

function runTests(): void {
  console.log('🧪 Memulai pengujian Feature Flags Kasir Issue #50...\n');

  // 1. Default aman
  assert.equal(DEFAULT_FEATURE_FLAGS[FEATURE_FLAGS.KASIR_TRANSACTION], true);

  // 2. Deteksi error HTTP 503 / FEATURE_DISABLED
  assert.equal(
    isFeatureDisabledError(new ApiError('Sedang maintenance', 503, 'FEATURE_DISABLED')),
    true
  );
  assert.equal(
    isFeatureDisabledError(new ApiError('Maintenance', 503)),
    true
  );
  assert.equal(
    isFeatureDisabledError({ status: 400, code: 'FEATURE_DISABLED' }),
    true
  );
  assert.equal(
    isFeatureDisabledError(new ApiError('Server error', 500, 'INTERNAL_ERROR')),
    false
  );
  assert.equal(isFeatureDisabledError(new Error('Network error')), false);
  assert.equal(isFeatureDisabledError(null), false);

  // 3. Static wiring check
  const apiSrc = fs.readFileSync(path.join(KASIR_ROOT, 'src/services/apiClient.ts'), 'utf8');
  assert.ok(apiSrc.includes('getFeatureFlags'));
  assert.ok(apiSrc.includes("'/features'"));

  const contextSrc = fs.readFileSync(
    path.join(KASIR_ROOT, 'src/context/FeatureFlagContext.tsx'),
    'utf8'
  );
  assert.ok(contextSrc.includes('AppState.addEventListener'));
  assert.ok(contextSrc.includes('markDisabled'));

  const layoutSrc = fs.readFileSync(path.join(KASIR_ROOT, 'app/_layout.tsx'), 'utf8');
  assert.ok(layoutSrc.includes('FeatureFlagProvider'));

  const kasirSrc = fs.readFileSync(
    path.join(KASIR_ROOT, 'app/(workspace)/kasir.tsx'),
    'utf8'
  );
  assert.ok(kasirSrc.includes('FEATURE_FLAGS.KASIR_TRANSACTION'));
  assert.ok(kasirSrc.includes('isFeatureDisabledError'));
  assert.ok(kasirSrc.includes('maintenanceBanner'));

  console.log('✓ Semua pengujian Feature Flags Kasir Issue #50 lulus.');
}

runTests();

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { convertFromUnit, sumMixedUnitQuantities } from '@sahabat/shared/unit-conversion';
import {
  clearSessionTokens,
  persistSessionTokens,
} from '../services/apiClient';
import {
  KASIR_SECURE_KEYS,
  secureStorage,
  setSecureStorageBackendForTest,
} from '../storage/secureStorage';
import type { AuthSessionPayload, CatalogVariant, StorageSite } from '../types';
import { getSoftHoldRemainingInfo } from '../utils/countdown';
import {
  buildVariantSiteStockRows,
  pickDefaultFulfillmentSiteId,
  resolveMainStoreSite,
  sortStorageSites,
} from '../utils/siteStock';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KASIR_ROOT = path.resolve(__dirname, '../..');

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.expo' || entry.name === 'assets') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (/\.(ts|tsx|js|jsx|json)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

async function runTests(): Promise<void> {
  console.log('🧪 Memulai pengujian fondasi Issue #34 (apps/kasir-mobile)...\n');

  // 1. Guard Isolasi Aplikasi (100% terpisah dari apps/gudang-mobile)
  const files = walkSourceFiles(KASIR_ROOT);
  for (const file of files) {
    const rel = path.relative(KASIR_ROOT, file);
    if (rel === 'metro.config.js' || rel.endsWith('testKasirPelayananFoundation.ts')) {
      continue;
    }
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      content.includes('gudang-mobile'),
      false,
      `Ditemukan referensi lintas-app ke gudang-mobile di ${rel}`
    );
    assert.equal(
      content.includes('@sahabat/gudang-mobile'),
      false,
      `Ditemukan import @sahabat/gudang-mobile di ${rel}`
    );
  }

  // Pastikan konfigurasi publik Expo mengarah ke com.udsahabat.kasir & landscape
  const expoConfigRaw = execSync('pnpm exec expo config --type public --json', {
    cwd: KASIR_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString();
  const expoConfig = JSON.parse(expoConfigRaw);
  assert.equal(expoConfig.name, 'UD Sahabat Kasir');
  assert.equal(expoConfig.orientation, 'landscape');
  assert.equal(expoConfig.android?.package, 'com.udsahabat.kasir');
  assert.equal(expoConfig.ios?.bundleIdentifier, 'com.udsahabat.kasir');
  console.log('✓ Guard isolasi app & konfigurasi Expo (com.udsahabat.kasir, landscape) valid.');

  // 2. Guard Bebas HPP (buy_price dilarang tampil di UI app/ dan src/components/)
  const uiFiles = [
    ...walkSourceFiles(path.join(KASIR_ROOT, 'app')),
    ...walkSourceFiles(path.join(KASIR_ROOT, 'src/components')),
  ];
  for (const file of uiFiles) {
    const rel = path.relative(KASIR_ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      content.includes('buy_price'),
      false,
      `Field buy_price (HPP) terlarang ditemukan di UI ${rel}`
    );
  }
  console.log('✓ Guard bebas HPP (tanpa buy_price di UI) valid.');

  // 3. Logika Stok Multi-Lokasi & Pemilihan Titik Ambil
  const sites: StorageSite[] = [
    {
      id: 'site-gdg2',
      code: 'GDG-2',
      name: 'Gudang 2',
      site_type: 'WAREHOUSE',
      is_default: false,
      is_active: true,
      address: null,
      notes: null,
      created_at: '',
      updated_at: '',
    },
    {
      id: 'site-tko',
      code: 'TKO-1',
      name: 'Toko Utama',
      site_type: 'MAIN_STORE',
      is_default: true,
      is_active: true,
      address: null,
      notes: null,
      created_at: '',
      updated_at: '',
    },
    {
      id: 'site-gdg1',
      code: 'GDG-1',
      name: 'Gudang 1',
      site_type: 'WAREHOUSE',
      is_default: false,
      is_active: true,
      address: null,
      notes: null,
      created_at: '',
      updated_at: '',
    },
  ];

  const sorted = sortStorageSites(sites);
  assert.deepEqual(
    sorted.map((s) => s.code),
    ['TKO-1', 'GDG-1', 'GDG-2']
  );
  assert.equal(resolveMainStoreSite(sites)?.id, 'site-tko');

  const sampleVariant: CatalogVariant = {
    id: 'var-1',
    variant_name: '40 Kg',
    sku: 'SMN-40',
    barcode: '8990001',
    current_stock: 100,
    reserved_stock: 10,
    available_stock: 90,
    min_stock: 10,
    is_active: true,
    site_stocks: [
      {
        site_id: 'site-tko',
        variant_id: 'var-1',
        current_stock: 20,
        reserved_stock: 5,
        soft_hold_stock: 3,
        available_stock: 12,
        is_stock_verified: true,
      },
      {
        site_id: 'site-gdg1',
        variant_id: 'var-1',
        current_stock: 80,
        reserved_stock: 5,
        soft_hold_stock: 0,
        available_stock: 75,
        is_stock_verified: true,
      },
    ],
    units: [
      {
        id: 'u-sak',
        unit_name: 'Sak',
        conversion_factor: 1,
        is_base_unit: true,
        sell_price: 62000,
        wholesale_price: 60000,
      },
      {
        id: 'u-do',
        unit_name: 'DO (40 Sak)',
        conversion_factor: 40,
        is_base_unit: false,
        sell_price: 2400000,
        wholesale_price: 2360000,
      },
    ],
  };

  const stockRows = buildVariantSiteStockRows(sampleVariant, sites);
  assert.equal(stockRows.length, 3);
  assert.equal(stockRows[0].site_id, 'site-tko');
  assert.equal(stockRows[0].available_stock, 12);
  assert.equal(stockRows[1].site_id, 'site-gdg1');
  assert.equal(stockRows[1].available_stock, 75);
  assert.equal(stockRows[2].site_id, 'site-gdg2');
  assert.equal(stockRows[2].available_stock, 0);

  // Permintaan 5 sak cukup di Toko Utama -> default ke Toko Utama
  assert.equal(pickDefaultFulfillmentSiteId(stockRows, 5), 'site-tko');
  // Permintaan 40 sak tidak cukup di Toko Utama -> fallback otomatis ke Gudang 1
  assert.equal(pickDefaultFulfillmentSiteId(stockRows, 40), 'site-gdg1');
  console.log('✓ Kalkulasi Stok Bebas Jual multi-lokasi & default titik ambil akurat.');

  // 4. Kalkulator Satuan (@sahabat/shared) & Hitung Mundur Soft-Hold
  const conv = convertFromUnit(2, 'u-do', sampleVariant.units);
  assert.equal(conv.baseQty, 80);
  const mixed = sumMixedUnitQuantities({ 'u-do': 1, 'u-sak': 5 }, sampleVariant.units);
  assert.equal(mixed.baseQty, 45);

  const baseNow = Date.UTC(2026, 11, 15, 10, 0, 0);
  const activeCd = getSoftHoldRemainingInfo(
    new Date(baseNow + 90 * 60 * 1000).toISOString(),
    baseNow
  );
  assert.equal(activeCd.isExpired, false);
  assert.equal(activeCd.isUrgent, false);
  assert.equal(activeCd.formattedLabel, '01j 30m 00d');

  const urgentCd = getSoftHoldRemainingInfo(
    new Date(baseNow + 2 * 60 * 1000 + 15 * 1000).toISOString(),
    baseNow
  );
  assert.equal(urgentCd.isExpired, false);
  assert.equal(urgentCd.isUrgent, true);
  assert.equal(urgentCd.formattedLabel, '02m 15d');

  const expiredCd = getSoftHoldRemainingInfo(
    new Date(baseNow - 1000).toISOString(),
    baseNow
  );
  assert.equal(expiredCd.isExpired, true);
  assert.equal(expiredCd.formattedLabel, 'HABIS WAKTU');
  console.log('✓ Kalkulator multi-satuan & hitung mundur soft-hold valid.');

  // 5. Secure Storage & Sesi Ganti Operator PIN
  const store = new Map<string, string>();
  setSecureStorageBackendForTest({
    async getItem(k) {
      return store.get(k) ?? null;
    },
    async setItem(k, v) {
      store.set(k, v);
    },
    async deleteItem(k) {
      store.delete(k);
    },
  });

  const sessionA: AuthSessionPayload = {
    access_token: 'jwt-pelayanan-1',
    refresh_token: 'ref-pelayanan-1',
    user: {
      id: 'u1',
      username: 'pelayanan1',
      email: null,
      full_name: 'Budi Pelayanan',
      role: 'pelayanan',
      is_active: true,
      must_change_password: false,
    },
    permissions: ['products:read', 'stock:read', 'orders:read', 'orders:create', 'orders:cancel'],
  };

  await persistSessionTokens(sessionA);
  assert.equal(await secureStorage.getItem(KASIR_SECURE_KEYS.ACCESS_TOKEN), 'jwt-pelayanan-1');

  const sessionB: AuthSessionPayload = {
    ...sessionA,
    access_token: 'jwt-pelayanan-2',
    refresh_token: 'ref-pelayanan-2',
    user: { ...sessionA.user, id: 'u2', username: 'pelayanan2', full_name: 'Sari Pelayanan' },
  };
  await persistSessionTokens(sessionB);
  assert.equal(await secureStorage.getItem(KASIR_SECURE_KEYS.ACCESS_TOKEN), 'jwt-pelayanan-2');
  const cached = JSON.parse((await secureStorage.getItem(KASIR_SECURE_KEYS.USER_CACHE)) || '{}');
  assert.equal(cached.user.username, 'pelayanan2');

  await clearSessionTokens();
  assert.equal(await secureStorage.getItem(KASIR_SECURE_KEYS.ACCESS_TOKEN), null);
  assert.equal(await secureStorage.getItem(KASIR_SECURE_KEYS.REFRESH_TOKEN), null);
  console.log('✓ Penyimpanan sesi JWT & rotasi operator PIN di secureStorage valid.');

  console.log('\n✅ Semua pengujian fondasi Issue #34 LULUS!');
}

runTests().catch((err) => {
  console.error('❌ testKasirPelayananFoundation GAGAL:', err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import {
  buildVariantSiteStockRows,
  pickDefaultFulfillmentSiteId,
} from '../utils/siteStock.js';
import type { StorageSite } from '../types/index.js';

function run() {
  console.log('🧪 Memulai unit test Issue #68 (kasir-mobile Belum Opname & bypass stok minus)...');

  const sites: StorageSite[] = [
    {
      id: 'site-store',
      code: 'TOKO-UTAMA',
      name: 'Toko Utama',
      site_type: 'MAIN_STORE',
      is_default: false,
      is_active: true,
    } as StorageSite,
    {
      id: 'site-wh',
      code: 'GUDANG-1',
      name: 'Gudang 1',
      site_type: 'WAREHOUSE',
      is_default: true,
      is_active: true,
    } as StorageSite,
  ];

  // 1. Lokasi Belum Opname menampilkan saldo negatif aktual (tidak di-clamp ke 0)
  const unverifiedRows = buildVariantSiteStockRows(
    {
      current_stock: -3,
      reserved_stock: 0,
      available_stock: -3,
      site_stocks: [
        {
          site_id: 'site-store',
          variant_id: 'var-1',
          current_stock: -3,
          reserved_stock: 0,
          soft_hold_stock: 0,
          available_stock: -3,
          is_stock_verified: false,
        },
        {
          site_id: 'site-wh',
          variant_id: 'var-1',
          current_stock: 0,
          reserved_stock: 0,
          soft_hold_stock: 0,
          available_stock: 0,
          is_stock_verified: true,
        },
      ],
    },
    sites
  );

  const storeRow = unverifiedRows.find((r) => r.site_id === 'site-store')!;
  const whRow = unverifiedRows.find((r) => r.site_id === 'site-wh')!;
  assert.equal(storeRow.is_stock_verified, false);
  assert.equal(storeRow.available_stock, -3, 'Saldo negatif Belum Opname tidak boleh di-clamp ke 0');
  assert.equal(whRow.is_stock_verified, true);
  assert.equal(whRow.available_stock, 0);

  // 2. Default fulfillment tetap memilih MAIN_STORE saat Belum Opname meski available negatif
  const picked = pickDefaultFulfillmentSiteId(unverifiedRows, 5);
  assert.equal(picked, 'site-store');

  // 3. Jika Toko Utama sudah verified & stok kurang, fallback ke Gudang yang cukup
  const verifiedRows = buildVariantSiteStockRows(
    {
      current_stock: 10,
      reserved_stock: 0,
      available_stock: 10,
      site_stocks: [
        {
          site_id: 'site-store',
          variant_id: 'var-1',
          current_stock: 1,
          reserved_stock: 0,
          soft_hold_stock: 0,
          available_stock: 1,
          is_stock_verified: true,
        },
        {
          site_id: 'site-wh',
          variant_id: 'var-1',
          current_stock: 9,
          reserved_stock: 0,
          soft_hold_stock: 0,
          available_stock: 9,
          is_stock_verified: true,
        },
      ],
    },
    sites
  );
  assert.equal(pickDefaultFulfillmentSiteId(verifiedRows, 5), 'site-wh');

  console.log('✅ testKasirUnverifiedStockIssue68 PASSED!');
}

run();

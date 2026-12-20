import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CashierReservation, ReservationPickupCoupon } from '../types';
import {
  buildKptCouponQrPayload,
  getItemAvailableForCouponBase,
  getReservationCouponAvailability,
  isWarehouseReservation,
} from '../utils/kasirOrder';
import { generateQrMatrix, qrPayloadToSvgMarkup } from '../utils/qrMatrix';
import { buildKptCouponSlip, buildPrimaryOrderSlips } from '../utils/escposReceipt';
import { buildKptSlipHtmlSection, buildPrimaryOrderFallbackHtml } from '../utils/htmlReceiptFallback';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KASIR_ROOT = path.resolve(__dirname, '../..');

function bytesToAscii(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ' '))
    .join('');
}

function run(): void {
  console.log('🧪 Memulai pengujian Kupon Pengambilan Gudang (KPT-...) Issue #43...\n');

  // 1. Percabangan lokasi MAIN_STORE vs WAREHOUSE & kalkulasi saldo kupon
  const mainStoreRes: CashierReservation = {
    id: 'res-main',
    reservation_code: 'TTP-20261218-0001',
    site_id: 'site-main',
    site_code: 'TKO-1',
    site_name: 'Toko Utama',
    site_type: 'MAIN_STORE',
    customer_name: 'Pak Joko',
    status: 'PENDING',
    pickup_deadline: '2026-12-25T23:59:59Z',
    created_at: '2026-12-18T08:00:00Z',
    items: [
      {
        id: 'ri-1',
        reservation_id: 'res-main',
        product_id: 'p-1',
        product_name: 'Cat Avitex',
        variant_id: 'v-1',
        variant_name: 'Putih 5Kg',
        sku: 'CAT-01',
        unit_name: 'Galon',
        conversion_factor: 1,
        qty_ordered_unit: 3,
        qty_reserved_base: 3,
        qty_picked_up_base: 0,
        remaining_base: 3,
      },
    ],
  };

  const warehousePartialRes: CashierReservation = {
    id: 'res-gdg',
    reservation_code: 'TTP-20261218-0002',
    site_id: 'site-gdg1',
    site_code: 'GDG-1',
    site_name: 'Gudang Belakang',
    site_type: 'WAREHOUSE',
    customer_name: 'Mandor Budi',
    customer_phone: '08123456789',
    status: 'PARTIAL',
    pickup_deadline: '2026-12-25T23:59:59Z',
    created_at: '2026-12-18T08:00:00Z',
    items: [
      {
        id: 'ri-2',
        reservation_id: 'res-gdg',
        product_id: 'p-2',
        product_name: 'Semen Gresik',
        variant_id: 'v-2',
        variant_name: '40 Kg',
        sku: 'SMN-40',
        unit_name: 'Sak',
        base_unit_name: 'Sak',
        conversion_factor: 1,
        qty_ordered_unit: 50,
        qty_reserved_base: 50,
        qty_picked_up_base: 10,
        remaining_base: 40,
        qty_active_coupons_base: 15,
        available_for_coupon_base: 25,
      },
    ],
  };

  const warehouseAllLockedRes: CashierReservation = {
    ...warehousePartialRes,
    id: 'res-gdg-locked',
    items: [
      {
        ...warehousePartialRes.items![0],
        remaining_base: 15,
        qty_active_coupons_base: 15,
        available_for_coupon_base: undefined, // uji fallback kalkulasi saat API field opsional kosong
      },
    ],
  };

  assert.equal(isWarehouseReservation(mainStoreRes), false);
  assert.equal(isWarehouseReservation(warehousePartialRes), true);
  assert.equal(getItemAvailableForCouponBase(warehousePartialRes.items![0]), 25);
  assert.equal(getItemAvailableForCouponBase(warehouseAllLockedRes.items![0]), 0);

  const availPartial = getReservationCouponAvailability(warehousePartialRes);
  assert.equal(availPartial.totalRemainingBase, 40);
  assert.equal(availPartial.totalActiveCouponsBase, 15);
  assert.equal(availPartial.totalAvailableForCouponBase, 25);
  assert.equal(availPartial.canIssueCoupon, true);

  const availLocked = getReservationCouponAvailability(warehouseAllLockedRes);
  assert.equal(availLocked.totalAvailableForCouponBase, 0);
  assert.equal(availLocked.canIssueCoupon, false);

  // Issue #46: Setelah kupon pertama COMPLETED parsial, sisa barang bebas kembali dan bisa diterbitkan kupon ulang
  const warehouseAfterPartialRedeemRes: CashierReservation = {
    ...warehousePartialRes,
    id: 'res-gdg-reissue',
    status: 'PARTIAL',
    items: [
      {
        ...warehousePartialRes.items![0],
        qty_reserved_base: 50,
        qty_picked_up_base: 20, // muat aktual kupon lama hanya 20 dari 50
        remaining_base: 30,
        qty_active_coupons_base: 0, // kupon lama sudah COMPLETED
        available_for_coupon_base: 30,
      },
    ],
  };
  const availReissue = getReservationCouponAvailability(warehouseAfterPartialRedeemRes);
  assert.equal(availReissue.totalRemainingBase, 30);
  assert.equal(availReissue.totalActiveCouponsBase, 0);
  assert.equal(availReissue.totalAvailableForCouponBase, 30);
  assert.equal(availReissue.canIssueCoupon, true);
  console.log('✓ Percabangan lokasi, kalkulasi saldo bebas, dan penerbitan ulang kupon (Issue #46) valid.');

  // 2. Payload QR udsahabat://kpt/:code & QR matrix/SVG
  const qrPayload = buildKptCouponQrPayload('kpt-20261218-0001');
  assert.equal(qrPayload, 'udsahabat://kpt/KPT-20261218-0001');
  const qrMatrix = generateQrMatrix(qrPayload);
  assert.ok(qrMatrix.length >= 25, 'QR payload udsahabat://kpt/... harus ter-encode valid');
  const qrSvg = qrPayloadToSvgMarkup(qrPayload, 120);
  assert.ok(qrSvg.includes('<svg') && qrSvg.includes('<path'));
  console.log('✓ Payload QR udsahabat://kpt/:code & renderer QR valid.');

  // 3. ESC/POS (58mm & 80mm) & HTML fallback untuk Kupon KPT-...
  const sampleCoupon: ReservationPickupCoupon = {
    id: 'kpt-id-1',
    coupon_code: 'KPT-20261218-0001',
    reservation_id: 'res-gdg',
    reservation_code: 'TTP-20261218-0002',
    customer_name: 'Mandor Budi',
    customer_phone: '08123456789',
    site_id: 'site-gdg1',
    site_code: 'GDG-1',
    site_name: 'Gudang Belakang',
    site_type: 'WAREHOUSE',
    status: 'PENDING_PICKUP',
    receiver_name: 'Sopir Agus',
    vehicle_plate: 'B 9988 XY',
    notes: 'Muat pagi',
    expires_at: '2026-12-18T13:00:00Z',
    issued_by_name: 'Siti Kasir',
    created_at: '2026-12-18T09:00:00Z',
    updated_at: '2026-12-18T09:00:00Z',
    items: [
      {
        id: 'kpti-1',
        coupon_id: 'kpt-id-1',
        reservation_item_id: 'ri-2',
        product_id: 'p-2',
        product_name: 'Semen Gresik',
        variant_id: 'v-2',
        variant_name: '40 Kg',
        unit_name: 'Sak',
        base_unit_name: 'Sak',
        conversion_factor: 1,
        qty_coupon_base: 15,
        qty_actual_loaded_base: null,
      },
    ],
  };

  const slip58 = buildKptCouponSlip(sampleCoupon, { paperWidth: 58, qrMode: 'raster' });
  const text58 = bytesToAscii(slip58.bytes);
  assert.ok(text58.includes('KUPON AMBIL TITIPAN GUDANG'));
  assert.ok(text58.includes('GUDANG BELAKANG'));
  assert.ok(text58.includes('KPT-20261218-0001'));
  assert.ok(text58.includes('TTP-20261218-0002'));
  assert.ok(text58.includes('Sopir Agus'));
  assert.ok(text58.includes('B 9988 XY'));
  assert.ok(text58.includes('BERLAKU S/D'));
  assert.ok(text58.includes('Semen Gresik'));

  const primarySlips = buildPrimaryOrderSlips({
    order: null,
    coupons: [sampleCoupon],
    options: { paperWidth: 80, qrMode: 'native' },
  });
  assert.equal(primarySlips.length, 1);
  assert.ok(bytesToAscii(primarySlips[0].bytes).includes('KPT-20261218-0001'));

  const htmlSection = buildKptSlipHtmlSection(sampleCoupon);
  assert.ok(htmlSection.includes('KPT-20261218-0001'));
  assert.ok(htmlSection.includes('TTP-20261218-0002'));
  assert.ok(htmlSection.includes('GUDANG BELAKANG'));
  assert.ok(htmlSection.includes('Sopir Agus'));
  assert.ok(htmlSection.includes('<svg'));

  const fullFallbackHtml = buildPrimaryOrderFallbackHtml({
    order: null,
    coupons: [sampleCoupon],
    paperWidth: 58,
  });
  assert.ok(fullFallbackHtml.includes('KPT-20261218-0001'));
  console.log('✓ Generator struk thermal ESC/POS & fallback HTML kupon KPT-... valid.');

  // 4. Pemeriksaan integrasi berkas UI & API client
  const apiSrc = fs.readFileSync(path.join(KASIR_ROOT, 'src/services/apiClient.ts'), 'utf8');
  assert.ok(apiSrc.includes('/coupons'));
  assert.ok(apiSrc.includes('/reservation-coupons/'));
  assert.ok(apiSrc.includes('issueReservationCoupon'));
  assert.ok(apiSrc.includes('cancelReservationCoupon'));

  const resScreenSrc = fs.readFileSync(
    path.join(KASIR_ROOT, 'app/(workspace)/reservations.tsx'),
    'utf8'
  );
  assert.ok(resScreenSrc.includes('Terbitkan Kupon Gudang (KPT-...)'));
  assert.ok(resScreenSrc.includes('Serahkan Barang'));
  assert.ok(resScreenSrc.includes('Batalkan Kupon'));
  assert.ok(resScreenSrc.includes('Pratinjau / Cetak Ulang Kupon'));

  const modalSrc = fs.readFileSync(
    path.join(KASIR_ROOT, 'src/components/OrderReceiptPreviewModal.tsx'),
    'utf8'
  );
  assert.ok(modalSrc.includes('buildKptCouponQrPayload'));
  assert.ok(modalSrc.includes('printSingleKptCoupon'));
  console.log('✓ Kontrak API client, layar reservasi, dan modal pratinjau KPT-... terintegrasi.\n');

  console.log('✅ Semua pengujian Issue #43 lulus!');
}

run();

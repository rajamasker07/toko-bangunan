import assert from 'node:assert/strict';
import {
  clearSavedPrinterDevice,
  loadPrinterPreferences,
  savePrinterPreferences,
} from '../storage/printerPreferences';
import {
  generateQrMatrix,
  qrMatrixToEscPosRaster,
  qrPayloadToSvgMarkup,
} from '../utils/qrMatrix';
import {
  buildMainStoreSlip,
  buildPrimaryOrderSlips,
  buildTestPrintSlip,
  buildTtpReservationSlip,
  getColumnsForPaperWidth,
} from '../utils/escposReceipt';
import {
  buildPrimaryOrderFallbackHtml,
  escapeHtml,
} from '../utils/htmlReceiptFallback';
import { executeThermalPrintWithFallback } from '../services/thermalPrinterService';
import type { CashierReservation, ServiceOrder } from '../types';

function bytesToAscii(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ' '))
    .join('');
}

async function run() {
  // 1. Test MMKV / fallback storage preferences
  const initial = loadPrinterPreferences();
  assert.equal(initial.paperWidth, 58);
  assert.equal(initial.qrMode, 'raster');
  assert.equal(initial.autoPrintOnConfirm, true);
  assert.equal(initial.printerAddress, null);

  const saved = savePrinterPreferences({
    printerAddress: '66:32:1A:88:90:11',
    printerName: 'RPP02N-Thermal',
    paperWidth: 80,
    qrMode: 'native',
    autoPrintOnConfirm: false,
  });
  assert.equal(saved.printerAddress, '66:32:1A:88:90:11');
  assert.equal(saved.paperWidth, 80);
  assert.equal(saved.qrMode, 'native');
  assert.equal(saved.autoPrintOnConfirm, false);

  const cleared = clearSavedPrinterDevice();
  assert.equal(cleared.printerAddress, null);
  assert.equal(cleared.printerName, null);
  assert.equal(cleared.paperWidth, 80);

  // Kembalikan default
  savePrinterPreferences({
    paperWidth: 58,
    qrMode: 'raster',
    autoPrintOnConfirm: true,
  });

  // 2. Test QR Matrix & Raster ESC/POS
  const matrix = generateQrMatrix('PKP-20261217-0001');
  assert.equal(matrix.length, 25, 'PKP 17-char payload must fit Version 2 (25x25)');
  assert.equal(matrix[0][0], true, 'Top-left finder pattern corner');
  assert.equal(matrix[0][24], true, 'Top-right finder pattern corner');
  assert.equal(matrix[24][0], true, 'Bottom-left finder pattern corner');

  const raster = qrMatrixToEscPosRaster(matrix, 6);
  assert.equal(raster[0], 0x1d);
  assert.equal(raster[1], 0x76);
  assert.equal(raster[2], 0x30);
  assert.equal(raster[3], 0x00);

  const svgMarkup = qrPayloadToSvgMarkup('TTP-20261217-ABCD', 120);
  assert.ok(svgMarkup.includes('<svg'));
  assert.ok(svgMarkup.includes('<path'));

  // 3. Test ESC/POS Slip Splitting (Hanya PKP Gudang, Toko Utama Opsional)
  assert.equal(getColumnsForPaperWidth(58), 32);
  assert.equal(getColumnsForPaperWidth(80), 48);

  const sampleOrder: ServiceOrder = {
    id: 'ord-1',
    queue_code: 'P-20261217-0001',
    queue_date: '2026-12-17',
    status: 'CONFIRMED',
    fulfillment_mode: 'PICKUP_NOW',
    customer_name: 'Bpk. Hendra',
    customer_phone: '08123456789',
    notes: null,
    confirmed_by: 'u-kasir',
    confirmed_by_name: 'Siti',
    confirmed_at: '2026-12-17T10:00:00.000Z',
    cancelled_by: null,
    cancelled_at: null,
    cancel_reason: null,
    created_at: '2026-12-17T09:50:00.000Z',
    updated_at: '2026-12-17T10:00:00.000Z',
    expires_at: '2026-12-17T11:50:00.000Z',
    expired_at: null,
    created_by: 'u-1',
    items: [
      {
        id: 'oi-1',
        order_id: 'ord-1',
        variant_id: 'v-1',
        product_name: 'Cat Avitex',
        variant_name: 'Putih 5Kg',
        unit_name: 'Galon',
        qty_unit: 2,
        qty_base: 2,
        conversion_factor: 1,
        fulfillment_site_id: 'site-main',
        fulfillment_site_name: 'Toko Utama',
        fulfillment_site_type: 'MAIN_STORE',
        sell_price: 150000,
      },
      {
        id: 'oi-2',
        order_id: 'ord-1',
        variant_id: 'v-2',
        product_name: 'Semen Gresik',
        variant_name: '40 Kg',
        unit_name: 'Sak',
        qty_unit: 20,
        qty_base: 20,
        conversion_factor: 1,
        fulfillment_site_id: 'site-g1',
        fulfillment_site_name: 'Gudang Belakang',
        fulfillment_site_type: 'WAREHOUSE',
        sell_price: 62000,
      },
    ],
    pickup_tickets: [
      {
        id: 'pkp-1',
        ticket_code: 'PKP-20261217-0001',
        order_id: 'ord-1',
        site_id: 'site-g1',
        site_code: 'GDG-1',
        site_name: 'Gudang Belakang',
        status: 'PENDING_PICKUP',
        created_at: '2026-12-17T10:00:00.000Z',
        updated_at: '2026-12-17T10:00:00.000Z',
        items: [
          {
            order_item_id: 'oi-2',
            variant_id: 'v-2',
            product_name: 'Semen Gresik',
            variant_name: '40 Kg',
            unit_name: 'Sak',
            qty_unit: 20,
            conversion_factor: 1,
            qty_base: 20,
          },
        ],
      },
      {
        id: 'pkp-2',
        ticket_code: 'PKP-20261217-0002',
        order_id: 'ord-1',
        site_id: 'site-g2',
        site_code: 'GDG-2',
        site_name: 'Gudang Pipa',
        status: 'PENDING_PICKUP',
        created_at: '2026-12-17T10:00:00.000Z',
        updated_at: '2026-12-17T10:00:00.000Z',
        items: [
          {
            order_item_id: 'oi-3',
            variant_id: 'v-3',
            product_name: 'Pipa PVC Rucika',
            variant_name: '3 Inch',
            unit_name: 'Batang',
            qty_unit: 10,
            conversion_factor: 1,
            qty_base: 10,
          },
        ],
      },
    ],
  };

  const primarySlips = buildPrimaryOrderSlips({
    order: sampleOrder,
    options: { paperWidth: 58, qrMode: 'raster' },
  });
  assert.equal(
    primarySlips.length,
    2,
    'Primary slips must only include the 2 PKP warehouse tickets (Toko Utama optional)'
  );
  const slip1Text = bytesToAscii(primarySlips[0].bytes);
  const slip2Text = bytesToAscii(primarySlips[1].bytes);
  assert.ok(slip1Text.includes('GUDANG BELAKANG'));
  assert.ok(slip1Text.includes('PKP-20261217-0001'));
  assert.ok(slip2Text.includes('GUDANG PIPA'));
  assert.ok(slip2Text.includes('PKP-20261217-0002'));

  // Optional Toko Utama slip
  const mainStoreSlip = buildMainStoreSlip(
    sampleOrder,
    sampleOrder.items!.filter((i) => i.fulfillment_site_type === 'MAIN_STORE'),
    { paperWidth: 58 }
  );
  assert.ok(bytesToAscii(mainStoreSlip.bytes).includes('SLIP BARANG TOKO UTAMA'));

  // TTP Reservation slip
  const sampleRes: CashierReservation = {
    id: 'res-1',
    reservation_code: 'TTP-20261217-ABCD',
    site_name: 'Gudang Belakang',
    customer_name: 'Mandor Budi',
    customer_phone: '08111122233',
    status: 'PENDING',
    pickup_deadline: '2026-12-24T23:59:59.000Z',
    created_at: '2026-12-17T10:00:00.000Z',
    items: [
      {
        id: 'ri-1',
        reservation_id: 'res-1',
        product_id: 'p-1',
        product_name: 'Besi Beton',
        variant_id: 'v-10',
        variant_name: '10mm',
        sku: 'BS-10',
        unit_name: 'Batang',
        base_unit_name: 'Batang',
        conversion_factor: 1,
        qty_ordered_unit: 50,
        qty_reserved_base: 50,
        qty_picked_up_base: 0,
        remaining_base: 50,
      },
    ],
  };
  const ttpSlip = buildTtpReservationSlip(sampleRes, { paperWidth: 80, qrMode: 'raster' });
  const ttpText = bytesToAscii(ttpSlip.bytes);
  assert.ok(ttpText.includes('TTP-20261217-ABCD'));
  assert.ok(ttpText.includes('BATAS AMBIL'));
  assert.ok(ttpText.includes('Mandor Budi'));

  const testSlip = buildTestPrintSlip({ paperWidth: 58, qrMode: 'raster' });
  assert.ok(bytesToAscii(testSlip.bytes).includes('TEST PRINT PRINTER THERMAL'));

  // 4. Test HTML Fallback
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  const fallbackHtml = buildPrimaryOrderFallbackHtml({
    order: sampleOrder,
    paperWidth: 58,
  });
  assert.ok(fallbackHtml.includes('GUDANG BELAKANG'));
  assert.ok(fallbackHtml.includes('GUDANG PIPA'));
  assert.ok(fallbackHtml.includes('page-break-after: always'));
  assert.ok(fallbackHtml.includes('<svg'));

  // 5. Test Fallback Anti-Macet Orchestration
  let writtenChunks = 0;
  let fallbackHtmlCalled = false;

  const btSuccess = await executeThermalPrintWithFallback({
    slips: primarySlips,
    fallbackHtml,
    preferencesOverride: {
      printerAddress: '66:32:1A:88:90:11',
      printerName: 'RPP02N',
      paperWidth: 58,
      qrMode: 'raster',
      autoPrintOnConfirm: true,
    },
    nativeAdapterOverride: {
      isSupported: () => true,
      isEnabled: () => true,
      connect: async () => true,
      writeBase64: async () => {
        writtenChunks += 1;
        return true;
      },
    },
    printHtmlFn: async () => {
      fallbackHtmlCalled = true;
    },
  });
  assert.equal(btSuccess.ok, true);
  assert.equal(btSuccess.method, 'bluetooth');
  assert.equal(writtenChunks, 2);
  assert.equal(fallbackHtmlCalled, false);

  // Simulasi printer Bluetooth mati / terputus -> otomatis fallback ke expo-print
  let capturedHtml = '';
  const btOfflineFallback = await executeThermalPrintWithFallback({
    slips: primarySlips,
    fallbackHtml,
    preferencesOverride: {
      printerAddress: '66:32:1A:88:90:11',
      printerName: 'RPP02N',
      paperWidth: 58,
      qrMode: 'raster',
      autoPrintOnConfirm: true,
    },
    nativeAdapterOverride: {
      isSupported: () => true,
      isEnabled: () => true,
      connect: async () => {
        throw new Error('Socket Bluetooth timeout');
      },
      writeBase64: async () => true,
    },
    printHtmlFn: async (html) => {
      capturedHtml = html;
    },
  });
  assert.equal(btOfflineFallback.ok, true);
  assert.equal(btOfflineFallback.method, 'fallback_system');
  assert.ok(btOfflineFallback.fallbackReason?.includes('Socket Bluetooth timeout'));
  assert.ok(capturedHtml.includes('PKP-20261217-0001'));

  console.log('✓ Semua pengujian Issue #37 (MMKV, QR, ESC/POS 58/80mm, PKP Split, TTP & Fallback) lulus!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

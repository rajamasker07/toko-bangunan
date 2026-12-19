import { formatQty } from '@sahabat/shared/format';
import type { ThermalPaperWidth } from '../storage/printerPreferences';
import type {
  CashierReservation,
  ReservationPickupCoupon,
  ServiceOrder,
  ServiceOrderItem,
  WarehousePickupTicket,
} from '../types';
import { buildKptCouponQrPayload } from './kasirOrder';
import { qrPayloadToSvgMarkup } from './qrMatrix';

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

function formatDateOnly(iso?: string | null): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return String(iso);
  }
}

function wrapReceiptHtmlDocument(bodySections: string[], paperWidth: ThermalPaperWidth): string {
  const widthCss = paperWidth === 80 ? '76mm' : '54mm';
  const pageWidthCss = paperWidth === 80 ? '80mm' : '58mm';

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Struk UD Sahabat</title>
  <style>
    @page {
      size: ${pageWidthCss} auto;
      margin: 2mm;
    }
    * { box-sizing: border-box; }
    body {
      font-family: 'Courier New', Courier, monospace;
      color: #000000;
      margin: 0;
      padding: 6px;
      background: #ffffff;
      font-size: 11px;
      line-height: 1.35;
    }
    .slip {
      width: 100%;
      max-width: ${widthCss};
      margin: 0 auto 14px auto;
      padding-bottom: 10px;
      border-bottom: 1px dashed #000000;
    }
    .slip:not(:last-child) {
      page-break-after: always;
    }
    .center { text-align: center; }
    .bold { font-weight: 700; }
    .brand { font-size: 14px; font-weight: 800; letter-spacing: 0.4px; }
    .sub-brand { font-size: 11px; font-weight: 700; margin-bottom: 6px; }
    .divider { border-top: 1px dashed #000000; margin: 6px 0; }
    .warehouse-box {
      border: 1.5px solid #000000;
      padding: 5px 6px;
      margin: 6px 0;
      text-align: center;
    }
    .warehouse-label { font-size: 9px; text-transform: uppercase; }
    .warehouse-name { font-size: 15px; font-weight: 800; text-transform: uppercase; margin-top: 2px; }
    .meta-line { margin: 2px 0; word-break: break-word; }
    .item-row {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 8px;
      margin: 4px 0;
    }
    .item-name { flex: 1; font-weight: 700; }
    .item-qty { font-weight: 800; white-space: nowrap; }
    .qr-wrap { text-align: center; margin: 8px 0 4px 0; }
    .qr-code-text { font-size: 12px; font-weight: 800; letter-spacing: 0.5px; margin-top: 4px; }
    .hint { font-size: 10px; text-align: center; margin-top: 4px; }
  </style>
</head>
<body>
${bodySections.join('\n')}
</body>
</html>`;
}

export function buildPkpSlipHtmlSection(
  ticket: WarehousePickupTicket,
  order: ServiceOrder | null
): string {
  const warehouseName = (ticket.site_name || ticket.site_code || 'GUDANG').toUpperCase();
  const qrSvg = qrPayloadToSvgMarkup(ticket.ticket_code, 130);
  const itemsHtml = (ticket.items || [])
    .map(
      (it) => `
      <div class="item-row">
        <div class="item-name">${escapeHtml(it.product_name)} (${escapeHtml(it.variant_name)})</div>
        <div class="item-qty">${escapeHtml(formatQty(it.qty_unit))} ${escapeHtml(it.unit_name)}</div>
      </div>`
    )
    .join('');

  return `<section class="slip">
    <div class="center brand">UD SAHABAT</div>
    <div class="center sub-brand">SURAT AMBIL GUDANG</div>
    <div class="warehouse-box">
      <div class="warehouse-label">Tujuan Gudang</div>
      <div class="warehouse-name">${escapeHtml(warehouseName)}</div>
    </div>
    <div class="meta-line"><span class="bold">TIKET:</span> ${escapeHtml(ticket.ticket_code)}</div>
    ${order?.queue_code ? `<div class="meta-line"><span class="bold">NOTA :</span> ${escapeHtml(order.queue_code)}</div>` : ''}
    <div class="meta-line"><span class="bold">WAKTU:</span> ${escapeHtml(formatDateTime(order?.confirmed_at || order?.updated_at))}</div>
    <div class="meta-line"><span class="bold">PELANGGAN:</span> ${escapeHtml(order?.customer_name || 'Pelanggan Umum')}</div>
    ${order?.customer_phone ? `<div class="meta-line"><span class="bold">NO HP:</span> ${escapeHtml(order.customer_phone)}</div>` : ''}
    ${order?.confirmed_by_name ? `<div class="meta-line"><span class="bold">KASIR:</span> ${escapeHtml(order.confirmed_by_name)}</div>` : ''}
    <div class="divider"></div>
    <div class="bold" style="margin-bottom:4px;">DAFTAR BARANG:</div>
    ${itemsHtml || '<div class="meta-line">(Lihat detail di aplikasi)</div>'}
    <div class="divider"></div>
    <div class="qr-wrap">
      ${qrSvg}
      <div class="qr-code-text">${escapeHtml(ticket.ticket_code)}</div>
    </div>
    <div class="hint">Scan QR ini di Aplikasi Gudang saat serah-terima barang.</div>
  </section>`;
}

export function buildMainStoreSlipHtmlSection(
  order: ServiceOrder,
  mainStoreItems: readonly ServiceOrderItem[]
): string {
  const itemsHtml = mainStoreItems
    .map(
      (it) => `
      <div class="item-row">
        <div class="item-name">${escapeHtml(it.product_name)} (${escapeHtml(it.variant_name)})</div>
        <div class="item-qty">${escapeHtml(formatQty(it.qty_unit))} ${escapeHtml(it.unit_name)}</div>
      </div>`
    )
    .join('');

  return `<section class="slip">
    <div class="center brand">UD SAHABAT</div>
    <div class="center sub-brand">SLIP BARANG TOKO UTAMA</div>
    <div class="divider"></div>
    <div class="meta-line"><span class="bold">NOTA :</span> ${escapeHtml(order.queue_code)}</div>
    <div class="meta-line"><span class="bold">WAKTU:</span> ${escapeHtml(formatDateTime(order.confirmed_at || order.updated_at))}</div>
    <div class="meta-line"><span class="bold">PELANGGAN:</span> ${escapeHtml(order.customer_name || 'Pelanggan Umum')}</div>
    ${order.confirmed_by_name ? `<div class="meta-line"><span class="bold">KASIR:</span> ${escapeHtml(order.confirmed_by_name)}</div>` : ''}
    <div class="divider"></div>
    <div class="bold" style="margin-bottom:4px;">AMBIL DI TOKO UTAMA:</div>
    ${itemsHtml}
    <div class="divider"></div>
    <div class="hint">Stok Toko Utama telah dipotong otomatis.</div>
  </section>`;
}

export function buildTtpSlipHtmlSection(reservation: CashierReservation): string {
  const siteName = (reservation.site_name || reservation.site_code || 'LOKASI UTAMA').toUpperCase();
  const qrSvg = qrPayloadToSvgMarkup(reservation.reservation_code, 130);
  const itemsHtml = (reservation.items || [])
    .map((it) => {
      const baseLabel = it.base_unit_name || it.unit_name;
      return `
      <div style="margin:5px 0;">
        <div class="bold">${escapeHtml(it.product_name)} (${escapeHtml(it.variant_name)})</div>
        <div style="font-size:10px;">Pesan: ${escapeHtml(formatQty(it.qty_ordered_unit))} ${escapeHtml(it.unit_name)} | Sisa: ${escapeHtml(formatQty(it.remaining_base))} ${escapeHtml(baseLabel)}</div>
      </div>`;
    })
    .join('');

  return `<section class="slip">
    <div class="center brand">UD SAHABAT</div>
    <div class="center sub-brand">BUKTI TITIP BARANG (TTP)</div>
    <div class="divider"></div>
    <div class="meta-line"><span class="bold">KODE  :</span> ${escapeHtml(reservation.reservation_code)}</div>
    <div class="meta-line"><span class="bold">LOKASI:</span> ${escapeHtml(siteName)}</div>
    <div class="meta-line"><span class="bold">TGL   :</span> ${escapeHtml(formatDateTime(reservation.created_at))}</div>
    <div class="meta-line"><span class="bold">PELANGGAN:</span> ${escapeHtml(reservation.customer_name)}</div>
    ${reservation.customer_phone ? `<div class="meta-line"><span class="bold">NO HP :</span> ${escapeHtml(reservation.customer_phone)}</div>` : ''}
    <div class="divider"></div>
    <div class="bold">BATAS AMBIL: ${escapeHtml(formatDateOnly(reservation.pickup_deadline))}</div>
    <div class="divider"></div>
    <div class="bold" style="margin-bottom:4px;">RINCIAN BARANG TITIPAN:</div>
    ${itemsHtml || '<div class="meta-line">(Tidak ada rincian barang)</div>'}
    ${reservation.notes ? `<div class="divider"></div><div class="meta-line">Catatan: ${escapeHtml(reservation.notes)}</div>` : ''}
    <div class="divider"></div>
    <div class="qr-wrap">
      ${qrSvg}
      <div class="qr-code-text">${escapeHtml(reservation.reservation_code)}</div>
    </div>
    <div class="hint">Tunjukkan struk ini saat pengambilan barang titipan.</div>
  </section>`;
}

export function buildKptSlipHtmlSection(coupon: ReservationPickupCoupon): string {
  const warehouseName = (coupon.site_name || coupon.site_code || 'GUDANG').toUpperCase();
  const qrPayload = buildKptCouponQrPayload(coupon.coupon_code);
  const qrSvg = qrPayloadToSvgMarkup(qrPayload, 130);
  const itemsHtml = (coupon.items || [])
    .map((it) => {
      const baseLabel = it.base_unit_name || it.unit_name;
      return `
      <div class="item-row">
        <div class="item-name">${escapeHtml(it.product_name || 'Produk')} (${escapeHtml(it.variant_name || '-')})</div>
        <div class="item-qty">${escapeHtml(formatQty(it.qty_coupon_base))} ${escapeHtml(baseLabel)}</div>
      </div>`;
    })
    .join('');

  return `<section class="slip">
    <div class="center brand">UD SAHABAT</div>
    <div class="center sub-brand">KUPON AMBIL TITIPAN GUDANG</div>
    <div class="warehouse-box">
      <div class="warehouse-label">Tujuan Gudang</div>
      <div class="warehouse-name">${escapeHtml(warehouseName)}</div>
    </div>
    <div class="meta-line"><span class="bold">KUPON  :</span> ${escapeHtml(coupon.coupon_code)}</div>
    ${coupon.reservation_code ? `<div class="meta-line"><span class="bold">REF TTP:</span> ${escapeHtml(coupon.reservation_code)}</div>` : ''}
    ${coupon.customer_name ? `<div class="meta-line"><span class="bold">PELANGGAN:</span> ${escapeHtml(coupon.customer_name)}</div>` : ''}
    <div class="meta-line"><span class="bold">PENERIMA:</span> ${escapeHtml(coupon.receiver_name)}</div>
    ${coupon.vehicle_plate ? `<div class="meta-line"><span class="bold">PLAT   :</span> ${escapeHtml(coupon.vehicle_plate)}</div>` : ''}
    ${coupon.issued_by_name ? `<div class="meta-line"><span class="bold">KASIR  :</span> ${escapeHtml(coupon.issued_by_name)}</div>` : ''}
    <div class="divider"></div>
    <div class="bold">BERLAKU S/D: ${escapeHtml(formatDateTime(coupon.expires_at))}</div>
    <div class="divider"></div>
    <div class="bold" style="margin-bottom:4px;">BARANG DIAMBIL:</div>
    ${itemsHtml || '<div class="meta-line">(Lihat detail di aplikasi)</div>'}
    ${coupon.notes ? `<div class="divider"></div><div class="meta-line">Catatan: ${escapeHtml(coupon.notes)}</div>` : ''}
    <div class="divider"></div>
    <div class="qr-wrap">
      ${qrSvg}
      <div class="qr-code-text">${escapeHtml(coupon.coupon_code)}</div>
    </div>
    <div class="hint">Scan QR kupon ini di Aplikasi Gudang saat muat barang.</div>
  </section>`;
}

export function buildPrimaryOrderFallbackHtml(params: {
  order: ServiceOrder | null;
  reservations?: readonly CashierReservation[];
  coupons?: readonly ReservationPickupCoupon[];
  paperWidth: ThermalPaperWidth;
}): string {
  const { order, reservations = [], coupons = [], paperWidth } = params;
  if (!order && coupons.length > 0) {
    return wrapReceiptHtmlDocument(
      coupons.map((c) => buildKptSlipHtmlSection(c)),
      paperWidth
    );
  }
  const isReservation =
    order?.fulfillment_mode === 'RESERVATION' || (!order && reservations.length > 0);

  const sections = isReservation
    ? reservations.map((r) => buildTtpSlipHtmlSection(r))
    : (order?.pickup_tickets || []).map((t) => buildPkpSlipHtmlSection(t, order));

  return wrapReceiptHtmlDocument(sections, paperWidth);
}

export function buildSingleSlipFallbackHtml(
  sectionHtml: string,
  paperWidth: ThermalPaperWidth
): string {
  return wrapReceiptHtmlDocument([sectionHtml], paperWidth);
}

export function buildTestPrintFallbackHtml(paperWidth: ThermalPaperWidth): string {
  const qrSvg = qrPayloadToSvgMarkup('UD-SAHABAT-OK', 120);
  const section = `<section class="slip">
    <div class="center brand">UD SAHABAT</div>
    <div class="center sub-brand">TEST FALLBACK CETAK SISTEM / PDF</div>
    <div class="divider"></div>
    <div class="meta-line"><span class="bold">Kertas:</span> ${paperWidth}mm</div>
    <div class="meta-line"><span class="bold">Waktu :</span> ${escapeHtml(formatDateTime(new Date().toISOString()))}</div>
    <div class="divider"></div>
    <div class="qr-wrap">
      ${qrSvg}
      <div class="qr-code-text">UD-SAHABAT-OK</div>
    </div>
    <div class="hint">Fallback expo-print siap digunakan saat printer Bluetooth offline.</div>
  </section>`;
  return wrapReceiptHtmlDocument([section], paperWidth);
}

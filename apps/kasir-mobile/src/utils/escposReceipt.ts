import { formatQty } from '@sahabat/shared/format';
import type { ThermalPaperWidth, ThermalQrMode } from '../storage/printerPreferences';
import type {
  CashierReservation,
  ReservationPickupCoupon,
  ServiceOrder,
  ServiceOrderItem,
  WarehousePickupTicket,
} from '../types';
import { buildKptCouponQrPayload } from './kasirOrder';
import {
  generateQrMatrix,
  qrMatrixToEscPosRaster,
  qrPayloadToEscPosNative,
} from './qrMatrix';

export interface EscPosBuildOptions {
  paperWidth: ThermalPaperWidth;
  qrMode?: ThermalQrMode;
}

export interface ThermalPrintSlip {
  id: string;
  label: string;
  bytes: Uint8Array;
  base64: string;
}

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function uint8ToBase64(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f];
    out += i + 1 < len ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : '=';
    out += i + 2 < len ? BASE64_ALPHABET[triplet & 0x3f] : '=';
  }
  return out;
}

export function getColumnsForPaperWidth(paperWidth: ThermalPaperWidth): number {
  return paperWidth === 80 ? 48 : 32;
}

function sanitizeAscii(text: string): string {
  return String(text || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function encodeAscii(text: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    bytes.push(code >= 0x20 && code <= 0x7e ? code : 0x20);
  }
  return bytes;
}

function wrapText(text: string, maxCols: number): string[] {
  const clean = sanitizeAscii(text);
  if (!clean) return [''];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (word.length > maxCols) {
      if (current) {
        lines.push(current);
        current = '';
      }
      for (let i = 0; i < word.length; i += maxCols) {
        lines.push(word.slice(i, i + maxCols));
      }
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCols) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function formatShortDateTime(iso?: string | null): string {
  if (!iso) return '-';
  try {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return String(iso);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
  } catch {
    return String(iso);
  }
}

function formatShortDateOnly(iso?: string | null): string {
  if (!iso) return '-';
  try {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return String(iso);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  } catch {
    return String(iso);
  }
}

class EscPosBuilder {
  private buf: number[] = [];
  readonly cols: number;

  constructor(paperWidth: ThermalPaperWidth) {
    this.cols = getColumnsForPaperWidth(paperWidth);
    // ESC @ (Initialize printer)
    this.buf.push(ESC, 0x40);
  }

  align(mode: 'left' | 'center' | 'right'): this {
    const n = mode === 'center' ? 1 : mode === 'right' ? 2 : 0;
    this.buf.push(ESC, 0x61, n);
    return this;
  }

  bold(enabled: boolean): this {
    this.buf.push(ESC, 0x45, enabled ? 1 : 0);
    return this;
  }

  size(scale: 'normal' | 'tall' | 'large'): this {
    // GS ! n: 0x00 normal, 0x01 double height, 0x11 double width + height
    const n = scale === 'large' ? 0x11 : scale === 'tall' ? 0x01 : 0x00;
    this.buf.push(GS, 0x21, n);
    return this;
  }

  line(text = ''): this {
    this.buf.push(...encodeAscii(text), LF);
    return this;
  }

  wrappedLine(text: string): this {
    for (const part of wrapText(text, this.cols)) {
      this.line(part);
    }
    return this;
  }

  twoColumn(leftText: string, rightText: string): this {
    const left = sanitizeAscii(leftText);
    const right = sanitizeAscii(rightText);
    if (left.length + 1 + right.length <= this.cols) {
      const gap = this.cols - left.length - right.length;
      return this.line(`${left}${' '.repeat(gap)}${right}`);
    }
    // Jika panjang, cetak kiri dulu lalu kanan rata kanan
    this.wrappedLine(left);
    const pad = Math.max(0, this.cols - right.length);
    return this.line(`${' '.repeat(pad)}${right}`);
  }

  divider(char = '-'): this {
    return this.line(char.repeat(this.cols));
  }

  feed(lines = 1): this {
    for (let i = 0; i < lines; i += 1) {
      this.buf.push(LF);
    }
    return this;
  }

  qrCode(payload: string, qrMode: ThermalQrMode = 'raster', paperWidth: ThermalPaperWidth = 58): this {
    this.align('center');
    if (qrMode === 'native') {
      const nativeBytes = qrPayloadToEscPosNative(payload, paperWidth === 80 ? 7 : 6);
      for (const b of nativeBytes) this.buf.push(b);
      this.feed(1);
    } else {
      const matrix = generateQrMatrix(payload);
      // 58mm = max ~384px, 80mm = max ~576px; V2 QR = 25 + 4 quiet = 29 modules -> scale 6 = 174px
      const scale = paperWidth === 80 ? 7 : 6;
      const raster = qrMatrixToEscPosRaster(matrix, scale);
      for (const b of raster) this.buf.push(b);
      this.feed(1);
    }
    return this;
  }

  cut(): this {
    this.align('center');
    this.bold(false);
    this.size('normal');
    this.line('- - - POTONG DI SINI - - -');
    this.feed(3);
    // GS V 66 0 (Feed & partial cut, aman diabaikan oleh printer tanpa autocutter)
    this.buf.push(GS, 0x56, 0x42, 0x00);
    return this;
  }

  build(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

export function buildPkpWarehouseSlip(
  ticket: WarehousePickupTicket,
  order: ServiceOrder | null,
  options: EscPosBuildOptions
): ThermalPrintSlip {
  const b = new EscPosBuilder(options.paperWidth);
  const qrMode = options.qrMode ?? 'raster';
  const warehouseUpper = sanitizeAscii(
    ticket.site_name || ticket.site_code || 'GUDANG'
  ).toUpperCase();

  b.align('center')
    .bold(true)
    .line('UD SAHABAT')
    .line('SURAT AMBIL GUDANG')
    .bold(false)
    .divider('=');

  b.align('center').line('TUJUAN GUDANG:').bold(true).size('large');
  // Saat font 2x width aktif, lebar efektif menjadi setengah kolom
  const bigCols = Math.max(12, Math.floor(b.cols / 2));
  for (const part of wrapText(warehouseUpper, bigCols)) {
    b.line(part);
  }
  b.size('normal').bold(false).divider('-');

  b.align('left')
    .bold(true)
    .line(`TIKET : ${sanitizeAscii(ticket.ticket_code)}`)
    .bold(false);
  if (order?.queue_code) {
    b.line(`NOTA  : ${sanitizeAscii(order.queue_code)}`);
  }
  b.line(`WAKTU : ${formatShortDateTime(order?.confirmed_at || order?.updated_at)}`);
  b.wrappedLine(`PELANGGAN: ${order?.customer_name || 'Pelanggan Umum'}`);
  if (order?.customer_phone) {
    b.line(`NO HP : ${sanitizeAscii(order.customer_phone)}`);
  }
  if (order?.confirmed_by_name) {
    b.line(`KASIR : ${sanitizeAscii(order.confirmed_by_name)}`);
  }
  b.divider('-');

  b.bold(true).line('DAFTAR BARANG:').bold(false);
  const items = ticket.items || [];
  if (items.length === 0) {
    b.line('(Lihat detail pada aplikasi)');
  } else {
    for (const item of items) {
      const title = `${item.product_name} (${item.variant_name})`;
      const qtyLabel = `${formatQty(item.qty_unit)} ${item.unit_name}`;
      b.twoColumn(title, qtyLabel);
    }
  }

  b.divider('-')
    .qrCode(ticket.ticket_code, qrMode, options.paperWidth)
    .align('center')
    .bold(true)
    .line(sanitizeAscii(ticket.ticket_code))
    .bold(false)
    .wrappedLine('Scan QR ini di Aplikasi Gudang saat serah-terima barang.')
    .cut();

  const bytes = b.build();
  return {
    id: `pkp-${ticket.id || ticket.ticket_code}`,
    label: `Tiket ${ticket.ticket_code} (${warehouseUpper})`,
    bytes,
    base64: uint8ToBase64(bytes),
  };
}

export function buildMainStoreSlip(
  order: ServiceOrder,
  mainStoreItems: readonly ServiceOrderItem[],
  options: EscPosBuildOptions
): ThermalPrintSlip {
  const b = new EscPosBuilder(options.paperWidth);

  b.align('center')
    .bold(true)
    .line('UD SAHABAT')
    .line('SLIP BARANG TOKO UTAMA')
    .bold(false)
    .divider('=');

  b.align('left')
    .line(`NOTA  : ${sanitizeAscii(order.queue_code)}`)
    .line(`WAKTU : ${formatShortDateTime(order.confirmed_at || order.updated_at)}`)
    .wrappedLine(`PELANGGAN: ${order.customer_name || 'Pelanggan Umum'}`);
  if (order.confirmed_by_name) {
    b.line(`KASIR : ${sanitizeAscii(order.confirmed_by_name)}`);
  }
  b.divider('-');

  b.bold(true).line('AMBIL DI TOKO UTAMA:').bold(false);
  for (const item of mainStoreItems) {
    const title = `${item.product_name} (${item.variant_name})`;
    const qtyLabel = `${formatQty(item.qty_unit)} ${item.unit_name}`;
    b.twoColumn(title, qtyLabel);
  }

  b.divider('-')
    .align('center')
    .wrappedLine('Stok Toko Utama telah dipotong otomatis.')
    .cut();

  const bytes = b.build();
  return {
    id: `main-${order.id}`,
    label: `Slip Toko Utama (${order.queue_code})`,
    bytes,
    base64: uint8ToBase64(bytes),
  };
}

export function buildTtpReservationSlip(
  reservation: CashierReservation,
  options: EscPosBuildOptions
): ThermalPrintSlip {
  const b = new EscPosBuilder(options.paperWidth);
  const qrMode = options.qrMode ?? 'raster';
  const siteUpper = sanitizeAscii(
    reservation.site_name || reservation.site_code || 'LOKASI UTAMA'
  ).toUpperCase();

  b.align('center')
    .bold(true)
    .line('UD SAHABAT')
    .line('BUKTI TITIP BARANG (TTP)')
    .bold(false)
    .divider('=');

  b.align('left')
    .bold(true)
    .line(`KODE   : ${sanitizeAscii(reservation.reservation_code)}`)
    .bold(false)
    .line(`LOKASI : ${siteUpper}`)
    .line(`TGL    : ${formatShortDateTime(reservation.created_at)}`)
    .wrappedLine(`PELANGGAN: ${reservation.customer_name || 'Pelanggan'}`);

  if (reservation.customer_phone) {
    b.line(`NO HP  : ${sanitizeAscii(reservation.customer_phone)}`);
  }
  if (reservation.invoice_no) {
    b.line(`REF    : ${sanitizeAscii(reservation.invoice_no)}`);
  }

  b.divider('-')
    .bold(true)
    .line(`BATAS AMBIL: ${formatShortDateOnly(reservation.pickup_deadline)}`)
    .bold(false)
    .divider('-');

  b.bold(true).line('RINCIAN BARANG TITIPAN:').bold(false);
  const items = reservation.items || [];
  if (items.length === 0) {
    b.line('(Tidak ada rincian barang)');
  } else {
    for (const item of items) {
      const title = `${item.product_name} (${item.variant_name})`;
      const baseLabel = item.base_unit_name || item.unit_name;
      const qtyInfo = `Pesan ${formatQty(item.qty_ordered_unit)} ${item.unit_name} | Sisa ${formatQty(item.remaining_base)} ${baseLabel}`;
      b.wrappedLine(title);
      b.line(`  ${sanitizeAscii(qtyInfo)}`);
    }
  }

  if (reservation.notes) {
    b.divider('-').wrappedLine(`Catatan: ${reservation.notes}`);
  }

  b.divider('-')
    .qrCode(reservation.reservation_code, qrMode, options.paperWidth)
    .align('center')
    .bold(true)
    .line(sanitizeAscii(reservation.reservation_code))
    .bold(false)
    .wrappedLine('Tunjukkan struk ini saat pengambilan barang titipan.')
    .cut();

  const bytes = b.build();
  return {
    id: `ttp-${reservation.id || reservation.reservation_code}`,
    label: `Reservasi ${reservation.reservation_code}`,
    bytes,
    base64: uint8ToBase64(bytes),
  };
}

export function buildKptCouponSlip(
  coupon: ReservationPickupCoupon,
  options: EscPosBuildOptions
): ThermalPrintSlip {
  const b = new EscPosBuilder(options.paperWidth);
  const qrMode = options.qrMode ?? 'raster';
  const warehouseUpper = sanitizeAscii(
    coupon.site_name || coupon.site_code || 'GUDANG'
  ).toUpperCase();
  const qrPayload = buildKptCouponQrPayload(coupon.coupon_code);

  b.align('center')
    .bold(true)
    .line('UD SAHABAT')
    .line('KUPON AMBIL TITIPAN GUDANG')
    .bold(false)
    .divider('=');

  b.align('center').line('TUJUAN GUDANG:').bold(true).size('large');
  const bigCols = Math.max(12, Math.floor(b.cols / 2));
  for (const part of wrapText(warehouseUpper, bigCols)) {
    b.line(part);
  }
  b.size('normal').bold(false).divider('-');

  b.align('left')
    .bold(true)
    .line(`KUPON  : ${sanitizeAscii(coupon.coupon_code)}`)
    .bold(false);
  if (coupon.reservation_code) {
    b.line(`REF TTP: ${sanitizeAscii(coupon.reservation_code)}`);
  }
  if (coupon.customer_name) {
    b.wrappedLine(`PELANGGAN: ${coupon.customer_name}`);
  }
  b.wrappedLine(`PENERIMA : ${coupon.receiver_name}`);
  if (coupon.vehicle_plate) {
    b.line(`PLAT   : ${sanitizeAscii(coupon.vehicle_plate)}`);
  }
  if (coupon.issued_by_name) {
    b.line(`KASIR  : ${sanitizeAscii(coupon.issued_by_name)}`);
  }

  b.divider('-')
    .bold(true)
    .line(`BERLAKU S/D: ${formatShortDateTime(coupon.expires_at)}`)
    .bold(false)
    .divider('-');

  b.bold(true).line('BARANG DIAMBIL:').bold(false);
  const items = coupon.items || [];
  if (items.length === 0) {
    b.line('(Lihat detail pada aplikasi)');
  } else {
    for (const item of items) {
      const title = `${item.product_name || 'Produk'} (${item.variant_name || '-'})`;
      const baseLabel = item.base_unit_name || item.unit_name;
      const qtyLabel = `${formatQty(item.qty_coupon_base)} ${baseLabel}`;
      b.twoColumn(title, qtyLabel);
    }
  }

  if (coupon.notes) {
    b.divider('-').wrappedLine(`Catatan: ${coupon.notes}`);
  }

  b.divider('-')
    .qrCode(qrPayload, qrMode, options.paperWidth)
    .align('center')
    .bold(true)
    .line(sanitizeAscii(coupon.coupon_code))
    .bold(false)
    .wrappedLine('Scan QR kupon ini di Aplikasi Gudang saat muat barang.')
    .cut();

  const bytes = b.build();
  return {
    id: `kpt-${coupon.id || coupon.coupon_code}`,
    label: `Kupon ${coupon.coupon_code} (${warehouseUpper})`,
    bytes,
    base64: uint8ToBase64(bytes),
  };
}

export function buildTestPrintSlip(options: EscPosBuildOptions): ThermalPrintSlip {
  const b = new EscPosBuilder(options.paperWidth);
  const qrMode = options.qrMode ?? 'raster';
  const ruler = '1234567890'.repeat(5).slice(0, b.cols);

  b.align('center')
    .bold(true)
    .size('large')
    .line('UD SAHABAT')
    .size('normal')
    .line('TEST PRINT PRINTER THERMAL')
    .bold(false)
    .divider('=')
    .align('left')
    .line(`Kertas : ${options.paperWidth}mm (${b.cols} kolom)`)
    .line(`Mode QR: ${qrMode === 'raster' ? 'Raster Bitmap' : 'Native ESC/POS'}`)
    .line(`Waktu  : ${formatShortDateTime(new Date().toISOString())}`)
    .divider('-')
    .line('Uji Lebar Kolom:')
    .line(ruler)
    .divider('-')
    .qrCode('UD-SAHABAT-OK', qrMode, options.paperWidth)
    .align('center')
    .line('Koneksi printer thermal siap digunakan.')
    .cut();

  const bytes = b.build();
  return {
    id: 'test-print',
    label: 'Test Print Thermal',
    bytes,
    base64: uint8ToBase64(bytes),
  };
}

/**
 * Menyusun daftar potongan struk utama yang dicetak saat kasir menekan "Cetak Semua Struk".
 * Sesuai kesepakatan:
 * - Mode PICKUP_NOW: hanya mencetak potongan struk `PKP-...` terpisah per Gudang (slip Toko Utama opsional).
 * - Mode RESERVATION: mencetak struk `TTP-...` per reservasi.
 */
export function buildPrimaryOrderSlips(params: {
  order: ServiceOrder | null;
  reservations?: readonly CashierReservation[];
  coupons?: readonly ReservationPickupCoupon[];
  options: EscPosBuildOptions;
}): ThermalPrintSlip[] {
  const { order, reservations = [], coupons = [], options } = params;
  if (!order && coupons.length > 0) {
    return coupons.map((c) => buildKptCouponSlip(c, options));
  }
  const isReservation =
    order?.fulfillment_mode === 'RESERVATION' || (!order && reservations.length > 0);

  if (isReservation) {
    return reservations.map((res) => buildTtpReservationSlip(res, options));
  }

  if (!order) return [];

  return (order.pickup_tickets || []).map((ticket) =>
    buildPkpWarehouseSlip(ticket, order, options)
  );
}

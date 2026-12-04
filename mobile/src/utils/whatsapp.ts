import type { SalesPhoneItem, SupplierSalesItem } from '../types';

function getRNLinking(): { openURL: (url: string) => Promise<any> } | null {
  try {
    // Lazy require agar helper pure WhatsApp tetap aman dijalankan di Node CLI test runner
    const rn = require('react-native');
    return rn?.Linking ?? null;
  } catch {
    return null;
  }
}

/**
 * Normalisasi nomor telepon Indonesia ke format internasional WhatsApp (`62...`).
 * Contoh: "0812-3456-7890" -> "6281234567890", "+62 813 1234" -> "628131234".
 */
export function normalizeIndonesianPhoneToWa(rawPhone: string | null | undefined): string | null {
  if (!rawPhone || typeof rawPhone !== 'string') return null;
  let digits = rawPhone.replace(/\D+/g, '');
  if (!digits || digits.length < 8) return null;

  if (digits.startsWith('0062')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = `62${digits.slice(1)}`;
  } else if (!digits.startsWith('62') && digits.startsWith('8')) {
    digits = `62${digits}`;
  }

  if (digits.length < 10 || digits.length > 16) return null;
  return digits;
}

/**
 * Memilih nomor telepon/WA utama dari data sales supplier.
 * Prioritas: is_primary -> label mengandung "wa"/"whatsapp" -> nomor valid pertama.
 */
export function pickBestSalesPhone(sales: SupplierSalesItem): SalesPhoneItem | null {
  const phones = Array.isArray(sales?.phones) ? sales.phones : [];
  if (phones.length === 0) return null;

  const valid = phones.filter((p) => Boolean(p?.number && normalizeIndonesianPhoneToWa(p.number)));
  if (valid.length === 0) return phones[0] || null;

  const primary = valid.find((p) => p.is_primary);
  if (primary) return primary;

  const waLabeled = valid.find((p) => /wa|whatsapp/i.test(p.label || ''));
  if (waLabeled) return waLabeled;

  return valid[0];
}

export function buildWhatsAppUrl(phone: string | null | undefined, message?: string): string | null {
  const waPhone = normalizeIndonesianPhoneToWa(phone);
  if (!waPhone) return null;
  const trimmedMsg = message?.trim();
  if (!trimmedMsg) {
    return `https://wa.me/${waPhone}`;
  }
  return `https://wa.me/${waPhone}?text=${encodeURIComponent(trimmedMsg)}`;
}

export function buildRestockInquiryMessage(params: {
  salesName: string;
  productName: string;
  variantName: string;
  currentStockText: string;
}): string {
  return (
    `Halo ${params.salesName}, kami dari UD Sahabat Gudang. ` +
    `Ingin konfirmasi ketersediaan / jadwal pengiriman untuk:\n` +
    `• Material: ${params.productName} — ${params.variantName}\n` +
    `• Stok saat ini di gudang: ${params.currentStockText}\n\n` +
    `Mohon infonya ya, terima kasih.`
  );
}

export function buildSupplierRestockOrderWaMessage(params: {
  supplierName: string;
  salesName?: string | null;
  items: Array<{
    productName: string;
    variantName: string;
    qty: number;
    baseUnit: string;
    sku?: string | null;
  }>;
}): string {
  const greeting = params.salesName
    ? `Halo ${params.salesName}`
    : `Halo tim ${params.supplierName}`;
  const lines = params.items
    .filter((i) => i.qty > 0)
    .map(
      (item, idx) =>
        `${idx + 1}. ${item.productName} — ${item.variantName}${item.sku ? ` (${item.sku})` : ''}: *${item.qty} ${item.baseUnit}*`
    );

  return (
    `${greeting}, kami dari UD Sahabat Gudang ingin melakukan pemesanan restock barang untuk *${params.supplierName}*:\n\n` +
    (lines.length > 0 ? lines.join('\n') : '-') +
    `\n\nMohon konfirmasi ketersediaan stok, harga terbaru, dan jadwal pengirimannya ya. Terima kasih.`
  );
}

export function buildReservationCustomerMessage(params: {
  customerName: string;
  reservationCode: string;
}): string {
  return (
    `Halo ${params.customerName}, kami dari UD Sahabat Gudang terkait tiket titip barang ` +
    `*${params.reservationCode}*. `
  );
}

export function buildGoodsReceiptRejectionWaMessage(params: {
  salesName?: string;
  receiptCode: string;
  deliveryNoteNo?: string | null;
  vehiclePlate?: string | null;
  rejectedItems: Array<{
    productName: string;
    variantName: string;
    qtyRejected: string;
    unitName: string;
    reason?: string | null;
  }>;
}): string {
  const greeting = params.salesName ? `Halo ${params.salesName}, ` : 'Halo, ';
  const refParts = [
    `Dokumen Gudang: *${params.receiptCode}*`,
    ...(params.deliveryNoteNo ? [`No. Surat Jalan: *${params.deliveryNoteNo}*`] : []),
    ...(params.vehiclePlate ? [`Kendaraan: ${params.vehiclePlate}`] : []),
  ];

  const lines = params.rejectedItems.map(
    (it, idx) =>
      `${idx + 1}. ${it.productName} — ${it.variantName}: *${it.qtyRejected} ${it.unitName}*` +
      (it.reason ? ` (${it.reason})` : '')
  );

  return (
    `${greeting}kami dari UD Sahabat Gudang melaporkan adanya barang rusak/cacat yang ditolak di dok saat bongkar muatan:\n` +
    refParts.map((p) => `• ${p}`).join('\n') +
    `\n\n*Rincian Barang Ditolak di Truk:*\n` +
    (lines.length > 0 ? lines.join('\n') : '-') +
    `\n\nMohon dibantu tindak lanjut penggantian / penyesuaian nota ya, terima kasih.`
  );
}

export async function openWhatsApp(
  phone: string | null | undefined,
  message?: string
): Promise<boolean> {
  const url = buildWhatsAppUrl(phone, message);
  if (!url) return false;
  try {
    const linking = getRNLinking();
    if (!linking) return false;
    await linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}

export async function openPhoneCall(phone: string | null | undefined): Promise<boolean> {
  if (!phone) return false;
  const cleaned = phone.replace(/[^+\d]/g, '');
  if (!cleaned) return false;
  try {
    const linking = getRNLinking();
    if (!linking) return false;
    await linking.openURL(`tel:${cleaned}`);
    return true;
  } catch {
    return false;
  }
}

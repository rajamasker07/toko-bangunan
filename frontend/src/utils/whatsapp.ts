import type { RestockSupplierSalesContact, SalesPhone } from '../types';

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

export function pickBestSalesPhone(sales: RestockSupplierSalesContact): SalesPhone | null {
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
  const trimmed = message?.trim();
  if (!trimmed) return `https://wa.me/${waPhone}`;
  return `https://wa.me/${waPhone}?text=${encodeURIComponent(trimmed)}`;
}

export function buildSupplierRestockOrderMessage(params: {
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
  const greeting = params.salesName ? `Halo ${params.salesName}` : `Halo tim ${params.supplierName}`;
  const lines = params.items
    .filter((i) => i.qty > 0)
    .map(
      (item, idx) =>
        `${idx + 1}. ${item.productName} — ${item.variantName}${item.sku ? ` (${item.sku})` : ''}: *${item.qty} ${item.baseUnit}*`
    );

  return (
    `${greeting}, kami dari toko ingin melakukan pemesanan restock barang untuk *${params.supplierName}*:\n\n` +
    (lines.length > 0 ? lines.join('\n') : '-') +
    `\n\nMohon konfirmasi ketersediaan stok, harga terbaru, dan jadwal pengirimannya ya. Terima kasih.`
  );
}

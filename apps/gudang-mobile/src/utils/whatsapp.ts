import {
  buildGoodsReceiptRejectionWaMessage,
  buildReservationCustomerMessage,
  buildRestockInquiryMessage,
  buildSupplierRestockOrderWaMessage,
  buildWhatsAppUrl,
  normalizeIndonesianPhoneToWa,
  pickBestSalesPhone,
} from '@sahabat/shared/whatsapp';

export {
  normalizeIndonesianPhoneToWa,
  pickBestSalesPhone,
  buildWhatsAppUrl,
  buildRestockInquiryMessage,
  buildSupplierRestockOrderWaMessage,
  buildReservationCustomerMessage,
  buildGoodsReceiptRejectionWaMessage,
};

function getRNLinking(): { openURL: (url: string) => Promise<any> } | null {
  try {
    // Lazy require agar helper pure WhatsApp tetap aman dijalankan di Node CLI test runner
    const rn = require('react-native');
    return rn?.Linking ?? null;
  } catch {
    return null;
  }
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

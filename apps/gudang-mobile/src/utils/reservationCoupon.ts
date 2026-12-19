import { parseDecimal, roundQty } from './decimal';
import type {
  ReservationDetailPayload,
  ReservationItemDetail,
  ReservationPickupCoupon,
  ReservationPickupRecord,
} from '../types';

/**
 * Menghitung sisa saldo bebas pada item reservasi TTP-... yang TIDAK sedang dikunci
 * oleh kupon pengambilan aktif (KPT-... berstatus PENDING_PICKUP).
 */
export function getReservationItemFreeBalanceBase(
  item: Pick<
    ReservationItemDetail,
    'remaining_base' | 'qty_reserved_base' | 'qty_picked_up_base' | 'qty_active_coupons_base' | 'available_for_coupon_base'
  >
): number {
  if (
    item.available_for_coupon_base !== undefined &&
    item.available_for_coupon_base !== null &&
    Number.isFinite(Number(item.available_for_coupon_base))
  ) {
    return Math.max(0, roundQty(Number(item.available_for_coupon_base)));
  }

  const remaining =
    item.remaining_base !== undefined && item.remaining_base !== null
      ? parseDecimal(item.remaining_base, 0)
      : roundQty(parseDecimal(item.qty_reserved_base, 0) - parseDecimal(item.qty_picked_up_base, 0));
  const locked = Math.max(0, parseDecimal(item.qty_active_coupons_base, 0));
  return Math.max(0, roundQty(remaining - locked));
}

export function getReservationItemLockedCouponBase(
  item: Pick<ReservationItemDetail, 'qty_active_coupons_base'>
): number {
  return Math.max(0, parseDecimal(item.qty_active_coupons_base, 0));
}

export function isCouponExpiredByClock(
  coupon: Pick<ReservationPickupCoupon, 'status' | 'expires_at'>,
  nowMs: number = Date.now()
): boolean {
  if (coupon.status === 'EXPIRED') return true;
  if (coupon.status !== 'PENDING_PICKUP') return false;
  const expMs = new Date(coupon.expires_at).getTime();
  return Number.isFinite(expMs) && expMs <= nowMs;
}

export function formatCouponTtlRemaining(
  expiresAtIso: string,
  nowMs: number = Date.now()
): string {
  const expMs = new Date(expiresAtIso).getTime();
  if (!Number.isFinite(expMs)) return '-';
  const diffMs = expMs - nowMs;
  if (diffMs <= 0) return 'Sudah kadaluarsa';

  const totalMinutes = Math.ceil(diffMs / 60_000);
  if (totalMinutes < 60) return `Sisa ${totalMinutes} mnt`;

  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) {
    return mins > 0 ? `Sisa ${hours}j ${mins}m` : `Sisa ${hours} jam`;
  }

  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `Sisa ${days}h ${remHours}j` : `Sisa ${days} hari`;
}

/**
 * Mengonversi kupon KPT-... berstatus COMPLETED menjadi struktur kompatibel
 * untuk memakai ulang generator PDF & pesan WA dari `pickupReceiptPdf.ts`.
 */
export function buildCouponReceiptStubs(coupon: ReservationPickupCoupon): {
  reservation: ReservationDetailPayload;
  pickup: ReservationPickupRecord;
} {
  const loadedItems = (coupon.items || []).filter(
    (it) => parseDecimal(it.qty_actual_loaded_base ?? 0, 0) > 0
  );

  const reservation: ReservationDetailPayload = {
    id: coupon.reservation_id,
    reservation_code: coupon.reservation_code || coupon.coupon_code,
    site_id: coupon.site_id,
    site_code: coupon.site_code || null,
    site_name: coupon.site_name || null,
    site_type: coupon.site_type || null,
    invoice_no: coupon.coupon_code,
    customer_name: coupon.customer_name || coupon.receiver_name,
    customer_phone: coupon.customer_phone || null,
    customer_address: null,
    status: 'PARTIAL',
    pickup_deadline: coupon.expires_at,
    notes: coupon.notes || null,
    created_by: coupon.issued_by_name || null,
    is_overdue: false,
    is_due_soon: false,
    days_overdue: 0,
    days_remaining: 0,
    items: (coupon.items || []).map((it) => ({
      id: it.reservation_item_id,
      reservation_id: coupon.reservation_id,
      product_id: it.product_id,
      product_name: it.product_name || 'Produk',
      variant_id: it.variant_id,
      variant_name: it.variant_name || '-',
      sku: it.sku || '-',
      unit_name: it.unit_name,
      base_unit_name: it.base_unit_name || it.unit_name,
      conversion_factor: it.conversion_factor,
      qty_ordered_unit: it.qty_coupon_base,
      qty_reserved_base: it.qty_coupon_base,
      qty_picked_up_base: it.qty_actual_loaded_base ?? 0,
      remaining_base: Math.max(0, roundQty(it.qty_coupon_base - (it.qty_actual_loaded_base ?? 0))),
      qty_remaining_base: Math.max(0, roundQty(it.qty_coupon_base - (it.qty_actual_loaded_base ?? 0))),
    })),
    pickups: null,
    created_at: coupon.created_at,
  };

  const pickup: ReservationPickupRecord = {
    id: coupon.pickup_log_id || coupon.id,
    reservation_id: coupon.reservation_id,
    receiver_name: coupon.receiver_name,
    vehicle_plate: coupon.vehicle_plate || null,
    notes: coupon.notes ? `[${coupon.coupon_code}] ${coupon.notes}` : `Tebus kupon ${coupon.coupon_code}`,
    handed_by: coupon.handed_by_name || 'Staf Gudang',
    user_id: coupon.handed_by || null,
    photo_url: coupon.photo_url || null,
    signature_url: coupon.signature_url || null,
    picked_up_at: coupon.picked_up_at || coupon.updated_at,
    items: loadedItems.map((it) => ({
      item_id: it.reservation_item_id,
      product_id: it.product_id,
      product_name: it.product_name,
      variant_id: it.variant_id,
      variant_name: it.variant_name,
      unit_name: it.unit_name,
      base_unit_name: it.base_unit_name || it.unit_name,
      qty_picked_up_base: it.qty_actual_loaded_base ?? 0,
      remaining_base_after: Math.max(
        0,
        roundQty(it.qty_coupon_base - (it.qty_actual_loaded_base ?? 0))
      ),
    })),
  };

  return { reservation, pickup };
}

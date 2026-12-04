import { formatQty, parseDecimal } from './decimal';
import type { StockActionType } from '../types';

export type MovementTone = 'success' | 'danger' | 'warning' | 'info' | 'primary';

export interface MovementDisplayMeta {
  label: string;
  shortLabel: string;
  tone: MovementTone;
  icon:
    | 'arrow-down-circle-outline'
    | 'clipboard-outline'
    | 'warning-outline'
    | 'return-down-back-outline'
    | 'return-up-forward-outline'
    | 'cart-outline'
    | 'create-outline'
    | 'lock-closed-outline'
    | 'bag-check-outline'
    | 'lock-open-outline'
    | 'swap-horizontal-outline';
}

const MOVEMENT_META_MAP: Record<StockActionType, MovementDisplayMeta> = {
  PURCHASE_RESTOCK: {
    label: 'Barang Masuk (Restock)',
    shortLabel: 'Restock',
    tone: 'success',
    icon: 'arrow-down-circle-outline',
  },
  STOCK_OPNAME: {
    label: 'Stock Opname',
    shortLabel: 'Opname',
    tone: 'info',
    icon: 'clipboard-outline',
  },
  DAMAGED_EXPIRED: {
    label: 'Barang Rusak / Cacat',
    shortLabel: 'Rusak',
    tone: 'danger',
    icon: 'warning-outline',
  },
  RETURN_IN: {
    label: 'Retur Pelanggan',
    shortLabel: 'Retur Masuk',
    tone: 'success',
    icon: 'return-down-back-outline',
  },
  RETURN_OUT: {
    label: 'Retur ke Supplier',
    shortLabel: 'Retur Supplier',
    tone: 'warning',
    icon: 'return-up-forward-outline',
  },
  SALE_DEDUCT: {
    label: 'Penjualan Keluar',
    shortLabel: 'Penjualan',
    tone: 'primary',
    icon: 'cart-outline',
  },
  MANUAL_ADJUSTMENT: {
    label: 'Penyesuaian Manual',
    shortLabel: 'Manual',
    tone: 'info',
    icon: 'create-outline',
  },
  RESERVATION_HOLD: {
    label: 'Tahan Stok Titipan',
    shortLabel: 'Tahan Titipan',
    tone: 'warning',
    icon: 'lock-closed-outline',
  },
  RESERVATION_PICKUP: {
    label: 'Pickup Titip Barang',
    shortLabel: 'Pickup',
    tone: 'primary',
    icon: 'bag-check-outline',
  },
  RESERVATION_RELEASE: {
    label: 'Lepas Stok Titipan',
    shortLabel: 'Lepas Titipan',
    tone: 'info',
    icon: 'lock-open-outline',
  },
  VARIANT_MOVED: {
    label: 'Pindah Varian',
    shortLabel: 'Pindah Varian',
    tone: 'info',
    icon: 'swap-horizontal-outline',
  },
  GOODS_ISSUE_INTERNAL: {
    label: 'Barang Keluar (Internal / Sampel)',
    shortLabel: 'Keluar Internal',
    tone: 'warning',
    icon: 'bag-check-outline',
  },
  GOODS_ISSUE_VOID: {
    label: 'Batal Barang Keluar (Void)',
    shortLabel: 'Batal Keluar',
    tone: 'success',
    icon: 'return-down-back-outline',
  },
};

export function getMovementMeta(type: string): MovementDisplayMeta {
  return (
    MOVEMENT_META_MAP[type as StockActionType] || {
      label: type || 'Mutasi Stok',
      shortLabel: type || 'Mutasi',
      tone: 'info',
      icon: 'create-outline',
    }
  );
}

export function formatSignedQtyChange(raw: number | string): string {
  const num = parseDecimal(raw, 0);
  if (num > 0) return `+${formatQty(num)}`;
  if (num < 0) return `-${formatQty(Math.abs(num))}`;
  return '0';
}

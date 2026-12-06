import { parseDecimal } from './decimal.js';

export function formatQty(raw: unknown): string {
  const num = parseDecimal(raw, 0);
  if (Number.isInteger(num)) {
    return num.toLocaleString('id-ID');
  }
  return num.toLocaleString('id-ID', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

export function formatStock(val: number | string | null | undefined): string {
  if (val === null || val === undefined || isNaN(Number(val))) return '0';
  const num = Number(val);
  return Number.isInteger(num) ? num.toLocaleString('id-ID') : num.toFixed(2);
}

export function formatSignedQtyChange(raw: number | string): string {
  const num = parseDecimal(raw, 0);
  if (num > 0) return `+${formatQty(num)}`;
  if (num < 0) return `-${formatQty(Math.abs(num))}`;
  return '0';
}

export function formatRupiah(raw: number | string | null | undefined): string {
  if (raw === null || raw === undefined) return 'Rp 0';
  const num = parseDecimal(raw, NaN);
  if (!Number.isFinite(num)) return 'Rp 0';
  return `Rp ${Math.round(num).toLocaleString('id-ID')}`;
}

export function formatDate(dateInput: string | Date | null | undefined): string {
  if (!dateInput) return '-';
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

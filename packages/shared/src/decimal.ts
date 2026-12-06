/**
 * Utilitas parsing & kalkulasi desimal aman (presisi 2 desimal) untuk kolom NUMERIC(12, 2) PostgreSQL.
 * Mencegah floating-point drift (mis. 0.1 + 0.2 = 0.30000000000000004 atau -0).
 */

export function roundQty(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const sign = value < 0 ? -1 : 1;
  const rounded = (sign * Math.round((Math.abs(value) + Number.EPSILON) * 100)) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export const roundStockQty = roundQty;

export function parseDecimal(raw: unknown, fallback = 0): number {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return fallback;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? roundQty(raw) : fallback;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(',', '.');
    if (!cleaned) return fallback;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? roundQty(parsed) : fallback;
  }
  return fallback;
}

export function addQty(a: number, b: number): number {
  return roundQty(roundQty(a) + roundQty(b));
}

export function clampQty(value: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const r = roundQty(value);
  if (r < min) return roundQty(min);
  if (r > max) return roundQty(max);
  return r;
}

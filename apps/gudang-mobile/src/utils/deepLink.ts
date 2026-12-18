/**
 * Parser deep link QR UD Sahabat Gudang.
 * Mendukung scheme utama `udsahabat://` serta alias legacy `bangunjaya://`.
 * Contoh:
 * - udsahabat://v/<variant_uuid> -> { type: 'variant', id: '<variant_uuid>', route: '/v/<variant_uuid>' }
 * - udsahabat://r/TTP-20261128-ABCD -> { type: 'reservation', code: 'TTP-20261128-ABCD', route: '/r/TTP-20261128-ABCD' }
 * - udsahabat://kpt/KPT-20261128-0001 -> { type: 'reservation_coupon', code: 'KPT-20261128-0001', route: '/kpt/KPT-20261128-0001' }
 * - udsahabat://p/PKP-20261128-0001 -> { type: 'pickup_ticket', code: 'PKP-20261128-0001', route: '/p/PKP-20261128-0001' }
 * - udsahabat://l/RAK-PIPA-B1 -> { type: 'location', code: 'RAK-PIPA-B1', route: '/locations/RAK-PIPA-B1' }
 */

export type ParsedWarehouseLink =
  | { type: 'variant'; id: string; route: `/v/${string}` }
  | { type: 'reservation'; code: string; route: `/r/${string}` }
  | { type: 'reservation_coupon'; code: string; route: `/kpt/${string}` }
  | { type: 'pickup_ticket'; code: string; route: `/p/${string}` }
  | { type: 'location'; code: string; route: `/locations/${string}` }
  | null;

const SUPPORTED_SCHEMES = new Set(['udsahabat:', 'bangunjaya:']);
const LOCATION_HOSTS = new Set(['l', 'loc', 'location', 'locations']);

export function buildLocationQrPayload(code: string): string {
  return `udsahabat://l/${String(code || '').trim().toUpperCase()}`;
}

export function parseWarehouseDeepLink(rawInput: string | null | undefined): ParsedWarehouseLink {
  if (!rawInput || typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Format URL dengan scheme (udsahabat://v/:id, udsahabat://r/:code, udsahabat://l/:code)
  try {
    if (trimmed.includes('://')) {
      const parsed = new URL(trimmed);
      if (!SUPPORTED_SCHEMES.has(parsed.protocol.toLowerCase())) {
        return null;
      }

      const host = parsed.hostname.toLowerCase();
      const pathSegments = parsed.pathname
        .split('/')
        .map((s) => decodeURIComponent(s).trim())
        .filter(Boolean);

      if (host === 'v' && pathSegments[0]) {
        const id = pathSegments[0];
        return { type: 'variant', id, route: `/v/${encodeURIComponent(id)}` as `/v/${string}` };
      }

      if (host === 'r' && pathSegments[0]) {
        const code = pathSegments[0].toUpperCase();
        return {
          type: 'reservation',
          code,
          route: `/r/${encodeURIComponent(code)}` as `/r/${string}`,
        };
      }

      if ((host === 'kpt' || host === 'coupon') && pathSegments[0]) {
        const code = pathSegments[0].toUpperCase();
        return {
          type: 'reservation_coupon',
          code,
          route: `/kpt/${encodeURIComponent(code)}` as `/kpt/${string}`,
        };
      }

      if ((host === 'p' || host === 'pickup' || host === 'pkp') && pathSegments[0]) {
        const code = pathSegments[0].toUpperCase();
        return {
          type: 'pickup_ticket',
          code,
          route: `/p/${encodeURIComponent(code)}` as `/p/${string}`,
        };
      }

      if (LOCATION_HOSTS.has(host) && pathSegments[0]) {
        const code = pathSegments[0].toUpperCase();
        return {
          type: 'location',
          code,
          route: `/locations/${encodeURIComponent(code)}` as `/locations/${string}`,
        };
      }

      // Bentuk alternatif udsahabat:///v/:id atau udsahabat:///l/:code
      if (!host && pathSegments.length >= 2) {
        const seg0 = pathSegments[0].toLowerCase();
        if (seg0 === 'v') {
          const id = pathSegments[1];
          return { type: 'variant', id, route: `/v/${encodeURIComponent(id)}` as `/v/${string}` };
        }
        if (seg0 === 'r') {
          const code = pathSegments[1].toUpperCase();
          return {
            type: 'reservation',
            code,
            route: `/r/${encodeURIComponent(code)}` as `/r/${string}`,
          };
        }
        if (seg0 === 'kpt' || seg0 === 'coupon') {
          const code = pathSegments[1].toUpperCase();
          return {
            type: 'reservation_coupon',
            code,
            route: `/kpt/${encodeURIComponent(code)}` as `/kpt/${string}`,
          };
        }
        if (seg0 === 'p' || seg0 === 'pickup' || seg0 === 'pkp') {
          const code = pathSegments[1].toUpperCase();
          return {
            type: 'pickup_ticket',
            code,
            route: `/p/${encodeURIComponent(code)}` as `/p/${string}`,
          };
        }
        if (LOCATION_HOSTS.has(seg0)) {
          const code = pathSegments[1].toUpperCase();
          return {
            type: 'location',
            code,
            route: `/locations/${encodeURIComponent(code)}` as `/locations/${string}`,
          };
        }
      }
    }
  } catch {
    // fallback pengecekan kode mentah
  }

  // Deteksi kode tiket titipan mentah TTP-YYYYMMDD-XXXX
  if (/^TTP-\d{8}-[A-Z0-9]{3,12}$/i.test(trimmed)) {
    const code = trimmed.toUpperCase();
    return {
      type: 'reservation',
      code,
      route: `/r/${encodeURIComponent(code)}` as `/r/${string}`,
    };
  }

  // Deteksi kode kupon ambil titipan gudang mentah KPT-YYYYMMDD-XXXX
  if (/^KPT-\d{8}-[A-Z0-9]{3,12}$/i.test(trimmed)) {
    const code = trimmed.toUpperCase();
    return {
      type: 'reservation_coupon',
      code,
      route: `/kpt/${encodeURIComponent(code)}` as `/kpt/${string}`,
    };
  }

  // Deteksi kode tiket ambil gudang kasir mentah PKP-YYYYMMDD-XXXX
  if (/^PKP-\d{8}-[A-Z0-9]{3,12}$/i.test(trimmed)) {
    const code = trimmed.toUpperCase();
    return {
      type: 'pickup_ticket',
      code,
      route: `/p/${encodeURIComponent(code)}` as `/p/${string}`,
    };
  }

  return null;
}

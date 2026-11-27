/**
 * Parser deep link QR UD Sahabat Gudang.
 * Mendukung scheme utama `udsahabat://` serta alias legacy `bangunjaya://`.
 * Contoh:
 * - udsahabat://v/<variant_uuid> -> { type: 'variant', id: '<variant_uuid>', route: '/v/<variant_uuid>' }
 * - udsahabat://r/TTP-20261128-ABCD -> { type: 'reservation', code: 'TTP-20261128-ABCD', route: '/r/TTP-20261128-ABCD' }
 */

export type ParsedWarehouseLink =
  | { type: 'variant'; id: string; route: `/v/${string}` }
  | { type: 'reservation'; code: string; route: `/r/${string}` }
  | null;

const SUPPORTED_SCHEMES = new Set(['udsahabat:', 'bangunjaya:']);

export function parseWarehouseDeepLink(rawInput: string | null | undefined): ParsedWarehouseLink {
  if (!rawInput || typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Format URL dengan scheme (udsahabat://v/:id atau bangunjaya://r/:code)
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

      // Bentuk alternatif udsahabat:///v/:id
      if (!host && pathSegments.length >= 2) {
        if (pathSegments[0].toLowerCase() === 'v') {
          const id = pathSegments[1];
          return { type: 'variant', id, route: `/v/${encodeURIComponent(id)}` as `/v/${string}` };
        }
        if (pathSegments[0].toLowerCase() === 'r') {
          const code = pathSegments[1].toUpperCase();
          return {
            type: 'reservation',
            code,
            route: `/r/${encodeURIComponent(code)}` as `/r/${string}`,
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

  return null;
}

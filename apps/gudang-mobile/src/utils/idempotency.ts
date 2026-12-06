export type IdempotencyScopeTag =
  | 'restock'
  | 'opname'
  | 'opname-submit'
  | 'opname-approve'
  | 'adjust'
  | 'pickup'
  | 'gr-create'
  | 'gr-receive'
  | 'outbound'
  | 'outbound-void';

/**
 * Menghasilkan kunci idempotency unik yang aman untuk header `Idempotency-Key` (Issue #11).
 * Kunci yang sama dipertahankan selama percobaan kirim ulang jaringan agar mutasi tidak pernah ganda.
 */
export function generateIdempotencyKey(scope: IdempotencyScopeTag): string {
  const ts = Date.now().toString(36);
  let randHex = '';

  try {
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const buf = new Uint8Array(8);
      globalThis.crypto.getRandomValues(buf);
      randHex = Array.from(buf)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback ke Math.random
  }

  if (!randHex) {
    randHex =
      Math.random().toString(16).slice(2, 10) + Math.random().toString(16).slice(2, 10);
  }

  return `mob-${scope}-${ts}-${randHex}`;
}

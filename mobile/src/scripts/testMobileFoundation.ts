import assert from 'node:assert/strict';
import { addQty, clampQty, parseDecimal, roundQty } from '../utils/decimal';
import { parseWarehouseDeepLink } from '../utils/deepLink';
import { hasPermission } from '../utils/rbac';
import { setSecureStorageBackendForTest } from '../storage/secureStorage';
import { quickPinManager } from '../utils/quickPin';
import {
  ApiError,
  fetchJson,
  getAccessToken,
  getRefreshToken,
  resetApiClientStateForTest,
  setAuthTokens,
} from '../services/apiClient';
import { THEME_PALETTES } from '../theme/tokens';

async function runTests() {
  console.log('🧪 Memulai pengujian fondasi Mobile Expo (Issue #12)...\n');

  // 1. Uji aritmetika desimal (anti floating-point drift)
  console.log('1. Menguji utilitas desimal NUMERIC PostgreSQL...');
  assert.equal(addQty(0.1, 0.2), 0.3);
  assert.equal(parseDecimal('120.50'), 120.5);
  assert.equal(parseDecimal('12,25'), 12.25);
  assert.equal(roundQty(-0.001), 0);
  assert.equal(clampQty(-5, 0, 100), 0);
  assert.equal(clampQty(150, 0, 100), 100);
  console.log('   ✓ Aritmetika desimal 2 digit presisi akurat.');

  // 2. Uji parser deep link QR (udsahabat:// & legacy bangunjaya://)
  console.log('2. Menguji parser deep link QR (udsahabat:// & bangunjaya://)...');
  const vLink = parseWarehouseDeepLink('udsahabat://v/01950000-0000-7000-8000-000000000001');
  assert.deepEqual(vLink, {
    type: 'variant',
    id: '01950000-0000-7000-8000-000000000001',
    route: '/v/01950000-0000-7000-8000-000000000001',
  });
  const rLink = parseWarehouseDeepLink('udsahabat://r/ttp-20261128-ab12');
  assert.deepEqual(rLink, {
    type: 'reservation',
    code: 'TTP-20261128-AB12',
    route: '/r/TTP-20261128-AB12',
  });
  const legacyV = parseWarehouseDeepLink('bangunjaya://v/abc-123');
  assert.equal(legacyV?.route, '/v/abc-123');
  const rawTicket = parseWarehouseDeepLink('TTP-20261128-XYZ9');
  assert.equal(rawTicket?.route, '/r/TTP-20261128-XYZ9');
  assert.equal(parseWarehouseDeepLink('https://example.com/v/123'), null);
  console.log('   ✓ Parser deep link QR & tiket TTP akurat.');

  // 3. Uji RBAC & Palet Tema selaras Frontend
  console.log('3. Menguji RBAC helper & palet tema Light/Dark/Outdoor...');
  assert.equal(hasPermission(['stock:adjust'], 'gudang', 'stock:adjust'), true);
  assert.equal(hasPermission(['stock:adjust'], 'gudang', 'products:view_buy_price'), false);
  assert.equal(hasPermission([], 'owner', 'products:view_buy_price'), true);
  assert.equal(THEME_PALETTES.light.bg, '#f8fafc');
  assert.equal(THEME_PALETTES.dark.bg, '#020617');
  assert.equal(THEME_PALETTES.outdoor.borderWidth, 2);
  console.log('   ✓ RBAC & design tokens selaras frontend valid.');

  // 4. Uji Quick PIN salted SHA-256
  console.log('4. Menguji penyimpanan & verifikasi Quick PIN terenkripsi...');
  const store = new Map<string, string>();
  setSecureStorageBackendForTest({
    getItem: async (k) => store.get(k) ?? null,
    setItem: async (k, v) => {
      store.set(k, v);
    },
    deleteItem: async (k) => {
      store.delete(k);
    },
  });

  await quickPinManager.setPin('258046');
  assert.equal(await quickPinManager.hasConfiguredPin(), true);
  assert.equal(await quickPinManager.verifyPin('258046'), true);
  assert.equal(await quickPinManager.verifyPin('000000'), false);
  // Pastikan plaintext PIN tidak pernah disimpan mentah
  for (const val of store.values()) {
    assert.notEqual(val, '258046', 'PIN tidak boleh disimpan dalam bentuk plaintext!');
  }
  await quickPinManager.clearPin();
  assert.equal(await quickPinManager.hasConfiguredPin(), false);
  console.log('   ✓ Quick PIN SHA-256 salted hash & verifikasi valid.');

  // 5. Uji Single-Flight Refresh Mutex pada apiClient.ts (5 request 401 paralel -> 1x /auth/refresh)
  console.log('5. Menguji Single-Flight Refresh Mutex (5 request 401 paralel)...');
  resetApiClientStateForTest();
  await setAuthTokens('expired-access-token', 'valid-refresh-token-1');

  let refreshCallCount = 0;
  let protectedRetryCount = 0;
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const authHeader = (init?.headers as Record<string, string>)?.Authorization || '';

      if (url.endsWith('/auth/refresh')) {
        refreshCallCount += 1;
        await new Promise((r) => setTimeout(r, 40));
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              access_token: 'fresh-access-token-2',
              refresh_token: 'fresh-refresh-token-2',
              user: { id: 'u1', username: 'gudang1', full_name: 'Staf', role: 'gudang', is_active: true, must_change_password: false, email: null },
              permissions: ['products:read', 'stock:adjust'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json', 'X-App-Version': '1.1.0' } }
        );
      }

      if (authHeader === 'Bearer expired-access-token') {
        return new Response(
          JSON.stringify({ success: false, code: 'TOKEN_EXPIRED', message: 'Token kedaluwarsa' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }

      protectedRetryCount += 1;
      return new Response(
        JSON.stringify({ success: true, data: { ok: true, attempt: protectedRetryCount } }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'X-App-Version': '1.1.0' } }
      );
    }) as typeof fetch;

    const parallelResults = await Promise.all(
      Array.from({ length: 5 }, (_, i) => fetchJson<{ ok: boolean }>(`/products/item-${i}`))
    );

    assert.equal(parallelResults.length, 5);
    assert.equal(refreshCallCount, 1, `Harus tepat 1x /auth/refresh, aktual: ${refreshCallCount}`);
    assert.equal(protectedRetryCount, 5);
    assert.equal(await getAccessToken(), 'fresh-access-token-2');
    assert.equal(await getRefreshToken(), 'fresh-refresh-token-2');

    // 5b. Pastikan error 503 saat refresh TIDAK menghapus refresh_token lokal
    await setAuthTokens('expired-access-token', 'keep-me-refresh-token');
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/refresh')) {
        return new Response(JSON.stringify({ success: false, message: 'Server busy' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: false, code: 'TOKEN_EXPIRED' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await assert.rejects(() => fetchJson('/products'), (err: any) => err instanceof ApiError && err.status === 503);
    assert.equal(
      await getRefreshToken(),
      'keep-me-refresh-token',
      'Refresh token wajib dipertahankan saat server 503/offline'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('   ✓ Single-flight refresh mutex (5 paralel -> 1 refresh) & proteksi token offline valid.');
  console.log('\n✅ Semua pengujian fondasi Mobile Expo (Issue #12) LULUS 100%!');
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian fondasi Mobile GAGAL:', err);
  process.exit(1);
});

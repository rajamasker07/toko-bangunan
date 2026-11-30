import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ProductService } from '../services/productService.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { signAccessToken } from '../utils/jwt.js';

async function httpRequest(
  baseUrl: string,
  method: string,
  path: string,
  options?: {
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }> {
  const url = new URL(path, baseUrl);
  const payload = options?.body !== undefined ? JSON.stringify(options.body) : undefined;

  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
          ...(options?.token ? { Authorization: `Bearer ${options.token}` } : {}),
          ...(options?.headers || {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = raw ? JSON.parse(raw) : null;
            resolve({ status: res.statusCode || 0, headers: res.headers, body: parsed });
          } catch {
            resolve({ status: res.statusCode || 0, headers: res.headers, body: raw });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runTests() {
  console.log(
    '🧪 Memulai pengujian E2E Issue #18 (Manajemen Lokasi Rak / Zona Gudang, Relasi Many-to-Many & Scan QR Lokasi)...\n'
  );

  await initializeDatabase();

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  app.use('/api', apiRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Gagal mendapatkan port server pengujian.');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const createdUserIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdLocationIds: string[] = [];
  const createdOpnameSessionIds: string[] = [];

  try {
    const suffix = Date.now().toString().slice(-6);

    const createTestUser = async (role: 'owner' | 'admin' | 'gudang' | 'kasir') => {
      const userId = generateUUIDv7();
      const sessionId = generateUUIDv7();
      const username = `test_${role}_loc_${suffix}`;
      await query(
        `INSERT INTO users (id, username, email, full_name, password_hash, role, is_active, token_version)
         VALUES ($1, $2, $3, $4, 'test-hash', $5, TRUE, 1)`,
        [userId, username, `${username}@test.local`, `Test ${role.toUpperCase()} Loc`, role]
      );
      await query(
        `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
         VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
        [sessionId, userId, `hash-${sessionId}`]
      );
      createdUserIds.push(userId);
      const token = signAccessToken({ sub: userId, sid: sessionId, role, tv: 1 }).token;
      return { userId, token };
    };

    const owner = await createTestUser('owner');
    const gudang = await createTestUser('gudang');
    const kasir = await createTestUser('kasir');

    // Siapkan 2 produk uji dengan buy_price terisi untuk memverifikasi sensor RBAC HPP
    const prodPipa = await ProductService.createProduct({
      name: `Pipa PVC Uji18 ${suffix}`,
      sku: `LOC-PIP-${suffix}`,
      has_variants: true,
      variants: [
        {
          variant_name: 'AW 3 Dim',
          sku: `LOC-PIP-3-${suffix}`,
          barcode: `89918001${suffix}`,
          initial_stock: 42,
          min_stock: 10,
          units: [
            {
              unit_name: 'Batang',
              conversion_factor: 1,
              is_base_unit: true,
              buy_price: 45000,
              sell_price: 60000,
            },
          ],
        },
      ],
    });
    createdProductIds.push(prodPipa.id);
    const variantPipaId = prodPipa.variants[0].id as string;

    const prodSemen = await ProductService.createProduct({
      name: `Semen Uji18 ${suffix}`,
      sku: `LOC-SEM-${suffix}`,
      has_variants: false,
      variants: [
        {
          variant_name: '40kg',
          sku: `LOC-SEM-40-${suffix}`,
          initial_stock: 0,
          min_stock: 5,
          units: [
            {
              unit_name: 'Sak',
              conversion_factor: 1,
              is_base_unit: true,
              buy_price: 52000,
              sell_price: 65000,
            },
          ],
        },
      ],
    });
    createdProductIds.push(prodSemen.id);
    const variantSemenId = prodSemen.variants[0].id as string;

    // 1. Uji CRUD Master Lokasi, Normalisasi Kode, Duplikat 409 & RBAC (Opsi A)
    console.log('1. Menguji CRUD master lokasi, normalisasi kode, 409 duplikat & RBAC...');
    const kasirCreate = await httpRequest(baseUrl, 'POST', '/api/v1/warehouse-locations', {
      token: kasir.token,
      body: { code: `rak-kasir-${suffix}`, name: 'Tidak Boleh' },
    });
    assert.equal(kasirCreate.status, 403, 'Kasir tidak boleh membuat master lokasi');

    const loc1Code = `RAK-PIPA-${suffix}`;
    const createLoc1 = await httpRequest(baseUrl, 'POST', '/api/v1/warehouse-locations', {
      token: gudang.token,
      body: {
        code: `rak pipa ${suffix}`, // spasi & huruf kecil -> dinormalisasi ke RAK-PIPA-<suffix>
        name: 'Rak Pipa PVC Depan',
        location_type: 'RACK',
        zone_group: 'Gudang Depan',
        description: 'Rak besi 4 tingkat',
      },
    });
    assert.equal(createLoc1.status, 201, 'Staf gudang (Opsi A) dapat membuat master lokasi');
    const loc1 = createLoc1.body.data;
    createdLocationIds.push(loc1.id);
    assert.equal(loc1.code, loc1Code);
    assert.equal(loc1.qr_payload, `udsahabat://l/${loc1Code}`);

    // Duplikat kode -> 409 DUPLICATE_LOCATION_CODE
    const dupLoc1 = await httpRequest(baseUrl, 'POST', '/api/v1/warehouse-locations', {
      token: owner.token,
      body: { code: loc1Code.toLowerCase(), name: 'Duplikat' },
    });
    assert.equal(dupLoc1.status, 409);
    assert.equal(dupLoc1.body.code, 'DUPLICATE_LOCATION_CODE');

    const loc2Code = `PALET-BELAKANG-${suffix}`;
    const createLoc2 = await httpRequest(baseUrl, 'POST', '/api/v1/warehouse-locations', {
      token: owner.token,
      body: {
        code: loc2Code,
        name: 'Tumpukan Palet Belakang',
        location_type: 'PALLET',
        zone_group: 'Gudang Belakang',
      },
    });
    assert.equal(createLoc2.status, 201);
    const loc2 = createLoc2.body.data;
    createdLocationIds.push(loc2.id);

    const loc3Code = `ZONA-PASIR-${suffix}`;
    const createLoc3 = await httpRequest(baseUrl, 'POST', '/api/v1/warehouse-locations', {
      token: gudang.token,
      body: {
        code: loc3Code,
        name: 'Zona Material Curah & Semen',
        location_type: 'YARD',
        zone_group: 'Area Terbuka',
      },
    });
    assert.equal(createLoc3.status, 201);
    const loc3 = createLoc3.body.data;
    createdLocationIds.push(loc3.id);

    // Gudang tidak boleh DELETE permanen -> 403
    const gudangDelete = await httpRequest(
      baseUrl,
      'DELETE',
      `/api/v1/warehouse-locations/${loc3.id}`,
      { token: gudang.token }
    );
    assert.equal(gudangDelete.status, 403, 'Hapus permanen lokasi hanya untuk master:delete');
    console.log('   ✓ CRUD master lokasi, normalisasi kode, 409 duplikat & RBAC lulus.');

    // 2. Uji Relasi Many-to-Many (1 Varian di 2 Lokasi) & Scan Lookup by Code + Sensor HPP
    console.log('2. Menguji relasi many-to-many, lookup scan QR by code & sensor HPP...');
    const assign1 = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/warehouse-locations/${loc1.id}/variants`,
      {
        token: gudang.token,
        body: { variant_id: variantPipaId, placement_note: 'Tingkat 2 Kiri' },
      }
    );
    assert.equal(assign1.status, 201);
    assert.equal(assign1.body.data.variant_count, 1);
    assert.equal(assign1.body.data.variants[0].is_primary, true, 'Lokasi pertama otomatis Utama');
    assert.equal(
      assign1.body.data.variants[0].base_buy_price,
      null,
      'HPP wajib disensor untuk staf gudang'
    );

    // Tautkan varian yang sama ke lokasi ke-2 (palet belakang)
    const assign2 = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/warehouse-locations/${loc2.code}/variants`,
      {
        token: gudang.token,
        body: { variant_id: variantPipaId, is_primary: false, placement_note: 'Palet 3 Bawah' },
      }
    );
    assert.equal(assign2.status, 201);
    assert.equal(assign2.body.data.variants[0].is_primary, false);
    assert.equal(assign2.body.data.variants[0].other_locations_count, 1);

    // Cek GET /api/v1/variants/:id -> wajib memuat kedua lokasi (utama dulu)
    const variantDetailRes = await httpRequest(
      baseUrl,
      'GET',
      `/api/v1/variants/${variantPipaId}`,
      { token: gudang.token }
    );
    assert.equal(variantDetailRes.status, 200);
    assert.equal(variantDetailRes.body.data.locations.length, 2);
    assert.equal(variantDetailRes.body.data.locations[0].code, loc1Code);
    assert.equal(variantDetailRes.body.data.locations[0].is_primary, true);
    assert.equal(variantDetailRes.body.data.locations[1].code, loc2Code);
    assert.equal(variantDetailRes.body.data.locations[1].is_primary, false);

    // Lookup scan QR by code (case-insensitive) oleh owner -> melihat buy_price
    const ownerLocLookup = await httpRequest(
      baseUrl,
      'GET',
      `/api/v1/warehouse-locations/${loc1Code.toLowerCase()}`,
      { token: owner.token }
    );
    assert.equal(ownerLocLookup.status, 200);
    assert.equal(ownerLocLookup.body.data.variants[0].base_buy_price, 45000);
    console.log('   ✓ Relasi many-to-many, Detail Varian locations[], QR code lookup & sensor HPP lulus.');

    // 3. Uji Pindah Lokasi (Move) Atomik + Sync Multi-Lokasi + Auto-Promote Primary saat Unassign
    console.log('3. Menguji Move lokasi atomik, Sync multi-lokasi & auto-promote primary...');
    const moveRes = await httpRequest(
      baseUrl,
      'POST',
      `/api/v1/variants/${variantPipaId}/locations/move`,
      {
        token: gudang.token,
        body: {
          from_location_id: loc1.id,
          to_location_id: loc3.id,
          placement_note: 'Dipindah ke Zona Area Terbuka',
        },
      }
    );
    assert.equal(moveRes.status, 200);
    const movedLocs = moveRes.body.data.locations;
    assert.equal(movedLocs.length, 2);
    assert.equal(
      movedLocs[0].location_id,
      loc3.id,
      'Memindahkan lokasi utama wajib menjaga status is_primary di lokasi tujuan'
    );
    assert.equal(movedLocs[0].is_primary, true);
    assert.equal(movedLocs[1].location_id, loc2.id);

    // Lepas lokasi utama (loc3) -> loc2 harus otomatis ter-promosi jadi primary
    const unassignPrimary = await httpRequest(
      baseUrl,
      'DELETE',
      `/api/v1/warehouse-locations/${loc3.id}/variants/${variantPipaId}`,
      { token: gudang.token }
    );
    assert.equal(unassignPrimary.status, 200);
    const varLocsAfterUnassign = await httpRequest(
      baseUrl,
      'GET',
      `/api/v1/variants/${variantPipaId}/locations`,
      { token: gudang.token }
    );
    assert.equal(varLocsAfterUnassign.body.data.locations.length, 1);
    assert.equal(varLocsAfterUnassign.body.data.locations[0].location_id, loc2.id);
    assert.equal(varLocsAfterUnassign.body.data.locations[0].is_primary, true);

    // Sync multi-lokasi untuk variantPipaId & variantSemenId ke loc1
    const syncPipa = await httpRequest(
      baseUrl,
      'PUT',
      `/api/v1/variants/${variantPipaId}/locations`,
      {
        token: gudang.token,
        body: {
          locations: [
            { location_id: loc1.id, is_primary: true, placement_note: 'Rak Depan Atas' },
            { location_id: loc2.id, is_primary: false, placement_note: 'Cadangan Palet' },
          ],
        },
      }
    );
    assert.equal(syncPipa.status, 200);
    assert.equal(syncPipa.body.data.locations.length, 2);

    await httpRequest(baseUrl, 'POST', `/api/v1/warehouse-locations/${loc1.id}/variants`, {
      token: gudang.token,
      body: { variant_id: variantSemenId, placement_note: 'Rak Depan Bawah' },
    });
    console.log('   ✓ Move atomik, auto-promote primary & sync multi-lokasi lulus.');

    // 4. Uji Integrasi 1-Tap Stock Opname per Lokasi (Issue #18 + #16)
    console.log('4. Menguji integrasi 1-tap Stock Opname ZONE berdasarkan warehouse_location_id...');
    const opnameRes = await httpRequest(baseUrl, 'POST', '/api/v1/stock-opnames', {
      token: gudang.token,
      body: {
        scope_type: 'ZONE',
        warehouse_location_id: loc1.id,
        is_blind_count: true,
      },
    });
    assert.equal(opnameRes.status, 201);
    const opnSession = opnameRes.body.data;
    createdOpnameSessionIds.push(opnSession.id);
    assert.equal(opnSession.total_items, 2, 'Harus otomatis memuat seluruh varian aktif di loc1');
    assert.ok(opnSession.zone_name.includes(loc1Code));
    const pipaOpnItem = opnSession.items.find((i: any) => i.variant_id === variantPipaId);
    assert.equal(pipaOpnItem.location_note, 'Rak Depan Atas', 'placement_note tersalin ke opname item');

    // 5. Uji Guardrail Delete lokasi berisi varian (409) vs force=true & Summary
    console.log('5. Menguji guardrail delete lokasi berisi varian, toggle-status & summary...');
    const blockedDelete = await httpRequest(
      baseUrl,
      'DELETE',
      `/api/v1/warehouse-locations/${loc1.id}`,
      { token: owner.token }
    );
    assert.equal(blockedDelete.status, 409);
    assert.equal(blockedDelete.body.code, 'LOCATION_HAS_VARIANTS');

    const toggleRes = await httpRequest(
      baseUrl,
      'PATCH',
      `/api/v1/warehouse-locations/${loc3.id}/toggle-status`,
      { token: gudang.token }
    );
    assert.equal(toggleRes.status, 200);
    assert.equal(toggleRes.body.data.is_active, false);

    const summaryRes = await httpRequest(baseUrl, 'GET', '/api/v1/warehouse-locations/summary', {
      token: gudang.token,
    });
    assert.equal(summaryRes.status, 200);
    assert.ok(summaryRes.body.data.active_locations_count >= 2);
    assert.ok(summaryRes.body.data.mapped_variants_count >= 2);
    console.log('   ✓ Integrasi Opname per Rak, guardrail delete, toggle-status & summary lulus.');

    console.log('\n✅ Semua pengujian E2E Issue #18 (Manajemen Lokasi Rak / Zona Gudang) LULUS 100%!');
  } finally {
    for (const sid of createdOpnameSessionIds) {
      await query('DELETE FROM stock_opname_sessions WHERE id = $1', [sid]);
    }
    for (const lid of createdLocationIds) {
      await query('DELETE FROM warehouse_locations WHERE id = $1', [lid]);
    }
    for (const pid of createdProductIds) {
      await query('DELETE FROM products WHERE id = $1', [pid]);
    }
    for (const uid of createdUserIds) {
      await query('DELETE FROM users WHERE id = $1', [uid]);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian E2E Issue #18 GAGAL:', err);
  process.exit(1);
});

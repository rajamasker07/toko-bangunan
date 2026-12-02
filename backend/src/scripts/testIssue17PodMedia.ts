import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import express from 'express';
import multer from 'multer';
import { pool, query } from '../config/db.js';
import { env } from '../config/env.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { MediaService } from '../services/mediaService.js';
import { ProductService } from '../services/productService.js';
import { ReservationService } from '../services/reservationService.js';
import { signAccessToken } from '../utils/jwt.js';
import { hashPassword } from '../utils/password.js';
import { generateUUIDv7 } from '../utils/uuid.js';

// 1x1 JPEG valid minimal (magic bytes FF D8 FF)
const SAMPLE_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0xff, 0xd9,
]);

// 1x1 PNG valid (magic bytes 89 50 4E 47 0D 0A 1A 0A)
const SAMPLE_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64'
);

async function httpRequest(
  baseUrl: string,
  method: string,
  reqPath: string,
  options?: {
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any; rawBuffer: Buffer }> {
  const url = new URL(reqPath, baseUrl);
  const payload = options?.body !== undefined ? JSON.stringify(options.body) : undefined;

  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method,
        headers: {
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(payload)),
              }
            : {}),
          ...(options?.token ? { Authorization: `Bearer ${options.token}` } : {}),
          ...(options?.headers || {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const rawBuffer = Buffer.concat(chunks);
          const text = rawBuffer.toString('utf8');
          let parsed: any = text;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            // Biarkan sebagai string mentah (mis. binary image)
          }
          resolve({ status: res.statusCode || 0, headers: res.headers, body: parsed, rawBuffer });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function uploadMultipart(
  baseUrl: string,
  token: string,
  params: {
    fileBuffer: Buffer;
    fileName: string;
    mimeType: string;
    purpose: string;
  }
): Promise<{ status: number; body: any }> {
  const formData = new FormData();
  formData.append('purpose', params.purpose);
  formData.append(
    'file',
    new Blob([new Uint8Array(params.fileBuffer)], { type: params.mimeType }),
    params.fileName
  );

  const response = await fetch(`${baseUrl}/api/v1/media/upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });

  const text = await response.text();
  let parsed: any = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // ignore
  }
  return { status: response.status, body: parsed };
}

async function runTests() {
  console.log(
    '🧪 Memulai pengujian E2E Issue #17 (Foto Bukti Muatan Terkompresi & Tanda Tangan Digital POD Opsional)...\n'
  );

  await initializeDatabase();

  const app = express();
  app.use(express.json({ limit: '6mb' }));
  app.use('/api/v1', apiRouter);
  app.use('/api', apiRouter);
  app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof multer.MulterError || err?.name === 'MulterError') {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ success: false, code: 'FILE_TOO_LARGE', message: 'File terlalu besar' });
        return;
      }
      res.status(400).json({ success: false, code: 'UPLOAD_ERROR', message: err.message });
      return;
    }
    const status = typeof err?.statusCode === 'number' ? err.statusCode : 500;
    res.status(status).json({
      success: false,
      code: err?.code,
      message: err?.message || 'Internal error',
    });
  });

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
  const createdReservationIds: string[] = [];
  const createdMediaIds: string[] = [];
  const createdDiskPaths: string[] = [];

  try {
    // Buat user staf gudang untuk pengujian
    const suffix = String(Date.now()).slice(-6);
    const userId = generateUUIDv7();
    const sessionId = generateUUIDv7();
    const pwdHash = await hashPassword('TestGudang123!');

    await query(
      `INSERT INTO users (id, username, full_name, role, password_hash, is_active, must_change_password)
       VALUES ($1, $2, 'Staf Gudang POD Test', 'gudang', $3, true, false)`,
      [userId, `test_pod_gudang_${suffix}`, pwdHash]
    );
    createdUserIds.push(userId);

    await query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [sessionId, userId, `dummy-refresh-hash-${suffix}`]
    );

    const { token } = signAccessToken({
      sub: userId,
      sid: sessionId,
      role: 'gudang',
      tv: 1,
    });

    // 1. Uji validasi upload gambar (JPEG valid, PNG valid, spoofed file, SVG, & > 2 MB)
    console.log('1. Menguji upload gambar POD, validasi magic bytes & batas ukuran...');
    const uploadPhotoRes = await uploadMultipart(baseUrl, token, {
      fileBuffer: SAMPLE_JPEG_BYTES,
      fileName: 'muatan-truk-1.jpg',
      mimeType: 'image/jpeg',
      purpose: 'PICKUP_PHOTO',
    });
    assert.equal(uploadPhotoRes.status, 201, `Upload JPEG harus 201, dapat: ${JSON.stringify(uploadPhotoRes.body)}`);
    const photoMedia = uploadPhotoRes.body.data;
    assert.ok(photoMedia?.id && photoMedia.url === `/api/v1/media/${photoMedia.id}/file`);
    assert.ok(photoMedia.signed_url.includes('exp=') && photoMedia.signed_url.includes('sig='));
    assert.equal(photoMedia.mime_type, 'image/jpeg');
    createdMediaIds.push(photoMedia.id);

    const photoDbRow = await query('SELECT storage_rel_path FROM media_uploads WHERE id = $1', [photoMedia.id]);
    createdDiskPaths.push(MediaService.resolveSafeDiskPath(photoDbRow.rows[0].storage_rel_path));

    const uploadSigRes = await uploadMultipart(baseUrl, token, {
      fileBuffer: SAMPLE_PNG_BYTES,
      fileName: 'ttd-penerima.png',
      mimeType: 'image/png',
      purpose: 'PICKUP_SIGNATURE',
    });
    assert.equal(uploadSigRes.status, 201, `Upload PNG tanda tangan harus 201`);
    const sigMedia = uploadSigRes.body.data;
    assert.equal(sigMedia.mime_type, 'image/png');
    createdMediaIds.push(sigMedia.id);

    const sigDbRow = await query('SELECT storage_rel_path FROM media_uploads WHERE id = $1', [sigMedia.id]);
    createdDiskPaths.push(MediaService.resolveSafeDiskPath(sigDbRow.rows[0].storage_rel_path));

    // Uji upload JSON data_base64 berukuran ~200 KB (simulasi foto nyata dari Mobile Expo Go)
    const realisticJpegBuf = Buffer.concat([SAMPLE_JPEG_BYTES, Buffer.alloc(200 * 1024, 0xaa)]);
    const jsonUploadRes = await httpRequest(baseUrl, 'POST', '/api/v1/media/upload', {
      token,
      body: {
        purpose: 'PICKUP_PHOTO',
        file_name: 'pod-mobile-base64.jpg',
        mime_type: 'image/jpeg',
        data_base64: `data:image/jpeg;base64,${realisticJpegBuf.toString('base64')}`,
      },
    });
    assert.equal(jsonUploadRes.status, 201, `Upload JSON base64 ~200KB wajib 201`);
    assert.equal(jsonUploadRes.body.data.size_bytes, realisticJpegBuf.length);
    createdMediaIds.push(jsonUploadRes.body.data.id);
    const jsonDbRow = await query('SELECT storage_rel_path FROM media_uploads WHERE id = $1', [
      jsonUploadRes.body.data.id,
    ]);
    createdDiskPaths.push(MediaService.resolveSafeDiskPath(jsonDbRow.rows[0].storage_rel_path));

    // File teks menyamar sebagai .jpg wajib ditolak oleh magic bytes check
    const spoofedRes = await uploadMultipart(baseUrl, token, {
      fileBuffer: Buffer.from('<script>alert(1)</script>'),
      fileName: 'fake-photo.jpg',
      mimeType: 'image/jpeg',
      purpose: 'PICKUP_PHOTO',
    });
    assert.equal(spoofedRes.status, 400);
    assert.equal(spoofedRes.body.code, 'UNSUPPORTED_IMAGE_FORMAT');

    // File SVG wajib ditolak
    const svgRes = await uploadMultipart(baseUrl, token, {
      fileBuffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      fileName: 'vector.svg',
      mimeType: 'image/svg+xml',
      purpose: 'PICKUP_SIGNATURE',
    });
    assert.equal(svgRes.status, 400);
    assert.equal(svgRes.body.code, 'UNSUPPORTED_IMAGE_FORMAT');

    // File melebihi batas ukuran (2 MB + 10 KB) wajib ditolak 413
    const oversizeBuf = Buffer.concat([
      SAMPLE_JPEG_BYTES,
      Buffer.alloc(env.uploads.maxImageSizeBytes + 10240, 0x00),
    ]);
    const oversizeRes = await uploadMultipart(baseUrl, token, {
      fileBuffer: oversizeBuf,
      fileName: 'oversize.jpg',
      mimeType: 'image/jpeg',
      purpose: 'PICKUP_PHOTO',
    });
    assert.equal(oversizeRes.status, 413);
    assert.equal(oversizeRes.body.code, 'FILE_TOO_LARGE');
    console.log('   ✓ Upload JPEG/PNG valid, penolakan spoofing magic bytes, SVG & oversize 413 lulus.');

    // 2. Uji keamanan penyajian file GET /api/v1/media/:id/file
    console.log('2. Menguji kontrol akses HMAC signed URL & Bearer JWT pada endpoint media...');
    const unauthMedia = await httpRequest(baseUrl, 'GET', photoMedia.url);
    assert.equal(unauthMedia.status, 401, 'Akses media tanpa signature/JWT wajib ditolak 401');

    const tamperedMedia = await httpRequest(baseUrl, 'GET', `${photoMedia.signed_url.slice(0, -4)}0000`);
    assert.equal(tamperedMedia.status, 401, 'Signature HMAC yang dimanipulasi wajib ditolak 401');

    const signedMedia = await httpRequest(baseUrl, 'GET', photoMedia.signed_url);
    assert.equal(signedMedia.status, 200);
    assert.equal(signedMedia.headers['content-type'], 'image/jpeg');
    assert.equal(signedMedia.headers['x-content-type-options'], 'nosniff');
    assert.ok(String(signedMedia.headers['content-security-policy'] || '').includes("default-src 'none'"));
    assert.deepEqual(signedMedia.rawBuffer, SAMPLE_JPEG_BYTES);

    const bearerMedia = await httpRequest(baseUrl, 'GET', sigMedia.url, { token });
    assert.equal(bearerMedia.status, 200);
    assert.equal(bearerMedia.headers['content-type'], 'image/png');
    assert.deepEqual(bearerMedia.rawBuffer, SAMPLE_PNG_BYTES);
    console.log('   ✓ Penyajian file media aman (401 unauth/tampered, 200 signed URL & Bearer JWT + header keamanan).');

    // 3. Buat produk & reservasi untuk menguji 3 skenario pickup (tanpa media, foto saja, foto+TTD)
    console.log('3. Menguji 3 skenario Pickup Reservasi (tanpa media, foto saja, foto+TTD) & guardrail...');
    const createdProduct = await ProductService.createProduct({
      name: `Semen Uji POD ${suffix}`,
      sku: `POD-SMN-${suffix}`,
      has_variants: false,
      variants: [
        {
          variant_name: '40kg',
          sku: `TEST-POD-${suffix}`,
          initial_stock: 50,
          min_stock: 5,
          units: [
            {
              unit_name: 'Sak',
              conversion_factor: 1,
              is_base_unit: true,
              buy_price: 50000,
              sell_price: 60000,
            },
          ],
        },
      ],
    });
    createdProductIds.push(createdProduct.id);
    const variantId = createdProduct.variants[0].id;

    const createdResv = await ReservationService.createReservation({
      customer_name: 'Proyek Uji POD',
      customer_phone: '081234567890',
      pickup_deadline: new Date(Date.now() + 3 * 86400_000).toISOString(),
      user_id: userId,
      created_by: 'Staf Gudang POD Test',
      items: [
        {
          product_id: createdProduct.id,
          variant_id: variantId,
          unit_name: 'Sak',
          conversion_factor: 1,
          qty_ordered_unit: 10,
          qty_reserved_base: 10,
        },
      ],
    });
    assert.ok(createdResv?.id);
    createdReservationIds.push(createdResv.id);
    const resItemId = createdResv.items[0].id;

    // 3a. Guardrail: URL eksternal (SSRF/injeksi) harus ditolak 400
    const badExternalRes = await httpRequest(baseUrl, 'POST', `/api/v1/reservations/${createdResv.id}/pickup`, {
      token,
      body: {
        receiver_name: 'Supir Nakal',
        photo_url: 'https://evil.example.com/inject.jpg',
        items: [{ item_id: resItemId, qty_picked_up_base: 1 }],
      },
    });
    assert.equal(badExternalRes.status, 400);
    assert.equal(badExternalRes.body.code, 'INVALID_MEDIA_URL');

    // 3b. Guardrail: purpose mismatch (memasukkan foto sebagai signature_url) harus ditolak 400
    const mismatchRes = await httpRequest(baseUrl, 'POST', `/api/v1/reservations/${createdResv.id}/pickup`, {
      token,
      body: {
        receiver_name: 'Supir Salah Purpose',
        signature_url: photoMedia.url,
        items: [{ item_id: resItemId, qty_picked_up_base: 1 }],
      },
    });
    assert.equal(mismatchRes.status, 400);
    assert.equal(mismatchRes.body.code, 'MEDIA_PURPOSE_MISMATCH');

    // 3c. Skenario A: Pickup TANPA foto & TANPA tanda tangan (keduanya opsional)
    const pickupNone = await httpRequest(baseUrl, 'POST', `/api/v1/reservations/${createdResv.id}/pickup`, {
      token,
      headers: { 'Idempotency-Key': `pod-none-${suffix}` },
      body: {
        receiver_name: 'Supir Cepat (Tanpa Media)',
        items: [{ item_id: resItemId, qty_picked_up_base: 2 }],
      },
    });
    assert.equal(pickupNone.status, 200);
    assert.equal(pickupNone.body.data.pickups[0].photo_url, null);
    assert.equal(pickupNone.body.data.pickups[0].signature_url, null);

    // 3d. Skenario B: Pickup HANYA dengan foto (tanda tangan opsional dilewati)
    const pickupPhotoOnly = await httpRequest(baseUrl, 'POST', `/api/v1/reservations/${createdResv.id}/pickup`, {
      token,
      headers: { 'Idempotency-Key': `pod-photo-${suffix}` },
      body: {
        receiver_name: 'Supir Foto Saja',
        vehicle_plate: 'B 1234 POD',
        photo_url: photoMedia.url,
        items: [{ item_id: resItemId, qty_picked_up_base: 3 }],
      },
    });
    assert.equal(pickupPhotoOnly.status, 200);
    const pPhotoOnly = pickupPhotoOnly.body.data.pickups[0];
    assert.ok(String(pPhotoOnly.photo_url).startsWith(`/api/v1/media/${photoMedia.id}/file?exp=`));
    assert.equal(pPhotoOnly.signature_url, null);

    // 3e. Skenario C: Pickup dengan foto + tanda tangan + uji replay Idempotency-Key
    const idemFullKey = `pod-full-${suffix}`;
    const fullPayload = {
      receiver_name: 'Supir Lengkap (Foto + TTD)',
      vehicle_plate: 'B 9999 POD',
      photo_url: photoMedia.url,
      signature_url: sigMedia.url,
      items: [{ item_id: resItemId, qty_picked_up_base: 5 }],
    };
    const pickupFull1 = await httpRequest(baseUrl, 'POST', `/api/v1/reservations/${createdResv.id}/pickup`, {
      token,
      headers: { 'Idempotency-Key': idemFullKey },
      body: fullPayload,
    });
    assert.equal(pickupFull1.status, 200);
    assert.equal(pickupFull1.headers['x-idempotent-replayed'], 'false');
    assert.equal(pickupFull1.body.data.status, 'COMPLETED');
    const pFull = pickupFull1.body.data.pickups[0];
    assert.ok(String(pFull.photo_url).includes(photoMedia.id) && String(pFull.photo_url).includes('sig='));
    assert.ok(String(pFull.signature_url).includes(sigMedia.id) && String(pFull.signature_url).includes('sig='));

    // Replay idempotent tidak menduplikasi pickup & tetap mengembalikan signed URL valid
    const pickupFullReplay = await httpRequest(baseUrl, 'POST', `/api/v1/reservations/${createdResv.id}/pickup`, {
      token,
      headers: { 'Idempotency-Key': idemFullKey },
      body: fullPayload,
    });
    assert.equal(pickupFullReplay.status, 200);
    assert.equal(pickupFullReplay.headers['x-idempotent-replayed'], 'true');
    assert.equal(pickupFullReplay.body.data.pickups.length, 3);

    // Pastikan kolom DB menyimpan path kanonik relatif tanpa query signature
    const rawPickupDb = await query(
      `SELECT photo_url, signature_url FROM stock_reservation_pickups
       WHERE reservation_id = $1 AND receiver_name = 'Supir Lengkap (Foto + TTD)'`,
      [createdResv.id]
    );
    assert.equal(rawPickupDb.rows[0].photo_url, `/api/v1/media/${photoMedia.id}/file`);
    assert.equal(rawPickupDb.rows[0].signature_url, `/api/v1/media/${sigMedia.id}/file`);

    // Pastikan GET /api/v1/reservations (list untuk Web Kasir) juga mengembalikan signed URL
    const listRes = await httpRequest(
      baseUrl,
      'GET',
      `/api/v1/reservations?search=${encodeURIComponent(createdResv.reservation_code)}`,
      { token }
    );
    assert.equal(listRes.status, 200);
    const listedResv = listRes.body.data.items.find((r: any) => r.id === createdResv.id);
    assert.ok(listedResv);
    assert.ok(String(listedResv.pickups[0].photo_url).includes('sig='));
    assert.ok(String(listedResv.pickups[0].signature_url).includes('sig='));
    console.log('   ✓ 3 skenario pickup (opsional penuh), guardrail URL/purpose, idempotency & list signed URL lulus.');

    console.log('\n✅ Semua pengujian E2E Issue #17 (Foto Bukti Muatan & Tanda Tangan Digital POD) LULUS 100%!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));

    for (const rId of createdReservationIds) {
      await query('DELETE FROM stock_reservations WHERE id = $1', [rId]).catch(() => {});
    }
    for (const pId of createdProductIds) {
      await query('DELETE FROM stock_movements WHERE product_id = $1', [pId]).catch(() => {});
      await query('DELETE FROM products WHERE id = $1', [pId]).catch(() => {});
    }
    for (const mId of createdMediaIds) {
      await query('DELETE FROM media_uploads WHERE id = $1', [mId]).catch(() => {});
    }
    for (const uId of createdUserIds) {
      await query('DELETE FROM idempotency_keys WHERE user_id = $1', [uId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [uId]).catch(() => {});
    }
    for (const diskPath of createdDiskPaths) {
      await fs.unlink(diskPath).catch(() => {});
    }

    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian E2E Issue #17 GAGAL:', err);
  process.exit(1);
});

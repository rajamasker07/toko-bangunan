import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool, query } from '../config/db.js';
import { initializeDatabase } from '../db/init.js';
import apiRouter from '../routes/api.js';
import { ExpoPushClient, type ExpoPushMessage } from '../services/expoPushClient.js';
import { isWithinQuietHours } from '../services/notificationService.js';
import { ProductService } from '../services/productService.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { signAccessToken } from '../utils/jwt.js';
import { hashPassword } from '../utils/password.js';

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
    '🧪 Memulai pengujian E2E Issue #19 (Push Notification Stok Kritis & Titipan Overdue + Multi-Operator Shift PIN)...\n'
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
  const createdReservationIds: string[] = [];
  const sentMessages: ExpoPushMessage[] = [];

  try {
    const suffix = Date.now().toString().slice(-6);
    const testPassword = 'TestPassword123!';
    const testPasswordHash = await hashPassword(testPassword);

    const createTestUser = async (role: 'owner' | 'admin' | 'gudang' | 'kasir') => {
      const userId = generateUUIDv7();
      const sessionId = generateUUIDv7();
      const username = `test_${role}_n19_${suffix}`;
      await query(
        `INSERT INTO users (id, username, email, full_name, password_hash, role, is_active, token_version)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE, 1)`,
        [userId, username, `${username}@test.local`, `Test ${role.toUpperCase()} N19`, testPasswordHash, role]
      );
      await query(
        `INSERT INTO user_sessions (id, user_id, refresh_token_hash, expires_at)
         VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
        [sessionId, userId, `hash-${sessionId}`]
      );
      createdUserIds.push(userId);
      const token = signAccessToken({ sub: userId, sid: sessionId, role, tv: 1 }).token;
      return { userId, username, token };
    };

    const admin = await createTestUser('admin');
    const gudang = await createTestUser('gudang');
    const kasir = await createTestUser('kasir');

    // 1. Unit test Quiet Hours overnight & daytime
    console.log('1. Menguji helper quiet hours (overnight 21:00-07:00 & daytime)...');
    assert.equal(isWithinQuietHours('21:00', '07:00', new Date('2026-11-30T22:30:00')), true);
    assert.equal(isWithinQuietHours('21:00', '07:00', new Date('2026-11-30T06:15:00')), true);
    assert.equal(isWithinQuietHours('21:00', '07:00', new Date('2026-11-30T14:00:00')), false);
    assert.equal(isWithinQuietHours('12:00', '13:30', new Date('2026-11-30T12:45:00')), true);
    assert.equal(isWithinQuietHours(null, null, new Date('2026-11-30T23:00:00')), false);
    console.log('   ✓ Kalkulasi quiet hours akurat.');

    // 2. Uji Registrasi Token, Pemindahan Kepemilikan HP Bersama, Validasi 400 & Preferensi
    console.log('2. Menguji registrasi token Expo Push, transfer kepemilikan & preferensi...');
    const invalidTok = await httpRequest(baseUrl, 'POST', '/api/v1/notifications/tokens', {
      token: gudang.token,
      body: { expo_push_token: 'invalid-token', platform: 'android' },
    });
    assert.equal(invalidTok.status, 400);
    assert.equal(invalidTok.body.code, 'INVALID_PUSH_TOKEN');

    const sharedToken = `ExponentPushToken[shared_device_${suffix}_valid]`;
    const deadToken = `ExponentPushToken[dead_device_${suffix}_unreg]`;

    // Gudang mendaftarkan sharedToken
    const regGudang = await httpRequest(baseUrl, 'POST', '/api/v1/notifications/tokens', {
      token: gudang.token,
      body: {
        expo_push_token: sharedToken,
        platform: 'android',
        device_name: 'Redmi Note Gudang',
        app_version: '1.2.0',
      },
    });
    assert.equal(regGudang.status, 201);

    // Admin login di HP yang sama -> sharedToken pindah ke admin; gudang daftar token lain yang akan mati
    const regAdmin = await httpRequest(baseUrl, 'POST', '/api/v1/notifications/tokens', {
      token: admin.token,
      body: {
        expo_push_token: sharedToken,
        platform: 'android',
        device_name: 'Redmi Note Gudang',
      },
    });
    assert.equal(regAdmin.status, 201);
    assert.equal(regAdmin.body.data.user_id, admin.userId, 'Token HP bersama harus berpindah ke user aktif');

    await httpRequest(baseUrl, 'POST', '/api/v1/notifications/tokens', {
      token: gudang.token,
      body: { expo_push_token: deadToken, platform: 'android', device_name: 'HP Lama' },
    });

    // Preferensi notifikasi
    const badPref = await httpRequest(baseUrl, 'PUT', '/api/v1/notifications/preferences', {
      token: gudang.token,
      body: { quiet_hours_start: '99:99' },
    });
    assert.equal(badPref.status, 400);

    const updPref = await httpRequest(baseUrl, 'PUT', '/api/v1/notifications/preferences', {
      token: admin.token,
      body: {
        stock_out_enabled: true,
        stock_low_enabled: true,
        reservation_overdue_enabled: true,
        reservation_due_soon_enabled: true,
        opname_approval_enabled: true,
        quiet_hours_start: null,
        quiet_hours_end: null,
      },
    });
    assert.equal(updPref.status, 200);
    assert.equal(updPref.body.data.quiet_hours_start, null);
    console.log('   ✓ Registrasi token, transfer kepemilikan & preferensi valid.');

    // 3. Siapkan produk stok habis + reservasi overdue, lalu jalankan scheduler dengan Mock Expo Transport
    console.log('3. Menguji Alert Scan & Dispatch, Cooldown Dedupe, Auto-Pruning DeviceNotRegistered & Inbox...');
    const prodOut = await ProductService.createProduct({
      name: `Cat Uji Notif ${suffix}`,
      sku: `NTF-CAT-${suffix}`,
      has_variants: false,
      variants: [
        {
          variant_name: '5kg Putih',
          sku: `NTF-CAT-5-${suffix}`,
          initial_stock: 0,
          min_stock: 5,
          units: [
            { unit_name: 'Galon', conversion_factor: 1, is_base_unit: true, buy_price: 80000, sell_price: 110000 },
          ],
        },
      ],
    });
    createdProductIds.push(prodOut.id);

    const overdueResId = generateUUIDv7();
    const overdueCode = `TTP-20261101-N${suffix.slice(-3)}`;
    await query(
      `INSERT INTO stock_reservations (
         id, reservation_code, customer_name, status, pickup_deadline, created_by
       ) VALUES ($1, $2, $3, 'PENDING', CURRENT_TIMESTAMP - INTERVAL '5 hours', 'Kasir Test')`,
      [overdueResId, overdueCode, `Pelanggan Overdue ${suffix}`]
    );
    createdReservationIds.push(overdueResId);

    // Pasang mock Expo Push transport: sharedToken -> ok, deadToken -> DeviceNotRegistered
    ExpoPushClient.setTransportForTest(async (messages) => {
      sentMessages.push(...messages);
      return messages.map((m, idx) => {
        if (m.to === deadToken) {
          return {
            to: m.to,
            status: 'error',
            message: 'The device is no longer registered',
            errorCode: 'DeviceNotRegistered',
          };
        }
        return { to: m.to, status: 'ok', id: `ticket-mock-${idx}` };
      });
    });

    // Gudang tidak boleh pemicu manual run-check -> 403
    const gudangRunCheck = await httpRequest(baseUrl, 'POST', '/api/v1/notifications/run-check', {
      token: gudang.token,
      body: {},
    });
    assert.equal(gudangRunCheck.status, 403);

    // Admin jalankan run-check (run 1)
    const run1 = await httpRequest(baseUrl, 'POST', '/api/v1/notifications/run-check', {
      token: admin.token,
      body: { ignore_quiet_hours: true, force_cooldown: false },
    });
    assert.equal(run1.status, 200);
    assert.ok(run1.body.data.candidates_found >= 2, 'Harus mendeteksi minimal produk stok habis & titipan overdue');
    assert.ok(run1.body.data.logs_created >= 2);
    assert.ok(run1.body.data.push_messages_sent >= 1);

    // Verifikasi deadToken otomatis dinonaktifkan karena DeviceNotRegistered
    const deadCheck = await query(
      'SELECT is_active, last_error FROM user_push_tokens WHERE expo_push_token = $1',
      [deadToken]
    );
    assert.equal(deadCheck.rows[0].is_active, false, 'Token DeviceNotRegistered wajib nonaktif otomatis');

    // Run 2 segera setelah Run 1 -> wajib ter-skip oleh cooldown (tidak spam duplikat!)
    const prevSentCount = sentMessages.length;
    const run2 = await httpRequest(baseUrl, 'POST', '/api/v1/notifications/run-check', {
      token: admin.token,
      body: { ignore_quiet_hours: true, force_cooldown: false },
    });
    assert.equal(run2.status, 200);
    assert.equal(run2.body.data.logs_created, 0, 'Run kedua dalam masa cooldown tidak boleh buat duplikat');
    assert.equal(sentMessages.length, prevSentCount);

    // Uji Kotak Masuk Notifikasi (list, unread-count, markAsRead, markAllAsRead, test push)
    const testPushRes = await httpRequest(baseUrl, 'POST', '/api/v1/notifications/test', {
      token: admin.token,
    });
    assert.equal(testPushRes.status, 200);
    assert.equal(testPushRes.body.data.tokens_sent, 1);

    const inboxRes = await httpRequest(baseUrl, 'GET', '/api/v1/notifications?unreadOnly=true', {
      token: admin.token,
    });
    assert.equal(inboxRes.status, 200);
    assert.ok(inboxRes.body.data.items.length >= 2);
    const firstNotifId = inboxRes.body.data.items[0].id;

    const markOne = await httpRequest(
      baseUrl,
      'PATCH',
      `/api/v1/notifications/${firstNotifId}/read`,
      { token: admin.token }
    );
    assert.equal(markOne.status, 200);

    const markAll = await httpRequest(baseUrl, 'POST', '/api/v1/notifications/read-all', {
      token: admin.token,
    });
    assert.equal(markAll.status, 200);

    const unreadAfter = await httpRequest(baseUrl, 'GET', '/api/v1/notifications/unread-count', {
      token: admin.token,
    });
    assert.equal(unreadAfter.body.data.unread_count, 0);

    // Revoke token
    const revokeRes = await httpRequest(baseUrl, 'DELETE', '/api/v1/notifications/tokens', {
      token: admin.token,
      body: { expo_push_token: sharedToken },
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.body.data.revoked, true);
    console.log('   ✓ Alert scan, cooldown dedupe, DeviceNotRegistered auto-pruning & inbox lulus.');

    // 4. Uji Multi-Operator Shift PIN Backend (F1)
    console.log('4. Menguji Multi-Operator Shift PIN (set, list, switch operator, rate limit & remove)...');
    const pinWrongPwd = await httpRequest(baseUrl, 'PUT', '/api/v1/auth/pin', {
      token: gudang.token,
      body: { current_password: 'WrongPassword!', pin: '482910' },
    });
    assert.equal(pinWrongPwd.status, 401);

    const pinBadFormat = await httpRequest(baseUrl, 'PUT', '/api/v1/auth/pin', {
      token: gudang.token,
      body: { current_password: testPassword, pin: '1234' },
    });
    assert.equal(pinBadFormat.status, 400);

    const pinSetOk = await httpRequest(baseUrl, 'PUT', '/api/v1/auth/pin', {
      token: gudang.token,
      body: { current_password: testPassword, pin: '482910' },
    });
    assert.equal(pinSetOk.status, 200);
    assert.equal(pinSetOk.body.data.pin_configured, true);

    const pinStatus = await httpRequest(baseUrl, 'GET', '/api/v1/auth/pin', {
      token: gudang.token,
    });
    assert.equal(pinStatus.status, 200);
    assert.equal(pinStatus.body.data.pin_configured, true);

    const shiftOps = await httpRequest(baseUrl, 'GET', '/api/v1/auth/shift-operators', {
      token: kasir.token,
    });
    assert.equal(shiftOps.status, 200);
    assert.ok(
      shiftOps.body.data.some((o: any) => o.username === gudang.username),
      'Operator gudang yang sudah atur Shift PIN wajib muncul di daftar shift-operators'
    );

    // Ganti operator dari kasir -> gudang dengan Shift PIN benar
    const switchOk = await httpRequest(baseUrl, 'POST', '/api/v1/auth/switch-operator', {
      token: kasir.token,
      body: { username: gudang.username, pin: '482910' },
    });
    assert.equal(switchOk.status, 200);
    assert.equal(switchOk.body.data.user.username, gudang.username);
    assert.ok(switchOk.body.data.access_token);
    const switchedGudangToken = switchOk.body.data.access_token as string;

    // Verifikasi token baru dari switch-operator sah dipakai mengakses /auth/me
    const meAfterSwitch = await httpRequest(baseUrl, 'GET', '/api/v1/auth/me', {
      token: switchedGudangToken,
    });
    assert.equal(meAfterSwitch.status, 200);
    assert.equal(meAfterSwitch.body.data.user.username, gudang.username);

    // Uji brute-force protection / rate limit (5x PIN salah -> percobaan ke-6 kena 429)
    for (let attempt = 0; attempt < 5; attempt++) {
      const failSwitch = await httpRequest(baseUrl, 'POST', '/api/v1/auth/switch-operator', {
        token: switchedGudangToken,
        body: { username: gudang.username, pin: '000000' },
      });
      assert.equal(failSwitch.status, 401);
    }
    const rateLimited = await httpRequest(baseUrl, 'POST', '/api/v1/auth/switch-operator', {
      token: switchedGudangToken,
      body: { username: gudang.username, pin: '482910' },
    });
    assert.equal(rateLimited.status, 429, 'Percobaan ke-6 setelah 5x PIN salah wajib kena 429 RATE_LIMITED');

    // Hapus Shift PIN
    const removePin = await httpRequest(baseUrl, 'DELETE', '/api/v1/auth/pin', {
      token: switchedGudangToken,
      body: { current_password: testPassword },
    });
    assert.equal(removePin.status, 200);
    assert.equal(removePin.body.data.pin_configured, false);
    console.log('   ✓ Multi-Operator Shift PIN, token switch, rate-limiter 429 & remove PIN lulus.');

    console.log('\n✅ Semua pengujian E2E Issue #19 (Push Notification & Shift PIN) LULUS 100%!');
  } finally {
    ExpoPushClient.setTransportForTest(null);
    for (const rid of createdReservationIds) {
      await query('DELETE FROM stock_reservations WHERE id = $1', [rid]);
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
  console.error('\n❌ Pengujian E2E Issue #19 GAGAL:', err);
  process.exit(1);
});

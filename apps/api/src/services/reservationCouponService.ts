import type { Pool, PoolClient } from 'pg';
import type {
  IssueReservationPickupCouponRequest,
  RedeemReservationPickupCouponRequest,
  ReservationPickupCoupon,
  ReservationPickupCouponConfig,
  ReservationPickupCouponItem,
  ReservationPickupCouponListFilters,
  ReservationPickupCouponListResponse,
  ReservationPickupCouponSiteSummary,
  ReservationPickupCouponStatus,
  ReservationPickupCouponSummary,
} from '@sahabat/shared/types';
import {
  DEFAULT_RESERVATION_PICKUP_COUPON_CONFIG,
  RESERVATION_PICKUP_COUPON_STATUSES,
} from '@sahabat/shared/types';
import { pool } from '../config/db.js';
import { AppHttpError } from '../utils/errors.js';
import {
  acquireAndCheckIdempotency,
  computeRequestHash,
  isValidUuid,
  saveIdempotencyResult,
  validateOptionalIdempotencyKey,
} from '../utils/idempotency.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { roundStockQty } from '../validators/stockValidator.js';
import { MediaService } from './mediaService.js';
import { SiteStockService } from './siteStockService.js';

export interface ReservationCouponActor {
  userId: string | null;
  fullName: string;
}

const COUPON_CONFIG_KEY = 'reservation_pickup_coupon_config';
const MIN_COUPON_TTL_HOURS = 1;
const MAX_COUPON_TTL_HOURS = 168; // 7 hari

function clampCouponTtlHours(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < MIN_COUPON_TTL_HOURS) {
    return DEFAULT_RESERVATION_PICKUP_COUPON_CONFIG.ttl_hours;
  }
  return Math.min(Math.round(num), MAX_COUPON_TTL_HOURS);
}

function mapCouponItemRow(raw: any): ReservationPickupCouponItem {
  const qtyCoupon = roundStockQty(Number(raw.qty_coupon_base || 0));
  const qtyActual =
    raw.qty_actual_loaded_base !== null && raw.qty_actual_loaded_base !== undefined
      ? roundStockQty(Number(raw.qty_actual_loaded_base))
      : null;

  return {
    id: String(raw.id),
    coupon_id: String(raw.coupon_id),
    reservation_item_id: String(raw.reservation_item_id),
    product_id: String(raw.product_id),
    product_name: raw.product_name ?? undefined,
    variant_id: String(raw.variant_id),
    variant_name: raw.variant_name ?? undefined,
    sku: raw.sku ?? null,
    unit_name: String(raw.unit_name || ''),
    base_unit_name: raw.base_unit_name ?? undefined,
    conversion_factor: Number(raw.conversion_factor || 1),
    qty_coupon_base: qtyCoupon,
    qty_actual_loaded_base: qtyActual,
    qty_unloaded_returned_base:
      qtyActual !== null ? roundStockQty(Math.max(0, qtyCoupon - qtyActual)) : null,
    notes: raw.notes ?? null,
    created_at: raw.created_at ? new Date(raw.created_at).toISOString() : undefined,
  };
}

function mapCouponRow(row: any): ReservationPickupCoupon {
  const items: ReservationPickupCouponItem[] | undefined = Array.isArray(row.items)
    ? row.items.map(mapCouponItemRow)
    : undefined;

  const totalCouponBase =
    row.total_qty_coupon_base !== undefined
      ? roundStockQty(Number(row.total_qty_coupon_base || 0))
      : items
        ? roundStockQty(items.reduce((acc, it) => acc + it.qty_coupon_base, 0))
        : undefined;

  const totalActualBase =
    row.total_qty_actual_loaded_base !== undefined && row.total_qty_actual_loaded_base !== null
      ? roundStockQty(Number(row.total_qty_actual_loaded_base))
      : items && items.some((it) => it.qty_actual_loaded_base !== null)
        ? roundStockQty(items.reduce((acc, it) => acc + (it.qty_actual_loaded_base ?? 0), 0))
        : null;

  return {
    id: String(row.id),
    coupon_code: String(row.coupon_code),
    reservation_id: String(row.reservation_id),
    ...(row.reservation_code !== undefined
      ? { reservation_code: String(row.reservation_code) }
      : {}),
    ...(row.reservation_status !== undefined
      ? { reservation_status: String(row.reservation_status) }
      : {}),
    ...(row.reservation_available_for_coupon_base !== undefined
      ? {
          reservation_available_for_coupon_base: roundStockQty(
            Math.max(0, Number(row.reservation_available_for_coupon_base || 0))
          ),
        }
      : {}),
    ...(row.customer_name !== undefined ? { customer_name: row.customer_name ?? null } : {}),
    ...(row.customer_phone !== undefined ? { customer_phone: row.customer_phone ?? null } : {}),
    site_id: String(row.site_id),
    ...(row.site_code !== undefined ? { site_code: String(row.site_code) } : {}),
    ...(row.site_name !== undefined ? { site_name: String(row.site_name) } : {}),
    ...(row.site_type !== undefined ? { site_type: row.site_type } : {}),
    status: row.status as ReservationPickupCouponStatus,
    receiver_name: String(row.receiver_name),
    vehicle_plate: row.vehicle_plate ?? null,
    notes: row.notes ?? null,
    expires_at: new Date(row.expires_at).toISOString(),
    issued_by: row.issued_by ?? null,
    issued_by_name: row.issued_by_name ?? null,
    handed_by: row.handed_by ?? null,
    handed_by_name: row.handed_by_name ?? null,
    picked_up_at: row.picked_up_at ? new Date(row.picked_up_at).toISOString() : null,
    pickup_log_id: row.pickup_log_id ?? null,
    photo_url: row.photo_url ? MediaService.signMediaUrl(row.photo_url) : null,
    signature_url: row.signature_url ? MediaService.signMediaUrl(row.signature_url) : null,
    cancel_reason: row.cancel_reason ?? null,
    cancelled_by: row.cancelled_by ?? null,
    cancelled_by_name: row.cancelled_by_name ?? null,
    cancelled_at: row.cancelled_at ? new Date(row.cancelled_at).toISOString() : null,
    expired_at: row.expired_at ? new Date(row.expired_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    ...(row.item_count !== undefined ? { item_count: Number(row.item_count || 0) } : {}),
    ...(totalCouponBase !== undefined ? { total_qty_coupon_base: totalCouponBase } : {}),
    ...(totalActualBase !== undefined ? { total_qty_actual_loaded_base: totalActualBase } : {}),
    ...(items !== undefined ? { items } : {}),
  };
}

export class ReservationCouponService {
  static async getConfig(db: Pool | PoolClient = pool): Promise<ReservationPickupCouponConfig> {
    const res = await db.query(
      `SELECT value FROM store_settings WHERE key = $1 LIMIT 1`,
      [COUPON_CONFIG_KEY]
    );
    const val = res.rows[0]?.value;
    return {
      ttl_hours: clampCouponTtlHours(val?.ttl_hours),
    };
  }

  static async updateConfig(
    ttlHours: unknown,
    actorUserId?: string | null
  ): Promise<ReservationPickupCouponConfig> {
    const parsed = Number(ttlHours);
    if (
      !Number.isFinite(parsed) ||
      !Number.isInteger(parsed) ||
      parsed < MIN_COUPON_TTL_HOURS ||
      parsed > MAX_COUPON_TTL_HOURS
    ) {
      throw new AppHttpError(
        400,
        `ttl_hours harus berupa bilangan bulat antara ${MIN_COUPON_TTL_HOURS} sampai ${MAX_COUPON_TTL_HOURS} jam.`,
        'INVALID_COUPON_CONFIG'
      );
    }

    const nextConfig: ReservationPickupCouponConfig = { ttl_hours: parsed };
    await pool.query(
      `INSERT INTO store_settings (key, value, description, updated_at, updated_by)
       VALUES (
         $1,
         $2::jsonb,
         'Durasi masa berlaku kupon pengambilan titipan gudang KPT-... (jam)',
         CURRENT_TIMESTAMP,
         $3
       )
       ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value,
           updated_at = CURRENT_TIMESTAMP,
           updated_by = EXCLUDED.updated_by`,
      [COUPON_CONFIG_KEY, JSON.stringify(nextConfig), actorUserId || null]
    );

    return nextConfig;
  }

  /**
   * Melepas kunci saldo untuk kupon PENDING_PICKUP yang melewati expires_at.
   * Aman dipanggil dari scheduler 1-menit maupun lazy-check endpoint.
   */
  static async releaseExpiredCoupons(
    existingClient?: PoolClient
  ): Promise<{ expired_count: number; expired_ids: string[] }> {
    if (existingClient) {
      const res = await existingClient.query<{ id: string }>(
        `WITH expired AS (
           SELECT id
           FROM reservation_pickup_coupons
           WHERE status = 'PENDING_PICKUP'
             AND expires_at <= CURRENT_TIMESTAMP
           ORDER BY expires_at ASC, id ASC
           FOR UPDATE SKIP LOCKED
         )
         UPDATE reservation_pickup_coupons rpc
         SET status = 'EXPIRED',
             expired_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         FROM expired
         WHERE rpc.id = expired.id
         RETURNING rpc.id`
      );
      return {
        expired_count: res.rows.length,
        expired_ids: res.rows.map((r) => String(r.id)),
      };
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.releaseExpiredCoupons(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private static async generateCouponCode(client: PoolClient): Promise<string> {
    const dateRes = await client.query<{ yyyymmdd: string }>(
      `SELECT TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta'), 'YYYYMMDD') AS yyyymmdd`
    );
    const yyyymmdd = dateRes.rows[0].yyyymmdd;
    const prefix = `KPT-${yyyymmdd}-`;

    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('reservation_pickup_coupons:' || $1))`,
      [yyyymmdd]
    );

    const maxRes = await client.query<{ max_seq: number }>(
      `SELECT COALESCE(
         MAX((SUBSTRING(coupon_code FROM ('^KPT-' || $1 || '-(\\d+)$')))::int),
         0
       ) AS max_seq
       FROM reservation_pickup_coupons
       WHERE coupon_code LIKE $2`,
      [yyyymmdd, `${prefix}%`]
    );

    const nextSeq = Number(maxRes.rows[0]?.max_seq || 0) + 1;
    return `${prefix}${String(nextSeq).padStart(4, '0')}`;
  }

  private static async queryCouponSingle(
    whereSql: string,
    params: unknown[],
    db: Pool | PoolClient = pool
  ): Promise<ReservationPickupCoupon | null> {
    const res = await db.query(
      `SELECT
        rpc.*,
        sr.reservation_code,
        sr.status AS reservation_status,
        (
          SELECT COALESCE(SUM(GREATEST(0, (sri.qty_reserved_base - sri.qty_picked_up_base) - COALESCE((
            SELECT SUM(rpci_a.qty_coupon_base)
            FROM reservation_pickup_coupon_items rpci_a
            JOIN reservation_pickup_coupons rpc_a ON rpc_a.id = rpci_a.coupon_id
            WHERE rpci_a.reservation_item_id = sri.id
              AND rpc_a.status = 'PENDING_PICKUP'
          ), 0))), 0)::float8
          FROM stock_reservation_items sri
          WHERE sri.reservation_id = sr.id
        ) AS reservation_available_for_coupon_base,
        sr.customer_name,
        sr.customer_phone,
        ss.code AS site_code,
        ss.name AS site_name,
        ss.site_type,
        (
          SELECT json_agg(
            json_build_object(
              'id', rpci.id,
              'coupon_id', rpci.coupon_id,
              'reservation_item_id', rpci.reservation_item_id,
              'product_id', rpci.product_id,
              'product_name', p.name,
              'variant_id', rpci.variant_id,
              'variant_name', pv.variant_name,
              'sku', pv.sku,
              'unit_name', rpci.unit_name,
              'base_unit_name', COALESCE(
                (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE LIMIT 1),
                rpci.unit_name
              ),
              'conversion_factor', rpci.conversion_factor::float8,
              'qty_coupon_base', rpci.qty_coupon_base::float8,
              'qty_actual_loaded_base', rpci.qty_actual_loaded_base::float8,
              'notes', rpci.notes,
              'created_at', rpci.created_at
            ) ORDER BY rpci.created_at ASC, rpci.id ASC
          )
          FROM reservation_pickup_coupon_items rpci
          JOIN products p ON p.id = rpci.product_id
          JOIN product_variants pv ON pv.id = rpci.variant_id
          WHERE rpci.coupon_id = rpc.id
        ) AS items
       FROM reservation_pickup_coupons rpc
       JOIN stock_reservations sr ON sr.id = rpc.reservation_id
       JOIN storage_sites ss ON ss.id = rpc.site_id
       WHERE ${whereSql}
       LIMIT 1`,
      params
    );

    if (res.rowCount === 0) return null;
    return mapCouponRow(res.rows[0]);
  }

  static async getCouponById(
    id: string,
    db: Pool | PoolClient = pool
  ): Promise<ReservationPickupCoupon | null> {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (!isValidUuid(trimmed)) {
      throw new AppHttpError(
        400,
        'Format ID kupon tidak valid.',
        'INVALID_RESERVATION_COUPON_ID'
      );
    }
    if (db === pool) {
      await this.releaseExpiredCoupons();
    }
    return this.queryCouponSingle('rpc.id = $1', [trimmed], db);
  }

  static async getCouponByCode(
    rawCode: string,
    db: Pool | PoolClient = pool
  ): Promise<ReservationPickupCoupon | null> {
    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    if (!code) {
      throw new AppHttpError(
        400,
        'Kode kupon wajib diisi.',
        'INVALID_RESERVATION_COUPON_CODE'
      );
    }
    if (db === pool) {
      await this.releaseExpiredCoupons();
    }
    return this.queryCouponSingle(
      'UPPER(BTRIM(rpc.coupon_code)) = UPPER(BTRIM($1))',
      [code],
      db
    );
  }

  static async listCoupons(
    filters: ReservationPickupCouponListFilters = {}
  ): Promise<ReservationPickupCouponListResponse> {
    await this.releaseExpiredCoupons();

    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(filters.limit) || 20));
    const offset = (page - 1) * limit;

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.status && filters.status !== 'ALL') {
      const rawStatus = String(filters.status).trim().toUpperCase();
      const parts = rawStatus
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const st of parts) {
        if (!(RESERVATION_PICKUP_COUPON_STATUSES as readonly string[]).includes(st)) {
          throw new AppHttpError(
            400,
            `Status kupon tidak valid. Gunakan: ${RESERVATION_PICKUP_COUPON_STATUSES.join(', ')}.`,
            'INVALID_COUPON_STATUS'
          );
        }
      }
      if (parts.length === 1) {
        params.push(parts[0]);
        conditions.push(`rpc.status = $${params.length}`);
      } else if (parts.length > 1) {
        params.push(parts);
        conditions.push(`rpc.status = ANY($${params.length}::text[])`);
      }
    }

    if (filters.dateFrom && filters.dateFrom.trim()) {
      const raw = filters.dateFrom.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(`rpc.created_at >= $${params.length}::timestamptz`);
      }
    }

    if (filters.dateTo && filters.dateTo.trim()) {
      const raw = filters.dateTo.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59.999`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(`rpc.created_at <= $${params.length}::timestamptz`);
      }
    }

    if (filters.siteId && filters.siteId.trim()) {
      const trimmedSite = filters.siteId.trim();
      params.push(trimmedSite);
      if (isValidUuid(trimmedSite)) {
        conditions.push(`rpc.site_id = $${params.length}`);
      } else {
        conditions.push(`UPPER(BTRIM(ss.code)) = UPPER(BTRIM($${params.length}))`);
      }
    }

    if (filters.reservationId && filters.reservationId.trim()) {
      const trimmedResId = filters.reservationId.trim();
      if (!isValidUuid(trimmedResId)) {
        throw new AppHttpError(400, 'Format reservationId tidak valid.', 'INVALID_RESERVATION_ID');
      }
      params.push(trimmedResId);
      conditions.push(`rpc.reservation_id = $${params.length}`);
    }

    if (filters.search && filters.search.trim()) {
      params.push(`%${filters.search.trim().toLowerCase()}%`);
      const idx = params.length;
      conditions.push(`(
        LOWER(rpc.coupon_code) LIKE $${idx}
        OR LOWER(sr.reservation_code) LIKE $${idx}
        OR LOWER(COALESCE(sr.customer_name, '')) LIKE $${idx}
        OR LOWER(COALESCE(sr.customer_phone, '')) LIKE $${idx}
        OR LOWER(rpc.receiver_name) LIKE $${idx}
        OR LOWER(COALESCE(rpc.vehicle_plate, '')) LIKE $${idx}
      )`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const listParams = [...params, limit, offset];

    const [countRes, summaryRes, bySiteRes, rowsRes] = await Promise.all([
      pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM reservation_pickup_coupons rpc
         JOIN stock_reservations sr ON sr.id = rpc.reservation_id
         JOIN storage_sites ss ON ss.id = rpc.site_id
         ${whereClause}`,
        params
      ),
      pool.query<{
        pending_pickup_count: number;
        completed_today_count: number;
        completed_count: number;
        expired_count: number;
        cancelled_count: number;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'PENDING_PICKUP')::int AS pending_pickup_count,
           COUNT(*) FILTER (
             WHERE status = 'COMPLETED'
               AND (picked_up_at AT TIME ZONE 'Asia/Jakarta')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date
           )::int AS completed_today_count,
           COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_count,
           COUNT(*) FILTER (WHERE status = 'EXPIRED')::int AS expired_count,
           COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled_count
         FROM reservation_pickup_coupons`
      ),
      pool.query<ReservationPickupCouponSiteSummary>(
        `SELECT
           ss.id AS site_id,
           ss.code AS site_code,
           ss.name AS site_name,
           COUNT(rpc.id) FILTER (WHERE rpc.status = 'PENDING_PICKUP')::int AS pending_pickup_count,
           COUNT(rpc.id) FILTER (
             WHERE rpc.status = 'COMPLETED'
               AND (rpc.picked_up_at AT TIME ZONE 'Asia/Jakarta')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date
           )::int AS completed_today_count
         FROM storage_sites ss
         LEFT JOIN reservation_pickup_coupons rpc ON rpc.site_id = ss.id
         WHERE (ss.site_type = 'WAREHOUSE' AND ss.is_active = TRUE)
            OR rpc.id IS NOT NULL
         GROUP BY ss.id, ss.code, ss.name, ss.site_type
         HAVING ss.site_type = 'WAREHOUSE'
             OR COUNT(rpc.id) FILTER (WHERE rpc.status = 'PENDING_PICKUP') > 0
         ORDER BY pending_pickup_count DESC, ss.name ASC`
      ),
      pool.query(
        `SELECT
          rpc.*,
          sr.reservation_code,
          sr.status AS reservation_status,
          (
            SELECT COALESCE(SUM(GREATEST(0, (sri.qty_reserved_base - sri.qty_picked_up_base) - COALESCE((
              SELECT SUM(rpci_a.qty_coupon_base)
              FROM reservation_pickup_coupon_items rpci_a
              JOIN reservation_pickup_coupons rpc_a ON rpc_a.id = rpci_a.coupon_id
              WHERE rpci_a.reservation_item_id = sri.id
                AND rpc_a.status = 'PENDING_PICKUP'
            ), 0))), 0)::float8
            FROM stock_reservation_items sri
            WHERE sri.reservation_id = sr.id
          ) AS reservation_available_for_coupon_base,
          sr.customer_name,
          sr.customer_phone,
          ss.code AS site_code,
          ss.name AS site_name,
          ss.site_type,
          (
            SELECT COUNT(*)::int FROM reservation_pickup_coupon_items rpci WHERE rpci.coupon_id = rpc.id
          ) AS item_count,
          (
            SELECT COALESCE(SUM(rpci.qty_coupon_base), 0)::float8
            FROM reservation_pickup_coupon_items rpci
            WHERE rpci.coupon_id = rpc.id
          ) AS total_qty_coupon_base,
          (
            SELECT SUM(rpci.qty_actual_loaded_base)::float8
            FROM reservation_pickup_coupon_items rpci
            WHERE rpci.coupon_id = rpc.id
          ) AS total_qty_actual_loaded_base,
          (
            SELECT json_agg(
              json_build_object(
                'id', rpci.id,
                'coupon_id', rpci.coupon_id,
                'reservation_item_id', rpci.reservation_item_id,
                'product_id', rpci.product_id,
                'product_name', p.name,
                'variant_id', rpci.variant_id,
                'variant_name', pv.variant_name,
                'sku', pv.sku,
                'unit_name', rpci.unit_name,
                'base_unit_name', COALESCE(
                  (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE LIMIT 1),
                  rpci.unit_name
                ),
                'conversion_factor', rpci.conversion_factor::float8,
                'qty_coupon_base', rpci.qty_coupon_base::float8,
                'qty_actual_loaded_base', rpci.qty_actual_loaded_base::float8,
                'notes', rpci.notes,
                'created_at', rpci.created_at
              ) ORDER BY rpci.created_at ASC, rpci.id ASC
            )
            FROM reservation_pickup_coupon_items rpci
            JOIN products p ON p.id = rpci.product_id
            JOIN product_variants pv ON pv.id = rpci.variant_id
            WHERE rpci.coupon_id = rpc.id
          ) AS items
         FROM reservation_pickup_coupons rpc
         JOIN stock_reservations sr ON sr.id = rpc.reservation_id
         JOIN storage_sites ss ON ss.id = rpc.site_id
         ${whereClause}
         ORDER BY
           CASE WHEN rpc.status = 'PENDING_PICKUP' THEN 0 ELSE 1 END ASC,
           rpc.created_at DESC
         LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams
      ),
    ]);

    const sumRow = summaryRes.rows[0];
    const summary: ReservationPickupCouponSummary = {
      pending_pickup_count: Number(sumRow?.pending_pickup_count || 0),
      completed_today_count: Number(sumRow?.completed_today_count || 0),
      completed_count: Number(sumRow?.completed_count || 0),
      expired_count: Number(sumRow?.expired_count || 0),
      cancelled_count: Number(sumRow?.cancelled_count || 0),
      by_site: bySiteRes.rows.map((row) => ({
        site_id: String(row.site_id),
        site_code: String(row.site_code),
        site_name: String(row.site_name),
        pending_pickup_count: Number(row.pending_pickup_count || 0),
        completed_today_count: Number(row.completed_today_count || 0),
      })),
    };

    return {
      data: rowsRes.rows.map(mapCouponRow),
      total: Number.parseInt(countRes.rows[0]?.total || '0', 10),
      page,
      limit,
      summary,
    };
  }

  /**
   * Menerbitkan kupon pengambilan KPT-... untuk reservasi TTP-... yang berlokasi di Gudang.
   * Mendukung penerbitan parsial dan mengunci saldo sisa TTP-... tanpa memotong stok fisik.
   */
  static async issueCoupon(
    reservationId: string,
    input: IssueReservationPickupCouponRequest,
    actor: ReservationCouponActor
  ): Promise<ReservationPickupCoupon> {
    const trimmedResId = typeof reservationId === 'string' ? reservationId.trim() : '';
    if (!isValidUuid(trimmedResId)) {
      throw new AppHttpError(400, 'Format ID reservasi tidak valid.', 'INVALID_RESERVATION_ID');
    }

    const receiverName = input?.receiver_name?.trim()?.slice(0, 150) || '';
    if (!receiverName) {
      throw new AppHttpError(
        400,
        'Nama penerima / pengambil barang wajib diisi.',
        'INVALID_RECEIVER_NAME'
      );
    }

    if (!Array.isArray(input?.items) || input.items.length === 0) {
      throw new AppHttpError(
        400,
        'Daftar item kupon tidak boleh kosong.',
        'EMPTY_COUPON_ITEMS'
      );
    }

    const seenItemIds = new Set<string>();
    const normalizedItems: Array<{ item_id: string; qty_coupon_base: number; notes: string | null }> = [];
    for (const rawItem of input.items) {
      const itemId = typeof rawItem?.item_id === 'string' ? rawItem.item_id.trim() : '';
      if (!isValidUuid(itemId)) {
        throw new AppHttpError(400, 'Setiap item kupon wajib memiliki item_id UUID valid.', 'INVALID_COUPON_ITEM_ID');
      }
      if (seenItemIds.has(itemId)) {
        throw new AppHttpError(400, `Item reservasi ${itemId} terduplikasi dalam satu kupon.`, 'DUPLICATE_COUPON_ITEM');
      }
      seenItemIds.add(itemId);

      const qty = roundStockQty(Number(rawItem?.qty_coupon_base ?? 0));
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new AppHttpError(
          400,
          'qty_coupon_base pada setiap item kupon harus lebih besar dari 0.',
          'INVALID_COUPON_QTY'
        );
      }
      normalizedItems.push({
        item_id: itemId,
        qty_coupon_base: qty,
        notes: rawItem?.notes?.trim() || null,
      });
    }

    const vehiclePlate = input.vehicle_plate?.trim()?.slice(0, 50) || null;
    const couponNotes = input.notes?.trim() || null;

    const idempotencyKey = validateOptionalIdempotencyKey(input.idempotency_key);
    const idempotencyUserId = actor.userId;
    const idempotencyScope = 'POST:/reservations/coupons';
    const requestHash =
      idempotencyKey && idempotencyUserId
        ? computeRequestHash({
            reservation_id: trimmedResId,
            receiver_name: receiverName,
            vehicle_plate: vehiclePlate,
            notes: couponNotes,
            items: [...normalizedItems].sort((a, b) => a.item_id.localeCompare(b.item_id)),
          })
        : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (idempotencyKey && idempotencyUserId && requestHash) {
        const idemCheck = await acquireAndCheckIdempotency<ReservationPickupCoupon>(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
        });
        if (idemCheck.hit && idemCheck.responseBody) {
          await client.query('COMMIT');
          const replayed = { ...idemCheck.responseBody };
          Object.defineProperty(replayed, '_idempotent_replayed', {
            value: true,
            enumerable: false,
          });
          return replayed;
        }
      }

      const resQuery = await client.query(
        `SELECT r.*, ss.site_type, ss.code AS site_code, ss.name AS site_name
         FROM stock_reservations r
         JOIN storage_sites ss ON ss.id = r.site_id
         WHERE r.id = $1
         FOR UPDATE OF r`,
        [trimmedResId]
      );

      if (resQuery.rowCount === 0) {
        throw new AppHttpError(404, 'Data reservasi tidak ditemukan.', 'RESERVATION_NOT_FOUND');
      }

      const reservation = resQuery.rows[0];
      if (reservation.site_type !== 'WAREHOUSE') {
        throw new AppHttpError(
          400,
          `Kupon pengambilan gudang (KPT-...) hanya untuk reservasi berlokasi Gudang. Reservasi ${reservation.reservation_code} berlokasi di ${reservation.site_name} (${reservation.site_type}).`,
          'COUPON_REQUIRES_WAREHOUSE_SITE'
        );
      }

      if (!['PENDING', 'PARTIAL'].includes(reservation.status)) {
        throw new AppHttpError(
          409,
          `Reservasi ${reservation.reservation_code} berstatus ${reservation.status} dan tidak dapat diterbitkan kupon.`,
          'INVALID_RESERVATION_STATUS'
        );
      }

      // Sweep kupon kadaluarsa pada reservasi ini agar saldo bebas akurat
      await client.query(
        `UPDATE reservation_pickup_coupons
         SET status = 'EXPIRED',
             expired_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE reservation_id = $1
           AND status = 'PENDING_PICKUP'
           AND expires_at <= CURRENT_TIMESTAMP`,
        [trimmedResId]
      );

      const itemsRes = await client.query(
        `SELECT sri.*, p.name AS product_name, pv.variant_name,
                COALESCE(active.active_qty, 0)::numeric AS active_coupon_qty
         FROM stock_reservation_items sri
         JOIN products p ON p.id = sri.product_id
         JOIN product_variants pv ON pv.id = sri.variant_id
         LEFT JOIN (
           SELECT rpci.reservation_item_id, SUM(rpci.qty_coupon_base) AS active_qty
           FROM reservation_pickup_coupon_items rpci
           JOIN reservation_pickup_coupons rpc ON rpc.id = rpci.coupon_id
           WHERE rpc.reservation_id = $1
             AND rpc.status = 'PENDING_PICKUP'
           GROUP BY rpci.reservation_item_id
         ) active ON active.reservation_item_id = sri.id
         WHERE sri.reservation_id = $1`,
        [trimmedResId]
      );

      const itemsMap = new Map<string, any>();
      for (const row of itemsRes.rows) {
        itemsMap.set(String(row.id), row);
      }

      const resolvedCouponItems: Array<{
        resItem: any;
        qty_coupon_base: number;
        notes: string | null;
      }> = [];

      for (const reqItem of normalizedItems) {
        const resItem = itemsMap.get(reqItem.item_id);
        if (!resItem) {
          throw new AppHttpError(
            400,
            `Item reservasi ${reqItem.item_id} tidak ditemukan pada reservasi ${reservation.reservation_code}.`,
            'INVALID_COUPON_ITEM_ID'
          );
        }

        const remainingBase = roundStockQty(
          Number(resItem.qty_reserved_base) - Number(resItem.qty_picked_up_base)
        );
        const activeCouponQty = roundStockQty(Number(resItem.active_coupon_qty || 0));
        const availableForCoupon = roundStockQty(remainingBase - activeCouponQty);

        if (reqItem.qty_coupon_base > availableForCoupon) {
          throw new AppHttpError(
            409,
            `Jumlah kupon (${reqItem.qty_coupon_base}) melebihi sisa saldo bebas (${availableForCoupon}) untuk "${resItem.product_name} - ${resItem.variant_name}" (terkunci kupon aktif: ${activeCouponQty}).`,
            'COUPON_QTY_EXCEEDS_AVAILABLE'
          );
        }

        resolvedCouponItems.push({
          resItem,
          qty_coupon_base: reqItem.qty_coupon_base,
          notes: reqItem.notes,
        });
      }

      const config = await this.getConfig(client);
      const couponId = generateUUIDv7();
      const couponCode = await this.generateCouponCode(client);

      await client.query(
        `INSERT INTO reservation_pickup_coupons (
           id, coupon_code, reservation_id, site_id, status,
           receiver_name, vehicle_plate, notes, expires_at,
           issued_by, issued_by_name
         ) VALUES (
           $1, $2, $3, $4, 'PENDING_PICKUP',
           $5, $6, $7, CURRENT_TIMESTAMP + ($8 * INTERVAL '1 hour'),
           $9, $10
         )`,
        [
          couponId,
          couponCode,
          trimmedResId,
          reservation.site_id,
          receiverName,
          vehiclePlate,
          couponNotes,
          config.ttl_hours,
          actor.userId || null,
          actor.fullName,
        ]
      );

      for (const entry of resolvedCouponItems) {
        await client.query(
          `INSERT INTO reservation_pickup_coupon_items (
             id, coupon_id, reservation_item_id, product_id, variant_id,
             unit_name, conversion_factor, qty_coupon_base, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            generateUUIDv7(),
            couponId,
            entry.resItem.id,
            entry.resItem.product_id,
            entry.resItem.variant_id,
            entry.resItem.unit_name,
            entry.resItem.conversion_factor,
            entry.qty_coupon_base,
            entry.notes,
          ]
        );
      }

      const created = await this.getCouponById(couponId, client);
      if (idempotencyKey && idempotencyUserId && requestHash && created) {
        await saveIdempotencyResult(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
          statusCode: 201,
          responseBody: created,
        });
      }

      await client.query('COMMIT');
      return created!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Membatalkan kupon PENDING_PICKUP dan melepas kunci saldo kembali ke TTP-...
   */
  static async cancelCoupon(
    idOrCode: string,
    cancelReason: string | null | undefined,
    actor: ReservationCouponActor
  ): Promise<ReservationPickupCoupon> {
    const trimmed = typeof idOrCode === 'string' ? idOrCode.trim() : '';
    if (!trimmed) {
      throw new AppHttpError(400, 'ID atau kode kupon wajib diisi.', 'INVALID_RESERVATION_COUPON_ID');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const whereSql = isValidUuid(trimmed)
        ? 'rpc.id = $1'
        : 'UPPER(BTRIM(rpc.coupon_code)) = UPPER(BTRIM($1))';

      const couponRes = await client.query(
        `SELECT rpc.* FROM reservation_pickup_coupons rpc WHERE ${whereSql} FOR UPDATE OF rpc`,
        [trimmed]
      );

      if (couponRes.rowCount === 0) {
        throw new AppHttpError(404, 'Kupon pengambilan tidak ditemukan.', 'RESERVATION_COUPON_NOT_FOUND');
      }

      const coupon = couponRes.rows[0];
      if (
        coupon.status === 'PENDING_PICKUP' &&
        new Date(coupon.expires_at).getTime() <= Date.now()
      ) {
        await client.query(
          `UPDATE reservation_pickup_coupons
           SET status = 'EXPIRED', expired_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [coupon.id]
        );
        await client.query('COMMIT');
        throw new AppHttpError(
          409,
          `Kupon ${coupon.coupon_code} sudah kadaluarsa dan kunci saldo telah dilepas otomatis.`,
          'COUPON_EXPIRED'
        );
      }

      if (coupon.status !== 'PENDING_PICKUP') {
        throw new AppHttpError(
          409,
          `Kupon ${coupon.coupon_code} berstatus ${coupon.status} dan tidak dapat dibatalkan.`,
          'INVALID_COUPON_STATUS'
        );
      }

      await client.query(
        `UPDATE reservation_pickup_coupons
         SET status = 'CANCELLED',
             cancel_reason = $2,
             cancelled_by = $3,
             cancelled_by_name = $4,
             cancelled_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [
          coupon.id,
          cancelReason?.trim() || 'Dibatalkan manual oleh staf',
          actor.userId || null,
          actor.fullName,
        ]
      );

      const cancelled = await this.getCouponById(coupon.id, client);
      await client.query('COMMIT');
      return cancelled!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Menebus / menyelesaikan muat kupon di Gudang.
   * Memotong stok fisik & reserved_stock Gudang sebesar qty_actual_loaded_base (<= qty_coupon_base),
   * mencatat stock_reservation_pickups, memperbarui TTP-..., dan otomatis mengembalikan selisih ke sisa TTP-...
   */
  static async redeemCoupon(
    idOrCode: string,
    input: RedeemReservationPickupCouponRequest,
    actor: ReservationCouponActor
  ): Promise<ReservationPickupCoupon> {
    const trimmed = typeof idOrCode === 'string' ? idOrCode.trim() : '';
    if (!trimmed) {
      throw new AppHttpError(400, 'ID atau kode kupon wajib diisi.', 'INVALID_RESERVATION_COUPON_ID');
    }

    const idempotencyKey = validateOptionalIdempotencyKey(input?.idempotency_key);
    const idempotencyUserId = actor.userId;
    const idempotencyScope = 'POST:/reservation-coupons/redeem';

    const canonicalPhotoPath = await MediaService.resolveOptionalInternalMediaPath(
      input?.photo_url,
      ['PICKUP_PHOTO']
    );
    const canonicalSignaturePath = await MediaService.resolveOptionalInternalMediaPath(
      input?.signature_url,
      ['PICKUP_SIGNATURE']
    );

    const normalizedInputItems = Array.isArray(input?.items)
      ? [...input.items]
          .map((it) => ({
            coupon_item_id: it?.coupon_item_id ? String(it.coupon_item_id).trim() : null,
            reservation_item_id: it?.reservation_item_id
              ? String(it.reservation_item_id).trim()
              : null,
            qty_actual_loaded_base: roundStockQty(Number(it?.qty_actual_loaded_base ?? 0)),
          }))
          .sort((a, b) =>
            (a.coupon_item_id || a.reservation_item_id || '').localeCompare(
              b.coupon_item_id || b.reservation_item_id || ''
            )
          )
      : null;

    const requestHash =
      idempotencyKey && idempotencyUserId
        ? computeRequestHash({
            coupon: trimmed,
            receiver_name: input?.receiver_name?.trim() || null,
            vehicle_plate: input?.vehicle_plate?.trim() || null,
            notes: input?.notes?.trim() || null,
            photo_url: canonicalPhotoPath,
            signature_url: canonicalSignaturePath,
            items: normalizedInputItems,
          })
        : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (idempotencyKey && idempotencyUserId && requestHash) {
        const idemCheck = await acquireAndCheckIdempotency<ReservationPickupCoupon>(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
        });
        if (idemCheck.hit && idemCheck.responseBody) {
          await client.query('COMMIT');
          const replayed = { ...idemCheck.responseBody };
          Object.defineProperty(replayed, '_idempotent_replayed', {
            value: true,
            enumerable: false,
          });
          return replayed;
        }
      }

      const whereSql = isValidUuid(trimmed)
        ? 'rpc.id = $1'
        : 'UPPER(BTRIM(rpc.coupon_code)) = UPPER(BTRIM($1))';

      const couponRes = await client.query(
        `SELECT rpc.* FROM reservation_pickup_coupons rpc WHERE ${whereSql} FOR UPDATE OF rpc`,
        [trimmed]
      );

      if (couponRes.rowCount === 0) {
        throw new AppHttpError(404, 'Kupon pengambilan tidak ditemukan.', 'RESERVATION_COUPON_NOT_FOUND');
      }

      const coupon = couponRes.rows[0];

      const resLock = await client.query(
        `SELECT * FROM stock_reservations WHERE id = $1 FOR UPDATE`,
        [coupon.reservation_id]
      );
      if (resLock.rowCount === 0) {
        throw new AppHttpError(404, 'Reservasi induk kupon tidak ditemukan.', 'RESERVATION_NOT_FOUND');
      }
      const reservation = resLock.rows[0];

      if (
        coupon.status === 'PENDING_PICKUP' &&
        new Date(coupon.expires_at).getTime() <= Date.now()
      ) {
        await client.query(
          `UPDATE reservation_pickup_coupons
           SET status = 'EXPIRED', expired_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [coupon.id]
        );
        await client.query('COMMIT');
        throw new AppHttpError(
          409,
          `Kupon ${coupon.coupon_code} sudah melewati batas waktu berlaku (${new Date(coupon.expires_at).toISOString()}) dan telah kadaluarsa.`,
          'COUPON_EXPIRED'
        );
      }

      if (coupon.status !== 'PENDING_PICKUP') {
        throw new AppHttpError(
          409,
          `Kupon ${coupon.coupon_code} berstatus ${coupon.status} dan tidak dapat ditebus.`,
          'INVALID_COUPON_STATUS'
        );
      }

      if (!['PENDING', 'PARTIAL'].includes(reservation.status)) {
        throw new AppHttpError(
          409,
          `Reservasi ${reservation.reservation_code} berstatus ${reservation.status} sehingga kupon tidak dapat ditebus.`,
          'INVALID_RESERVATION_STATUS'
        );
      }

      const cItemsRes = await client.query(
        `SELECT rpci.*, sri.qty_reserved_base, sri.qty_picked_up_base,
                p.name AS product_name, pv.variant_name,
                COALESCE(
                  (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE LIMIT 1),
                  rpci.unit_name
                ) AS base_unit_name
         FROM reservation_pickup_coupon_items rpci
         JOIN stock_reservation_items sri ON sri.id = rpci.reservation_item_id
         JOIN products p ON p.id = rpci.product_id
         JOIN product_variants pv ON pv.id = rpci.variant_id
         WHERE rpci.coupon_id = $1
         ORDER BY rpci.variant_id ASC, rpci.id ASC`,
        [coupon.id]
      );

      if (cItemsRes.rowCount === 0) {
        throw new AppHttpError(400, `Kupon ${coupon.coupon_code} tidak memiliki item.`, 'EMPTY_COUPON_ITEMS');
      }

      const actualByCouponItemId = new Map<string, number>();

      if (Array.isArray(input?.items)) {
        if (input.items.length === 0) {
          throw new AppHttpError(400, 'Daftar item aktual muat tidak boleh kosong.', 'EMPTY_ACTUAL_LOAD');
        }

        const byCouponItem = new Map<string, any>();
        const byResItem = new Map<string, any>();
        for (const row of cItemsRes.rows) {
          byCouponItem.set(String(row.id), row);
          byResItem.set(String(row.reservation_item_id), row);
        }

        const seenIds = new Set<string>();
        for (const reqItem of input.items) {
          const targetRow =
            (reqItem.coupon_item_id && byCouponItem.get(reqItem.coupon_item_id.trim())) ||
            (reqItem.reservation_item_id && byResItem.get(reqItem.reservation_item_id.trim()));

          if (!targetRow) {
            throw new AppHttpError(
              400,
              'Item muat aktual tidak cocok dengan item pada kupon ini.',
              'INVALID_COUPON_ITEM_ID'
            );
          }

          const cid = String(targetRow.id);
          if (seenIds.has(cid)) {
            throw new AppHttpError(400, 'Item kupon terduplikasi dalam payload tebus.', 'DUPLICATE_COUPON_ITEM');
          }
          seenIds.add(cid);

          const rawActual = Number(reqItem.qty_actual_loaded_base);
          if (!Number.isFinite(rawActual) || rawActual < 0) {
            throw new AppHttpError(
              400,
              `qty_actual_loaded_base untuk "${targetRow.product_name} - ${targetRow.variant_name}" tidak valid.`,
              'INVALID_COUPON_QTY'
            );
          }
          const actual = roundStockQty(rawActual);
          const maxCouponQty = roundStockQty(Number(targetRow.qty_coupon_base));
          if (actual > maxCouponQty) {
            throw new AppHttpError(
              400,
              `Jumlah muat aktual (${actual}) melebihi jatah kupon (${maxCouponQty}) untuk "${targetRow.product_name} - ${targetRow.variant_name}".`,
              'ACTUAL_EXCEEDS_COUPON_QTY'
            );
          }
          actualByCouponItemId.set(cid, actual);
        }

        // Item kupon yang tidak disebut pada payload dianggap 0
        for (const row of cItemsRes.rows) {
          if (!actualByCouponItemId.has(String(row.id))) {
            actualByCouponItemId.set(String(row.id), 0);
          }
        }
      } else {
        for (const row of cItemsRes.rows) {
          actualByCouponItemId.set(String(row.id), roundStockQty(Number(row.qty_coupon_base)));
        }
      }

      const totalActualLoaded = Array.from(actualByCouponItemId.values()).reduce((a, b) => a + b, 0);
      if (totalActualLoaded <= 0) {
        throw new AppHttpError(
          400,
          'Minimal satu barang harus dimuat (> 0). Jika seluruhnya batal dimuat, gunakan pembatalan kupon.',
          'EMPTY_ACTUAL_LOAD'
        );
      }

      const finalReceiverName =
        input?.receiver_name?.trim()?.slice(0, 150) || String(coupon.receiver_name);
      const finalVehiclePlate =
        input?.vehicle_plate !== undefined
          ? input.vehicle_plate?.trim()?.slice(0, 50) || null
          : coupon.vehicle_plate;
      const finalNotes =
        input?.notes !== undefined ? input.notes?.trim() || null : coupon.notes;

      const targetSite = await SiteStockService.resolveTargetSite(client, coupon.site_id, {
        allowInactive: true,
      });

      const pickupDetails: any[] = [];

      for (const row of cItemsRes.rows) {
        const cid = String(row.id);
        const actual = actualByCouponItemId.get(cid) ?? 0;

        await client.query(
          `UPDATE reservation_pickup_coupon_items
           SET qty_actual_loaded_base = $1
           WHERE id = $2`,
          [actual, cid]
        );

        if (actual <= 0) continue;

        const remainingRes = roundStockQty(
          Number(row.qty_reserved_base) - Number(row.qty_picked_up_base)
        );
        if (actual > remainingRes) {
          throw new AppHttpError(
            409,
            `Jumlah muat aktual (${actual}) melebihi sisa reservasi (${remainingRes}) untuk "${row.product_name} - ${row.variant_name}".`,
            'ACTUAL_EXCEEDS_RESERVATION_REMAINING'
          );
        }

        const { siteStock } = await SiteStockService.lockVariantAndGetSiteStock(
          client,
          String(row.variant_id),
          targetSite.id
        );
        if (siteStock.is_stock_verified && siteStock.current_stock < actual) {
          throw new AppHttpError(
            409,
            `Stok fisik di ${targetSite.name} (${siteStock.current_stock}) tidak cukup untuk muat ${actual} unit "${row.product_name} - ${row.variant_name}".`,
            'INSUFFICIENT_SITE_STOCK'
          );
        }

        await client.query(
          `UPDATE stock_reservation_items
           SET qty_picked_up_base = qty_picked_up_base + $1
           WHERE id = $2`,
          [actual, row.reservation_item_id]
        );

        await SiteStockService.mutateSiteStock(client, {
          variantId: String(row.variant_id),
          targetSite,
          allowInactiveSite: true,
          currentDelta: -actual,
          reservedDelta: -actual,
          skipReservedFloorCheck: true,
          allowNegativeIfUnverified: true,
          movement: {
            movementType: 'RESERVATION_PICKUP',
            referenceNo: String(coupon.coupon_code),
            notes: `Tebus kupon ${coupon.coupon_code} (Reservasi ${reservation.reservation_code}) di ${targetSite.name} oleh ${finalReceiverName} (${actual} unit dasar). Kendaraan: ${finalVehiclePlate || '-'}`,
            createdBy: actor.fullName,
            userId: actor.userId,
          },
        });

        pickupDetails.push({
          item_id: row.reservation_item_id,
          coupon_item_id: cid,
          coupon_code: coupon.coupon_code,
          product_id: row.product_id,
          product_name: row.product_name,
          variant_id: row.variant_id,
          variant_name: row.variant_name,
          unit_name: row.unit_name,
          base_unit_name: row.base_unit_name || row.unit_name,
          qty_coupon_base: roundStockQty(Number(row.qty_coupon_base)),
          qty_picked_up_base: actual,
          remaining_base_after: roundStockQty(remainingRes - actual),
        });
      }

      const pickupLogId = generateUUIDv7();
      await client.query(
        `INSERT INTO stock_reservation_pickups (
           id, reservation_id, receiver_name, vehicle_plate, notes,
           handed_by, user_id, photo_url, signature_url, items, picked_up_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CURRENT_TIMESTAMP)`,
        [
          pickupLogId,
          reservation.id,
          finalReceiverName,
          finalVehiclePlate,
          finalNotes ? `[${coupon.coupon_code}] ${finalNotes}` : `Tebus kupon ${coupon.coupon_code}`,
          actor.fullName,
          actor.userId || null,
          canonicalPhotoPath,
          canonicalSignaturePath,
          JSON.stringify(pickupDetails),
        ]
      );

      const checkRes = await client.query(
        `SELECT bool_and(qty_picked_up_base >= qty_reserved_base) AS all_completed
         FROM stock_reservation_items
         WHERE reservation_id = $1`,
        [reservation.id]
      );
      const isAllCompleted = checkRes.rows[0]?.all_completed === true;

      if (isAllCompleted) {
        await client.query(
          `UPDATE stock_reservations
           SET status = 'COMPLETED',
               completed_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [reservation.id]
        );
      } else {
        await client.query(
          `UPDATE stock_reservations
           SET status = 'PARTIAL',
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [reservation.id]
        );
      }

      await client.query(
        `UPDATE reservation_pickup_coupons
         SET status = 'COMPLETED',
             receiver_name = $2,
             vehicle_plate = $3,
             notes = $4,
             handed_by = $5,
             handed_by_name = $6,
             picked_up_at = CURRENT_TIMESTAMP,
             pickup_log_id = $7,
             photo_url = COALESCE($8, photo_url),
             signature_url = COALESCE($9, signature_url),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [
          coupon.id,
          finalReceiverName,
          finalVehiclePlate,
          finalNotes,
          actor.userId || null,
          actor.fullName,
          pickupLogId,
          canonicalPhotoPath,
          canonicalSignaturePath,
        ]
      );

      const completed = await this.getCouponById(coupon.id, client);

      if (idempotencyKey && idempotencyUserId && requestHash && completed) {
        await saveIdempotencyResult(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
          statusCode: 200,
          responseBody: completed,
        });
      }

      await client.query('COMMIT');
      return completed!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

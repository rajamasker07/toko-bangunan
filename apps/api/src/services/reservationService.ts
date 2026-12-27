import type { Pool, PoolClient } from 'pg';
import { pool, query } from '../config/db.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { AppHttpError } from '../utils/errors.js';
import {
  acquireAndCheckIdempotency,
  computeRequestHash,
  isValidUuid,
  saveIdempotencyResult,
  validateOptionalIdempotencyKey,
} from '../utils/idempotency.js';
import { roundStockQty } from '../validators/stockValidator.js';
import { MediaService } from './mediaService.js';
import { ReservationCouponService } from './reservationCouponService.js';
import { SiteStockService, validateOptionalSiteIdentifier } from './siteStockService.js';

export interface CreateReservationItemDto {
  product_id?: string;
  variant_id: string;
  unit_name: string;
  conversion_factor?: number;
  qty_ordered_unit: number;
  qty_reserved_base?: number;
}

export interface CreateReservationDto {
  site_id?: string | null;
  allow_inactive_site?: boolean;
  customer_name: string;
  customer_phone?: string;
  customer_address?: string;
  invoice_no?: string;
  pickup_deadline: string | Date;
  notes?: string;
  user_id?: string | null;
  created_by?: string;
  items: CreateReservationItemDto[];
}

export interface PickupItemDto {
  item_id: string;
  /** Kuantitas pengambilan dalam satuan dasar (kontrak kanonik) */
  qty_picked_up_base?: number;
  /** @deprecated Alias legacy — gunakan qty_picked_up_base */
  qty_picked_up?: number;
  /** @deprecated Alias legacy — gunakan qty_picked_up_base */
  qty_pickup?: number;
}

export interface PickupReservationDto {
  receiver_name: string;
  vehicle_plate?: string;
  notes?: string;
  /** Opsional: URL kanonik/ID foto bukti muatan dari /api/v1/media/upload */
  photo_url?: string | null;
  /** Opsional: URL kanonik/ID tanda tangan digital penerima dari /api/v1/media/upload */
  signature_url?: string | null;
  user_id?: string | null;
  handed_by?: string;
  items: PickupItemDto[];
  idempotency_key?: string;
}

export interface ClosePartialReservationDto {
  settlement_type: 'REFUND' | 'EXCHANGE' | 'DEPOSIT' | 'OTHER';
  reason: string;
  user_id?: string | null;
  closed_by?: string;
}

export interface ReservationFilterOptions {
  status?: string;
  siteId?: string;
  search?: string;
  deadlineStatus?: 'all' | 'overdue' | 'due_soon' | 'on_track';
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  offset?: number;
}

export class ReservationService {
  private static decorateReservationMediaUrls<T extends { pickups?: any } | null>(row: T): T {
    if (!row || !Array.isArray(row.pickups)) {
      return row;
    }
    return {
      ...row,
      pickups: row.pickups.map((p: any) => ({
        ...p,
        photo_url: p?.photo_url ? MediaService.signMediaUrl(p.photo_url) : null,
        signature_url: p?.signature_url ? MediaService.signMediaUrl(p.signature_url) : null,
      })),
    };
  }

  /**
   * Helper to generate unique reservation code: TTP-YYYYMMDD-XXXX
   */
  private static generateReservationCode(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const dateStr = `${y}${m}${d}`;
    const randomSuffix = Math.random().toString(36).substring(2, 6).toUpperCase();
    return `TTP-${dateStr}-${randomSuffix}`;
  }

  private static validateCreateReservationInput(input: CreateReservationDto) {
    if (!input.customer_name || !input.customer_name.trim()) {
      throw new Error('Nama pelanggan wajib diisi');
    }
    if (!input.pickup_deadline) {
      throw new Error('Batas waktu pengambilan (pickup deadline) wajib diisi');
    }
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new Error('Daftar barang reservasi tidak boleh kosong');
    }
  }

  /**
   * Create a new reservation using an existing PostgreSQL transaction client.
   * Allows callers (e.g. ServiceOrderService confirmation) to compose hold release +
   * reservation creation atomically without nested connection/lock deadlocks.
   */
  static async createReservationWithClient(client: PoolClient, input: CreateReservationDto) {
    this.validateCreateReservationInput(input);

    const requestedSiteId = validateOptionalSiteIdentifier(input.site_id);
    const targetSite = await SiteStockService.resolveTargetSite(client, requestedSiteId, {
      allowInactive: Boolean(input.allow_inactive_site),
    });

    const reservationId = generateUUIDv7();
    let reservationCode = this.generateReservationCode();

    // Check unique reservation code (in rare case of collision)
    let codeExists = await client.query('SELECT 1 FROM stock_reservations WHERE reservation_code = $1', [reservationCode]);
    while ((codeExists.rowCount ?? 0) > 0) {
      reservationCode = this.generateReservationCode();
      codeExists = await client.query('SELECT 1 FROM stock_reservations WHERE reservation_code = $1', [reservationCode]);
    }

    const creator = (input.created_by || 'Admin').trim().slice(0, 100) || 'Admin';
    const actorUserId = input.user_id || null;

    // 1. Insert reservation header (dengan site_id)
    await client.query(
      `INSERT INTO stock_reservations (
        id, reservation_code, site_id, invoice_no, customer_name, customer_phone, customer_address,
        status, pickup_deadline, notes, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', $8, $9, $10)`,
      [
        reservationId,
        reservationCode,
        targetSite.id,
        input.invoice_no?.trim() || null,
        input.customer_name.trim(),
        input.customer_phone?.trim() || null,
        input.customer_address?.trim() || null,
        new Date(input.pickup_deadline),
        input.notes?.trim() || null,
        creator
      ]
    );

    // 2. Process and validate each item terhadap saldo lokasi targetSite
    for (const item of input.items) {
      if (!item.variant_id || !item.unit_name) {
        throw new Error('Setiap item reservasi wajib memiliki variant_id dan unit_name');
      }

      const qtyOrdered = Number(item.qty_ordered_unit);
      if (isNaN(qtyOrdered) || qtyOrdered <= 0) {
        throw new Error(`Jumlah pesanan untuk ${item.unit_name} harus lebih besar dari 0`);
      }

      const convFactor = Number(item.conversion_factor) > 0 ? Number(item.conversion_factor) : 1;
      const qtyReservedBase = roundStockQty(
        item.qty_reserved_base !== undefined && Number(item.qty_reserved_base) > 0
          ? Number(item.qty_reserved_base)
          : qtyOrdered * convFactor
      );

      let lockedInfo;
      try {
        lockedInfo = await SiteStockService.lockVariantAndGetSiteStock(
          client,
          item.variant_id,
          targetSite.id
        );
      } catch (err) {
        if (err instanceof AppHttpError && err.code === 'VARIANT_NOT_FOUND') {
          throw new Error(`Varian produk dengan ID ${item.variant_id} tidak ditemukan.`);
        }
        throw err;
      }

      const { variant, siteStock } = lockedInfo;
      const productId = item.product_id || variant.product_id;
      const currentStock = siteStock.current_stock;
      const currentReserved = roundStockQty(
        siteStock.reserved_stock + siteStock.soft_hold_stock
      );
      const availableStock = siteStock.available_stock;

      if (siteStock.is_stock_verified && availableStock < qtyReservedBase) {
        throw new Error(
          `Stok di ${targetSite.name} tidak mencukupi untuk "${variant.product_name} - ${variant.variant_name}". Stok tersedia: ${availableStock}, dibutuhkan: ${qtyReservedBase} (Stok fisik: ${currentStock}, Ditahan sebelumnya: ${currentReserved})`
        );
      }

      // Insert reservation item
      const itemId = generateUUIDv7();
      await client.query(
        `INSERT INTO stock_reservation_items (
          id, reservation_id, product_id, variant_id, unit_name, conversion_factor,
          qty_ordered_unit, qty_reserved_base, qty_picked_up_base
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0)`,
        [
          itemId,
          reservationId,
          productId,
          item.variant_id,
          item.unit_name,
          convFactor,
          qtyOrdered,
          qtyReservedBase
        ]
      );

      // Tambah reserved_stock pada lokasi targetSite + sinkronkan agregat product_variants + log RESERVATION_HOLD
      await SiteStockService.mutateSiteStock(client, {
        variantId: item.variant_id,
        targetSite,
        reservedDelta: qtyReservedBase,
        allowNegativeIfUnverified: true,
        movement: {
          movementType: 'RESERVATION_HOLD',
          quantityChangeOverride: 0,
          referenceNo: reservationCode,
          notes: `Penahanan stok reservasi ${reservationCode} di ${targetSite.name} untuk ${input.customer_name} (${qtyOrdered} ${item.unit_name} = ${qtyReservedBase} unit dasar)`,
          createdBy: creator,
          userId: actorUserId,
        },
      });
    }

    return await this.getReservationById(reservationId, client);
  }

  /**
   * Create a new reservation with hold on variant stocks
   */
  static async createReservation(input: CreateReservationDto) {
    this.validateCreateReservationInput(input);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const created = await this.createReservationWithClient(client, input);
      await client.query('COMMIT');
      return created;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Get list of reservations with filtering, search, alert calculation, and pagination
   */
  static async getReservations(filters?: ReservationFilterOptions) {
    await ReservationCouponService.releaseExpiredCoupons();

    const params: any[] = [];
    const conditions: string[] = [];

    if (filters?.status && filters.status !== 'ALL') {
      const upperStatus = filters.status.toUpperCase();
      if (upperStatus.includes(',')) {
        const parts = upperStatus
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (parts.length > 0) {
          params.push(parts);
          conditions.push(`r.status = ANY($${params.length}::text[])`);
        }
      } else {
        params.push(upperStatus);
        conditions.push(`r.status = $${params.length}`);
      }
    }

    if (filters?.dateFrom && filters.dateFrom.trim()) {
      const raw = filters.dateFrom.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(`r.created_at >= $${params.length}::timestamptz`);
      }
    }

    if (filters?.dateTo && filters.dateTo.trim()) {
      const raw = filters.dateTo.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59.999`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(`r.created_at <= $${params.length}::timestamptz`);
      }
    }

    if (filters?.siteId && filters.siteId.trim() && filters.siteId.toUpperCase() !== 'ALL') {
      const trimmedSite = filters.siteId.trim();
      params.push(trimmedSite);
      if (isValidUuid(trimmedSite)) {
        conditions.push(`r.site_id = $${params.length}`);
      } else {
        conditions.push(`UPPER(BTRIM(st.code)) = UPPER(BTRIM($${params.length}))`);
      }
    }

    if (filters?.search && filters.search.trim()) {
      params.push(`%${filters.search.trim().toLowerCase()}%`);
      const pIdx = params.length;
      conditions.push(`(
        LOWER(r.customer_name) LIKE $${pIdx} OR
        LOWER(COALESCE(r.customer_phone, '')) LIKE $${pIdx} OR
        LOWER(r.reservation_code) LIKE $${pIdx} OR
        LOWER(COALESCE(r.invoice_no, '')) LIKE $${pIdx} OR
        EXISTS (
          SELECT 1
          FROM reservation_pickup_coupons rpc_s
          WHERE rpc_s.reservation_id = r.id
            AND LOWER(rpc_s.coupon_code) LIKE $${pIdx}
        )
      )`);
    }

    if (filters?.deadlineStatus && filters.deadlineStatus !== 'all') {
      if (filters.deadlineStatus === 'overdue') {
        conditions.push(`r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline < CURRENT_TIMESTAMP`);
      } else if (filters.deadlineStatus === 'due_soon') {
        conditions.push(`r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline >= CURRENT_TIMESTAMP AND r.pickup_deadline <= CURRENT_TIMESTAMP + INTERVAL '2 days'`);
      } else if (filters.deadlineStatus === 'on_track') {
        conditions.push(`r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline > CURRENT_TIMESTAMP + INTERVAL '2 days'`);
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = filters?.limit && filters.limit > 0 ? filters.limit : 50;
    const offset = filters?.offset && filters.offset >= 0 ? filters.offset : 0;

    params.push(limit);
    const limitIdx = params.length;
    params.push(offset);
    const offsetIdx = params.length;

    const sql = `
      SELECT 
        r.*,
        st.code as site_code,
        st.name as site_name,
        st.site_type as site_type,
        CASE
          WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline < CURRENT_TIMESTAMP THEN TRUE
          ELSE FALSE
        END as is_overdue,
        CASE
          WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline >= CURRENT_TIMESTAMP AND r.pickup_deadline <= CURRENT_TIMESTAMP + INTERVAL '2 days' THEN TRUE
          ELSE FALSE
        END as is_due_soon,
        CASE
          WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline < CURRENT_TIMESTAMP
            THEN CEIL(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - r.pickup_deadline)) / 86400)::int
          ELSE 0
        END as days_overdue,
        CASE
          WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline >= CURRENT_TIMESTAMP
            THEN CEIL(EXTRACT(EPOCH FROM (r.pickup_deadline - CURRENT_TIMESTAMP)) / 86400)::int
          ELSE 0
        END as days_remaining,
        (
          SELECT COUNT(*)::int FROM stock_reservation_items sri WHERE sri.reservation_id = r.id
        ) as total_items_count,
        (
          SELECT COALESCE(SUM(sri.qty_reserved_base), 0)::numeric FROM stock_reservation_items sri WHERE sri.reservation_id = r.id
        ) as total_reserved_base,
        (
          SELECT COALESCE(SUM(sri.qty_picked_up_base), 0)::numeric FROM stock_reservation_items sri WHERE sri.reservation_id = r.id
        ) as total_picked_up_base,
        (
          SELECT json_agg(
            json_build_object(
              'id', sri.id,
              'reservation_id', sri.reservation_id,
              'product_id', sri.product_id,
              'product_name', p.name,
              'variant_id', sri.variant_id,
              'variant_name', pv.variant_name,
              'sku', pv.sku,
              'unit_name', sri.unit_name,
              'base_unit_name', (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = true LIMIT 1),
              'conversion_factor', sri.conversion_factor,
              'qty_ordered_unit', sri.qty_ordered_unit,
              'qty_reserved_base', sri.qty_reserved_base,
              'qty_picked_up_base', sri.qty_picked_up_base,
              'remaining_base', (sri.qty_reserved_base - sri.qty_picked_up_base),
              'qty_remaining_base', (sri.qty_reserved_base - sri.qty_picked_up_base),
              'qty_active_coupons_base', COALESCE((
                SELECT SUM(rpci.qty_coupon_base)
                FROM reservation_pickup_coupon_items rpci
                JOIN reservation_pickup_coupons rpc ON rpc.id = rpci.coupon_id
                WHERE rpci.reservation_item_id = sri.id
                  AND rpc.status = 'PENDING_PICKUP'
              ), 0),
              'available_for_coupon_base', GREATEST(0, (sri.qty_reserved_base - sri.qty_picked_up_base) - COALESCE((
                SELECT SUM(rpci.qty_coupon_base)
                FROM reservation_pickup_coupon_items rpci
                JOIN reservation_pickup_coupons rpc ON rpc.id = rpci.coupon_id
                WHERE rpci.reservation_item_id = sri.id
                  AND rpc.status = 'PENDING_PICKUP'
              ), 0))
            ) ORDER BY sri.id ASC
          )
          FROM stock_reservation_items sri
          JOIN products p ON sri.product_id = p.id
          JOIN product_variants pv ON sri.variant_id = pv.id
          WHERE sri.reservation_id = r.id
        ) as items,
        (
          SELECT json_agg(
            json_build_object(
              'id', srp.id,
              'reservation_id', srp.reservation_id,
              'receiver_name', srp.receiver_name,
              'vehicle_plate', srp.vehicle_plate,
              'notes', srp.notes,
              'handed_by', srp.handed_by,
              'user_id', srp.user_id,
              'handed_by_username', u.username,
              'photo_url', srp.photo_url,
              'signature_url', srp.signature_url,
              'items', srp.items,
              'picked_up_at', srp.picked_up_at
            ) ORDER BY srp.picked_up_at DESC
          )
          FROM stock_reservation_pickups srp
          LEFT JOIN users u ON srp.user_id = u.id
          WHERE srp.reservation_id = r.id
        ) as pickups
      FROM stock_reservations r
      LEFT JOIN storage_sites st ON st.id = r.site_id
      ${whereClause}
      ORDER BY 
        CASE 
          WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline < CURRENT_TIMESTAMP THEN 1
          WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline <= CURRENT_TIMESTAMP + INTERVAL '2 days' THEN 2
          WHEN r.status IN ('PENDING', 'PARTIAL') THEN 3
          ELSE 4
        END ASC,
        r.pickup_deadline ASC,
        r.created_at DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `;

    const countSql = `
      SELECT COUNT(*)::int as total 
      FROM stock_reservations r
      LEFT JOIN storage_sites st ON st.id = r.site_id
      ${whereClause}
    `;

    const [rowsRes, countRes] = await Promise.all([
      query(sql, params),
      query(countSql, params.slice(0, params.length - 2))
    ]);

    const decoratedRows = rowsRes.rows.map((row) => this.decorateReservationMediaUrls(row));

    return {
      total: countRes.rows[0]?.total || 0,
      items: decoratedRows,
      reservations: decoratedRows
    };
  }

  private static async queryReservationSingle(
    whereSql: string,
    paramValue: string,
    db: Pool | PoolClient = pool
  ) {
    const sql = `
      SELECT 
        r.*,
        st.code as site_code,
        st.name as site_name,
        st.site_type as site_type,
        (
          SELECT COUNT(*)::int
          FROM reservation_pickup_coupons rpc
          WHERE rpc.reservation_id = r.id AND rpc.status = 'PENDING_PICKUP'
        ) as active_coupons_count,
        (
          SELECT COALESCE(SUM(rpci.qty_coupon_base), 0)::numeric
          FROM reservation_pickup_coupon_items rpci
          JOIN reservation_pickup_coupons rpc ON rpc.id = rpci.coupon_id
          WHERE rpc.reservation_id = r.id AND rpc.status = 'PENDING_PICKUP'
        ) as total_active_coupons_base,
        CASE
          WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline < CURRENT_TIMESTAMP THEN TRUE
          ELSE FALSE
        END as is_overdue,
        CASE
          WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline >= CURRENT_TIMESTAMP AND r.pickup_deadline <= CURRENT_TIMESTAMP + INTERVAL '2 days' THEN TRUE
          ELSE FALSE
        END as is_due_soon,
        CASE
          WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline < CURRENT_TIMESTAMP
            THEN CEIL(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - r.pickup_deadline)) / 86400)::int
          ELSE 0
        END as days_overdue,
        CASE
          WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline >= CURRENT_TIMESTAMP
            THEN CEIL(EXTRACT(EPOCH FROM (r.pickup_deadline - CURRENT_TIMESTAMP)) / 86400)::int
          ELSE 0
        END as days_remaining,
        (
          SELECT json_agg(
            json_build_object(
              'id', sri.id,
              'reservation_id', sri.reservation_id,
              'product_id', sri.product_id,
              'product_name', p.name,
              'variant_id', sri.variant_id,
              'variant_name', pv.variant_name,
              'sku', pv.sku,
              'barcode', pv.barcode,
              'current_stock', pv.current_stock,
              'reserved_stock', pv.reserved_stock,
              'available_stock', (pv.current_stock - COALESCE(pv.reserved_stock, 0)),
              'unit_name', sri.unit_name,
              'base_unit_name', (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = true LIMIT 1),
              'conversion_factor', sri.conversion_factor,
              'qty_ordered_unit', sri.qty_ordered_unit,
              'qty_reserved_base', sri.qty_reserved_base,
              'qty_picked_up_base', sri.qty_picked_up_base,
              'remaining_base', (sri.qty_reserved_base - sri.qty_picked_up_base),
              'qty_remaining_base', (sri.qty_reserved_base - sri.qty_picked_up_base),
              'qty_active_coupons_base', COALESCE((
                SELECT SUM(rpci.qty_coupon_base)
                FROM reservation_pickup_coupon_items rpci
                JOIN reservation_pickup_coupons rpc ON rpc.id = rpci.coupon_id
                WHERE rpci.reservation_item_id = sri.id
                  AND rpc.status = 'PENDING_PICKUP'
              ), 0),
              'available_for_coupon_base', GREATEST(0, (sri.qty_reserved_base - sri.qty_picked_up_base) - COALESCE((
                SELECT SUM(rpci.qty_coupon_base)
                FROM reservation_pickup_coupon_items rpci
                JOIN reservation_pickup_coupons rpc ON rpc.id = rpci.coupon_id
                WHERE rpci.reservation_item_id = sri.id
                  AND rpc.status = 'PENDING_PICKUP'
              ), 0))
            ) ORDER BY sri.id ASC
          )
          FROM stock_reservation_items sri
          JOIN products p ON sri.product_id = p.id
          JOIN product_variants pv ON sri.variant_id = pv.id
          WHERE sri.reservation_id = r.id
        ) as items,
        (
          SELECT json_agg(
            json_build_object(
              'id', rpc.id,
              'coupon_code', rpc.coupon_code,
              'reservation_id', rpc.reservation_id,
              'site_id', rpc.site_id,
              'status', rpc.status,
              'receiver_name', rpc.receiver_name,
              'vehicle_plate', rpc.vehicle_plate,
              'notes', rpc.notes,
              'expires_at', rpc.expires_at,
              'issued_by_name', rpc.issued_by_name,
              'handed_by_name', rpc.handed_by_name,
              'picked_up_at', rpc.picked_up_at,
              'cancelled_at', rpc.cancelled_at,
              'cancel_reason', rpc.cancel_reason,
              'expired_at', rpc.expired_at,
              'created_at', rpc.created_at,
              'total_qty_coupon_base', (
                SELECT COALESCE(SUM(rpci.qty_coupon_base), 0)::float8
                FROM reservation_pickup_coupon_items rpci
                WHERE rpci.coupon_id = rpc.id
              ),
              'total_qty_actual_loaded_base', (
                SELECT SUM(rpci.qty_actual_loaded_base)::float8
                FROM reservation_pickup_coupon_items rpci
                WHERE rpci.coupon_id = rpc.id
              ),
              'items', (
                SELECT json_agg(
                  json_build_object(
                    'id', rpci.id,
                    'coupon_id', rpci.coupon_id,
                    'reservation_item_id', rpci.reservation_item_id,
                    'product_id', rpci.product_id,
                    'product_name', p2.name,
                    'variant_id', rpci.variant_id,
                    'variant_name', pv2.variant_name,
                    'unit_name', rpci.unit_name,
                    'qty_coupon_base', rpci.qty_coupon_base::float8,
                    'qty_actual_loaded_base', rpci.qty_actual_loaded_base::float8
                  ) ORDER BY rpci.created_at ASC, rpci.id ASC
                )
                FROM reservation_pickup_coupon_items rpci
                JOIN products p2 ON p2.id = rpci.product_id
                JOIN product_variants pv2 ON pv2.id = rpci.variant_id
                WHERE rpci.coupon_id = rpc.id
              )
            ) ORDER BY rpc.created_at DESC
          )
          FROM reservation_pickup_coupons rpc
          WHERE rpc.reservation_id = r.id
        ) as coupons,
        (
          SELECT json_agg(
            json_build_object(
              'id', srp.id,
              'reservation_id', srp.reservation_id,
              'receiver_name', srp.receiver_name,
              'vehicle_plate', srp.vehicle_plate,
              'notes', srp.notes,
              'handed_by', srp.handed_by,
              'user_id', srp.user_id,
              'handed_by_username', u.username,
              'photo_url', srp.photo_url,
              'signature_url', srp.signature_url,
              'items', srp.items,
              'picked_up_at', srp.picked_up_at
            ) ORDER BY srp.picked_up_at DESC
          )
          FROM stock_reservation_pickups srp
          LEFT JOIN users u ON srp.user_id = u.id
          WHERE srp.reservation_id = r.id
        ) as pickups
      FROM stock_reservations r
      LEFT JOIN storage_sites st ON st.id = r.site_id
      WHERE ${whereSql}
    `;

    const res = await db.query(sql, [paramValue]);
    return this.decorateReservationMediaUrls(res.rows[0] || null);
  }

  /**
   * Get single reservation by ID with items, products, variants, and pickup history
   */
  static async getReservationById(id: string, db: Pool | PoolClient = pool) {
    const trimmedId = typeof id === 'string' ? id.trim() : '';
    if (!isValidUuid(trimmedId)) {
      throw new AppHttpError(
        400,
        'Format ID reservasi tidak valid. Gunakan UUID yang valid atau endpoint /api/reservations/by-code/:code untuk kode TTP-....',
        'INVALID_RESERVATION_ID'
      );
    }
    if (db === pool) {
      await ReservationCouponService.releaseExpiredCoupons();
    }
    return this.queryReservationSingle('r.id = $1', trimmedId, db);
  }

  /**
   * Lookup instan tiket reservasi berdasarkan kode TTP-YYYYMMDD-XXXX (bangunjaya://r/:code)
   */
  static async getReservationByCode(rawCode: string) {
    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    if (!code) {
      throw new AppHttpError(400, 'Kode reservasi wajib diisi.', 'INVALID_RESERVATION_CODE');
    }
    await ReservationCouponService.releaseExpiredCoupons();
    return this.queryReservationSingle(
      'UPPER(BTRIM(r.reservation_code)) = UPPER(BTRIM($1))',
      code
    );
  }

  /**
   * Pickup partial or full items from reservation (mendukung idempotency_key transaksional)
   */
  static async pickupReservation(id: string, input: PickupReservationDto) {
    const trimmedId = typeof id === 'string' ? id.trim() : '';
    if (!isValidUuid(trimmedId)) {
      throw new AppHttpError(400, 'Format ID reservasi tidak valid.', 'INVALID_RESERVATION_ID');
    }
    if (!input.receiver_name || !input.receiver_name.trim()) {
      throw new Error('Nama penerima / pengambil barang wajib diisi');
    }
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new Error('Daftar barang yang diambil tidak boleh kosong');
    }

    const idempotencyKey = validateOptionalIdempotencyKey(input.idempotency_key);
    const idempotencyUserId = input.user_id || null;
    const idempotencyScope = 'POST:/reservations/pickup';
    const normalizedHashItems = [...input.items]
      .map((it) => ({
        item_id: String(it?.item_id ?? ''),
        qty: roundStockQty(
          Number(it?.qty_picked_up_base ?? it?.qty_picked_up ?? it?.qty_pickup ?? 0)
        ),
      }))
      .sort((a, b) => a.item_id.localeCompare(b.item_id));

    const canonicalPhotoPath = await MediaService.resolveOptionalInternalMediaPath(
      input.photo_url,
      ['PICKUP_PHOTO']
    );
    const canonicalSignaturePath = await MediaService.resolveOptionalInternalMediaPath(
      input.signature_url,
      ['PICKUP_SIGNATURE']
    );

    const requestHash =
      idempotencyKey && idempotencyUserId
        ? computeRequestHash({
            reservation_id: trimmedId,
            receiver_name: input.receiver_name.trim(),
            vehicle_plate: input.vehicle_plate?.trim() || null,
            notes: input.notes?.trim() || null,
            photo_url: canonicalPhotoPath,
            signature_url: canonicalSignaturePath,
            items: normalizedHashItems,
          })
        : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 0. Idempotency check transaksional dengan pg_advisory_xact_lock
      if (idempotencyKey && idempotencyUserId && requestHash) {
        const idemCheck = await acquireAndCheckIdempotency<any>(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
        });
        if (idemCheck.hit && idemCheck.responseBody) {
          await client.query('COMMIT');
          const replayedBody = this.decorateReservationMediaUrls({ ...idemCheck.responseBody });
          Object.defineProperty(replayedBody, '_idempotent_replayed', {
            value: true,
            enumerable: false,
          });
          return replayedBody;
        }
      }

      // 1. Lock and check reservation
      const resQuery = await client.query(
        'SELECT * FROM stock_reservations WHERE id = $1 FOR UPDATE',
        [trimmedId]
      );

      if (resQuery.rows.length === 0) {
        throw new Error('Data reservasi tidak ditemukan');
      }

      const reservation = resQuery.rows[0];
      if (reservation.status === 'COMPLETED' || reservation.status === 'CLOSED_PARTIAL') {
        throw new Error(
          `Reservasi ini sudah ${reservation.status === 'CLOSED_PARTIAL' ? 'diselesaikan sebagian' : 'selesai diambil sepenuhnya'}`
        );
      }
      if (reservation.status === 'CANCELLED') {
        throw new Error('Reservasi ini telah dibatalkan dan tidak dapat diambil');
      }

      // Sweep kupon kadaluarsa milik reservasi ini agar kunci saldo akurat
      await client.query(
        `UPDATE reservation_pickup_coupons
         SET status = 'EXPIRED',
             expired_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE reservation_id = $1
           AND status = 'PENDING_PICKUP'
           AND expires_at <= CURRENT_TIMESTAMP`,
        [trimmedId]
      );

      // 2. Fetch reservation items + saldo terkunci kupon aktif
      const itemsRes = await client.query(
        `SELECT sri.*, p.name as product_name, pv.variant_name, pv.sku,
                (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = true LIMIT 1) as base_unit_name,
                COALESCE(active.active_qty, 0)::numeric as active_coupon_qty
         FROM stock_reservation_items sri
         JOIN products p ON sri.product_id = p.id
         JOIN product_variants pv ON sri.variant_id = pv.id
         LEFT JOIN (
           SELECT rpci.reservation_item_id, SUM(rpci.qty_coupon_base) as active_qty
           FROM reservation_pickup_coupon_items rpci
           JOIN reservation_pickup_coupons rpc ON rpc.id = rpci.coupon_id
           WHERE rpc.reservation_id = $1
             AND rpc.status = 'PENDING_PICKUP'
           GROUP BY rpci.reservation_item_id
         ) active ON active.reservation_item_id = sri.id
         WHERE sri.reservation_id = $1`,
        [id]
      );

      const itemsMap = new Map<string, any>();
      for (const row of itemsRes.rows) {
        itemsMap.set(row.id, row);
      }

      const targetSite = await SiteStockService.resolveTargetSite(client, reservation.site_id, {
        allowInactive: true,
      });

      const handedBy = (input.handed_by || 'Admin').trim().slice(0, 100) || 'Admin';
      const actorUserId = input.user_id || null;
      const pickupDetails: any[] = [];
      const seenItemIds = new Set<string>();

      // 3. Process each item pickup pada lokasi reservasi
      for (const pItem of input.items) {
        if (seenItemIds.has(pItem.item_id)) {
          throw new Error(`Item reservasi ${pItem.item_id} terduplikasi dalam satu permintaan pengambilan`);
        }
        seenItemIds.add(pItem.item_id);

        const itemRow = itemsMap.get(pItem.item_id);
        if (!itemRow) {
          throw new Error(`Item reservasi dengan ID ${pItem.item_id} tidak valid untuk reservasi ini`);
        }

        const rawPickupQty = Number(pItem.qty_picked_up_base ?? pItem.qty_picked_up ?? pItem.qty_pickup ?? 0);
        if (!Number.isFinite(rawPickupQty) || rawPickupQty <= 0) {
          throw new Error(`Jumlah pengambilan untuk "${itemRow.product_name} - ${itemRow.variant_name}" harus lebih besar dari 0`);
        }
        const pickupQtyBase = roundStockQty(rawPickupQty);

        const remainingBase = roundStockQty(Number(itemRow.qty_reserved_base) - Number(itemRow.qty_picked_up_base));
        const activeCouponQty = roundStockQty(Number(itemRow.active_coupon_qty || 0));
        const availableWithoutCoupon = roundStockQty(remainingBase - activeCouponQty);
        if (pickupQtyBase > remainingBase) {
          throw new Error(
            `Jumlah pengambilan (${pickupQtyBase}) melebihi sisa barang yang ditahan (${remainingBase}) untuk "${itemRow.product_name} - ${itemRow.variant_name}"`
          );
        }
        if (pickupQtyBase > availableWithoutCoupon) {
          throw new AppHttpError(
            409,
            `Jumlah pengambilan langsung (${pickupQtyBase}) melebihi sisa saldo bebas (${availableWithoutCoupon}) untuk "${itemRow.product_name} - ${itemRow.variant_name}". Sebanyak ${activeCouponQty} unit sedang terkunci kupon KPT-... aktif.`,
            'RESERVATION_LOCKED_BY_COUPONS'
          );
        }

        const { siteStock } = await SiteStockService.lockVariantAndGetSiteStock(
          client,
          itemRow.variant_id,
          targetSite.id
        );
        const currentStock = siteStock.current_stock;

        if (siteStock.is_stock_verified && currentStock < pickupQtyBase) {
          throw new Error(
            `Stok fisik di ${targetSite.name} (${currentStock}) tidak cukup untuk pengambilan ${pickupQtyBase} unit "${itemRow.product_name} - ${itemRow.variant_name}"`
          );
        }

        // Update reservation item picked up base
        await client.query(
          `UPDATE stock_reservation_items
           SET qty_picked_up_base = qty_picked_up_base + $1
           WHERE id = $2`,
          [pickupQtyBase, pItem.item_id]
        );

        // Kurangi current_stock & reserved_stock di lokasi reservasi + sinkronkan agregat + log RESERVATION_PICKUP
        await SiteStockService.mutateSiteStock(client, {
          variantId: itemRow.variant_id,
          targetSite,
          allowInactiveSite: true,
          currentDelta: -pickupQtyBase,
          reservedDelta: -pickupQtyBase,
          skipReservedFloorCheck: true,
          allowNegativeIfUnverified: true,
          movement: {
            movementType: 'RESERVATION_PICKUP',
            referenceNo: reservation.reservation_code,
            notes: `Pengambilan barang reservasi ${reservation.reservation_code} di ${targetSite.name} oleh ${input.receiver_name} (${pickupQtyBase} unit dasar). Kendaraan: ${input.vehicle_plate || '-'}`,
            createdBy: handedBy,
            userId: actorUserId,
          },
        });

        pickupDetails.push({
          item_id: itemRow.id,
          product_id: itemRow.product_id,
          product_name: itemRow.product_name,
          variant_id: itemRow.variant_id,
          variant_name: itemRow.variant_name,
          unit_name: itemRow.unit_name,
          base_unit_name: itemRow.base_unit_name || itemRow.unit_name,
          qty_picked_up_base: pickupQtyBase,
          remaining_base_after: roundStockQty(remainingBase - pickupQtyBase)
        });
      }

      // 4. Record stock_reservation_pickups (photo_url & signature_url bersifat opsional)
      const pickupLogId = generateUUIDv7();
      await client.query(
        `INSERT INTO stock_reservation_pickups (
          id, reservation_id, receiver_name, vehicle_plate, notes, handed_by, user_id, photo_url, signature_url, items, picked_up_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CURRENT_TIMESTAMP)`,
        [
          pickupLogId,
          id,
          input.receiver_name.trim(),
          input.vehicle_plate?.trim() || null,
          input.notes?.trim() || null,
          handedBy,
          actorUserId,
          canonicalPhotoPath,
          canonicalSignaturePath,
          JSON.stringify(pickupDetails)
        ]
      );

      // 5. Check if all items are fully picked up
      const checkRes = await client.query(
        `SELECT bool_and(qty_picked_up_base >= qty_reserved_base) as all_completed
         FROM stock_reservation_items
         WHERE reservation_id = $1`,
        [id]
      );

      const isAllCompleted = checkRes.rows[0]?.all_completed === true;

      if (isAllCompleted) {
        await client.query(
          `UPDATE stock_reservations
           SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [trimmedId]
        );
      } else {
        await client.query(
          `UPDATE stock_reservations
           SET status = 'PARTIAL', updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [trimmedId]
        );
      }

      const updatedReservation = await this.getReservationById(trimmedId, client);

      if (idempotencyKey && idempotencyUserId && requestHash && updatedReservation) {
        await saveIdempotencyResult(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
          statusCode: 200,
          responseBody: updatedReservation,
        });
      }

      await client.query('COMMIT');
      return updatedReservation;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Extend pickup deadline and optionally append notes
   */
  static async extendDeadline(id: string, newDeadline: string | Date, notes?: string) {
    if (!newDeadline) {
      throw new Error('Batas waktu baru wajib diisi');
    }

    const resCheck = await query('SELECT status FROM stock_reservations WHERE id = $1', [id]);
    if (resCheck.rows.length === 0) {
      throw new Error('Data reservasi tidak ditemukan');
    }
    const currentStatus = resCheck.rows[0].status;
    if (currentStatus === 'COMPLETED' || currentStatus === 'CLOSED_PARTIAL' || currentStatus === 'CANCELLED') {
      throw new Error(`Tidak dapat memperpanjang deadline reservasi yang berstatus ${currentStatus}`);
    }

    const cleanNotes = notes?.trim() || null;
    let sql: string;
    let params: any[];

    if (cleanNotes) {
      sql = `
        UPDATE stock_reservations
        SET 
          pickup_deadline = $1,
          notes = CASE 
            WHEN notes IS NOT NULL AND TRIM(notes) <> '' 
              THEN notes || E'\n' || $2 
            ELSE $2 
          END,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $3
        RETURNING *
      `;
      params = [new Date(newDeadline), `[Perpanjangan Deadline] ${cleanNotes}`, id];
    } else {
      sql = `
        UPDATE stock_reservations
        SET pickup_deadline = $1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
        RETURNING *
      `;
      params = [new Date(newDeadline), id];
    }

    await query(sql, params);
    return await this.getReservationById(id);
  }

  /**
   * Cancel reservation: release uncollected reserved_stock back to available pool
   */
  static async cancelReservation(id: string, cancelReason: string, cancelledBy?: string, userId?: string | null) {
    if (!cancelReason || !cancelReason.trim()) {
      throw new Error('Alasan pembatalan reservasi wajib diisi');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const resQuery = await client.query(
        'SELECT * FROM stock_reservations WHERE id = $1 FOR UPDATE',
        [id]
      );

      if (resQuery.rows.length === 0) {
        throw new Error('Data reservasi tidak ditemukan');
      }

      const reservation = resQuery.rows[0];
      if (reservation.status === 'CANCELLED') {
        throw new Error('Reservasi ini sudah dibatalkan sebelumnya');
      }
      if (reservation.status === 'COMPLETED' || reservation.status === 'CLOSED_PARTIAL') {
        throw new Error(
          `Reservasi yang sudah ${reservation.status === 'CLOSED_PARTIAL' ? 'diselesaikan sebagian' : 'selesai'} tidak dapat dibatalkan`
        );
      }

      const creator = (cancelledBy || 'Admin').trim().slice(0, 100) || 'Admin';
      const actorUserId = userId || null;

      const cancelTargetSite = await SiteStockService.resolveTargetSite(
        client,
        reservation.site_id,
        { allowInactive: true }
      );

      // 1. Fetch items to release uncollected reserved stock
      const itemsRes = await client.query(
        `SELECT sri.*, pv.current_stock, pv.reserved_stock, p.name as product_name, pv.variant_name
         FROM stock_reservation_items sri
         JOIN products p ON sri.product_id = p.id
         JOIN product_variants pv ON sri.variant_id = pv.id
         WHERE sri.reservation_id = $1`,
        [id]
      );

      for (const item of itemsRes.rows) {
        const uncollectedBase = roundStockQty(Number(item.qty_reserved_base) - Number(item.qty_picked_up_base));
        if (uncollectedBase > 0) {
          await SiteStockService.mutateSiteStock(client, {
            variantId: item.variant_id,
            targetSite: cancelTargetSite,
            allowInactiveSite: true,
            reservedDelta: -uncollectedBase,
            skipReservedFloorCheck: true,
            allowNegativeIfUnverified: true,
            movement: {
              movementType: 'RESERVATION_RELEASE',
              quantityChangeOverride: 0,
              referenceNo: reservation.reservation_code,
              notes: `Pelepasan stok reservasi ${reservation.reservation_code} di ${cancelTargetSite.name} (${uncollectedBase} unit dasar) karena pembatalan: ${cancelReason.trim()}`,
              createdBy: creator,
              userId: actorUserId,
            },
          });
        }
      }

      // 1b. Batalkan kupon KPT-... yang masih PENDING_PICKUP agar tidak menggantung
      await client.query(
        `UPDATE reservation_pickup_coupons
         SET status = 'CANCELLED',
             cancel_reason = $2,
             cancelled_by = $3,
             cancelled_by_name = $4,
             cancelled_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE reservation_id = $1
           AND status = 'PENDING_PICKUP'`,
        [id, `Reservasi induk dibatalkan: ${cancelReason.trim()}`, actorUserId, creator]
      );

      // 2. Update reservation status to CANCELLED
      await client.query(
        `UPDATE stock_reservations
         SET 
           status = 'CANCELLED',
           cancelled_at = CURRENT_TIMESTAMP,
           cancel_reason = $1,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $2`,
        [cancelReason.trim(), id]
      );

      await client.query('COMMIT');
      return await this.getReservationById(id);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Selesai Sebagian (CLOSED_PARTIAL) & Pelepasan Sisa Stok Reservasi
   */
  static async closePartialReservation(
    id: string,
    input: ClosePartialReservationDto
  ) {
    const allowedSettlements = ['REFUND', 'EXCHANGE', 'DEPOSIT', 'OTHER'];
    if (!input.settlement_type || !allowedSettlements.includes(input.settlement_type)) {
      throw new Error('Tipe penyelesaian (settlement_type) harus salah satu dari: REFUND, EXCHANGE, DEPOSIT, OTHER');
    }
    if (!input.reason || !input.reason.trim()) {
      throw new Error('Alasan penyelesaian sebagian (reason / settlement_notes) wajib diisi');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Transaction with FOR UPDATE lock on reservation
      const resQuery = await client.query(
        'SELECT * FROM stock_reservations WHERE id = $1 FOR UPDATE',
        [id]
      );

      if (resQuery.rows.length === 0) {
        throw new Error('Data reservasi tidak ditemukan');
      }

      const reservation = resQuery.rows[0];

      // 2. Validate status is in ('PARTIAL', 'PENDING')
      if (!['PARTIAL', 'PENDING'].includes(reservation.status)) {
        throw new Error(
          `Reservasi dengan status ${reservation.status} tidak dapat diselesaikan sebagian (hanya berlaku untuk status PENDING atau PARTIAL)`
        );
      }

      const closer = (input.closed_by || 'Admin').trim().slice(0, 100) || 'Admin';
      const actorUserId = input.user_id || null;

      const closeTargetSite = await SiteStockService.resolveTargetSite(
        client,
        reservation.site_id,
        { allowInactive: true }
      );

      // 3. For each item where uncollectedBase = (qty_reserved_base - qty_picked_up_base) > 0
      const itemsRes = await client.query(
        `SELECT sri.*, pv.current_stock, pv.reserved_stock, p.name as product_name, pv.variant_name
         FROM stock_reservation_items sri
         JOIN products p ON sri.product_id = p.id
         JOIN product_variants pv ON sri.variant_id = pv.id
         WHERE sri.reservation_id = $1`,
        [id]
      );

      for (const item of itemsRes.rows) {
        const uncollectedBase = roundStockQty(Number(item.qty_reserved_base) - Number(item.qty_picked_up_base));
        if (uncollectedBase > 0) {
          await SiteStockService.mutateSiteStock(client, {
            variantId: item.variant_id,
            targetSite: closeTargetSite,
            allowInactiveSite: true,
            reservedDelta: -uncollectedBase,
            skipReservedFloorCheck: true,
            allowNegativeIfUnverified: true,
            movement: {
              movementType: 'RESERVATION_RELEASE',
              quantityChangeOverride: 0,
              referenceNo: reservation.reservation_code,
              notes: `Pelepasan sisa stok reservasi ${reservation.reservation_code} di ${closeTargetSite.name} (${uncollectedBase} unit dasar) [Selesai Sebagian - ${input.settlement_type}]: ${input.reason.trim()}`,
              createdBy: closer,
              userId: actorUserId,
            },
          });
        }
      }

      // 3b. Batalkan kupon KPT-... yang masih PENDING_PICKUP agar tidak menggantung
      await client.query(
        `UPDATE reservation_pickup_coupons
         SET status = 'CANCELLED',
             cancel_reason = $2,
             cancelled_by = $3,
             cancelled_by_name = $4,
             cancelled_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE reservation_id = $1
           AND status = 'PENDING_PICKUP'`,
        [id, `Reservasi diselesaikan sebagian (${input.settlement_type}): ${input.reason.trim()}`, actorUserId, closer]
      );

      // 4. Update stock_reservations set status = 'CLOSED_PARTIAL', settlement_type = $1, settlement_notes = $2, closed_at = CURRENT_TIMESTAMP, completed_at = CURRENT_TIMESTAMP
      await client.query(
        `UPDATE stock_reservations
         SET 
           status = 'CLOSED_PARTIAL',
           settlement_type = $1,
           settlement_notes = $2,
           closed_at = CURRENT_TIMESTAMP,
           completed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $3`,
        [input.settlement_type, input.reason.trim(), id]
      );

      await client.query('COMMIT');
      return await this.getReservationById(id);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Get overall alert statistics for badge indicators and dashboard
   */
  static async getAlertStats() {
    const sql = `
      SELECT 
        COUNT(DISTINCT CASE WHEN r.status IN ('PENDING', 'PARTIAL') THEN r.id END)::int as total_active,
        COUNT(DISTINCT CASE WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline < CURRENT_TIMESTAMP THEN r.id END)::int as overdue_count,
        COUNT(DISTINCT CASE WHEN r.status IN ('PENDING', 'PARTIAL') AND r.pickup_deadline >= CURRENT_TIMESTAMP AND r.pickup_deadline <= CURRENT_TIMESTAMP + INTERVAL '2 days' THEN r.id END)::int as due_soon_count,
        COALESCE(SUM(CASE WHEN r.status IN ('PENDING', 'PARTIAL') THEN (sri.qty_reserved_base - sri.qty_picked_up_base) ELSE 0 END), 0)::numeric as total_items_held
      FROM stock_reservations r
      LEFT JOIN stock_reservation_items sri ON r.id = sri.reservation_id
    `;

    const res = await query(sql);
    const row = res.rows[0];

    return {
      total_active: Number(row?.total_active || 0),
      overdue_count: Number(row?.overdue_count || 0),
      due_soon_count: Number(row?.due_soon_count || 0),
      total_items_held: Number(row?.total_items_held || 0)
    };
  }
}

import type { Pool, PoolClient } from 'pg';
import type {
  CompletePickupTicketRequest,
  ConfirmServiceOrderRequest,
  CreateServiceOrderItemInput,
  CreateServiceOrderRequest,
  HandoverPickupTicketRequest,
  ServiceOrder,
  ServiceOrderConfig,
  ServiceOrderFulfillmentMode,
  ServiceOrderItem,
  ServiceOrderListFilters,
  ServiceOrderListResponse,
  ServiceOrderReservationRef,
  ServiceOrderSummaryStats,
  UpdateServiceOrderRequest,
  WarehousePickupHandover,
  WarehousePickupHandoverItem,
  WarehousePickupTicket,
  WarehousePickupTicketItem,
  WarehousePickupTicketListFilters,
  WarehousePickupTicketListResponse,
  WarehousePickupTicketSiteSummary,
  WarehousePickupTicketStatus,
  WarehousePickupTicketSummary,
} from '@sahabat/shared/types';
import {
  DEFAULT_SERVICE_ORDER_CONFIG as DEFAULT_CONFIG_CONST,
  SERVICE_ORDER_FULFILLMENT_MODES,
  SERVICE_ORDER_STATUSES,
  WAREHOUSE_PICKUP_TICKET_STATUSES,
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
import { ReservationService } from './reservationService.js';
import { ResolvedTargetSite, SiteStockService } from './siteStockService.js';

export interface ServiceOrderActor {
  userId: string | null;
  fullName: string;
}

export type PickupTicketListFilters = WarehousePickupTicketListFilters;

interface ResolvedOrderItemSpec {
  variant_id: string;
  product_id: string;
  product_name: string;
  variant_name: string;
  sku: string | null;
  base_unit: string;
  targetSite: ResolvedTargetSite;
  unit_name: string;
  conversion_factor: number;
  qty_unit: number;
  qty_base: number;
  notes: string | null;
}

const SERVICE_ORDER_CONFIG_KEY = 'service_order_config';
const MIN_SOFT_HOLD_TTL_MINUTES = 1;
const MAX_SOFT_HOLD_TTL_MINUTES = 10080; // 7 hari

function clampSoftHoldMinutes(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < MIN_SOFT_HOLD_TTL_MINUTES) {
    return DEFAULT_CONFIG_CONST.soft_hold_ttl_minutes;
  }
  return Math.min(Math.round(num), MAX_SOFT_HOLD_TTL_MINUTES);
}

function roundQty6(val: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round(num * 1_000_000) / 1_000_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function signTicketPhotoUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  return MediaService.signMediaUrl(trimmed) ?? trimmed;
}

function mapTicketRow(row: any): WarehousePickupTicket {
  const items: WarehousePickupTicketItem[] = Array.isArray(row.items)
    ? row.items.map((it: any) => ({
        order_item_id: String(it.order_item_id || ''),
        variant_id: String(it.variant_id || ''),
        product_id: it.product_id ? String(it.product_id) : undefined,
        product_name: it.product_name ?? undefined,
        variant_name: it.variant_name ?? undefined,
        sku: it.sku ?? null,
        unit_name: String(it.unit_name || ''),
        base_unit: it.base_unit ?? undefined,
        conversion_factor: Number(it.conversion_factor || 1),
        qty_unit: Number(it.qty_unit || 0),
        qty_base: Number(it.qty_base || 0),
        ...(it.qty_picked !== undefined ? { qty_picked: Number(it.qty_picked) } : {}),
        ...(it.qty_remaining !== undefined ? { qty_remaining: Number(it.qty_remaining) } : {}),
        ...(it.qty_picked_base !== undefined ? { qty_picked_base: Number(it.qty_picked_base) } : {}),
        ...(it.qty_remaining_base !== undefined
          ? { qty_remaining_base: Number(it.qty_remaining_base) }
          : {}),
        notes: it.notes ?? null,
      }))
    : [];

  return {
    id: String(row.id),
    ticket_code: String(row.ticket_code),
    order_id: String(row.order_id),
    ...(row.queue_code !== undefined ? { queue_code: String(row.queue_code) } : {}),
    ...(row.customer_name !== undefined ? { customer_name: row.customer_name ?? null } : {}),
    ...(row.customer_phone !== undefined ? { customer_phone: row.customer_phone ?? null } : {}),
    site_id: String(row.site_id),
    ...(row.site_code !== undefined ? { site_code: String(row.site_code) } : {}),
    ...(row.site_name !== undefined ? { site_name: String(row.site_name) } : {}),
    status: row.status as WarehousePickupTicketStatus,
    items,
    converted_reservation_id: row.converted_reservation_id
      ? String(row.converted_reservation_id)
      : null,
    ...(row.converted_reservation_code !== undefined
      ? {
          converted_reservation_code: row.converted_reservation_code
            ? String(row.converted_reservation_code)
            : null,
        }
      : {}),
    converted_at: row.converted_at ? new Date(row.converted_at).toISOString() : null,
    notes: row.notes ?? null,
    receiver_name: row.receiver_name ?? null,
    photo_url: signTicketPhotoUrl(row.photo_url),
    picked_up_at: row.picked_up_at ? new Date(row.picked_up_at).toISOString() : null,
    handed_by: row.handed_by ?? null,
    handed_by_name: row.handed_by_name ?? null,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

function mapServiceOrderRow(row: any): ServiceOrder {
  const items: ServiceOrderItem[] | undefined = Array.isArray(row.items)
    ? row.items.map((it: any) => ({
        id: String(it.id),
        order_id: String(it.order_id),
        variant_id: String(it.variant_id),
        product_id: it.product_id ? String(it.product_id) : undefined,
        product_name: it.product_name ?? undefined,
        variant_name: it.variant_name ?? undefined,
        sku: it.sku ?? null,
        barcode: it.barcode ?? null,
        base_unit: it.base_unit ?? undefined,
        fulfillment_site_id: String(it.fulfillment_site_id),
        fulfillment_site_code: it.fulfillment_site_code ?? undefined,
        fulfillment_site_name: it.fulfillment_site_name ?? undefined,
        fulfillment_site_type: it.fulfillment_site_type ?? undefined,
        unit_name: String(it.unit_name),
        conversion_factor: Number(it.conversion_factor || 1),
        qty_unit: Number(it.qty_unit || 0),
        qty_base: Number(it.qty_base || 0),
        sell_price: it.sell_price !== null && it.sell_price !== undefined ? Number(it.sell_price) : null,
        notes: it.notes ?? null,
        created_at: it.created_at ? new Date(it.created_at).toISOString() : undefined,
      }))
    : undefined;

  const pickupTickets: WarehousePickupTicket[] | undefined = Array.isArray(row.pickup_tickets)
    ? row.pickup_tickets.map(mapTicketRow)
    : undefined;

  const reservationRefs: ServiceOrderReservationRef[] = Array.isArray(row.reservation_refs)
    ? row.reservation_refs
    : [];

  return {
    id: String(row.id),
    queue_code: String(row.queue_code),
    queue_date:
      row.queue_date instanceof Date
        ? row.queue_date.toISOString().slice(0, 10)
        : String(row.queue_date).slice(0, 10),
    customer_name: row.customer_name ?? null,
    customer_phone: row.customer_phone ?? null,
    status: row.status,
    fulfillment_mode: row.fulfillment_mode ?? null,
    expires_at: new Date(row.expires_at).toISOString(),
    notes: row.notes ?? null,
    cancel_reason: row.cancel_reason ?? null,
    reservation_refs: reservationRefs,
    created_by: row.created_by ?? null,
    created_by_name: row.created_by_name ?? null,
    confirmed_by: row.confirmed_by ?? null,
    confirmed_by_name: row.confirmed_by_name ?? null,
    confirmed_at: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : null,
    cancelled_by: row.cancelled_by ?? null,
    cancelled_by_name: row.cancelled_by_name ?? null,
    cancelled_at: row.cancelled_at ? new Date(row.cancelled_at).toISOString() : null,
    expired_at: row.expired_at ? new Date(row.expired_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    ...(row.item_count !== undefined ? { item_count: Number(row.item_count || 0) } : {}),
    ...(row.total_qty_base !== undefined ? { total_qty_base: Number(row.total_qty_base || 0) } : {}),
    ...(items !== undefined ? { items } : {}),
    ...(pickupTickets !== undefined ? { pickup_tickets: pickupTickets } : {}),
  };
}

export class ServiceOrderService {
  static async getConfig(db: Pool | PoolClient = pool): Promise<ServiceOrderConfig> {
    const res = await db.query(
      `SELECT value FROM store_settings WHERE key = $1 LIMIT 1`,
      [SERVICE_ORDER_CONFIG_KEY]
    );
    const val = res.rows[0]?.value;
    return {
      soft_hold_ttl_minutes: clampSoftHoldMinutes(val?.soft_hold_ttl_minutes),
    };
  }

  static async updateConfig(
    softHoldTtlMinutes: unknown,
    actorUserId?: string | null
  ): Promise<ServiceOrderConfig> {
    const parsed = Number(softHoldTtlMinutes);
    if (
      !Number.isFinite(parsed) ||
      !Number.isInteger(parsed) ||
      parsed < MIN_SOFT_HOLD_TTL_MINUTES ||
      parsed > MAX_SOFT_HOLD_TTL_MINUTES
    ) {
      throw new AppHttpError(
        400,
        `soft_hold_ttl_minutes harus berupa bilangan bulat antara ${MIN_SOFT_HOLD_TTL_MINUTES} sampai ${MAX_SOFT_HOLD_TTL_MINUTES} menit.`,
        'INVALID_SERVICE_ORDER_CONFIG'
      );
    }

    const nextConfig: ServiceOrderConfig = { soft_hold_ttl_minutes: parsed };
    await pool.query(
      `INSERT INTO store_settings (key, value, description, updated_at, updated_by)
       VALUES (
         $1,
         $2::jsonb,
         'Durasi masa berlaku soft-hold stok (menit) untuk nota pesanan pelayanan (P-...)',
         CURRENT_TIMESTAMP,
         $3
       )
       ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value,
           updated_at = CURRENT_TIMESTAMP,
           updated_by = EXCLUDED.updated_by`,
      [SERVICE_ORDER_CONFIG_KEY, JSON.stringify(nextConfig), actorUserId || null]
    );

    return nextConfig;
  }

  /**
   * Memecahkan (resolve) dan memvalidasi item pesanan pelayanan beserta lokasi pemenuhannya.
   * Mengurutkan hasil berdasarkan (variant_id, fulfillment_site_id) untuk mencegah deadlock.
   */
  private static async resolveAndValidateItems(
    client: PoolClient,
    rawItems: CreateServiceOrderItemInput[]
  ): Promise<ResolvedOrderItemSpec[]> {
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw new AppHttpError(
        400,
        'Daftar item pesanan tidak boleh kosong.',
        'EMPTY_SERVICE_ORDER_ITEMS'
      );
    }

    const siteCache = new Map<string, ResolvedTargetSite>();
    const resolved: ResolvedOrderItemSpec[] = [];

    for (const rawItem of rawItems) {
      const variantId = typeof rawItem?.variant_id === 'string' ? rawItem.variant_id.trim() : '';
      if (!isValidUuid(variantId)) {
        throw new AppHttpError(
          400,
          'Setiap item wajib memiliki variant_id UUID yang valid.',
          'INVALID_VARIANT_ID'
        );
      }

      const rawSiteId =
        typeof rawItem?.fulfillment_site_id === 'string'
          ? rawItem.fulfillment_site_id.trim()
          : '';
      if (!rawSiteId) {
        throw new AppHttpError(
          400,
          'Setiap item wajib memiliki fulfillment_site_id lokasi pengambilan barang.',
          'INVALID_SITE_ID'
        );
      }

      let targetSite = siteCache.get(rawSiteId);
      if (!targetSite) {
        targetSite = await SiteStockService.resolveTargetSite(client, rawSiteId);
        siteCache.set(rawSiteId, targetSite);
        siteCache.set(targetSite.id, targetSite);
      }

      const qtyUnit = Number(rawItem.qty_unit);
      if (!Number.isFinite(qtyUnit) || qtyUnit <= 0) {
        throw new AppHttpError(
          400,
          'qty_unit pada setiap item harus lebih besar dari 0.',
          'INVALID_QTY'
        );
      }

      const variantRes = await client.query(
        `SELECT pv.id, pv.product_id, p.name AS product_name, pv.variant_name, pv.sku,
                COALESCE(bu.unit_name, 'Pcs') AS base_unit
         FROM product_variants pv
         JOIN products p ON p.id = pv.product_id
         LEFT JOIN LATERAL (
           SELECT vu.unit_name
           FROM variant_units vu
           WHERE vu.variant_id = pv.id
           ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
           LIMIT 1
         ) bu ON TRUE
         WHERE pv.id = $1`,
        [variantId]
      );

      if (variantRes.rowCount === 0) {
        throw new AppHttpError(
          404,
          `Varian produk dengan ID ${variantId} tidak ditemukan.`,
          'VARIANT_NOT_FOUND'
        );
      }

      const vRow = variantRes.rows[0];
      const baseUnit = String(vRow.base_unit || 'Pcs');
      let unitName = rawItem.unit_name?.trim() || baseUnit;
      let conversionFactor = 1;

      if (unitName.toLowerCase() !== baseUnit.toLowerCase()) {
        const unitRes = await client.query(
          `SELECT unit_name, conversion_factor
           FROM variant_units
           WHERE variant_id = $1 AND LOWER(unit_name) = LOWER($2)
           LIMIT 1`,
          [variantId, unitName]
        );
        if (unitRes.rowCount === 0) {
          throw new AppHttpError(
            400,
            `Satuan "${unitName}" tidak terdaftar untuk varian "${vRow.product_name} - ${vRow.variant_name}".`,
            'INVALID_UNIT_NAME'
          );
        }
        unitName = String(unitRes.rows[0].unit_name);
        conversionFactor = Number(unitRes.rows[0].conversion_factor);
      } else {
        unitName = baseUnit;
      }

      const qtyBase = roundStockQty(qtyUnit * conversionFactor);
      if (qtyBase <= 0) {
        throw new AppHttpError(400, 'Kuantitas dasar hasil konversi harus lebih besar dari 0.', 'INVALID_QTY');
      }

      resolved.push({
        variant_id: variantId,
        product_id: String(vRow.product_id),
        product_name: String(vRow.product_name),
        variant_name: String(vRow.variant_name),
        sku: vRow.sku ?? null,
        base_unit: baseUnit,
        targetSite,
        unit_name: unitName,
        conversion_factor: conversionFactor,
        qty_unit: qtyUnit,
        qty_base: qtyBase,
        notes: rawItem.notes?.trim() || null,
      });
    }

    // Urutan deterministik untuk mencegah deadlock saat penguncian stok
    resolved.sort((a, b) => {
      const vCmp = a.variant_id.localeCompare(b.variant_id);
      return vCmp !== 0 ? vCmp : a.targetSite.id.localeCompare(b.targetSite.id);
    });

    return resolved;
  }

  private static async generateDailyQueueCode(
    client: PoolClient
  ): Promise<{ queueCode: string; queueDate: string }> {
    const dateRes = await client.query<{ queue_date: string }>(
      `SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date::text AS queue_date`
    );
    const queueDate = dateRes.rows[0].queue_date;

    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('service_orders_queue:' || $1))`,
      [queueDate]
    );

    const maxRes = await client.query<{ max_seq: number }>(
      `SELECT COALESCE(MAX((SUBSTRING(queue_code FROM '^P-(\\d+)$'))::int), 0) AS max_seq
       FROM service_orders
       WHERE queue_date = $1::date`,
      [queueDate]
    );

    const nextSeq = Number(maxRes.rows[0]?.max_seq || 0) + 1;
    const queueCode = `P-${String(nextSeq).padStart(3, '0')}`;
    return { queueCode, queueDate };
  }

  private static async generatePickupTicketCode(client: PoolClient): Promise<string> {
    const dateRes = await client.query<{ yyyymmdd: string }>(
      `SELECT TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta'), 'YYYYMMDD') AS yyyymmdd`
    );
    const yyyymmdd = dateRes.rows[0].yyyymmdd;
    const prefix = `PKP-${yyyymmdd}-`;

    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('warehouse_pickup_tickets:' || $1))`,
      [yyyymmdd]
    );

    const maxRes = await client.query<{ max_seq: number }>(
      `SELECT COALESCE(
         MAX((SUBSTRING(ticket_code FROM ('^PKP-' || $1 || '-(\\d+)$')))::int),
         0
       ) AS max_seq
       FROM warehouse_pickup_tickets
       WHERE ticket_code LIKE $2`,
      [yyyymmdd, `${prefix}%`]
    );

    const nextSeq = Number(maxRes.rows[0]?.max_seq || 0) + 1;
    return `${prefix}${String(nextSeq).padStart(4, '0')}`;
  }

  private static async insertAndHoldOrderItems(
    client: PoolClient,
    orderId: string,
    items: ResolvedOrderItemSpec[]
  ): Promise<void> {
    for (const item of items) {
      await SiteStockService.mutateSiteStock(client, {
        variantId: item.variant_id,
        targetSite: item.targetSite,
        softHoldDelta: item.qty_base,
        allowNegativeIfUnverified: true,
        movement: null,
      });

      await client.query(
        `INSERT INTO service_order_items (
           id, order_id, variant_id, fulfillment_site_id, unit_name,
           conversion_factor, qty_unit, qty_base, notes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          generateUUIDv7(),
          orderId,
          item.variant_id,
          item.targetSite.id,
          item.unit_name,
          item.conversion_factor,
          item.qty_unit,
          item.qty_base,
          item.notes,
        ]
      );
    }
  }

  private static async releaseSoftHoldForOrderItems(
    client: PoolClient,
    orderId: string
  ): Promise<
    Array<{
      id: string;
      variant_id: string;
      product_id: string;
      product_name: string;
      variant_name: string;
      sku: string | null;
      base_unit: string;
      fulfillment_site_id: string;
      site_code: string;
      site_name: string;
      site_type: 'MAIN_STORE' | 'WAREHOUSE';
      unit_name: string;
      conversion_factor: number;
      qty_unit: number;
      qty_base: number;
      notes: string | null;
    }>
  > {
    const itemsRes = await client.query(
      `SELECT soi.id, soi.variant_id, pv.product_id, p.name AS product_name, pv.variant_name, pv.sku,
              COALESCE(bu.unit_name, 'Pcs') AS base_unit,
              soi.fulfillment_site_id,
              ss.code AS site_code, ss.name AS site_name, ss.site_type,
              soi.unit_name, soi.conversion_factor::float8 AS conversion_factor,
              soi.qty_unit::float8 AS qty_unit, soi.qty_base::float8 AS qty_base,
              soi.notes
       FROM service_order_items soi
       JOIN product_variants pv ON pv.id = soi.variant_id
       JOIN products p ON p.id = pv.product_id
       JOIN storage_sites ss ON ss.id = soi.fulfillment_site_id
       LEFT JOIN LATERAL (
         SELECT vu.unit_name
         FROM variant_units vu
         WHERE vu.variant_id = pv.id
         ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
         LIMIT 1
       ) bu ON TRUE
       WHERE soi.order_id = $1
       ORDER BY soi.variant_id ASC, soi.fulfillment_site_id ASC, soi.id ASC`,
      [orderId]
    );

    const rows = itemsRes.rows.map((r: any) => ({
      id: String(r.id),
      variant_id: String(r.variant_id),
      product_id: String(r.product_id),
      product_name: String(r.product_name),
      variant_name: String(r.variant_name),
      sku: r.sku ?? null,
      base_unit: String(r.base_unit || 'Pcs'),
      fulfillment_site_id: String(r.fulfillment_site_id),
      site_code: String(r.site_code),
      site_name: String(r.site_name),
      site_type: r.site_type as 'MAIN_STORE' | 'WAREHOUSE',
      unit_name: String(r.unit_name),
      conversion_factor: Number(r.conversion_factor || 1),
      qty_unit: Number(r.qty_unit || 0),
      qty_base: roundStockQty(Number(r.qty_base || 0)),
      notes: r.notes ?? null,
    }));

    for (const item of rows) {
      await SiteStockService.mutateSiteStock(client, {
        variantId: item.variant_id,
        siteId: item.fulfillment_site_id,
        allowInactiveSite: true,
        softHoldDelta: -item.qty_base,
        skipReservedFloorCheck: true,
        allowNegativeIfUnverified: true,
        movement: null,
      });
    }

    return rows;
  }

  /**
   * Melepas soft_hold_stock untuk seluruh nota WAITING_CASHIER yang melewati expires_at.
   * Aman dipanggil dari scheduler 1-menit maupun lazy-check endpoint.
   */
  static async releaseExpiredServiceOrders(): Promise<{
    expired_count: number;
    expired_ids: string[];
  }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const expiredRes = await client.query<{ id: string }>(
        `SELECT id
         FROM service_orders
         WHERE status = 'WAITING_CASHIER'
           AND expires_at <= CURRENT_TIMESTAMP
         ORDER BY expires_at ASC, id ASC
         FOR UPDATE SKIP LOCKED`
      );

      const expiredIds: string[] = [];
      for (const row of expiredRes.rows) {
        const orderId = String(row.id);
        await this.releaseSoftHoldForOrderItems(client, orderId);
        await client.query(
          `UPDATE service_orders
           SET status = 'EXPIRED',
               expired_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [orderId]
        );
        expiredIds.push(orderId);
      }

      await client.query('COMMIT');
      return {
        expired_count: expiredIds.length,
        expired_ids: expiredIds,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async createOrder(
    input: CreateServiceOrderRequest,
    actor: ServiceOrderActor
  ): Promise<ServiceOrder> {
    await this.releaseExpiredServiceOrders();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const resolvedItems = await this.resolveAndValidateItems(client, input.items);
      const config = await this.getConfig(client);
      const { queueCode, queueDate } = await this.generateDailyQueueCode(client);

      const orderId = generateUUIDv7();
      await client.query(
        `INSERT INTO service_orders (
           id, queue_code, queue_date, customer_name, customer_phone,
           status, expires_at, notes, created_by
         ) VALUES (
           $1, $2, $3::date, $4, $5,
           'WAITING_CASHIER',
           CURRENT_TIMESTAMP + ($6 * INTERVAL '1 minute'),
           $7, $8
         )`,
        [
          orderId,
          queueCode,
          queueDate,
          input.customer_name?.trim() || null,
          input.customer_phone?.trim() || null,
          config.soft_hold_ttl_minutes,
          input.notes?.trim() || null,
          actor.userId || null,
        ]
      );

      await this.insertAndHoldOrderItems(client, orderId, resolvedItems);

      const created = await this.queryOrderSingle('so.id = $1', [orderId], client);
      await client.query('COMMIT');
      return created!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async updateOrder(
    id: string,
    input: UpdateServiceOrderRequest
  ): Promise<ServiceOrder> {
    const trimmedId = typeof id === 'string' ? id.trim() : '';
    if (!isValidUuid(trimmedId)) {
      throw new AppHttpError(400, 'Format ID nota pesanan tidak valid.', 'INVALID_SERVICE_ORDER_ID');
    }

    await this.releaseExpiredServiceOrders();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const orderRes = await client.query(
        `SELECT * FROM service_orders WHERE id = $1 FOR UPDATE`,
        [trimmedId]
      );
      if (orderRes.rowCount === 0) {
        throw new AppHttpError(404, 'Nota pesanan tidak ditemukan.', 'SERVICE_ORDER_NOT_FOUND');
      }

      const order = orderRes.rows[0];
      if (order.status === 'WAITING_CASHIER' && new Date(order.expires_at).getTime() <= Date.now()) {
        await this.releaseSoftHoldForOrderItems(client, trimmedId);
        await client.query(
          `UPDATE service_orders
           SET status = 'EXPIRED', expired_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [trimmedId]
        );
        await client.query('COMMIT');
        throw new AppHttpError(
          409,
          `Nota pesanan ${order.queue_code} sudah kadaluarsa dan soft-hold stok telah dilepaskan.`,
          'SERVICE_ORDER_EXPIRED'
        );
      }

      if (order.status !== 'WAITING_CASHIER') {
        throw new AppHttpError(
          409,
          `Nota pesanan ${order.queue_code} berstatus ${order.status} dan tidak dapat diubah lagi.`,
          'INVALID_SERVICE_ORDER_STATUS'
        );
      }

      if (input.items !== undefined) {
        const resolvedNewItems = await this.resolveAndValidateItems(client, input.items);
        await this.releaseSoftHoldForOrderItems(client, trimmedId);
        await client.query(`DELETE FROM service_order_items WHERE order_id = $1`, [trimmedId]);
        await this.insertAndHoldOrderItems(client, trimmedId, resolvedNewItems);
      }

      await client.query(
        `UPDATE service_orders
         SET customer_name = COALESCE($2, customer_name),
             customer_phone = COALESCE($3, customer_phone),
             notes = COALESCE($4, notes),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [
          trimmedId,
          input.customer_name !== undefined ? input.customer_name?.trim() || null : order.customer_name,
          input.customer_phone !== undefined ? input.customer_phone?.trim() || null : order.customer_phone,
          input.notes !== undefined ? input.notes?.trim() || null : order.notes,
        ]
      );

      const updated = await this.queryOrderSingle('so.id = $1', [trimmedId], client);
      await client.query('COMMIT');
      return updated!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async cancelOrder(
    id: string,
    cancelReason: string | null | undefined,
    actor: ServiceOrderActor
  ): Promise<ServiceOrder> {
    const trimmedId = typeof id === 'string' ? id.trim() : '';
    if (!isValidUuid(trimmedId)) {
      throw new AppHttpError(400, 'Format ID nota pesanan tidak valid.', 'INVALID_SERVICE_ORDER_ID');
    }

    await this.releaseExpiredServiceOrders();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const orderRes = await client.query(
        `SELECT * FROM service_orders WHERE id = $1 FOR UPDATE`,
        [trimmedId]
      );
      if (orderRes.rowCount === 0) {
        throw new AppHttpError(404, 'Nota pesanan tidak ditemukan.', 'SERVICE_ORDER_NOT_FOUND');
      }

      const order = orderRes.rows[0];
      if (order.status === 'WAITING_CASHIER' && new Date(order.expires_at).getTime() <= Date.now()) {
        await this.releaseSoftHoldForOrderItems(client, trimmedId);
        await client.query(
          `UPDATE service_orders
           SET status = 'EXPIRED', expired_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [trimmedId]
        );
        await client.query('COMMIT');
        throw new AppHttpError(
          409,
          `Nota pesanan ${order.queue_code} sudah kadaluarsa dan stok telah dilepaskan otomatis.`,
          'SERVICE_ORDER_EXPIRED'
        );
      }

      if (order.status !== 'WAITING_CASHIER') {
        throw new AppHttpError(
          409,
          `Nota pesanan ${order.queue_code} berstatus ${order.status} dan tidak dapat dibatalkan.`,
          'INVALID_SERVICE_ORDER_STATUS'
        );
      }

      await this.releaseSoftHoldForOrderItems(client, trimmedId);

      await client.query(
        `UPDATE service_orders
         SET status = 'CANCELLED',
             cancel_reason = $2,
             cancelled_by = $3,
             cancelled_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [trimmedId, cancelReason?.trim() || 'Dibatalkan manual oleh staf', actor.userId || null]
      );

      const cancelled = await this.queryOrderSingle('so.id = $1', [trimmedId], client);
      await client.query('COMMIT');
      return cancelled!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async confirmOrder(
    id: string,
    input: ConfirmServiceOrderRequest,
    actor: ServiceOrderActor
  ): Promise<ServiceOrder> {
    const trimmedId = typeof id === 'string' ? id.trim() : '';
    if (!isValidUuid(trimmedId)) {
      throw new AppHttpError(400, 'Format ID nota pesanan tidak valid.', 'INVALID_SERVICE_ORDER_ID');
    }

    const mode = String(input?.mode || '').trim().toUpperCase() as ServiceOrderFulfillmentMode;
    if (!(SERVICE_ORDER_FULFILLMENT_MODES as readonly string[]).includes(mode)) {
      throw new AppHttpError(
        400,
        `Mode konfirmasi tidak valid. Gunakan: ${SERVICE_ORDER_FULFILLMENT_MODES.join(' atau ')}.`,
        'INVALID_FULFILLMENT_MODE'
      );
    }

    if (mode === 'RESERVATION' && !input.pickup_deadline) {
      throw new AppHttpError(
        400,
        'Batas waktu pengambilan (pickup_deadline) wajib diisi untuk mode RESERVATION.',
        'MISSING_PICKUP_DEADLINE'
      );
    }

    await this.releaseExpiredServiceOrders();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const orderRes = await client.query(
        `SELECT * FROM service_orders WHERE id = $1 FOR UPDATE`,
        [trimmedId]
      );
      if (orderRes.rowCount === 0) {
        throw new AppHttpError(404, 'Nota pesanan tidak ditemukan.', 'SERVICE_ORDER_NOT_FOUND');
      }

      const order = orderRes.rows[0];
      if (order.status === 'WAITING_CASHIER' && new Date(order.expires_at).getTime() <= Date.now()) {
        await this.releaseSoftHoldForOrderItems(client, trimmedId);
        await client.query(
          `UPDATE service_orders
           SET status = 'EXPIRED', expired_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [trimmedId]
        );
        await client.query('COMMIT');
        throw new AppHttpError(
          409,
          `Nota pesanan ${order.queue_code} sudah melewati batas waktu soft-hold dan kadaluarsa.`,
          'SERVICE_ORDER_EXPIRED'
        );
      }

      if (order.status !== 'WAITING_CASHIER') {
        throw new AppHttpError(
          409,
          `Nota pesanan ${order.queue_code} sudah berstatus ${order.status} dan tidak dapat dikonfirmasi lagi.`,
          'INVALID_SERVICE_ORDER_STATUS'
        );
      }

      // Bila Kasir mengirim revisi item akhir saat konfirmasi, rekonsiliasi soft_hold_stock dulu
      if (input.items !== undefined) {
        const resolvedNewItems = await this.resolveAndValidateItems(client, input.items);
        await this.releaseSoftHoldForOrderItems(client, trimmedId);
        await client.query(`DELETE FROM service_order_items WHERE order_id = $1`, [trimmedId]);
        await this.insertAndHoldOrderItems(client, trimmedId, resolvedNewItems);
      }

      const effectiveCustomerName =
        (input.customer_name !== undefined ? input.customer_name : order.customer_name)?.trim() ||
        null;
      const effectiveCustomerPhone =
        (input.customer_phone !== undefined ? input.customer_phone : order.customer_phone)?.trim() ||
        null;
      const effectiveNotes =
        (input.notes !== undefined ? input.notes : order.notes)?.trim() || null;

      if (mode === 'RESERVATION' && !effectiveCustomerName) {
        throw new AppHttpError(
          400,
          'Nama pelanggan (customer_name) wajib diisi untuk mengonversi nota ke Reservasi (TTP-...).',
          'MISSING_CUSTOMER_NAME'
        );
      }

      const orderItemsRes = await client.query(
        `SELECT soi.id, soi.variant_id, pv.product_id, p.name AS product_name, pv.variant_name, pv.sku,
                COALESCE(bu.unit_name, 'Pcs') AS base_unit,
                soi.fulfillment_site_id,
                ss.code AS site_code, ss.name AS site_name, ss.site_type,
                soi.unit_name, soi.conversion_factor::float8 AS conversion_factor,
                soi.qty_unit::float8 AS qty_unit, soi.qty_base::float8 AS qty_base,
                soi.notes
         FROM service_order_items soi
         JOIN product_variants pv ON pv.id = soi.variant_id
         JOIN products p ON p.id = pv.product_id
         JOIN storage_sites ss ON ss.id = soi.fulfillment_site_id
         LEFT JOIN LATERAL (
           SELECT vu.unit_name
           FROM variant_units vu
           WHERE vu.variant_id = pv.id
           ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
           LIMIT 1
         ) bu ON TRUE
         WHERE soi.order_id = $1
         ORDER BY soi.variant_id ASC, soi.fulfillment_site_id ASC, soi.id ASC`,
        [trimmedId]
      );

      if (orderItemsRes.rowCount === 0) {
        throw new AppHttpError(
          400,
          'Nota pesanan tidak memiliki item yang dapat dikonfirmasi.',
          'EMPTY_SERVICE_ORDER_ITEMS'
        );
      }

      const orderItems = orderItemsRes.rows.map((r: any) => ({
        id: String(r.id),
        variant_id: String(r.variant_id),
        product_id: String(r.product_id),
        product_name: String(r.product_name),
        variant_name: String(r.variant_name),
        sku: r.sku ?? null,
        base_unit: String(r.base_unit || 'Pcs'),
        fulfillment_site_id: String(r.fulfillment_site_id),
        site_code: String(r.site_code),
        site_name: String(r.site_name),
        site_type: r.site_type as 'MAIN_STORE' | 'WAREHOUSE',
        unit_name: String(r.unit_name),
        conversion_factor: Number(r.conversion_factor || 1),
        qty_unit: Number(r.qty_unit || 0),
        qty_base: roundStockQty(Number(r.qty_base || 0)),
        notes: r.notes ?? null,
      }));

      let reservationRefs: ServiceOrderReservationRef[] = [];

      if (mode === 'PICKUP_NOW') {
        const warehouseGroups = new Map<
          string,
          {
            siteId: string;
            siteName: string;
            items: WarehousePickupTicketItem[];
          }
        >();

        for (const item of orderItems) {
          if (item.site_type === 'MAIN_STORE') {
            // Lepas soft-hold & langsung potong stok fisik Toko Utama dengan SALE_DEDUCT
            await SiteStockService.mutateSiteStock(client, {
              variantId: item.variant_id,
              siteId: item.fulfillment_site_id,
              allowInactiveSite: true,
              softHoldDelta: -item.qty_base,
              currentDelta: -item.qty_base,
              allowNegativeIfUnverified: true,
              movement: {
                movementType: 'SALE_DEDUCT',
                referenceNo: order.queue_code,
                notes: `Konfirmasi kasir (Ambil Sekarang) nota ${order.queue_code} di ${item.site_name} (${item.qty_unit} ${item.unit_name} = ${item.qty_base} ${item.base_unit})`,
                createdBy: actor.fullName,
                userId: actor.userId,
              },
            });
          } else {
            // WAREHOUSE: soft_hold_stock tetap ditahan, kelompokkan per site_id untuk tiket PKP-...
            const existingGroup = warehouseGroups.get(item.fulfillment_site_id);
            const ticketItem: WarehousePickupTicketItem = {
              order_item_id: item.id,
              variant_id: item.variant_id,
              product_id: item.product_id,
              product_name: item.product_name,
              variant_name: item.variant_name,
              sku: item.sku,
              unit_name: item.unit_name,
              base_unit: item.base_unit,
              conversion_factor: item.conversion_factor,
              qty_unit: item.qty_unit,
              qty_base: item.qty_base,
              notes: item.notes,
            };
            if (existingGroup) {
              existingGroup.items.push(ticketItem);
            } else {
              warehouseGroups.set(item.fulfillment_site_id, {
                siteId: item.fulfillment_site_id,
                siteName: item.site_name,
                items: [ticketItem],
              });
            }
          }
        }

        // Terbitkan Tiket Ambil Gudang (PKP-YYYYMMDD-XXXX) per gudang tujuan
        const sortedWarehouseSiteIds = Array.from(warehouseGroups.keys()).sort();
        for (const siteId of sortedWarehouseSiteIds) {
          const group = warehouseGroups.get(siteId)!;
          const ticketCode = await this.generatePickupTicketCode(client);
          await client.query(
            `INSERT INTO warehouse_pickup_tickets (
               id, ticket_code, order_id, site_id, status, items, notes
             ) VALUES ($1, $2, $3, $4, 'PENDING_PICKUP', $5::jsonb, $6)`,
            [
              generateUUIDv7(),
              ticketCode,
              trimmedId,
              group.siteId,
              JSON.stringify(group.items),
              effectiveNotes,
            ]
          );
        }
      } else {
        // Mode RESERVATION:
        // 1. Lepas soft_hold_stock semua item terlebih dahulu dalam transaksi ini
        for (const item of orderItems) {
          await SiteStockService.mutateSiteStock(client, {
            variantId: item.variant_id,
            siteId: item.fulfillment_site_id,
            allowInactiveSite: true,
            softHoldDelta: -item.qty_base,
            skipReservedFloorCheck: true,
            allowNegativeIfUnverified: true,
            movement: null,
          });
        }

        // 2. Kelompokkan berdasarkan fulfillment_site_id dan panggil ReservationService.createReservationWithClient
        const bySite = new Map<
          string,
          {
            siteId: string;
            siteCode: string;
            siteName: string;
            items: typeof orderItems;
          }
        >();
        for (const item of orderItems) {
          const existing = bySite.get(item.fulfillment_site_id);
          if (existing) {
            existing.items.push(item);
          } else {
            bySite.set(item.fulfillment_site_id, {
              siteId: item.fulfillment_site_id,
              siteCode: item.site_code,
              siteName: item.site_name,
              items: [item],
            });
          }
        }

        const sortedSiteIds = Array.from(bySite.keys()).sort();
        for (const siteId of sortedSiteIds) {
          const group = bySite.get(siteId)!;
          const createdRes = await ReservationService.createReservationWithClient(client, {
            site_id: group.siteId,
            customer_name: effectiveCustomerName!,
            customer_phone: effectiveCustomerPhone || undefined,
            customer_address: input.customer_address?.trim() || undefined,
            invoice_no: order.queue_code,
            pickup_deadline: input.pickup_deadline!,
            notes: effectiveNotes
              ? `[${order.queue_code}] ${effectiveNotes}`
              : `Konversi dari nota pelayanan ${order.queue_code}`,
            user_id: actor.userId,
            created_by: actor.fullName,
            items: group.items.map((it) => ({
              product_id: it.product_id,
              variant_id: it.variant_id,
              unit_name: it.unit_name,
              conversion_factor: it.conversion_factor,
              qty_ordered_unit: it.qty_unit,
              qty_reserved_base: it.qty_base,
            })),
          });

          if (createdRes) {
            reservationRefs.push({
              id: String(createdRes.id),
              reservation_code: String(createdRes.reservation_code),
              site_id: group.siteId,
              site_code: group.siteCode,
              site_name: group.siteName,
            });
          }
        }
      }

      await client.query(
        `UPDATE service_orders
         SET status = 'CONFIRMED',
             fulfillment_mode = $2,
             customer_name = $3,
             customer_phone = $4,
             notes = $5,
             reservation_refs = $6::jsonb,
             confirmed_by = $7,
             confirmed_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [
          trimmedId,
          mode,
          effectiveCustomerName || (mode === 'PICKUP_NOW' ? 'Pelanggan Umum' : null),
          effectiveCustomerPhone,
          effectiveNotes,
          JSON.stringify(reservationRefs),
          actor.userId || null,
        ]
      );

      const confirmed = await this.queryOrderSingle('so.id = $1', [trimmedId], client);
      await client.query('COMMIT');
      return confirmed!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private static async queryOrderSingle(
    whereSql: string,
    params: unknown[],
    db: Pool | PoolClient = pool
  ): Promise<ServiceOrder | null> {
    const sql = `
      SELECT
        so.*,
        so.queue_date::text AS queue_date,
        cu.full_name AS created_by_name,
        cfu.full_name AS confirmed_by_name,
        cnu.full_name AS cancelled_by_name,
        (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'id', soi.id,
                'order_id', soi.order_id,
                'variant_id', soi.variant_id,
                'product_id', pv.product_id,
                'product_name', p.name,
                'variant_name', pv.variant_name,
                'sku', pv.sku,
                'barcode', pv.barcode,
                'base_unit', COALESCE(bu.unit_name, 'Pcs'),
                'fulfillment_site_id', soi.fulfillment_site_id,
                'fulfillment_site_code', ss.code,
                'fulfillment_site_name', ss.name,
                'fulfillment_site_type', ss.site_type,
                'unit_name', soi.unit_name,
                'conversion_factor', soi.conversion_factor::float8,
                'qty_unit', soi.qty_unit::float8,
                'qty_base', soi.qty_base::float8,
                'sell_price', vu_sel.sell_price::float8,
                'notes', soi.notes,
                'created_at', soi.created_at
              ) ORDER BY soi.created_at ASC, soi.id ASC
            ),
            '[]'::json
          )
          FROM service_order_items soi
          JOIN product_variants pv ON pv.id = soi.variant_id
          JOIN products p ON p.id = pv.product_id
          JOIN storage_sites ss ON ss.id = soi.fulfillment_site_id
          LEFT JOIN LATERAL (
            SELECT vu.unit_name
            FROM variant_units vu
            WHERE vu.variant_id = pv.id
            ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
            LIMIT 1
          ) bu ON TRUE
          LEFT JOIN LATERAL (
            SELECT vu2.sell_price
            FROM variant_units vu2
            WHERE vu2.variant_id = pv.id
              AND LOWER(vu2.unit_name) = LOWER(soi.unit_name)
            LIMIT 1
          ) vu_sel ON TRUE
          WHERE soi.order_id = so.id
        ) AS items,
        (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'id', wpt.id,
                'ticket_code', wpt.ticket_code,
                'order_id', wpt.order_id,
                'queue_code', so.queue_code,
                'customer_name', so.customer_name,
                'customer_phone', so.customer_phone,
                'site_id', wpt.site_id,
                'site_code', wss.code,
                'site_name', wss.name,
                'status', wpt.status,
                'items', wpt.items,
                'converted_reservation_id', wpt.converted_reservation_id,
                'converted_reservation_code', cr.reservation_code,
                'converted_at', wpt.converted_at,
                'notes', wpt.notes,
                'receiver_name', wpt.receiver_name,
                'photo_url', wpt.photo_url,
                'picked_up_at', wpt.picked_up_at,
                'handed_by', wpt.handed_by,
                'handed_by_name', hu.full_name,
                'created_at', wpt.created_at,
                'updated_at', wpt.updated_at
              ) ORDER BY wss.name ASC, wpt.ticket_code ASC
            ),
            '[]'::json
          )
          FROM warehouse_pickup_tickets wpt
          JOIN storage_sites wss ON wss.id = wpt.site_id
          LEFT JOIN users hu ON hu.id = wpt.handed_by
          LEFT JOIN stock_reservations cr ON cr.id = wpt.converted_reservation_id
          WHERE wpt.order_id = so.id
        ) AS pickup_tickets
      FROM service_orders so
      LEFT JOIN users cu ON cu.id = so.created_by
      LEFT JOIN users cfu ON cfu.id = so.confirmed_by
      LEFT JOIN users cnu ON cnu.id = so.cancelled_by
      WHERE ${whereSql}
      LIMIT 1
    `;

    const res = await db.query(sql, params);
    if (res.rowCount === 0) return null;
    const mapped = mapServiceOrderRow(res.rows[0]);
    if (Array.isArray(mapped.pickup_tickets) && mapped.pickup_tickets.length > 0) {
      mapped.pickup_tickets = await this.enrichTicketsWithHandovers(mapped.pickup_tickets, db);
    }
    const items = mapped.items || [];
    mapped.item_count = items.length;
    mapped.total_qty_base = roundStockQty(items.reduce((sum, it) => sum + Number(it.qty_base || 0), 0));
    return mapped;
  }

  static async getOrderById(id: string): Promise<ServiceOrder | null> {
    const trimmedId = typeof id === 'string' ? id.trim() : '';
    if (!isValidUuid(trimmedId)) {
      throw new AppHttpError(400, 'Format ID nota pesanan tidak valid.', 'INVALID_SERVICE_ORDER_ID');
    }
    await this.releaseExpiredServiceOrders();
    return this.queryOrderSingle('so.id = $1', [trimmedId]);
  }

  static async getOrderByCode(rawCode: string, queueDate?: string): Promise<ServiceOrder | null> {
    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    if (!code) {
      throw new AppHttpError(400, 'Kode nota pesanan wajib diisi.', 'INVALID_SERVICE_ORDER_CODE');
    }
    await this.releaseExpiredServiceOrders();

    if (queueDate?.trim()) {
      return this.queryOrderSingle(
        `UPPER(BTRIM(so.queue_code)) = UPPER(BTRIM($1)) AND so.queue_date = $2::date`,
        [code, queueDate.trim()]
      );
    }

    return this.queryOrderSingle(
      `UPPER(BTRIM(so.queue_code)) = UPPER(BTRIM($1))
       ORDER BY (so.queue_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date) DESC, so.created_at DESC`,
      [code]
    );
  }

  static async listOrders(filters: ServiceOrderListFilters = {}): Promise<ServiceOrderListResponse> {
    await this.releaseExpiredServiceOrders();

    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
    const offset = (page - 1) * limit;

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.status && filters.status !== 'ALL') {
      const normalized = String(filters.status).trim().toUpperCase();
      if (!(SERVICE_ORDER_STATUSES as readonly string[]).includes(normalized)) {
        throw new AppHttpError(
          400,
          `Status filter tidak valid. Gunakan: ${SERVICE_ORDER_STATUSES.join(', ')}.`,
          'INVALID_STATUS_FILTER'
        );
      }
      params.push(normalized);
      conditions.push(`so.status = $${params.length}`);
    }

    if (filters.queueDate && filters.queueDate.trim()) {
      params.push(filters.queueDate.trim());
      conditions.push(`so.queue_date = $${params.length}::date`);
    }

    if (filters.dateFrom && filters.dateFrom.trim()) {
      params.push(filters.dateFrom.trim());
      conditions.push(`so.queue_date >= $${params.length}::date`);
    }

    if (filters.dateTo && filters.dateTo.trim()) {
      params.push(filters.dateTo.trim());
      conditions.push(`so.queue_date <= $${params.length}::date`);
    }

    if (filters.incompletePickupOnly) {
      conditions.push(`EXISTS (
        SELECT 1
        FROM warehouse_pickup_tickets wpt_inc
        WHERE wpt_inc.order_id = so.id
          AND wpt_inc.status IN ('PENDING_PICKUP', 'PARTIAL_PICKUP')
      )`);
    }

    if (filters.search && filters.search.trim()) {
      params.push(`%${filters.search.trim().toLowerCase()}%`);
      const idx = params.length;
      conditions.push(`(
        LOWER(so.queue_code) LIKE $${idx}
        OR LOWER(COALESCE(so.customer_name, '')) LIKE $${idx}
        OR LOWER(COALESCE(so.customer_phone, '')) LIKE $${idx}
        OR LOWER(COALESCE(so.notes, '')) LIKE $${idx}
        OR EXISTS (
          SELECT 1
          FROM warehouse_pickup_tickets wpt_s
          WHERE wpt_s.order_id = so.id
            AND LOWER(wpt_s.ticket_code) LIKE $${idx}
        )
      )`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [countRes, summaryRes] = await Promise.all([
      pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM service_orders so ${whereClause}`,
        params
      ),
      pool.query<{
        waiting_cashier_count: string;
        confirmed_today_count: string;
        cancelled_today_count: string;
        expired_today_count: string;
        pending_pickup_tickets_count: string;
      }>(`
        SELECT
          COUNT(*) FILTER (WHERE status = 'WAITING_CASHIER')::text AS waiting_cashier_count,
          COUNT(*) FILTER (
            WHERE status = 'CONFIRMED'
              AND queue_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date
          )::text AS confirmed_today_count,
          COUNT(*) FILTER (
            WHERE status = 'CANCELLED'
              AND queue_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date
          )::text AS cancelled_today_count,
          COUNT(*) FILTER (
            WHERE status = 'EXPIRED'
              AND queue_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date
          )::text AS expired_today_count,
          (SELECT COUNT(*)::text FROM warehouse_pickup_tickets WHERE status = 'PENDING_PICKUP') AS pending_pickup_tickets_count
        FROM service_orders
      `),
    ]);

    const total = Number.parseInt(countRes.rows[0]?.total || '0', 10);
    const sRow = summaryRes.rows[0];
    const summary: ServiceOrderSummaryStats = {
      waiting_cashier_count: Number.parseInt(sRow?.waiting_cashier_count || '0', 10),
      confirmed_today_count: Number.parseInt(sRow?.confirmed_today_count || '0', 10),
      cancelled_today_count: Number.parseInt(sRow?.cancelled_today_count || '0', 10),
      expired_today_count: Number.parseInt(sRow?.expired_today_count || '0', 10),
      pending_pickup_tickets_count: Number.parseInt(sRow?.pending_pickup_tickets_count || '0', 10),
    };

    const listParams = [...params, limit, offset];
    const rowsRes = await pool.query(
      `SELECT
        so.*,
        so.queue_date::text AS queue_date,
        cu.full_name AS created_by_name,
        cfu.full_name AS confirmed_by_name,
        cnu.full_name AS cancelled_by_name,
        COALESCE(agg.item_count, 0)::int AS item_count,
        COALESCE(agg.total_qty_base, 0)::float8 AS total_qty_base,
        (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'id', wpt.id,
                'ticket_code', wpt.ticket_code,
                'order_id', wpt.order_id,
                'site_id', wpt.site_id,
                'site_code', wss.code,
                'site_name', wss.name,
                'status', wpt.status,
                'items', wpt.items,
                'converted_reservation_id', wpt.converted_reservation_id,
                'converted_reservation_code', cr.reservation_code,
                'converted_at', wpt.converted_at,
                'notes', wpt.notes,
                'receiver_name', wpt.receiver_name,
                'photo_url', wpt.photo_url,
                'picked_up_at', wpt.picked_up_at,
                'handed_by', wpt.handed_by,
                'created_at', wpt.created_at,
                'updated_at', wpt.updated_at
              ) ORDER BY wpt.ticket_code ASC
            ),
            '[]'::json
          )
          FROM warehouse_pickup_tickets wpt
          JOIN storage_sites wss ON wss.id = wpt.site_id
          LEFT JOIN stock_reservations cr ON cr.id = wpt.converted_reservation_id
          WHERE wpt.order_id = so.id
        ) AS pickup_tickets
      FROM service_orders so
      LEFT JOIN users cu ON cu.id = so.created_by
      LEFT JOIN users cfu ON cfu.id = so.confirmed_by
      LEFT JOIN users cnu ON cnu.id = so.cancelled_by
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS item_count,
               COALESCE(SUM(qty_base), 0) AS total_qty_base
        FROM service_order_items soi
        WHERE soi.order_id = so.id
      ) agg ON TRUE
      ${whereClause}
      ORDER BY
        CASE WHEN so.status = 'WAITING_CASHIER' THEN 0 ELSE 1 END ASC,
        so.created_at DESC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );

    return {
      data: rowsRes.rows.map(mapServiceOrderRow),
      total,
      page,
      limit,
      summary,
    };
  }

  private static async enrichTicketsWithHandovers(
    tickets: WarehousePickupTicket[],
    db: Pool | PoolClient = pool
  ): Promise<WarehousePickupTicket[]> {
    if (tickets.length === 0) return tickets;

    const ticketIds = tickets.map((t) => t.id);
    const [hoRes, hoItemsRes] = await Promise.all([
      db.query(
        `SELECT h.*, u.full_name AS handed_by_name
         FROM warehouse_pickup_handovers h
         LEFT JOIN users u ON u.id = h.handed_by
         WHERE h.ticket_id = ANY($1::uuid[])
         ORDER BY h.ticket_id ASC, h.trip_number ASC`,
        [ticketIds]
      ),
      db.query(
        `SELECT hi.*, h.ticket_id
         FROM warehouse_pickup_handover_items hi
         JOIN warehouse_pickup_handovers h ON h.id = hi.handover_id
         WHERE h.ticket_id = ANY($1::uuid[])
         ORDER BY h.ticket_id ASC, h.trip_number ASC, hi.created_at ASC, hi.id ASC`,
        [ticketIds]
      ),
    ]);

    const itemsByHandover = new Map<string, any[]>();
    for (const row of hoItemsRes.rows) {
      const hid = String(row.handover_id);
      const list = itemsByHandover.get(hid);
      if (list) list.push(row);
      else itemsByHandover.set(hid, [row]);
    }

    const handoversByTicket = new Map<string, any[]>();
    for (const row of hoRes.rows) {
      const tid = String(row.ticket_id);
      const list = handoversByTicket.get(tid);
      if (list) list.push(row);
      else handoversByTicket.set(tid, [row]);
    }

    return tickets.map((ticket) => {
      const ticketItemMap = new Map<string, WarehousePickupTicketItem>();
      for (const it of ticket.items) {
        ticketItemMap.set(it.order_item_id, it);
      }

      const rawHandovers = handoversByTicket.get(ticket.id) || [];
      const runningPickedUnit = new Map<string, number>();
      const runningPickedBase = new Map<string, number>();

      const handovers: WarehousePickupHandover[] = rawHandovers.map((ho) => {
        const rawHoItems = itemsByHandover.get(String(ho.id)) || [];
        const items: WarehousePickupHandoverItem[] = rawHoItems.map((hi) => {
          const orderItemId = String(hi.order_item_id);
          const meta = ticketItemMap.get(orderItemId);
          const qtyUnit = roundQty6(Number(hi.qty_unit || 0));
          const qtyBase = roundStockQty(Number(hi.qty_base || 0));

          const prevUnit = runningPickedUnit.get(orderItemId) || 0;
          const prevBase = runningPickedBase.get(orderItemId) || 0;
          const nextUnit = roundQty6(prevUnit + qtyUnit);
          const nextBase = roundStockQty(prevBase + qtyBase);
          runningPickedUnit.set(orderItemId, nextUnit);
          runningPickedBase.set(orderItemId, nextBase);

          const orderedUnit = meta ? roundQty6(Number(meta.qty_unit || 0)) : undefined;
          const orderedBase = meta ? roundStockQty(Number(meta.qty_base || 0)) : undefined;

          return {
            id: String(hi.id),
            handover_id: String(hi.handover_id),
            order_item_id: orderItemId,
            variant_id: String(hi.variant_id),
            ...(meta?.product_id ? { product_id: meta.product_id } : {}),
            ...(meta?.product_name !== undefined ? { product_name: meta.product_name } : {}),
            ...(meta?.variant_name !== undefined ? { variant_name: meta.variant_name } : {}),
            ...(meta?.sku !== undefined ? { sku: meta.sku } : {}),
            unit_name: String(hi.unit_name || meta?.unit_name || ''),
            ...(meta?.base_unit !== undefined ? { base_unit: meta.base_unit } : {}),
            conversion_factor: Number(hi.conversion_factor || meta?.conversion_factor || 1),
            qty_unit: qtyUnit,
            qty_base: qtyBase,
            ...(orderedUnit !== undefined
              ? { qty_remaining_after: Math.max(0, roundQty6(orderedUnit - nextUnit)) }
              : {}),
            ...(orderedBase !== undefined
              ? { qty_remaining_base_after: Math.max(0, roundStockQty(orderedBase - nextBase)) }
              : {}),
            created_at: hi.created_at ? new Date(hi.created_at).toISOString() : undefined,
          };
        });

        return {
          id: String(ho.id),
          ticket_id: String(ho.ticket_id),
          trip_number: Number(ho.trip_number),
          receiver_name: ho.receiver_name ?? null,
          photo_url: signTicketPhotoUrl(ho.photo_url),
          notes: ho.notes ?? null,
          handed_by: ho.handed_by ?? null,
          handed_by_name: ho.handed_by_name ?? null,
          handed_at: new Date(ho.handed_at).toISOString(),
          created_at: new Date(ho.created_at).toISOString(),
          items,
        };
      });

      const isLegacyCompleted =
        ticket.status === 'COMPLETED' &&
        handovers.length === 0 &&
        !ticket.converted_reservation_id;

      const itemsWithProgress: WarehousePickupTicketItem[] = ticket.items.map((it) => {
        const orderedUnit = roundQty6(Number(it.qty_unit || 0));
        const orderedBase = roundStockQty(Number(it.qty_base || 0));
        const pickedUnit = isLegacyCompleted
          ? orderedUnit
          : roundQty6(runningPickedUnit.get(it.order_item_id) || 0);
        const pickedBase = isLegacyCompleted
          ? orderedBase
          : roundStockQty(runningPickedBase.get(it.order_item_id) || 0);
        return {
          ...it,
          qty_picked: pickedUnit,
          qty_remaining: Math.max(0, roundQty6(orderedUnit - pickedUnit)),
          qty_picked_base: pickedBase,
          qty_remaining_base: Math.max(0, roundStockQty(orderedBase - pickedBase)),
        };
      });

      return {
        ...ticket,
        items: itemsWithProgress,
        handovers,
        trip_count: handovers.length,
      };
    });
  }

  /**
   * Auto-convert EOD: tiket PENDING_PICKUP / PARTIAL_PICKUP dari hari bisnis sebelumnya (WIB)
   * yang belum dikonversi otomatis dipindahkan sisa soft-hold-nya menjadi RESERVATION (TTP-...).
   */
  static async convertOverduePickupTicketsEod(): Promise<{
    converted_count: number;
    converted_ticket_ids: string[];
    created_reservation_codes: string[];
  }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const candidatesRes = await client.query<{ id: string }>(
        `SELECT wpt.id
         FROM warehouse_pickup_tickets wpt
         WHERE wpt.status IN ('PENDING_PICKUP', 'PARTIAL_PICKUP')
           AND wpt.converted_reservation_id IS NULL
           AND (wpt.created_at AT TIME ZONE 'Asia/Jakarta')::date
               < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date
         ORDER BY wpt.created_at ASC, wpt.id ASC
         FOR UPDATE OF wpt SKIP LOCKED`
      );

      const convertedIds: string[] = [];
      const createdReservationCodes: string[] = [];

      for (const candidate of candidatesRes.rows) {
        const ticketId = String(candidate.id);
        const detailRes = await client.query(
          `SELECT wpt.*, so.queue_code, so.customer_name, so.customer_phone,
                  ss.code AS site_code, ss.name AS site_name
           FROM warehouse_pickup_tickets wpt
           JOIN service_orders so ON so.id = wpt.order_id
           JOIN storage_sites ss ON ss.id = wpt.site_id
           WHERE wpt.id = $1`,
          [ticketId]
        );
        if (detailRes.rowCount === 0) continue;
        const ticketRow = detailRes.rows[0];
        const ticketItems: WarehousePickupTicketItem[] = Array.isArray(ticketRow.items)
          ? ticketRow.items
          : [];

        const pickedRes = await client.query<{
          order_item_id: string;
          qty_unit: string;
          qty_base: string;
        }>(
          `SELECT hi.order_item_id,
                  COALESCE(SUM(hi.qty_unit), 0)::text AS qty_unit,
                  COALESCE(SUM(hi.qty_base), 0)::text AS qty_base
           FROM warehouse_pickup_handover_items hi
           JOIN warehouse_pickup_handovers h ON h.id = hi.handover_id
           WHERE h.ticket_id = $1
           GROUP BY hi.order_item_id`,
          [ticketId]
        );

        const pickedUnitMap = new Map<string, number>();
        const pickedBaseMap = new Map<string, number>();
        for (const p of pickedRes.rows) {
          pickedUnitMap.set(String(p.order_item_id), roundQty6(Number(p.qty_unit || 0)));
          pickedBaseMap.set(String(p.order_item_id), roundStockQty(Number(p.qty_base || 0)));
        }

        const remainingItems = ticketItems
          .map((it) => {
            const orderedUnit = roundQty6(Number(it.qty_unit || 0));
            const orderedBase = roundStockQty(Number(it.qty_base || 0));
            const pickedUnit = pickedUnitMap.get(String(it.order_item_id)) || 0;
            const pickedBase = pickedBaseMap.get(String(it.order_item_id)) || 0;
            return {
              ...it,
              qty_remaining: Math.max(0, roundQty6(orderedUnit - pickedUnit)),
              qty_remaining_base: Math.max(0, roundStockQty(orderedBase - pickedBase)),
            };
          })
          .filter((it) => it.qty_remaining_base > 0);

        if (remainingItems.length === 0) {
          await client.query(
            `UPDATE warehouse_pickup_tickets
             SET status = 'COMPLETED',
                 picked_up_at = COALESCE(picked_up_at, CURRENT_TIMESTAMP),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [ticketId]
          );
          continue;
        }

        // Lepas sisa soft_hold_stock sebelum membuat RESERVATION (reserved_stock)
        for (const item of remainingItems) {
          await SiteStockService.mutateSiteStock(client, {
            variantId: String(item.variant_id),
            siteId: String(ticketRow.site_id),
            allowInactiveSite: true,
            softHoldDelta: -item.qty_remaining_base,
            skipReservedFloorCheck: true,
            allowNegativeIfUnverified: true,
            movement: null,
          });
        }

        const defaultDeadline = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        defaultDeadline.setHours(17, 0, 0, 0);

        const createdRes = await ReservationService.createReservationWithClient(client, {
          site_id: String(ticketRow.site_id),
          allow_inactive_site: true,
          customer_name: ticketRow.customer_name?.trim() || 'Pelanggan Umum',
          customer_phone: ticketRow.customer_phone?.trim() || undefined,
          invoice_no: String(ticketRow.queue_code || ticketRow.ticket_code),
          pickup_deadline: defaultDeadline,
          notes: `Konversi otomatis EOD dari tiket ambil ${ticketRow.ticket_code} (Nota ${ticketRow.queue_code})`,
          created_by: 'Sistem (Auto-Convert EOD)',
          user_id: null,
          items: remainingItems.map((it) => ({
            product_id: it.product_id,
            variant_id: String(it.variant_id),
            unit_name: String(it.unit_name),
            conversion_factor: Number(it.conversion_factor || 1),
            qty_ordered_unit:
              it.qty_remaining > 0
                ? it.qty_remaining
                : roundQty6(it.qty_remaining_base / (Number(it.conversion_factor) || 1)),
            qty_reserved_base: it.qty_remaining_base,
          })),
        });

        if (!createdRes) {
          throw new Error(`Gagal membuat reservasi konversi EOD untuk tiket ${ticketRow.ticket_code}`);
        }

        const convertedNote = `[Auto-Convert EOD] Sisa barang dikonversi otomatis ke Reservasi ${createdRes.reservation_code}.`;
        await client.query(
          `UPDATE warehouse_pickup_tickets
           SET status = 'COMPLETED',
               converted_reservation_id = $2,
               converted_at = CURRENT_TIMESTAMP,
               notes = CASE
                 WHEN notes IS NULL OR BTRIM(notes) = '' THEN $3
                 ELSE notes || E'\n' || $3
               END,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [ticketId, createdRes.id, convertedNote]
        );

        const orderRefRow = await client.query<{ reservation_refs: unknown }>(
          `SELECT reservation_refs FROM service_orders WHERE id = $1 FOR UPDATE`,
          [ticketRow.order_id]
        );
        const existingRefs: ServiceOrderReservationRef[] = Array.isArray(
          orderRefRow.rows[0]?.reservation_refs
        )
          ? (orderRefRow.rows[0].reservation_refs as ServiceOrderReservationRef[])
          : [];
        if (!existingRefs.some((r) => r.id === String(createdRes.id))) {
          existingRefs.push({
            id: String(createdRes.id),
            reservation_code: String(createdRes.reservation_code),
            site_id: String(ticketRow.site_id),
            site_code: String(ticketRow.site_code),
            site_name: String(ticketRow.site_name),
          });
          await client.query(
            `UPDATE service_orders
             SET reservation_refs = $2::jsonb,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [ticketRow.order_id, JSON.stringify(existingRefs)]
          );
        }

        convertedIds.push(ticketId);
        createdReservationCodes.push(String(createdRes.reservation_code));
      }

      await client.query('COMMIT');
      return {
        converted_count: convertedIds.length,
        converted_ticket_ids: convertedIds,
        created_reservation_codes: createdReservationCodes,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async listPickupTickets(
    filters: WarehousePickupTicketListFilters = {}
  ): Promise<WarehousePickupTicketListResponse> {
    await this.convertOverduePickupTicketsEod();

    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(filters.limit) || 20));
    const offset = (page - 1) * limit;

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.status && filters.status !== 'ALL') {
      const statusParts = String(filters.status)
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const invalid = statusParts.find(
        (s) => !(WAREHOUSE_PICKUP_TICKET_STATUSES as readonly string[]).includes(s)
      );
      if (invalid || statusParts.length === 0) {
        throw new AppHttpError(
          400,
          `Status tiket tidak valid. Gunakan: ${WAREHOUSE_PICKUP_TICKET_STATUSES.join(', ')}.`,
          'INVALID_TICKET_STATUS'
        );
      }
      if (statusParts.length === 1) {
        params.push(statusParts[0]);
        conditions.push(`wpt.status = $${params.length}`);
      } else {
        params.push(statusParts);
        conditions.push(`wpt.status = ANY($${params.length}::text[])`);
      }
    }

    if (filters.dateFrom && filters.dateFrom.trim()) {
      const raw = filters.dateFrom.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(`wpt.created_at >= $${params.length}::timestamptz`);
      }
    }

    if (filters.dateTo && filters.dateTo.trim()) {
      const raw = filters.dateTo.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59.999`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(`wpt.created_at <= $${params.length}::timestamptz`);
      }
    }

    if (filters.siteId && filters.siteId.trim()) {
      const trimmedSite = filters.siteId.trim();
      params.push(trimmedSite);
      if (isValidUuid(trimmedSite)) {
        conditions.push(`wpt.site_id = $${params.length}`);
      } else {
        conditions.push(`UPPER(BTRIM(ss.code)) = UPPER(BTRIM($${params.length}))`);
      }
    }

    if (filters.orderId && filters.orderId.trim()) {
      if (!isValidUuid(filters.orderId.trim())) {
        throw new AppHttpError(400, 'Format orderId tidak valid.', 'INVALID_SERVICE_ORDER_ID');
      }
      params.push(filters.orderId.trim());
      conditions.push(`wpt.order_id = $${params.length}`);
    }

    if (filters.search && filters.search.trim()) {
      params.push(`%${filters.search.trim().toLowerCase()}%`);
      const idx = params.length;
      conditions.push(`(
        LOWER(wpt.ticket_code) LIKE $${idx}
        OR LOWER(so.queue_code) LIKE $${idx}
        OR LOWER(COALESCE(so.customer_name, '')) LIKE $${idx}
        OR LOWER(COALESCE(so.customer_phone, '')) LIKE $${idx}
        OR LOWER(COALESCE(wpt.receiver_name, '')) LIKE $${idx}
      )`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const listParams = [...params, limit, offset];

    const [countRes, summaryRes, bySiteRes, rowsRes] = await Promise.all([
      pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM warehouse_pickup_tickets wpt
         JOIN service_orders so ON so.id = wpt.order_id
         JOIN storage_sites ss ON ss.id = wpt.site_id
         ${whereClause}`,
        params
      ),
      pool.query<{
        pending_pickup_count: number;
        partial_pickup_count: number;
        completed_today_count: number;
        completed_count: number;
        cancelled_count: number;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'PENDING_PICKUP')::int AS pending_pickup_count,
           COUNT(*) FILTER (WHERE status = 'PARTIAL_PICKUP')::int AS partial_pickup_count,
           COUNT(*) FILTER (
             WHERE status = 'COMPLETED'
               AND (picked_up_at AT TIME ZONE 'Asia/Jakarta')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date
           )::int AS completed_today_count,
           COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_count,
           COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled_count
         FROM warehouse_pickup_tickets`
      ),
      pool.query<WarehousePickupTicketSiteSummary>(
        `SELECT
           ss.id AS site_id,
           ss.code AS site_code,
           ss.name AS site_name,
           COUNT(wpt.id) FILTER (WHERE wpt.status = 'PENDING_PICKUP')::int AS pending_pickup_count,
           COUNT(wpt.id) FILTER (WHERE wpt.status = 'PARTIAL_PICKUP')::int AS partial_pickup_count,
           COUNT(wpt.id) FILTER (
             WHERE wpt.status = 'COMPLETED'
               AND (wpt.picked_up_at AT TIME ZONE 'Asia/Jakarta')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date
           )::int AS completed_today_count
         FROM storage_sites ss
         LEFT JOIN warehouse_pickup_tickets wpt ON wpt.site_id = ss.id
         WHERE (ss.site_type = 'WAREHOUSE' AND ss.is_active = TRUE)
            OR wpt.id IS NOT NULL
         GROUP BY ss.id, ss.code, ss.name, ss.site_type
         HAVING ss.site_type = 'WAREHOUSE'
             OR COUNT(wpt.id) FILTER (WHERE wpt.status IN ('PENDING_PICKUP', 'PARTIAL_PICKUP')) > 0
         ORDER BY (COUNT(wpt.id) FILTER (WHERE wpt.status IN ('PENDING_PICKUP', 'PARTIAL_PICKUP'))) DESC, ss.name ASC`
      ),
      pool.query(
        `SELECT
          wpt.*,
          so.queue_code,
          so.customer_name,
          so.customer_phone,
          ss.code AS site_code,
          ss.name AS site_name,
          hu.full_name AS handed_by_name,
          cr.reservation_code AS converted_reservation_code
         FROM warehouse_pickup_tickets wpt
         JOIN service_orders so ON so.id = wpt.order_id
         JOIN storage_sites ss ON ss.id = wpt.site_id
         LEFT JOIN users hu ON hu.id = wpt.handed_by
         LEFT JOIN stock_reservations cr ON cr.id = wpt.converted_reservation_id
         ${whereClause}
         ORDER BY
           CASE
             WHEN wpt.status IN ('PENDING_PICKUP', 'PARTIAL_PICKUP') THEN 0
             ELSE 1
           END ASC,
           wpt.created_at DESC
         LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams
      ),
    ]);

    const sumRow = summaryRes.rows[0];
    const summary: WarehousePickupTicketSummary = {
      pending_pickup_count: Number(sumRow?.pending_pickup_count || 0),
      partial_pickup_count: Number(sumRow?.partial_pickup_count || 0),
      completed_today_count: Number(sumRow?.completed_today_count || 0),
      completed_count: Number(sumRow?.completed_count || 0),
      cancelled_count: Number(sumRow?.cancelled_count || 0),
      by_site: bySiteRes.rows.map((row) => ({
        site_id: String(row.site_id),
        site_code: String(row.site_code),
        site_name: String(row.site_name),
        pending_pickup_count: Number(row.pending_pickup_count || 0),
        partial_pickup_count: Number(row.partial_pickup_count || 0),
        completed_today_count: Number(row.completed_today_count || 0),
      })),
    };

    const mapped = rowsRes.rows.map(mapTicketRow);
    const enriched = await this.enrichTicketsWithHandovers(mapped);

    return {
      data: enriched,
      total: Number.parseInt(countRes.rows[0]?.total || '0', 10),
      page,
      limit,
      summary,
    };
  }

  static async getPickupTicketByCode(
    rawCode: string,
    db: Pool | PoolClient = pool
  ): Promise<WarehousePickupTicket | null> {
    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    if (!code) {
      throw new AppHttpError(400, 'Kode tiket ambil wajib diisi.', 'INVALID_PICKUP_TICKET_CODE');
    }

    if (db === pool) {
      await this.convertOverduePickupTicketsEod();
    }

    const res = await db.query(
      `SELECT
        wpt.*,
        so.queue_code,
        so.customer_name,
        so.customer_phone,
        ss.code AS site_code,
        ss.name AS site_name,
        hu.full_name AS handed_by_name,
        cr.reservation_code AS converted_reservation_code
       FROM warehouse_pickup_tickets wpt
       JOIN service_orders so ON so.id = wpt.order_id
       JOIN storage_sites ss ON ss.id = wpt.site_id
       LEFT JOIN users hu ON hu.id = wpt.handed_by
       LEFT JOIN stock_reservations cr ON cr.id = wpt.converted_reservation_id
       WHERE UPPER(BTRIM(wpt.ticket_code)) = UPPER(BTRIM($1))
       LIMIT 1`,
      [code]
    );

    if (res.rowCount === 0) return null;
    const [enriched] = await this.enrichTicketsWithHandovers([mapTicketRow(res.rows[0])], db);
    return enriched;
  }

  static async handoverPickupTicket(
    idOrCode: string,
    input: HandoverPickupTicketRequest,
    actor: ServiceOrderActor,
    idempotencyOpts?: { key?: string; userId?: string | null }
  ): Promise<WarehousePickupTicket> {
    const trimmed = typeof idOrCode === 'string' ? idOrCode.trim() : '';
    if (!trimmed) {
      throw new AppHttpError(400, 'ID atau kode tiket ambil wajib diisi.', 'INVALID_PICKUP_TICKET_ID');
    }

    await this.convertOverduePickupTicketsEod();

    const receiverName = input?.receiver_name?.trim()?.slice(0, 150) || null;
    const photoUrl = input?.photo_url?.trim() || null;
    const notesInput = input?.notes !== undefined ? input.notes?.trim() || null : null;

    if (input?.items !== undefined) {
      if (!Array.isArray(input.items) || input.items.length === 0) {
        throw new AppHttpError(
          400,
          'Daftar item handover tidak boleh kosong. Hapus field items untuk mengambil seluruh sisa.',
          'EMPTY_HANDOVER_ITEMS'
        );
      }
    }

    const idempotencyKey = validateOptionalIdempotencyKey(idempotencyOpts?.key);
    const idempotencyUserId = idempotencyOpts?.userId || actor.userId || null;
    const idempotencyScope = 'pickup_ticket_handover';
    const normalizedItemsForHash = Array.isArray(input?.items)
      ? [...input.items]
          .map((it) => ({
            order_item_id: String(it?.order_item_id || '').trim(),
            qty_unit: roundQty6(Number(it?.qty_unit)),
          }))
          .sort((a, b) => a.order_item_id.localeCompare(b.order_item_id))
      : null;

    const requestHash =
      idempotencyKey && idempotencyUserId
        ? computeRequestHash({
            ticket: trimmed,
            receiver_name: receiverName,
            photo_url: photoUrl,
            notes: notesInput,
            items: normalizedItemsForHash,
          })
        : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (idempotencyKey && idempotencyUserId && requestHash) {
        const idemCheck = await acquireAndCheckIdempotency<WarehousePickupTicket>(client, {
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
        ? 'wpt.id = $1'
        : 'UPPER(BTRIM(wpt.ticket_code)) = UPPER(BTRIM($1))';

      const ticketRes = await client.query(
        `SELECT wpt.*, so.queue_code, ss.name AS site_name,
                cr.reservation_code AS converted_reservation_code
         FROM warehouse_pickup_tickets wpt
         JOIN service_orders so ON so.id = wpt.order_id
         JOIN storage_sites ss ON ss.id = wpt.site_id
         LEFT JOIN stock_reservations cr ON cr.id = wpt.converted_reservation_id
         WHERE ${whereSql}
         FOR UPDATE OF wpt`,
        [trimmed]
      );

      if (ticketRes.rowCount === 0) {
        throw new AppHttpError(404, 'Tiket ambil gudang tidak ditemukan.', 'PICKUP_TICKET_NOT_FOUND');
      }

      const ticket = ticketRes.rows[0];
      if (ticket.converted_reservation_id) {
        throw new AppHttpError(
          409,
          `Tiket ${ticket.ticket_code} sudah dikonversi otomatis ke Reservasi ${ticket.converted_reservation_code || ''}. Lanjutkan pengambilan melalui menu Reservasi.`.trim(),
          'PICKUP_TICKET_CONVERTED_TO_RESERVATION'
        );
      }

      if (ticket.status !== 'PENDING_PICKUP' && ticket.status !== 'PARTIAL_PICKUP') {
        throw new AppHttpError(
          409,
          `Tiket ${ticket.ticket_code} sudah berstatus ${ticket.status} dan tidak dapat diproses lagi.`,
          'INVALID_PICKUP_TICKET_STATUS'
        );
      }

      const ticketItems: WarehousePickupTicketItem[] = Array.isArray(ticket.items)
        ? ticket.items
        : [];
      if (ticketItems.length === 0) {
        throw new AppHttpError(
          400,
          `Tiket ${ticket.ticket_code} tidak memiliki daftar barang untuk dikeluarkan.`,
          'EMPTY_PICKUP_TICKET_ITEMS'
        );
      }

      const pickedRes = await client.query<{
        order_item_id: string;
        qty_unit: string;
        qty_base: string;
      }>(
        `SELECT hi.order_item_id,
                COALESCE(SUM(hi.qty_unit), 0)::text AS qty_unit,
                COALESCE(SUM(hi.qty_base), 0)::text AS qty_base
         FROM warehouse_pickup_handover_items hi
         JOIN warehouse_pickup_handovers h ON h.id = hi.handover_id
         WHERE h.ticket_id = $1
         GROUP BY hi.order_item_id`,
        [ticket.id]
      );

      const pickedUnitMap = new Map<string, number>();
      const pickedBaseMap = new Map<string, number>();
      for (const p of pickedRes.rows) {
        pickedUnitMap.set(String(p.order_item_id), roundQty6(Number(p.qty_unit || 0)));
        pickedBaseMap.set(String(p.order_item_id), roundStockQty(Number(p.qty_base || 0)));
      }

      const itemById = new Map<string, WarehousePickupTicketItem>();
      const remainingUnitMap = new Map<string, number>();
      const remainingBaseMap = new Map<string, number>();
      for (const it of ticketItems) {
        const oid = String(it.order_item_id);
        const orderedUnit = roundQty6(Number(it.qty_unit || 0));
        const orderedBase = roundStockQty(Number(it.qty_base || 0));
        itemById.set(oid, it);
        remainingUnitMap.set(oid, Math.max(0, roundQty6(orderedUnit - (pickedUnitMap.get(oid) || 0))));
        remainingBaseMap.set(oid, Math.max(0, roundStockQty(orderedBase - (pickedBaseMap.get(oid) || 0))));
      }

      const handoverPlan: Array<{
        item: WarehousePickupTicketItem;
        qtyUnit: number;
        qtyBase: number;
      }> = [];

      if (input?.items === undefined) {
        for (const it of ticketItems) {
          const oid = String(it.order_item_id);
          const remUnit = remainingUnitMap.get(oid) || 0;
          const remBase = remainingBaseMap.get(oid) || 0;
          if (remBase <= 0 || remUnit <= 0) continue;
          handoverPlan.push({ item: it, qtyUnit: remUnit, qtyBase: remBase });
        }
      } else {
        const seenOrderItemIds = new Set<string>();
        for (const raw of input.items) {
          const oid = typeof raw?.order_item_id === 'string' ? raw.order_item_id.trim() : '';
          const item = itemById.get(oid);
          if (!item) {
            throw new AppHttpError(
              400,
              `order_item_id "${oid}" tidak ditemukan pada tiket ${ticket.ticket_code}.`,
              'INVALID_HANDOVER_ITEM'
            );
          }
          if (seenOrderItemIds.has(oid)) {
            throw new AppHttpError(
              400,
              `Duplikat order_item_id "${oid}" pada permintaan handover.`,
              'DUPLICATE_HANDOVER_ITEM'
            );
          }
          seenOrderItemIds.add(oid);

          const qtyUnit = roundQty6(Number(raw?.qty_unit));
          if (!Number.isFinite(qtyUnit) || qtyUnit <= 0) {
            throw new AppHttpError(
              400,
              `Jumlah serah terima untuk "${item.product_name || item.unit_name}" harus lebih besar dari 0.`,
              'INVALID_HANDOVER_QTY'
            );
          }

          const remUnit = remainingUnitMap.get(oid) || 0;
          const remBase = remainingBaseMap.get(oid) || 0;
          if (qtyUnit > remUnit + 1e-6) {
            throw new AppHttpError(
              400,
              `Jumlah serah terima (${qtyUnit} ${item.unit_name}) melebihi sisa (${remUnit} ${item.unit_name}) untuk "${item.product_name || oid}".`,
              'HANDOVER_QTY_EXCEEDS_REMAINING'
            );
          }

          const convFactor = Number(item.conversion_factor || 1) > 0 ? Number(item.conversion_factor) : 1;
          const isTakingAll = Math.abs(qtyUnit - remUnit) <= 1e-6;
          const qtyBase = isTakingAll
            ? remBase
            : Math.min(remBase, roundStockQty(qtyUnit * convFactor));
          if (qtyBase <= 0) {
            throw new AppHttpError(
              400,
              `Kuantitas dasar hasil konversi harus lebih besar dari 0 untuk "${item.product_name || oid}".`,
              'INVALID_HANDOVER_QTY'
            );
          }

          handoverPlan.push({ item, qtyUnit: isTakingAll ? remUnit : qtyUnit, qtyBase });
        }
      }

      if (handoverPlan.length === 0) {
        throw new AppHttpError(
          409,
          `Tiket ${ticket.ticket_code} tidak memiliki sisa barang untuk diserahkan.`,
          'NO_REMAINING_PICKUP_ITEMS'
        );
      }

      // Hitung nomor trip berikutnya
      const tripRes = await client.query<{ next_trip: number }>(
        `SELECT (COALESCE(MAX(trip_number), 0) + 1)::int AS next_trip
         FROM warehouse_pickup_handovers
         WHERE ticket_id = $1`,
        [ticket.id]
      );
      const tripNumber = Number(tripRes.rows[0]?.next_trip || 1);

      const handoverId = generateUUIDv7();
      await client.query(
        `INSERT INTO warehouse_pickup_handovers (
           id, ticket_id, trip_number, receiver_name, photo_url, notes,
           handed_by, handed_by_name, handed_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)`,
        [
          handoverId,
          ticket.id,
          tripNumber,
          receiverName,
          photoUrl,
          notesInput,
          actor.userId || null,
          actor.fullName,
        ]
      );

      for (const plan of handoverPlan) {
        const oid = String(plan.item.order_item_id);
        const convFactor = Number(plan.item.conversion_factor || 1) > 0 ? Number(plan.item.conversion_factor) : 1;

        await client.query(
          `INSERT INTO warehouse_pickup_handover_items (
             id, handover_id, order_item_id, variant_id, unit_name,
             conversion_factor, qty_unit, qty_base
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            generateUUIDv7(),
            handoverId,
            oid,
            String(plan.item.variant_id),
            String(plan.item.unit_name),
            convFactor,
            plan.qtyUnit,
            plan.qtyBase,
          ]
        );

        await SiteStockService.mutateSiteStock(client, {
          variantId: String(plan.item.variant_id),
          siteId: String(ticket.site_id),
          allowInactiveSite: true,
          softHoldDelta: -plan.qtyBase,
          currentDelta: -plan.qtyBase,
          allowNegativeIfUnverified: true,
          movement: {
            movementType: 'SALE_DEDUCT',
            referenceNo: String(ticket.ticket_code),
            notes: `Pengeluaran gudang trip #${tripNumber} tiket ${ticket.ticket_code} (Nota ${ticket.queue_code}) di ${ticket.site_name}${
              receiverName ? ` — Pengambil: ${receiverName}` : ''
            }`,
            createdBy: actor.fullName,
            userId: actor.userId,
          },
        });

        remainingBaseMap.set(
          oid,
          Math.max(0, roundStockQty((remainingBaseMap.get(oid) || 0) - plan.qtyBase))
        );
      }

      const hasRemaining = Array.from(remainingBaseMap.values()).some((rem) => rem > 0);
      const nextStatus: WarehousePickupTicketStatus = hasRemaining ? 'PARTIAL_PICKUP' : 'COMPLETED';

      await client.query(
        `UPDATE warehouse_pickup_tickets
         SET status = $2::text,
             picked_up_at = CASE WHEN $2::text = 'COMPLETED' THEN CURRENT_TIMESTAMP ELSE picked_up_at END,
             handed_by = $3,
             receiver_name = COALESCE($4, receiver_name),
             photo_url = COALESCE($5, photo_url),
             notes = COALESCE($6, notes),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [ticket.id, nextStatus, actor.userId || null, receiverName, photoUrl, notesInput]
      );

      const updated = (await this.getPickupTicketByCode(String(ticket.ticket_code), client))!;

      if (idempotencyKey && idempotencyUserId && requestHash) {
        await saveIdempotencyResult(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
          statusCode: 200,
          responseBody: updated,
        });
      }

      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async completePickupTicket(
    idOrCode: string,
    input: CompletePickupTicketRequest,
    actor: ServiceOrderActor,
    idempotencyOpts?: { key?: string; userId?: string | null }
  ): Promise<WarehousePickupTicket> {
    return this.handoverPickupTicket(
      idOrCode,
      {
        receiver_name: input?.receiver_name,
        photo_url: input?.photo_url,
        notes: input?.notes,
      },
      actor,
      idempotencyOpts
    );
  }
}

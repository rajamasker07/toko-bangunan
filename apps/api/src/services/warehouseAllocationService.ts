import type { PoolClient } from 'pg';
import type {
  CartSoftHold,
  CartSoftHoldMutationResponse,
  ClearCartSoftHoldsRequest,
  ItemAllocationResult,
  ReleaseCartSoftHoldRequest,
  ReleaseCartSoftHoldResponse,
  ReserveCartSoftHoldRequest,
  StorageSiteType,
  UpdateCartSoftHoldQtyRequest,
  WarehouseAllocationItem,
} from '@sahabat/shared';
import { pool } from '../config/db.js';
import { AppHttpError } from '../utils/errors.js';
import { generateUUIDv7 } from '../utils/uuid.js';

const DEFAULT_SOFT_HOLD_TTL_MINUTES = 120;
const ROUND_EPSILON = 1e-9;

function roundQty(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface SiteStockCandidate {
  site_id: string;
  site_code: string;
  site_name: string;
  site_type?: StorageSiteType;
  available_qty_base: number;
}

/**
 * Hitung alokasi gudang secara deterministik:
 * 1. Single best-fit: pilih 1 gudang dengan available >= qty paling rendah.
 * 2. Split: jika tidak ada 1 gudang cukup, ambil dari available terendah ke tinggi hingga qty terpenuhi.
 */
export function computeBestFitAllocation(
  variantId: string,
  candidates: SiteStockCandidate[],
  requestedQtyBase: number
): ItemAllocationResult {
  const reqQty = roundQty(requestedQtyBase);
  const eligible = candidates
    .map((c) => ({ ...c, available_qty_base: roundQty(Math.max(0, c.available_qty_base)) }))
    .filter((c) => c.available_qty_base > 0)
    .sort((a, b) => {
      if (a.available_qty_base !== b.available_qty_base) {
        return a.available_qty_base - b.available_qty_base;
      }
      const codeCmp = a.site_code.localeCompare(b.site_code);
      if (codeCmp !== 0) return codeCmp;
      return a.site_id.localeCompare(b.site_id);
    });

  const bestSingle = eligible.find((c) => c.available_qty_base + ROUND_EPSILON >= reqQty);
  if (bestSingle) {
    return {
      variant_id: variantId,
      requested_qty_base: reqQty,
      allocated_qty_base: reqQty,
      shortage_qty_base: 0,
      is_split: false,
      allocations: [
        {
          site_id: bestSingle.site_id,
          site_code: bestSingle.site_code,
          site_name: bestSingle.site_name,
          site_type: bestSingle.site_type,
          qty_base: reqQty,
        },
      ],
    };
  }

  let remaining = reqQty;
  const allocations: WarehouseAllocationItem[] = [];
  for (const site of eligible) {
    if (remaining <= ROUND_EPSILON) break;
    const take = roundQty(Math.min(remaining, site.available_qty_base));
    if (take <= 0) continue;
    allocations.push({
      site_id: site.site_id,
      site_code: site.site_code,
      site_name: site.site_name,
      site_type: site.site_type,
      qty_base: take,
    });
    remaining = roundQty(remaining - take);
  }

  const allocated = roundQty(reqQty - remaining);
  const shortage = roundQty(Math.max(0, remaining));
  return {
    variant_id: variantId,
    requested_qty_base: reqQty,
    allocated_qty_base: allocated,
    shortage_qty_base: shortage,
    is_split: allocations.length > 1,
    allocations,
  };
}

/**
 * Kelompokkan hasil alokasi beberapa item berdasarkan site_id untuk pembentukan tiket pengambilan.
 */
export function groupAllocationsBySite<
  T extends { variant_id: string; allocations: WarehouseAllocationItem[] },
>(items: T[]): Map<string, Array<{ variant_id: string; allocation: WarehouseAllocationItem }>> {
  const grouped = new Map<
    string,
    Array<{ variant_id: string; allocation: WarehouseAllocationItem }>
  >();
  for (const item of items) {
    for (const allocation of item.allocations) {
      const bucket = grouped.get(allocation.site_id) || [];
      bucket.push({ variant_id: item.variant_id, allocation });
      grouped.set(allocation.site_id, bucket);
    }
  }
  return grouped;
}

async function getSoftHoldTtlMinutes(client: PoolClient): Promise<number> {
  const res = await client.query(
    `SELECT value FROM store_settings WHERE key = 'service_order_config' LIMIT 1`
  );
  const raw = res.rows[0]?.value?.soft_hold_ttl_minutes;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.floor(parsed);
  }
  return DEFAULT_SOFT_HOLD_TTL_MINUTES;
}

function mapHoldRow(row: any): CartSoftHold {
  return {
    id: row.id,
    cart_session_id: row.cart_session_id,
    user_id: row.user_id ?? null,
    variant_id: row.variant_id,
    site_id: row.site_id,
    site_code: row.site_code ?? undefined,
    site_name: row.site_name ?? undefined,
    qty_base: Number(row.qty_base),
    status: row.status,
    expires_at: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
    released_at:
      row.released_at instanceof Date
        ? row.released_at.toISOString()
        : row.released_at ?? null,
    committed_at:
      row.committed_at instanceof Date
        ? row.committed_at.toISOString()
        : row.committed_at ?? null,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

function assertPositiveQty(qtyBase: number): number {
  const qty = Number(qtyBase);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new AppHttpError(400, 'qty_base harus berupa angka lebih dari 0.', 'INVALID_QTY');
  }
  return roundQty(qty);
}

function assertRequiredString(value: unknown, field: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    throw new AppHttpError(400, `${field} wajib diisi.`, 'VALIDATION_ERROR');
  }
  return trimmed;
}

export class WarehouseAllocationService {
  /**
   * Alokasikan stok untuk 1 varian di dalam transaksi DB.
   * Menggunakan FOR UPDATE pada site_variant_stocks dengan urutan site_id konsisten agar bebas deadlock.
   */
  static async allocateWarehouses(
    client: PoolClient,
    params: {
      variant_id: string;
      qty_base: number;
      exclude_cart_session_id?: string;
    }
  ): Promise<ItemAllocationResult> {
    const variantId = assertRequiredString(params.variant_id, 'variant_id');
    const qtyBase = assertPositiveQty(params.qty_base);
    const excludeSession = params.exclude_cart_session_id?.trim() || null;

    const stockRes = await client.query(
      `SELECT
         svs.site_id,
         ss.code AS site_code,
         ss.name AS site_name,
         ss.site_type,
         (svs.current_stock - svs.reserved_stock - svs.soft_hold_stock)::float8 AS physical_available
       FROM site_variant_stocks svs
       INNER JOIN storage_sites ss ON ss.id = svs.site_id
       WHERE svs.variant_id = $1
         AND ss.is_active = TRUE
         AND ss.allow_auto_allocation = TRUE
       ORDER BY svs.site_id ASC
       FOR UPDATE OF svs`,
      [variantId]
    );

    if ((stockRes.rowCount ?? 0) === 0) {
      throw new AppHttpError(
        409,
        'Stok tidak mencukupi: tidak ada gudang aktif dengan alokasi otomatis untuk varian ini.',
        'INSUFFICIENT_STOCK',
        { variant_id: variantId, requested_qty_base: qtyBase, allocated_qty_base: 0, shortage_qty_base: qtyBase }
      );
    }

    const holdRes = await client.query(
      `SELECT site_id, COALESCE(SUM(qty_base), 0)::float8 AS held_qty
       FROM cart_soft_holds
       WHERE variant_id = $1
         AND status = 'ACTIVE'
         AND expires_at > NOW()
         AND ($2::varchar IS NULL OR cart_session_id <> $2)
       GROUP BY site_id`,
      [variantId, excludeSession]
    );

    const heldBySite = new Map<string, number>();
    for (const row of holdRes.rows) {
      heldBySite.set(row.site_id, Number(row.held_qty) || 0);
    }

    const candidates: SiteStockCandidate[] = stockRes.rows.map((row) => ({
      site_id: row.site_id,
      site_code: row.site_code,
      site_name: row.site_name,
      site_type: row.site_type,
      available_qty_base: Number(row.physical_available) - (heldBySite.get(row.site_id) || 0),
    }));

    const result = computeBestFitAllocation(variantId, candidates, qtyBase);
    if (result.shortage_qty_base > 0) {
      throw new AppHttpError(
        409,
        `Stok tidak mencukupi. Diminta ${result.requested_qty_base}, tersedia ${result.allocated_qty_base}.`,
        'INSUFFICIENT_STOCK',
        result
      );
    }

    return result;
  }

  /**
   * Reserve atau re-allocate soft hold keranjang secara atomik.
   */
  static async reserveCartSoftHold(
    payload: ReserveCartSoftHoldRequest | UpdateCartSoftHoldQtyRequest,
    userId: string | null = null
  ): Promise<CartSoftHoldMutationResponse> {
    const cartSessionId = assertRequiredString(payload.cart_session_id, 'cart_session_id');
    const variantId = assertRequiredString(payload.variant_id, 'variant_id');
    const qtyBase = assertPositiveQty(payload.qty_base);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const allocation = await this.allocateWarehouses(client, {
        variant_id: variantId,
        qty_base: qtyBase,
        exclude_cart_session_id: cartSessionId,
      });

      // Lepas hold aktif lama untuk pasangan (cart_session_id, variant_id)
      await client.query(
        `UPDATE cart_soft_holds
         SET status = 'RELEASED', released_at = NOW(), updated_at = NOW()
         WHERE cart_session_id = $1 AND variant_id = $2 AND status = 'ACTIVE'`,
        [cartSessionId, variantId]
      );

      const ttlMinutes = await getSoftHoldTtlMinutes(client);
      const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

      const holds: CartSoftHold[] = [];
      for (const item of allocation.allocations) {
        const id = generateUUIDv7();
        const insertRes = await client.query(
          `INSERT INTO cart_soft_holds (
             id, cart_session_id, user_id, variant_id, site_id, qty_base, status, expires_at
           ) VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7)
           RETURNING *`,
          [id, cartSessionId, userId, variantId, item.site_id, item.qty_base, expiresAt]
        );
        holds.push({
          ...mapHoldRow(insertRes.rows[0]),
          site_code: item.site_code,
          site_name: item.site_name,
        });
      }

      await client.query('COMMIT');
      return {
        cart_session_id: cartSessionId,
        variant_id: variantId,
        ttl_minutes: ttlMinutes,
        expires_at: expiresAt.toISOString(),
        allocation,
        holds,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  static async updateCartSoftHoldQty(
    payload: UpdateCartSoftHoldQtyRequest,
    userId: string | null = null
  ): Promise<CartSoftHoldMutationResponse> {
    return this.reserveCartSoftHold(payload, userId);
  }

  static async releaseCartSoftHold(
    payload: ReleaseCartSoftHoldRequest
  ): Promise<ReleaseCartSoftHoldResponse> {
    const cartSessionId = assertRequiredString(payload.cart_session_id, 'cart_session_id');
    const variantId = assertRequiredString(payload.variant_id, 'variant_id');

    const res = await pool.query(
      `UPDATE cart_soft_holds
       SET status = 'RELEASED', released_at = NOW(), updated_at = NOW()
       WHERE cart_session_id = $1 AND variant_id = $2 AND status = 'ACTIVE'`,
      [cartSessionId, variantId]
    );

    return {
      cart_session_id: cartSessionId,
      variant_id: variantId,
      released_count: res.rowCount ?? 0,
    };
  }

  static async clearCartSoftHolds(
    payload: ClearCartSoftHoldsRequest
  ): Promise<ReleaseCartSoftHoldResponse> {
    const cartSessionId = assertRequiredString(payload.cart_session_id, 'cart_session_id');

    const res = await pool.query(
      `UPDATE cart_soft_holds
       SET status = 'RELEASED', released_at = NOW(), updated_at = NOW()
       WHERE cart_session_id = $1 AND status = 'ACTIVE'`,
      [cartSessionId]
    );

    return {
      cart_session_id: cartSessionId,
      released_count: res.rowCount ?? 0,
    };
  }

  static async listCartSoftHolds(cartSessionId: string): Promise<CartSoftHold[]> {
    const session = assertRequiredString(cartSessionId, 'cart_session_id');
    const res = await pool.query(
      `SELECT h.*, ss.code AS site_code, ss.name AS site_name
       FROM cart_soft_holds h
       LEFT JOIN storage_sites ss ON ss.id = h.site_id
       WHERE h.cart_session_id = $1 AND h.status = 'ACTIVE' AND h.expires_at > NOW()
       ORDER BY h.created_at ASC`,
      [session]
    );
    return res.rows.map(mapHoldRow);
  }

  static async releaseExpiredCartSoftHolds(): Promise<{ expired_count: number }> {
    const res = await pool.query(
      `UPDATE cart_soft_holds
       SET status = 'EXPIRED', released_at = NOW(), updated_at = NOW()
       WHERE status = 'ACTIVE' AND expires_at <= NOW()`
    );
    return { expired_count: res.rowCount ?? 0 };
  }

  /**
   * Commit soft hold keranjang dalam transaksi DB yang sama dengan checkout.
   */
  static async commitCartSoftHolds(
    client: PoolClient,
    params: { cart_session_id: string; variant_ids?: string[] }
  ): Promise<CartSoftHold[]> {
    const cartSessionId = assertRequiredString(params.cart_session_id, 'cart_session_id');
    const variantIds = params.variant_ids?.filter(Boolean) || [];

    const res =
      variantIds.length > 0
        ? await client.query(
            `UPDATE cart_soft_holds
             SET status = 'COMMITTED', committed_at = NOW(), updated_at = NOW()
             WHERE cart_session_id = $1
               AND variant_id = ANY($2::uuid[])
               AND status = 'ACTIVE'
             RETURNING *`,
            [cartSessionId, variantIds]
          )
        : await client.query(
            `UPDATE cart_soft_holds
             SET status = 'COMMITTED', committed_at = NOW(), updated_at = NOW()
             WHERE cart_session_id = $1
               AND status = 'ACTIVE'
             RETURNING *`,
            [cartSessionId]
          );

    return res.rows.map(mapHoldRow);
  }
}

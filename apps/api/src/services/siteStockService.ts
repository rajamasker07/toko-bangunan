import type { PoolClient } from 'pg';
import { roundStockQty } from '@sahabat/shared/decimal';
import type { SiteVariantStock, StorageSiteType } from '@sahabat/shared/types';
import { pool } from '../config/db.js';
import { AppHttpError } from '../utils/errors.js';
import { isValidUuid } from '../utils/idempotency.js';
import { logger } from '../utils/logger.js';
import { generateUUIDv7 } from '../utils/uuid.js';

export interface ResolvedTargetSite {
  id: string;
  code: string;
  name: string;
  site_type: StorageSiteType;
  is_default: boolean;
  is_active: boolean;
}

export interface SiteStockSnapshot {
  id: string;
  site_id: string;
  variant_id: string;
  current_stock: number;
  reserved_stock: number;
  soft_hold_stock: number;
  available_stock: number;
  is_stock_verified: boolean;
  stock_verified_at: string | null;
  stock_verified_by: string | null;
}

export interface VariantAggregateStockSnapshot {
  current_stock: number;
  reserved_stock: number;
  soft_hold_stock: number;
  available_stock: number;
}

export interface LockedVariantMeta {
  id: string;
  product_id: string;
  product_name: string;
  variant_name: string;
  sku: string | null;
  barcode: string | null;
  current_stock: number;
  reserved_stock: number;
}

export interface MutateSiteStockMovementInput {
  id?: string;
  movementType: string;
  referenceNo?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  userId?: string | null;
  /**
   * Opsional: override nilai quantity_change pada stock_movements
   * (mis. 0 pada RESERVATION_HOLD / RESERVATION_RELEASE yang hanya memindahkan reserved_stock).
   */
  quantityChangeOverride?: number;
}

export interface MutateSiteStockParams {
  variantId: string;
  /** ID atau kode lokasi penyimpanan; bila kosong otomatis fallback ke lokasi default aktif. */
  siteId?: string | null;
  /** Gunakan bila caller sudah me-resolve targetSite di awal transaksi multi-item. */
  targetSite?: ResolvedTargetSite;
  /** Izinkan lokasi nonaktif untuk operasi pembalikan/void/release dokumen lama. */
  allowInactiveSite?: boolean;
  /** Mode absolut per lokasi (untuk mode SET / STOCK_OPNAME). */
  setCurrentStock?: number;
  /** Mode delta stok fisik lokasi (+ restock/void, - issue/subtract/pickup). */
  currentDelta?: number;
  /** Mode delta reserved_stock lokasi (+ hold, - pickup/release). */
  reservedDelta?: number;
  /** Mode delta soft_hold_stock lokasi (+ order hold, - confirm/cancel). */
  softHoldDelta?: number;
  /**
   * Jika true, lewati pemeriksaan stok akhir < (reserved_stock + soft_hold_stock).
   * Digunakan untuk mode ADD (pemulihan defisit lama), RESERVATION_PICKUP, dan RESERVATION_RELEASE.
   */
  skipReservedFloorCheck?: boolean;
  /**
   * Jika true dan lokasi berstatus Belum Opname (is_stock_verified = FALSE),
   * izinkan current_stock turun menjadi negatif serta lewati blokir reserved/soft-hold
   * khusus untuk jalur transaksi penjualan (Nota P-..., Tiket PKP-..., Reservasi TTP-..., Kupon KPT-...).
   */
  allowNegativeIfUnverified?: boolean;
  /** Bila diisi, otomatis mencatat baris audit ke stock_movements beserta site_id. */
  movement?: MutateSiteStockMovementInput | null;
}

export interface MutateSiteStockResult {
  site: ResolvedTargetSite;
  variant: LockedVariantMeta;
  siteBefore: SiteStockSnapshot;
  siteAfter: SiteStockSnapshot;
  aggregateBefore: {
    current_stock: number;
    reserved_stock: number;
  };
  aggregateAfter: VariantAggregateStockSnapshot;
  currentChange: number;
  reservedChange: number;
  softHoldChange: number;
  movementId: string | null;
}

function mapResolvedSiteRow(row: any): ResolvedTargetSite {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    site_type: row.site_type as StorageSiteType,
    is_default: Boolean(row.is_default),
    is_active: Boolean(row.is_active),
  };
}

function toSiteSnapshot(row: any): SiteStockSnapshot {
  const current = roundStockQty(Number(row.current_stock || 0));
  const reserved = roundStockQty(Number(row.reserved_stock || 0));
  const softHold = roundStockQty(Number(row.soft_hold_stock || 0));
  return {
    id: String(row.id),
    site_id: String(row.site_id),
    variant_id: String(row.variant_id),
    current_stock: current,
    reserved_stock: reserved,
    soft_hold_stock: softHold,
    available_stock: roundStockQty(current - reserved - softHold),
    is_stock_verified: Boolean(row.is_stock_verified),
    stock_verified_at: row.stock_verified_at
      ? new Date(row.stock_verified_at).toISOString()
      : null,
    stock_verified_by: row.stock_verified_by ? String(row.stock_verified_by) : null,
  };
}

export function validateOptionalSiteIdentifier(
  raw: unknown,
  fieldName = 'site_id'
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new AppHttpError(
      400,
      `Format lokasi penyimpanan (${fieldName}) harus berupa teks ID atau kode lokasi.`,
      'INVALID_SITE_ID'
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 64) {
    throw new AppHttpError(
      400,
      `Nilai lokasi penyimpanan (${fieldName}) maksimal 64 karakter.`,
      'INVALID_SITE_ID'
    );
  }
  return trimmed;
}

export function buildVariantSiteStocksSubquerySql(variantAlias = 'pv'): string {
  return `COALESCE(
    (
      SELECT json_agg(
        json_build_object(
          'site_id', ss.id,
          'site_code', ss.code,
          'site_name', ss.name,
          'site_type', ss.site_type,
          'site_is_default', ss.is_default,
          'variant_id', ${variantAlias}.id,
          'current_stock', ROUND(COALESCE(svs.current_stock, 0), 2),
          'reserved_stock', ROUND(COALESCE(svs.reserved_stock, 0), 2),
          'soft_hold_stock', ROUND(COALESCE(svs.soft_hold_stock, 0), 2),
          'available_stock', ROUND(
            COALESCE(svs.current_stock, 0) - COALESCE(svs.reserved_stock, 0) - COALESCE(svs.soft_hold_stock, 0),
            2
          ),
          'is_stock_verified', COALESCE(svs.is_stock_verified, FALSE),
          'stock_verified_at', svs.stock_verified_at,
          'stock_verified_by', svs.stock_verified_by
        )
        ORDER BY ss.is_default DESC, (ss.site_type = 'MAIN_STORE') DESC, ss.name ASC
      )
      FROM storage_sites ss
      LEFT JOIN site_variant_stocks svs
        ON svs.site_id = ss.id AND svs.variant_id = ${variantAlias}.id
      WHERE ss.is_active = TRUE
    ),
    '[]'::json
  )`;
}

export function normalizeSiteStocksArray(raw: unknown, variantId?: string): SiteVariantStock[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item: any) => {
    const current = roundStockQty(Number(item?.current_stock || 0));
    const reserved = roundStockQty(Number(item?.reserved_stock || 0));
    const softHold = roundStockQty(Number(item?.soft_hold_stock || 0));
    const available =
      item?.available_stock !== undefined
        ? roundStockQty(Number(item.available_stock))
        : roundStockQty(current - reserved - softHold);
    return {
      site_id: String(item.site_id),
      ...(item.site_code !== undefined ? { site_code: String(item.site_code) } : {}),
      ...(item.site_name !== undefined ? { site_name: String(item.site_name) } : {}),
      ...(item.site_type !== undefined ? { site_type: item.site_type as StorageSiteType } : {}),
      ...(item.site_is_default !== undefined
        ? { site_is_default: Boolean(item.site_is_default) }
        : {}),
      variant_id: String(item.variant_id || variantId || ''),
      current_stock: current,
      reserved_stock: reserved,
      soft_hold_stock: softHold,
      available_stock: available,
      is_stock_verified: Boolean(item?.is_stock_verified),
      stock_verified_at: item?.stock_verified_at
        ? new Date(item.stock_verified_at).toISOString()
        : null,
      stock_verified_by: item?.stock_verified_by ? String(item.stock_verified_by) : null,
    };
  });
}

export class SiteStockService {
  /**
   * Me-resolve lokasi penyimpanan target dari UUID atau kode lokasi (case-insensitive).
   * Bila siteIdOrCode tidak dikirim, otomatis memakai lokasi default aktif (is_default = TRUE).
   */
  static async resolveTargetSite(
    client: PoolClient,
    siteIdOrCode?: string | null,
    opts?: { allowInactive?: boolean }
  ): Promise<ResolvedTargetSite> {
    const trimmed = typeof siteIdOrCode === 'string' ? siteIdOrCode.trim() : '';

    if (trimmed) {
      const whereExpr = isValidUuid(trimmed)
        ? 'id = $1'
        : 'UPPER(BTRIM(code)) = UPPER(BTRIM($1))';

      const res = await client.query(
        `SELECT id, code, name, site_type, is_default, is_active
         FROM storage_sites
         WHERE ${whereExpr}
         LIMIT 1`,
        [trimmed]
      );

      if (res.rowCount === 0) {
        throw new AppHttpError(
          404,
          `Lokasi penyimpanan "${trimmed}" tidak ditemukan.`,
          'SITE_NOT_FOUND'
        );
      }

      const site = mapResolvedSiteRow(res.rows[0]);
      if (!site.is_active && !opts?.allowInactive) {
        throw new AppHttpError(
          400,
          `Lokasi penyimpanan "${site.name}" (${site.code}) sedang tidak aktif dan tidak dapat menerima mutasi stok baru.`,
          'SITE_INACTIVE'
        );
      }
      return site;
    }

    const defaultRes = await client.query(
      `SELECT id, code, name, site_type, is_default, is_active
       FROM storage_sites
       WHERE is_default = TRUE AND is_active = TRUE
       LIMIT 1`
    );

    if (defaultRes.rowCount === 0) {
      throw new AppHttpError(
        500,
        'Lokasi penyimpanan default belum tersedia atau tidak aktif di sistem.',
        'DEFAULT_SITE_MISSING'
      );
    }

    return mapResolvedSiteRow(defaultRes.rows[0]);
  }

  /**
   * Memastikan baris site_variant_stocks tersedia & dikunci FOR UPDATE.
   * CATATAN DEADLOCK SAFETY: product_variants WAJIB sudah dikunci FOR UPDATE sebelum memanggil fungsi ini.
   * Sekaligus merekonsiliasi selisih agregat bila ada alur legacy/impor/skrip yang mengubah product_variants langsung.
   */
  static async ensureAndLockSiteStock(
    client: PoolClient,
    siteId: string,
    variantId: string,
    lockedVariant?: { current_stock?: number | string; reserved_stock?: number | string }
  ): Promise<SiteStockSnapshot> {
    let allRowsRes = await client.query(
      `SELECT * FROM site_variant_stocks
       WHERE variant_id = $1
       ORDER BY site_id ASC
       FOR UPDATE`,
      [variantId]
    );

    const pvCurrent =
      lockedVariant?.current_stock !== undefined
        ? roundStockQty(Number(lockedVariant.current_stock || 0))
        : null;
    const pvReserved =
      lockedVariant?.reserved_stock !== undefined
        ? roundStockQty(Math.max(0, Number(lockedVariant.reserved_stock || 0)))
        : null;

    if (allRowsRes.rowCount === 0) {
      // Varian belum memiliki baris site_variant_stocks sama sekali (mis. dari import CSV / restrukturisasi)
      if ((pvCurrent !== null && pvCurrent !== 0) || (pvReserved !== null && pvReserved > 0)) {
        const defRes = await client.query(
          `SELECT id FROM storage_sites WHERE is_default = TRUE LIMIT 1`
        );
        const fallbackSiteId = (defRes.rows[0]?.id as string | undefined) || siteId;
        await client.query(
          `INSERT INTO site_variant_stocks (
             id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT (site_id, variant_id) DO NOTHING`,
          [generateUUIDv7(), fallbackSiteId, variantId, pvCurrent ?? 0, pvReserved ?? 0]
        );
      }

      await client.query(
        `INSERT INTO site_variant_stocks (
           id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock, created_at, updated_at
         ) VALUES ($1, $2, $3, 0, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT (site_id, variant_id) DO NOTHING`,
        [generateUUIDv7(), siteId, variantId]
      );
    } else {
      // Rekonsiliasi drift bila product_variants diubah langsung di luar SiteStockService
      if (pvCurrent !== null && pvReserved !== null) {
        let sumCurrent = 0;
        let sumReserved = 0;
        for (const r of allRowsRes.rows) {
          sumCurrent += Number(r.current_stock || 0);
          sumReserved += Number(r.reserved_stock || 0);
        }
        const diffCurrent = roundStockQty(pvCurrent - roundStockQty(sumCurrent));
        const diffReserved = roundStockQty(pvReserved - roundStockQty(sumReserved));

        if (Math.abs(diffCurrent) > 0.001 || Math.abs(diffReserved) > 0.001) {
          const defRes = await client.query(
            `SELECT id FROM storage_sites WHERE is_default = TRUE LIMIT 1`
          );
          const defSiteId = defRes.rows[0]?.id as string | undefined;
          const anchorRow =
            allRowsRes.rows.find((r: any) => String(r.site_id) === defSiteId) ||
            allRowsRes.rows.find((r: any) => String(r.site_id) === siteId) ||
            allRowsRes.rows[0];

          if (anchorRow) {
            const rawNextAnchorCurrent = Number(anchorRow.current_stock || 0) + diffCurrent;
            const nextAnchorCurrent = roundStockQty(
              anchorRow.is_stock_verified
                ? Math.max(0, rawNextAnchorCurrent)
                : rawNextAnchorCurrent
            );
            const nextAnchorReserved = roundStockQty(
              Math.max(0, Number(anchorRow.reserved_stock || 0) + diffReserved)
            );
            await client.query(
              `UPDATE site_variant_stocks
               SET current_stock = $1,
                   reserved_stock = $2,
                   updated_at = CURRENT_TIMESTAMP
               WHERE id = $3`,
              [nextAnchorCurrent, nextAnchorReserved, anchorRow.id]
            );
          }
        }
      }

      const hasTarget = allRowsRes.rows.some((r: any) => String(r.site_id) === siteId);
      if (!hasTarget) {
        await client.query(
          `INSERT INTO site_variant_stocks (
             id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock, created_at, updated_at
           ) VALUES ($1, $2, $3, 0, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT (site_id, variant_id) DO NOTHING`,
          [generateUUIDv7(), siteId, variantId]
        );
      }
    }

    allRowsRes = await client.query(
      `SELECT * FROM site_variant_stocks
       WHERE site_id = $1 AND variant_id = $2
       FOR UPDATE`,
      [siteId, variantId]
    );

    return toSiteSnapshot(allRowsRes.rows[0]);
  }

  /**
   * Membaca snapshot saldo lokasi dengan penguncian berurutan (product_variants -> site_variant_stocks).
   */
  static async lockVariantAndGetSiteStock(
    client: PoolClient,
    variantId: string,
    siteId: string
  ): Promise<{ variant: LockedVariantMeta; siteStock: SiteStockSnapshot }> {
    const variantRes = await client.query(
      `SELECT pv.id, pv.product_id, p.name AS product_name, pv.variant_name,
              pv.sku, pv.barcode, pv.current_stock, pv.reserved_stock
       FROM product_variants pv
       JOIN products p ON p.id = pv.product_id
       WHERE pv.id = $1
       FOR UPDATE OF pv`,
      [variantId]
    );

    if (variantRes.rowCount === 0) {
      throw new AppHttpError(404, 'Varian produk tidak ditemukan.', 'VARIANT_NOT_FOUND');
    }

    const vRow = variantRes.rows[0];
    const variant: LockedVariantMeta = {
      id: String(vRow.id),
      product_id: String(vRow.product_id),
      product_name: String(vRow.product_name),
      variant_name: String(vRow.variant_name),
      sku: vRow.sku ?? null,
      barcode: vRow.barcode ?? null,
      current_stock: roundStockQty(Number(vRow.current_stock || 0)),
      reserved_stock: roundStockQty(Number(vRow.reserved_stock || 0)),
    };

    const siteStock = await this.ensureAndLockSiteStock(client, siteId, variantId, vRow);
    return { variant, siteStock };
  }

  /**
   * Menghitung ulang SUM(current_stock) & SUM(reserved_stock) dari seluruh site_variant_stocks
   * dan menyinkronkannya ke kolom agregat product_variants dalam transaksi ACID yang sama.
   */
  static async syncVariantAggregateStock(
    client: PoolClient,
    variantId: string
  ): Promise<VariantAggregateStockSnapshot> {
    const sumRes = await client.query(
      `SELECT
         COALESCE(SUM(current_stock), 0) AS total_current_stock,
         COALESCE(SUM(reserved_stock), 0) AS total_reserved_stock,
         COALESCE(SUM(soft_hold_stock), 0) AS total_soft_hold_stock
       FROM site_variant_stocks
       WHERE variant_id = $1`,
      [variantId]
    );

    const totalCurrent = roundStockQty(Number(sumRes.rows[0]?.total_current_stock || 0));
    const totalReserved = roundStockQty(Number(sumRes.rows[0]?.total_reserved_stock || 0));
    const totalSoftHold = roundStockQty(Number(sumRes.rows[0]?.total_soft_hold_stock || 0));

    await client.query(
      `UPDATE product_variants
       SET current_stock = $1,
           reserved_stock = $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $3`,
      [totalCurrent, totalReserved, variantId]
    );

    return {
      current_stock: totalCurrent,
      reserved_stock: totalReserved,
      soft_hold_stock: totalSoftHold,
      available_stock: roundStockQty(totalCurrent - totalReserved - totalSoftHold),
    };
  }

  /**
   * Mutasi stok per lokasi secara transaksional:
   * 1. Lock product_variants FOR UPDATE
   * 2. Upsert & lock site_variant_stocks FOR UPDATE
   * 3. Validasi guardrail stok lokasi (>= 0 & >= reserved + soft_hold)
   * 4. Update site_variant_stocks
   * 5. Re-sync agregat product_variants = SUM(site_variant_stocks)
   * 6. Catat stock_movements beserta site_id (bila movement disertakan)
   */
  static async mutateSiteStock(
    client: PoolClient,
    params: MutateSiteStockParams
  ): Promise<MutateSiteStockResult> {
    const site =
      params.targetSite ||
      (await this.resolveTargetSite(client, params.siteId, {
        allowInactive: params.allowInactiveSite,
      }));

    const { variant, siteStock: siteBefore } = await this.lockVariantAndGetSiteStock(
      client,
      params.variantId,
      site.id
    );

    const aggregateBefore = {
      current_stock: variant.current_stock,
      reserved_stock: variant.reserved_stock,
    };

    const prevSiteCurrent = siteBefore.current_stock;
    const prevSiteReserved = siteBefore.reserved_stock;
    const prevSiteSoftHold = siteBefore.soft_hold_stock;

    let newSiteCurrent: number;
    let currentChange: number;

    if (params.setCurrentStock !== undefined) {
      newSiteCurrent = roundStockQty(params.setCurrentStock);
      currentChange = roundStockQty(newSiteCurrent - prevSiteCurrent);
    } else {
      currentChange = roundStockQty(params.currentDelta ?? 0);
      newSiteCurrent = roundStockQty(prevSiteCurrent + currentChange);
    }

    const rawReservedDelta = roundStockQty(params.reservedDelta ?? 0);
    const newSiteReserved =
      rawReservedDelta < 0
        ? Math.max(0, roundStockQty(prevSiteReserved + rawReservedDelta))
        : roundStockQty(prevSiteReserved + rawReservedDelta);
    const reservedChange = roundStockQty(newSiteReserved - prevSiteReserved);

    const rawSoftHoldDelta = roundStockQty(params.softHoldDelta ?? 0);
    const newSiteSoftHold =
      rawSoftHoldDelta < 0
        ? Math.max(0, roundStockQty(prevSiteSoftHold + rawSoftHoldDelta))
        : roundStockQty(prevSiteSoftHold + rawSoftHoldDelta);
    const softHoldChange = roundStockQty(newSiteSoftHold - prevSiteSoftHold);

    const isUnverifiedRecoveryOrRelease =
      !siteBefore.is_stock_verified &&
      params.setCurrentStock === undefined &&
      currentChange >= 0 &&
      reservedChange <= 0 &&
      softHoldChange <= 0;
    const canBypassNegative = Boolean(
      !siteBefore.is_stock_verified &&
        (params.allowNegativeIfUnverified || isUnverifiedRecoveryOrRelease)
    );

    if (!canBypassNegative && newSiteCurrent < 0) {
      throw new AppHttpError(
        400,
        `Stok di lokasi ${site.name} (${site.code}) tidak boleh bernilai negatif! (Stok saat ini: ${prevSiteCurrent}, Pengurangan: ${Math.abs(currentChange)})`,
        'NEGATIVE_STOCK_NOT_ALLOWED'
      );
    }

    const totalHeldAfter = roundStockQty(newSiteReserved + newSiteSoftHold);
    if (
      !canBypassNegative &&
      !params.skipReservedFloorCheck &&
      totalHeldAfter > 0 &&
      newSiteCurrent < totalHeldAfter
    ) {
      const availableBefore = Math.max(
        0,
        roundStockQty(prevSiteCurrent - prevSiteReserved - prevSiteSoftHold)
      );
      throw new AppHttpError(
        400,
        `Stok akhir di ${site.name} (${newSiteCurrent}) tidak boleh kurang dari stok yang sedang ditahan/dititipkan pelanggan (${totalHeldAfter}). Stok fisik lokasi saat ini: ${prevSiteCurrent}, stok bebas tersedia: ${availableBefore}. Selesaikan pengambilan atau batalkan reservasi terkait terlebih dahulu.`,
        'STOCK_BELOW_RESERVED'
      );
    }

    const updatedSiteRes = await client.query(
      `UPDATE site_variant_stocks
       SET current_stock = $1,
           reserved_stock = $2,
           soft_hold_stock = $3,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $4
       RETURNING *`,
      [newSiteCurrent, newSiteReserved, newSiteSoftHold, siteBefore.id]
    );

    const siteAfter = toSiteSnapshot(updatedSiteRes.rows[0]);
    const aggregateAfter = await this.syncVariantAggregateStock(client, params.variantId);

    let movementId: string | null = null;
    if (params.movement) {
      movementId = params.movement.id || generateUUIDv7();
      const recordedChange =
        params.movement.quantityChangeOverride !== undefined
          ? roundStockQty(params.movement.quantityChangeOverride)
          : currentChange;
      const creator = (params.movement.createdBy || 'Admin').slice(0, 100);
      const refNo = params.movement.referenceNo ? params.movement.referenceNo.slice(0, 100) : null;
      const notes = params.movement.notes ? params.movement.notes.slice(0, 1000) : null;

      await client.query(
        `INSERT INTO stock_movements (
           id, product_id, variant_id, site_id, movement_type,
           previous_stock, quantity_change, current_stock,
           reference_no, notes, created_by, user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          movementId,
          variant.product_id,
          variant.id,
          site.id,
          params.movement.movementType,
          prevSiteCurrent,
          recordedChange,
          newSiteCurrent,
          refNo,
          notes,
          creator,
          params.movement.userId || null,
        ]
      );
    }

    return {
      site,
      variant,
      siteBefore,
      siteAfter,
      aggregateBefore,
      aggregateAfter,
      currentChange,
      reservedChange,
      softHoldChange,
      movementId,
    };
  }

  /**
   * Menginisialisasi saldo awal varian baru di site_variant_stocks (default site bila siteId tidak dikirim),
   * menyinkronkan agregat product_variants, dan opsional mencatat stock_movements INITIAL_STOCK.
   */
  static async initializeVariantSiteStock(
    client: PoolClient,
    params: {
      productId: string;
      variantId: string;
      initialStock: number;
      siteId?: string | null;
      targetSite?: ResolvedTargetSite;
      recordMovementIfPositive?: boolean;
      referenceNo?: string | null;
      notes?: string | null;
      createdBy?: string | null;
      userId?: string | null;
    }
  ): Promise<{ site: ResolvedTargetSite; movementId: string | null }> {
    const site = params.targetSite || (await this.resolveTargetSite(client, params.siteId));
    const initialQty = roundStockQty(Math.max(0, Number(params.initialStock || 0)));

    await client.query(
      `INSERT INTO site_variant_stocks (
         id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT (site_id, variant_id)
       DO UPDATE SET current_stock = EXCLUDED.current_stock, updated_at = CURRENT_TIMESTAMP`,
      [generateUUIDv7(), site.id, params.variantId, initialQty]
    );

    await this.syncVariantAggregateStock(client, params.variantId);

    let movementId: string | null = null;
    const shouldRecord =
      params.recordMovementIfPositive !== false && initialQty > 0;
    if (shouldRecord) {
      movementId = generateUUIDv7();
      await client.query(
        `INSERT INTO stock_movements (
           id, product_id, variant_id, site_id, movement_type,
           previous_stock, quantity_change, current_stock,
           reference_no, notes, created_by, user_id
         ) VALUES ($1, $2, $3, $4, 'INITIAL_STOCK', 0, $5, $5, $6, $7, $8, $9)`,
        [
          movementId,
          params.productId,
          params.variantId,
          site.id,
          initialQty,
          params.referenceNo ?? 'INIT',
          params.notes ?? 'Stok awal pendaftaran produk',
          (params.createdBy || 'Admin').slice(0, 100),
          params.userId || null,
        ]
      );
    }

    return { site, movementId };
  }

  /**
   * Mereset status verifikasi opname suatu varian di satu lokasi kembali ke Belum Opname (is_stock_verified = FALSE).
   * Berguna bila Admin ingin membuka sementara blokir stok minus untuk hitung ulang stok fisik lokasi tersebut.
   */
  static async resetSiteStockVerification(params: {
    variantId: string;
    siteId?: string | null;
    actorName?: string | null;
    userId?: string | null;
    reason?: string | null;
  }): Promise<{
    site: ResolvedTargetSite;
    variant: LockedVariantMeta;
    siteBefore: SiteStockSnapshot;
    siteAfter: SiteStockSnapshot;
  }> {
    const trimmedVariantId = typeof params.variantId === 'string' ? params.variantId.trim() : '';
    if (!isValidUuid(trimmedVariantId)) {
      throw new AppHttpError(400, 'ID varian (variant_id) tidak valid.', 'INVALID_VARIANT_ID');
    }
    const cleanSiteId = validateOptionalSiteIdentifier(params.siteId, 'site_id');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const site = await this.resolveTargetSite(client, cleanSiteId);
      const { variant, siteStock: siteBefore } = await this.lockVariantAndGetSiteStock(
        client,
        trimmedVariantId,
        site.id
      );

      const updatedRes = await client.query(
        `UPDATE site_variant_stocks
         SET is_stock_verified = FALSE,
             stock_verified_at = NULL,
             stock_verified_by = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [siteBefore.id]
      );

      const siteAfter = toSiteSnapshot(updatedRes.rows[0]);
      await client.query('COMMIT');

      logger.info(
        'STOCK',
        `Status verifikasi stok direset ke Belum Opname untuk "${variant.product_name} - ${variant.variant_name}" di ${site.name} (${site.code})`,
        {
          variant_id: variant.id,
          site_id: site.id,
          site_code: site.code,
          was_verified: siteBefore.is_stock_verified,
          current_stock: siteAfter.current_stock,
          actor: params.actorName || 'Admin',
          user_id: params.userId || null,
          reason: params.reason?.trim() || null,
        }
      );

      return { site, variant, siteBefore, siteAfter };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

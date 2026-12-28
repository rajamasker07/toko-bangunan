import type { PoolClient } from 'pg';
import { roundQty } from '@sahabat/shared/decimal';
import type {
  CreateStorageSiteRequest,
  SiteVariantStock,
  StorageSite,
  StorageSiteListFilters,
  StorageSiteType,
  UpdateStorageSiteRequest,
} from '@sahabat/shared/types';
import { pool, query } from '../config/db.js';
import { AppHttpError } from '../utils/errors.js';
import { isValidUuid } from '../utils/idempotency.js';
import { generateUUIDv7 } from '../utils/uuid.js';

function mapSiteRow(row: any): StorageSite {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    site_type: row.site_type as StorageSiteType,
    is_default: Boolean(row.is_default),
    is_active: Boolean(row.is_active),
    allow_auto_allocation: row.allow_auto_allocation !== false,
    address: row.address ?? null,
    notes: row.notes ?? null,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : '',
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : '',
    ...(row.variant_count !== undefined ? { variant_count: Number(row.variant_count) || 0 } : {}),
    ...(row.in_stock_variant_count !== undefined
      ? { in_stock_variant_count: Number(row.in_stock_variant_count) || 0 }
      : {}),
    ...(row.total_current_stock !== undefined
      ? { total_current_stock: roundQty(Number(row.total_current_stock) || 0) }
      : {}),
    ...(row.total_reserved_stock !== undefined
      ? { total_reserved_stock: roundQty(Number(row.total_reserved_stock) || 0) }
      : {}),
    ...(row.total_soft_hold_stock !== undefined
      ? { total_soft_hold_stock: roundQty(Number(row.total_soft_hold_stock) || 0) }
      : {}),
    ...(row.location_count !== undefined
      ? { location_count: Number(row.location_count) || 0 }
      : {}),
  };
}

function mapSiteStockRow(row: any): SiteVariantStock {
  const currentStock = roundQty(Number(row.current_stock) || 0);
  const reservedStock = roundQty(Number(row.reserved_stock) || 0);
  const softHoldStock = roundQty(Number(row.soft_hold_stock) || 0);
  const availableStock = roundQty(currentStock - reservedStock - softHoldStock);

  return {
    ...(row.id ? { id: row.id } : {}),
    site_id: row.site_id,
    ...(row.site_code !== undefined ? { site_code: row.site_code } : {}),
    ...(row.site_name !== undefined ? { site_name: row.site_name } : {}),
    ...(row.site_type !== undefined ? { site_type: row.site_type as StorageSiteType } : {}),
    ...(row.site_is_default !== undefined
      ? { site_is_default: Boolean(row.site_is_default) }
      : {}),
    variant_id: row.variant_id,
    ...(row.product_id !== undefined ? { product_id: row.product_id } : {}),
    ...(row.product_name !== undefined ? { product_name: row.product_name } : {}),
    ...(row.variant_name !== undefined ? { variant_name: row.variant_name } : {}),
    ...(row.sku !== undefined ? { sku: row.sku } : {}),
    ...(row.base_unit !== undefined ? { base_unit: row.base_unit } : {}),
    current_stock: currentStock,
    reserved_stock: reservedStock,
    soft_hold_stock: softHoldStock,
    available_stock: availableStock,
    is_stock_verified: Boolean(row.is_stock_verified),
    stock_verified_at: row.stock_verified_at
      ? new Date(row.stock_verified_at).toISOString()
      : null,
    stock_verified_by: row.stock_verified_by ? String(row.stock_verified_by) : null,
    ...(row.updated_at ? { updated_at: new Date(row.updated_at).toISOString() } : {}),
  };
}

export class StorageSiteService {
  static async listSites(filters: StorageSiteListFilters = {}): Promise<StorageSite[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.search && filters.search.trim()) {
      params.push(`%${filters.search.trim()}%`);
      conditions.push(`(s.code ILIKE $${params.length} OR s.name ILIKE $${params.length})`);
    }
    if (filters.siteType) {
      params.push(filters.siteType);
      conditions.push(`s.site_type = $${params.length}`);
    }
    if (typeof filters.isActive === 'boolean') {
      params.push(filters.isActive);
      conditions.push(`s.is_active = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const res = await query(
      `
      SELECT
        s.*,
        COALESCE(stk.variant_count, 0)::int AS variant_count,
        COALESCE(stk.in_stock_variant_count, 0)::int AS in_stock_variant_count,
        COALESCE(stk.total_current_stock, 0)::numeric AS total_current_stock,
        COALESCE(stk.total_reserved_stock, 0)::numeric AS total_reserved_stock,
        COALESCE(stk.total_soft_hold_stock, 0)::numeric AS total_soft_hold_stock,
        COALESCE(loc.location_count, 0)::int AS location_count
      FROM storage_sites s
      LEFT JOIN (
        SELECT
          site_id,
          COUNT(*)::int AS variant_count,
          COUNT(*) FILTER (WHERE current_stock > 0)::int AS in_stock_variant_count,
          COALESCE(SUM(current_stock), 0) AS total_current_stock,
          COALESCE(SUM(reserved_stock), 0) AS total_reserved_stock,
          COALESCE(SUM(soft_hold_stock), 0) AS total_soft_hold_stock
        FROM site_variant_stocks
        GROUP BY site_id
      ) stk ON stk.site_id = s.id
      LEFT JOIN (
        SELECT site_id, COUNT(*)::int AS location_count
        FROM warehouse_locations
        WHERE site_id IS NOT NULL
        GROUP BY site_id
      ) loc ON loc.site_id = s.id
      ${whereClause}
      ORDER BY
        s.is_default DESC,
        (s.site_type = 'MAIN_STORE') DESC,
        s.is_active DESC,
        s.created_at ASC
      `,
      params
    );

    return res.rows.map(mapSiteRow);
  }

  static async getSiteByIdOrCode(idOrCode: string): Promise<StorageSite | null> {
    const trimmed = String(idOrCode || '').trim();
    if (!trimmed) return null;

    const whereExpr = isValidUuid(trimmed)
      ? 's.id = $1'
      : 'UPPER(BTRIM(s.code)) = UPPER(BTRIM($1))';

    const res = await query(
      `
      SELECT
        s.*,
        COALESCE(stk.variant_count, 0)::int AS variant_count,
        COALESCE(stk.in_stock_variant_count, 0)::int AS in_stock_variant_count,
        COALESCE(stk.total_current_stock, 0)::numeric AS total_current_stock,
        COALESCE(stk.total_reserved_stock, 0)::numeric AS total_reserved_stock,
        COALESCE(stk.total_soft_hold_stock, 0)::numeric AS total_soft_hold_stock,
        COALESCE(loc.location_count, 0)::int AS location_count
      FROM storage_sites s
      LEFT JOIN (
        SELECT
          site_id,
          COUNT(*)::int AS variant_count,
          COUNT(*) FILTER (WHERE current_stock > 0)::int AS in_stock_variant_count,
          COALESCE(SUM(current_stock), 0) AS total_current_stock,
          COALESCE(SUM(reserved_stock), 0) AS total_reserved_stock,
          COALESCE(SUM(soft_hold_stock), 0) AS total_soft_hold_stock
        FROM site_variant_stocks
        GROUP BY site_id
      ) stk ON stk.site_id = s.id
      LEFT JOIN (
        SELECT site_id, COUNT(*)::int AS location_count
        FROM warehouse_locations
        WHERE site_id IS NOT NULL
        GROUP BY site_id
      ) loc ON loc.site_id = s.id
      WHERE ${whereExpr}
      LIMIT 1
      `,
      [trimmed]
    );

    if (res.rowCount === 0) return null;
    return mapSiteRow(res.rows[0]);
  }

  static async getDefaultSite(client?: PoolClient): Promise<StorageSite> {
    const runner = client ?? pool;
    const res = await runner.query(
      `SELECT * FROM storage_sites WHERE is_default = TRUE AND is_active = TRUE LIMIT 1`
    );
    if (res.rowCount === 0) {
      throw new AppHttpError(
        500,
        'Lokasi penyimpanan default belum tersedia di sistem.',
        'DEFAULT_SITE_MISSING'
      );
    }
    return mapSiteRow(res.rows[0]);
  }

  static async getVariantSiteStocks(variantId: string): Promise<SiteVariantStock[]> {
    const res = await query(
      `
      SELECT
        svs.id,
        svs.site_id,
        s.code AS site_code,
        s.name AS site_name,
        s.site_type,
        s.is_default AS site_is_default,
        svs.variant_id,
        svs.current_stock,
        svs.reserved_stock,
        svs.soft_hold_stock,
        svs.is_stock_verified,
        svs.stock_verified_at,
        svs.stock_verified_by,
        svs.updated_at
      FROM site_variant_stocks svs
      JOIN storage_sites s ON s.id = svs.site_id
      WHERE svs.variant_id = $1
      ORDER BY s.is_default DESC, (s.site_type = 'MAIN_STORE') DESC, s.name ASC
      `,
      [variantId]
    );
    return res.rows.map(mapSiteStockRow);
  }

  static async listSiteStocks(
    siteIdOrCode: string,
    opts: { search?: string; onlyInStock?: boolean; limit?: number; offset?: number } = {}
  ): Promise<{
    site: StorageSite;
    total: number;
    limit: number;
    offset: number;
    items: SiteVariantStock[];
  }> {
    const site = await this.getSiteByIdOrCode(siteIdOrCode);
    if (!site) {
      throw new AppHttpError(404, 'Lokasi penyimpanan tidak ditemukan.', 'SITE_NOT_FOUND');
    }

    const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
    const offset = Math.max(Number(opts.offset) || 0, 0);

    const conditions: string[] = ['svs.site_id = $1'];
    const params: unknown[] = [site.id];

    if (opts.onlyInStock) {
      conditions.push('svs.current_stock > 0');
    }
    if (opts.search && opts.search.trim()) {
      params.push(`%${opts.search.trim()}%`);
      conditions.push(
        `(p.name ILIKE $${params.length} OR pv.variant_name ILIKE $${params.length} OR pv.sku ILIKE $${params.length} OR COALESCE(pv.barcode, '') ILIKE $${params.length})`
      );
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const countRes = await query(
      `
      SELECT COUNT(*)::int AS total
      FROM site_variant_stocks svs
      JOIN product_variants pv ON pv.id = svs.variant_id
      JOIN products p ON p.id = pv.product_id
      ${whereClause}
      `,
      params
    );

    const itemsRes = await query(
      `
      SELECT
        svs.id,
        svs.site_id,
        s.code AS site_code,
        s.name AS site_name,
        s.site_type,
        s.is_default AS site_is_default,
        svs.variant_id,
        p.id AS product_id,
        p.name AS product_name,
        pv.variant_name,
        pv.sku,
        COALESCE(bu.unit_name, 'Pcs') AS base_unit,
        svs.current_stock,
        svs.reserved_stock,
        svs.soft_hold_stock,
        svs.is_stock_verified,
        svs.stock_verified_at,
        svs.stock_verified_by,
        svs.updated_at
      FROM site_variant_stocks svs
      JOIN storage_sites s ON s.id = svs.site_id
      JOIN product_variants pv ON pv.id = svs.variant_id
      JOIN products p ON p.id = pv.product_id
      LEFT JOIN LATERAL (
        SELECT unit_name
        FROM variant_units
        WHERE variant_id = pv.id
        ORDER BY is_base_unit DESC, conversion_factor ASC
        LIMIT 1
      ) bu ON TRUE
      ${whereClause}
      ORDER BY p.name ASC, pv.variant_name ASC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
      `,
      [...params, limit, offset]
    );

    return {
      site,
      total: Number(countRes.rows[0]?.total) || 0,
      limit,
      offset,
      items: itemsRes.rows.map(mapSiteStockRow),
    };
  }

  static async createSite(input: CreateStorageSiteRequest): Promise<StorageSite> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const dupRes = await client.query(
        `SELECT id, name FROM storage_sites WHERE UPPER(BTRIM(code)) = UPPER(BTRIM($1)) LIMIT 1`,
        [input.code]
      );
      if ((dupRes.rowCount ?? 0) > 0) {
        throw new AppHttpError(
          409,
          `Kode lokasi "${input.code}" sudah dipakai oleh "${dupRes.rows[0].name}".`,
          'SITE_CODE_EXISTS'
        );
      }

      const isDefault = Boolean(input.is_default);
      const isActive = input.is_active === undefined ? true : Boolean(input.is_active);
      const allowAutoAllocation =
        input.allow_auto_allocation === undefined ? true : Boolean(input.allow_auto_allocation);

      if (isDefault) {
        await client.query(
          `UPDATE storage_sites SET is_default = FALSE, updated_at = CURRENT_TIMESTAMP WHERE is_default = TRUE`
        );
      }

      const id = generateUUIDv7();
      const insertRes = await client.query(
        `
        INSERT INTO storage_sites (
          id, code, name, site_type, is_default, is_active, allow_auto_allocation, address, notes, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
        RETURNING *
        `,
        [
          id,
          input.code,
          input.name,
          input.site_type,
          isDefault,
          isActive,
          allowAutoAllocation,
          input.address ?? null,
          input.notes ?? null,
        ]
      );

      await client.query('COMMIT');
      return mapSiteRow({
        ...insertRes.rows[0],
        variant_count: 0,
        in_stock_variant_count: 0,
        total_current_stock: 0,
        total_reserved_stock: 0,
        total_soft_hold_stock: 0,
        location_count: 0,
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async updateSite(id: string, input: UpdateStorageSiteRequest): Promise<StorageSite> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const trimmedId = String(id || '').trim();
      const whereExpr = isValidUuid(trimmedId)
        ? 'id = $1'
        : 'UPPER(BTRIM(code)) = UPPER(BTRIM($1))';

      const existingRes = await client.query(
        `SELECT * FROM storage_sites WHERE ${whereExpr} FOR UPDATE`,
        [trimmedId]
      );
      if (existingRes.rowCount === 0) {
        throw new AppHttpError(404, 'Lokasi penyimpanan tidak ditemukan.', 'SITE_NOT_FOUND');
      }

      const existing = existingRes.rows[0];
      const nextCode = input.code ?? existing.code;
      const nextName = input.name ?? existing.name;
      const nextType = input.site_type ?? existing.site_type;
      const nextIsDefault =
        input.is_default !== undefined ? input.is_default : Boolean(existing.is_default);
      const nextIsActive =
        input.is_active !== undefined ? input.is_active : Boolean(existing.is_active);
      const nextAllowAutoAllocation =
        input.allow_auto_allocation !== undefined
          ? Boolean(input.allow_auto_allocation)
          : existing.allow_auto_allocation !== false;
      const nextAddress = input.address !== undefined ? input.address : existing.address;
      const nextNotes = input.notes !== undefined ? input.notes : existing.notes;

      if (input.code !== undefined) {
        const dupRes = await client.query(
          `SELECT id, name FROM storage_sites WHERE UPPER(BTRIM(code)) = UPPER(BTRIM($1)) AND id <> $2 LIMIT 1`,
          [nextCode, existing.id]
        );
        if ((dupRes.rowCount ?? 0) > 0) {
          throw new AppHttpError(
            409,
            `Kode lokasi "${nextCode}" sudah dipakai oleh "${dupRes.rows[0].name}".`,
            'SITE_CODE_EXISTS'
          );
        }
      }

      if (existing.is_default && input.is_default === false) {
        throw new AppHttpError(
          400,
          'Tidak dapat mencabut status default secara langsung. Tetapkan lokasi aktif lain sebagai default terlebih dahulu.',
          'CANNOT_UNSET_DEFAULT_SITE'
        );
      }

      if (nextIsDefault && !nextIsActive) {
        throw new AppHttpError(
          400,
          'Lokasi default tidak dapat dinonaktifkan. Alihkan status default ke lokasi lain terlebih dahulu.',
          existing.is_default ? 'CANNOT_DEACTIVATE_DEFAULT_SITE' : 'CANNOT_SET_INACTIVE_DEFAULT'
        );
      }

      if (existing.is_active && !nextIsActive) {
        const stockCheckRes = await client.query(
          `
          SELECT COUNT(*)::int AS active_rows
          FROM site_variant_stocks
          WHERE site_id = $1
            AND (current_stock > 0 OR reserved_stock > 0 OR soft_hold_stock > 0)
          `,
          [existing.id]
        );
        if (Number(stockCheckRes.rows[0]?.active_rows) > 0) {
          throw new AppHttpError(
            409,
            'Lokasi tidak dapat dinonaktifkan karena masih memiliki saldo stok fisik/reservasi/soft-hold aktif. Pindahkan stok terlebih dahulu.',
            'SITE_HAS_ACTIVE_STOCK'
          );
        }
      }

      if (nextIsDefault && !existing.is_default) {
        await client.query(
          `UPDATE storage_sites SET is_default = FALSE, updated_at = CURRENT_TIMESTAMP WHERE is_default = TRUE AND id <> $1`,
          [existing.id]
        );
      }

      await client.query(
        `
        UPDATE storage_sites
        SET code = $2,
            name = $3,
            site_type = $4,
            is_default = $5,
            is_active = $6,
            allow_auto_allocation = $7,
            address = $8,
            notes = $9,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
        `,
        [
          existing.id,
          nextCode,
          nextName,
          nextType,
          nextIsDefault,
          nextIsActive,
          nextAllowAutoAllocation,
          nextAddress ?? null,
          nextNotes ?? null,
        ]
      );

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const updated = await this.getSiteByIdOrCode(id);
    if (!updated) {
      throw new AppHttpError(404, 'Lokasi penyimpanan tidak ditemukan.', 'SITE_NOT_FOUND');
    }
    return updated;
  }
}

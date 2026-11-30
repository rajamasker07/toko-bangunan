import type { Pool, PoolClient } from 'pg';
import { pool, query } from '../config/db.js';
import { AppHttpError } from '../utils/errors.js';
import { isValidUuid } from '../utils/idempotency.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { roundStockQty } from '../validators/stockValidator.js';
import {
  validateAssignVariantLocationInput,
  validateCreateLocationInput,
  validateMoveVariantLocationInput,
  validateSyncVariantLocationsInput,
  validateUpdateLocationInput,
  type WarehouseLocationType,
} from '../validators/warehouseLocationValidator.js';

export interface WarehouseLocationActor {
  userId: string;
  fullName: string;
}

export function buildLocationQrPayload(code: string): string {
  return `udsahabat://l/${String(code || '').trim().toUpperCase()}`;
}

export class WarehouseLocationService {
  /**
   * Ringkasan KPI Lokasi Gudang untuk Beranda & Direktori Lokasi
   */
  static async getSummary() {
    const res = await query(`
      SELECT
        COUNT(*) FILTER (WHERE wl.is_active = TRUE)::int AS active_locations_count,
        COUNT(*) FILTER (WHERE wl.is_active = FALSE)::int AS inactive_locations_count,
        COUNT(DISTINCT LOWER(BTRIM(wl.zone_group))) FILTER (
          WHERE wl.is_active = TRUE AND wl.zone_group IS NOT NULL AND BTRIM(wl.zone_group) <> ''
        )::int AS zone_groups_count,
        (
          SELECT COUNT(DISTINCT vl.variant_id)::int
          FROM variant_locations vl
          JOIN product_variants pv ON pv.id = vl.variant_id
          JOIN products p ON p.id = pv.product_id
          JOIN warehouse_locations loc ON loc.id = vl.location_id
          WHERE pv.is_active = TRUE AND p.is_active = TRUE AND loc.is_active = TRUE
        ) AS mapped_variants_count,
        (
          SELECT COUNT(*)::int
          FROM product_variants pv
          JOIN products p ON p.id = pv.product_id
          WHERE pv.is_active = TRUE
            AND p.is_active = TRUE
            AND NOT EXISTS (
              SELECT 1
              FROM variant_locations vl
              JOIN warehouse_locations loc ON loc.id = vl.location_id
              WHERE vl.variant_id = pv.id AND loc.is_active = TRUE
            )
        ) AS unmapped_variants_count
      FROM warehouse_locations wl
    `);

    const row = res.rows[0] || {};
    return {
      active_locations_count: Number(row.active_locations_count || 0),
      inactive_locations_count: Number(row.inactive_locations_count || 0),
      zone_groups_count: Number(row.zone_groups_count || 0),
      mapped_variants_count: Number(row.mapped_variants_count || 0),
      unmapped_variants_count: Number(row.unmapped_variants_count || 0),
    };
  }

  /**
   * Daftar seluruh lokasi rak / zona gudang beserta jumlah varian & indikator stok menipis/habis.
   */
  static async listLocations(filters?: {
    search?: string;
    locationType?: string;
    zoneGroup?: string;
    isActive?: boolean;
    limit?: number;
    offset?: number;
  }) {
    const params: any[] = [];
    const conditions: string[] = [];

    if (typeof filters?.isActive === 'boolean') {
      params.push(filters.isActive);
      conditions.push(`wl.is_active = $${params.length}`);
    }

    if (filters?.locationType && filters.locationType.toUpperCase() !== 'ALL') {
      params.push(filters.locationType.trim().toUpperCase());
      conditions.push(`wl.location_type = $${params.length}`);
    }

    if (filters?.zoneGroup && filters.zoneGroup.trim()) {
      params.push(filters.zoneGroup.trim());
      conditions.push(`LOWER(BTRIM(COALESCE(wl.zone_group, ''))) = LOWER(BTRIM($${params.length}))`);
    }

    if (filters?.search && filters.search.trim()) {
      params.push(`%${filters.search.trim()}%`);
      const p = `$${params.length}`;
      conditions.push(
        `(wl.code ILIKE ${p} OR wl.name ILIKE ${p} OR COALESCE(wl.zone_group, '') ILIKE ${p} OR COALESCE(wl.description, '') ILIKE ${p})`
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(filters?.limit) || 60, 1), 200);
    const offset = Math.max(Number(filters?.offset) || 0, 0);

    const countRes = await query(
      `SELECT COUNT(*)::int AS total FROM warehouse_locations wl ${whereClause}`,
      params
    );

    const rowsRes = await query(
      `SELECT
         wl.*,
         COUNT(vl.variant_id) FILTER (WHERE pv.is_active = TRUE AND p.is_active = TRUE)::int AS variant_count,
         COUNT(vl.variant_id) FILTER (
           WHERE pv.is_active = TRUE AND p.is_active = TRUE
             AND (pv.current_stock - COALESCE(pv.reserved_stock, 0)) <= 0
         )::int AS out_of_stock_variant_count,
         COUNT(vl.variant_id) FILTER (
           WHERE pv.is_active = TRUE AND p.is_active = TRUE
             AND (pv.current_stock - COALESCE(pv.reserved_stock, 0)) > 0
             AND (pv.current_stock - COALESCE(pv.reserved_stock, 0)) <= pv.min_stock
         )::int AS low_stock_variant_count
       FROM warehouse_locations wl
       LEFT JOIN variant_locations vl ON vl.location_id = wl.id
       LEFT JOIN product_variants pv ON pv.id = vl.variant_id
       LEFT JOIN products p ON p.id = pv.product_id
       ${whereClause}
       GROUP BY wl.id
       ORDER BY wl.is_active DESC, COALESCE(wl.zone_group, '') ASC, wl.code ASC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );

    const zoneGroupsRes = await query(`
      SELECT DISTINCT BTRIM(zone_group) AS zone_group
      FROM warehouse_locations
      WHERE zone_group IS NOT NULL AND BTRIM(zone_group) <> ''
      ORDER BY BTRIM(zone_group) ASC
    `);

    const items = rowsRes.rows.map((r: any) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      location_type: r.location_type as WarehouseLocationType,
      zone_group: r.zone_group ?? null,
      description: r.description ?? null,
      is_active: Boolean(r.is_active),
      qr_payload: buildLocationQrPayload(r.code),
      variant_count: Number(r.variant_count || 0),
      low_stock_variant_count: Number(r.low_stock_variant_count || 0),
      out_of_stock_variant_count: Number(r.out_of_stock_variant_count || 0),
      created_by_user_id: r.created_by_user_id ?? null,
      created_by_name: r.created_by_name,
      created_at: new Date(r.created_at).toISOString(),
      updated_at: new Date(r.updated_at).toISOString(),
    }));

    return {
      items,
      total: Number(countRes.rows[0]?.total || 0),
      limit,
      offset,
      zone_groups: zoneGroupsRes.rows.map((r: any) => r.zone_group as string),
    };
  }

  /**
   * Detail lengkap 1 lokasi gudang (UUID atau code rak/zona case-insensitive)
   * beserta daftar seluruh varian yang tersimpan di lokasi tersebut.
   */
  static async getLocationByIdOrCode(
    idOrCode: string,
    options?: { includeBuyPrice?: boolean; search?: string },
    runner: Pool | PoolClient = pool
  ) {
    const trimmed = String(idOrCode || '').trim();
    if (!trimmed) return null;

    const lookupSql = isValidUuid(trimmed)
      ? 'SELECT * FROM warehouse_locations WHERE id = $1 LIMIT 1'
      : 'SELECT * FROM warehouse_locations WHERE UPPER(BTRIM(code)) = UPPER(BTRIM($1)) LIMIT 1';

    const locRes = await runner.query(lookupSql, [trimmed]);
    const loc = locRes.rows[0];
    if (!loc) return null;

    const includeBuyPrice = options?.includeBuyPrice ?? false;
    const itemParams: any[] = [loc.id];
    let searchClause = '';
    if (options?.search && options.search.trim()) {
      itemParams.push(`%${options.search.trim()}%`);
      const p = `$${itemParams.length}`;
      searchClause = `AND (p.name ILIKE ${p} OR pv.variant_name ILIKE ${p} OR pv.sku ILIKE ${p} OR COALESCE(pv.barcode, '') ILIKE ${p} OR COALESCE(vl.placement_note, '') ILIKE ${p})`;
    }

    const variantsRes = await runner.query(
      `SELECT
         vl.id AS assignment_id,
         vl.is_primary,
         vl.placement_note,
         vl.updated_by_name,
         vl.updated_at AS assigned_at,
         pv.id AS variant_id,
         pv.product_id,
         pv.variant_name,
         pv.sku AS variant_sku,
         pv.barcode AS variant_barcode,
         pv.current_stock,
         COALESCE(pv.reserved_stock, 0) AS reserved_stock,
         pv.min_stock,
         pv.is_active AS variant_is_active,
         p.name AS product_name,
         p.sku AS product_sku,
         p.barcode AS product_barcode,
         p.is_active AS product_is_active,
         c.name AS category_name,
         COALESCE(
           (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE ORDER BY vu.created_at ASC LIMIT 1),
           (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC, vu.created_at ASC LIMIT 1),
           'Pcs'
         ) AS base_unit,
         COALESCE(
           (SELECT vu.buy_price FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE ORDER BY vu.created_at ASC LIMIT 1),
           (SELECT CASE WHEN vu.conversion_factor > 0 THEN vu.buy_price / vu.conversion_factor ELSE 0 END FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC, vu.created_at ASC LIMIT 1),
           0
         ) AS base_buy_price,
         (
           SELECT COUNT(*)::int
           FROM variant_locations vl2
           WHERE vl2.variant_id = pv.id AND vl2.location_id <> vl.location_id
         ) AS other_locations_count
       FROM variant_locations vl
       JOIN product_variants pv ON pv.id = vl.variant_id
       JOIN products p ON p.id = pv.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE vl.location_id = $1
         ${searchClause}
       ORDER BY vl.is_primary DESC, p.name ASC, pv.variant_name ASC`,
      itemParams
    );

    let lowStockCount = 0;
    let outOfStockCount = 0;

    const variants = variantsRes.rows.map((r: any) => {
      const currentStock = roundStockQty(Number(r.current_stock || 0));
      const reservedStock = roundStockQty(Number(r.reserved_stock || 0));
      const availableStock = roundStockQty(currentStock - reservedStock);
      const minStock = roundStockQty(Number(r.min_stock || 0));
      const isOut = availableStock <= 0;
      const isLow = !isOut && availableStock <= minStock;
      if (isOut) outOfStockCount++;
      else if (isLow) lowStockCount++;

      return {
        assignment_id: r.assignment_id,
        variant_id: r.variant_id,
        product_id: r.product_id,
        product_name: r.product_name,
        product_sku: r.product_sku,
        category_name: r.category_name ?? null,
        variant_name: r.variant_name,
        variant_sku: r.variant_sku,
        variant_barcode: r.variant_barcode ?? r.product_barcode ?? null,
        base_unit: r.base_unit || 'Pcs',
        current_stock: currentStock,
        reserved_stock: reservedStock,
        available_stock: availableStock,
        min_stock: minStock,
        is_out_of_stock: isOut,
        is_low_stock: isLow,
        is_active: Boolean(r.variant_is_active && r.product_is_active),
        is_primary: Boolean(r.is_primary),
        placement_note: r.placement_note ?? null,
        other_locations_count: Number(r.other_locations_count || 0),
        base_buy_price: includeBuyPrice ? roundStockQty(Number(r.base_buy_price || 0)) : null,
        updated_by_name: r.updated_by_name,
        assigned_at: new Date(r.assigned_at).toISOString(),
      };
    });

    return {
      id: loc.id,
      code: loc.code,
      name: loc.name,
      location_type: loc.location_type as WarehouseLocationType,
      zone_group: loc.zone_group ?? null,
      description: loc.description ?? null,
      is_active: Boolean(loc.is_active),
      qr_payload: buildLocationQrPayload(loc.code),
      variant_count: variants.length,
      low_stock_variant_count: lowStockCount,
      out_of_stock_variant_count: outOfStockCount,
      created_by_user_id: loc.created_by_user_id ?? null,
      created_by_name: loc.created_by_name,
      created_at: new Date(loc.created_at).toISOString(),
      updated_at: new Date(loc.updated_at).toISOString(),
      variants,
    };
  }

  /**
   * Ambil daftar lokasi tempat 1 varian tersimpan (urut lokasi utama dulu).
   */
  static async getVariantLocations(
    variantId: string,
    runner: Pool | PoolClient = pool
  ) {
    const trimmed = String(variantId || '').trim();
    if (!isValidUuid(trimmed)) {
      throw new AppHttpError(400, 'Format variantId tidak valid.', 'INVALID_VARIANT_ID');
    }

    const existsRes = await runner.query(
      'SELECT id FROM product_variants WHERE id = $1 LIMIT 1',
      [trimmed]
    );
    if (existsRes.rows.length === 0) {
      throw new AppHttpError(404, 'Varian produk tidak ditemukan.', 'VARIANT_NOT_FOUND');
    }

    const res = await runner.query(
      `SELECT
         vl.id AS assignment_id,
         vl.location_id,
         vl.is_primary,
         vl.placement_note,
         vl.updated_by_name,
         vl.updated_at AS assigned_at,
         wl.code,
         wl.name,
         wl.location_type,
         wl.zone_group,
         wl.is_active
       FROM variant_locations vl
       JOIN warehouse_locations wl ON wl.id = vl.location_id
       WHERE vl.variant_id = $1
       ORDER BY vl.is_primary DESC, wl.is_active DESC, wl.code ASC`,
      [trimmed]
    );

    return res.rows.map((r: any) => ({
      assignment_id: r.assignment_id,
      location_id: r.location_id,
      code: r.code,
      name: r.name,
      location_type: r.location_type as WarehouseLocationType,
      zone_group: r.zone_group ?? null,
      is_active: Boolean(r.is_active),
      qr_payload: buildLocationQrPayload(r.code),
      is_primary: Boolean(r.is_primary),
      placement_note: r.placement_note ?? null,
      updated_by_name: r.updated_by_name,
      assigned_at: new Date(r.assigned_at).toISOString(),
    }));
  }

  static async createLocation(rawInput: unknown, actor: WarehouseLocationActor) {
    const input = validateCreateLocationInput(rawInput);

    const dup = await query(
      'SELECT id, name FROM warehouse_locations WHERE UPPER(BTRIM(code)) = UPPER(BTRIM($1)) LIMIT 1',
      [input.code]
    );
    if (dup.rows.length > 0) {
      throw new AppHttpError(
        409,
        `Kode lokasi "${input.code}" sudah digunakan oleh "${dup.rows[0].name}".`,
        'DUPLICATE_LOCATION_CODE'
      );
    }

    const id = generateUUIDv7();
    await query(
      `INSERT INTO warehouse_locations (
         id, code, name, location_type, zone_group, description,
         is_active, created_by_user_id, created_by_name
       ) VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7, $8)`,
      [
        id,
        input.code,
        input.name,
        input.location_type,
        input.zone_group ?? null,
        input.description ?? null,
        actor.userId,
        actor.fullName,
      ]
    );

    return (await this.getLocationByIdOrCode(id, { includeBuyPrice: false }))!;
  }

  static async updateLocation(idOrCode: string, rawInput: unknown) {
    const input = validateUpdateLocationInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await this.lockLocation(client, idOrCode);

      if (input.code && input.code.toUpperCase() !== String(existing.code).toUpperCase()) {
        const dup = await client.query(
          'SELECT id, name FROM warehouse_locations WHERE UPPER(BTRIM(code)) = UPPER(BTRIM($1)) AND id <> $2 LIMIT 1',
          [input.code, existing.id]
        );
        if (dup.rows.length > 0) {
          throw new AppHttpError(
            409,
            `Kode lokasi "${input.code}" sudah digunakan oleh "${dup.rows[0].name}".`,
            'DUPLICATE_LOCATION_CODE'
          );
        }
      }

      await client.query(
        `UPDATE warehouse_locations
         SET code = COALESCE($2, code),
             name = COALESCE($3, name),
             location_type = COALESCE($4, location_type),
             zone_group = CASE WHEN $5::boolean THEN $6 ELSE zone_group END,
             description = CASE WHEN $7::boolean THEN $8 ELSE description END,
             is_active = COALESCE($9, is_active),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [
          existing.id,
          input.code ?? null,
          input.name ?? null,
          input.location_type ?? null,
          input.zone_group !== undefined,
          input.zone_group ?? null,
          input.description !== undefined,
          input.description ?? null,
          input.is_active ?? null,
        ]
      );

      const detail = await this.getLocationByIdOrCode(existing.id, { includeBuyPrice: false }, client);
      await client.query('COMMIT');
      return detail!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async toggleLocationStatus(idOrCode: string) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await this.lockLocation(client, idOrCode);
      const nextStatus = !Boolean(existing.is_active);
      await client.query(
        'UPDATE warehouse_locations SET is_active = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [existing.id, nextStatus]
      );
      const detail = await this.getLocationByIdOrCode(existing.id, { includeBuyPrice: false }, client);
      await client.query('COMMIT');
      return detail!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async deleteLocation(idOrCode: string, force = false) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await this.lockLocation(client, idOrCode);

      const assignedRes = await client.query(
        'SELECT variant_id, is_primary FROM variant_locations WHERE location_id = $1',
        [existing.id]
      );
      if (assignedRes.rows.length > 0 && !force) {
        throw new AppHttpError(
          409,
          `Lokasi "${existing.code}" masih menampung ${assignedRes.rows.length} varian. Pindahkan/lepas varian terlebih dahulu, nonaktifkan lokasi, atau kirim ?force=true.`,
          'LOCATION_HAS_VARIANTS'
        );
      }

      const affectedPrimaryVariants = assignedRes.rows
        .filter((r: any) => r.is_primary)
        .map((r: any) => r.variant_id as string);

      await client.query('DELETE FROM warehouse_locations WHERE id = $1', [existing.id]);

      // Promosikan lokasi tersisa bila varian kehilangan lokasi utamanya
      for (const vid of affectedPrimaryVariants) {
        await this.ensureFallbackPrimaryTx(client, vid);
      }

      await client.query('COMMIT');
      return { id: existing.id, code: existing.code, deleted: true };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Tautkan / perbarui penempatan 1 varian pada suatu lokasi rak/zona (relasi many-to-many).
   */
  static async assignVariantToLocation(
    locationIdOrCode: string,
    rawInput: unknown,
    actor: WarehouseLocationActor,
    includeBuyPrice = false
  ) {
    const input = validateAssignVariantLocationInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const loc = await this.lockLocation(client, locationIdOrCode);
      if (!loc.is_active) {
        throw new AppHttpError(
          400,
          `Lokasi "${loc.code}" sedang nonaktif. Aktifkan lokasi terlebih dahulu sebelum menandai varian.`,
          'LOCATION_INACTIVE'
        );
      }

      const varRes = await client.query(
        'SELECT id FROM product_variants WHERE id = $1 LIMIT 1',
        [input.variant_id]
      );
      if (varRes.rows.length === 0) {
        throw new AppHttpError(404, 'Varian produk tidak ditemukan.', 'VARIANT_NOT_FOUND');
      }

      const existingCountRes = await client.query(
        'SELECT COUNT(*)::int AS cnt FROM variant_locations WHERE variant_id = $1',
        [input.variant_id]
      );
      const existingAssignRes = await client.query(
        'SELECT id, is_primary FROM variant_locations WHERE variant_id = $1 AND location_id = $2 FOR UPDATE',
        [input.variant_id, loc.id]
      );

      const isFirstLocation = Number(existingCountRes.rows[0]?.cnt || 0) === 0;
      const shouldBePrimary =
        input.is_primary !== undefined
          ? input.is_primary
          : existingAssignRes.rows[0]
            ? Boolean(existingAssignRes.rows[0].is_primary)
            : isFirstLocation;

      if (shouldBePrimary) {
        await client.query(
          'UPDATE variant_locations SET is_primary = FALSE, updated_at = CURRENT_TIMESTAMP WHERE variant_id = $1 AND location_id <> $2 AND is_primary = TRUE',
          [input.variant_id, loc.id]
        );
      }

      if (existingAssignRes.rows.length > 0) {
        await client.query(
          `UPDATE variant_locations
           SET is_primary = $2,
               placement_note = CASE WHEN $3::boolean THEN $4 ELSE placement_note END,
               updated_by_user_id = $5,
               updated_by_name = $6,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [
            existingAssignRes.rows[0].id,
            shouldBePrimary,
            input.placement_note !== undefined,
            input.placement_note ?? null,
            actor.userId,
            actor.fullName,
          ]
        );
      } else {
        await client.query(
          `INSERT INTO variant_locations (
             id, variant_id, location_id, is_primary, placement_note,
             updated_by_user_id, updated_by_name
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            generateUUIDv7(),
            input.variant_id,
            loc.id,
            shouldBePrimary,
            input.placement_note ?? null,
            actor.userId,
            actor.fullName,
          ]
        );
      }

      // Jaga agar varian yang memiliki lokasi selalu punya 1 lokasi utama
      await this.ensureFallbackPrimaryTx(client, input.variant_id);

      const detail = await this.getLocationByIdOrCode(loc.id, { includeBuyPrice }, client);
      await client.query('COMMIT');
      return detail!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Lepas 1 varian dari lokasi rak/zona tertentu.
   */
  static async unassignVariantFromLocation(
    locationIdOrCode: string,
    variantId: string,
    includeBuyPrice = false
  ) {
    const trimmedVariantId = String(variantId || '').trim();
    if (!isValidUuid(trimmedVariantId)) {
      throw new AppHttpError(400, 'Format variantId tidak valid.', 'INVALID_VARIANT_ID');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const loc = await this.lockLocation(client, locationIdOrCode);
      const delRes = await client.query(
        'DELETE FROM variant_locations WHERE location_id = $1 AND variant_id = $2 RETURNING is_primary',
        [loc.id, trimmedVariantId]
      );
      if (delRes.rows.length === 0) {
        throw new AppHttpError(
          404,
          'Varian tersebut tidak tercatat di lokasi ini.',
          'VARIANT_LOCATION_NOT_FOUND'
        );
      }

      if (delRes.rows[0].is_primary) {
        await this.ensureFallbackPrimaryTx(client, trimmedVariantId);
      }

      const detail = await this.getLocationByIdOrCode(loc.id, { includeBuyPrice }, client);
      await client.query('COMMIT');
      return detail!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Sinkronisasi penuh daftar lokasi (many-to-many) untuk 1 varian secara atomik.
   */
  static async syncVariantLocations(
    variantId: string,
    rawInput: unknown,
    actor: WarehouseLocationActor
  ) {
    const trimmedVariantId = String(variantId || '').trim();
    if (!isValidUuid(trimmedVariantId)) {
      throw new AppHttpError(400, 'Format variantId tidak valid.', 'INVALID_VARIANT_ID');
    }

    const input = validateSyncVariantLocationsInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const varRes = await client.query(
        'SELECT id FROM product_variants WHERE id = $1 FOR UPDATE',
        [trimmedVariantId]
      );
      if (varRes.rows.length === 0) {
        throw new AppHttpError(404, 'Varian produk tidak ditemukan.', 'VARIANT_NOT_FOUND');
      }

      const targetIds = input.locations.map((l) => l.location_id);
      if (targetIds.length > 0) {
        const locCheck = await client.query(
          'SELECT id, code, is_active FROM warehouse_locations WHERE id = ANY($1::uuid[])',
          [targetIds]
        );
        if (locCheck.rows.length !== targetIds.length) {
          throw new AppHttpError(
            404,
            'Sebagian lokasi gudang yang dipilih tidak ditemukan.',
            'LOCATION_NOT_FOUND'
          );
        }
        const inactive = locCheck.rows.find((r: any) => !r.is_active);
        if (inactive) {
          throw new AppHttpError(
            400,
            `Lokasi "${inactive.code}" sedang nonaktif dan tidak dapat dipilih.`,
            'LOCATION_INACTIVE'
          );
        }
      }

      // Reset penempatan lama varian, lalu tulis ulang secara deterministik
      await client.query('DELETE FROM variant_locations WHERE variant_id = $1', [trimmedVariantId]);

      for (const entry of input.locations) {
        await client.query(
          `INSERT INTO variant_locations (
             id, variant_id, location_id, is_primary, placement_note,
             updated_by_user_id, updated_by_name
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            generateUUIDv7(),
            trimmedVariantId,
            entry.location_id,
            entry.is_primary,
            entry.placement_note,
            actor.userId,
            actor.fullName,
          ]
        );
      }

      const locations = await this.getVariantLocations(trimmedVariantId, client);
      await client.query('COMMIT');
      return { variant_id: trimmedVariantId, locations };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Pindahkan 1 varian dari `from_location_id` ke `to_location_id` secara atomik.
   */
  static async moveVariantLocation(
    variantId: string,
    rawInput: unknown,
    actor: WarehouseLocationActor
  ) {
    const trimmedVariantId = String(variantId || '').trim();
    if (!isValidUuid(trimmedVariantId)) {
      throw new AppHttpError(400, 'Format variantId tidak valid.', 'INVALID_VARIANT_ID');
    }

    const input = validateMoveVariantLocationInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const varRes = await client.query(
        'SELECT id FROM product_variants WHERE id = $1 FOR UPDATE',
        [trimmedVariantId]
      );
      if (varRes.rows.length === 0) {
        throw new AppHttpError(404, 'Varian produk tidak ditemukan.', 'VARIANT_NOT_FOUND');
      }

      const toLocRes = await client.query(
        'SELECT id, code, is_active FROM warehouse_locations WHERE id = $1 LIMIT 1',
        [input.to_location_id]
      );
      if (toLocRes.rows.length === 0) {
        throw new AppHttpError(404, 'Lokasi tujuan tidak ditemukan.', 'LOCATION_NOT_FOUND');
      }
      if (!toLocRes.rows[0].is_active) {
        throw new AppHttpError(
          400,
          `Lokasi tujuan "${toLocRes.rows[0].code}" sedang nonaktif.`,
          'LOCATION_INACTIVE'
        );
      }

      const fromAssignRes = await client.query(
        'SELECT id, is_primary, placement_note FROM variant_locations WHERE variant_id = $1 AND location_id = $2 FOR UPDATE',
        [trimmedVariantId, input.from_location_id]
      );
      if (fromAssignRes.rows.length === 0) {
        throw new AppHttpError(
          404,
          'Varian tidak tercatat di lokasi asal yang dipilih.',
          'VARIANT_LOCATION_NOT_FOUND'
        );
      }

      const fromAssign = fromAssignRes.rows[0];
      const wasPrimary = Boolean(fromAssign.is_primary);
      const nextPlacementNote =
        input.placement_note !== undefined ? input.placement_note : fromAssign.placement_note;

      // Hapus dari lokasi asal terlebih dahulu agar partial unique index primary bebas
      await client.query('DELETE FROM variant_locations WHERE id = $1', [fromAssign.id]);

      const toExistingRes = await client.query(
        'SELECT id, is_primary FROM variant_locations WHERE variant_id = $1 AND location_id = $2 FOR UPDATE',
        [trimmedVariantId, input.to_location_id]
      );

      const shouldBePrimary =
        input.is_primary !== undefined
          ? input.is_primary
          : wasPrimary || Boolean(toExistingRes.rows[0]?.is_primary);

      if (shouldBePrimary) {
        await client.query(
          'UPDATE variant_locations SET is_primary = FALSE, updated_at = CURRENT_TIMESTAMP WHERE variant_id = $1 AND location_id <> $2 AND is_primary = TRUE',
          [trimmedVariantId, input.to_location_id]
        );
      }

      if (toExistingRes.rows.length > 0) {
        await client.query(
          `UPDATE variant_locations
           SET is_primary = $2,
               placement_note = $3,
               updated_by_user_id = $4,
               updated_by_name = $5,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [
            toExistingRes.rows[0].id,
            shouldBePrimary,
            nextPlacementNote ?? null,
            actor.userId,
            actor.fullName,
          ]
        );
      } else {
        await client.query(
          `INSERT INTO variant_locations (
             id, variant_id, location_id, is_primary, placement_note,
             updated_by_user_id, updated_by_name
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            generateUUIDv7(),
            trimmedVariantId,
            input.to_location_id,
            shouldBePrimary,
            nextPlacementNote ?? null,
            actor.userId,
            actor.fullName,
          ]
        );
      }

      await this.ensureFallbackPrimaryTx(client, trimmedVariantId);

      const locations = await this.getVariantLocations(trimmedVariantId, client);
      await client.query('COMMIT');
      return { variant_id: trimmedVariantId, locations };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private static async lockLocation(client: PoolClient, idOrCode: string) {
    const trimmed = String(idOrCode || '').trim();
    if (!trimmed) {
      throw new AppHttpError(404, 'Lokasi gudang tidak ditemukan.', 'LOCATION_NOT_FOUND');
    }
    const sql = isValidUuid(trimmed)
      ? 'SELECT * FROM warehouse_locations WHERE id = $1 FOR UPDATE'
      : 'SELECT * FROM warehouse_locations WHERE UPPER(BTRIM(code)) = UPPER(BTRIM($1)) FOR UPDATE';
    const res = await client.query(sql, [trimmed]);
    if (res.rows.length === 0) {
      throw new AppHttpError(404, 'Lokasi gudang tidak ditemukan.', 'LOCATION_NOT_FOUND');
    }
    return res.rows[0];
  }

  private static async ensureFallbackPrimaryTx(client: PoolClient, variantId: string) {
    const hasPrimary = await client.query(
      'SELECT 1 FROM variant_locations WHERE variant_id = $1 AND is_primary = TRUE LIMIT 1',
      [variantId]
    );
    if (hasPrimary.rows.length > 0) return;

    const firstRes = await client.query(
      `SELECT id FROM variant_locations
       WHERE variant_id = $1
       ORDER BY created_at ASC
       LIMIT 1`,
      [variantId]
    );
    if (firstRes.rows.length > 0) {
      await client.query(
        'UPDATE variant_locations SET is_primary = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [firstRes.rows[0].id]
      );
    }
  }
}

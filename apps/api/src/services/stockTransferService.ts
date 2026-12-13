import type { PoolClient } from 'pg';
import { pool } from '../config/db.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { AppHttpError } from '../utils/errors.js';
import { SiteStockService } from './siteStockService.js';
import { roundStockQty } from '../validators/stockValidator.js';
import type {
  StockTransfer,
  StockTransferItem,
  StockTransferStatus,
} from '@sahabat/shared/types';

export interface CreateStockTransferItemInput {
  variant_id: string;
  unit_name?: string;
  qty_unit: number;
}

export interface CreateStockTransferInput {
  from_site_id: string;
  to_site_id: string;
  notes?: string | null;
  items: CreateStockTransferItemInput[];
}

export interface ListStockTransfersFilters {
  status?: StockTransferStatus;
  fromSiteId?: string;
  toSiteId?: string;
  page?: number;
  limit?: number;
}

export interface TransferActor {
  id: string;
  name?: string | null;
}

async function generateTransferCode(client: PoolClient): Promise<string> {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const prefix = `TRF-${yyyy}${mm}${dd}-`;

  const res = await client.query<{ transfer_code: string }>(
    `SELECT transfer_code
     FROM stock_transfers
     WHERE transfer_code LIKE $1
     ORDER BY transfer_code DESC
     LIMIT 1`,
    [`${prefix}%`]
  );

  let nextSeq = 1;
  if (res.rows.length > 0) {
    const lastCode = res.rows[0].transfer_code;
    const tail = lastCode.slice(prefix.length);
    const parsed = Number.parseInt(tail, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      nextSeq = parsed + 1;
    }
  }

  return `${prefix}${String(nextSeq).padStart(4, '0')}`;
}

export class StockTransferService {
  /**
   * Buat transfer stok antar-lokasi.
   * Saat ini berjalan 1-langkah (langsung COMPLETED: kurangi from_site_id & tambah to_site_id),
   * namun skema & mutasi dipisah agar mudah dikembangkan ke 2-langkah (IN_TRANSIT -> COMPLETED).
   */
  static async createTransfer(
    input: CreateStockTransferInput,
    actor: TransferActor
  ): Promise<StockTransfer> {
    if (!input.from_site_id || !input.to_site_id) {
      throw new AppHttpError(400, 'from_site_id dan to_site_id wajib diisi');
    }
    if (input.from_site_id === input.to_site_id) {
      throw new AppHttpError(400, 'Lokasi asal dan tujuan tidak boleh sama');
    }
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new AppHttpError(400, 'Minimal satu item transfer wajib diisi');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const fromSite = await SiteStockService.resolveTargetSite(client, input.from_site_id);
      const toSite = await SiteStockService.resolveTargetSite(client, input.to_site_id);

      if (fromSite.id === toSite.id) {
        throw new AppHttpError(400, 'Lokasi asal dan tujuan tidak boleh sama');
      }

      const transferId = generateUUIDv7();
      const transferCode = await generateTransferCode(client);
      const notes = input.notes?.trim() || null;

      await client.query(
        `INSERT INTO stock_transfers (
          id, transfer_code, from_site_id, to_site_id, status,
          notes, sent_by, received_by, sent_at, received_at
        ) VALUES ($1, $2, $3, $4, 'COMPLETED', $5, $6, $6, NOW(), NOW())`,
        [transferId, transferCode, fromSite.id, toSite.id, notes, actor.id]
      );

      for (const rawItem of input.items) {
        if (!rawItem.variant_id) {
          throw new AppHttpError(400, 'variant_id pada setiap item wajib diisi');
        }
        const qtyUnit = Number(rawItem.qty_unit);
        if (!Number.isFinite(qtyUnit) || qtyUnit <= 0) {
          throw new AppHttpError(400, 'qty_unit harus lebih besar dari 0');
        }

        const variantRes = await client.query<{
          id: string;
          base_unit: string;
        }>(
          `SELECT id, base_unit
           FROM product_variants
           WHERE id = $1 AND deleted_at IS NULL`,
          [rawItem.variant_id]
        );
        if (variantRes.rows.length === 0) {
          throw new AppHttpError(404, `Varian produk tidak ditemukan: ${rawItem.variant_id}`);
        }

        const baseUnit = variantRes.rows[0].base_unit || 'pcs';
        let unitName = rawItem.unit_name?.trim() || baseUnit;
        let conversionFactor = 1;

        if (unitName.toLowerCase() !== baseUnit.toLowerCase()) {
          const unitRes = await client.query<{
            unit_name: string;
            conversion_factor: string;
          }>(
            `SELECT unit_name, conversion_factor
             FROM product_units
             WHERE variant_id = $1 AND LOWER(unit_name) = LOWER($2)
             LIMIT 1`,
            [rawItem.variant_id, unitName]
          );
          if (unitRes.rows.length === 0) {
            throw new AppHttpError(
              400,
              `Satuan '${unitName}' tidak terdaftar untuk varian ${rawItem.variant_id}`
            );
          }
          unitName = unitRes.rows[0].unit_name;
          conversionFactor = Number(unitRes.rows[0].conversion_factor);
        } else {
          unitName = baseUnit;
        }

        const qtyBase = roundStockQty(qtyUnit * conversionFactor);
        if (qtyBase <= 0) {
          throw new AppHttpError(400, 'qty_base hasil konversi harus lebih besar dari 0');
        }

        // Langkah 1: Kurangi stok di lokasi asal (otomatis cek stok bebas)
        await SiteStockService.mutateSiteStock(client, {
          variantId: rawItem.variant_id,
          targetSite: fromSite,
          currentDelta: -qtyBase,
          movement: {
            movementType: 'STOCK_TRANSFER_OUT',
            referenceNo: transferCode,
            notes: notes || `Transfer keluar ke ${toSite.name}`,
            createdBy: actor.name || null,
            userId: actor.id,
          },
        });

        // Langkah 2 (langsung pada mode 1-langkah): Tambah stok di lokasi tujuan
        await SiteStockService.mutateSiteStock(client, {
          variantId: rawItem.variant_id,
          targetSite: toSite,
          currentDelta: qtyBase,
          movement: {
            movementType: 'STOCK_TRANSFER_IN',
            referenceNo: transferCode,
            notes: notes || `Transfer masuk dari ${fromSite.name}`,
            createdBy: actor.name || null,
            userId: actor.id,
          },
        });

        const itemId = generateUUIDv7();
        await client.query(
          `INSERT INTO stock_transfer_items (
            id, transfer_id, variant_id, unit_name, conversion_factor, qty_unit, qty_base
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [itemId, transferId, rawItem.variant_id, unitName, conversionFactor, qtyUnit, qtyBase]
        );
      }

      await client.query('COMMIT');
      return (await this.getTransferById(transferId))!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async listTransfers(filters: ListStockTransfersFilters = {}): Promise<{
    data: StockTransfer[];
    total: number;
    page: number;
    limit: number;
  }> {
    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
    const offset = (page - 1) * limit;

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`st.status = $${params.length}`);
    }
    if (filters.fromSiteId) {
      params.push(filters.fromSiteId);
      conditions.push(`st.from_site_id = $${params.length}`);
    }
    if (filters.toSiteId) {
      params.push(filters.toSiteId);
      conditions.push(`st.to_site_id = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM stock_transfers st ${whereClause}`,
      params
    );
    const total = Number.parseInt(countRes.rows[0]?.total || '0', 10);

    const listParams = [...params, limit, offset];
    const res = await pool.query<StockTransfer>(
      `SELECT
        st.id,
        st.transfer_code,
        st.from_site_id,
        fs.code AS from_site_code,
        fs.name AS from_site_name,
        st.to_site_id,
        ts.code AS to_site_code,
        ts.name AS to_site_name,
        st.status,
        st.notes,
        st.sent_by,
        su.name AS sent_by_name,
        st.received_by,
        ru.name AS received_by_name,
        st.receive_notes,
        st.sent_at,
        st.received_at,
        st.created_at,
        st.updated_at
      FROM stock_transfers st
      JOIN storage_sites fs ON fs.id = st.from_site_id
      JOIN storage_sites ts ON ts.id = st.to_site_id
      LEFT JOIN users su ON su.id = st.sent_by
      LEFT JOIN users ru ON ru.id = st.received_by
      ${whereClause}
      ORDER BY st.sent_at DESC, st.created_at DESC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );

    return {
      data: res.rows,
      total,
      page,
      limit,
    };
  }

  static async getTransferById(id: string): Promise<StockTransfer | null> {
    const headerRes = await pool.query<StockTransfer>(
      `SELECT
        st.id,
        st.transfer_code,
        st.from_site_id,
        fs.code AS from_site_code,
        fs.name AS from_site_name,
        st.to_site_id,
        ts.code AS to_site_code,
        ts.name AS to_site_name,
        st.status,
        st.notes,
        st.sent_by,
        su.name AS sent_by_name,
        st.received_by,
        ru.name AS received_by_name,
        st.receive_notes,
        st.sent_at,
        st.received_at,
        st.created_at,
        st.updated_at
      FROM stock_transfers st
      JOIN storage_sites fs ON fs.id = st.from_site_id
      JOIN storage_sites ts ON ts.id = st.to_site_id
      LEFT JOIN users su ON su.id = st.sent_by
      LEFT JOIN users ru ON ru.id = st.received_by
      WHERE st.id = $1`,
      [id]
    );

    if (headerRes.rows.length === 0) {
      return null;
    }

    const itemsRes = await pool.query<StockTransferItem>(
      `SELECT
        sti.id,
        sti.transfer_id,
        sti.variant_id,
        pv.product_id,
        p.name AS product_name,
        pv.variant_name,
        pv.sku,
        pv.base_unit,
        sti.unit_name,
        sti.conversion_factor::float8 AS conversion_factor,
        sti.qty_unit::float8 AS qty_unit,
        sti.qty_base::float8 AS qty_base,
        sti.created_at
      FROM stock_transfer_items sti
      JOIN product_variants pv ON pv.id = sti.variant_id
      JOIN products p ON p.id = pv.product_id
      WHERE sti.transfer_id = $1
      ORDER BY sti.created_at ASC`,
      [id]
    );

    return {
      ...headerRes.rows[0],
      items: itemsRes.rows,
    };
  }
}

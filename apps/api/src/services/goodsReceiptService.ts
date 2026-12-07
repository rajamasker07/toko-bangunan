import type { Pool, PoolClient } from 'pg';
import { pool, query } from '../config/db.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { AppHttpError } from '../utils/errors.js';
import {
  acquireAndCheckIdempotency,
  computeRequestHash,
  isValidUuid,
  saveIdempotencyResult,
} from '../utils/idempotency.js';
import { roundStockQty } from '../validators/stockValidator.js';
import { SiteStockService } from './siteStockService.js';
import {
  validateAddGoodsReceiptItemInput,
  validateCancelGoodsReceiptInput,
  validateClosePartialGoodsReceiptInput,
  validateCreateGoodsReceiptInput,
  validateReceiveGoodsReceiptInput,
  type GoodsReceiptStatus,
} from '../validators/goodsReceiptValidator.js';

export interface GoodsReceiptActor {
  userId: string;
  fullName: string;
  includeBuyPrice?: boolean;
}

export class GoodsReceiptService {
  /**
   * Generate kode unik dokumen penerimaan truk: GR-YYYYMMDD-XXXX
   */
  private static generateReceiptCode(): string {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let suffix = '';
    for (let i = 0; i < 4; i++) {
      suffix += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return `GR-${yyyy}${mm}${dd}-${suffix}`;
  }

  private static async generateUniqueReceiptCode(client: PoolClient): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = this.generateReceiptCode();
      const existsRes = await client.query(
        'SELECT 1 FROM goods_receipts WHERE UPPER(BTRIM(receipt_code)) = UPPER(BTRIM($1)) LIMIT 1',
        [candidate]
      );
      if (existsRes.rows.length === 0) {
        return candidate;
      }
    }
    return `${this.generateReceiptCode()}${Math.floor(10 + Math.random() * 89)}`;
  }

  /**
   * Ringkasan KPI Goods Receipt untuk Dashboard & Header Antrean Bongkar
   */
  static async getSummary() {
    const sql = `
      SELECT
        COUNT(*) FILTER (WHERE gr.status IN ('PENDING', 'PARTIAL'))::int AS active_count,
        COUNT(*) FILTER (WHERE gr.status = 'PENDING')::int AS pending_count,
        COUNT(*) FILTER (WHERE gr.status = 'PARTIAL')::int AS partial_count,
        COUNT(*) FILTER (
          WHERE gr.status IN ('COMPLETED', 'CLOSED_PARTIAL')
            AND COALESCE(gr.completed_at, gr.closed_at, gr.updated_at) >= CURRENT_DATE
        )::int AS completed_today_count,
        COUNT(*) FILTER (
          WHERE EXISTS (
            SELECT 1 FROM goods_receipt_items gri
            WHERE gri.goods_receipt_id = gr.id AND gri.qty_rejected_base > 0
          )
        )::int AS with_rejection_count
      FROM goods_receipts gr
    `;
    const res = await query(sql);
    const row = res.rows[0] || {};
    return {
      active_count: Number(row.active_count || 0),
      pending_count: Number(row.pending_count || 0),
      partial_count: Number(row.partial_count || 0),
      completed_today_count: Number(row.completed_today_count || 0),
      with_rejection_count: Number(row.with_rejection_count || 0),
    };
  }

  /**
   * Daftar dokumen Goods Receipt dengan filter status, supplier, pencarian, dan tanpa data HPP/hutang.
   */
  static async listGoodsReceipts(filters?: {
    status?: string;
    supplierId?: string;
    siteId?: string;
    hasRejection?: boolean;
    search?: string;
    limit?: number;
    offset?: number;
  }) {
    const params: any[] = [];
    const conditions: string[] = [];

    if (filters?.status && filters.status !== 'ALL') {
      const st = filters.status.toUpperCase();
      if (st === 'ACTIVE') {
        conditions.push(`gr.status IN ('PENDING', 'PARTIAL')`);
      } else {
        params.push(st);
        conditions.push(`gr.status = $${params.length}`);
      }
    }

    if (filters?.supplierId) {
      if (!isValidUuid(filters.supplierId)) {
        throw new AppHttpError(400, 'Format supplierId tidak valid.', 'INVALID_SUPPLIER_ID');
      }
      params.push(filters.supplierId.trim());
      conditions.push(`gr.supplier_id = $${params.length}`);
    }

    if (filters?.siteId && filters.siteId.trim() !== '' && filters.siteId.toUpperCase() !== 'ALL') {
      const trimmedSite = filters.siteId.trim();
      params.push(trimmedSite);
      if (isValidUuid(trimmedSite)) {
        conditions.push(`gr.site_id = $${params.length}`);
      } else {
        conditions.push(`UPPER(BTRIM(st.code)) = UPPER(BTRIM($${params.length}))`);
      }
    }

    if (filters?.hasRejection === true) {
      conditions.push(`EXISTS (
        SELECT 1 FROM goods_receipt_items gri_r
        WHERE gri_r.goods_receipt_id = gr.id AND gri_r.qty_rejected_base > 0
      )`);
    }

    if (filters?.search && filters.search.trim() !== '') {
      params.push(`%${filters.search.trim().toLowerCase()}%`);
      const pIdx = params.length;
      conditions.push(`(
        LOWER(gr.receipt_code) LIKE $${pIdx} OR
        LOWER(COALESCE(gr.delivery_note_no, '')) LIKE $${pIdx} OR
        LOWER(COALESCE(gr.purchase_order_no, '')) LIKE $${pIdx} OR
        LOWER(COALESCE(gr.driver_name, '')) LIKE $${pIdx} OR
        LOWER(COALESCE(gr.vehicle_plate, '')) LIKE $${pIdx} OR
        LOWER(s.name) LIKE $${pIdx} OR
        EXISTS (
          SELECT 1
          FROM goods_receipt_items gri_s
          JOIN products p_s ON p_s.id = gri_s.product_id
          JOIN product_variants pv_s ON pv_s.id = gri_s.variant_id
          WHERE gri_s.goods_receipt_id = gr.id
            AND (
              LOWER(p_s.name) LIKE $${pIdx} OR
              LOWER(pv_s.variant_name) LIKE $${pIdx} OR
              LOWER(COALESCE(pv_s.barcode, '')) LIKE $${pIdx}
            )
        )
      )`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(filters?.limit) || 30, 1), 100);
    const offset = Math.max(Number(filters?.offset) || 0, 0);

    params.push(limit);
    const limitIdx = params.length;
    params.push(offset);
    const offsetIdx = params.length;

    const sql = `
      SELECT
        gr.id,
        gr.receipt_code,
        gr.site_id,
        st.code AS site_code,
        st.name AS site_name,
        gr.supplier_id,
        s.name AS supplier_name,
        s.code AS supplier_code,
        gr.supplier_invoice_id,
        si.invoice_number AS supplier_invoice_number,
        gr.delivery_note_no,
        gr.purchase_order_no,
        gr.driver_name,
        gr.vehicle_plate,
        gr.status,
        gr.notes,
        gr.received_at,
        gr.completed_at,
        gr.closed_at,
        gr.cancelled_at,
        gr.cancel_reason,
        gr.user_id,
        gr.created_by,
        u.username AS created_by_username,
        gr.created_at,
        gr.updated_at,
        COALESCE(agg.item_count, 0)::int AS item_count,
        COALESCE(agg.total_expected_base, 0)::numeric AS total_expected_base,
        COALESCE(agg.total_received_base, 0)::numeric AS total_received_base,
        COALESCE(agg.total_rejected_base, 0)::numeric AS total_rejected_base,
        COALESCE(agg.total_remaining_base, 0)::numeric AS total_remaining_base,
        COALESCE(agg.items_preview, '[]'::json) AS items
      FROM goods_receipts gr
      JOIN suppliers s ON s.id = gr.supplier_id
      LEFT JOIN storage_sites st ON st.id = gr.site_id
      LEFT JOIN supplier_invoices si ON si.id = gr.supplier_invoice_id
      LEFT JOIN users u ON u.id = gr.user_id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(gri.id)::int AS item_count,
          COALESCE(SUM(gri.qty_expected_base), 0) AS total_expected_base,
          COALESCE(SUM(gri.qty_received_base), 0) AS total_received_base,
          COALESCE(SUM(gri.qty_rejected_base), 0) AS total_rejected_base,
          COALESCE(
            SUM(GREATEST(0, gri.qty_expected_base - gri.qty_received_base - gri.qty_rejected_base)),
            0
          ) AS total_remaining_base,
          json_agg(
            json_build_object(
              'id', gri.id,
              'product_id', gri.product_id,
              'product_name', p.name,
              'variant_id', gri.variant_id,
              'variant_name', pv.variant_name,
              'variant_sku', pv.sku,
              'barcode', COALESCE(pv.barcode, p.barcode),
              'unit_name', gri.unit_name,
              'conversion_factor', gri.conversion_factor,
              'base_unit_name', COALESCE(
                (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE LIMIT 1),
                (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC LIMIT 1),
                gri.unit_name
              ),
              'qty_expected_unit', gri.qty_expected_unit,
              'qty_expected_base', gri.qty_expected_base,
              'qty_received_base', gri.qty_received_base,
              'qty_rejected_base', gri.qty_rejected_base,
              'remaining_base', GREATEST(0, gri.qty_expected_base - gri.qty_received_base - gri.qty_rejected_base),
              'rejection_reason', gri.rejection_reason
            ) ORDER BY gri.created_at ASC, gri.id ASC
          ) AS items_preview
        FROM goods_receipt_items gri
        JOIN products p ON p.id = gri.product_id
        JOIN product_variants pv ON pv.id = gri.variant_id
        WHERE gri.goods_receipt_id = gr.id
      ) agg ON TRUE
      ${whereClause}
      ORDER BY
        CASE
          WHEN gr.status = 'PARTIAL' THEN 1
          WHEN gr.status = 'PENDING' THEN 2
          ELSE 3
        END ASC,
        gr.created_at DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `;

    const countSql = `
      SELECT COUNT(*)::int AS total
      FROM goods_receipts gr
      JOIN suppliers s ON s.id = gr.supplier_id
      LEFT JOIN storage_sites st ON st.id = gr.site_id
      ${whereClause}
    `;

    const [rowsRes, countRes] = await Promise.all([
      query(sql, params),
      query(countSql, params.slice(0, params.length - 2)),
    ]);

    const items = rowsRes.rows.map((r) => ({
      ...r,
      total_expected_base: roundStockQty(Number(r.total_expected_base || 0)),
      total_received_base: roundStockQty(Number(r.total_received_base || 0)),
      total_rejected_base: roundStockQty(Number(r.total_rejected_base || 0)),
      total_remaining_base: roundStockQty(Number(r.total_remaining_base || 0)),
    }));

    return {
      total: Number(countRes.rows[0]?.total || 0),
      items,
    };
  }

  /**
   * Ambil detail lengkap 1 dokumen Goods Receipt berdasarkan ID atau receipt_code.
   * Menyensor buy_price pada variant_units jika includeBuyPrice = false, dan TIDAK pernah
   * mengembalikan nominal hutang supplier_invoices.
   */
  static async getGoodsReceiptByIdOrCode(
    idOrCode: string,
    options?: { includeBuyPrice?: boolean; db?: Pool | PoolClient }
  ) {
    const trimmed = typeof idOrCode === 'string' ? idOrCode.trim() : '';
    if (!trimmed) {
      throw new AppHttpError(400, 'ID atau kode penerimaan wajib diisi.', 'INVALID_RECEIPT_ID');
    }

    const db = options?.db ?? pool;
    const includeBuyPrice = options?.includeBuyPrice ?? false;
    const isUuid = isValidUuid(trimmed);
    const whereSql = isUuid
      ? 'gr.id = $1'
      : 'UPPER(BTRIM(gr.receipt_code)) = UPPER(BTRIM($1))';

    const sql = `
      SELECT
        gr.id,
        gr.receipt_code,
        gr.site_id,
        st.code AS site_code,
        st.name AS site_name,
        gr.supplier_id,
        s.name AS supplier_name,
        s.code AS supplier_code,
        s.phone AS supplier_phone,
        s.contact_person AS supplier_contact_person,
        gr.supplier_invoice_id,
        si.invoice_number AS supplier_invoice_number,
        gr.delivery_note_no,
        gr.purchase_order_no,
        gr.driver_name,
        gr.vehicle_plate,
        gr.status,
        gr.notes,
        gr.received_at,
        gr.completed_at,
        gr.closed_at,
        gr.cancelled_at,
        gr.cancel_reason,
        gr.user_id,
        gr.created_by,
        u.username AS created_by_username,
        gr.created_at,
        gr.updated_at,
        COALESCE(
          (
            SELECT json_agg(
              json_build_object(
                'id', gri.id,
                'goods_receipt_id', gri.goods_receipt_id,
                'product_id', gri.product_id,
                'product_name', p.name,
                'product_has_variants', p.has_variants,
                'product_barcode', p.barcode,
                'variant_id', gri.variant_id,
                'variant_name', pv.variant_name,
                'variant_sku', pv.sku,
                'barcode', pv.barcode,
                'effective_barcode', COALESCE(pv.barcode, p.barcode),
                'current_stock', pv.current_stock,
                'unit_name', gri.unit_name,
                'conversion_factor', gri.conversion_factor,
                'base_unit_name', COALESCE(
                  (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE LIMIT 1),
                  (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC LIMIT 1),
                  gri.unit_name
                ),
                'qty_expected_unit', gri.qty_expected_unit,
                'qty_expected_base', gri.qty_expected_base,
                'qty_received_base', gri.qty_received_base,
                'qty_rejected_base', gri.qty_rejected_base,
                'remaining_base', GREATEST(0, gri.qty_expected_base - gri.qty_received_base - gri.qty_rejected_base),
                'rejection_reason', gri.rejection_reason,
                'notes', gri.notes,
                'units', COALESCE(
                  (
                    SELECT json_agg(
                      json_build_object(
                        'id', vu.id,
                        'variant_id', vu.variant_id,
                        'unit_name', vu.unit_name,
                        'conversion_factor', vu.conversion_factor,
                        'is_base_unit', vu.is_base_unit,
                        'buy_price', CASE WHEN $2::boolean THEN vu.buy_price ELSE NULL END,
                        'sell_price', vu.sell_price,
                        'wholesale_price', vu.wholesale_price
                      ) ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
                    )
                    FROM variant_units vu
                    WHERE vu.variant_id = pv.id
                  ),
                  '[]'::json
                )
              ) ORDER BY gri.created_at ASC, gri.id ASC
            )
            FROM goods_receipt_items gri
            JOIN products p ON p.id = gri.product_id
            JOIN product_variants pv ON pv.id = gri.variant_id
            WHERE gri.goods_receipt_id = gr.id
          ),
          '[]'::json
        ) AS items,
        COALESCE(
          (
            SELECT json_agg(
              json_build_object(
                'id', gre.id,
                'goods_receipt_id', gre.goods_receipt_id,
                'driver_name', gre.driver_name,
                'vehicle_plate', gre.vehicle_plate,
                'delivery_note_no', gre.delivery_note_no,
                'notes', gre.notes,
                'received_by', gre.received_by,
                'user_id', gre.user_id,
                'received_by_username', ue.username,
                'items', gre.items,
                'received_at', gre.received_at
              ) ORDER BY gre.received_at DESC
            )
            FROM goods_receipt_events gre
            LEFT JOIN users ue ON ue.id = gre.user_id
            WHERE gre.goods_receipt_id = gr.id
          ),
          '[]'::json
        ) AS events,
        COALESCE(
          (
            SELECT json_agg(
              json_build_object(
                'id', ss.id,
                'supplier_id', ss.supplier_id,
                'name', ss.name,
                'email', ss.email,
                'is_active', ss.is_active,
                'phones', ss.phones,
                'notes', ss.notes
              ) ORDER BY ss.name ASC
            )
            FROM supplier_sales ss
            WHERE ss.supplier_id = gr.supplier_id AND ss.is_active = TRUE
          ),
          '[]'::json
        ) AS active_sales
      FROM goods_receipts gr
      JOIN suppliers s ON s.id = gr.supplier_id
      LEFT JOIN storage_sites st ON st.id = gr.site_id
      LEFT JOIN supplier_invoices si ON si.id = gr.supplier_invoice_id
      LEFT JOIN users u ON u.id = gr.user_id
      WHERE ${whereSql}
    `;

    const res = await db.query(sql, [trimmed, includeBuyPrice]);
    if (res.rows.length === 0) {
      return null;
    }

    const row = res.rows[0];
    const items = Array.isArray(row.items)
      ? row.items.map((it: any) => ({
          ...it,
          conversion_factor: Number(it.conversion_factor || 1),
          current_stock: roundStockQty(Number(it.current_stock || 0)),
          qty_expected_unit: roundStockQty(Number(it.qty_expected_unit || 0)),
          qty_expected_base: roundStockQty(Number(it.qty_expected_base || 0)),
          qty_received_base: roundStockQty(Number(it.qty_received_base || 0)),
          qty_rejected_base: roundStockQty(Number(it.qty_rejected_base || 0)),
          remaining_base: roundStockQty(Number(it.remaining_base || 0)),
        }))
      : [];

    const totalExpectedBase = roundStockQty(
      items.reduce((acc: number, it: any) => acc + it.qty_expected_base, 0)
    );
    const totalReceivedBase = roundStockQty(
      items.reduce((acc: number, it: any) => acc + it.qty_received_base, 0)
    );
    const totalRejectedBase = roundStockQty(
      items.reduce((acc: number, it: any) => acc + it.qty_rejected_base, 0)
    );
    const totalRemainingBase = roundStockQty(
      items.reduce((acc: number, it: any) => acc + it.remaining_base, 0)
    );

    return {
      ...row,
      items,
      events: Array.isArray(row.events) ? row.events : [],
      active_sales: Array.isArray(row.active_sales) ? row.active_sales : [],
      total_expected_base: totalExpectedBase,
      total_received_base: totalReceivedBase,
      total_rejected_base: totalRejectedBase,
      total_remaining_base: totalRemainingBase,
    };
  }

  /**
   * Membuat dokumen Goods Receipt baru (mendukung mode Draft PENDING maupun Bongkar Langsung 1-langkah).
   * Dilindungi idempotency_key transaksional.
   */
  static async createGoodsReceipt(rawInput: unknown, actor: GoodsReceiptActor) {
    const validated = validateCreateGoodsReceiptInput(rawInput);

    const idempotencyKey = validated.idempotency_key;
    const idempotencyUserId = actor.userId;
    const idempotencyScope = 'POST:/goods-receipts';
    const requestHash =
      idempotencyKey && idempotencyUserId
        ? computeRequestHash({
            supplier_id: validated.supplier_id,
            site_id: validated.site_id,
            supplier_invoice_id: validated.supplier_invoice_id,
            delivery_note_no: validated.delivery_note_no,
            purchase_order_no: validated.purchase_order_no,
            driver_name: validated.driver_name,
            vehicle_plate: validated.vehicle_plate,
            notes: validated.notes,
            items: validated.items,
          })
        : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (idempotencyKey && idempotencyUserId && requestHash) {
        const idemCheck = await acquireAndCheckIdempotency<any>(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
        });
        if (idemCheck.hit && idemCheck.responseBody) {
          await client.query('COMMIT');
          const replayedBody = { ...idemCheck.responseBody };
          Object.defineProperty(replayedBody, '_idempotent_replayed', {
            value: true,
            enumerable: false,
          });
          return replayedBody;
        }
      }

      // 1. Verifikasi supplier
      const suppRes = await client.query(
        'SELECT id, name, is_active FROM suppliers WHERE id = $1',
        [validated.supplier_id]
      );
      if (suppRes.rows.length === 0) {
        throw new AppHttpError(404, 'Supplier tidak ditemukan.', 'SUPPLIER_NOT_FOUND');
      }

      // 2. Verifikasi supplier_invoice_id bila dikirim (harus milik supplier yang sama)
      if (validated.supplier_invoice_id) {
        const invRes = await client.query(
          'SELECT id, supplier_id FROM supplier_invoices WHERE id = $1',
          [validated.supplier_invoice_id]
        );
        if (invRes.rows.length === 0) {
          throw new AppHttpError(
            404,
            'Nota supplier (supplier_invoice_id) tidak ditemukan.',
            'SUPPLIER_INVOICE_NOT_FOUND'
          );
        }
        if (invRes.rows[0].supplier_id !== validated.supplier_id) {
          throw new AppHttpError(
            400,
            'Nota supplier tidak sesuai dengan supplier yang dipilih.',
            'SUPPLIER_INVOICE_MISMATCH'
          );
        }
      }

      const targetSite = await SiteStockService.resolveTargetSite(client, validated.site_id);

      const receiptId = generateUUIDv7();
      const receiptCode = await this.generateUniqueReceiptCode(client);
      const actorName = (actor.fullName || 'Staf Gudang').slice(0, 100);

      // 3. Insert header dengan status awal PENDING & site_id tujuan
      await client.query(
        `INSERT INTO goods_receipts (
          id, receipt_code, site_id, supplier_id, supplier_invoice_id,
          delivery_note_no, purchase_order_no, driver_name, vehicle_plate,
          status, notes, user_id, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING', $10, $11, $12)`,
        [
          receiptId,
          receiptCode,
          targetSite.id,
          validated.supplier_id,
          validated.supplier_invoice_id,
          validated.delivery_note_no,
          validated.purchase_order_no,
          validated.driver_name,
          validated.vehicle_plate,
          validated.notes,
          actor.userId || null,
          actorName,
        ]
      );

      const immediateEventItems: any[] = [];

      // 4. Proses setiap item
      for (const item of validated.items) {
        const varRes = await client.query(
          `SELECT pv.*, p.name AS product_name,
                  COALESCE(
                    (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE LIMIT 1),
                    (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC LIMIT 1),
                    'Unit'
                  ) AS base_unit_name
           FROM product_variants pv
           JOIN products p ON p.id = pv.product_id
           WHERE pv.id = $1
           FOR UPDATE OF pv`,
          [item.variant_id]
        );

        if (varRes.rows.length === 0) {
          throw new AppHttpError(
            404,
            `Varian produk (${item.variant_id}) tidak ditemukan.`,
            'VARIANT_NOT_FOUND'
          );
        }

        const variantRow = varRes.rows[0];
        const baseUnitName = String(variantRow.base_unit_name || 'Unit');
        let resolvedUnitName = item.unit_name || baseUnitName;
        let resolvedFactor = item.conversion_factor || 1;

        // Jika unit_name diberikan namun conversion_factor tidak dikirim, cari dari variant_units
        if (item.unit_name && !item.conversion_factor) {
          const uRes = await client.query(
            `SELECT unit_name, conversion_factor
             FROM variant_units
             WHERE variant_id = $1 AND LOWER(BTRIM(unit_name)) = LOWER(BTRIM($2))
             LIMIT 1`,
            [item.variant_id, item.unit_name]
          );
          if (uRes.rows.length > 0) {
            resolvedUnitName = uRes.rows[0].unit_name;
            resolvedFactor = Number(uRes.rows[0].conversion_factor) || 1;
          }
        }

        const immediateTotalBase = roundStockQty(item.qty_received_base + item.qty_rejected_base);
        let expectedBase = 0;
        let expectedUnit = 0;

        if (item.qty_expected_base !== null && item.qty_expected_base !== undefined && item.qty_expected_base > 0) {
          expectedBase = roundStockQty(item.qty_expected_base);
          expectedUnit =
            item.qty_expected_unit && item.qty_expected_unit > 0
              ? roundStockQty(item.qty_expected_unit)
              : roundStockQty(expectedBase / resolvedFactor);
        } else if (item.qty_expected_unit !== null && item.qty_expected_unit !== undefined && item.qty_expected_unit > 0) {
          expectedUnit = roundStockQty(item.qty_expected_unit);
          expectedBase = roundStockQty(expectedUnit * resolvedFactor);
        } else {
          // Mode Bongkar Langsung tanpa qty surat jalan terpisah -> expected = diterima + ditolak
          expectedBase = immediateTotalBase;
          expectedUnit = roundStockQty(expectedBase / resolvedFactor);
        }

        // Pastikan expectedBase minimal sebesar immediateTotalBase saat pembuatan awal
        if (immediateTotalBase > expectedBase) {
          expectedBase = immediateTotalBase;
          expectedUnit = roundStockQty(expectedBase / resolvedFactor);
        }

        const itemId = generateUUIDv7();
        await client.query(
          `INSERT INTO goods_receipt_items (
            id, goods_receipt_id, product_id, variant_id,
            unit_name, conversion_factor,
            qty_expected_unit, qty_expected_base,
            qty_received_base, qty_rejected_base,
            rejection_reason, notes
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            itemId,
            receiptId,
            variantRow.product_id,
            item.variant_id,
            resolvedUnitName,
            resolvedFactor,
            expectedUnit,
            expectedBase,
            item.qty_received_base,
            item.qty_rejected_base,
            item.rejection_reason,
            item.notes,
          ]
        );

        // Bila mode Bongkar Langsung menyertakan qty_received_base atau qty_rejected_base
        if (item.qty_received_base > 0 || item.qty_rejected_base > 0) {
          let movementId: string | null = null;

          // PENTING: HANYA qty_received_base (barang bagus) yang menambah stok lokasi & stock_movements.
          // Barang rusak yang ditolak di truk (qty_rejected_base) TIDAK menyentuh stok rak!
          if (item.qty_received_base > 0) {
            const refText = validated.delivery_note_no
              ? `${receiptCode} / ${validated.delivery_note_no}`
              : receiptCode;
            const rejectNoteSuffix =
              item.qty_rejected_base > 0
                ? ` [Ditolak rusak di truk: ${item.qty_rejected_base} ${baseUnitName} — ${item.rejection_reason}]`
                : '';
            const movementNotes =
              `Penerimaan truk ${receiptCode} (${suppRes.rows[0].name}) ke ${targetSite.name}: +${item.qty_received_base} ${baseUnitName} bagus` +
              rejectNoteSuffix +
              (item.notes ? ` • ${item.notes}` : '');

            const mutation = await SiteStockService.mutateSiteStock(client, {
              variantId: item.variant_id,
              targetSite,
              currentDelta: item.qty_received_base,
              skipReservedFloorCheck: true,
              movement: {
                movementType: 'PURCHASE_RESTOCK',
                referenceNo: refText.slice(0, 100),
                notes: movementNotes.slice(0, 1000),
                createdBy: actorName,
                userId: actor.userId || null,
              },
            });
            movementId = mutation.movementId;
          }

          immediateEventItems.push({
            item_id: itemId,
            product_id: variantRow.product_id,
            product_name: variantRow.product_name,
            variant_id: item.variant_id,
            variant_name: variantRow.variant_name,
            unit_name: resolvedUnitName,
            base_unit_name: baseUnitName,
            qty_received_base: item.qty_received_base,
            qty_rejected_base: item.qty_rejected_base,
            rejection_reason: item.rejection_reason,
            remaining_base_after: roundStockQty(
              Math.max(0, expectedBase - item.qty_received_base - item.qty_rejected_base)
            ),
            stock_movement_id: movementId,
          });
        }
      }

      // 5. Jika ada bongkar langsung saat pembuatan, catat event & hitung status dokumen
      if (immediateEventItems.length > 0) {
        const eventId = generateUUIDv7();
        await client.query(
          `INSERT INTO goods_receipt_events (
            id, goods_receipt_id, driver_name, vehicle_plate, delivery_note_no,
            notes, received_by, user_id, items
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
          [
            eventId,
            receiptId,
            validated.driver_name,
            validated.vehicle_plate,
            validated.delivery_note_no,
            validated.notes,
            actorName,
            actor.userId || null,
            JSON.stringify(immediateEventItems),
          ]
        );

        await this.recomputeAndUpdateReceiptStatus(client, receiptId);
      }

      const fullDetail = await this.getGoodsReceiptByIdOrCode(receiptId, {
        includeBuyPrice: Boolean(actor.includeBuyPrice),
        db: client,
      });

      if (idempotencyKey && idempotencyUserId && requestHash && fullDetail) {
        await saveIdempotencyResult(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
          statusCode: 201,
          responseBody: fullDetail,
        });
      }

      await client.query('COMMIT');
      return fullDetail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Memproses sesi bongkar barang (terima parsial/penuh & tolak rusak di truk).
   * - Hanya qty_received_base yang menambah stok rak (PURCHASE_RESTOCK).
   * - qty_rejected_base dicatat sebagai tolakan di truk tanpa mengurangi stok rak.
   * - Dilindungi idempotency_key transaksional.
   */
  static async receiveGoodsReceipt(
    receiptId: string,
    rawInput: unknown,
    actor: GoodsReceiptActor
  ) {
    const trimmedReceiptId = typeof receiptId === 'string' ? receiptId.trim() : '';
    if (!isValidUuid(trimmedReceiptId)) {
      throw new AppHttpError(400, 'Format ID dokumen penerimaan tidak valid.', 'INVALID_RECEIPT_ID');
    }

    const validated = validateReceiveGoodsReceiptInput(rawInput);

    const idempotencyKey = validated.idempotency_key;
    const idempotencyUserId = actor.userId;
    const idempotencyScope = 'POST:/goods-receipts/receive';
    const requestHash =
      idempotencyKey && idempotencyUserId
        ? computeRequestHash({
            receipt_id: trimmedReceiptId,
            items: validated.items,
            driver_name: validated.driver_name,
            vehicle_plate: validated.vehicle_plate,
            delivery_note_no: validated.delivery_note_no,
            notes: validated.notes,
            allow_over_receive: validated.allow_over_receive,
          })
        : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (idempotencyKey && idempotencyUserId && requestHash) {
        const idemCheck = await acquireAndCheckIdempotency<any>(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
        });
        if (idemCheck.hit && idemCheck.responseBody) {
          await client.query('COMMIT');
          const replayedBody = { ...idemCheck.responseBody };
          Object.defineProperty(replayedBody, '_idempotent_replayed', {
            value: true,
            enumerable: false,
          });
          return replayedBody;
        }
      }

      // 1. Kunci header dokumen
      const headerRes = await client.query(
        `SELECT gr.*, s.name AS supplier_name
         FROM goods_receipts gr
         JOIN suppliers s ON s.id = gr.supplier_id
         WHERE gr.id = $1
         FOR UPDATE OF gr`,
        [trimmedReceiptId]
      );

      if (headerRes.rows.length === 0) {
        throw new AppHttpError(404, 'Dokumen penerimaan barang tidak ditemukan.', 'RECEIPT_NOT_FOUND');
      }

      const receipt = headerRes.rows[0];
      if (receipt.status !== 'PENDING' && receipt.status !== 'PARTIAL') {
        throw new AppHttpError(
          400,
          `Dokumen penerimaan ${receipt.receipt_code} sudah berstatus ${receipt.status} dan tidak dapat menerima bongkaran baru.`,
          'RECEIPT_NOT_ACTIVE'
        );
      }

      const targetSite = await SiteStockService.resolveTargetSite(client, receipt.site_id);
      const actorName = (actor.fullName || 'Staf Gudang').slice(0, 100);
      const effectiveDeliveryNote = validated.delivery_note_no || receipt.delivery_note_no || null;
      const effectiveDriver = validated.driver_name || receipt.driver_name || null;
      const effectivePlate = validated.vehicle_plate || receipt.vehicle_plate || null;

      // Update info supir/plat/surat jalan pada header jika baru dilengkapi saat truk tiba
      await client.query(
        `UPDATE goods_receipts
         SET site_id = COALESCE(site_id, $1),
             delivery_note_no = COALESCE($2, delivery_note_no),
             driver_name = COALESCE($3, driver_name),
             vehicle_plate = COALESCE($4, vehicle_plate),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $5`,
        [
          targetSite.id,
          validated.delivery_note_no,
          validated.driver_name,
          validated.vehicle_plate,
          trimmedReceiptId,
        ]
      );

      const eventItemsSnapshot: any[] = [];

      // 2. Proses setiap item bongkar
      for (const reqItem of validated.items) {
        const itemRes = await client.query(
          `SELECT gri.*, p.name AS product_name, pv.variant_name, pv.current_stock,
                  COALESCE(
                    (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE LIMIT 1),
                    (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC LIMIT 1),
                    gri.unit_name
                  ) AS base_unit_name
           FROM goods_receipt_items gri
           JOIN products p ON p.id = gri.product_id
           JOIN product_variants pv ON pv.id = gri.variant_id
           WHERE gri.id = $1 AND gri.goods_receipt_id = $2
           FOR UPDATE OF gri, pv`,
          [reqItem.item_id, trimmedReceiptId]
        );

        if (itemRes.rows.length === 0) {
          throw new AppHttpError(
            404,
            `Item penerimaan (${reqItem.item_id}) tidak ditemukan pada dokumen ${receipt.receipt_code}.`,
            'RECEIPT_ITEM_NOT_FOUND'
          );
        }

        const itemRow = itemRes.rows[0];
        const expectedBase = roundStockQty(Number(itemRow.qty_expected_base || 0));
        const prevReceivedBase = roundStockQty(Number(itemRow.qty_received_base || 0));
        const prevRejectedBase = roundStockQty(Number(itemRow.qty_rejected_base || 0));
        const remainingBefore = roundStockQty(
          Math.max(0, expectedBase - prevReceivedBase - prevRejectedBase)
        );
        const sessionTotalBase = roundStockQty(
          reqItem.qty_received_base + reqItem.qty_rejected_base
        );

        if (!validated.allow_over_receive && sessionTotalBase > remainingBefore) {
          throw new AppHttpError(
            400,
            `Jumlah diterima + ditolak (${sessionTotalBase} ${itemRow.base_unit_name}) untuk "${itemRow.product_name} — ${itemRow.variant_name}" melebihi sisa surat jalan (${remainingBefore} ${itemRow.base_unit_name}).`,
            'OVER_RECEIVE_NOT_ALLOWED'
          );
        }

        const nextReceivedBase = roundStockQty(prevReceivedBase + reqItem.qty_received_base);
        const nextRejectedBase = roundStockQty(prevRejectedBase + reqItem.qty_rejected_base);
        const nextExpectedBase =
          validated.allow_over_receive && nextReceivedBase + nextRejectedBase > expectedBase
            ? roundStockQty(nextReceivedBase + nextRejectedBase)
            : expectedBase;

        const mergedRejectionReason = reqItem.rejection_reason
          ? itemRow.rejection_reason && itemRow.rejection_reason !== reqItem.rejection_reason
            ? `${itemRow.rejection_reason}; ${reqItem.rejection_reason}`
            : reqItem.rejection_reason
          : itemRow.rejection_reason;

        await client.query(
          `UPDATE goods_receipt_items
           SET qty_expected_base = $1,
               qty_received_base = $2,
               qty_rejected_base = $3,
               rejection_reason = $4,
               notes = COALESCE($5, notes),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $6`,
          [
            nextExpectedBase,
            nextReceivedBase,
            nextRejectedBase,
            mergedRejectionReason,
            reqItem.notes,
            reqItem.item_id,
          ]
        );

        let movementId: string | null = null;
        const baseUnitName = String(itemRow.base_unit_name || itemRow.unit_name || 'Unit');

        // PENTING: Hanya barang bagus (qty_received_base > 0) yang menambah stok lokasi.
        // Barang rusak yang ditolak di truk (qty_rejected_base > 0) TIDAK mengurangi stok rak.
        if (reqItem.qty_received_base > 0) {
          const refText = effectiveDeliveryNote
            ? `${receipt.receipt_code} / ${effectiveDeliveryNote}`
            : receipt.receipt_code;
          const rejectSuffix =
            reqItem.qty_rejected_base > 0
              ? ` [Ditolak rusak di truk: ${reqItem.qty_rejected_base} ${baseUnitName} — ${reqItem.rejection_reason}]`
              : '';
          const movementNotes =
            `Bongkar truk ${receipt.receipt_code} (${receipt.supplier_name}) ke ${targetSite.name}: +${reqItem.qty_received_base} ${baseUnitName} bagus` +
            rejectSuffix +
            (validated.notes ? ` • ${validated.notes}` : '');

          const mutation = await SiteStockService.mutateSiteStock(client, {
            variantId: itemRow.variant_id,
            targetSite,
            currentDelta: reqItem.qty_received_base,
            skipReservedFloorCheck: true,
            movement: {
              movementType: 'PURCHASE_RESTOCK',
              referenceNo: refText.slice(0, 100),
              notes: movementNotes.slice(0, 1000),
              createdBy: actorName,
              userId: actor.userId || null,
            },
          });
          movementId = mutation.movementId;
        }

        const remainingAfter = roundStockQty(
          Math.max(0, nextExpectedBase - nextReceivedBase - nextRejectedBase)
        );

        eventItemsSnapshot.push({
          item_id: reqItem.item_id,
          product_id: itemRow.product_id,
          product_name: itemRow.product_name,
          variant_id: itemRow.variant_id,
          variant_name: itemRow.variant_name,
          unit_name: itemRow.unit_name,
          base_unit_name: baseUnitName,
          qty_received_base: reqItem.qty_received_base,
          qty_rejected_base: reqItem.qty_rejected_base,
          rejection_reason: reqItem.rejection_reason,
          remaining_base_after: remainingAfter,
          stock_movement_id: movementId,
        });
      }

      // 3. Catat log sesi bongkar ke goods_receipt_events
      const eventId = generateUUIDv7();
      await client.query(
        `INSERT INTO goods_receipt_events (
          id, goods_receipt_id, driver_name, vehicle_plate, delivery_note_no,
          notes, received_by, user_id, items
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
        [
          eventId,
          trimmedReceiptId,
          effectiveDriver,
          effectivePlate,
          effectiveDeliveryNote,
          validated.notes,
          actorName,
          actor.userId || null,
          JSON.stringify(eventItemsSnapshot),
        ]
      );

      // 4. Evaluasi & perbarui status dokumen (PARTIAL vs COMPLETED)
      await this.recomputeAndUpdateReceiptStatus(client, trimmedReceiptId);

      const updatedDetail = await this.getGoodsReceiptByIdOrCode(trimmedReceiptId, {
        includeBuyPrice: Boolean(actor.includeBuyPrice),
        db: client,
      });

      if (idempotencyKey && idempotencyUserId && requestHash && updatedDetail) {
        await saveIdempotencyResult(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
          statusCode: 200,
          responseBody: updatedDetail,
        });
      }

      await client.query('COMMIT');
      return updatedDetail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Menambahkan item tambahan (susulan) ke dokumen Goods Receipt yang masih PENDING atau PARTIAL.
   */
  static async addGoodsReceiptItem(
    receiptId: string,
    rawInput: unknown,
    actor: GoodsReceiptActor
  ) {
    const trimmedReceiptId = typeof receiptId === 'string' ? receiptId.trim() : '';
    if (!isValidUuid(trimmedReceiptId)) {
      throw new AppHttpError(400, 'Format ID dokumen penerimaan tidak valid.', 'INVALID_RECEIPT_ID');
    }

    const validated = validateAddGoodsReceiptItemInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const headerRes = await client.query(
        'SELECT id, receipt_code, status FROM goods_receipts WHERE id = $1 FOR UPDATE',
        [trimmedReceiptId]
      );
      if (headerRes.rows.length === 0) {
        throw new AppHttpError(404, 'Dokumen penerimaan barang tidak ditemukan.', 'RECEIPT_NOT_FOUND');
      }
      const receipt = headerRes.rows[0];
      if (receipt.status !== 'PENDING' && receipt.status !== 'PARTIAL') {
        throw new AppHttpError(
          400,
          `Tidak dapat menambah item pada dokumen berstatus ${receipt.status}.`,
          'RECEIPT_NOT_ACTIVE'
        );
      }

      const dupRes = await client.query(
        'SELECT id FROM goods_receipt_items WHERE goods_receipt_id = $1 AND variant_id = $2 LIMIT 1',
        [trimmedReceiptId, validated.variant_id]
      );
      if (dupRes.rows.length > 0) {
        throw new AppHttpError(
          409,
          'Varian ini sudah terdaftar di dalam dokumen penerimaan tersebut.',
          'DUPLICATE_RECEIPT_VARIANT'
        );
      }

      const varRes = await client.query(
        `SELECT pv.*,
                COALESCE(
                  (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE LIMIT 1),
                  (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC LIMIT 1),
                  'Unit'
                ) AS base_unit_name
         FROM product_variants pv
         WHERE pv.id = $1`,
        [validated.variant_id]
      );
      if (varRes.rows.length === 0) {
        throw new AppHttpError(404, 'Varian produk tidak ditemukan.', 'VARIANT_NOT_FOUND');
      }

      const variantRow = varRes.rows[0];
      let resolvedUnitName = validated.unit_name || String(variantRow.base_unit_name || 'Unit');
      let resolvedFactor = validated.conversion_factor || 1;

      if (validated.unit_name && !validated.conversion_factor) {
        const uRes = await client.query(
          `SELECT unit_name, conversion_factor
           FROM variant_units
           WHERE variant_id = $1 AND LOWER(BTRIM(unit_name)) = LOWER(BTRIM($2))
           LIMIT 1`,
          [validated.variant_id, validated.unit_name]
        );
        if (uRes.rows.length > 0) {
          resolvedUnitName = uRes.rows[0].unit_name;
          resolvedFactor = Number(uRes.rows[0].conversion_factor) || 1;
        }
      }

      let expectedBase = 0;
      let expectedUnit = 0;
      if (validated.qty_expected_base && validated.qty_expected_base > 0) {
        expectedBase = roundStockQty(validated.qty_expected_base);
        expectedUnit =
          validated.qty_expected_unit && validated.qty_expected_unit > 0
            ? roundStockQty(validated.qty_expected_unit)
            : roundStockQty(expectedBase / resolvedFactor);
      } else {
        expectedUnit = roundStockQty(validated.qty_expected_unit || 0);
        expectedBase = roundStockQty(expectedUnit * resolvedFactor);
      }

      await client.query(
        `INSERT INTO goods_receipt_items (
          id, goods_receipt_id, product_id, variant_id,
          unit_name, conversion_factor,
          qty_expected_unit, qty_expected_base,
          qty_received_base, qty_rejected_base, notes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0, $9)`,
        [
          generateUUIDv7(),
          trimmedReceiptId,
          variantRow.product_id,
          validated.variant_id,
          resolvedUnitName,
          resolvedFactor,
          expectedUnit,
          expectedBase,
          validated.notes,
        ]
      );

      await this.recomputeAndUpdateReceiptStatus(client, trimmedReceiptId);

      const updated = await this.getGoodsReceiptByIdOrCode(trimmedReceiptId, {
        includeBuyPrice: Boolean(actor.includeBuyPrice),
        db: client,
      });

      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Menutup dokumen Goods Receipt yang sudah diterima sebagian (PARTIAL) apabila sisa
   * barang di surat jalan tidak jadi dikirimkan oleh supplier.
   */
  static async closePartialGoodsReceipt(
    receiptId: string,
    rawInput: unknown,
    actor: GoodsReceiptActor
  ) {
    const trimmedReceiptId = typeof receiptId === 'string' ? receiptId.trim() : '';
    if (!isValidUuid(trimmedReceiptId)) {
      throw new AppHttpError(400, 'Format ID dokumen penerimaan tidak valid.', 'INVALID_RECEIPT_ID');
    }

    const { notes } = validateClosePartialGoodsReceiptInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const headerRes = await client.query(
        'SELECT * FROM goods_receipts WHERE id = $1 FOR UPDATE',
        [trimmedReceiptId]
      );
      if (headerRes.rows.length === 0) {
        throw new AppHttpError(404, 'Dokumen penerimaan barang tidak ditemukan.', 'RECEIPT_NOT_FOUND');
      }

      const receipt = headerRes.rows[0];
      if (receipt.status !== 'PARTIAL') {
        throw new AppHttpError(
          400,
          'Hanya dokumen penerimaan berstatus PARTIAL yang dapat ditutup parsial.',
          'INVALID_RECEIPT_STATUS'
        );
      }

      const actorName = (actor.fullName || 'Staf Gudang').slice(0, 100);
      const mergedNotes = receipt.notes
        ? `${receipt.notes}\n[Ditutup Parsial oleh ${actorName}]: ${notes}`
        : `[Ditutup Parsial oleh ${actorName}]: ${notes}`;

      await client.query(
        `UPDATE goods_receipts
         SET status = 'CLOSED_PARTIAL',
             notes = $1,
             closed_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2`,
        [mergedNotes, trimmedReceiptId]
      );

      const updated = await this.getGoodsReceiptByIdOrCode(trimmedReceiptId, {
        includeBuyPrice: Boolean(actor.includeBuyPrice),
        db: client,
      });

      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Membatalkan dokumen Goods Receipt (hanya diizinkan apabila belum ada stok yang masuk rak).
   */
  static async cancelGoodsReceipt(
    receiptId: string,
    rawInput: unknown,
    actor: GoodsReceiptActor
  ) {
    const trimmedReceiptId = typeof receiptId === 'string' ? receiptId.trim() : '';
    if (!isValidUuid(trimmedReceiptId)) {
      throw new AppHttpError(400, 'Format ID dokumen penerimaan tidak valid.', 'INVALID_RECEIPT_ID');
    }

    const { reason } = validateCancelGoodsReceiptInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const headerRes = await client.query(
        'SELECT * FROM goods_receipts WHERE id = $1 FOR UPDATE',
        [trimmedReceiptId]
      );
      if (headerRes.rows.length === 0) {
        throw new AppHttpError(404, 'Dokumen penerimaan barang tidak ditemukan.', 'RECEIPT_NOT_FOUND');
      }

      const receipt = headerRes.rows[0];
      if (receipt.status === 'CANCELLED') {
        throw new AppHttpError(
          400,
          'Dokumen penerimaan ini sudah dibatalkan.',
          'RECEIPT_ALREADY_CANCELLED'
        );
      }
      if (receipt.status === 'COMPLETED' || receipt.status === 'CLOSED_PARTIAL') {
        throw new AppHttpError(
          400,
          `Dokumen penerimaan berstatus ${receipt.status} tidak dapat dibatalkan.`,
          'INVALID_RECEIPT_STATUS'
        );
      }

      const sumRes = await client.query(
        `SELECT COALESCE(SUM(qty_received_base), 0) AS total_received
         FROM goods_receipt_items
         WHERE goods_receipt_id = $1`,
        [trimmedReceiptId]
      );
      const totalReceived = roundStockQty(Number(sumRes.rows[0]?.total_received || 0));
      if (totalReceived > 0) {
        throw new AppHttpError(
          400,
          `Dokumen penerimaan tidak dapat dibatalkan karena sudah ada barang bagus yang masuk stok (${totalReceived} unit). Gunakan fitur Tutup Parsial untuk menyelesaikan sisa surat jalan.`,
          'RECEIPT_ALREADY_HAS_RECEIVED_STOCK'
        );
      }

      await client.query(
        `UPDATE goods_receipts
         SET status = 'CANCELLED',
             cancel_reason = $1,
             cancelled_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2`,
        [reason, trimmedReceiptId]
      );

      const updated = await this.getGoodsReceiptByIdOrCode(trimmedReceiptId, {
        includeBuyPrice: Boolean(actor.includeBuyPrice),
        db: client,
      });

      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Menghitung ulang status dokumen (PENDING / PARTIAL / COMPLETED) berdasarkan
   * progres qty_received_base + qty_rejected_base terhadap qty_expected_base.
   */
  private static async recomputeAndUpdateReceiptStatus(
    client: PoolClient,
    receiptId: string
  ): Promise<GoodsReceiptStatus> {
    const checkRes = await client.query(
      `SELECT
         COUNT(*)::int AS item_count,
         BOOL_AND((qty_received_base + qty_rejected_base) >= qty_expected_base AND qty_expected_base > 0) AS all_fulfilled,
         COALESCE(SUM(qty_received_base + qty_rejected_base), 0) AS total_processed
       FROM goods_receipt_items
       WHERE goods_receipt_id = $1`,
      [receiptId]
    );

    const row = checkRes.rows[0] || {};
    const allFulfilled = row.all_fulfilled === true && Number(row.item_count || 0) > 0;
    const totalProcessed = roundStockQty(Number(row.total_processed || 0));

    let nextStatus: GoodsReceiptStatus = 'PENDING';
    if (allFulfilled) {
      nextStatus = 'COMPLETED';
    } else if (totalProcessed > 0) {
      nextStatus = 'PARTIAL';
    }

    await client.query(
      `UPDATE goods_receipts
       SET status = $1::varchar,
           received_at = CASE WHEN $2::numeric > 0 THEN CURRENT_TIMESTAMP ELSE received_at END,
           completed_at = CASE WHEN $1::varchar = 'COMPLETED' THEN CURRENT_TIMESTAMP ELSE NULL END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $3`,
      [nextStatus, totalProcessed, receiptId]
    );

    return nextStatus;
  }
}

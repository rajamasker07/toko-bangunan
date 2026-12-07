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
import { MediaService } from './mediaService.js';
import { SiteStockService, type SiteStockSnapshot } from './siteStockService.js';
import { roundStockQty } from '../validators/stockValidator.js';
import {
  validateCreateGoodsIssueInput,
  validateVoidGoodsIssueInput,
  type GoodsIssueStatus,
  type GoodsIssueType,
} from '../validators/goodsIssueValidator.js';

export interface GoodsIssueActor {
  userId: string;
  fullName: string;
}

const ISSUE_TYPE_LABELS: Record<GoodsIssueType, string> = {
  SALE_MANUAL: 'Penjualan / Nota Manual',
  PROJECT_DELIVERY: 'Kirim Proyek / Borongan',
  INTERNAL_USE: 'Pemakaian Internal',
  SAMPLE_PROMO: 'Sampel / Promosi',
};

function resolveMovementTypeForIssue(issueType: GoodsIssueType): 'SALE_DEDUCT' | 'GOODS_ISSUE_INTERNAL' {
  if (issueType === 'SALE_MANUAL' || issueType === 'PROJECT_DELIVERY') {
    return 'SALE_DEDUCT';
  }
  return 'GOODS_ISSUE_INTERNAL';
}

export class GoodsIssueService {
  /**
   * Generate kode unik dokumen barang keluar: OUT-YYYYMMDD-XXXX
   */
  private static generateIssueCode(): string {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let suffix = '';
    for (let i = 0; i < 4; i++) {
      suffix += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return `OUT-${yyyy}${mm}${dd}-${suffix}`;
  }

  private static async generateUniqueIssueCode(client: PoolClient): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = this.generateIssueCode();
      const existsRes = await client.query(
        'SELECT 1 FROM goods_issues WHERE LOWER(BTRIM(issue_code)) = LOWER(BTRIM($1)) LIMIT 1',
        [candidate]
      );
      if (existsRes.rows.length === 0) {
        return candidate;
      }
    }
    return `${this.generateIssueCode()}${Math.floor(10 + Math.random() * 89)}`;
  }

  /**
   * Ringkasan KPI Barang Keluar untuk Dashboard Web & Beranda Mobile
   */
  static async getSummary() {
    const sql = `
      SELECT
        COUNT(*) FILTER (WHERE gi.status = 'COMPLETED' AND gi.issued_at >= CURRENT_DATE)::int AS today_count,
        COUNT(*) FILTER (
          WHERE gi.status = 'COMPLETED'
            AND gi.issued_at >= CURRENT_DATE
            AND gi.issue_type IN ('SALE_MANUAL', 'PROJECT_DELIVERY')
        )::int AS today_sale_count,
        COALESCE(
          SUM(
            CASE
              WHEN gi.status = 'COMPLETED' AND gi.issued_at >= CURRENT_DATE THEN item_agg.total_qty_base
              ELSE 0
            END
          ),
          0
        )::numeric AS today_qty_base,
        COUNT(*) FILTER (
          WHERE gi.status = 'COMPLETED'
            AND gi.issued_at >= CURRENT_DATE - INTERVAL '6 days'
        )::int AS week_count,
        COUNT(*) FILTER (WHERE gi.status = 'COMPLETED')::int AS total_completed,
        COUNT(*) FILTER (WHERE gi.status = 'VOIDED')::int AS voided_count
      FROM goods_issues gi
      LEFT JOIN (
        SELECT goods_issue_id, COALESCE(SUM(qty_base), 0)::numeric AS total_qty_base
        FROM goods_issue_items
        GROUP BY goods_issue_id
      ) item_agg ON item_agg.goods_issue_id = gi.id
    `;
    const res = await query(sql);
    const row = res.rows[0] || {};
    return {
      today_count: Number(row.today_count || 0),
      today_sale_count: Number(row.today_sale_count || 0),
      today_qty_base: roundStockQty(Number(row.today_qty_base || 0)),
      week_count: Number(row.week_count || 0),
      total_completed: Number(row.total_completed || 0),
      voided_count: Number(row.voided_count || 0),
    };
  }

  /**
   * Daftar dokumen Barang Keluar dengan filter status, tipe keluar, tanggal, & pencarian
   */
  static async listGoodsIssues(filters?: {
    status?: string;
    siteId?: string;
    issueType?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) {
    const params: any[] = [];
    const conditions: string[] = [];

    if (filters?.status && filters.status.toUpperCase() !== 'ALL') {
      params.push(filters.status.toUpperCase());
      conditions.push(`gi.status = $${params.length}`);
    }

    if (filters?.siteId && filters.siteId.trim() && filters.siteId.toUpperCase() !== 'ALL') {
      const trimmedSite = filters.siteId.trim();
      params.push(trimmedSite);
      if (isValidUuid(trimmedSite)) {
        conditions.push(`gi.site_id = $${params.length}`);
      } else {
        conditions.push(`UPPER(BTRIM(st.code)) = UPPER(BTRIM($${params.length}))`);
      }
    }

    if (filters?.issueType && filters.issueType.toUpperCase() !== 'ALL') {
      params.push(filters.issueType.toUpperCase());
      conditions.push(`gi.issue_type = $${params.length}`);
    }

    if (filters?.dateFrom && filters.dateFrom.trim()) {
      const d = new Date(filters.dateFrom.trim());
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(`gi.issued_at >= $${params.length}::timestamptz`);
      }
    }

    if (filters?.dateTo && filters.dateTo.trim()) {
      const d = new Date(filters.dateTo.trim());
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(`gi.issued_at <= $${params.length}::timestamptz`);
      }
    }

    if (filters?.search && filters.search.trim()) {
      params.push(`%${filters.search.trim().toLowerCase()}%`);
      const idx = params.length;
      conditions.push(`(
        LOWER(gi.issue_code) LIKE $${idx}
        OR LOWER(COALESCE(gi.recipient_name, '')) LIKE $${idx}
        OR LOWER(COALESCE(gi.manual_invoice_no, '')) LIKE $${idx}
        OR LOWER(COALESCE(gi.vehicle_plate, '')) LIKE $${idx}
        OR LOWER(COALESCE(gi.issued_by_name, '')) LIKE $${idx}
        OR EXISTS (
          SELECT 1
          FROM goods_issue_items gii
          JOIN product_variants pv ON pv.id = gii.variant_id
          JOIN products p ON p.id = gii.product_id
          WHERE gii.goods_issue_id = gi.id
            AND (
              LOWER(p.name) LIKE $${idx}
              OR LOWER(pv.variant_name) LIKE $${idx}
              OR LOWER(pv.sku) LIKE $${idx}
            )
        )
      )`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit =
      typeof filters?.limit === 'number' && Number.isFinite(filters.limit) && filters.limit > 0
        ? Math.min(Math.floor(filters.limit), 100)
        : 30;
    const offset =
      typeof filters?.offset === 'number' && Number.isFinite(filters.offset) && filters.offset >= 0
        ? Math.floor(filters.offset)
        : 0;

    const countRes = await query(
      `SELECT COUNT(*)::int AS total
       FROM goods_issues gi
       LEFT JOIN storage_sites st ON st.id = gi.site_id
       ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const listParams = [...params, limit, offset];
    const limitIdx = listParams.length - 1;
    const offsetIdx = listParams.length;

    const res = await query(
      `
      SELECT
        gi.*,
        st.code AS site_code,
        st.name AS site_name,
        COALESCE(agg.item_count, 0)::int AS item_count,
        COALESCE(agg.total_qty_base, 0)::numeric AS total_qty_base,
        COALESCE(agg.items_preview, '[]'::json) AS items
      FROM goods_issues gi
      LEFT JOIN storage_sites st ON st.id = gi.site_id
      LEFT JOIN (
        SELECT
          gii.goods_issue_id,
          COUNT(*)::int AS item_count,
          COALESCE(SUM(gii.qty_base), 0)::numeric AS total_qty_base,
          json_agg(
            json_build_object(
              'id', gii.id,
              'product_id', gii.product_id,
              'product_name', p.name,
              'variant_id', gii.variant_id,
              'variant_name', pv.variant_name,
              'sku', pv.sku,
              'barcode', pv.barcode,
              'unit_name', gii.unit_name,
              'conversion_factor', gii.conversion_factor,
              'qty_input', gii.qty_input,
              'qty_base', gii.qty_base,
              'stock_before', gii.stock_before,
              'stock_after', gii.stock_after,
              'notes', gii.notes
            ) ORDER BY gii.created_at ASC
          ) AS items_preview
        FROM goods_issue_items gii
        JOIN products p ON p.id = gii.product_id
        JOIN product_variants pv ON pv.id = gii.variant_id
        GROUP BY gii.goods_issue_id
      ) agg ON agg.goods_issue_id = gi.id
      ${whereClause}
      ORDER BY gi.issued_at DESC, gi.created_at DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
      `,
      listParams
    );

    const items = res.rows.map((row: any) => this.formatIssueRow(row));
    return { items, total, limit, offset };
  }

  /**
   * Ambil detail 1 dokumen Barang Keluar berdasarkan UUID atau issue_code (OUT-YYYYMMDD-XXXX)
   */
  static async getGoodsIssueByIdOrCode(idOrCode: string, db: Pool | PoolClient = pool) {
    const trimmed = String(idOrCode || '').trim();
    if (!trimmed) return null;

    const whereSql = isValidUuid(trimmed)
      ? 'gi.id = $1'
      : 'LOWER(BTRIM(gi.issue_code)) = LOWER(BTRIM($1))';

    const headerRes = await db.query(
      `SELECT gi.*, st.code AS site_code, st.name AS site_name
       FROM goods_issues gi
       LEFT JOIN storage_sites st ON st.id = gi.site_id
       WHERE ${whereSql}
       LIMIT 1`,
      [trimmed]
    );
    if (headerRes.rows.length === 0) {
      return null;
    }

    const header = headerRes.rows[0];
    const itemsRes = await db.query(
      `
      SELECT
        gii.*,
        p.name AS product_name,
        p.sku AS product_sku,
        c.name AS category_name,
        pv.variant_name,
        pv.sku,
        pv.barcode,
        pv.current_stock AS live_current_stock,
        COALESCE(pv.reserved_stock, 0) AS live_reserved_stock,
        (
          SELECT vu.unit_name
          FROM variant_units vu
          WHERE vu.variant_id = pv.id
          ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
          LIMIT 1
        ) AS base_unit_name
      FROM goods_issue_items gii
      JOIN products p ON p.id = gii.product_id
      LEFT JOIN categories c ON c.id = p.category_id
      JOIN product_variants pv ON pv.id = gii.variant_id
      WHERE gii.goods_issue_id = $1
      ORDER BY gii.created_at ASC
      `,
      [header.id]
    );

    const formattedItems = itemsRes.rows.map((it: any) => ({
      id: it.id,
      goods_issue_id: it.goods_issue_id,
      product_id: it.product_id,
      product_name: it.product_name,
      category_name: it.category_name ?? null,
      variant_id: it.variant_id,
      variant_name: it.variant_name,
      sku: it.sku,
      barcode: it.barcode ?? null,
      unit_name: it.unit_name,
      base_unit_name: it.base_unit_name || it.unit_name,
      conversion_factor: Number(it.conversion_factor || 1),
      qty_input: roundStockQty(Number(it.qty_input || 0)),
      qty_base: roundStockQty(Number(it.qty_base || 0)),
      stock_before: roundStockQty(Number(it.stock_before || 0)),
      stock_after: roundStockQty(Number(it.stock_after || 0)),
      live_current_stock: roundStockQty(Number(it.live_current_stock || 0)),
      live_reserved_stock: roundStockQty(Number(it.live_reserved_stock || 0)),
      notes: it.notes ?? null,
      stock_movement_id: it.stock_movement_id ?? null,
      void_stock_movement_id: it.void_stock_movement_id ?? null,
    }));

    const totalQtyBase = roundStockQty(
      formattedItems.reduce((sum, it) => sum + it.qty_base, 0)
    );

    return this.formatIssueRow({
      ...header,
      item_count: formattedItems.length,
      total_qty_base: totalQtyBase,
      items: formattedItems,
    });
  }

  /**
   * Catat dokumen Barang Keluar (Multi-Item & Multi-Satuan) secara atomik (ACID)
   * dengan Idempotency-Key dan guardrail stok bebas (current_stock - reserved_stock).
   */
  static async createGoodsIssue(rawInput: unknown, actor: GoodsIssueActor) {
    const input = validateCreateGoodsIssueInput(rawInput);
    const idempotencyKey = input.idempotency_key;
    const idempotencyScope = 'POST:/goods-issues';
    const requestHash = idempotencyKey
      ? computeRequestHash({
          issue_type: input.issue_type,
          site_id: input.site_id ?? null,
          recipient_name: input.recipient_name ?? null,
          manual_invoice_no: input.manual_invoice_no ?? null,
          vehicle_plate: input.vehicle_plate ?? null,
          driver_name: input.driver_name ?? null,
          notes: input.notes ?? null,
          photo_url: input.photo_url ?? null,
          signature_url: input.signature_url ?? null,
          external_sale_id: input.external_sale_id ?? null,
          external_delivery_id: input.external_delivery_id ?? null,
          items: input.items,
        })
      : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (idempotencyKey && requestHash) {
        const idemCheck = await acquireAndCheckIdempotency<any>(client, {
          userId: actor.userId,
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

      // Validasi referensi media POD opsional (foto muatan / tanda tangan penerima)
      const canonicalPhotoPath = await MediaService.resolveOptionalInternalMediaPath(
        input.photo_url,
        ['GOODS_ISSUE_PHOTO', 'PICKUP_PHOTO'],
        client
      );
      const canonicalSignaturePath = await MediaService.resolveOptionalInternalMediaPath(
        input.signature_url,
        ['GOODS_ISSUE_SIGNATURE', 'PICKUP_SIGNATURE'],
        client
      );

      // Resolve lokasi pengeluaran barang (fallback lokasi default aktif bila site_id tidak dikirim)
      const targetSite = await SiteStockService.resolveTargetSite(client, input.site_id);

      // Lock semua varian yang terlibat secara deterministik (ORDER BY id ASC FOR UPDATE)
      const uniqueVariantIds = Array.from(new Set(input.items.map((it) => it.variant_id))).sort();
      const variantsRes = await client.query(
        `
        SELECT
          pv.id,
          pv.product_id,
          pv.variant_name,
          pv.sku,
          pv.current_stock,
          COALESCE(pv.reserved_stock, 0) AS reserved_stock,
          p.name AS product_name,
          (
            SELECT vu.unit_name
            FROM variant_units vu
            WHERE vu.variant_id = pv.id
            ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
            LIMIT 1
          ) AS base_unit_name,
          COALESCE(
            (
              SELECT json_agg(
                json_build_object(
                  'unit_name', vu.unit_name,
                  'conversion_factor', vu.conversion_factor,
                  'is_base_unit', vu.is_base_unit
                )
              )
              FROM variant_units vu
              WHERE vu.variant_id = pv.id
            ),
            '[]'::json
          ) AS units
        FROM product_variants pv
        JOIN products p ON p.id = pv.product_id
        WHERE pv.id = ANY($1::uuid[])
        ORDER BY pv.id ASC
        FOR UPDATE OF pv
        `,
        [uniqueVariantIds]
      );

      const variantMap = new Map<string, any>();
      const siteStockMap = new Map<string, SiteStockSnapshot>();
      for (const row of variantsRes.rows) {
        variantMap.set(row.id, row);
        const siteStock = await SiteStockService.ensureAndLockSiteStock(
          client,
          targetSite.id,
          row.id,
          row
        );
        siteStockMap.set(row.id, siteStock);
      }

      // Resolusi satuan & total qty_base per varian sebelum menulis mutasi apa pun
      const resolvedLines: Array<{
        variant: any;
        unitName: string;
        conversionFactor: number;
        qtyInput: number;
        qtyBase: number;
        notes?: string;
      }> = [];
      const totalRequestedByVariant = new Map<string, number>();

      for (const line of input.items) {
        const vr = variantMap.get(line.variant_id);
        if (!vr) {
          throw new AppHttpError(
            404,
            `Varian produk (${line.variant_id}) tidak ditemukan di katalog.`,
            'VARIANT_NOT_FOUND'
          );
        }

        const units: Array<{ unit_name: string; conversion_factor: number; is_base_unit: boolean }> =
          Array.isArray(vr.units) ? vr.units : [];
        const baseUnitName = String(vr.base_unit_name || units[0]?.unit_name || 'Unit');

        let resolvedUnitName = line.unit_name || baseUnitName;
        let resolvedFactor = line.conversion_factor ?? 1;

        if (line.unit_name && line.conversion_factor === undefined) {
          const matchedUnit = units.find(
            (u) => u.unit_name.trim().toLowerCase() === line.unit_name!.trim().toLowerCase()
          );
          if (matchedUnit) {
            resolvedUnitName = matchedUnit.unit_name;
            resolvedFactor = Number(matchedUnit.conversion_factor || 1);
          }
        }

        const resolvedQtyBase =
          line.qty_base !== undefined
            ? roundStockQty(line.qty_base)
            : roundStockQty(line.qty_input * resolvedFactor);

        if (resolvedQtyBase <= 0) {
          throw new AppHttpError(
            400,
            `Jumlah keluar pada ${vr.product_name} (${vr.variant_name}) harus lebih dari 0.`,
            'INVALID_QTY'
          );
        }

        resolvedLines.push({
          variant: vr,
          unitName: resolvedUnitName,
          conversionFactor: Number(resolvedFactor.toFixed(4)),
          qtyInput: line.qty_input,
          qtyBase: resolvedQtyBase,
          notes: line.notes,
        });

        totalRequestedByVariant.set(
          vr.id,
          roundStockQty((totalRequestedByVariant.get(vr.id) || 0) + resolvedQtyBase)
        );
      }

      // Guardrail ketat per lokasi: cek available_stock (current - reserved - soft_hold) di targetSite
      const shortages: Array<{
        variant_id: string;
        product_name: string;
        variant_name: string;
        sku: string;
        site_id: string;
        site_code: string;
        site_name: string;
        requested_qty_base: number;
        current_stock: number;
        reserved_stock: number;
        available_stock: number;
      }> = [];
      let anyReservedViolationOnly = false;

      for (const [vid, requestedTotal] of totalRequestedByVariant.entries()) {
        const vr = variantMap.get(vid);
        const siteStock = siteStockMap.get(vid)!;
        const cur = siteStock.current_stock;
        const resv = roundStockQty(siteStock.reserved_stock + siteStock.soft_hold_stock);
        const avail = siteStock.available_stock;
        if (requestedTotal > avail) {
          if (requestedTotal <= cur && resv > 0) {
            anyReservedViolationOnly = true;
          }
          shortages.push({
            variant_id: vid,
            product_name: vr.product_name,
            variant_name: vr.variant_name,
            sku: vr.sku,
            site_id: targetSite.id,
            site_code: targetSite.code,
            site_name: targetSite.name,
            requested_qty_base: requestedTotal,
            current_stock: cur,
            reserved_stock: resv,
            available_stock: Math.max(0, avail),
          });
        }
      }

      if (shortages.length > 0) {
        const summaryText = shortages
          .slice(0, 3)
          .map(
            (s) =>
              `${s.product_name} (${s.variant_name}) di ${targetSite.name}: minta ${s.requested_qty_base}, bebas jual ${s.available_stock} (fisik ${s.current_stock}, ditahan ${s.reserved_stock})`
          )
          .join('; ');
        throw new AppHttpError(
          400,
          anyReservedViolationOnly
            ? `Stok bebas jual di ${targetSite.name} tidak mencukupi karena sebagian stok sedang ditahan untuk titipan pelanggan: ${summaryText}.`
            : `Stok bebas jual di ${targetSite.name} tidak mencukupi untuk pengeluaran barang: ${summaryText}.`,
          anyReservedViolationOnly ? 'STOCK_BELOW_RESERVED' : 'INSUFFICIENT_AVAILABLE_STOCK',
          { shortages }
        );
      }

      // Buat header dokumen goods_issues (menyimpan site_id)
      const issueId = generateUUIDv7();
      const issueCode = await this.generateUniqueIssueCode(client);
      const movementType = resolveMovementTypeForIssue(input.issue_type);
      const issueTypeLabel = ISSUE_TYPE_LABELS[input.issue_type];

      await client.query(
        `
        INSERT INTO goods_issues (
          id, issue_code, site_id, issue_type, status,
          recipient_name, manual_invoice_no, vehicle_plate, driver_name,
          notes, photo_url, signature_url,
          external_sale_id, external_delivery_id,
          issued_by_user_id, issued_by_name, issued_at
        ) VALUES (
          $1, $2, $3, $4, 'COMPLETED',
          $5, $6, $7, $8,
          $9, $10, $11,
          $12, $13,
          $14, $15, CURRENT_TIMESTAMP
        )
        `,
        [
          issueId,
          issueCode,
          targetSite.id,
          input.issue_type,
          input.recipient_name ?? null,
          input.manual_invoice_no ?? null,
          input.vehicle_plate ?? null,
          input.driver_name ?? null,
          input.notes ?? null,
          canonicalPhotoPath,
          canonicalSignaturePath,
          input.external_sale_id ?? null,
          input.external_delivery_id ?? null,
          actor.userId,
          actor.fullName.slice(0, 100),
        ]
      );

      // Terapkan pengurangan stok per baris di lokasi targetSite via SiteStockService
      for (const line of resolvedLines) {
        const vr = line.variant;
        const noteParts: string[] = [`${issueTypeLabel} (${issueCode}) [${targetSite.code}]`];
        if (input.recipient_name) noteParts.push(`Penerima: ${input.recipient_name}`);
        if (input.manual_invoice_no) noteParts.push(`Nota: ${input.manual_invoice_no}`);
        if (line.conversionFactor !== 1) {
          noteParts.push(`(${line.qtyInput} ${line.unitName} = ${line.qtyBase} ${vr.base_unit_name || 'Unit'})`);
        }
        if (line.notes) noteParts.push(line.notes);
        else if (input.notes) noteParts.push(input.notes);

        const mutation = await SiteStockService.mutateSiteStock(client, {
          variantId: vr.id,
          targetSite,
          currentDelta: roundStockQty(-line.qtyBase),
          movement: {
            movementType,
            referenceNo: input.manual_invoice_no || issueCode,
            notes: noteParts.join(' • ').slice(0, 1000),
            createdBy: actor.fullName.slice(0, 100),
            userId: actor.userId,
          },
        });

        await client.query(
          `
          INSERT INTO goods_issue_items (
            id, goods_issue_id, product_id, variant_id,
            unit_name, conversion_factor, qty_input, qty_base,
            stock_before, stock_after, notes, stock_movement_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          `,
          [
            generateUUIDv7(),
            issueId,
            vr.product_id,
            vr.id,
            line.unitName,
            line.conversionFactor,
            line.qtyInput,
            line.qtyBase,
            mutation.siteBefore.current_stock,
            mutation.siteAfter.current_stock,
            line.notes ?? null,
            mutation.movementId,
          ]
        );
      }

      const detail = await this.getGoodsIssueByIdOrCode(issueId, client);

      if (idempotencyKey && requestHash && detail) {
        await saveIdempotencyResult(client, {
          userId: actor.userId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
          statusCode: 201,
          responseBody: detail,
        });
      }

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
   * Batalkan (Void) dokumen Barang Keluar secara atomik & kembalikan stok seluruh item.
   */
  static async voidGoodsIssue(idOrCode: string, rawInput: unknown, actor: GoodsIssueActor) {
    const input = validateVoidGoodsIssueInput(rawInput);
    const idempotencyKey = input.idempotency_key;
    const idempotencyScope = 'POST:/goods-issues/void';

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const trimmed = String(idOrCode || '').trim();
      if (!trimmed) {
        throw new AppHttpError(404, 'Dokumen barang keluar tidak ditemukan.', 'GOODS_ISSUE_NOT_FOUND');
      }

      const lockSql = isValidUuid(trimmed)
        ? 'SELECT * FROM goods_issues WHERE id = $1 FOR UPDATE'
        : 'SELECT * FROM goods_issues WHERE LOWER(BTRIM(issue_code)) = LOWER(BTRIM($1)) FOR UPDATE';

      const headerRes = await client.query(lockSql, [trimmed]);
      if (headerRes.rows.length === 0) {
        throw new AppHttpError(404, 'Dokumen barang keluar tidak ditemukan.', 'GOODS_ISSUE_NOT_FOUND');
      }
      const issue = headerRes.rows[0];

      const requestHash = idempotencyKey
        ? computeRequestHash({
            goods_issue_id: issue.id,
            void_reason: input.void_reason,
          })
        : null;

      if (idempotencyKey && requestHash) {
        const idemCheck = await acquireAndCheckIdempotency<any>(client, {
          userId: actor.userId,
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

      if (issue.status === 'VOIDED') {
        throw new AppHttpError(
          400,
          `Dokumen barang keluar ${issue.issue_code} sudah pernah dibatalkan sebelumnya.`,
          'ALREADY_VOIDED'
        );
      }

      const targetSite = await SiteStockService.resolveTargetSite(client, issue.site_id, {
        allowInactive: true,
      });

      const itemsRes = await client.query(
        `SELECT * FROM goods_issue_items WHERE goods_issue_id = $1 ORDER BY variant_id ASC, created_at ASC`,
        [issue.id]
      );

      const uniqueVariantIds = Array.from(
        new Set(itemsRes.rows.map((r: any) => String(r.variant_id)))
      ).sort();

      // Kunci product_variants dalam urutan deterministik terlebih dahulu
      await client.query(
        `SELECT id FROM product_variants
         WHERE id = ANY($1::uuid[])
         ORDER BY id ASC
         FOR UPDATE`,
        [uniqueVariantIds]
      );

      for (const item of itemsRes.rows) {
        const vid = String(item.variant_id);
        const qtyBase = roundStockQty(Number(item.qty_base || 0));
        if (qtyBase <= 0) continue;

        const mutation = await SiteStockService.mutateSiteStock(client, {
          variantId: vid,
          targetSite,
          allowInactiveSite: true,
          currentDelta: qtyBase,
          skipReservedFloorCheck: true,
          movement: {
            movementType: 'GOODS_ISSUE_VOID',
            referenceNo: issue.issue_code,
            notes: `Batal Barang Keluar ${issue.issue_code} [${targetSite.code}] — Alasan: ${input.void_reason}`.slice(
              0,
              1000
            ),
            createdBy: actor.fullName.slice(0, 100),
            userId: actor.userId,
          },
        });

        await client.query(
          `UPDATE goods_issue_items SET void_stock_movement_id = $1 WHERE id = $2`,
          [mutation.movementId, item.id]
        );
      }

      await client.query(
        `
        UPDATE goods_issues
        SET status = 'VOIDED',
            voided_by_user_id = $2,
            voided_by_name = $3,
            voided_at = CURRENT_TIMESTAMP,
            void_reason = $4,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
        `,
        [issue.id, actor.userId, actor.fullName.slice(0, 100), input.void_reason]
      );

      const detail = await this.getGoodsIssueByIdOrCode(issue.id, client);

      if (idempotencyKey && requestHash && detail) {
        await saveIdempotencyResult(client, {
          userId: actor.userId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
          statusCode: 200,
          responseBody: detail,
        });
      }

      await client.query('COMMIT');
      return detail!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private static formatIssueRow(row: any) {
    return {
      id: row.id,
      issue_code: row.issue_code,
      site_id: row.site_id ?? null,
      site_code: row.site_code ?? null,
      site_name: row.site_name ?? null,
      issue_type: row.issue_type as GoodsIssueType,
      status: row.status as GoodsIssueStatus,
      recipient_name: row.recipient_name ?? null,
      manual_invoice_no: row.manual_invoice_no ?? null,
      vehicle_plate: row.vehicle_plate ?? null,
      driver_name: row.driver_name ?? null,
      notes: row.notes ?? null,
      photo_url: row.photo_url ? MediaService.signMediaUrl(row.photo_url) : null,
      signature_url: row.signature_url ? MediaService.signMediaUrl(row.signature_url) : null,
      external_sale_id: row.external_sale_id ?? null,
      external_delivery_id: row.external_delivery_id ?? null,
      issued_by_user_id: row.issued_by_user_id ?? null,
      issued_by_name: row.issued_by_name || 'Admin',
      issued_at: new Date(row.issued_at).toISOString(),
      voided_by_user_id: row.voided_by_user_id ?? null,
      voided_by_name: row.voided_by_name ?? null,
      voided_at: row.voided_at ? new Date(row.voided_at).toISOString() : null,
      void_reason: row.void_reason ?? null,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
      item_count: Number(row.item_count ?? (Array.isArray(row.items) ? row.items.length : 0)),
      total_qty_base: roundStockQty(Number(row.total_qty_base || 0)),
      items: Array.isArray(row.items) ? row.items : [],
    };
  }
}

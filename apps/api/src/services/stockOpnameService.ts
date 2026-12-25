import type { Pool, PoolClient } from 'pg';
import { pool, query } from '../config/db.js';
import { getRoleLevel, hasPermission } from '../config/rbac.js';
import type { UserRole } from '../types/auth.js';
import { AppHttpError } from '../utils/errors.js';
import {
  acquireAndCheckIdempotency,
  computeRequestHash,
  isValidUuid,
  saveIdempotencyResult,
} from '../utils/idempotency.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { roundStockQty } from '../validators/stockValidator.js';
import { SiteStockService, type SiteStockSnapshot } from './siteStockService.js';
import {
  DEFAULT_OPNAME_APPROVAL_CONFIG,
  computeItemVariance,
  normalizeOpnameConfig,
  validateAddOpnameItemInput,
  validateApproveOpnameInput,
  validateCancelOpnameInput,
  validateCreateOpnameSessionInput,
  validateOpnameConfigInput,
  validateRecordOpnameItemInput,
  validateRejectOpnameInput,
  validateSubmitOpnameInput,
  type OpnameApprovalThresholdConfig,
  type OpnameCountBreakdownItem,
  type StockOpnameScopeType,
  type StockOpnameStatus,
} from '../validators/stockOpnameValidator.js';

export interface StockOpnameActor {
  userId: string;
  fullName: string;
  role: UserRole;
}

const OPNAME_CONFIG_SETTING_KEY = 'opname_approval_threshold';

export function canApproveOpname(role: UserRole): boolean {
  return (
    hasPermission(role, 'stock:adjust') &&
    (getRoleLevel(role) >= 80 || hasPermission(role, 'master:write'))
  );
}

export function canViewOpnameBuyPrice(role: UserRole): boolean {
  return hasPermission(role, 'products:view_buy_price');
}

export class StockOpnameService {
  /**
   * Generate kode unik sesi opname: OPN-YYYYMMDD-XXXX
   */
  private static generateSessionCode(): string {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let suffix = '';
    for (let i = 0; i < 4; i++) {
      suffix += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return `OPN-${yyyy}${mm}${dd}-${suffix}`;
  }

  private static async generateUniqueSessionCode(client: PoolClient): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = this.generateSessionCode();
      const existsRes = await client.query(
        'SELECT 1 FROM stock_opname_sessions WHERE UPPER(BTRIM(session_code)) = UPPER(BTRIM($1)) LIMIT 1',
        [candidate]
      );
      if (existsRes.rows.length === 0) {
        return candidate;
      }
    }
    return `${this.generateSessionCode()}${Math.floor(10 + Math.random() * 89)}`;
  }

  private static async readConfig(
    runner: Pool | PoolClient = pool
  ): Promise<OpnameApprovalThresholdConfig> {
    const res = await runner.query(
      'SELECT value FROM store_settings WHERE key = $1 LIMIT 1',
      [OPNAME_CONFIG_SETTING_KEY]
    );
    if (res.rows.length === 0) {
      return { ...DEFAULT_OPNAME_APPROVAL_CONFIG };
    }
    return normalizeOpnameConfig(res.rows[0].value);
  }

  static async getConfig(): Promise<OpnameApprovalThresholdConfig> {
    return this.readConfig(pool);
  }

  static async updateConfig(
    rawInput: unknown,
    actor: StockOpnameActor
  ): Promise<OpnameApprovalThresholdConfig> {
    if (!canApproveOpname(actor.role)) {
      throw new AppHttpError(
        403,
        'Hanya Admin atau Owner yang berwenang mengubah ambang batas approval stock opname.',
        'OPNAME_APPROVER_ONLY'
      );
    }

    const validated = validateOpnameConfigInput(rawInput);

    await query(
      `INSERT INTO store_settings (key, value, description, updated_at, updated_by)
       VALUES ($1, $2::jsonb, $3, CURRENT_TIMESTAMP, $4)
       ON CONFLICT (key) DO UPDATE SET
         value = EXCLUDED.value,
         updated_at = CURRENT_TIMESTAMP,
         updated_by = EXCLUDED.updated_by`,
      [
        OPNAME_CONFIG_SETTING_KEY,
        JSON.stringify(validated),
        'Ambang batas selisih stock opname yang memerlukan approval admin/owner',
        actor.userId,
      ]
    );

    return validated;
  }

  /**
   * Ringkasan KPI Sesi Opname untuk Dashboard Beranda & Header Antrean Opname
   */
  static async getSummary(actor: StockOpnameActor) {
    const res = await query(`
      SELECT
        COUNT(*) FILTER (WHERE s.status = 'IN_PROGRESS')::int AS in_progress_count,
        COUNT(*) FILTER (WHERE s.status = 'PENDING_APPROVAL')::int AS pending_approval_count,
        COUNT(*) FILTER (
          WHERE s.status = 'COMPLETED'
            AND COALESCE(s.committed_at, s.updated_at) >= CURRENT_DATE
        )::int AS completed_today_count,
        COALESCE(
          (
            SELECT COUNT(*)::int
            FROM stock_opname_items i
            JOIN stock_opname_sessions ps ON ps.id = i.session_id
            WHERE ps.status = 'PENDING_APPROVAL'
              AND i.counted_qty_base IS NOT NULL
              AND i.requires_approval = TRUE
          ),
          0
        ) AS flagged_items_pending_count
      FROM stock_opname_sessions s
    `);

    const row = res.rows[0] || {};
    const config = await this.readConfig(pool);

    return {
      in_progress_count: Number(row.in_progress_count || 0),
      pending_approval_count: Number(row.pending_approval_count || 0),
      completed_today_count: Number(row.completed_today_count || 0),
      flagged_items_pending_count: Number(row.flagged_items_pending_count || 0),
      can_approve: canApproveOpname(actor.role),
      approval_config: config,
    };
  }

  /**
   * Daftar sesi stock opname dengan redaksi Blind Count server-side
   */
  static async listSessions(
    filters: {
      status?: string;
      siteId?: string;
      scopeType?: string;
      categoryId?: string;
      search?: string;
      dateFrom?: string;
      dateTo?: string;
      limit?: number;
      offset?: number;
    } = {},
    actor: StockOpnameActor
  ) {
    const params: any[] = [];
    const conditions: string[] = [];

    if (filters.status && filters.status.toUpperCase() !== 'ALL') {
      const st = filters.status.trim().toUpperCase();
      if (st === 'ACTIVE') {
        conditions.push(`s.status IN ('IN_PROGRESS', 'PENDING_APPROVAL')`);
      } else if (st.includes(',')) {
        const parts = st
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        if (parts.length > 0) {
          params.push(parts);
          conditions.push(`s.status = ANY($${params.length}::text[])`);
        }
      } else {
        params.push(st);
        conditions.push(`s.status = $${params.length}`);
      }
    }

    if (filters.dateFrom && filters.dateFrom.trim()) {
      const raw = filters.dateFrom.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(
          `COALESCE(s.committed_at, s.submitted_at, s.created_at) >= $${params.length}::timestamptz`
        );
      }
    }

    if (filters.dateTo && filters.dateTo.trim()) {
      const raw = filters.dateTo.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59.999`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(
          `COALESCE(s.committed_at, s.submitted_at, s.created_at) <= $${params.length}::timestamptz`
        );
      }
    }

    if (filters.siteId && filters.siteId.trim() && filters.siteId.toUpperCase() !== 'ALL') {
      const trimmedSite = filters.siteId.trim();
      params.push(trimmedSite);
      if (isValidUuid(trimmedSite)) {
        conditions.push(`s.site_id = $${params.length}`);
      } else {
        conditions.push(`UPPER(BTRIM(st.code)) = UPPER(BTRIM($${params.length}))`);
      }
    }

    if (filters.scopeType && filters.scopeType.toUpperCase() !== 'ALL') {
      params.push(filters.scopeType.trim().toUpperCase());
      conditions.push(`s.scope_type = $${params.length}`);
    }

    if (filters.categoryId) {
      if (!isValidUuid(filters.categoryId)) {
        throw new AppHttpError(400, 'Format categoryId tidak valid.', 'INVALID_CATEGORY_ID');
      }
      params.push(filters.categoryId.trim());
      conditions.push(`s.category_id = $${params.length}`);
    }

    if (filters.search && filters.search.trim()) {
      params.push(`%${filters.search.trim()}%`);
      const p = `$${params.length}`;
      conditions.push(
        `(s.session_code ILIKE ${p} OR s.title ILIKE ${p} OR COALESCE(s.zone_name, '') ILIKE ${p} OR COALESCE(c.name, '') ILIKE ${p})`
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(filters.limit) || 30, 1), 100);
    const offset = Math.max(Number(filters.offset) || 0, 0);

    const countRes = await query(
      `SELECT COUNT(*)::int AS total
       FROM stock_opname_sessions s
       LEFT JOIN storage_sites st ON st.id = s.site_id
       LEFT JOIN categories c ON c.id = s.category_id
       ${whereClause}`,
      params
    );

    const listParams = [...params, limit, offset];
    const rowsRes = await query(
      `SELECT
         s.*,
         st.code AS site_code,
         st.name AS site_name,
         c.name AS category_name,
         COUNT(i.id)::int AS total_items,
         COUNT(i.id) FILTER (WHERE i.counted_qty_base IS NOT NULL)::int AS counted_items,
         COUNT(i.id) FILTER (
           WHERE i.counted_qty_base IS NOT NULL AND COALESCE(i.variance_qty, 0) <> 0
         )::int AS items_with_variance,
         COUNT(i.id) FILTER (
           WHERE i.counted_qty_base IS NOT NULL AND i.requires_approval = TRUE
         )::int AS items_requiring_approval,
         COALESCE(
           SUM(ABS(COALESCE(i.variance_qty, 0))) FILTER (WHERE i.counted_qty_base IS NOT NULL),
           0
         )::numeric(12, 2) AS total_variance_abs
       FROM stock_opname_sessions s
       LEFT JOIN storage_sites st ON st.id = s.site_id
       LEFT JOIN categories c ON c.id = s.category_id
       LEFT JOIN stock_opname_items i ON i.session_id = s.id
       ${whereClause}
       GROUP BY s.id, st.code, st.name, c.name
       ORDER BY
         CASE s.status
           WHEN 'PENDING_APPROVAL' THEN 0
           WHEN 'IN_PROGRESS' THEN 1
           ELSE 2
         END ASC,
         s.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      listParams
    );

    const approver = canApproveOpname(actor.role);
    const items = rowsRes.rows.map((row: any) => {
      const totalItems = Number(row.total_items || 0);
      const countedItems = Number(row.counted_items || 0);
      const isBlindMasked = Boolean(
        row.is_blind_count && row.status === 'IN_PROGRESS' && !approver
      );

      return {
        id: row.id,
        session_code: row.session_code,
        site_id: row.site_id ?? null,
        site_code: row.site_code ?? null,
        site_name: row.site_name ?? null,
        title: row.title,
        scope_type: row.scope_type as StockOpnameScopeType,
        category_id: row.category_id ?? null,
        category_name: row.category_name ?? null,
        zone_name: row.zone_name ?? null,
        is_blind_count: Boolean(row.is_blind_count),
        is_blind_masked: isBlindMasked,
        status: row.status as StockOpnameStatus,
        notes: row.notes ?? null,
        approval_threshold_snapshot: normalizeOpnameConfig(row.approval_threshold_snapshot),
        created_by_user_id: row.created_by_user_id ?? null,
        created_by_name: row.created_by_name,
        submitted_by_user_id: row.submitted_by_user_id ?? null,
        submitted_by_name: row.submitted_by_name ?? null,
        submitted_at: row.submitted_at ? new Date(row.submitted_at).toISOString() : null,
        submit_notes: row.submit_notes ?? null,
        reviewed_by_user_id: row.reviewed_by_user_id ?? null,
        reviewed_by_name: row.reviewed_by_name ?? null,
        reviewed_at: row.reviewed_at ? new Date(row.reviewed_at).toISOString() : null,
        review_notes: row.review_notes ?? null,
        committed_at: row.committed_at ? new Date(row.committed_at).toISOString() : null,
        cancelled_at: row.cancelled_at ? new Date(row.cancelled_at).toISOString() : null,
        cancel_reason: row.cancel_reason ?? null,
        created_at: new Date(row.created_at).toISOString(),
        updated_at: new Date(row.updated_at).toISOString(),
        total_items: totalItems,
        counted_items: countedItems,
        uncounted_items: Math.max(0, totalItems - countedItems),
        items_with_variance: isBlindMasked ? null : Number(row.items_with_variance || 0),
        items_requiring_approval: isBlindMasked
          ? null
          : Number(row.items_requiring_approval || 0),
        total_variance_abs: isBlindMasked
          ? null
          : roundStockQty(Number(row.total_variance_abs || 0)),
      };
    });

    return {
      items,
      total: Number(countRes.rows[0]?.total || 0),
      limit,
      offset,
    };
  }

  /**
   * Ambil baris item hasil hitung opname lintas sesi untuk Laporan Selisih Stok Opname (Issue #61).
   * Mendukung evaluasi nilai selisih berbasis HPP (disensor bila tanpa products:view_buy_price)
   * maupun berbasis Harga Jual satuan dasar.
   */
  static async listVarianceItems(
    filters: {
      status?: string;
      siteId?: string;
      sessionId?: string;
      dateFrom?: string;
      dateTo?: string;
      onlyVariance?: boolean;
      search?: string;
      limit?: number;
      offset?: number;
    } = {},
    actor: StockOpnameActor
  ) {
    const approver = canApproveOpname(actor.role);
    const includeBuyPrice = canViewOpnameBuyPrice(actor.role);

    const params: any[] = [];
    const conditions: string[] = [
      `i.counted_qty_base IS NOT NULL`,
      `s.status <> 'CANCELLED'`,
    ];

    if (!approver) {
      conditions.push(`NOT (s.is_blind_count = TRUE AND s.status = 'IN_PROGRESS')`);
    }

    const rawStatus = (filters.status || 'COMPLETED').trim().toUpperCase();
    if (rawStatus && rawStatus !== 'ALL') {
      const parts = rawStatus
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      if (parts.length === 1) {
        params.push(parts[0]);
        conditions.push(`s.status = $${params.length}`);
      } else if (parts.length > 1) {
        params.push(parts);
        conditions.push(`s.status = ANY($${params.length}::text[])`);
      }
    }

    if (filters.siteId && filters.siteId.trim() && filters.siteId.toUpperCase() !== 'ALL') {
      const trimmedSite = filters.siteId.trim();
      params.push(trimmedSite);
      if (isValidUuid(trimmedSite)) {
        conditions.push(`s.site_id = $${params.length}`);
      } else {
        conditions.push(`UPPER(BTRIM(st.code)) = UPPER(BTRIM($${params.length}))`);
      }
    }

    if (filters.sessionId && filters.sessionId.trim()) {
      const trimmedSession = filters.sessionId.trim();
      params.push(trimmedSession);
      if (isValidUuid(trimmedSession)) {
        conditions.push(`s.id = $${params.length}`);
      } else {
        conditions.push(`UPPER(BTRIM(s.session_code)) = UPPER(BTRIM($${params.length}))`);
      }
    }

    if (filters.dateFrom && filters.dateFrom.trim()) {
      const raw = filters.dateFrom.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(
          `COALESCE(s.committed_at, s.submitted_at, s.created_at) >= $${params.length}::timestamptz`
        );
      }
    }

    if (filters.dateTo && filters.dateTo.trim()) {
      const raw = filters.dateTo.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59.999`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(
          `COALESCE(s.committed_at, s.submitted_at, s.created_at) <= $${params.length}::timestamptz`
        );
      }
    }

    if (filters.onlyVariance) {
      conditions.push(
        `COALESCE(i.committed_stock_change, i.variance_qty, i.counted_qty_base - i.system_stock_snapshot, 0) <> 0`
      );
    }

    if (filters.search && filters.search.trim()) {
      params.push(`%${filters.search.trim()}%`);
      const p = `$${params.length}`;
      conditions.push(
        `(p.name ILIKE ${p} OR pv.variant_name ILIKE ${p} OR COALESCE(pv.sku, '') ILIKE ${p} OR s.session_code ILIKE ${p} OR s.title ILIKE ${p} OR COALESCE(i.counted_by_name, '') ILIKE ${p} OR COALESCE(i.notes, '') ILIKE ${p})`
      );
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const limit = Math.min(Math.max(Number(filters.limit) || 1000, 1), 3000);
    const offset = Math.max(Number(filters.offset) || 0, 0);

    const countSql = `
      SELECT COUNT(*)::int AS total
      FROM stock_opname_items i
      JOIN stock_opname_sessions s ON s.id = i.session_id
      JOIN products p ON p.id = i.product_id
      JOIN product_variants pv ON pv.id = i.variant_id
      LEFT JOIN storage_sites st ON st.id = s.site_id
      ${whereClause}
    `;

    const listParams = [...params, limit, offset];
    const rowsSql = `
      SELECT
        i.id,
        i.session_id,
        s.session_code,
        s.title AS session_title,
        s.status AS session_status,
        s.site_id,
        st.code AS site_code,
        st.name AS site_name,
        COALESCE(s.committed_at, s.submitted_at, s.created_at) AS effective_date,
        i.product_id,
        p.name AS product_name,
        c.name AS category_name,
        i.variant_id,
        pv.variant_name,
        pv.sku AS variant_sku,
        COALESCE(
          (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE ORDER BY vu.created_at ASC LIMIT 1),
          (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC, vu.created_at ASC LIMIT 1),
          'Pcs'
        ) AS base_unit,
        COALESCE(i.committed_previous_stock, i.system_stock_snapshot, 0) AS system_qty,
        COALESCE(i.committed_new_stock, i.counted_qty_base, 0) AS physical_qty,
        COALESCE(
          i.committed_stock_change,
          i.variance_qty,
          i.counted_qty_base - i.system_stock_snapshot,
          0
        ) AS variance_qty,
        i.variance_pct,
        COALESCE(
          (SELECT vu.buy_price FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE ORDER BY vu.created_at ASC LIMIT 1),
          (SELECT CASE WHEN vu.conversion_factor > 0 THEN vu.buy_price / vu.conversion_factor ELSE 0 END FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC, vu.created_at ASC LIMIT 1),
          0
        ) AS base_buy_price,
        COALESCE(
          (SELECT vu.sell_price FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE ORDER BY vu.created_at ASC LIMIT 1),
          (SELECT CASE WHEN vu.conversion_factor > 0 THEN vu.sell_price / vu.conversion_factor ELSE 0 END FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC, vu.created_at ASC LIMIT 1),
          0
        ) AS base_sell_price,
        i.counted_by_name,
        s.reviewed_by_name,
        i.location_note,
        i.notes
      FROM stock_opname_items i
      JOIN stock_opname_sessions s ON s.id = i.session_id
      JOIN products p ON p.id = i.product_id
      LEFT JOIN categories c ON c.id = p.category_id
      JOIN product_variants pv ON pv.id = i.variant_id
      LEFT JOIN storage_sites st ON st.id = s.site_id
      ${whereClause}
      ORDER BY
        COALESCE(s.committed_at, s.submitted_at, s.created_at) DESC,
        p.name ASC,
        pv.variant_name ASC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;

    const [countRes, rowsRes] = await Promise.all([
      query(countSql, params),
      query(rowsSql, listParams),
    ]);

    const items = rowsRes.rows.map((r: any) => {
      const systemQty = roundStockQty(Number(r.system_qty || 0));
      const physicalQty = roundStockQty(Number(r.physical_qty || 0));
      const varianceQty = roundStockQty(Number(r.variance_qty || 0));
      const computedPct =
        systemQty > 0
          ? roundStockQty((varianceQty / systemQty) * 100)
          : varianceQty === 0
            ? 0
            : 100;
      const variancePct =
        r.variance_pct !== null && r.variance_pct !== undefined
          ? roundStockQty(Number(r.variance_pct))
          : computedPct;
      const buyPrice = Number(r.base_buy_price || 0);
      const sellPrice = Number(r.base_sell_price || 0);

      return {
        id: r.id,
        session_id: r.session_id,
        session_code: r.session_code,
        session_title: r.session_title,
        session_status: r.session_status as StockOpnameStatus,
        site_id: r.site_id ?? null,
        site_code: r.site_code ?? null,
        site_name: r.site_name ?? null,
        effective_date: new Date(r.effective_date).toISOString(),
        product_id: r.product_id,
        product_name: r.product_name,
        category_name: r.category_name ?? null,
        variant_id: r.variant_id,
        variant_name: r.variant_name,
        variant_sku: r.variant_sku || '',
        base_unit: r.base_unit || 'Pcs',
        system_qty: systemQty,
        physical_qty: physicalQty,
        variance_qty: varianceQty,
        variance_pct: variancePct,
        base_buy_price: includeBuyPrice ? roundStockQty(buyPrice) : null,
        estimated_buy_value: includeBuyPrice ? roundStockQty(varianceQty * buyPrice) : null,
        base_sell_price: roundStockQty(sellPrice),
        estimated_sell_value: roundStockQty(varianceQty * sellPrice),
        counted_by_name: r.counted_by_name ?? null,
        reviewed_by_name: r.reviewed_by_name ?? null,
        location_note: r.location_note ?? null,
        notes: r.notes ?? null,
      };
    });

    return {
      items,
      total: Number(countRes.rows[0]?.total || 0),
      can_view_buy_price: includeBuyPrice,
      limit,
      offset,
    };
  }

  /**
   * Ambil detail lengkap 1 sesi opname (UUID atau kode OPN-...) dengan redaksi Blind Count & RBAC HPP.
   */
  static async getSessionByIdOrCode(
    idOrCode: string,
    actor: StockOpnameActor,
    runner: Pool | PoolClient = pool
  ) {
    const trimmed = String(idOrCode || '').trim();
    if (!trimmed) return null;

    const lookupSql = isValidUuid(trimmed)
      ? `SELECT s.*, st.code AS site_code, st.name AS site_name, c.name AS category_name
         FROM stock_opname_sessions s
         LEFT JOIN storage_sites st ON st.id = s.site_id
         LEFT JOIN categories c ON c.id = s.category_id
         WHERE s.id = $1
         LIMIT 1`
      : `SELECT s.*, st.code AS site_code, st.name AS site_name, c.name AS category_name
         FROM stock_opname_sessions s
         LEFT JOIN storage_sites st ON st.id = s.site_id
         LEFT JOIN categories c ON c.id = s.category_id
         WHERE UPPER(BTRIM(s.session_code)) = UPPER(BTRIM($1))
         LIMIT 1`;

    const sessionRes = await runner.query(lookupSql, [trimmed]);
    const sessionRow = sessionRes.rows[0];
    if (!sessionRow) return null;

    const approver = canApproveOpname(actor.role);
    const includeBuyPrice = canViewOpnameBuyPrice(actor.role);
    const isBlindMasked = Boolean(
      sessionRow.is_blind_count && sessionRow.status === 'IN_PROGRESS' && !approver
    );

    const itemsRes = await runner.query(
      `SELECT
         i.*,
         p.name AS product_name,
         p.sku AS product_sku,
         c.name AS category_name,
         pv.variant_name,
         pv.sku AS variant_sku,
         pv.barcode AS variant_barcode,
         CASE
           WHEN $2::uuid IS NOT NULL THEN COALESCE(svs.current_stock, 0)
           ELSE pv.current_stock
         END AS live_current_stock,
         CASE
           WHEN $2::uuid IS NOT NULL THEN COALESCE(svs.reserved_stock, 0) + COALESCE(svs.soft_hold_stock, 0)
           ELSE pv.reserved_stock
         END AS live_reserved_stock,
         pv.min_stock AS variant_min_stock,
         COALESCE(
           (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE ORDER BY vu.created_at ASC LIMIT 1),
           (SELECT vu.unit_name FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC, vu.created_at ASC LIMIT 1),
           'Pcs'
         ) AS base_unit,
         COALESCE(
           (SELECT vu.buy_price FROM variant_units vu WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE ORDER BY vu.created_at ASC LIMIT 1),
           (SELECT CASE WHEN vu.conversion_factor > 0 THEN vu.buy_price / vu.conversion_factor ELSE 0 END FROM variant_units vu WHERE vu.variant_id = pv.id ORDER BY vu.conversion_factor ASC, vu.created_at ASC LIMIT 1),
           0
         ) AS base_buy_price
       FROM stock_opname_items i
       JOIN products p ON p.id = i.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       JOIN product_variants pv ON pv.id = i.variant_id
       LEFT JOIN site_variant_stocks svs
         ON svs.variant_id = pv.id AND svs.site_id = $2::uuid
       WHERE i.session_id = $1
       ORDER BY
         CASE WHEN i.counted_qty_base IS NULL THEN 0 ELSE 1 END ASC,
         p.name ASC,
         pv.variant_name ASC`,
      [sessionRow.id, sessionRow.site_id ?? null]
    );

    const variantIds = itemsRes.rows.map((r: any) => r.variant_id);
    const unitsByVariant = new Map<string, any[]>();
    if (variantIds.length > 0) {
      const unitsRes = await runner.query(
        `SELECT
           id,
           variant_id,
           unit_name,
           conversion_factor,
           is_base_unit,
           buy_price,
           sell_price,
           wholesale_price
         FROM variant_units
         WHERE variant_id = ANY($1::uuid[])
         ORDER BY is_base_unit DESC, conversion_factor ASC, created_at ASC`,
        [variantIds]
      );
      for (const u of unitsRes.rows) {
        const list = unitsByVariant.get(u.variant_id) || [];
        list.push({
          id: u.id,
          variant_id: u.variant_id,
          unit_name: u.unit_name,
          conversion_factor: Number(u.conversion_factor),
          is_base_unit: Boolean(u.is_base_unit),
          buy_price: includeBuyPrice ? Number(u.buy_price || 0) : null,
          sell_price: Number(u.sell_price || 0),
          wholesale_price:
            u.wholesale_price !== null && u.wholesale_price !== undefined
              ? Number(u.wholesale_price)
              : null,
        });
        unitsByVariant.set(u.variant_id, list);
      }
    }

    let countedItems = 0;
    let itemsWithVariance = 0;
    let itemsRequiringApproval = 0;
    let itemsBelowReserved = 0;
    let totalVarianceAbs = 0;
    let estimatedNetVarianceBuyValue = 0;

    const items = itemsRes.rows.map((r: any) => {
      const isCounted = r.counted_qty_base !== null && r.counted_qty_base !== undefined;
      const countedQty = isCounted ? roundStockQty(Number(r.counted_qty_base)) : null;
      const systemSnap = roundStockQty(Number(r.system_stock_snapshot));
      const reservedSnap = roundStockQty(Number(r.reserved_stock_snapshot || 0));
      const liveCurrent = roundStockQty(Number(r.live_current_stock));
      const liveReserved = roundStockQty(Number(r.live_reserved_stock || 0));
      const varianceQty =
        isCounted && r.variance_qty !== null && r.variance_qty !== undefined
          ? roundStockQty(Number(r.variance_qty))
          : null;
      const variancePct =
        isCounted && r.variance_pct !== null && r.variance_pct !== undefined
          ? roundStockQty(Number(r.variance_pct))
          : null;
      const requiresApproval = Boolean(r.requires_approval);
      const baseBuyPrice = Number(r.base_buy_price || 0);
      const estVarianceBuyVal =
        includeBuyPrice && varianceQty !== null
          ? roundStockQty(varianceQty * baseBuyPrice)
          : null;
      const isBelowLiveReserved = isCounted && countedQty !== null && countedQty < liveReserved;

      if (isCounted) {
        countedItems++;
        if (varianceQty !== null && varianceQty !== 0) {
          itemsWithVariance++;
          totalVarianceAbs = roundStockQty(totalVarianceAbs + Math.abs(varianceQty));
        }
        if (requiresApproval) {
          itemsRequiringApproval++;
        }
        if (isBelowLiveReserved) {
          itemsBelowReserved++;
        }
        if (estVarianceBuyVal !== null) {
          estimatedNetVarianceBuyValue = roundStockQty(
            estimatedNetVarianceBuyValue + estVarianceBuyVal
          );
        }
      }

      const breakdownRaw = Array.isArray(r.count_breakdown)
        ? r.count_breakdown
        : typeof r.count_breakdown === 'string'
          ? JSON.parse(r.count_breakdown)
          : [];

      return {
        id: r.id,
        session_id: r.session_id,
        product_id: r.product_id,
        product_name: r.product_name,
        product_sku: r.product_sku,
        category_name: r.category_name ?? null,
        variant_id: r.variant_id,
        variant_name: r.variant_name,
        variant_sku: r.variant_sku,
        variant_barcode: r.variant_barcode ?? null,
        base_unit: r.base_unit || 'Pcs',
        units: unitsByVariant.get(r.variant_id) || [],
        counted_qty_base: countedQty,
        count_breakdown: breakdownRaw as OpnameCountBreakdownItem[],
        location_note: r.location_note ?? null,
        notes: r.notes ?? null,
        counted_by_user_id: r.counted_by_user_id ?? null,
        counted_by_name: r.counted_by_name ?? null,
        counted_at: r.counted_at ? new Date(r.counted_at).toISOString() : null,
        // Kolom sensitif disensor server-side ketika Blind Count aktif untuk staf non-approver
        system_stock_snapshot: isBlindMasked ? null : systemSnap,
        reserved_stock_snapshot: isBlindMasked ? null : reservedSnap,
        live_current_stock: isBlindMasked ? null : liveCurrent,
        live_reserved_stock: isBlindMasked ? null : liveReserved,
        variance_qty: isBlindMasked ? null : varianceQty,
        variance_pct: isBlindMasked ? null : variancePct,
        requires_approval: isBlindMasked ? null : requiresApproval,
        below_live_reserved: isBlindMasked ? null : isBelowLiveReserved,
        // HPP selalu disensor bila role tidak memiliki products:view_buy_price
        base_buy_price: !isBlindMasked && includeBuyPrice ? roundStockQty(baseBuyPrice) : null,
        estimated_variance_buy_value: !isBlindMasked && includeBuyPrice ? estVarianceBuyVal : null,
        // Hasil batch commit
        committed_previous_stock:
          r.committed_previous_stock !== null && r.committed_previous_stock !== undefined
            ? roundStockQty(Number(r.committed_previous_stock))
            : null,
        committed_stock_change:
          r.committed_stock_change !== null && r.committed_stock_change !== undefined
            ? roundStockQty(Number(r.committed_stock_change))
            : null,
        committed_new_stock:
          r.committed_new_stock !== null && r.committed_new_stock !== undefined
            ? roundStockQty(Number(r.committed_new_stock))
            : null,
        stock_movement_id: r.stock_movement_id ?? null,
        created_at: new Date(r.created_at).toISOString(),
        updated_at: new Date(r.updated_at).toISOString(),
      };
    });

    const totalItems = items.length;

    return {
      id: sessionRow.id,
      session_code: sessionRow.session_code,
      site_id: sessionRow.site_id ?? null,
      site_code: sessionRow.site_code ?? null,
      site_name: sessionRow.site_name ?? null,
      title: sessionRow.title,
      scope_type: sessionRow.scope_type as StockOpnameScopeType,
      category_id: sessionRow.category_id ?? null,
      category_name: sessionRow.category_name ?? null,
      zone_name: sessionRow.zone_name ?? null,
      is_blind_count: Boolean(sessionRow.is_blind_count),
      is_blind_masked: isBlindMasked,
      can_approve: approver,
      status: sessionRow.status as StockOpnameStatus,
      notes: sessionRow.notes ?? null,
      approval_threshold_snapshot: normalizeOpnameConfig(sessionRow.approval_threshold_snapshot),
      created_by_user_id: sessionRow.created_by_user_id ?? null,
      created_by_name: sessionRow.created_by_name,
      submitted_by_user_id: sessionRow.submitted_by_user_id ?? null,
      submitted_by_name: sessionRow.submitted_by_name ?? null,
      submitted_at: sessionRow.submitted_at
        ? new Date(sessionRow.submitted_at).toISOString()
        : null,
      submit_notes: sessionRow.submit_notes ?? null,
      reviewed_by_user_id: sessionRow.reviewed_by_user_id ?? null,
      reviewed_by_name: sessionRow.reviewed_by_name ?? null,
      reviewed_at: sessionRow.reviewed_at
        ? new Date(sessionRow.reviewed_at).toISOString()
        : null,
      review_notes: sessionRow.review_notes ?? null,
      committed_at: sessionRow.committed_at
        ? new Date(sessionRow.committed_at).toISOString()
        : null,
      cancelled_at: sessionRow.cancelled_at
        ? new Date(sessionRow.cancelled_at).toISOString()
        : null,
      cancel_reason: sessionRow.cancel_reason ?? null,
      created_at: new Date(sessionRow.created_at).toISOString(),
      updated_at: new Date(sessionRow.updated_at).toISOString(),
      total_items: totalItems,
      counted_items: countedItems,
      uncounted_items: Math.max(0, totalItems - countedItems),
      items_with_variance: isBlindMasked ? null : itemsWithVariance,
      items_requiring_approval: isBlindMasked ? null : itemsRequiringApproval,
      items_below_reserved: isBlindMasked ? null : itemsBelowReserved,
      total_variance_abs: isBlindMasked ? null : totalVarianceAbs,
      estimated_net_variance_buy_value:
        !isBlindMasked && includeBuyPrice ? estimatedNetVarianceBuyValue : null,
      items,
    };
  }

  /**
   * Buat sesi stock opname baru berdasarkan cakupan (CATEGORY / ZONE / LOW_STOCK / CUSTOM)
   */
  static async createSession(rawInput: unknown, actor: StockOpnameActor) {
    const input = validateCreateOpnameSessionInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const config = await this.readConfig(client);

      let categoryName: string | null = null;
      if (input.category_id) {
        const catRes = await client.query(
          'SELECT id, name FROM categories WHERE id = $1 LIMIT 1',
          [input.category_id]
        );
        if (catRes.rows.length === 0) {
          throw new AppHttpError(404, 'Kategori yang dipilih tidak ditemukan.', 'CATEGORY_NOT_FOUND');
        }
        categoryName = catRes.rows[0].name;
      }

      // Resolusi lokasi opname (site_id eksplisit -> turunan dari warehouse_locations.site_id -> default site)
      let resolvedZoneName = input.zone_name ?? null;
      let resolvedLocationId = input.warehouse_location_id ?? null;
      let locationSiteId: string | null = null;

      if (resolvedLocationId) {
        const locRes = await client.query(
          'SELECT id, code, name, site_id FROM warehouse_locations WHERE id = $1 LIMIT 1',
          [resolvedLocationId]
        );
        if (locRes.rows.length === 0) {
          throw new AppHttpError(404, 'Lokasi rak/zona yang dipilih tidak ditemukan.', 'LOCATION_NOT_FOUND');
        }
        const locRow = locRes.rows[0];
        locationSiteId = locRow.site_id ?? null;
        if (!resolvedZoneName) {
          resolvedZoneName = `${locRow.code} — ${locRow.name}`.slice(0, 120);
        }
      }

      const targetSite = await SiteStockService.resolveTargetSite(
        client,
        input.site_id ?? locationSiteId
      );

      if (input.site_id && locationSiteId && targetSite.id !== locationSiteId) {
        throw new AppHttpError(
          400,
          'Lokasi rak/zona yang dipilih berada pada titik lokasi (site) yang berbeda dengan site_id sesi opname.',
          'LOCATION_SITE_MISMATCH'
        );
      }

      let variantRows: Array<{
        variant_id: string;
        product_id: string;
        placement_note?: string | null;
      }> = [];

      if (input.scope_type === 'CATEGORY') {
        const res = await client.query(
          `WITH RECURSIVE cat_tree AS (
             SELECT id FROM categories WHERE id = $1
             UNION ALL
             SELECT c.id FROM categories c INNER JOIN cat_tree ct ON c.parent_id = ct.id
           )
           SELECT
             pv.id AS variant_id,
             pv.product_id
           FROM product_variants pv
           JOIN products p ON p.id = pv.product_id
           WHERE p.is_active = TRUE
             AND pv.is_active = TRUE
             AND p.category_id IN (SELECT id FROM cat_tree)
           ORDER BY p.name ASC, pv.variant_name ASC
           LIMIT $2`,
          [input.category_id, input.max_items]
        );
        variantRows = res.rows;
        if (variantRows.length === 0) {
          throw new AppHttpError(
            400,
            `Tidak ada varian aktif di kategori "${categoryName}" untuk dimasukkan ke sesi opname.`,
            'NO_VARIANTS_IN_SCOPE'
          );
        }
      } else if (input.scope_type === 'LOW_STOCK') {
        const res = await client.query(
          `SELECT
             pv.id AS variant_id,
             pv.product_id
           FROM product_variants pv
           JOIN products p ON p.id = pv.product_id
           LEFT JOIN site_variant_stocks svs
             ON svs.variant_id = pv.id AND svs.site_id = $2
           WHERE p.is_active = TRUE
             AND pv.is_active = TRUE
             AND COALESCE(svs.current_stock, 0) <= pv.min_stock
           ORDER BY (COALESCE(svs.current_stock, 0) - pv.min_stock) ASC, p.name ASC, pv.variant_name ASC
           LIMIT $1`,
          [input.max_items, targetSite.id]
        );
        variantRows = res.rows;
        if (variantRows.length === 0) {
          throw new AppHttpError(
            400,
            `Tidak ada varian aktif dengan stok menipis/habis di ${targetSite.name} saat ini.`,
            'NO_VARIANTS_IN_SCOPE'
          );
        }
      } else if (input.scope_type === 'ZONE') {
        if (resolvedLocationId && input.variant_ids.length === 0) {
          const res = await client.query(
            `SELECT
               pv.id AS variant_id,
               pv.product_id,
               vl.placement_note
             FROM variant_locations vl
             JOIN product_variants pv ON pv.id = vl.variant_id
             JOIN products p ON p.id = pv.product_id
             WHERE vl.location_id = $1
               AND p.is_active = TRUE
               AND pv.is_active = TRUE
             ORDER BY vl.is_primary DESC, p.name ASC, pv.variant_name ASC
             LIMIT $2`,
            [resolvedLocationId, input.max_items]
          );
          variantRows = res.rows;
        } else if (input.variant_ids.length > 0) {
          const res = await client.query(
            `SELECT
               pv.id AS variant_id,
               pv.product_id
             FROM product_variants pv
             JOIN products p ON p.id = pv.product_id
             WHERE pv.id = ANY($1::uuid[])
             ORDER BY p.name ASC, pv.variant_name ASC`,
            [input.variant_ids]
          );
          if (res.rows.length !== input.variant_ids.length) {
            throw new AppHttpError(
              404,
              'Sebagian varian yang dipilih tidak ditemukan.',
              'VARIANT_NOT_FOUND'
            );
          }
          variantRows = res.rows;
        } else if (input.category_id) {
          const res = await client.query(
            `WITH RECURSIVE cat_tree AS (
               SELECT id FROM categories WHERE id = $1
               UNION ALL
               SELECT c.id FROM categories c INNER JOIN cat_tree ct ON c.parent_id = ct.id
             )
             SELECT
               pv.id AS variant_id,
               pv.product_id
             FROM product_variants pv
             JOIN products p ON p.id = pv.product_id
             WHERE p.is_active = TRUE
               AND pv.is_active = TRUE
               AND p.category_id IN (SELECT id FROM cat_tree)
             ORDER BY p.name ASC, pv.variant_name ASC
             LIMIT $2`,
            [input.category_id, input.max_items]
          );
          variantRows = res.rows;
        }
      } else if (input.scope_type === 'CUSTOM' && input.variant_ids.length > 0) {
        const res = await client.query(
          `SELECT
             pv.id AS variant_id,
             pv.product_id
           FROM product_variants pv
           JOIN products p ON p.id = pv.product_id
           WHERE pv.id = ANY($1::uuid[])
           ORDER BY p.name ASC, pv.variant_name ASC`,
          [input.variant_ids]
        );
        if (res.rows.length !== input.variant_ids.length) {
          throw new AppHttpError(
            404,
            'Sebagian varian yang dipilih tidak ditemukan.',
            'VARIANT_NOT_FOUND'
          );
        }
        variantRows = res.rows;
      }

      const defaultTitle =
        input.scope_type === 'CATEGORY'
          ? `Opname Kategori ${categoryName}`
          : input.scope_type === 'ZONE'
            ? `Opname Zona ${resolvedZoneName}`
            : input.scope_type === 'LOW_STOCK'
              ? 'Opname Stok Menipis / Habis'
              : 'Opname Pilihan Manual';

      const sessionId = generateUUIDv7();
      const sessionCode = await this.generateUniqueSessionCode(client);
      const finalTitle = (input.title || defaultTitle).slice(0, 180);

      await client.query(
        `INSERT INTO stock_opname_sessions (
           id, session_code, site_id, title, scope_type, category_id, warehouse_location_id, zone_name,
           is_blind_count, status, notes, approval_threshold_snapshot,
           created_by_user_id, created_by_name
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8,
           $9, 'IN_PROGRESS', $10, $11::jsonb,
           $12, $13
         )`,
        [
          sessionId,
          sessionCode,
          targetSite.id,
          finalTitle,
          input.scope_type,
          input.category_id ?? null,
          resolvedLocationId,
          resolvedZoneName,
          input.is_blind_count,
          input.notes ?? null,
          JSON.stringify(config),
          actor.userId,
          actor.fullName,
        ]
      );

      for (const vr of variantRows) {
        const { siteStock } = await SiteStockService.lockVariantAndGetSiteStock(
          client,
          vr.variant_id,
          targetSite.id
        );
        await client.query(
          `INSERT INTO stock_opname_items (
             id, session_id, product_id, variant_id,
             system_stock_snapshot, reserved_stock_snapshot, location_note
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (session_id, variant_id) DO NOTHING`,
          [
            generateUUIDv7(),
            sessionId,
            vr.product_id,
            vr.variant_id,
            siteStock.current_stock,
            roundStockQty(siteStock.reserved_stock + siteStock.soft_hold_stock),
            vr.placement_note ? String(vr.placement_note).slice(0, 120) : null,
          ]
        );
      }

      const detail = await this.getSessionByIdOrCode(sessionId, actor, client);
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
   * Tambah varian on-the-fly ke dalam sesi IN_PROGRESS (mis. ditemukan saat scan di zona)
   */
  static async addItemToSession(
    sessionIdOrCode: string,
    rawInput: unknown,
    actor: StockOpnameActor
  ) {
    const input = validateAddOpnameItemInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const session = await this.lockSession(client, sessionIdOrCode);
      if (session.status !== 'IN_PROGRESS') {
        throw new AppHttpError(
          400,
          `Tidak dapat menambah item karena sesi opname berstatus ${session.status}.`,
          'SESSION_NOT_IN_PROGRESS'
        );
      }

      const targetSite = await SiteStockService.resolveTargetSite(client, session.site_id);
      const { variant, siteStock } = await SiteStockService.lockVariantAndGetSiteStock(
        client,
        input.variant_id,
        targetSite.id
      );

      const existingItem = await client.query(
        'SELECT id FROM stock_opname_items WHERE session_id = $1 AND variant_id = $2 LIMIT 1',
        [session.id, variant.id]
      );
      if (existingItem.rows.length === 0) {
        await client.query(
          `INSERT INTO stock_opname_items (
             id, session_id, product_id, variant_id,
             system_stock_snapshot, reserved_stock_snapshot,
             location_note, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            generateUUIDv7(),
            session.id,
            variant.product_id,
            variant.id,
            siteStock.current_stock,
            roundStockQty(siteStock.reserved_stock + siteStock.soft_hold_stock),
            input.location_note ?? null,
            input.notes ?? null,
          ]
        );
        await client.query(
          'UPDATE stock_opname_sessions SET site_id = COALESCE(site_id, $2), updated_at = CURRENT_TIMESTAMP WHERE id = $1',
          [session.id, targetSite.id]
        );
      }

      const detail = await this.getSessionByIdOrCode(session.id, actor, client);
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
   * Catat / perbarui hasil hitung fisik 1 varian dalam sesi IN_PROGRESS
   */
  static async recordItemCount(
    sessionIdOrCode: string,
    variantId: string,
    rawInput: unknown,
    actor: StockOpnameActor
  ) {
    if (!isValidUuid(variantId)) {
      throw new AppHttpError(400, 'Format variantId tidak valid.', 'INVALID_VARIANT_ID');
    }
    const input = validateRecordOpnameItemInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const session = await this.lockSession(client, sessionIdOrCode);
      if (session.status !== 'IN_PROGRESS') {
        throw new AppHttpError(
          400,
          `Tidak dapat mencatat hasil hitung karena sesi opname berstatus ${session.status}.`,
          'SESSION_NOT_IN_PROGRESS'
        );
      }

      const targetSite = await SiteStockService.resolveTargetSite(client, session.site_id);

      const itemRes = await client.query(
        `SELECT id, system_stock_snapshot
         FROM stock_opname_items
         WHERE session_id = $1 AND variant_id = $2
         FOR UPDATE`,
        [session.id, variantId.trim()]
      );

      let itemId: string;
      let systemSnapshot: number;

      if (itemRes.rows.length === 0) {
        const { variant: vr, siteStock } = await SiteStockService.lockVariantAndGetSiteStock(
          client,
          variantId.trim(),
          targetSite.id
        );
        itemId = generateUUIDv7();
        systemSnapshot = siteStock.current_stock;
        await client.query(
          `INSERT INTO stock_opname_items (
             id, session_id, product_id, variant_id,
             system_stock_snapshot, reserved_stock_snapshot
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            itemId,
            session.id,
            vr.product_id,
            vr.id,
            systemSnapshot,
            roundStockQty(siteStock.reserved_stock + siteStock.soft_hold_stock),
          ]
        );
      } else {
        itemId = itemRes.rows[0].id;
        systemSnapshot = roundStockQty(Number(itemRes.rows[0].system_stock_snapshot));
      }

      const config = normalizeOpnameConfig(session.approval_threshold_snapshot);

      // Issue #20 + #29: Validasi optimistik expected_previous_stock terhadap saldo lokasi sesi
      if (!input.clear_count && input.expected_previous_stock !== undefined) {
        const { variant: liveVr, siteStock: liveSiteStock } =
          await SiteStockService.lockVariantAndGetSiteStock(client, variantId.trim(), targetSite.id);
        const liveCurrent = liveSiteStock.current_stock;
        const liveReserved = roundStockQty(
          liveSiteStock.reserved_stock + liveSiteStock.soft_hold_stock
        );
        if (Math.abs(liveCurrent - input.expected_previous_stock) > 0.001) {
          const recentRes = await client.query(
            `SELECT id, movement_type, previous_stock, quantity_change, current_stock,
                    reference_no, notes, created_by, created_at
             FROM stock_movements
             WHERE variant_id = $1
               AND (site_id = $2 OR site_id IS NULL)
             ORDER BY created_at DESC
             LIMIT 5`,
            [liveVr.id, targetSite.id]
          );
          const countedQty = input.counted_qty_base!;
          const offlineDelta = roundStockQty(countedQty - input.expected_previous_stock);
          throw new AppHttpError(
            409,
            `Konflik stok opname pada ${liveVr.product_name} (${liveVr.variant_name}) di ${targetSite.name}: stok server berubah dari ${input.expected_previous_stock} menjadi ${liveCurrent} saat perangkat offline.`,
            'STOCK_OPNAME_CONFLICT',
            {
              conflict_type: 'STOCK_CHANGED_CONCURRENTLY',
              session_id: session.id,
              session_code: session.session_code,
              site_id: targetSite.id,
              site_code: targetSite.code,
              site_name: targetSite.name,
              variant_id: liveVr.id,
              product_id: liveVr.product_id,
              product_name: liveVr.product_name,
              variant_name: liveVr.variant_name,
              sku: liveVr.sku,
              expected_previous_stock: input.expected_previous_stock,
              server_current_stock: liveCurrent,
              server_reserved_stock: liveReserved,
              server_available_stock: liveSiteStock.available_stock,
              submitted_mode: 'SET',
              submitted_amount: countedQty,
              offline_delta: offlineDelta,
              suggested_delta_rebased_stock: roundStockQty(liveCurrent + offlineDelta),
              recent_movements: recentRes.rows.map((m: any) => ({
                id: m.id,
                movement_type: m.movement_type,
                previous_stock: roundStockQty(Number(m.previous_stock)),
                quantity_change: roundStockQty(Number(m.quantity_change)),
                current_stock: roundStockQty(Number(m.current_stock)),
                reference_no: m.reference_no ?? null,
                notes: m.notes ?? null,
                created_by: m.created_by ?? 'System',
                created_at: new Date(m.created_at).toISOString(),
              })),
            }
          );
        }
      }

      if (input.clear_count) {
        await client.query(
          `UPDATE stock_opname_items
           SET counted_qty_base = NULL,
               count_breakdown = '[]'::jsonb,
               variance_qty = NULL,
               variance_pct = NULL,
               requires_approval = FALSE,
               location_note = COALESCE($2, location_note),
               notes = COALESCE($3, notes),
               counted_by_user_id = NULL,
               counted_by_name = NULL,
               counted_at = NULL,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [
            itemId,
            input.location_note === undefined ? null : input.location_note,
            input.notes === undefined ? null : input.notes,
          ]
        );
      } else {
        const countedQty = input.counted_qty_base!;
        const variance = computeItemVariance(systemSnapshot, countedQty, config);

        await client.query(
          `UPDATE stock_opname_items
           SET counted_qty_base = $2,
               count_breakdown = $3::jsonb,
               variance_qty = $4,
               variance_pct = $5,
               requires_approval = $6,
               location_note = CASE WHEN $7::boolean THEN $8 ELSE location_note END,
               notes = CASE WHEN $9::boolean THEN $10 ELSE notes END,
               counted_by_user_id = $11,
               counted_by_name = $12,
               counted_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [
            itemId,
            countedQty,
            JSON.stringify(input.count_breakdown),
            variance.variance_qty,
            variance.variance_pct,
            variance.requires_approval,
            input.location_note !== undefined,
            input.location_note ?? null,
            input.notes !== undefined,
            input.notes ?? null,
            actor.userId,
            actor.fullName,
          ]
        );
      }

      await client.query(
        'UPDATE stock_opname_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [session.id]
      );

      const detail = await this.getSessionByIdOrCode(session.id, actor, client);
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
   * Submit sesi opname:
   * - Jika selisih kecil & tidak always_require_approval (atau disubmit oleh approver): langsung Batch Commit (COMPLETED)
   * - Jika ada item melewati ambang batas / always_require_approval oleh non-approver: PENDING_APPROVAL
   */
  static async submitSession(
    sessionIdOrCode: string,
    rawInput: unknown,
    actor: StockOpnameActor
  ) {
    const input = validateSubmitOpnameInput(rawInput);
    const idempotencyKey = input.idempotency_key;
    const idempotencyScope = 'POST:/stock-opnames/submit';

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const session = await this.lockSession(client, sessionIdOrCode);
      const requestHash = idempotencyKey
        ? computeRequestHash({
            session_id: session.id,
            allow_uncounted: input.allow_uncounted,
            submit_notes: input.submit_notes ?? null,
            enforce_expected_stock: Boolean(input.enforce_expected_stock),
            expected_stocks: input.expected_stocks ?? null,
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

      if (session.status !== 'IN_PROGRESS') {
        throw new AppHttpError(
          400,
          `Sesi opname berstatus ${session.status} dan tidak dapat disubmit.`,
          'SESSION_NOT_IN_PROGRESS'
        );
      }

      const itemsRes = await client.query(
        `SELECT id, variant_id, system_stock_snapshot, counted_qty_base, requires_approval
         FROM stock_opname_items
         WHERE session_id = $1`,
        [session.id]
      );

      const totalCount = itemsRes.rows.length;
      if (totalCount === 0) {
        throw new AppHttpError(
          400,
          'Sesi opname belum memiliki varian. Tambahkan minimal 1 varian dan hitung stok fisiknya terlebih dahulu.',
          'EMPTY_OPNAME_SESSION'
        );
      }

      const countedRows = itemsRes.rows.filter(
        (r: any) => r.counted_qty_base !== null && r.counted_qty_base !== undefined
      );
      const uncountedCount = totalCount - countedRows.length;

      if (countedRows.length === 0) {
        throw new AppHttpError(
          400,
          'Belum ada satu pun varian yang dihitung pada sesi ini.',
          'NO_COUNTED_ITEMS'
        );
      }

      if (uncountedCount > 0 && !input.allow_uncounted) {
        throw new AppHttpError(
          400,
          `Masih ada ${uncountedCount} varian yang belum dihitung. Hitung terlebih dahulu atau konfirmasi submit sebagian (allow_uncounted=true).`,
          'UNCOUNTED_ITEMS_REMAINING'
        );
      }

      // Gunakan konfigurasi terbaru saat submit sekaligus menyimpannya sebagai snapshot final
      const latestConfig = await this.readConfig(client);
      let hasFlaggedItem = false;

      for (const row of countedRows) {
        const variance = computeItemVariance(
          Number(row.system_stock_snapshot),
          Number(row.counted_qty_base),
          latestConfig
        );
        if (variance.requires_approval) {
          hasFlaggedItem = true;
        }
        await client.query(
          `UPDATE stock_opname_items
           SET variance_qty = $2,
               variance_pct = $3,
               requires_approval = $4,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [row.id, variance.variance_qty, variance.variance_pct, variance.requires_approval]
        );
      }

      const approver = canApproveOpname(actor.role);
      const needsApproval =
        !approver && (latestConfig.always_require_approval || hasFlaggedItem);

      if (needsApproval) {
        await client.query(
          `UPDATE stock_opname_sessions
           SET status = 'PENDING_APPROVAL',
               approval_threshold_snapshot = $2::jsonb,
               submitted_by_user_id = $3,
               submitted_by_name = $4,
               submitted_at = CURRENT_TIMESTAMP,
               submit_notes = $5,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [
            session.id,
            JSON.stringify(latestConfig),
            actor.userId,
            actor.fullName,
            input.submit_notes ?? null,
          ]
        );
      } else {
        // Auto-commit langsung (selisih kecil atau disubmit langsung oleh Admin/Owner)
        await this.commitCountedItemsTx(client, {
          sessionId: session.id,
          sessionCode: session.session_code,
          sessionTitle: session.title,
          siteId: session.site_id ?? null,
          actor,
          notePrefix: input.submit_notes
            ? `Opname ${session.session_code} (${session.title}) — ${input.submit_notes}`
            : `Opname ${session.session_code} (${session.title})`,
          enforceExpectedStock: input.enforce_expected_stock,
          expectedStocks: input.expected_stocks,
        });

        await client.query(
          `UPDATE stock_opname_sessions
           SET status = 'COMPLETED',
               approval_threshold_snapshot = $2::jsonb,
               submitted_by_user_id = $3,
               submitted_by_name = $4,
               submitted_at = CURRENT_TIMESTAMP,
               submit_notes = $5,
               reviewed_by_user_id = CASE WHEN $6::boolean THEN $3 ELSE reviewed_by_user_id END,
               reviewed_by_name = CASE WHEN $6::boolean THEN $4 ELSE reviewed_by_name END,
               reviewed_at = CASE WHEN $6::boolean THEN CURRENT_TIMESTAMP ELSE reviewed_at END,
               committed_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [
            session.id,
            JSON.stringify(latestConfig),
            actor.userId,
            actor.fullName,
            input.submit_notes ?? null,
            approver,
          ]
        );
      }

      const detail = await this.getSessionByIdOrCode(session.id, actor, client);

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

  /**
   * Setujui sesi PENDING_APPROVAL dan lakukan Batch Commit stok (Khusus Admin / Owner)
   */
  static async approveSession(
    sessionIdOrCode: string,
    rawInput: unknown,
    actor: StockOpnameActor
  ) {
    if (!canApproveOpname(actor.role)) {
      throw new AppHttpError(
        403,
        'Hanya Admin atau Owner yang berwenang menyetujui selisih stock opname.',
        'OPNAME_APPROVER_ONLY'
      );
    }

    const input = validateApproveOpnameInput(rawInput);
    const idempotencyKey = input.idempotency_key;
    const idempotencyScope = 'POST:/stock-opnames/approve';

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const session = await this.lockSession(client, sessionIdOrCode);
      const requestHash = idempotencyKey
        ? computeRequestHash({
            session_id: session.id,
            review_notes: input.review_notes ?? null,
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

      if (session.status !== 'PENDING_APPROVAL') {
        throw new AppHttpError(
          400,
          `Sesi opname berstatus ${session.status} dan tidak sedang menunggu approval.`,
          'SESSION_NOT_PENDING_APPROVAL'
        );
      }

      await this.commitCountedItemsTx(client, {
        sessionId: session.id,
        sessionCode: session.session_code,
        sessionTitle: session.title,
        siteId: session.site_id ?? null,
        actor,
        notePrefix: input.review_notes
          ? `Opname Disetujui ${session.session_code} (${session.title}) — ${input.review_notes}`
          : `Opname Disetujui ${session.session_code} (${session.title})`,
      });

      await client.query(
        `UPDATE stock_opname_sessions
         SET status = 'COMPLETED',
             reviewed_by_user_id = $2,
             reviewed_by_name = $3,
             reviewed_at = CURRENT_TIMESTAMP,
             review_notes = $4,
             committed_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [session.id, actor.userId, actor.fullName, input.review_notes ?? null]
      );

      const detail = await this.getSessionByIdOrCode(session.id, actor, client);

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

  /**
   * Tolak sesi PENDING_APPROVAL (Khusus Admin / Owner):
   * - reopen = true (default): kembalikan ke IN_PROGRESS agar staf hitung ulang dengan catatan review_notes
   * - reopen = false: tutup permanen sebagai REJECTED tanpa memodifikasi stok
   */
  static async rejectSession(
    sessionIdOrCode: string,
    rawInput: unknown,
    actor: StockOpnameActor
  ) {
    if (!canApproveOpname(actor.role)) {
      throw new AppHttpError(
        403,
        'Hanya Admin atau Owner yang berwenang menolak sesi stock opname.',
        'OPNAME_APPROVER_ONLY'
      );
    }

    const input = validateRejectOpnameInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const session = await this.lockSession(client, sessionIdOrCode);
      if (session.status !== 'PENDING_APPROVAL') {
        throw new AppHttpError(
          400,
          `Sesi opname berstatus ${session.status} dan tidak sedang menunggu approval.`,
          'SESSION_NOT_PENDING_APPROVAL'
        );
      }

      const nextStatus: StockOpnameStatus = input.reopen ? 'IN_PROGRESS' : 'REJECTED';

      await client.query(
        `UPDATE stock_opname_sessions
         SET status = $2,
             reviewed_by_user_id = $3,
             reviewed_by_name = $4,
             reviewed_at = CURRENT_TIMESTAMP,
             review_notes = $5,
             submitted_at = CASE WHEN $6::boolean THEN NULL ELSE submitted_at END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [
          session.id,
          nextStatus,
          actor.userId,
          actor.fullName,
          input.review_notes,
          input.reopen,
        ]
      );

      const detail = await this.getSessionByIdOrCode(session.id, actor, client);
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
   * Batalkan sesi opname sebelum dicommit (IN_PROGRESS, atau PENDING_APPROVAL oleh approver)
   */
  static async cancelSession(
    sessionIdOrCode: string,
    rawInput: unknown,
    actor: StockOpnameActor
  ) {
    const input = validateCancelOpnameInput(rawInput);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const session = await this.lockSession(client, sessionIdOrCode);
      if (session.status === 'COMPLETED' || session.status === 'REJECTED' || session.status === 'CANCELLED') {
        throw new AppHttpError(
          400,
          `Sesi opname sudah berstatus ${session.status} dan tidak dapat dibatalkan.`,
          'SESSION_CANNOT_BE_CANCELLED'
        );
      }
      if (session.status === 'PENDING_APPROVAL' && !canApproveOpname(actor.role)) {
        throw new AppHttpError(
          403,
          'Sesi yang sedang menunggu approval hanya dapat dibatalkan oleh Admin atau Owner.',
          'OPNAME_APPROVER_ONLY'
        );
      }

      await client.query(
        `UPDATE stock_opname_sessions
         SET status = 'CANCELLED',
             cancelled_at = CURRENT_TIMESTAMP,
             cancel_reason = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [session.id, input.cancel_reason]
      );

      const detail = await this.getSessionByIdOrCode(session.id, actor, client);
      await client.query('COMMIT');
      return detail!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private static async lockSession(client: PoolClient, idOrCode: string) {
    const trimmed = String(idOrCode || '').trim();
    if (!trimmed) {
      throw new AppHttpError(404, 'Sesi stock opname tidak ditemukan.', 'OPNAME_SESSION_NOT_FOUND');
    }

    const sql = isValidUuid(trimmed)
      ? 'SELECT * FROM stock_opname_sessions WHERE id = $1 FOR UPDATE'
      : 'SELECT * FROM stock_opname_sessions WHERE UPPER(BTRIM(session_code)) = UPPER(BTRIM($1)) FOR UPDATE';

    const res = await client.query(sql, [trimmed]);
    if (res.rows.length === 0) {
      throw new AppHttpError(404, 'Sesi stock opname tidak ditemukan.', 'OPNAME_SESSION_NOT_FOUND');
    }
    return res.rows[0];
  }

  /**
   * Batch commit transaksional semua item terhitung pada 1 sesi opname:
   * - Lock product_variants secara deterministik (ORDER BY id ASC FOR UPDATE)
   * - Validasi counted_qty_base >= live_reserved_stock
   * - Update stok & catat stock_movements (STOCK_OPNAME) hanya jika liveDelta !== 0
   */
  private static async commitCountedItemsTx(
    client: PoolClient,
    params: {
      sessionId: string;
      sessionCode: string;
      sessionTitle: string;
      siteId?: string | null;
      actor: StockOpnameActor;
      notePrefix: string;
      enforceExpectedStock?: boolean;
      expectedStocks?: Record<string, number>;
    }
  ) {
    const targetSite = await SiteStockService.resolveTargetSite(client, params.siteId);

    const itemsRes = await client.query(
      `SELECT
         i.id,
         i.product_id,
         i.variant_id,
         i.system_stock_snapshot,
         i.counted_qty_base,
         i.notes,
         i.location_note
       FROM stock_opname_items i
       WHERE i.session_id = $1
         AND i.counted_qty_base IS NOT NULL
       ORDER BY i.variant_id ASC`,
      [params.sessionId]
    );

    if (itemsRes.rows.length === 0) {
      throw new AppHttpError(
        400,
        'Tidak ada item terhitung untuk dicommit pada sesi opname ini.',
        'NO_COUNTED_ITEMS'
      );
    }

    const variantIds = itemsRes.rows.map((r: any) => r.variant_id);
    const lockedVariantsRes = await client.query(
      `SELECT
         pv.id,
         pv.product_id,
         pv.variant_name,
         pv.sku,
         pv.current_stock,
         pv.reserved_stock,
         p.name AS product_name
       FROM product_variants pv
       JOIN products p ON p.id = pv.product_id
       WHERE pv.id = ANY($1::uuid[])
       ORDER BY pv.id ASC
       FOR UPDATE OF pv`,
      [variantIds]
    );

    const variantMap = new Map<string, any>();
    const siteStockMap = new Map<string, SiteStockSnapshot>();
    for (const vr of lockedVariantsRes.rows) {
      variantMap.set(vr.id, vr);
      const siteStock = await SiteStockService.ensureAndLockSiteStock(
        client,
        targetSite.id,
        vr.id,
        vr
      );
      siteStockMap.set(vr.id, siteStock);
    }

    // Validasi guardrail reserved_stock per lokasi sebelum menulis mutasi apa pun
    const reservedViolations: string[] = [];
    for (const item of itemsRes.rows) {
      const vr = variantMap.get(item.variant_id);
      if (!vr) {
        throw new AppHttpError(
          404,
          'Salah satu varian pada sesi opname sudah tidak ditemukan di katalog.',
          'VARIANT_NOT_FOUND'
        );
      }
      const siteStock = siteStockMap.get(item.variant_id)!;
      const countedQty = roundStockQty(Number(item.counted_qty_base));
      const liveReserved = roundStockQty(siteStock.reserved_stock + siteStock.soft_hold_stock);
      if (countedQty < liveReserved) {
        reservedViolations.push(
          `${vr.product_name} (${vr.variant_name}, SKU ${vr.sku}) di ${targetSite.name}: fisik ${countedQty} < ditahan ${liveReserved}`
        );
      }
    }

    if (reservedViolations.length > 0) {
      throw new AppHttpError(
        400,
        `Gagal commit opname karena stok fisik lebih rendah dari stok titipan aktif: ${reservedViolations.slice(0, 3).join('; ')}${reservedViolations.length > 3 ? ` (+${reservedViolations.length - 3} lainnya)` : ''}.`,
        'STOCK_BELOW_RESERVED'
      );
    }

    // Issue #20 + #29: Validasi optimistik expected_previous_stock terhadap saldo lokasi sesi saat batch commit offline
    if (params.enforceExpectedStock || params.expectedStocks) {
      const conflicts: Array<Record<string, unknown>> = [];
      for (const item of itemsRes.rows) {
        const vr = variantMap.get(item.variant_id);
        const siteStock = siteStockMap.get(item.variant_id)!;
        const liveCurrent = siteStock.current_stock;
        const liveReserved = roundStockQty(siteStock.reserved_stock + siteStock.soft_hold_stock);
        const expectedStock =
          params.expectedStocks && params.expectedStocks[item.variant_id] !== undefined
            ? roundStockQty(Number(params.expectedStocks[item.variant_id]))
            : roundStockQty(Number(item.system_stock_snapshot || 0));

        if (Math.abs(liveCurrent - expectedStock) > 0.001) {
          const countedQty = roundStockQty(Number(item.counted_qty_base));
          const offlineDelta = roundStockQty(countedQty - expectedStock);
          const recentRes = await client.query(
            `SELECT id, movement_type, previous_stock, quantity_change, current_stock,
                    reference_no, notes, created_by, created_at
             FROM stock_movements
             WHERE variant_id = $1
               AND (site_id = $2 OR site_id IS NULL)
             ORDER BY created_at DESC
             LIMIT 5`,
            [vr.id, targetSite.id]
          );

          conflicts.push({
            conflict_type: 'STOCK_CHANGED_CONCURRENTLY',
            session_id: params.sessionId,
            session_code: params.sessionCode,
            site_id: targetSite.id,
            site_code: targetSite.code,
            site_name: targetSite.name,
            variant_id: vr.id,
            product_id: vr.product_id,
            product_name: vr.product_name,
            variant_name: vr.variant_name,
            sku: vr.sku,
            expected_previous_stock: expectedStock,
            server_current_stock: liveCurrent,
            server_reserved_stock: liveReserved,
            server_available_stock: siteStock.available_stock,
            submitted_mode: 'SET',
            submitted_amount: countedQty,
            offline_delta: offlineDelta,
            suggested_delta_rebased_stock: roundStockQty(liveCurrent + offlineDelta),
            recent_movements: recentRes.rows.map((m: any) => ({
              id: m.id,
              movement_type: m.movement_type,
              previous_stock: roundStockQty(Number(m.previous_stock)),
              quantity_change: roundStockQty(Number(m.quantity_change)),
              current_stock: roundStockQty(Number(m.current_stock)),
              reference_no: m.reference_no ?? null,
              notes: m.notes ?? null,
              created_by: m.created_by ?? 'System',
              created_at: new Date(m.created_at).toISOString(),
            })),
          });
        }
      }

      if (conflicts.length > 0) {
        const first = conflicts[0] as Record<string, any>;
        throw new AppHttpError(
          409,
          `Gagal commit sesi opname ${params.sessionCode}: ditemukan ${conflicts.length} varian yang stoknya sudah berubah di server sebelum sync (contoh: ${first.product_name} ${first.expected_previous_stock} -> ${first.server_current_stock}).`,
          'STOCK_OPNAME_CONFLICT',
          {
            ...(conflicts.length === 1 ? first : {}),
            conflict_type: 'OPNAME_SESSION_STOCK_CONFLICT',
            session_id: params.sessionId,
            session_code: params.sessionCode,
            site_id: targetSite.id,
            site_code: targetSite.code,
            site_name: targetSite.name,
            conflict_count: conflicts.length,
            conflicts,
          }
        );
      }
    }

    // Terapkan mutasi stok lokasi secara atomik & sinkronkan agregat product_variants
    for (const item of itemsRes.rows) {
      const vr = variantMap.get(item.variant_id);
      const siteStock = siteStockMap.get(item.variant_id)!;
      const prevLive = siteStock.current_stock;
      const newQty = roundStockQty(Number(item.counted_qty_base));
      const liveDelta = roundStockQty(newQty - prevLive);

      let movementId: string | null = null;

      if (liveDelta !== 0) {
        const itemNoteParts = [`${params.notePrefix} [${targetSite.code}]`];
        if (item.location_note) {
          itemNoteParts.push(`Lokasi: ${item.location_note}`);
        }
        if (item.notes) {
          itemNoteParts.push(item.notes);
        }

        const mutation = await SiteStockService.mutateSiteStock(client, {
          variantId: vr.id,
          targetSite,
          setCurrentStock: newQty,
          movement: {
            movementType: 'STOCK_OPNAME',
            referenceNo: params.sessionCode,
            notes: itemNoteParts.join(' • '),
            createdBy: params.actor.fullName,
            userId: params.actor.userId,
          },
        });
        movementId = mutation.movementId;
      }

      await client.query(
        `UPDATE stock_opname_items
         SET committed_previous_stock = $2,
             committed_stock_change = $3,
             committed_new_stock = $4,
             stock_movement_id = $5,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [item.id, prevLive, liveDelta, newQty, movementId]
      );
    }
  }
}

import ExcelJS from 'exceljs';
import type {
  StoreReplenishmentAlertItem,
  StoreReplenishmentAlertsResponse,
  StoreReplenishmentSeverity,
  StoreReplenishmentWarehouseSource,
} from '@sahabat/shared/types';
import { query } from '../config/db.js';
import { AppHttpError } from '../utils/errors.js';
import type {
  StockAlertsQueryInput,
  StoreReplenishmentQueryInput,
  VariantVelocityQueryInput,
  VelocityQueryInput,
} from '../validators/inventoryAnalyticsValidator.js';
import type { SalesPhone } from './supplierService.js';

export type StockAlertSeverity = 'OUT_OF_STOCK' | 'RESERVED_DEPLETED' | 'LOW_STOCK';

export type MovementClass =
  | 'FAST_MOVING'
  | 'MEDIUM_MOVING'
  | 'SLOW_MOVING'
  | 'DEAD_STOCK'
  | 'NO_STOCK_NO_HISTORY';

export interface RestockSupplierSalesContact {
  id: string;
  name: string;
  email: string | null;
  is_active: boolean;
  phones: SalesPhone[];
}

export interface StockAlertItem {
  variant_id: string;
  product_id: string;
  product_name: string;
  variant_name: string;
  sku: string | null;
  barcode: string | null;
  brand: string | null;
  category_id: string | null;
  category_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  supplier_phone: string | null;
  base_unit: string;
  current_stock: number;
  reserved_stock: number;
  available_stock: number;
  min_stock: number;
  severity: StockAlertSeverity;
  out_of_stock_since: string | null;
  days_out_of_stock: number | null;
  avg_daily_outflow_30d: number;
  days_of_supply: number | null;
  suggested_reorder_qty: number;
  base_buy_price: number | null;
  estimated_restock_cost: number | null;
  last_outbound_at: string | null;
}

export interface SupplierRestockGroup {
  supplier_id: string | null;
  supplier_name: string;
  supplier_code: string | null;
  supplier_phone: string | null;
  supplier_city: string | null;
  active_sales: RestockSupplierSalesContact[];
  out_of_stock_count: number;
  reserved_depleted_count: number;
  low_stock_count: number;
  total_items: number;
  total_suggested_qty: number;
  estimated_restock_cost: number | null;
  items: StockAlertItem[];
}

export interface StockAlertsResponse {
  generated_at: string;
  target_cover_days: number;
  include_buy_price: boolean;
  summary: {
    total_alerts: number;
    out_of_stock_count: number;
    reserved_depleted_count: number;
    low_stock_count: number;
    affected_suppliers_count: number;
    unassigned_supplier_items_count: number;
    total_estimated_restock_cost: number | null;
  };
  total: number;
  limit: number;
  offset: number;
  items: StockAlertItem[];
  supplier_groups: SupplierRestockGroup[];
}

export interface DailyStockFlowPoint {
  date: string;
  inflow_qty: number;
  demand_outflow_qty: number;
  non_sale_outflow_qty: number;
}

export interface VariantVelocityItem {
  variant_id: string;
  product_id: string;
  product_name: string;
  variant_name: string;
  sku: string | null;
  barcode: string | null;
  brand: string | null;
  category_id: string | null;
  category_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  base_unit: string;
  current_stock: number;
  reserved_stock: number;
  available_stock: number;
  min_stock: number;
  gross_demand_qty: number;
  void_reversal_qty: number;
  net_demand_qty: number;
  inflow_qty: number;
  non_sale_outflow_qty: number;
  outbound_tx_count: number;
  effective_period_days: number;
  stockout_days_in_period: number;
  in_stock_active_days: number;
  avg_daily_outflow: number;
  adjusted_daily_outflow: number;
  days_of_supply: number | null;
  movement_class: MovementClass;
  last_outbound_at: string | null;
  days_since_last_outbound: number | null;
  out_of_stock_since: string | null;
  days_out_of_stock: number | null;
  suggested_reorder_qty: number;
  base_buy_price: number | null;
  tied_up_capital_value: number | null;
  estimated_restock_cost: number | null;
}

export interface VelocityOverviewResponse {
  generated_at: string;
  period: {
    days: number;
    date_from: string;
    date_to: string;
  };
  target_cover_days: number;
  include_buy_price: boolean;
  summary: {
    total_variants_analyzed: number;
    fast_moving_count: number;
    medium_moving_count: number;
    slow_moving_count: number;
    dead_stock_count: number;
    no_stock_no_history_count: number;
    critical_dos_count: number;
    out_of_stock_count: number;
    total_net_demand_qty: number;
    total_inflow_qty: number;
    dead_stock_capital_value: number | null;
  };
  daily_trend: DailyStockFlowPoint[];
  total: number;
  limit: number;
  offset: number;
  items: VariantVelocityItem[];
}

export interface VariantVelocityDetailResponse {
  generated_at: string;
  period: {
    days: number;
    date_from: string;
    date_to: string;
  };
  target_cover_days: number;
  include_buy_price: boolean;
  variant: VariantVelocityItem;
  supplier_phone: string | null;
  active_sales: RestockSupplierSalesContact[];
  daily_trend: DailyStockFlowPoint[];
}

interface AnalyticsAccessOptions {
  includeBuyPrice?: boolean;
}

const MS_PER_DAY = 86_400_000;

function toNum(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function roundTo(value: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function formatDateIsoOnly(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function resolveDateWindow(params: { days?: number; dateFrom?: string; dateTo?: string }): {
  startDate: Date;
  endDate: Date;
  dateFromStr: string;
  dateToStr: string;
  windowDays: number;
} {
  const now = new Date();
  if (params.dateFrom || params.dateTo) {
    const endBase = params.dateTo ? new Date(`${params.dateTo}T23:59:59.999Z`) : now;
    const startBase = params.dateFrom
      ? new Date(`${params.dateFrom}T00:00:00.000Z`)
      : new Date(endBase.getTime() - ((params.days ?? 30) - 1) * MS_PER_DAY);

    const diffDays = Math.max(
      1,
      Math.ceil((endBase.getTime() - startBase.getTime()) / MS_PER_DAY)
    );
    return {
      startDate: startBase,
      endDate: endBase,
      dateFromStr: formatDateIsoOnly(startBase),
      dateToStr: formatDateIsoOnly(endBase),
      windowDays: diffDays,
    };
  }

  const days = Math.max(1, params.days ?? 30);
  const startDate = new Date(now.getTime() - days * MS_PER_DAY);
  return {
    startDate,
    endDate: now,
    dateFromStr: formatDateIsoOnly(startDate),
    dateToStr: formatDateIsoOnly(now),
    windowDays: days,
  };
}

function classifyMovement(params: {
  currentStock: number;
  netDemandQty: number;
  adjustedDailyOutflow: number;
  outboundTxCount: number;
  effectivePeriodDays: number;
}): MovementClass {
  if (params.netDemandQty <= 0) {
    return params.currentStock > 0 ? 'DEAD_STOCK' : 'NO_STOCK_NO_HISTORY';
  }

  const fastTxThreshold = Math.max(3, Math.ceil(params.effectivePeriodDays * 0.2));
  if (params.adjustedDailyOutflow >= 1 || params.outboundTxCount >= fastTxThreshold) {
    return 'FAST_MOVING';
  }

  if (params.adjustedDailyOutflow >= 0.2 || params.outboundTxCount >= 2) {
    return 'MEDIUM_MOVING';
  }

  return 'SLOW_MOVING';
}

function computeSuggestedReorderQty(params: {
  availableStock: number;
  minStock: number;
  dailyBurnRate: number;
  targetCoverDays: number;
  isOutOfStock: boolean;
}): number {
  const velocityTarget = params.dailyBurnRate > 0
    ? Math.ceil(params.dailyBurnRate * params.targetCoverDays)
    : 0;
  const targetStock = Math.max(params.minStock, velocityTarget);

  if (targetStock <= 0) {
    return params.isOutOfStock ? 1 : 0;
  }

  const deficit = Math.ceil(targetStock - params.availableStock);
  return Math.max(0, deficit);
}

function computeDaysBetween(earlierIso: string | null | undefined, refMs: number): number | null {
  if (!earlierIso) return null;
  const ts = new Date(earlierIso).getTime();
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.floor((refMs - ts) / MS_PER_DAY));
}

function computeStockoutDaysInPeriod(params: {
  currentStock: number;
  outOfStockSince: string | null;
  windowStartMs: number;
  windowEndMs: number;
  effectivePeriodDays: number;
}): number {
  if (params.currentStock > 0 || !params.outOfStockSince) return 0;
  const oosMs = new Date(params.outOfStockSince).getTime();
  if (!Number.isFinite(oosMs)) return 0;
  const overlapStart = Math.max(params.windowStartMs, oosMs);
  if (overlapStart >= params.windowEndMs) return 0;
  const overlapDays = Math.floor((params.windowEndMs - overlapStart) / MS_PER_DAY);
  return Math.max(0, Math.min(params.effectivePeriodDays, overlapDays));
}

function parseSalesContacts(raw: unknown): RestockSupplierSalesContact[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s: any) => s && typeof s === 'object' && s.is_active !== false)
    .map((s: any) => ({
      id: String(s.id),
      name: String(s.name || ''),
      email: s.email ? String(s.email) : null,
      is_active: s.is_active !== false,
      phones: Array.isArray(s.phones) ? s.phones : [],
    }));
}

function buildDailySeries(
  startDate: Date,
  endDate: Date,
  rows: Array<{
    day: string;
    inflow_qty: string | number;
    gross_demand_qty: string | number;
    void_reversal_qty: string | number;
    non_sale_outflow_qty: string | number;
  }>
): DailyStockFlowPoint[] {
  const rowMap = new Map<string, DailyStockFlowPoint>();
  for (const r of rows) {
    const dayKey = String(r.day).slice(0, 10);
    const gross = toNum(r.gross_demand_qty);
    const voidRev = toNum(r.void_reversal_qty);
    rowMap.set(dayKey, {
      date: dayKey,
      inflow_qty: roundTo(toNum(r.inflow_qty), 2),
      demand_outflow_qty: roundTo(Math.max(0, gross - voidRev), 2),
      non_sale_outflow_qty: roundTo(toNum(r.non_sale_outflow_qty), 2),
    });
  }

  const points: DailyStockFlowPoint[] = [];
  const cursor = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()));
  const endUtc = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate()));

  while (cursor <= endUtc) {
    const key = formatDateIsoOnly(cursor);
    points.push(
      rowMap.get(key) || {
        date: key,
        inflow_qty: 0,
        demand_outflow_qty: 0,
        non_sale_outflow_qty: 0,
      }
    );
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return points;
}

async function resolveOptionalSiteId(rawSiteId?: string): Promise<string | null> {
  if (!rawSiteId || !rawSiteId.trim() || rawSiteId.trim().toUpperCase() === 'ALL') {
    return null;
  }
  const trimmed = rawSiteId.trim();
  const res = await query(
    `SELECT id FROM storage_sites
     WHERE (CASE WHEN $1 ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN id = $1::uuid ELSE FALSE END)
        OR UPPER(BTRIM(code)) = UPPER(BTRIM($1))
     LIMIT 1`,
    [trimmed]
  );
  if (res.rows.length === 0) {
    throw new AppHttpError(404, `Lokasi penyimpanan "${trimmed}" tidak ditemukan`, 'SITE_NOT_FOUND');
  }
  return res.rows[0].id;
}

export class InventoryAnalyticsService {
  /**
   * Pusat Stok Kosong & Kritis (tanpa LIMIT 6) + Pengelompokan Daftar Belanja per Supplier
   */
  static async getStockAlerts(
    filters: StockAlertsQueryInput,
    options?: AnalyticsAccessOptions
  ): Promise<StockAlertsResponse> {
    const includeBuyPrice = options?.includeBuyPrice ?? true;
    const targetCoverDays = filters.targetCoverDays ?? 14;
    const now = new Date();
    const nowMs = now.getTime();
    const thirtyDaysAgo = new Date(nowMs - 30 * MS_PER_DAY);

    const resolvedSiteId = await resolveOptionalSiteId(filters.siteId);
    const params: any[] = [thirtyDaysAgo.toISOString()];
    let siteJoin = '';
    let smSiteFilter = '';
    let curExpr = 'pv.current_stock';
    let resExpr = 'pv.reserved_stock';
    let availExpr = '(pv.current_stock - pv.reserved_stock)';
    if (resolvedSiteId) {
      params.push(resolvedSiteId);
      const siteIdx = params.length;
      siteJoin = `LEFT JOIN site_variant_stocks svs ON svs.variant_id = pv.id AND svs.site_id = $${siteIdx}`;
      smSiteFilter = `AND sm.site_id = $${siteIdx}`;
      curExpr = 'COALESCE(svs.current_stock, 0)';
      resExpr = '(COALESCE(svs.reserved_stock, 0) + COALESCE(svs.soft_hold_stock, 0))';
      availExpr = `(${curExpr} - ${resExpr})`;
    }

    const conditions: string[] = [
      'p.is_active = TRUE',
      'pv.is_active = TRUE',
      `(
        ${curExpr} <= 0
        OR ${availExpr} <= 0
        OR (pv.min_stock > 0 AND ${availExpr} <= pv.min_stock)
      )`,
    ];

    if (filters.severity === 'OUT_OF_STOCK') {
      conditions.push(`${curExpr} <= 0`);
    } else if (filters.severity === 'RESERVED_DEPLETED') {
      conditions.push(`${curExpr} > 0 AND ${availExpr} <= 0`);
    } else if (filters.severity === 'LOW_STOCK') {
      conditions.push(
        `${availExpr} > 0 AND pv.min_stock > 0 AND ${availExpr} <= pv.min_stock`
      );
    }

    if (filters.supplierId) {
      if (filters.supplierId.toUpperCase() === 'UNASSIGNED') {
        conditions.push('p.supplier_id IS NULL');
      } else {
        params.push(filters.supplierId);
        conditions.push(`p.supplier_id = $${params.length}`);
      }
    }

    if (filters.categoryId) {
      params.push(filters.categoryId);
      conditions.push(`p.category_id = $${params.length}`);
    }

    if (filters.brand) {
      params.push(filters.brand.toLowerCase());
      conditions.push(`LOWER(COALESCE(b.name, '')) = $${params.length}`);
    }

    if (filters.search) {
      params.push(`%${filters.search.toLowerCase()}%`);
      const idx = params.length;
      conditions.push(`(
        LOWER(p.name) LIKE $${idx}
        OR LOWER(pv.variant_name) LIKE $${idx}
        OR LOWER(COALESCE(pv.sku, '')) LIKE $${idx}
        OR LOWER(COALESCE(pv.barcode, '')) LIKE $${idx}
        OR LOWER(COALESCE(b.name, '')) LIKE $${idx}
        OR LOWER(COALESCE(s.name, '')) LIKE $${idx}
      )`);
    }

    const sql = `
      WITH recent_demand AS (
        SELECT
          sm.variant_id,
          COALESCE(SUM(CASE WHEN sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP') THEN ABS(sm.quantity_change) ELSE 0 END), 0) AS gross_demand_30d,
          COALESCE(SUM(CASE
            WHEN sm.movement_type = 'GOODS_ISSUE_VOID'
             AND gi.issue_type IN ('SALE_MANUAL', 'PROJECT_DELIVERY')
            THEN ABS(sm.quantity_change)
            ELSE 0
          END), 0) AS void_reversal_30d
        FROM stock_movements sm
        LEFT JOIN goods_issue_items gii ON gii.void_stock_movement_id = sm.id
        LEFT JOIN goods_issues gi ON gi.id = gii.goods_issue_id
        WHERE sm.created_at >= $1
          AND sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP', 'GOODS_ISSUE_VOID')
          ${smSiteFilter}
        GROUP BY sm.variant_id
      ),
      last_outbound AS (
        SELECT
          sm.variant_id,
          MAX(sm.created_at) AS last_outbound_at
        FROM stock_movements sm
        WHERE sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP')
          ${smSiteFilter}
        GROUP BY sm.variant_id
      ),
      oos_transition AS (
        SELECT DISTINCT ON (sm.variant_id)
          sm.variant_id,
          sm.created_at AS transitioned_at
        FROM stock_movements sm
        WHERE sm.current_stock <= 0 AND sm.previous_stock > 0
          ${smSiteFilter}
        ORDER BY sm.variant_id, sm.created_at DESC
      ),
      oos_fallback AS (
        SELECT DISTINCT ON (sm.variant_id)
          sm.variant_id,
          sm.created_at AS fallback_at
        FROM stock_movements sm
        WHERE sm.current_stock <= 0
          ${smSiteFilter}
        ORDER BY sm.variant_id, sm.created_at DESC
      ),
      supplier_sales_agg AS (
        SELECT
          ss.supplier_id,
          json_agg(
            json_build_object(
              'id', ss.id,
              'name', ss.name,
              'email', ss.email,
              'is_active', ss.is_active,
              'phones', ss.phones
            ) ORDER BY ss.name ASC
          ) AS active_sales
        FROM supplier_sales ss
        WHERE ss.is_active = TRUE
        GROUP BY ss.supplier_id
      )
      SELECT
        pv.id AS variant_id,
        p.id AS product_id,
        p.name AS product_name,
        pv.variant_name,
        pv.sku,
        pv.barcode,
        b.name AS brand,
        p.category_id,
        c.name AS category_name,
        p.supplier_id,
        s.name AS supplier_name,
        s.code AS supplier_code,
        s.phone AS supplier_phone,
        s.city AS supplier_city,
        COALESCE(ssa.active_sales, '[]'::json) AS active_sales,
        COALESCE(bu.unit_name, 'Pcs') AS base_unit,
        ${curExpr} AS current_stock,
        ${resExpr} AS reserved_stock,
        ${availExpr} AS available_stock,
        pv.min_stock,
        COALESCE(bu.buy_price, 0) AS base_buy_price,
        pv.created_at AS variant_created_at,
        COALESCE(rd.gross_demand_30d, 0) AS gross_demand_30d,
        COALESCE(rd.void_reversal_30d, 0) AS void_reversal_30d,
        lo.last_outbound_at,
        COALESCE(ot.transitioned_at, ofb.fallback_at, pv.created_at) AS oos_since_candidate
      FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      ${siteJoin}
      LEFT JOIN LATERAL (
        SELECT vu.unit_name, vu.buy_price
        FROM variant_units vu
        WHERE vu.variant_id = pv.id
        ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
        LIMIT 1
      ) bu ON TRUE
      LEFT JOIN brands b ON b.id = p.brand_id
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN supplier_sales_agg ssa ON ssa.supplier_id = p.supplier_id
      LEFT JOIN recent_demand rd ON rd.variant_id = pv.id
      LEFT JOIN last_outbound lo ON lo.variant_id = pv.id
      LEFT JOIN oos_transition ot ON ot.variant_id = pv.id
      LEFT JOIN oos_fallback ofb ON ofb.variant_id = pv.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY
        CASE
          WHEN ${curExpr} <= 0 THEN 1
          WHEN ${availExpr} <= 0 THEN 2
          ELSE 3
        END ASC,
        ${availExpr} ASC,
        p.name ASC,
        pv.variant_name ASC
    `;

    const res = await query(sql, params);

    const allItems: StockAlertItem[] = [];
    const supplierMetaMap = new Map<
      string,
      {
        supplier_id: string | null;
        supplier_name: string;
        supplier_code: string | null;
        supplier_phone: string | null;
        supplier_city: string | null;
        active_sales: RestockSupplierSalesContact[];
        items: StockAlertItem[];
      }
    >();

    let outOfStockCount = 0;
    let reservedDepletedCount = 0;
    let lowStockCount = 0;
    let totalEstimatedCost = 0;
    let unassignedCount = 0;

    for (const row of res.rows) {
      const currentStock = toNum(row.current_stock);
      const reservedStock = toNum(row.reserved_stock);
      const availableStock = toNum(row.available_stock);
      const minStock = toNum(row.min_stock);
      const rawBuyPrice = toNum(row.base_buy_price);

      let severity: StockAlertSeverity;
      if (currentStock <= 0) {
        severity = 'OUT_OF_STOCK';
        outOfStockCount++;
      } else if (availableStock <= 0) {
        severity = 'RESERVED_DEPLETED';
        reservedDepletedCount++;
      } else {
        severity = 'LOW_STOCK';
        lowStockCount++;
      }

      const outOfStockSince =
        severity === 'OUT_OF_STOCK' && row.oos_since_candidate
          ? new Date(row.oos_since_candidate).toISOString()
          : null;
      const daysOutOfStock =
        severity === 'OUT_OF_STOCK' ? computeDaysBetween(outOfStockSince, nowMs) : null;

      const netDemand30d = Math.max(
        0,
        toNum(row.gross_demand_30d) - toNum(row.void_reversal_30d)
      );
      const variantAgeDays = Math.max(
        1,
        Math.min(30, Math.ceil((nowMs - new Date(row.variant_created_at).getTime()) / MS_PER_DAY))
      );
      const stockoutDays30d = computeStockoutDaysInPeriod({
        currentStock,
        outOfStockSince,
        windowStartMs: thirtyDaysAgo.getTime(),
        windowEndMs: nowMs,
        effectivePeriodDays: variantAgeDays,
      });
      const activeInStockDays = Math.max(1, variantAgeDays - stockoutDays30d);
      const avgDailyOutflow30d = roundTo(netDemand30d / activeInStockDays, 2);

      const daysOfSupply =
        availableStock <= 0
          ? 0
          : avgDailyOutflow30d > 0
            ? roundTo(availableStock / avgDailyOutflow30d, 1)
            : null;

      const suggestedReorderQty = computeSuggestedReorderQty({
        availableStock,
        minStock,
        dailyBurnRate: avgDailyOutflow30d,
        targetCoverDays,
        isOutOfStock: severity === 'OUT_OF_STOCK' || severity === 'RESERVED_DEPLETED',
      });

      const estimatedCost = includeBuyPrice
        ? roundTo(suggestedReorderQty * rawBuyPrice, 2)
        : null;
      if (includeBuyPrice && estimatedCost !== null) {
        totalEstimatedCost += estimatedCost;
      }

      const item: StockAlertItem = {
        variant_id: row.variant_id,
        product_id: row.product_id,
        product_name: row.product_name,
        variant_name: row.variant_name,
        sku: row.sku || null,
        barcode: row.barcode || null,
        brand: row.brand || null,
        category_id: row.category_id || null,
        category_name: row.category_name || null,
        supplier_id: row.supplier_id || null,
        supplier_name: row.supplier_name || null,
        supplier_phone: row.supplier_phone || null,
        base_unit: row.base_unit,
        current_stock: currentStock,
        reserved_stock: reservedStock,
        available_stock: availableStock,
        min_stock: minStock,
        severity,
        out_of_stock_since: outOfStockSince,
        days_out_of_stock: daysOutOfStock,
        avg_daily_outflow_30d: avgDailyOutflow30d,
        days_of_supply: daysOfSupply,
        suggested_reorder_qty: suggestedReorderQty,
        base_buy_price: includeBuyPrice ? rawBuyPrice : null,
        estimated_restock_cost: estimatedCost,
        last_outbound_at: row.last_outbound_at ? new Date(row.last_outbound_at).toISOString() : null,
      };

      allItems.push(item);

      const groupKey = row.supplier_id ? String(row.supplier_id) : '__UNASSIGNED__';
      if (!row.supplier_id) unassignedCount++;

      let group = supplierMetaMap.get(groupKey);
      if (!group) {
        group = {
          supplier_id: row.supplier_id || null,
          supplier_name: row.supplier_name || 'Belum Ada Supplier',
          supplier_code: row.supplier_code || null,
          supplier_phone: row.supplier_phone || null,
          supplier_city: row.supplier_city || null,
          active_sales: parseSalesContacts(row.active_sales),
          items: [],
        };
        supplierMetaMap.set(groupKey, group);
      }
      group.items.push(item);
    }

    const supplierGroups: SupplierRestockGroup[] = Array.from(supplierMetaMap.values())
      .map((g) => {
        const oos = g.items.filter((i) => i.severity === 'OUT_OF_STOCK').length;
        const resDep = g.items.filter((i) => i.severity === 'RESERVED_DEPLETED').length;
        const low = g.items.filter((i) => i.severity === 'LOW_STOCK').length;
        const totalSuggestedQty = g.items.reduce((acc, i) => acc + i.suggested_reorder_qty, 0);
        const groupCost = includeBuyPrice
          ? roundTo(
              g.items.reduce((acc, i) => acc + (i.estimated_restock_cost ?? 0), 0),
              2
            )
          : null;

        return {
          supplier_id: g.supplier_id,
          supplier_name: g.supplier_name,
          supplier_code: g.supplier_code,
          supplier_phone: g.supplier_phone,
          supplier_city: g.supplier_city,
          active_sales: g.active_sales,
          out_of_stock_count: oos,
          reserved_depleted_count: resDep,
          low_stock_count: low,
          total_items: g.items.length,
          total_suggested_qty: totalSuggestedQty,
          estimated_restock_cost: groupCost,
          items: g.items,
        };
      })
      .sort((a, b) => {
        // Supplier nyata didahulukan sebelum "Belum Ada Supplier", lalu urutkan dari yg paling banyak habis total
        if (a.supplier_id === null && b.supplier_id !== null) return 1;
        if (a.supplier_id !== null && b.supplier_id === null) return -1;
        if (b.out_of_stock_count !== a.out_of_stock_count) {
          return b.out_of_stock_count - a.out_of_stock_count;
        }
        if (b.total_items !== a.total_items) {
          return b.total_items - a.total_items;
        }
        return a.supplier_name.localeCompare(b.supplier_name);
      });

    const affectedSuppliersCount = supplierGroups.filter((g) => g.supplier_id !== null).length;
    const paginatedItems = allItems.slice(filters.offset, filters.offset + filters.limit);

    return {
      generated_at: now.toISOString(),
      target_cover_days: targetCoverDays,
      include_buy_price: includeBuyPrice,
      summary: {
        total_alerts: allItems.length,
        out_of_stock_count: outOfStockCount,
        reserved_depleted_count: reservedDepletedCount,
        low_stock_count: lowStockCount,
        affected_suppliers_count: affectedSuppliersCount,
        unassigned_supplier_items_count: unassignedCount,
        total_estimated_restock_cost: includeBuyPrice ? roundTo(totalEstimatedCost, 2) : null,
      },
      total: allItems.length,
      limit: filters.limit,
      offset: filters.offset,
      items: paginatedItems,
      supplier_groups: supplierGroups,
    };
  }

  /**
   * Peringatan "Stok Toko Menipis (Cadangan Gudang Tersedia)" (Issue #31)
   * Mendeteksi varian aktif yang stok bebasnya di Toko Utama habis/<= min_stock
   * namun masih memiliki stok bebas di satu atau lebih Gudang aktif.
   */
  static async getStoreReplenishmentAlerts(
    filters: StoreReplenishmentQueryInput
  ): Promise<StoreReplenishmentAlertsResponse> {
    const targetCoverDays = filters.targetCoverDays ?? 14;
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * MS_PER_DAY);

    const [mainSiteRes, warehouseSitesRes] = await Promise.all([
      query(
        `SELECT id, code, name, site_type
         FROM storage_sites
         WHERE is_active = TRUE
         ORDER BY (site_type = 'MAIN_STORE') DESC, is_default DESC, created_at ASC
         LIMIT 1`
      ),
      query(
        `SELECT id, code, name
         FROM storage_sites
         WHERE is_active = TRUE AND site_type = 'WAREHOUSE'
         ORDER BY name ASC`
      ),
    ]);

    const mainStoreSite = (mainSiteRes.rows[0] as {
      id: string;
      code: string;
      name: string;
      site_type: 'MAIN_STORE' | 'WAREHOUSE';
    }) || null;
    const rawWarehouses = warehouseSitesRes.rows as Array<{ id: string; code: string; name: string }>;
    const warehouses = mainStoreSite
      ? rawWarehouses.filter((w) => w.id !== mainStoreSite.id)
      : rawWarehouses;

    if (!mainStoreSite || warehouses.length === 0) {
      return {
        generated_at: now.toISOString(),
        target_cover_days: targetCoverDays,
        main_store_site: mainStoreSite,
        warehouses,
        summary: {
          total_items: 0,
          store_out_of_stock_count: 0,
          store_low_stock_count: 0,
          warehouses_with_stock_count: 0,
        },
        total: 0,
        limit: filters.limit,
        offset: filters.offset,
        items: [],
      };
    }

    const params: any[] = [mainStoreSite.id, thirtyDaysAgo.toISOString()];
    const warehouseFilterConditions: string[] = [
      "ws.site_type = 'WAREHOUSE'",
      'ws.is_active = TRUE',
      'ws.id <> $1',
      '(wsvs.current_stock - wsvs.reserved_stock - wsvs.soft_hold_stock) > 0',
    ];
    if (filters.warehouseSiteId) {
      params.push(filters.warehouseSiteId);
      warehouseFilterConditions.push(`ws.id = $${params.length}`);
    }

    const storeAvailableExpr =
      '(COALESCE(msvs.current_stock, 0) - COALESCE(msvs.reserved_stock, 0) - COALESCE(msvs.soft_hold_stock, 0))';

    const conditions: string[] = [
      'p.is_active = TRUE',
      'pv.is_active = TRUE',
      'COALESCE(wh.warehouse_total_available_stock, 0) > 0',
      `(${storeAvailableExpr} <= 0 OR (pv.min_stock > 0 AND ${storeAvailableExpr} <= pv.min_stock))`,
    ];

    if (filters.severity === 'STORE_OUT_OF_STOCK') {
      conditions.push(`${storeAvailableExpr} <= 0`);
    } else if (filters.severity === 'STORE_LOW_STOCK') {
      conditions.push(
        `${storeAvailableExpr} > 0 AND pv.min_stock > 0 AND ${storeAvailableExpr} <= pv.min_stock`
      );
    }

    if (filters.categoryId) {
      params.push(filters.categoryId);
      conditions.push(`p.category_id = $${params.length}`);
    }

    if (filters.brand) {
      params.push(filters.brand.toLowerCase());
      conditions.push(`LOWER(COALESCE(b.name, '')) = $${params.length}`);
    }

    if (filters.search) {
      params.push(`%${filters.search.toLowerCase()}%`);
      const idx = params.length;
      conditions.push(`(
        LOWER(p.name) LIKE $${idx}
        OR LOWER(pv.variant_name) LIKE $${idx}
        OR LOWER(COALESCE(pv.sku, '')) LIKE $${idx}
        OR LOWER(COALESCE(pv.barcode, '')) LIKE $${idx}
        OR LOWER(COALESCE(b.name, '')) LIKE $${idx}
      )`);
    }

    const sql = `
      WITH warehouse_stock_agg AS (
        SELECT
          wsvs.variant_id,
          COALESCE(SUM(wsvs.current_stock), 0) AS warehouse_total_current_stock,
          COALESCE(
            SUM(GREATEST(wsvs.current_stock - wsvs.reserved_stock - wsvs.soft_hold_stock, 0)),
            0
          ) AS warehouse_total_available_stock,
          json_agg(
            json_build_object(
              'site_id', ws.id,
              'site_code', ws.code,
              'site_name', ws.name,
              'current_stock', wsvs.current_stock::float8,
              'reserved_stock', wsvs.reserved_stock::float8,
              'soft_hold_stock', wsvs.soft_hold_stock::float8,
              'available_stock', GREATEST(wsvs.current_stock - wsvs.reserved_stock - wsvs.soft_hold_stock, 0)::float8
            )
            ORDER BY GREATEST(wsvs.current_stock - wsvs.reserved_stock - wsvs.soft_hold_stock, 0) DESC, ws.name ASC
          ) AS warehouse_sources
        FROM site_variant_stocks wsvs
        JOIN storage_sites ws ON ws.id = wsvs.site_id
        WHERE ${warehouseFilterConditions.join(' AND ')}
        GROUP BY wsvs.variant_id
      ),
      recent_demand AS (
        SELECT
          sm.variant_id,
          COALESCE(SUM(CASE WHEN sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP') THEN ABS(sm.quantity_change) ELSE 0 END), 0) AS gross_demand_30d,
          COALESCE(SUM(CASE
            WHEN sm.movement_type = 'GOODS_ISSUE_VOID'
             AND gi.issue_type IN ('SALE_MANUAL', 'PROJECT_DELIVERY')
            THEN ABS(sm.quantity_change)
            ELSE 0
          END), 0) AS void_reversal_30d
        FROM stock_movements sm
        LEFT JOIN goods_issue_items gii ON gii.void_stock_movement_id = sm.id
        LEFT JOIN goods_issues gi ON gi.id = gii.goods_issue_id
        WHERE sm.created_at >= $2
          AND sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP', 'GOODS_ISSUE_VOID')
        GROUP BY sm.variant_id
      )
      SELECT
        pv.id AS variant_id,
        p.id AS product_id,
        p.name AS product_name,
        pv.variant_name,
        pv.sku,
        pv.barcode,
        b.name AS brand,
        p.category_id,
        c.name AS category_name,
        COALESCE(bu.unit_name, 'Pcs') AS base_unit,
        pv.min_stock,
        COALESCE(msvs.current_stock, 0) AS store_current_stock,
        COALESCE(msvs.reserved_stock, 0) AS store_reserved_stock,
        COALESCE(msvs.soft_hold_stock, 0) AS store_soft_hold_stock,
        ${storeAvailableExpr} AS store_available_stock,
        wh.warehouse_total_current_stock,
        wh.warehouse_total_available_stock,
        wh.warehouse_sources,
        COALESCE(rd.gross_demand_30d, 0) AS gross_demand_30d,
        COALESCE(rd.void_reversal_30d, 0) AS void_reversal_30d
      FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      JOIN warehouse_stock_agg wh ON wh.variant_id = pv.id
      LEFT JOIN site_variant_stocks msvs
        ON msvs.variant_id = pv.id AND msvs.site_id = $1
      LEFT JOIN LATERAL (
        SELECT vu.unit_name
        FROM variant_units vu
        WHERE vu.variant_id = pv.id
        ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
        LIMIT 1
      ) bu ON TRUE
      LEFT JOIN brands b ON b.id = p.brand_id
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN recent_demand rd ON rd.variant_id = pv.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY
        CASE WHEN ${storeAvailableExpr} <= 0 THEN 0 ELSE 1 END ASC,
        ${storeAvailableExpr} ASC,
        wh.warehouse_total_available_stock DESC,
        p.name ASC,
        pv.variant_name ASC
    `;

    const res = await query(sql, params);

    const allItems: StoreReplenishmentAlertItem[] = [];
    let storeOutCount = 0;
    let storeLowCount = 0;
    const activeSourceWarehouseIds = new Set<string>();

    for (const row of res.rows) {
      const storeCurrent = roundTo(toNum(row.store_current_stock), 2);
      const storeReserved = roundTo(toNum(row.store_reserved_stock), 2);
      const storeSoftHold = roundTo(toNum(row.store_soft_hold_stock), 2);
      const storeAvailable = roundTo(toNum(row.store_available_stock), 2);
      const minStock = roundTo(toNum(row.min_stock), 2);
      const warehouseTotalCurrent = roundTo(toNum(row.warehouse_total_current_stock), 2);
      const warehouseTotalAvailable = roundTo(toNum(row.warehouse_total_available_stock), 2);

      const severity: StoreReplenishmentSeverity =
        storeAvailable <= 0 ? 'STORE_OUT_OF_STOCK' : 'STORE_LOW_STOCK';
      if (severity === 'STORE_OUT_OF_STOCK') {
        storeOutCount++;
      } else {
        storeLowCount++;
      }

      const sources: StoreReplenishmentWarehouseSource[] = Array.isArray(row.warehouse_sources)
        ? row.warehouse_sources.map((src: any) => {
            if (src?.site_id) activeSourceWarehouseIds.add(String(src.site_id));
            return {
              site_id: String(src.site_id),
              site_code: String(src.site_code),
              site_name: String(src.site_name),
              current_stock: roundTo(toNum(src.current_stock), 2),
              reserved_stock: roundTo(toNum(src.reserved_stock), 2),
              soft_hold_stock: roundTo(toNum(src.soft_hold_stock), 2),
              available_stock: roundTo(toNum(src.available_stock), 2),
            };
          })
        : [];

      const netDemand30d = Math.max(
        0,
        toNum(row.gross_demand_30d) - toNum(row.void_reversal_30d)
      );
      const avgDailyOutflow30d = roundTo(netDemand30d / 30, 2);

      const desiredQty = computeSuggestedReorderQty({
        availableStock: storeAvailable,
        minStock,
        dailyBurnRate: avgDailyOutflow30d,
        targetCoverDays,
        isOutOfStock: severity === 'STORE_OUT_OF_STOCK',
      });
      const fallbackMinimum = Math.max(1, Math.ceil(Math.max(minStock, 1) - Math.max(storeAvailable, 0)));
      const suggestedTransferQty = roundTo(
        Math.min(warehouseTotalAvailable, Math.max(desiredQty, fallbackMinimum)),
        2
      );

      allItems.push({
        variant_id: row.variant_id,
        product_id: row.product_id,
        product_name: row.product_name,
        variant_name: row.variant_name,
        sku: row.sku || null,
        barcode: row.barcode || null,
        brand: row.brand || null,
        category_id: row.category_id || null,
        category_name: row.category_name || null,
        base_unit: row.base_unit,
        min_stock: minStock,
        severity,
        main_store_site_id: mainStoreSite.id,
        main_store_site_code: mainStoreSite.code,
        main_store_site_name: mainStoreSite.name,
        store_current_stock: storeCurrent,
        store_reserved_stock: storeReserved,
        store_soft_hold_stock: storeSoftHold,
        store_available_stock: storeAvailable,
        warehouse_total_current_stock: warehouseTotalCurrent,
        warehouse_total_available_stock: warehouseTotalAvailable,
        warehouse_sources: sources,
        avg_daily_outflow_30d: avgDailyOutflow30d,
        suggested_transfer_qty: suggestedTransferQty,
      });
    }

    const paginatedItems = allItems.slice(filters.offset, filters.offset + filters.limit);

    return {
      generated_at: now.toISOString(),
      target_cover_days: targetCoverDays,
      main_store_site: mainStoreSite,
      warehouses,
      summary: {
        total_items: allItems.length,
        store_out_of_stock_count: storeOutCount,
        store_low_stock_count: storeLowCount,
        warehouses_with_stock_count: activeSourceWarehouseIds.size,
      },
      total: allItems.length,
      limit: filters.limit,
      offset: filters.offset,
      items: paginatedItems,
    };
  }

  /**
   * Analisa Kecepatan Habis Produk (Stock Velocity), Days of Supply, & Dead Stock
   */
  static async getVelocityOverview(
    filters: VelocityQueryInput,
    options?: AnalyticsAccessOptions
  ): Promise<VelocityOverviewResponse> {
    const includeBuyPrice = options?.includeBuyPrice ?? true;
    const targetCoverDays = filters.targetCoverDays ?? 14;
    const now = new Date();
    const nowMs = now.getTime();
    const window = resolveDateWindow({
      days: filters.days,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
    });

    const conditions: string[] = ['p.is_active = TRUE', 'pv.is_active = TRUE'];
    const params: any[] = [window.startDate.toISOString(), window.endDate.toISOString()];
    const resolvedSiteId = await resolveOptionalSiteId(filters.siteId);
    let siteJoin = '';
    let smSiteFilter = '';
    let curExpr = 'pv.current_stock';
    let resExpr = 'pv.reserved_stock';
    let availExpr = '(pv.current_stock - pv.reserved_stock)';
    if (resolvedSiteId) {
      params.push(resolvedSiteId);
      const siteIdx = params.length;
      siteJoin = `LEFT JOIN site_variant_stocks svs ON svs.variant_id = pv.id AND svs.site_id = $${siteIdx}`;
      smSiteFilter = `AND sm.site_id = $${siteIdx}`;
      curExpr = 'COALESCE(svs.current_stock, 0)';
      resExpr = '(COALESCE(svs.reserved_stock, 0) + COALESCE(svs.soft_hold_stock, 0))';
      availExpr = `(${curExpr} - ${resExpr})`;
    }

    if (filters.supplierId) {
      if (filters.supplierId.toUpperCase() === 'UNASSIGNED') {
        conditions.push('p.supplier_id IS NULL');
      } else {
        params.push(filters.supplierId);
        conditions.push(`p.supplier_id = $${params.length}`);
      }
    }

    if (filters.categoryId) {
      params.push(filters.categoryId);
      conditions.push(`p.category_id = $${params.length}`);
    }

    if (filters.brand) {
      params.push(filters.brand.toLowerCase());
      conditions.push(`LOWER(COALESCE(b.name, '')) = $${params.length}`);
    }

    if (filters.search) {
      params.push(`%${filters.search.toLowerCase()}%`);
      const idx = params.length;
      conditions.push(`(
        LOWER(p.name) LIKE $${idx}
        OR LOWER(pv.variant_name) LIKE $${idx}
        OR LOWER(COALESCE(pv.sku, '')) LIKE $${idx}
        OR LOWER(COALESCE(pv.barcode, '')) LIKE $${idx}
        OR LOWER(COALESCE(b.name, '')) LIKE $${idx}
        OR LOWER(COALESCE(s.name, '')) LIKE $${idx}
      )`);
    }

    const sql = `
      WITH period_movements AS (
        SELECT
          sm.variant_id,
          COALESCE(SUM(CASE WHEN sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP') THEN ABS(sm.quantity_change) ELSE 0 END), 0) AS gross_demand_qty,
          COALESCE(SUM(CASE
            WHEN sm.movement_type = 'GOODS_ISSUE_VOID'
             AND gi.issue_type IN ('SALE_MANUAL', 'PROJECT_DELIVERY')
            THEN ABS(sm.quantity_change)
            ELSE 0
          END), 0) AS void_reversal_qty,
          COALESCE(SUM(CASE WHEN sm.movement_type IN ('RESTOCK_IN', 'PURCHASE_RESTOCK', 'RETURN_IN', 'INITIAL_STOCK') THEN ABS(sm.quantity_change) ELSE 0 END), 0) AS inflow_qty,
          COALESCE(SUM(CASE
            WHEN sm.movement_type IN ('GOODS_ISSUE_INTERNAL', 'DAMAGED_EXPIRED', 'RETURN_OUT')
            THEN ABS(sm.quantity_change)
            ELSE 0
          END), 0) AS non_sale_outflow_qty,
          COUNT(CASE WHEN sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP') THEN 1 END)::int AS gross_outbound_tx_count,
          COUNT(CASE
            WHEN sm.movement_type = 'GOODS_ISSUE_VOID'
             AND gi.issue_type IN ('SALE_MANUAL', 'PROJECT_DELIVERY')
            THEN 1
          END)::int AS void_tx_count
        FROM stock_movements sm
        LEFT JOIN goods_issue_items gii ON gii.void_stock_movement_id = sm.id
        LEFT JOIN goods_issues gi ON gi.id = gii.goods_issue_id
        WHERE sm.created_at >= $1
          AND sm.created_at <= $2
          ${smSiteFilter}
        GROUP BY sm.variant_id
      ),
      last_outbound AS (
        SELECT
          sm.variant_id,
          MAX(sm.created_at) AS last_outbound_at
        FROM stock_movements sm
        WHERE sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP')
          ${smSiteFilter}
        GROUP BY sm.variant_id
      ),
      oos_transition AS (
        SELECT DISTINCT ON (sm.variant_id)
          sm.variant_id,
          sm.created_at AS transitioned_at
        FROM stock_movements sm
        WHERE sm.current_stock <= 0 AND sm.previous_stock > 0
          ${smSiteFilter}
        ORDER BY sm.variant_id, sm.created_at DESC
      ),
      oos_fallback AS (
        SELECT DISTINCT ON (sm.variant_id)
          sm.variant_id,
          sm.created_at AS fallback_at
        FROM stock_movements sm
        WHERE sm.current_stock <= 0
          ${smSiteFilter}
        ORDER BY sm.variant_id, sm.created_at DESC
      )
      SELECT
        pv.id AS variant_id,
        p.id AS product_id,
        p.name AS product_name,
        pv.variant_name,
        pv.sku,
        pv.barcode,
        b.name AS brand,
        p.category_id,
        c.name AS category_name,
        p.supplier_id,
        s.name AS supplier_name,
        COALESCE(bu.unit_name, 'Pcs') AS base_unit,
        ${curExpr} AS current_stock,
        ${resExpr} AS reserved_stock,
        ${availExpr} AS available_stock,
        pv.min_stock,
        COALESCE(bu.buy_price, 0) AS base_buy_price,
        pv.created_at AS variant_created_at,
        COALESCE(pm.gross_demand_qty, 0) AS gross_demand_qty,
        COALESCE(pm.void_reversal_qty, 0) AS void_reversal_qty,
        COALESCE(pm.inflow_qty, 0) AS inflow_qty,
        COALESCE(pm.non_sale_outflow_qty, 0) AS non_sale_outflow_qty,
        COALESCE(pm.gross_outbound_tx_count, 0) AS gross_outbound_tx_count,
        COALESCE(pm.void_tx_count, 0) AS void_tx_count,
        lo.last_outbound_at,
        COALESCE(ot.transitioned_at, ofb.fallback_at, pv.created_at) AS oos_since_candidate
      FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      ${siteJoin}
      LEFT JOIN LATERAL (
        SELECT vu.unit_name, vu.buy_price
        FROM variant_units vu
        WHERE vu.variant_id = pv.id
        ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
        LIMIT 1
      ) bu ON TRUE
      LEFT JOIN brands b ON b.id = p.brand_id
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN period_movements pm ON pm.variant_id = pv.id
      LEFT JOIN last_outbound lo ON lo.variant_id = pv.id
      LEFT JOIN oos_transition ot ON ot.variant_id = pv.id
      LEFT JOIN oos_fallback ofb ON ofb.variant_id = pv.id
      WHERE ${conditions.join(' AND ')}
    `;

    // Query tren harian global pada subset produk terfilter
    const trendSql = `
      SELECT
        TO_CHAR(DATE_TRUNC('day', sm.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
        COALESCE(SUM(CASE WHEN sm.movement_type IN ('RESTOCK_IN', 'PURCHASE_RESTOCK', 'RETURN_IN', 'INITIAL_STOCK') THEN ABS(sm.quantity_change) ELSE 0 END), 0) AS inflow_qty,
        COALESCE(SUM(CASE WHEN sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP') THEN ABS(sm.quantity_change) ELSE 0 END), 0) AS gross_demand_qty,
        COALESCE(SUM(CASE
          WHEN sm.movement_type = 'GOODS_ISSUE_VOID'
           AND gi.issue_type IN ('SALE_MANUAL', 'PROJECT_DELIVERY')
          THEN ABS(sm.quantity_change)
          ELSE 0
        END), 0) AS void_reversal_qty,
        COALESCE(SUM(CASE
          WHEN sm.movement_type IN ('GOODS_ISSUE_INTERNAL', 'DAMAGED_EXPIRED', 'RETURN_OUT')
          THEN ABS(sm.quantity_change)
          ELSE 0
        END), 0) AS non_sale_outflow_qty
      FROM stock_movements sm
      JOIN product_variants pv ON pv.id = sm.variant_id
      JOIN products p ON p.id = pv.product_id
      ${siteJoin}
      LEFT JOIN brands b ON b.id = p.brand_id
      LEFT JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN goods_issue_items gii ON gii.void_stock_movement_id = sm.id
      LEFT JOIN goods_issues gi ON gi.id = gii.goods_issue_id
      WHERE sm.created_at >= $1
        AND sm.created_at <= $2
        ${smSiteFilter}
        AND ${conditions.join(' AND ')}
      GROUP BY 1
      ORDER BY 1 ASC
    `;

    const [variantsRes, trendRes] = await Promise.all([
      query(sql, params),
      query(trendSql, params),
    ]);

    const windowStartMs = window.startDate.getTime();
    const windowEndMs = window.endDate.getTime();

    const allComputed: VariantVelocityItem[] = [];
    let fastCount = 0;
    let mediumCount = 0;
    let slowCount = 0;
    let deadStockCount = 0;
    let noStockNoHistoryCount = 0;
    let criticalDosCount = 0;
    let outOfStockCount = 0;
    let totalNetDemandQty = 0;
    let totalInflowQty = 0;
    let deadStockCapitalTotal = 0;

    for (const row of variantsRes.rows) {
      const currentStock = toNum(row.current_stock);
      const reservedStock = toNum(row.reserved_stock);
      const availableStock = toNum(row.available_stock);
      const minStock = toNum(row.min_stock);
      const rawBuyPrice = toNum(row.base_buy_price);

      const grossDemandQty = roundTo(toNum(row.gross_demand_qty), 2);
      const voidReversalQty = roundTo(toNum(row.void_reversal_qty), 2);
      const netDemandQty = roundTo(Math.max(0, grossDemandQty - voidReversalQty), 2);
      const inflowQty = roundTo(toNum(row.inflow_qty), 2);
      const nonSaleOutflowQty = roundTo(toNum(row.non_sale_outflow_qty), 2);
      const outboundTxCount = Math.max(
        0,
        toNum(row.gross_outbound_tx_count) - toNum(row.void_tx_count)
      );

      const variantCreatedMs = new Date(row.variant_created_at).getTime();
      const ageDays = Number.isFinite(variantCreatedMs)
        ? Math.max(1, Math.ceil((windowEndMs - variantCreatedMs) / MS_PER_DAY))
        : window.windowDays;
      const effectivePeriodDays = Math.max(1, Math.min(window.windowDays, ageDays));

      const outOfStockSince =
        currentStock <= 0 && row.oos_since_candidate
          ? new Date(row.oos_since_candidate).toISOString()
          : null;
      const daysOutOfStock =
        currentStock <= 0 ? computeDaysBetween(outOfStockSince, nowMs) : null;

      const stockoutDaysInPeriod = computeStockoutDaysInPeriod({
        currentStock,
        outOfStockSince,
        windowStartMs,
        windowEndMs,
        effectivePeriodDays,
      });
      const inStockActiveDays = Math.max(1, effectivePeriodDays - stockoutDaysInPeriod);

      const avgDailyOutflow = roundTo(netDemandQty / effectivePeriodDays, 2);
      const adjustedDailyOutflow = roundTo(netDemandQty / inStockActiveDays, 2);

      const daysOfSupply =
        availableStock <= 0
          ? 0
          : adjustedDailyOutflow > 0
            ? roundTo(availableStock / adjustedDailyOutflow, 1)
            : null;

      const movementClass = classifyMovement({
        currentStock,
        netDemandQty,
        adjustedDailyOutflow,
        outboundTxCount,
        effectivePeriodDays,
      });

      const lastOutboundAt = row.last_outbound_at
        ? new Date(row.last_outbound_at).toISOString()
        : null;
      const daysSinceLastOutbound = computeDaysBetween(lastOutboundAt, nowMs);

      const suggestedReorderQty = computeSuggestedReorderQty({
        availableStock,
        minStock,
        dailyBurnRate: adjustedDailyOutflow,
        targetCoverDays,
        isOutOfStock: availableStock <= 0,
      });

      const tiedUpCapital = includeBuyPrice
        ? roundTo(Math.max(0, currentStock) * rawBuyPrice, 2)
        : null;
      const estimatedRestockCost = includeBuyPrice
        ? roundTo(suggestedReorderQty * rawBuyPrice, 2)
        : null;

      totalNetDemandQty += netDemandQty;
      totalInflowQty += inflowQty;
      if (currentStock <= 0) outOfStockCount++;
      if (daysOfSupply !== null && daysOfSupply > 0 && daysOfSupply <= 7) {
        criticalDosCount++;
      }

      if (movementClass === 'FAST_MOVING') fastCount++;
      else if (movementClass === 'MEDIUM_MOVING') mediumCount++;
      else if (movementClass === 'SLOW_MOVING') slowCount++;
      else if (movementClass === 'DEAD_STOCK') {
        deadStockCount++;
        if (includeBuyPrice && tiedUpCapital !== null) {
          deadStockCapitalTotal += tiedUpCapital;
        }
      } else {
        noStockNoHistoryCount++;
      }

      allComputed.push({
        variant_id: row.variant_id,
        product_id: row.product_id,
        product_name: row.product_name,
        variant_name: row.variant_name,
        sku: row.sku || null,
        barcode: row.barcode || null,
        brand: row.brand || null,
        category_id: row.category_id || null,
        category_name: row.category_name || null,
        supplier_id: row.supplier_id || null,
        supplier_name: row.supplier_name || null,
        base_unit: row.base_unit,
        current_stock: currentStock,
        reserved_stock: reservedStock,
        available_stock: availableStock,
        min_stock: minStock,
        gross_demand_qty: grossDemandQty,
        void_reversal_qty: voidReversalQty,
        net_demand_qty: netDemandQty,
        inflow_qty: inflowQty,
        non_sale_outflow_qty: nonSaleOutflowQty,
        outbound_tx_count: outboundTxCount,
        effective_period_days: effectivePeriodDays,
        stockout_days_in_period: stockoutDaysInPeriod,
        in_stock_active_days: inStockActiveDays,
        avg_daily_outflow: avgDailyOutflow,
        adjusted_daily_outflow: adjustedDailyOutflow,
        days_of_supply: daysOfSupply,
        movement_class: movementClass,
        last_outbound_at: lastOutboundAt,
        days_since_last_outbound: daysSinceLastOutbound,
        out_of_stock_since: outOfStockSince,
        days_out_of_stock: daysOutOfStock,
        suggested_reorder_qty: suggestedReorderQty,
        base_buy_price: includeBuyPrice ? rawBuyPrice : null,
        tied_up_capital_value: tiedUpCapital,
        estimated_restock_cost: estimatedRestockCost,
      });
    }

    const filteredItems =
      filters.movementClass === 'ALL'
        ? allComputed
        : allComputed.filter((item) => item.movement_class === filters.movementClass);

    const dirMultiplier = filters.sortDir === 'asc' ? 1 : -1;
    filteredItems.sort((a, b) => {
      if (filters.sortBy === 'product_name') {
        const cmp = a.product_name.localeCompare(b.product_name);
        return cmp !== 0 ? cmp * dirMultiplier : a.variant_name.localeCompare(b.variant_name);
      }

      const rawA = a[filters.sortBy];
      const rawB = b[filters.sortBy];

      // Nilai null selalu ditaruh di bawah agar item relevan (misal DoS terkecil) muncul paling atas
      if (rawA === null && rawB === null) {
        return a.product_name.localeCompare(b.product_name);
      }
      if (rawA === null) return 1;
      if (rawB === null) return -1;

      const diff = Number(rawA) - Number(rawB);
      if (diff !== 0) return diff * dirMultiplier;
      return a.product_name.localeCompare(b.product_name);
    });

    const paginatedItems = filteredItems.slice(filters.offset, filters.offset + filters.limit);

    return {
      generated_at: now.toISOString(),
      period: {
        days: window.windowDays,
        date_from: window.dateFromStr,
        date_to: window.dateToStr,
      },
      target_cover_days: targetCoverDays,
      include_buy_price: includeBuyPrice,
      summary: {
        total_variants_analyzed: allComputed.length,
        fast_moving_count: fastCount,
        medium_moving_count: mediumCount,
        slow_moving_count: slowCount,
        dead_stock_count: deadStockCount,
        no_stock_no_history_count: noStockNoHistoryCount,
        critical_dos_count: criticalDosCount,
        out_of_stock_count: outOfStockCount,
        total_net_demand_qty: roundTo(totalNetDemandQty, 2),
        total_inflow_qty: roundTo(totalInflowQty, 2),
        dead_stock_capital_value: includeBuyPrice ? roundTo(deadStockCapitalTotal, 2) : null,
      },
      daily_trend: buildDailySeries(window.startDate, window.endDate, trendRes.rows),
      total: filteredItems.length,
      limit: filters.limit,
      offset: filters.offset,
      items: paginatedItems,
    };
  }

  /**
   * Detail Velocity & Tren Harian untuk 1 Varian (dipakai oleh Mobile v/[id].tsx & Web Detail Drawer)
   */
  static async getVariantVelocityDetail(
    variantId: string,
    filters: VariantVelocityQueryInput,
    options?: AnalyticsAccessOptions
  ): Promise<VariantVelocityDetailResponse> {
    const includeBuyPrice = options?.includeBuyPrice ?? true;
    const targetCoverDays = filters.targetCoverDays ?? 14;
    const now = new Date();
    const nowMs = now.getTime();
    const window = resolveDateWindow({ days: filters.days ?? 30 });

    const variantSql = `
      WITH period_movements AS (
        SELECT
          sm.variant_id,
          COALESCE(SUM(CASE WHEN sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP') THEN ABS(sm.quantity_change) ELSE 0 END), 0) AS gross_demand_qty,
          COALESCE(SUM(CASE
            WHEN sm.movement_type = 'GOODS_ISSUE_VOID'
             AND gi.issue_type IN ('SALE_MANUAL', 'PROJECT_DELIVERY')
            THEN ABS(sm.quantity_change)
            ELSE 0
          END), 0) AS void_reversal_qty,
          COALESCE(SUM(CASE WHEN sm.movement_type IN ('RESTOCK_IN', 'PURCHASE_RESTOCK', 'RETURN_IN', 'INITIAL_STOCK') THEN ABS(sm.quantity_change) ELSE 0 END), 0) AS inflow_qty,
          COALESCE(SUM(CASE
            WHEN sm.movement_type IN ('GOODS_ISSUE_INTERNAL', 'DAMAGED_EXPIRED', 'RETURN_OUT')
            THEN ABS(sm.quantity_change)
            ELSE 0
          END), 0) AS non_sale_outflow_qty,
          COUNT(CASE WHEN sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP') THEN 1 END)::int AS gross_outbound_tx_count,
          COUNT(CASE
            WHEN sm.movement_type = 'GOODS_ISSUE_VOID'
             AND gi.issue_type IN ('SALE_MANUAL', 'PROJECT_DELIVERY')
            THEN 1
          END)::int AS void_tx_count
        FROM stock_movements sm
        LEFT JOIN goods_issue_items gii ON gii.void_stock_movement_id = sm.id
        LEFT JOIN goods_issues gi ON gi.id = gii.goods_issue_id
        WHERE sm.variant_id = $1
          AND sm.created_at >= $2
          AND sm.created_at <= $3
        GROUP BY sm.variant_id
      ),
      last_outbound AS (
        SELECT MAX(sm.created_at) AS last_outbound_at
        FROM stock_movements sm
        WHERE sm.variant_id = $1
          AND sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP')
      ),
      oos_transition AS (
        SELECT sm.created_at AS transitioned_at
        FROM stock_movements sm
        WHERE sm.variant_id = $1
          AND sm.current_stock <= 0 AND sm.previous_stock > 0
        ORDER BY sm.created_at DESC
        LIMIT 1
      ),
      oos_fallback AS (
        SELECT sm.created_at AS fallback_at
        FROM stock_movements sm
        WHERE sm.variant_id = $1
          AND sm.current_stock <= 0
        ORDER BY sm.created_at DESC
        LIMIT 1
      ),
      supplier_sales_agg AS (
        SELECT
          ss.supplier_id,
          json_agg(
            json_build_object(
              'id', ss.id,
              'name', ss.name,
              'email', ss.email,
              'is_active', ss.is_active,
              'phones', ss.phones
            ) ORDER BY ss.name ASC
          ) AS active_sales
        FROM supplier_sales ss
        WHERE ss.is_active = TRUE
        GROUP BY ss.supplier_id
      )
      SELECT
        pv.id AS variant_id,
        p.id AS product_id,
        p.name AS product_name,
        pv.variant_name,
        pv.sku,
        pv.barcode,
        b.name AS brand,
        p.category_id,
        c.name AS category_name,
        p.supplier_id,
        s.name AS supplier_name,
        s.phone AS supplier_phone,
        COALESCE(ssa.active_sales, '[]'::json) AS active_sales,
        COALESCE(bu.unit_name, 'Pcs') AS base_unit,
        pv.current_stock,
        pv.reserved_stock,
        (pv.current_stock - pv.reserved_stock) AS available_stock,
        pv.min_stock,
        COALESCE(bu.buy_price, 0) AS base_buy_price,
        pv.created_at AS variant_created_at,
        COALESCE(pm.gross_demand_qty, 0) AS gross_demand_qty,
        COALESCE(pm.void_reversal_qty, 0) AS void_reversal_qty,
        COALESCE(pm.inflow_qty, 0) AS inflow_qty,
        COALESCE(pm.non_sale_outflow_qty, 0) AS non_sale_outflow_qty,
        COALESCE(pm.gross_outbound_tx_count, 0) AS gross_outbound_tx_count,
        COALESCE(pm.void_tx_count, 0) AS void_tx_count,
        (SELECT last_outbound_at FROM last_outbound) AS last_outbound_at,
        COALESCE(
          (SELECT transitioned_at FROM oos_transition),
          (SELECT fallback_at FROM oos_fallback),
          pv.created_at
        ) AS oos_since_candidate
      FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      LEFT JOIN LATERAL (
        SELECT vu.unit_name, vu.buy_price
        FROM variant_units vu
        WHERE vu.variant_id = pv.id
        ORDER BY vu.is_base_unit DESC, vu.conversion_factor ASC
        LIMIT 1
      ) bu ON TRUE
      LEFT JOIN brands b ON b.id = p.brand_id
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN supplier_sales_agg ssa ON ssa.supplier_id = p.supplier_id
      LEFT JOIN period_movements pm ON pm.variant_id = pv.id
      WHERE pv.id = $1
    `;

    const trendSql = `
      SELECT
        TO_CHAR(DATE_TRUNC('day', sm.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
        COALESCE(SUM(CASE WHEN sm.movement_type IN ('RESTOCK_IN', 'PURCHASE_RESTOCK', 'RETURN_IN', 'INITIAL_STOCK') THEN ABS(sm.quantity_change) ELSE 0 END), 0) AS inflow_qty,
        COALESCE(SUM(CASE WHEN sm.movement_type IN ('SALE_DEDUCT', 'RESERVATION_PICKUP') THEN ABS(sm.quantity_change) ELSE 0 END), 0) AS gross_demand_qty,
        COALESCE(SUM(CASE
          WHEN sm.movement_type = 'GOODS_ISSUE_VOID'
           AND gi.issue_type IN ('SALE_MANUAL', 'PROJECT_DELIVERY')
          THEN ABS(sm.quantity_change)
          ELSE 0
        END), 0) AS void_reversal_qty,
        COALESCE(SUM(CASE
          WHEN sm.movement_type IN ('GOODS_ISSUE_INTERNAL', 'DAMAGED_EXPIRED', 'RETURN_OUT')
          THEN ABS(sm.quantity_change)
          ELSE 0
        END), 0) AS non_sale_outflow_qty
      FROM stock_movements sm
      LEFT JOIN goods_issue_items gii ON gii.void_stock_movement_id = sm.id
      LEFT JOIN goods_issues gi ON gi.id = gii.goods_issue_id
      WHERE sm.variant_id = $1
        AND sm.created_at >= $2
        AND sm.created_at <= $3
      GROUP BY 1
      ORDER BY 1 ASC
    `;

    const queryParams = [variantId, window.startDate.toISOString(), window.endDate.toISOString()];
    const [varRes, trendRes] = await Promise.all([
      query(variantSql, queryParams),
      query(trendSql, queryParams),
    ]);

    if (varRes.rows.length === 0) {
      throw new AppHttpError(404, 'Varian produk tidak ditemukan', 'VARIANT_NOT_FOUND');
    }

    const row = varRes.rows[0];
    const currentStock = toNum(row.current_stock);
    const reservedStock = toNum(row.reserved_stock);
    const availableStock = toNum(row.available_stock);
    const minStock = toNum(row.min_stock);
    const rawBuyPrice = toNum(row.base_buy_price);

    const grossDemandQty = roundTo(toNum(row.gross_demand_qty), 2);
    const voidReversalQty = roundTo(toNum(row.void_reversal_qty), 2);
    const netDemandQty = roundTo(Math.max(0, grossDemandQty - voidReversalQty), 2);
    const inflowQty = roundTo(toNum(row.inflow_qty), 2);
    const nonSaleOutflowQty = roundTo(toNum(row.non_sale_outflow_qty), 2);
    const outboundTxCount = Math.max(
      0,
      toNum(row.gross_outbound_tx_count) - toNum(row.void_tx_count)
    );

    const windowStartMs = window.startDate.getTime();
    const windowEndMs = window.endDate.getTime();
    const variantCreatedMs = new Date(row.variant_created_at).getTime();
    const ageDays = Number.isFinite(variantCreatedMs)
      ? Math.max(1, Math.ceil((windowEndMs - variantCreatedMs) / MS_PER_DAY))
      : window.windowDays;
    const effectivePeriodDays = Math.max(1, Math.min(window.windowDays, ageDays));

    const outOfStockSince =
      currentStock <= 0 && row.oos_since_candidate
        ? new Date(row.oos_since_candidate).toISOString()
        : null;
    const daysOutOfStock = currentStock <= 0 ? computeDaysBetween(outOfStockSince, nowMs) : null;

    const stockoutDaysInPeriod = computeStockoutDaysInPeriod({
      currentStock,
      outOfStockSince,
      windowStartMs,
      windowEndMs,
      effectivePeriodDays,
    });
    const inStockActiveDays = Math.max(1, effectivePeriodDays - stockoutDaysInPeriod);
    const avgDailyOutflow = roundTo(netDemandQty / effectivePeriodDays, 2);
    const adjustedDailyOutflow = roundTo(netDemandQty / inStockActiveDays, 2);

    const daysOfSupply =
      availableStock <= 0
        ? 0
        : adjustedDailyOutflow > 0
          ? roundTo(availableStock / adjustedDailyOutflow, 1)
          : null;

    const movementClass = classifyMovement({
      currentStock,
      netDemandQty,
      adjustedDailyOutflow,
      outboundTxCount,
      effectivePeriodDays,
    });

    const lastOutboundAt = row.last_outbound_at ? new Date(row.last_outbound_at).toISOString() : null;
    const daysSinceLastOutbound = computeDaysBetween(lastOutboundAt, nowMs);

    const suggestedReorderQty = computeSuggestedReorderQty({
      availableStock,
      minStock,
      dailyBurnRate: adjustedDailyOutflow,
      targetCoverDays,
      isOutOfStock: availableStock <= 0,
    });

    const variant: VariantVelocityItem = {
      variant_id: row.variant_id,
      product_id: row.product_id,
      product_name: row.product_name,
      variant_name: row.variant_name,
      sku: row.sku || null,
      barcode: row.barcode || null,
      brand: row.brand || null,
      category_id: row.category_id || null,
      category_name: row.category_name || null,
      supplier_id: row.supplier_id || null,
      supplier_name: row.supplier_name || null,
      base_unit: row.base_unit,
      current_stock: currentStock,
      reserved_stock: reservedStock,
      available_stock: availableStock,
      min_stock: minStock,
      gross_demand_qty: grossDemandQty,
      void_reversal_qty: voidReversalQty,
      net_demand_qty: netDemandQty,
      inflow_qty: inflowQty,
      non_sale_outflow_qty: nonSaleOutflowQty,
      outbound_tx_count: outboundTxCount,
      effective_period_days: effectivePeriodDays,
      stockout_days_in_period: stockoutDaysInPeriod,
      in_stock_active_days: inStockActiveDays,
      avg_daily_outflow: avgDailyOutflow,
      adjusted_daily_outflow: adjustedDailyOutflow,
      days_of_supply: daysOfSupply,
      movement_class: movementClass,
      last_outbound_at: lastOutboundAt,
      days_since_last_outbound: daysSinceLastOutbound,
      out_of_stock_since: outOfStockSince,
      days_out_of_stock: daysOutOfStock,
      suggested_reorder_qty: suggestedReorderQty,
      base_buy_price: includeBuyPrice ? rawBuyPrice : null,
      tied_up_capital_value: includeBuyPrice
        ? roundTo(Math.max(0, currentStock) * rawBuyPrice, 2)
        : null,
      estimated_restock_cost: includeBuyPrice
        ? roundTo(suggestedReorderQty * rawBuyPrice, 2)
        : null,
    };

    return {
      generated_at: now.toISOString(),
      period: {
        days: window.windowDays,
        date_from: window.dateFromStr,
        date_to: window.dateToStr,
      },
      target_cover_days: targetCoverDays,
      include_buy_price: includeBuyPrice,
      variant,
      supplier_phone: row.supplier_phone || null,
      active_sales: parseSalesContacts(row.active_sales),
      daily_trend: buildDailySeries(window.startDate, window.endDate, trendRes.rows),
    };
  }

  /**
   * Export Excel (.xlsx) Daftar Belanja & Pusat Stok Kosong/Kritis (RBAC-safe)
   */
  static async exportRestockWorkbook(
    filters: StockAlertsQueryInput,
    options?: AnalyticsAccessOptions
  ): Promise<{ buffer: Buffer; filename: string }> {
    const includeBuyPrice = options?.includeBuyPrice ?? true;
    const data = await this.getStockAlerts(
      { ...filters, limit: 1000, offset: 0 },
      { includeBuyPrice }
    );

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Sahabat Admin';
    workbook.created = new Date();

    // Sheet 1: Ringkasan per Supplier
    const summarySheet = workbook.addWorksheet('Belanja per Supplier');
    const summaryCols: Partial<ExcelJS.Column>[] = [
      { header: 'Supplier', key: 'supplier_name', width: 28 },
      { header: 'Kota', key: 'supplier_city', width: 16 },
      { header: 'Telp Supplier', key: 'supplier_phone', width: 18 },
      { header: 'Sales Aktif & WA', key: 'sales_contacts', width: 36 },
      { header: 'Habis Total', key: 'out_of_stock_count', width: 13 },
      { header: 'Tertahan Titipan', key: 'reserved_depleted_count', width: 16 },
      { header: 'Stok Menipis', key: 'low_stock_count', width: 14 },
      { header: 'Total Item', key: 'total_items', width: 12 },
      { header: 'Total Saran Qty', key: 'total_suggested_qty', width: 16 },
    ];
    if (includeBuyPrice) {
      summaryCols.push({ header: 'Estimasi Modal Belanja (Rp)', key: 'estimated_restock_cost', width: 24 });
    }
    summarySheet.columns = summaryCols;
    this.styleHeaderRow(summarySheet.getRow(1), 'FF1E293B');

    for (const grp of data.supplier_groups) {
      const salesText =
        grp.active_sales.length > 0
          ? grp.active_sales
              .map((s) => {
                const phone = s.phones?.[0]?.number ? ` (${s.phones[0].number})` : '';
                return `${s.name}${phone}`;
              })
              .join('; ')
          : '-';

      const rowData: Record<string, any> = {
        supplier_name: grp.supplier_name,
        supplier_city: grp.supplier_city || '-',
        supplier_phone: grp.supplier_phone || '-',
        sales_contacts: salesText,
        out_of_stock_count: grp.out_of_stock_count,
        reserved_depleted_count: grp.reserved_depleted_count,
        low_stock_count: grp.low_stock_count,
        total_items: grp.total_items,
        total_suggested_qty: grp.total_suggested_qty,
      };
      if (includeBuyPrice) {
        rowData.estimated_restock_cost = grp.estimated_restock_cost ?? 0;
      }
      summarySheet.addRow(rowData);
    }

    // Sheet 2: Rincian Item Stok Kosong & Kritis
    const detailSheet = workbook.addWorksheet('Rincian Stok Kritis');
    const detailCols: Partial<ExcelJS.Column>[] = [
      { header: 'Status', key: 'severity_label', width: 20 },
      { header: 'Supplier', key: 'supplier_name', width: 24 },
      { header: 'Kategori', key: 'category_name', width: 18 },
      { header: 'Produk', key: 'product_name', width: 28 },
      { header: 'Varian', key: 'variant_name', width: 22 },
      { header: 'SKU', key: 'sku', width: 16 },
      { header: 'Satuan', key: 'base_unit', width: 10 },
      { header: 'Stok Fisik', key: 'current_stock', width: 12 },
      { header: 'Ditahan Titipan', key: 'reserved_stock', width: 15 },
      { header: 'Bebas Jual', key: 'available_stock', width: 12 },
      { header: 'Stok Min', key: 'min_stock', width: 12 },
      { header: 'Lama Kosong (Hari)', key: 'days_out_of_stock', width: 18 },
      { header: 'Rata-rata Keluar/Hari', key: 'avg_daily_outflow_30d', width: 20 },
      { header: `Saran Order (${data.target_cover_days} Hr)`, key: 'suggested_reorder_qty', width: 18 },
    ];
    if (includeBuyPrice) {
      detailCols.push(
        { header: 'Harga Beli Satuan (Rp)', key: 'base_buy_price', width: 20 },
        { header: 'Estimasi Modal (Rp)', key: 'estimated_restock_cost', width: 20 }
      );
    }
    detailSheet.columns = detailCols;
    this.styleHeaderRow(detailSheet.getRow(1), 'FFB45309');

    const severityLabels: Record<StockAlertSeverity, string> = {
      OUT_OF_STOCK: 'HABIS TOTAL',
      RESERVED_DEPLETED: 'BEBAS JUAL HABIS',
      LOW_STOCK: 'STOK MENIPIS',
    };

    for (const item of data.items) {
      const rowData: Record<string, any> = {
        severity_label: severityLabels[item.severity],
        supplier_name: item.supplier_name || 'Belum Ada Supplier',
        category_name: item.category_name || '-',
        product_name: item.product_name,
        variant_name: item.variant_name,
        sku: item.sku || '-',
        base_unit: item.base_unit,
        current_stock: item.current_stock,
        reserved_stock: item.reserved_stock,
        available_stock: item.available_stock,
        min_stock: item.min_stock,
        days_out_of_stock: item.days_out_of_stock ?? '-',
        avg_daily_outflow_30d: item.avg_daily_outflow_30d,
        suggested_reorder_qty: item.suggested_reorder_qty,
      };
      if (includeBuyPrice) {
        rowData.base_buy_price = item.base_buy_price ?? 0;
        rowData.estimated_restock_cost = item.estimated_restock_cost ?? 0;
      }
      detailSheet.addRow(rowData);
    }

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    const dateStamp = formatDateIsoOnly(new Date());
    return {
      buffer: Buffer.from(arrayBuffer),
      filename: `daftar-belanja-stok-kritis-${dateStamp}.xlsx`,
    };
  }

  /**
   * Export Excel (.xlsx) Analisa Kecepatan Habis Produk & Dead Stock (RBAC-safe)
   */
  static async exportVelocityWorkbook(
    filters: VelocityQueryInput,
    options?: AnalyticsAccessOptions
  ): Promise<{ buffer: Buffer; filename: string }> {
    const includeBuyPrice = options?.includeBuyPrice ?? true;
    const data = await this.getVelocityOverview(
      { ...filters, limit: 1000, offset: 0 },
      { includeBuyPrice }
    );

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Sahabat Admin';
    workbook.created = new Date();

    // Sheet 1: Ringkasan KPI
    const kpiSheet = workbook.addWorksheet('Ringkasan Velocity');
    kpiSheet.columns = [
      { header: 'Metrik', key: 'metric', width: 36 },
      { header: 'Nilai', key: 'value', width: 24 },
    ];
    this.styleHeaderRow(kpiSheet.getRow(1), 'FF1E293B');

    const kpiRows: Array<{ metric: string; value: string | number }> = [
      { metric: 'Periode Analisa', value: `${data.period.date_from} s/d ${data.period.date_to} (${data.period.days} hari)` },
      { metric: 'Target Cakupan Restock', value: `${data.target_cover_days} hari` },
      { metric: 'Total Varian Dianalisa', value: data.summary.total_variants_analyzed },
      { metric: 'Fast Moving', value: data.summary.fast_moving_count },
      { metric: 'Medium Moving', value: data.summary.medium_moving_count },
      { metric: 'Slow Moving', value: data.summary.slow_moving_count },
      { metric: 'Dead Stock (0 Keluar + Ada Stok)', value: data.summary.dead_stock_count },
      { metric: 'Kritis Segera Habis (<= 7 Hari)', value: data.summary.critical_dos_count },
      { metric: 'Total Demand Keluar (Satuan Dasar)', value: data.summary.total_net_demand_qty },
      { metric: 'Total Restock Masuk (Satuan Dasar)', value: data.summary.total_inflow_qty },
    ];
    if (includeBuyPrice) {
      kpiRows.push({
        metric: 'Total Nilai Modal Dead Stock (Rp)',
        value: data.summary.dead_stock_capital_value ?? 0,
      });
    }
    for (const r of kpiRows) kpiSheet.addRow(r);

    // Sheet 2: Detail Velocity per Varian
    const detailSheet = workbook.addWorksheet('Analisa Kecepatan Produk');
    const cols: Partial<ExcelJS.Column>[] = [
      { header: 'Klasifikasi', key: 'movement_class', width: 20 },
      { header: 'Produk', key: 'product_name', width: 28 },
      { header: 'Varian', key: 'variant_name', width: 22 },
      { header: 'SKU', key: 'sku', width: 16 },
      { header: 'Kategori', key: 'category_name', width: 18 },
      { header: 'Supplier', key: 'supplier_name', width: 22 },
      { header: 'Satuan', key: 'base_unit', width: 10 },
      { header: 'Stok Fisik', key: 'current_stock', width: 12 },
      { header: 'Bebas Jual', key: 'available_stock', width: 12 },
      { header: 'Total Keluar Demand', key: 'net_demand_qty', width: 18 },
      { header: 'Frek. Keluar', key: 'outbound_tx_count', width: 13 },
      { header: 'Rata-rata/Hari (Adj)', key: 'adjusted_daily_outflow', width: 20 },
      { header: 'Estimasi Habis (Hari)', key: 'days_of_supply', width: 20 },
      { header: 'Hari Sejak Keluar Terakhir', key: 'days_since_last_outbound', width: 22 },
      { header: `Saran Order (${data.target_cover_days} Hr)`, key: 'suggested_reorder_qty', width: 18 },
    ];
    if (includeBuyPrice) {
      cols.push(
        { header: 'Harga Beli (Rp)', key: 'base_buy_price', width: 18 },
        { header: 'Nilai Stok Mengendap (Rp)', key: 'tied_up_capital_value', width: 24 }
      );
    }
    detailSheet.columns = cols;
    this.styleHeaderRow(detailSheet.getRow(1), 'FF0F766E');

    for (const item of data.items) {
      const rowData: Record<string, any> = {
        movement_class: item.movement_class,
        product_name: item.product_name,
        variant_name: item.variant_name,
        sku: item.sku || '-',
        category_name: item.category_name || '-',
        supplier_name: item.supplier_name || '-',
        base_unit: item.base_unit,
        current_stock: item.current_stock,
        available_stock: item.available_stock,
        net_demand_qty: item.net_demand_qty,
        outbound_tx_count: item.outbound_tx_count,
        adjusted_daily_outflow: item.adjusted_daily_outflow,
        days_of_supply: item.days_of_supply ?? '-',
        days_since_last_outbound: item.days_since_last_outbound ?? '-',
        suggested_reorder_qty: item.suggested_reorder_qty,
      };
      if (includeBuyPrice) {
        rowData.base_buy_price = item.base_buy_price ?? 0;
        rowData.tied_up_capital_value = item.tied_up_capital_value ?? 0;
      }
      detailSheet.addRow(rowData);
    }

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    const dateStamp = formatDateIsoOnly(new Date());
    return {
      buffer: Buffer.from(arrayBuffer),
      filename: `analisa-velocity-deadstock-${dateStamp}.xlsx`,
    };
  }

  private static styleHeaderRow(row: ExcelJS.Row, argbFill: string) {
    row.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    row.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: argbFill },
    };
    row.alignment = { vertical: 'middle', horizontal: 'left' };
    row.height = 24;
  }
}

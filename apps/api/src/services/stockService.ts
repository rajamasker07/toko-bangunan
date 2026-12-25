import { pool, query } from '../config/db.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { AppHttpError } from '../utils/errors.js';
import {
  acquireAndCheckIdempotency,
  computeRequestHash,
  isValidUuid,
  saveIdempotencyResult,
} from '../utils/idempotency.js';
import { PriceHistoryService } from './priceHistoryService.js';
import { SiteStockService } from './siteStockService.js';
import {
  ALLOWED_MOVEMENTS_BY_MODE,
  MANUAL_STOCK_ACTION_TYPES,
  STOCK_ACTION_TYPES,
  STOCK_ADJUSTMENT_MODES,
  SYSTEM_ONLY_STOCK_ACTION_TYPES,
  roundStockQty,
  validateAdjustStockInput,
  type ManualStockActionType,
  type PriceUpdateOnRestock,
  type StockActionType,
  type StockAdjustmentMode,
  type SystemOnlyStockActionType,
} from '../validators/stockValidator.js';

export {
  ALLOWED_MOVEMENTS_BY_MODE,
  MANUAL_STOCK_ACTION_TYPES,
  STOCK_ACTION_TYPES,
  STOCK_ADJUSTMENT_MODES,
  SYSTEM_ONLY_STOCK_ACTION_TYPES,
};
export type {
  ManualStockActionType,
  PriceUpdateOnRestock,
  StockActionType,
  StockAdjustmentMode,
  SystemOnlyStockActionType,
};

export interface AdjustStockInput {
  variant_id: string;
  site_id?: string | null;
  adjustment_mode: StockAdjustmentMode;
  amount: number; // Value: If SET, this is the new site stock. If ADD/SUBTRACT, this is quantity change.
  movement_type: StockActionType;
  reference_no?: string;
  notes: string;
  user_id?: string | null;
  created_by?: string;
  price_update?: PriceUpdateOnRestock;
  allow_buy_price?: boolean;
  idempotency_key?: string;
  /** Opsional (Issue #20): validasi optimistik stok sebelumnya agar opname offline tidak menimpa transaksi kasir diam-diam */
  expected_previous_stock?: number;
}

export class StockService {
  /**
   * Adjust stock atomically with transactional history log
   */
  static async adjustStock(input: AdjustStockInput) {
    // 0. Validasi ketat input & enum sebelum meminjam koneksi DB (defense-in-depth)
    const validated = validateAdjustStockInput(input);

    const idempotencyKey = validated.idempotency_key;
    const idempotencyUserId = input.user_id || null;
    const idempotencyScope = 'POST:/stock/adjust';
    const requestHash =
      idempotencyKey && idempotencyUserId
        ? computeRequestHash({
            variant_id: validated.variant_id,
            site_id: validated.site_id ?? null,
            adjustment_mode: validated.adjustment_mode,
            amount: validated.amount,
            movement_type: validated.movement_type,
            reference_no: validated.reference_no ?? null,
            notes: validated.notes,
            price_update: validated.price_update ?? null,
            expected_previous_stock: validated.expected_previous_stock ?? null,
          })
        : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 0b. Idempotency check transaksional dengan pg_advisory_xact_lock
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

      // 1. Resolve lokasi target (fallback lokasi default aktif bila site_id tidak dikirim)
      const targetSite = await SiteStockService.resolveTargetSite(client, validated.site_id);

      // 2. Kunci product_variants lalu site_variant_stocks lokasi target secara berurutan
      const { variant, siteStock } = await SiteStockService.lockVariantAndGetSiteStock(
        client,
        validated.variant_id,
        targetSite.id
      );

      const previousSiteStock = siteStock.current_stock;
      const reservedSiteStock = roundStockQty(
        siteStock.reserved_stock + siteStock.soft_hold_stock
      );

      // Issue #20 + #29: Validasi optimistik expected_previous_stock terhadap saldo lokasi target
      // agar opname/adjust offline tidak menimpa transaksi lain di lokasi yang sama secara diam-diam.
      if (
        validated.expected_previous_stock !== undefined &&
        Math.abs(previousSiteStock - validated.expected_previous_stock) > 0.001
      ) {
        const recentMovementsRes = await client.query(
          `SELECT id, movement_type, previous_stock, quantity_change, current_stock,
                  reference_no, notes, created_by, created_at
           FROM stock_movements
           WHERE variant_id = $1
             AND (site_id = $2 OR site_id IS NULL)
           ORDER BY created_at DESC
           LIMIT 5`,
          [validated.variant_id, targetSite.id]
        );

        const offlineDelta =
          validated.adjustment_mode === 'SET'
            ? roundStockQty(validated.amount - validated.expected_previous_stock)
            : validated.adjustment_mode === 'ADD'
              ? validated.amount
              : roundStockQty(-validated.amount);

        const suggestedRebasedStock =
          validated.adjustment_mode === 'SET'
            ? roundStockQty(previousSiteStock + offlineDelta)
            : null;

        throw new AppHttpError(
          409,
          `Konflik stok terdeteksi pada ${variant.product_name} (${variant.variant_name}) di ${targetSite.name}: stok server berubah dari ${validated.expected_previous_stock} menjadi ${previousSiteStock} sebelum data offline disinkronkan.`,
          'STOCK_OPNAME_CONFLICT',
          {
            conflict_type: 'STOCK_CHANGED_CONCURRENTLY',
            variant_id: validated.variant_id,
            product_id: variant.product_id,
            product_name: variant.product_name,
            variant_name: variant.variant_name,
            sku: variant.sku,
            site_id: targetSite.id,
            site_code: targetSite.code,
            site_name: targetSite.name,
            expected_previous_stock: validated.expected_previous_stock,
            server_current_stock: previousSiteStock,
            server_reserved_stock: reservedSiteStock,
            server_available_stock: siteStock.available_stock,
            submitted_mode: validated.adjustment_mode,
            submitted_amount: validated.amount,
            offline_delta: offlineDelta,
            suggested_delta_rebased_stock: suggestedRebasedStock,
            recent_movements: recentMovementsRes.rows.map((m: any) => ({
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

      // 3. Terapkan mutasi stok per lokasi + sinkronisasi agregat product_variants + log stock_movements
      const refNo = validated.reference_no || `ADJ-${Date.now().toString().slice(-6)}`;
      const creator = (input.created_by || 'Admin').slice(0, 100);
      const userId = input.user_id || null;

      const mutation = await SiteStockService.mutateSiteStock(client, {
        variantId: validated.variant_id,
        targetSite,
        ...(validated.adjustment_mode === 'SET'
          ? { setCurrentStock: validated.amount }
          : {
              currentDelta:
                validated.adjustment_mode === 'ADD' ? validated.amount : -validated.amount,
            }),
        skipReservedFloorCheck: validated.adjustment_mode === 'ADD',
        movement: {
          movementType: validated.movement_type,
          referenceNo: refNo,
          notes: validated.notes,
          createdBy: creator,
          userId,
        },
      });

      // 4. Update harga jika disediakan saat RESTOCK
      let priceUpdated = false;
      if (validated.price_update && validated.movement_type === 'PURCHASE_RESTOCK') {
        const pu = validated.price_update;
        const unitRes = await client.query(
          `SELECT vu.*, p.supplier_id
           FROM variant_units vu
           JOIN product_variants pv ON vu.variant_id = pv.id
           JOIN products p ON pv.product_id = p.id
           WHERE vu.id = $1 AND vu.variant_id = $2
           FOR UPDATE`,
          [pu.unit_id, validated.variant_id]
        );

        if (unitRes.rows.length > 0) {
          const uRow = unitRes.rows[0];
          const oldBuy = Number(uRow.buy_price) || 0;
          const oldSell = Number(uRow.sell_price) || 0;
          const oldWholesale = uRow.wholesale_price !== null ? Number(uRow.wholesale_price) : null;

          const allowBuy = input.allow_buy_price ?? true;
          const buyInput = pu.buy_price !== undefined ? pu.buy_price : pu.new_buy_price;
          const sellInput = pu.sell_price !== undefined ? pu.sell_price : pu.new_sell_price;
          const wholesaleInput = pu.wholesale_price !== undefined ? pu.wholesale_price : pu.new_wholesale_price;

          const targetBuy = (buyInput !== undefined && allowBuy) ? Number(buyInput) || 0 : oldBuy;
          const targetSell = sellInput !== undefined ? Number(sellInput) || 0 : oldSell;
          const targetWholesale = wholesaleInput !== undefined ? (wholesaleInput !== null ? Number(wholesaleInput) : null) : oldWholesale;

          const buyChanged = allowBuy && buyInput !== undefined && Math.abs(targetBuy - oldBuy) > 0.001;
          const sellChanged = sellInput !== undefined && Math.abs(targetSell - oldSell) > 0.001;
          const wholesaleChanged = wholesaleInput !== undefined && targetWholesale !== oldWholesale;

          if (buyChanged || sellChanged || wholesaleChanged) {
            await client.query(
              `UPDATE variant_units
               SET buy_price = $1, sell_price = $2, wholesale_price = $3, updated_at = CURRENT_TIMESTAMP
               WHERE id = $4`,
              [targetBuy, targetSell, targetWholesale, pu.unit_id]
            );

            await PriceHistoryService.recordChange(client, {
              productId: variant.product_id,
              variantId: validated.variant_id,
              variantUnitId: pu.unit_id,
              unitName: uRow.unit_name,
              supplierId: uRow.supplier_id,
              oldBuyPrice: oldBuy,
              newBuyPrice: targetBuy,
              oldSellPrice: oldSell,
              newSellPrice: targetSell,
              oldWholesalePrice: oldWholesale,
              newWholesalePrice: targetWholesale,
              changeSource: 'PURCHASE_RESTOCK',
              referenceNo: pu.reference_no || refNo,
              reason: pu.reason || validated.notes || 'Pembaruan harga saat restock barang',
              userId,
              createdBy: creator,
            });

            priceUpdated = true;
          }
        }
      }

      const responsePayload = {
        movement_id: mutation.movementId!,
        product_id: variant.product_id,
        variant_id: validated.variant_id,
        product_name: variant.product_name,
        variant_name: variant.variant_name,
        site_id: mutation.site.id,
        site_code: mutation.site.code,
        site_name: mutation.site.name,
        site_previous_stock: mutation.siteBefore.current_stock,
        site_current_stock: mutation.siteAfter.current_stock,
        site_reserved_stock: mutation.siteAfter.reserved_stock,
        site_soft_hold_stock: mutation.siteAfter.soft_hold_stock,
        site_available_stock: mutation.siteAfter.available_stock,
        previous_stock: mutation.aggregateBefore.current_stock,
        quantity_change: mutation.currentChange,
        current_stock: mutation.aggregateAfter.current_stock,
        reserved_stock: mutation.aggregateAfter.reserved_stock,
        available_stock: mutation.aggregateAfter.available_stock,
        movement_type: validated.movement_type,
        reference_no: refNo,
        notes: validated.notes,
        created_by: creator,
        user_id: userId,
        price_updated: priceUpdated,
      };

      if (idempotencyKey && idempotencyUserId && requestHash) {
        await saveIdempotencyResult(client, {
          userId: idempotencyUserId,
          scope: idempotencyScope,
          key: idempotencyKey,
          requestHash,
          statusCode: 200,
          responseBody: responsePayload,
        });
      }

      await client.query('COMMIT');

      return responsePayload;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Get stock movement logs with filtering & pagination
   */
  static async getStockMovements(filters?: {
    variantId?: string;
    productId?: string;
    siteId?: string;
    type?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
    offset?: number;
  }) {
    const params: any[] = [];
    const conditions: string[] = [];

    if (filters?.variantId) {
      params.push(filters.variantId);
      conditions.push(`sm.variant_id = $${params.length}`);
    }

    if (filters?.productId) {
      params.push(filters.productId);
      conditions.push(`sm.product_id = $${params.length}`);
    }

    if (filters?.siteId && filters.siteId.trim() !== '' && filters.siteId.toUpperCase() !== 'ALL') {
      const trimmedSite = filters.siteId.trim();
      params.push(trimmedSite);
      if (isValidUuid(trimmedSite)) {
        conditions.push(`sm.site_id = $${params.length}`);
      } else {
        conditions.push(`UPPER(BTRIM(ss.code)) = UPPER(BTRIM($${params.length}))`);
      }
    }

    if (filters?.type && filters.type !== 'ALL') {
      params.push(filters.type);
      conditions.push(`sm.movement_type = $${params.length}`);
    }

    if (filters?.dateFrom && filters.dateFrom.trim()) {
      const raw = filters.dateFrom.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(`sm.created_at >= $${params.length}::timestamptz`);
      }
    }

    if (filters?.dateTo && filters.dateTo.trim()) {
      const raw = filters.dateTo.trim();
      const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59.999`) : new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        params.push(d.toISOString());
        conditions.push(`sm.created_at <= $${params.length}::timestamptz`);
      }
    }

    if (filters?.search) {
      params.push(`%${filters.search.toLowerCase()}%`);
      conditions.push(`(
        LOWER(p.name) LIKE $${params.length} OR 
        LOWER(pv.variant_name) LIKE $${params.length} OR 
        LOWER(COALESCE(pv.sku, '')) LIKE $${params.length} OR 
        LOWER(COALESCE(sm.reference_no, '')) LIKE $${params.length} OR 
        LOWER(COALESCE(sm.notes, '')) LIKE $${params.length}
      )`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = filters?.limit || 50;
    const offset = filters?.offset || 0;

    params.push(limit);
    const limitIndex = params.length;
    params.push(offset);
    const offsetIndex = params.length;

    const sql = `
      SELECT 
        sm.*,
        ss.code as site_code,
        ss.name as site_name,
        p.name as product_name,
        pv.variant_name,
        pv.sku as variant_sku,
        (
          SELECT vu.unit_name
          FROM variant_units vu
          WHERE vu.variant_id = pv.id AND vu.is_base_unit = TRUE
          LIMIT 1
        ) as base_unit_name,
        u.username as created_by_username,
        u.role as created_by_role
      FROM stock_movements sm
      JOIN products p ON sm.product_id = p.id
      JOIN product_variants pv ON sm.variant_id = pv.id
      LEFT JOIN storage_sites ss ON sm.site_id = ss.id
      LEFT JOIN users u ON sm.user_id = u.id
      ${whereClause}
      ORDER BY sm.created_at DESC
      LIMIT $${limitIndex} OFFSET $${offsetIndex}
    `;

    const countSql = `
      SELECT COUNT(*) as total 
      FROM stock_movements sm
      JOIN products p ON sm.product_id = p.id
      JOIN product_variants pv ON sm.variant_id = pv.id
      LEFT JOIN storage_sites ss ON sm.site_id = ss.id
      ${whereClause}
    `;

    const [rowsRes, countRes] = await Promise.all([
      query(sql, params),
      query(countSql, params.slice(0, params.length - 2))
    ]);

    return {
      total: parseInt(countRes.rows[0].total, 10),
      items: rowsRes.rows
    };
  }
}

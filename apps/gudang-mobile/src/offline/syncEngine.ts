/**
 * Mesin Sinkronisasi Offline-First (Issue #20):
 * - Antrean mutasi `sync_outbox` berurutan ketat FIFO (`ORDER BY seq ASC`)
 * - Single-flight mutex agar flush tidak pernah berjalan ganda
 * - Head-of-line isolation per `entity_id`: bila 1 varian berstatus CONFLICT/FAILED,
 *   antrean lanjutan untuk varian yang sama ditahan sementara varian lain tetap lanjut sync
 * - Dukungan unggah media POD bertahap untuk `RESERVATION_PICKUP`
 * - Exponential backoff untuk error jaringan / 5xx
 * - 4 strategi resolusi konflik opname (`REBASE_DELTA`, `USE_PHYSICAL_COUNT`, `CUSTOM_VALUE`, `KEEP_SERVER`)
 */

import { ApiError, isNetworkOfflineError, mobileApi } from '../services/apiClient';
import { parseDecimal, roundQty } from '../utils/decimal';
import { generateIdempotencyKey } from '../utils/idempotency';
import {
  catalogRepository,
  type CatalogRepository,
} from './catalogRepository';
import { getOfflineDb, type OfflineDatabaseAdapter } from './localDb';
import type {
  AdjustStockRequest,
  AdjustStockResponse,
  CatalogDeltaSyncPayload,
  ConflictResolutionStrategy,
  CreateGoodsIssueRequest,
  GoodsIssueDetailPayload,
  MediaUploadPurpose,
  OutboxLocalMediaAttachment,
  PickupReservationRequest,
  RecordOpnameItemCountRequest,
  SiteVariantStock,
  StockOpnameConflictDetails,
  SubmitStockOpnameRequest,
  SyncOutboxItem,
  UploadedMediaResult,
} from '../types';

export interface SyncApiTransport {
  syncCatalogDelta: (params?: {
    updatedSince?: string;
    cursor?: string;
    limit?: number;
    includeMasters?: boolean;
  }) => Promise<CatalogDeltaSyncPayload>;
  adjustStock: (
    payload: AdjustStockRequest,
    idempotencyKey: string
  ) => Promise<AdjustStockResponse>;
  recordOpnameItemCount: (
    sessionId: string,
    variantId: string,
    payload: RecordOpnameItemCountRequest
  ) => Promise<any>;
  quickOpname?: (payload: import('../types').QuickOpnameRequest) => Promise<any>;
  submitOpnameSession: (
    sessionId: string,
    payload: SubmitStockOpnameRequest,
    idempotencyKey: string
  ) => Promise<any>;
  uploadMedia: (input: {
    uri: string;
    purpose: MediaUploadPurpose;
    fileName: string;
    mimeType: string;
    base64?: string | null;
  }) => Promise<UploadedMediaResult>;
  pickupReservation: (
    reservationId: string,
    payload: PickupReservationRequest,
    idempotencyKey: string
  ) => Promise<any>;
  createGoodsIssue?: (
    payload: CreateGoodsIssueRequest,
    idempotencyKey: string
  ) => Promise<GoodsIssueDetailPayload>;
}

export interface FlushOutboxSummary {
  processed: number;
  synced: number;
  conflicts: number;
  failed: number;
  skippedBlocked: number;
  stoppedOnNetworkError: boolean;
}

export interface DeltaSyncSummary {
  mode: 'full' | 'delta';
  pagesFetched: number;
  productsUpserted: number;
  deletedProducts: number;
  deletedVariants: number;
  serverTime: string | null;
}

const BACKOFF_STEPS_MS = [5_000, 15_000, 45_000, 135_000, 300_000];
const SYNCED_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 jam

function computeNextRetryIso(retryCount: number): string {
  const idx = Math.min(Math.max(0, retryCount - 1), BACKOFF_STEPS_MS.length - 1);
  return new Date(Date.now() + BACKOFF_STEPS_MS[idx]).toISOString();
}

function makeOutboxUuid(prefix: string): string {
  return `${prefix}-${generateIdempotencyKey('adjust')}`;
}

export function extractConflictDetails(err: unknown): StockOpnameConflictDetails | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status !== 409 || err.code !== 'STOCK_OPNAME_CONFLICT') return null;
  if (!err.details || typeof err.details !== 'object') return null;

  const raw = err.details as Record<string, any>;
  // Jika konflik berasal dari batch submit sesi opname yang memuat conflicts[]
  if (Array.isArray(raw.conflicts) && raw.conflicts.length > 0) {
    const first = raw.conflicts[0] as StockOpnameConflictDetails;
    return {
      ...first,
      conflict_type: 'OPNAME_SESSION_STOCK_CONFLICT',
      session_id: raw.session_id ?? first.session_id,
      session_code: raw.session_code ?? first.session_code,
      conflict_count: Number(raw.conflict_count ?? raw.conflicts.length),
      conflicts: raw.conflicts as StockOpnameConflictDetails[],
    };
  }
  return raw as StockOpnameConflictDetails;
}

export function createSyncEngine(deps?: {
  db?: OfflineDatabaseAdapter;
  catalogRepo?: CatalogRepository;
  api?: SyncApiTransport;
  onChange?: () => void;
}) {
  const db = deps?.db ?? getOfflineDb();
  const repo = deps?.catalogRepo ?? catalogRepository;
  const api: SyncApiTransport = deps?.api ?? {
    syncCatalogDelta: (p) => mobileApi.syncCatalogDelta(p),
    adjustStock: (payload, key) => mobileApi.adjustStock(payload, key),
    recordOpnameItemCount: (sid, vid, payload) =>
      mobileApi.recordOpnameItemCount(sid, vid, payload),
    quickOpname: (payload) => mobileApi.quickOpname(payload),
    submitOpnameSession: (sid, payload, key) =>
      mobileApi.submitOpnameSession(sid, payload, key),
    uploadMedia: (input) => mobileApi.uploadPodMedia(input),
    pickupReservation: (rid, payload, key) => mobileApi.pickupReservation(rid, payload, key),
    createGoodsIssue: (payload, key) => mobileApi.createGoodsIssue(payload, key),
  };

  let inFlightFlush: Promise<FlushOutboxSummary> | null = null;
  let inFlightDeltaSync: Promise<DeltaSyncSummary> | null = null;

  const notifyChange = () => {
    deps?.onChange?.();
  };

  function computeUpdatedSiteStocks(
    rawJson: string | undefined,
    siteId: string | null | undefined,
    mode: 'SET' | 'ADD' | 'SUBTRACT',
    amount: number,
    explicitSiteStock?: { current_stock: number; reserved_stock?: number; available_stock?: number }
  ): { siteStocks: SiteVariantStock[] | undefined; delta: number } {
    if (!rawJson || !siteId) return { siteStocks: undefined, delta: 0 };
    try {
      const parsed = JSON.parse(rawJson) as { site_stocks?: SiteVariantStock[] };
      if (!Array.isArray(parsed?.site_stocks) || parsed.site_stocks.length === 0) {
        return { siteStocks: undefined, delta: 0 };
      }
      let delta = 0;
      const next = parsed.site_stocks.map((entry) => {
        if (entry.site_id !== siteId && entry.site_code !== siteId) return entry;
        const oldCur = parseDecimal(entry.current_stock, 0);
        const resv = explicitSiteStock?.reserved_stock ?? parseDecimal(entry.reserved_stock, 0);
        const soft = parseDecimal(entry.soft_hold_stock, 0);
        let newCur = oldCur;
        if (explicitSiteStock) {
          newCur = roundQty(explicitSiteStock.current_stock);
        } else if (mode === 'SET') {
          newCur = roundQty(amount);
        } else if (mode === 'ADD') {
          newCur = roundQty(oldCur + amount);
        } else {
          newCur = Math.max(0, roundQty(oldCur - amount));
        }
        delta = roundQty(newCur - oldCur);
        const newAvail =
          explicitSiteStock?.available_stock !== undefined
            ? roundQty(explicitSiteStock.available_stock)
            : roundQty(newCur - resv - soft);
        return {
          ...entry,
          current_stock: newCur,
          reserved_stock: roundQty(resv),
          available_stock: newAvail,
        };
      });
      return { siteStocks: next, delta };
    } catch {
      return { siteStocks: undefined, delta: 0 };
    }
  }

  async function applyOptimisticStockUpdate(
    variantId: string,
    payload: AdjustStockRequest,
    fallbackCurrentStock: number,
    fallbackReservedStock: number
  ): Promise<void> {
    const existing = await db.getVariantById(variantId);
    const cur = existing ? existing.current_stock : fallbackCurrentStock;
    const resv = existing ? existing.reserved_stock : fallbackReservedStock;

    const { siteStocks, delta } = computeUpdatedSiteStocks(
      existing?.raw_json,
      payload.site_id,
      payload.adjustment_mode,
      payload.amount
    );

    let nextStock = cur;
    if (siteStocks) {
      nextStock = Math.max(0, roundQty(cur + delta));
    } else if (payload.adjustment_mode === 'SET') {
      nextStock = roundQty(payload.amount);
    } else if (payload.adjustment_mode === 'ADD') {
      nextStock = roundQty(cur + payload.amount);
    } else if (payload.adjustment_mode === 'SUBTRACT') {
      nextStock = Math.max(0, roundQty(cur - payload.amount));
    }

    await db.updateVariantStockLocal(
      variantId,
      nextStock,
      resv,
      new Date().toISOString(),
      siteStocks
    );
  }

  return {
    async enqueueStockAdjust(input: {
      payload: AdjustStockRequest;
      idempotencyKey: string;
      entityLabel: string;
      summaryText: string;
      localSnapshot: {
        current_stock: number;
        reserved_stock: number;
        base_unit_name: string;
        product_name: string;
        variant_name: string;
        sku: string;
      };
      conflict?: StockOpnameConflictDetails | null;
      lastError?: string | null;
      lastErrorCode?: string | null;
    }): Promise<SyncOutboxItem> {
      await db.init();
      const hasConflict = Boolean(input.conflict);
      const item = await db.enqueueOutbox({
        id: makeOutboxUuid('stock'),
        idempotency_key: input.idempotencyKey,
        operation_type: 'STOCK_ADJUST',
        status: hasConflict ? 'CONFLICT' : 'PENDING',
        endpoint: '/stock/adjust',
        method: 'POST',
        entity_id: input.payload.variant_id,
        entity_label: input.entityLabel,
        summary_text: input.summaryText,
        payload: { ...input.payload },
        expected_previous_stock:
          input.payload.expected_previous_stock !== undefined
            ? input.payload.expected_previous_stock
            : null,
        local_snapshot: input.localSnapshot,
        conflict: input.conflict ?? null,
        last_error: input.lastError ?? null,
        last_error_code: input.lastErrorCode ?? null,
      });

      if (!hasConflict) {
        await applyOptimisticStockUpdate(
          input.payload.variant_id,
          input.payload,
          input.localSnapshot.current_stock,
          input.localSnapshot.reserved_stock
        );
      }
      notifyChange();
      return item;
    },

    async enqueueOpnameRecordItem(input: {
      sessionId: string;
      sessionCode: string;
      variantId: string;
      payload: RecordOpnameItemCountRequest;
      entityLabel: string;
      summaryText: string;
      localSnapshot: {
        current_stock?: number;
        reserved_stock?: number;
        base_unit_name?: string;
        product_name?: string;
        variant_name?: string;
        sku?: string;
        session_id: string;
        session_code: string;
      };
      conflict?: StockOpnameConflictDetails | null;
      lastError?: string | null;
      lastErrorCode?: string | null;
    }): Promise<SyncOutboxItem> {
      await db.init();
      const hasConflict = Boolean(input.conflict);
      const item = await db.enqueueOutbox({
        id: makeOutboxUuid('opname-item'),
        idempotency_key: generateIdempotencyKey('opname'),
        operation_type: 'OPNAME_RECORD_ITEM',
        status: hasConflict ? 'CONFLICT' : 'PENDING',
        endpoint: `/stock-opnames/${input.sessionId}/items/${input.variantId}`,
        method: 'PUT',
        entity_id: input.variantId,
        entity_label: input.entityLabel,
        summary_text: input.summaryText,
        payload: {
          session_id: input.sessionId,
          variant_id: input.variantId,
          body: input.payload,
        },
        expected_previous_stock:
          input.payload.expected_previous_stock !== undefined
            ? input.payload.expected_previous_stock
            : null,
        local_snapshot: input.localSnapshot,
        conflict: input.conflict ?? null,
        last_error: input.lastError ?? null,
        last_error_code: input.lastErrorCode ?? null,
      });
      notifyChange();
      return item;
    },

    async enqueueOpnameSubmit(input: {
      sessionId: string;
      sessionCode: string;
      payload: SubmitStockOpnameRequest;
      idempotencyKey: string;
      entityLabel: string;
      summaryText: string;
      conflict?: StockOpnameConflictDetails | null;
      lastError?: string | null;
      lastErrorCode?: string | null;
    }): Promise<SyncOutboxItem> {
      await db.init();
      const hasConflict = Boolean(input.conflict);
      const item = await db.enqueueOutbox({
        id: makeOutboxUuid('opname-submit'),
        idempotency_key: input.idempotencyKey,
        operation_type: 'OPNAME_SUBMIT',
        status: hasConflict ? 'CONFLICT' : 'PENDING',
        endpoint: `/stock-opnames/${input.sessionId}/submit`,
        method: 'POST',
        entity_id: input.sessionId,
        entity_label: input.entityLabel,
        summary_text: input.summaryText,
        payload: {
          session_id: input.sessionId,
          body: input.payload,
        },
        expected_previous_stock: null,
        local_snapshot: {
          session_id: input.sessionId,
          session_code: input.sessionCode,
        },
        conflict: input.conflict ?? null,
        last_error: input.lastError ?? null,
        last_error_code: input.lastErrorCode ?? null,
      });
      notifyChange();
      return item;
    },

    async enqueueReservationPickup(input: {
      reservationId: string;
      reservationCode: string;
      payload: PickupReservationRequest;
      idempotencyKey: string;
      entityLabel: string;
      summaryText: string;
      pendingMedia?: {
        photo?: OutboxLocalMediaAttachment | null;
        signature?: OutboxLocalMediaAttachment | null;
      };
    }): Promise<SyncOutboxItem> {
      await db.init();
      const item = await db.enqueueOutbox({
        id: makeOutboxUuid('pickup'),
        idempotency_key: input.idempotencyKey,
        operation_type: 'RESERVATION_PICKUP',
        status: 'PENDING',
        endpoint: `/reservations/${input.reservationId}/pickup`,
        method: 'POST',
        entity_id: input.reservationId,
        entity_label: input.entityLabel,
        summary_text: input.summaryText,
        payload: {
          reservation_id: input.reservationId,
          body: input.payload,
        },
        expected_previous_stock: null,
        local_snapshot: {
          reservation_id: input.reservationId,
          reservation_code: input.reservationCode,
          pending_media: input.pendingMedia,
        },
      });
      notifyChange();
      return item;
    },

    async enqueueGoodsIssueCreate(input: {
      payload: CreateGoodsIssueRequest;
      idempotencyKey: string;
      entityLabel: string;
      summaryText: string;
      pendingMedia?: {
        photo?: OutboxLocalMediaAttachment | null;
        signature?: OutboxLocalMediaAttachment | null;
      };
    }): Promise<SyncOutboxItem> {
      await db.init();
      const singleVariantId =
        input.payload.items.length === 1 ? input.payload.items[0].variant_id : null;

      const item = await db.enqueueOutbox({
        id: makeOutboxUuid('outbound'),
        idempotency_key: input.idempotencyKey,
        operation_type: 'GOODS_ISSUE_CREATE',
        status: 'PENDING',
        endpoint: '/goods-issues',
        method: 'POST',
        entity_id: singleVariantId,
        entity_label: input.entityLabel,
        summary_text: input.summaryText,
        payload: { ...input.payload },
        expected_previous_stock: null,
        local_snapshot: {
          pending_media: input.pendingMedia,
        },
      });

      // Terapkan proyeksi pengurangan stok optimistik di SQLite untuk seluruh item barang keluar
      for (const line of input.payload.items) {
        const existing = await db.getVariantById(line.variant_id);
        if (!existing) continue;
        const qtyBase =
          line.qty_base !== undefined
            ? roundQty(line.qty_base)
            : roundQty(line.qty_input * (line.conversion_factor ?? 1));
        const { siteStocks } = computeUpdatedSiteStocks(
          existing.raw_json,
          input.payload.site_id,
          'SUBTRACT',
          qtyBase
        );
        const nextStock = Math.max(0, roundQty(existing.current_stock - qtyBase));
        await db.updateVariantStockLocal(
          line.variant_id,
          nextStock,
          existing.reserved_stock,
          new Date().toISOString(),
          siteStocks
        );
      }

      notifyChange();
      return item;
    },

    /**
     * Proses antrean `sync_outbox` secara berurutan ketat FIFO (`ORDER BY seq ASC`).
     */
    async flushOutbox(options?: { ignoreBackoff?: boolean }): Promise<FlushOutboxSummary> {
      if (inFlightFlush) return inFlightFlush;

      inFlightFlush = (async () => {
        await db.init();
        const summary: FlushOutboxSummary = {
          processed: 0,
          synced: 0,
          conflicts: 0,
          failed: 0,
          skippedBlocked: 0,
          stoppedOnNetworkError: false,
        };

        // Pulihkan item yang mungkin tersisa status SYNCING dari crash sebelumnya
        const allItems = await db.listOutbox();
        for (const it of allItems) {
          if (it.status === 'SYNCING') {
            await db.updateOutbox(it.id, { status: 'PENDING' });
          }
        }

        const freshItems = await db.listOutbox();
        const blockedEntities = new Set<string>();
        for (const it of freshItems) {
          if ((it.status === 'CONFLICT' || it.status === 'FAILED') && it.entity_id) {
            blockedEntities.add(it.entity_id);
          }
        }

        const nowMs = Date.now();
        for (const item of freshItems) {
          if (item.status !== 'PENDING') continue;

          if (item.entity_id && blockedEntities.has(item.entity_id)) {
            summary.skippedBlocked += 1;
            continue;
          }

          if (
            !options?.ignoreBackoff &&
            item.next_retry_at &&
            Date.parse(item.next_retry_at) > nowMs
          ) {
            continue;
          }

          summary.processed += 1;
          await db.updateOutbox(item.id, {
            status: 'SYNCING',
            last_error: null,
            last_error_code: null,
          });
          notifyChange();

          try {
            if (item.operation_type === 'STOCK_ADJUST') {
              const reqPayload = item.payload as unknown as AdjustStockRequest;
              const res = await api.adjustStock(reqPayload, item.idempotency_key);
              const existingVar = await db.getVariantById(res.variant_id);
              const { siteStocks } =
                res.site_id && res.site_current_stock !== undefined
                  ? computeUpdatedSiteStocks(existingVar?.raw_json, res.site_id, 'SET', res.site_current_stock, {
                      current_stock: parseDecimal(res.site_current_stock, 0),
                      reserved_stock:
                        res.site_reserved_stock !== undefined
                          ? parseDecimal(res.site_reserved_stock, 0)
                          : undefined,
                      available_stock:
                        res.site_available_stock !== undefined
                          ? parseDecimal(res.site_available_stock, 0)
                          : undefined,
                    })
                  : { siteStocks: undefined };
              await repo.updateVariantStockFromServer(
                res.variant_id,
                parseDecimal(res.current_stock, 0),
                parseDecimal(res.reserved_stock, 0),
                siteStocks
              );
            } else if (item.operation_type === 'OPNAME_RECORD_ITEM') {
              const sessionId = String(item.payload.session_id || '');
              const variantId = String(item.payload.variant_id || item.entity_id || '');
              const body = (item.payload.body || {}) as RecordOpnameItemCountRequest;
              await api.recordOpnameItemCount(sessionId, variantId, body);
            } else if (item.operation_type === 'QUICK_OPNAME') {
              const body = (item.payload.body || {}) as import('../types').QuickOpnameRequest;
              if (api.quickOpname) {
                await api.quickOpname(body);
              } else {
                await mobileApi.quickOpname(body);
              }
            } else if (item.operation_type === 'OPNAME_SUBMIT') {
              const sessionId = String(item.payload.session_id || item.entity_id || '');
              const body = (item.payload.body || {}) as SubmitStockOpnameRequest;
              await api.submitOpnameSession(sessionId, body, item.idempotency_key);
            } else if (item.operation_type === 'RESERVATION_PICKUP') {
              const reservationId = String(item.payload.reservation_id || item.entity_id || '');
              const body = { ...((item.payload.body || {}) as PickupReservationRequest) };
              const snapshot = item.local_snapshot ? { ...item.local_snapshot } : {};
              const pendingMedia = snapshot.pending_media
                ? { ...snapshot.pending_media }
                : undefined;

              // Unggah foto bukti muatan jika belum terunggah
              if (pendingMedia?.photo && !pendingMedia.photo.uploadedUrl) {
                const up = await api.uploadMedia({
                  uri: pendingMedia.photo.uri,
                  purpose: pendingMedia.photo.purpose,
                  fileName: pendingMedia.photo.fileName,
                  mimeType: pendingMedia.photo.mimeType,
                  base64: pendingMedia.photo.base64,
                });
                pendingMedia.photo = { ...pendingMedia.photo, uploadedUrl: up.url };
                snapshot.pending_media = pendingMedia;
                body.photo_url = up.url;
                await db.updateOutbox(item.id, {
                  payload: { reservation_id: reservationId, body },
                  local_snapshot: snapshot,
                });
              } else if (pendingMedia?.photo?.uploadedUrl) {
                body.photo_url = pendingMedia.photo.uploadedUrl;
              }

              // Unggah tanda tangan digital jika belum terunggah
              if (pendingMedia?.signature && !pendingMedia.signature.uploadedUrl) {
                const upSig = await api.uploadMedia({
                  uri: pendingMedia.signature.uri,
                  purpose: pendingMedia.signature.purpose,
                  fileName: pendingMedia.signature.fileName,
                  mimeType: pendingMedia.signature.mimeType,
                  base64: pendingMedia.signature.base64,
                });
                pendingMedia.signature = { ...pendingMedia.signature, uploadedUrl: upSig.url };
                snapshot.pending_media = pendingMedia;
                body.signature_url = upSig.url;
                await db.updateOutbox(item.id, {
                  payload: { reservation_id: reservationId, body },
                  local_snapshot: snapshot,
                });
              } else if (pendingMedia?.signature?.uploadedUrl) {
                body.signature_url = pendingMedia.signature.uploadedUrl;
              }

              await api.pickupReservation(reservationId, body, item.idempotency_key);
            } else if (item.operation_type === 'GOODS_ISSUE_CREATE') {
              const body = { ...(item.payload as unknown as CreateGoodsIssueRequest) };
              const snapshot = item.local_snapshot ? { ...item.local_snapshot } : {};
              const pendingMedia = snapshot.pending_media
                ? { ...snapshot.pending_media }
                : undefined;

              if (pendingMedia?.photo && !pendingMedia.photo.uploadedUrl) {
                const up = await api.uploadMedia({
                  uri: pendingMedia.photo.uri,
                  purpose: pendingMedia.photo.purpose,
                  fileName: pendingMedia.photo.fileName,
                  mimeType: pendingMedia.photo.mimeType,
                  base64: pendingMedia.photo.base64,
                });
                pendingMedia.photo = { ...pendingMedia.photo, uploadedUrl: up.url };
                snapshot.pending_media = pendingMedia;
                body.photo_url = up.url;
                await db.updateOutbox(item.id, {
                  payload: { ...body },
                  local_snapshot: snapshot,
                });
              } else if (pendingMedia?.photo?.uploadedUrl) {
                body.photo_url = pendingMedia.photo.uploadedUrl;
              }

              if (pendingMedia?.signature && !pendingMedia.signature.uploadedUrl) {
                const upSig = await api.uploadMedia({
                  uri: pendingMedia.signature.uri,
                  purpose: pendingMedia.signature.purpose,
                  fileName: pendingMedia.signature.fileName,
                  mimeType: pendingMedia.signature.mimeType,
                  base64: pendingMedia.signature.base64,
                });
                pendingMedia.signature = { ...pendingMedia.signature, uploadedUrl: upSig.url };
                snapshot.pending_media = pendingMedia;
                body.signature_url = upSig.url;
                await db.updateOutbox(item.id, {
                  payload: { ...body },
                  local_snapshot: snapshot,
                });
              } else if (pendingMedia?.signature?.uploadedUrl) {
                body.signature_url = pendingMedia.signature.uploadedUrl;
              }

              const createFn = api.createGoodsIssue ?? ((p, k) => mobileApi.createGoodsIssue(p, k));
              const createdIssue = await createFn(body, item.idempotency_key);
              // Perbarui stok SQLite dari stok aktual server hasil transaksi
              for (const line of createdIssue?.items || []) {
                const existingVar = await db.getVariantById(line.variant_id);
                await repo.updateVariantStockFromServer(
                  line.variant_id,
                  parseDecimal(line.stock_after, existingVar?.current_stock ?? 0),
                  parseDecimal(
                    line.live_reserved_stock ?? existingVar?.reserved_stock ?? 0,
                    0
                  )
                );
              }
            }

            await db.updateOutbox(item.id, {
              status: 'SYNCED',
              conflict: null,
              last_error: null,
              last_error_code: null,
              next_retry_at: null,
              synced_at: new Date().toISOString(),
            });
            summary.synced += 1;
            notifyChange();
          } catch (err: unknown) {
            const conflictDetails = extractConflictDetails(err);
            if (conflictDetails) {
              await db.updateOutbox(item.id, {
                status: 'CONFLICT',
                conflict: conflictDetails,
                last_error:
                  err instanceof Error
                    ? err.message
                    : 'Konflik stok antara data offline dan server.',
                last_error_code: 'STOCK_OPNAME_CONFLICT',
                next_retry_at: null,
              });
              if (item.entity_id) blockedEntities.add(item.entity_id);
              summary.conflicts += 1;
              notifyChange();
              continue;
            }

            const isTransient =
              isNetworkOfflineError(err) ||
              (err instanceof ApiError && (err.status === 0 || err.status >= 500 || err.status === 429));

            if (isTransient) {
              const nextRetryCount = item.retry_count + 1;
              await db.updateOutbox(item.id, {
                status: 'PENDING',
                retry_count: nextRetryCount,
                next_retry_at: computeNextRetryIso(nextRetryCount),
                last_error:
                  err instanceof Error ? err.message : 'Koneksi terputus saat sinkronisasi.',
                last_error_code: err instanceof ApiError ? err.code || 'NETWORK_ERROR' : 'NETWORK_ERROR',
              });
              summary.stoppedOnNetworkError = true;
              notifyChange();
              break; // Jaringan sedang bermasalah; hentikan flush saat ini
            }

            // Error bisnis 4xx non-konflik (mis. STOCK_BELOW_RESERVED, 403, 404)
            await db.updateOutbox(item.id, {
              status: 'FAILED',
              last_error:
                err instanceof Error ? err.message : 'Permintaan ditolak oleh server.',
              last_error_code: err instanceof ApiError ? err.code || `HTTP_${err.status}` : 'CLIENT_ERROR',
              next_retry_at: null,
            });
            if (item.entity_id) blockedEntities.add(item.entity_id);
            summary.failed += 1;
            notifyChange();
          }
        }

        // Bersihkan log SYNCED yang lebih tua dari 24 jam
        await db.pruneSyncedOutbox(new Date(Date.now() - SYNCED_RETENTION_MS).toISOString());
        return summary;
      })();

      try {
        return await inFlightFlush;
      } finally {
        inFlightFlush = null;
      }
    },

    /**
     * Selesaikan item `CONFLICT` berdasarkan keputusan eksplisit staf gudang.
     */
    async resolveConflict(
      outboxId: string,
      strategy: ConflictResolutionStrategy,
      options?: { customAmount?: number; flushIfOnline?: boolean }
    ): Promise<{ resolved: boolean; flushSummary?: FlushOutboxSummary }> {
      await db.init();
      const item = await db.getOutboxById(outboxId);
      if (!item || !item.conflict) {
        throw new Error('Item konflik tidak ditemukan di antrean sinkronisasi.');
      }

      const conflict = item.conflict;
      const serverStock = roundQty(conflict.server_current_stock);
      const serverReserved = roundQty(conflict.server_reserved_stock);

      if (strategy === 'KEEP_SERVER') {
        await db.deleteOutbox(outboxId);
        if (conflict.variant_id) {
          await repo.updateVariantStockFromServer(conflict.variant_id, serverStock, serverReserved);
        }
        notifyChange();
        return { resolved: true };
      }

      let targetAmount: number;
      let resolutionTag: string;

      if (strategy === 'REBASE_DELTA') {
        const rebased =
          conflict.suggested_delta_rebased_stock !== null
            ? roundQty(conflict.suggested_delta_rebased_stock)
            : roundQty(serverStock + conflict.offline_delta);
        targetAmount = rebased;
        const deltaStr = conflict.offline_delta >= 0 ? `+${conflict.offline_delta}` : `${conflict.offline_delta}`;
        resolutionTag = `[Resolusi Konflik: Rebase selisih ${deltaStr} ke stok server ${serverStock} -> ${targetAmount}]`;
      } else if (strategy === 'USE_PHYSICAL_COUNT') {
        targetAmount = roundQty(conflict.submitted_amount);
        resolutionTag = `[Resolusi Konflik: Pakai hitung fisik ${targetAmount} (server sebelumnya ${serverStock})]`;
      } else {
        if (options?.customAmount === undefined || !Number.isFinite(options.customAmount)) {
          throw new Error('Masukkan angka stok hasil verifikasi ulang yang valid.');
        }
        targetAmount = roundQty(options.customAmount);
        resolutionTag = `[Resolusi Konflik: Koreksi manual ke ${targetAmount} (server sebelumnya ${serverStock})]`;
      }

      if (targetAmount < 0) {
        throw new Error(`Nilai stok akhir (${targetAmount}) tidak boleh kurang dari 0.`);
      }
      if (targetAmount < serverReserved) {
        throw new Error(
          `Nilai stok akhir (${targetAmount}) tidak boleh kurang dari stok Ditahan/Titipan di server (${serverReserved}).`
        );
      }

      if (item.operation_type === 'STOCK_ADJUST') {
        const prevPayload = item.payload as unknown as AdjustStockRequest;
        const nextPayload: AdjustStockRequest = {
          ...prevPayload,
          adjustment_mode: 'SET',
          amount: targetAmount,
          expected_previous_stock: serverStock,
          notes: `${prevPayload.notes} ${resolutionTag}`.slice(0, 990),
        };
        await db.updateOutbox(outboxId, {
          status: 'PENDING',
          idempotency_key: generateIdempotencyKey('opname'),
          payload: { ...nextPayload },
          expected_previous_stock: serverStock,
          conflict: null,
          last_error: null,
          last_error_code: null,
          next_retry_at: null,
          summary_text: `Resolusi Opname -> ${targetAmount} ${item.local_snapshot?.base_unit_name || ''}`.trim(),
        });
        if (conflict.variant_id) {
          await repo.updateVariantStockFromServer(conflict.variant_id, targetAmount, serverReserved);
        }
      } else if (item.operation_type === 'OPNAME_RECORD_ITEM') {
        const prevBody = (item.payload.body || {}) as RecordOpnameItemCountRequest;
        const nextBody: RecordOpnameItemCountRequest = {
          ...prevBody,
          counted_qty_base: targetAmount,
          count_breakdown: [],
          expected_previous_stock: serverStock,
          notes: prevBody.notes ? `${prevBody.notes} ${resolutionTag}`.slice(0, 490) : resolutionTag.slice(0, 490),
        };
        await db.updateOutbox(outboxId, {
          status: 'PENDING',
          idempotency_key: generateIdempotencyKey('opname'),
          payload: {
            ...item.payload,
            body: nextBody,
          },
          expected_previous_stock: serverStock,
          conflict: null,
          last_error: null,
          last_error_code: null,
          next_retry_at: null,
          summary_text: `Resolusi Hitung Sesi -> ${targetAmount}`,
        });
      } else if (item.operation_type === 'OPNAME_SUBMIT') {
        const prevBody = (item.payload.body || {}) as SubmitStockOpnameRequest;
        // Untuk submit batch yang konflik, perbarui expected_stocks agar sesuai stok server terbaru
        const nextExpected: Record<string, number> = { ...(prevBody.expected_stocks || {}) };
        for (const c of conflict.conflicts || [conflict]) {
          if (c.variant_id) {
            nextExpected[c.variant_id] = roundQty(c.server_current_stock);
          }
        }
        await db.updateOutbox(outboxId, {
          status: 'PENDING',
          idempotency_key: generateIdempotencyKey('opname-submit'),
          payload: {
            ...item.payload,
            body: {
              ...prevBody,
              enforce_expected_stock: true,
              expected_stocks: nextExpected,
              submit_notes: prevBody.submit_notes
                ? `${prevBody.submit_notes} ${resolutionTag}`.slice(0, 990)
                : resolutionTag,
            },
          },
          conflict: null,
          last_error: null,
          last_error_code: null,
          next_retry_at: null,
        });
      }

      notifyChange();

      if (options?.flushIfOnline) {
        const flushSummary = await this.flushOutbox({ ignoreBackoff: true });
        return { resolved: true, flushSummary };
      }

      return { resolved: true };
    },

    async retryFailedItem(outboxId: string): Promise<void> {
      await db.init();
      await db.updateOutbox(outboxId, {
        status: 'PENDING',
        last_error: null,
        last_error_code: null,
        next_retry_at: null,
      });
      notifyChange();
    },

    async discardOutboxItem(outboxId: string): Promise<void> {
      await db.init();
      const item = await db.getOutboxById(outboxId);
      await db.deleteOutbox(outboxId);
      // Kembalikan stok cermin ke snapshot lokal awal bila tersedia
      if (
        item?.operation_type === 'STOCK_ADJUST' &&
        item.entity_id &&
        item.local_snapshot?.current_stock !== undefined
      ) {
        await repo.updateVariantStockFromServer(
          item.entity_id,
          item.local_snapshot.current_stock,
          item.local_snapshot.reserved_stock ?? 0
        );
      }
      notifyChange();
    },

    /**
     * Sinkronisasi Delta Katalog (`GET /api/v1/catalog/sync?updated_since=...`) dengan cursor pagination.
     */
    async runCatalogDeltaSync(options: {
      serverOrigin: string;
      canViewBuyPrice: boolean;
      forceFull?: boolean;
      pageLimit?: number;
    }): Promise<DeltaSyncSummary> {
      if (inFlightDeltaSync) return inFlightDeltaSync;

      inFlightDeltaSync = (async () => {
        await db.init();
        const contextReset = await repo.ensureMirrorContext({
          serverOrigin: options.serverOrigin,
          canViewBuyPrice: options.canViewBuyPrice,
        });

        if (options.forceFull && !contextReset) {
          await repo.clearMirror();
          await repo.ensureMirrorContext({
            serverOrigin: options.serverOrigin,
            canViewBuyPrice: options.canViewBuyPrice,
          });
        }

        const updatedSince = options.forceFull ? undefined : await repo.getDeltaUpdatedSince();
        const mode: 'full' | 'delta' = updatedSince ? 'delta' : 'full';

        let cursor: string | undefined;
        let pagesFetched = 0;
        let productsUpserted = 0;
        let deletedProducts = 0;
        let deletedVariants = 0;
        let lastServerTime: string | null = null;

        try {
          // Batas pengaman maksimum 100 halaman (~25.000 produk)
          while (pagesFetched < 100) {
            const batch = await api.syncCatalogDelta({
              updatedSince,
              cursor,
              limit: options.pageLimit ?? 250,
              includeMasters: pagesFetched === 0,
            });

            pagesFetched += 1;
            lastServerTime = batch.server_time;
            productsUpserted += batch.products?.length || 0;
            deletedProducts += batch.deleted_product_ids?.length || 0;
            deletedVariants += batch.deleted_variant_ids?.length || 0;

            await repo.applyDeltaSyncBatch(batch, {
              serverOrigin: options.serverOrigin,
              canViewBuyPrice: options.canViewBuyPrice,
              isFinalPage: !batch.has_more,
            });

            if (!batch.has_more || !batch.next_cursor) {
              break;
            }
            cursor = batch.next_cursor;
          }

          notifyChange();
          return {
            mode,
            pagesFetched,
            productsUpserted,
            deletedProducts,
            deletedVariants,
            serverTime: lastServerTime,
          };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Gagal sinkronisasi katalog.';
          await repo.recordSyncError(msg);
          notifyChange();
          throw err;
        }
      })();

      try {
        return await inFlightDeltaSync;
      } finally {
        inFlightDeltaSync = null;
      }
    },

    async listOutbox(): Promise<SyncOutboxItem[]> {
      await db.init();
      return db.listOutbox();
    },
  };
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;

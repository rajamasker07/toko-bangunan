import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  History,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import {
  ImportBatchHistoryItem,
  ImportEntityType,
  ImportRollbackConflictItem,
} from '../types';
import { api, ApiError } from '../services/api';
import { Pagination } from './common/Pagination';
import {
  formatCountdown,
  IMPORT_ENTITY_LABELS,
  RollbackConfirmModal,
  RollbackConflictModal,
  RollbackSummaryNote,
  useRollbackCountdown,
} from './ImportRollbackShared';

interface BatchRowCountdownProps {
  item: ImportBatchHistoryItem;
  onRollbackClick: (item: ImportBatchHistoryItem, liveRemaining: number) => void;
  isBusy: boolean;
}

const BatchHistoryRow: React.FC<BatchRowCountdownProps> = ({
  item,
  onRollbackClick,
  isBusy,
}) => {
  const liveRemaining = useRollbackCountdown(item.remaining_seconds, `${item.id}:${item.status}`);
  const isRolledBack = item.status === 'rolled_back';
  const isExpired = !isRolledBack && (liveRemaining <= 0 || Boolean(item.snapshots_purged_at));
  const canRollbackNow = item.can_rollback && !isRolledBack && !isExpired;

  const createdLabel = new Date(item.created_at).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
      <td className="py-3.5 px-4 align-top whitespace-nowrap">
        <div className="text-xs font-semibold text-slate-900 dark:text-white">{createdLabel}</div>
        <div className="text-[11px] text-slate-500 dark:text-slate-400">oleh {item.created_by}</div>
      </td>
      <td className="py-3.5 px-4 align-top">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
            {IMPORT_ENTITY_LABELS[item.entity]}
          </span>
          <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
            {item.mode}
          </span>
        </div>
        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[240px]" title={item.file_name || undefined}>
          <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{item.file_name || 'Tanpa nama file'}</span>
        </div>
      </td>
      <td className="py-3.5 px-4 align-top whitespace-nowrap text-xs">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-emerald-600 dark:text-emerald-400 font-bold">
            +{item.summary?.created_count ?? 0} baru
          </span>
          <span className="text-blue-600 dark:text-blue-400 font-bold">
            ~{item.summary?.updated_count ?? 0} update
          </span>
          {(item.summary?.skipped_count ?? 0) > 0 && (
            <span className="text-amber-600 dark:text-amber-400 font-medium">
              {item.summary.skipped_count} skip
            </span>
          )}
        </div>
        {isRolledBack && item.rollback_summary && (
          <RollbackSummaryNote summary={item.rollback_summary} />
        )}
      </td>
      <td className="py-3.5 px-4 align-top whitespace-nowrap">
        {isRolledBack ? (
          <div className="space-y-0.5">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Sudah Di-rollback
            </span>
            {item.rolled_back_by && (
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                oleh {item.rolled_back_by}
              </div>
            )}
          </div>
        ) : isExpired ? (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
            <Clock className="w-3.5 h-3.5" />
            Kedaluwarsa
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
            <Clock className="w-3.5 h-3.5" />
            <span className="font-mono">{formatCountdown(liveRemaining)}</span>
          </span>
        )}
      </td>
      <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
        {canRollbackNow ? (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onRollbackClick(item, liveRemaining)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-sm disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Rollback</span>
          </button>
        ) : (
          <span
            className="text-[11px] text-slate-400 dark:text-slate-500"
            title={item.cannot_rollback_reason || undefined}
          >
            {isRolledBack ? 'Selesai' : isExpired ? 'Batas lewat' : 'Tidak diizinkan'}
          </span>
        )}
      </td>
    </tr>
  );
};

interface ImportHistoryPanelProps {
  refreshKey?: number;
  onRollbackSuccess?: (entity: ImportEntityType) => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

export const ImportHistoryPanel: React.FC<ImportHistoryPanelProps> = ({
  refreshKey = 0,
  onRollbackSuccess,
  showToast,
}) => {
  const [entityFilter, setEntityFilter] = useState<'all' | ImportEntityType>('all');
  const [items, setItems] = useState<ImportBatchHistoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [loading, setLoading] = useState(false);

  const [selectedBatch, setSelectedBatch] = useState<ImportBatchHistoryItem | null>(null);
  const [selectedRemaining, setSelectedRemaining] = useState(0);
  const [isRollingBack, setIsRollingBack] = useState(false);
  const [conflictState, setConflictState] = useState<{
    open: boolean;
    message: string;
    conflicts: ImportRollbackConflictItem[];
  }>({ open: false, message: '', conflicts: [] });

  const loadHistory = useCallback(async () => {
    try {
      setLoading(true);
      const data = await api.getImportBatches({
        entity: entityFilter === 'all' ? undefined : entityFilter,
        page,
        limit: pageSize,
      });
      setItems(data.items);
      setTotal(data.total);
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat riwayat import.', 'error');
    } finally {
      setLoading(false);
    }
  }, [entityFilter, page, pageSize, showToast]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory, refreshKey]);

  const handleConfirmRollback = async () => {
    if (!selectedBatch) return;
    try {
      setIsRollingBack(true);
      const res = await api.rollbackImportBatch(selectedBatch.id);
      const s = res.rollback_summary;
      showToast(
        `Rollback berhasil: ${s.deleted_count} dihapus, ${s.restored_count} dipulihkan.`,
        'success'
      );
      setSelectedBatch(null);
      await loadHistory();
      onRollbackSuccess?.(res.entity);
    } catch (err: any) {
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        err.code === 'IMPORT_ROLLBACK_CONFLICT'
      ) {
        const details = err.details as { conflicts?: ImportRollbackConflictItem[] } | undefined;
        setSelectedBatch(null);
        setConflictState({
          open: true,
          message: err.message,
          conflicts: Array.isArray(details?.conflicts) ? details.conflicts : [],
        });
        return;
      }
      showToast(err?.message || 'Gagal melakukan rollback batch import.', 'error');
      setSelectedBatch(null);
      await loadHistory();
    } finally {
      setIsRollingBack(false);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
      {/* Toolbar */}
      <div className="p-4 sm:px-6 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-amber-500" />
          <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
            Riwayat Import Data
          </h3>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
            {total} batch
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={entityFilter}
            onChange={(e) => {
              setEntityFilter(e.target.value as 'all' | ImportEntityType);
              setPage(1);
            }}
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
          >
            <option value="all">Semua Entitas</option>
            <option value="products">Produk & Varian</option>
            <option value="suppliers">Supplier & Sales</option>
            <option value="categories">Kategori</option>
            <option value="brands">Merek</option>
          </select>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadHistory()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50/80 dark:bg-slate-800/60 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200/80 dark:border-slate-800">
              <th className="py-2.5 px-4 font-bold">Waktu & Pengunggah</th>
              <th className="py-2.5 px-4 font-bold">Entitas & File</th>
              <th className="py-2.5 px-4 font-bold">Ringkasan</th>
              <th className="py-2.5 px-4 font-bold">Status Rollback</th>
              <th className="py-2.5 px-4 font-bold text-right">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {loading && items.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                  Memuat riwayat import...
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                  Belum ada riwayat import data.
                </td>
              </tr>
            ) : (
              items.map((item) => (
                <BatchHistoryRow
                  key={item.id}
                  item={item}
                  isBusy={isRollingBack}
                  onRollbackClick={(batch, liveRemaining) => {
                    setSelectedBatch(batch);
                    setSelectedRemaining(liveRemaining);
                  }}
                />
              ))
            )}
          </tbody>
        </table>
      </div>

      {total > 0 && (
        <Pagination
          currentPage={page}
          totalItems={total}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
          pageSizeOptions={[10, 20, 50]}
        />
      )}

      <RollbackConfirmModal
        open={Boolean(selectedBatch)}
        entityLabel={selectedBatch ? IMPORT_ENTITY_LABELS[selectedBatch.entity] : ''}
        fileName={selectedBatch?.file_name}
        createdCount={selectedBatch?.summary?.created_count ?? 0}
        updatedCount={selectedBatch?.summary?.updated_count ?? 0}
        remainingSeconds={selectedRemaining}
        isSubmitting={isRollingBack}
        onCancel={() => setSelectedBatch(null)}
        onConfirm={() => void handleConfirmRollback()}
      />

      <RollbackConflictModal
        open={conflictState.open}
        message={conflictState.message}
        conflicts={conflictState.conflicts}
        onClose={() => setConflictState({ open: false, message: '', conflicts: [] })}
      />
    </div>
  );
};

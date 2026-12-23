import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  RotateCcw,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  ImportEntityType,
  ImportRollbackConflictItem,
  ImportRollbackSummary,
} from '../types';

export const IMPORT_ENTITY_LABELS: Record<ImportEntityType, string> = {
  products: 'Produk & Varian',
  suppliers: 'Supplier & Sales',
  categories: 'Kategori',
  brands: 'Merek',
};

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Counts down from a server-provided remaining_seconds value using monotonic
 * Date.now() elapsed time from when the payload was received (immune to client clock skew).
 */
export function useRollbackCountdown(
  initialRemainingSeconds: number | null | undefined,
  anchorKey?: string | number | null
): number {
  const [deadline, setDeadline] = useState<number>(() =>
    initialRemainingSeconds && initialRemainingSeconds > 0
      ? Date.now() + initialRemainingSeconds * 1000
      : 0
  );
  const [remaining, setRemaining] = useState<number>(() =>
    Math.max(0, Math.floor(initialRemainingSeconds ?? 0))
  );

  useEffect(() => {
    const secs = Math.max(0, Math.floor(initialRemainingSeconds ?? 0));
    setDeadline(secs > 0 ? Date.now() + secs * 1000 : 0);
    setRemaining(secs);
  }, [initialRemainingSeconds, anchorKey]);

  useEffect(() => {
    if (deadline <= 0) return;
    const tick = () => {
      const next = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemaining(next);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);

  return remaining;
}

interface RollbackConfirmModalProps {
  open: boolean;
  entityLabel: string;
  fileName?: string | null;
  createdCount: number;
  updatedCount: number;
  remainingSeconds: number;
  isSubmitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const RollbackConfirmModal: React.FC<RollbackConfirmModalProps> = ({
  open,
  entityLabel,
  fileName,
  createdCount,
  updatedCount,
  remainingSeconds,
  isSubmitting,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400">
              <RotateCcw className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Konfirmasi Rollback Import
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {entityLabel} {fileName ? `— ${fileName}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onCancel}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex items-start gap-2.5 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold">Tindakan ini mengembalikan database ke kondisi sebelum import.</p>
              <p>
                <strong>{createdCount}</strong> data baru akan dihapus permanen dan{' '}
                <strong>{updatedCount}</strong> data hasil pembaruan akan dikembalikan ke nilai semula.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700">
            <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              Sisa waktu rollback
            </span>
            <span className="font-mono font-bold text-slate-900 dark:text-white">
              {formatCountdown(remainingSeconds)}
            </span>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Master auto-created (kategori/merek/satuan) hanya dihapus jika tidak digunakan data lain. Jika ada data yang sudah dipakai transaksi atau diedit manual, seluruh rollback akan dibatalkan.
          </p>
        </div>

        <div className="px-5 py-3.5 bg-slate-50/70 dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onCancel}
            className="px-4 py-2 rounded-xl text-xs font-semibold border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            Batal
          </button>
          <button
            type="button"
            disabled={isSubmitting || remainingSeconds <= 0}
            onClick={onConfirm}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${isSubmitting ? 'animate-spin' : ''}`} />
            <span>{isSubmitting ? 'Memproses Rollback...' : 'Ya, Rollback Sekarang'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

interface RollbackConflictModalProps {
  open: boolean;
  message: string;
  conflicts: ImportRollbackConflictItem[];
  onClose: () => void;
}

export const RollbackConflictModal: React.FC<RollbackConflictModalProps> = ({
  open,
  message,
  conflicts,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800/70 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 bg-rose-50 dark:bg-rose-950/30 border-b border-rose-200 dark:border-rose-800/70 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-rose-800 dark:text-rose-200">
                Rollback Ditolak (Ditemukan Konflik)
              </h3>
              <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5">{message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
          {conflicts.map((c, idx) => (
            <div key={`${c.table}-${c.record_id}-${idx}`} className="px-5 py-3 flex items-start gap-3 text-xs">
              <span className="shrink-0 font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                {c.table}
              </span>
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-slate-900 dark:text-white">
                    {c.label || c.identifier || c.record_id}
                  </span>
                  {c.identifier && c.identifier !== c.label && (
                    <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                      [{c.identifier}]
                    </span>
                  )}
                </div>
                <p className="text-rose-600 dark:text-rose-400">{c.reason}</p>
              </div>
            </div>
          ))}
        </div>

        <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Tidak ada data yang diubah (all-or-nothing rollback).
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
};

export const RollbackSummaryNote: React.FC<{ summary: ImportRollbackSummary }> = ({ summary }) => (
  <div className="mt-2 space-y-1.5 text-[11px]">
    <div className="flex flex-wrap items-center gap-2 text-emerald-700 dark:text-emerald-300">
      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
      <span>
        <strong>{summary.deleted_count}</strong> dihapus, <strong>{summary.restored_count}</strong> dipulihkan
        {summary.deleted_auto_created_count > 0 && (
          <>, <strong>{summary.deleted_auto_created_count}</strong> master auto-created dibersihkan</>
        )}
        .
      </span>
    </div>
    {summary.kept_auto_created && summary.kept_auto_created.length > 0 && (
      <div className="px-2.5 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/50 text-amber-800 dark:text-amber-300">
        <strong>{summary.kept_auto_created.length}</strong> master auto-created dipertahankan:{' '}
        {summary.kept_auto_created.map((k) => `${k.label} (${k.reason})`).join('; ')}.
      </div>
    )}
  </div>
);

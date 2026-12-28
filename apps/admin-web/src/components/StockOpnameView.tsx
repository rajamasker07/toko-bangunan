import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import type {
  Category,
  OpnameApprovalConfig,
  StockOpnameDashboardSummary,
  StockOpnameScopeType,
  StockOpnameSessionDetail,
  StockOpnameSessionSummary,
  StockOpnameStatus,
} from '../types';
import { formatDate, formatRupiah, formatStock } from '../utils/format';

interface StockOpnameViewProps {
  categories: Category[];
  initialStatusFilter?: string;
  onRefreshGlobal?: () => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const STATUS_META: Record<
  StockOpnameStatus,
  { label: string; badgeClass: string }
> = {
  PENDING_APPROVAL: {
    label: 'Menunggu Approval',
    badgeClass:
      'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/60',
  },
  IN_PROGRESS: {
    label: 'Sedang Dihitung',
    badgeClass:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
  },
  COMPLETED: {
    label: 'Selesai & Commit',
    badgeClass:
      'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/60',
  },
  REJECTED: {
    label: 'Ditolak Permanen',
    badgeClass:
      'bg-slate-200 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
  CANCELLED: {
    label: 'Dibatalkan',
    badgeClass:
      'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800/70 dark:text-slate-400 dark:border-slate-700',
  },
};

const SCOPE_LABELS: Record<StockOpnameScopeType, string> = {
  CATEGORY: 'Per Kategori',
  ZONE: 'Per Zona / Rak',
  LOW_STOCK: 'Stok Kritis',
  CUSTOM: 'Pilihan Khusus',
  QUICK: 'Quick Opname',
};

const PAGE_LIMIT = 20;

function makeIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const StockOpnameView: React.FC<StockOpnameViewProps> = ({
  categories,
  initialStatusFilter = 'ALL',
  onRefreshGlobal,
  showToast,
}) => {
  const { can } = useAuth();
  const canAdjustStock = can('stock:adjust');
  const canViewBuyPrice = can('products:view_buy_price');

  const [summary, setSummary] = useState<StockOpnameDashboardSummary | null>(null);
  const [sessions, setSessions] = useState<StockOpnameSessionSummary[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>(initialStatusFilter);
  const [scopeFilter, setScopeFilter] = useState<string>('ALL');
  const [categoryId, setCategoryId] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [offset, setOffset] = useState<number>(0);

  // Sync external navigation filter (e.g. clicking dashboard approval banner)
  useEffect(() => {
    setStatusFilter(initialStatusFilter);
  }, [initialStatusFilter]);

  // Config Modal
  const [isConfigOpen, setIsConfigOpen] = useState<boolean>(false);
  const [configDraft, setConfigDraft] = useState<OpnameApprovalConfig>({
    abs_qty_threshold: 10,
    pct_threshold: 10,
    always_require_approval: false,
  });
  const [savingConfig, setSavingConfig] = useState<boolean>(false);

  // Detail & Review Modal
  const [selectedDetail, setSelectedDetail] = useState<StockOpnameSessionDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [isDetailOpen, setIsDetailOpen] = useState<boolean>(false);
  const [itemFilter, setItemFilter] = useState<'all' | 'variance' | 'approval' | 'conflict'>('all');
  const [itemSearch, setItemSearch] = useState<string>('');

  // Decision Form State inside Modal
  const [decisionMode, setDecisionMode] = useState<'approve' | 'reject' | 'cancel' | null>(null);
  const [reviewNotes, setReviewNotes] = useState<string>('');
  const [reopenOnReject, setReopenOnReject] = useState<boolean>(true);
  const [submittingDecision, setSubmittingDecision] = useState<boolean>(false);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [sumRes, listRes] = await Promise.all([
        api.getOpnameSummary(),
        api.getOpnameSessions({
          status: statusFilter,
          scopeType: scopeFilter,
          categoryId: categoryId || undefined,
          search: search.trim() || undefined,
          limit: PAGE_LIMIT,
          offset,
        }),
      ]);
      setSummary(sumRes);
      setSessions(listRes.items || []);
      setTotal(listRes.total || 0);
    } catch (err: any) {
      showToast(err.message || 'Gagal memuat data sesi stock opname', 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, scopeFilter, categoryId, search, offset, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    setOffset(0);
  }, [statusFilter, scopeFilter, categoryId, search]);

  const handleOpenConfig = () => {
    if (summary?.approval_config) {
      setConfigDraft({ ...summary.approval_config });
    }
    setIsConfigOpen(true);
  };

  const handleSaveConfig = async () => {
    try {
      setSavingConfig(true);
      const updated = await api.updateOpnameConfig({
        abs_qty_threshold: Math.max(0, Number(configDraft.abs_qty_threshold) || 0),
        pct_threshold: Math.max(0, Number(configDraft.pct_threshold) || 0),
        always_require_approval: Boolean(configDraft.always_require_approval),
      });
      setSummary((prev) => (prev ? { ...prev, approval_config: updated } : prev));
      setIsConfigOpen(false);
      showToast('Ambang batas approval stock opname berhasil diperbarui.', 'success');
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan pengaturan ambang batas approval', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleOpenDetail = async (id: string) => {
    setIsDetailOpen(true);
    setSelectedDetail(null);
    setDecisionMode(null);
    setReviewNotes('');
    setReopenOnReject(true);
    setItemFilter('all');
    setItemSearch('');
    setLoadingDetail(true);
    try {
      const detail = await api.getOpnameSessionById(id);
      setSelectedDetail(detail);
      // Jika sedang menunggu approval dan ada item berselisih, otomatis sorot item berselisih bila banyak item
      if (
        detail.status === 'PENDING_APPROVAL' &&
        (detail.items_with_variance ?? 0) > 0 &&
        detail.items.length > 15
      ) {
        setItemFilter('variance');
      }
    } catch (err: any) {
      showToast(err.message || 'Gagal memuat detail sesi stock opname', 'error');
      setIsDetailOpen(false);
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleExecuteDecision = async () => {
    if (!selectedDetail || !decisionMode) return;
    const trimmedNotes = reviewNotes.trim();

    if (decisionMode === 'reject' && !trimmedNotes) {
      showToast('Catatan alasan penolakan / revisi hitung ulang wajib diisi.', 'error');
      return;
    }
    if (decisionMode === 'cancel' && !trimmedNotes) {
      showToast('Alasan pembatalan sesi opname wajib diisi.', 'error');
      return;
    }

    try {
      setSubmittingDecision(true);
      let updated: StockOpnameSessionDetail;
      if (decisionMode === 'approve') {
        const idemKey = makeIdempotencyKey(`web-opn-approve-${selectedDetail.id}`);
        updated = await api.approveOpnameSession(
          selectedDetail.id,
          { review_notes: trimmedNotes || undefined },
          idemKey
        );
        showToast(
          `Sesi ${updated.session_code} disetujui dan seluruh perubahan stok berhasil dicommit.`,
          'success'
        );
      } else if (decisionMode === 'reject') {
        updated = await api.rejectOpnameSession(selectedDetail.id, {
          review_notes: trimmedNotes,
          reopen: reopenOnReject,
        });
        showToast(
          reopenOnReject
            ? `Sesi ${updated.session_code} dikembalikan ke staf gudang untuk hitung ulang.`
            : `Sesi ${updated.session_code} ditolak secara permanen tanpa mengubah stok.`,
          'info'
        );
      } else {
        updated = await api.cancelOpnameSession(selectedDetail.id, {
          cancel_reason: trimmedNotes,
        });
        showToast(`Sesi ${updated.session_code} berhasil dibatalkan.`, 'info');
      }

      setSelectedDetail(updated);
      setDecisionMode(null);
      setReviewNotes('');
      await loadData();
      onRefreshGlobal?.();
    } catch (err: any) {
      showToast(err.message || 'Gagal memproses keputusan sesi stock opname', 'error');
    } finally {
      setSubmittingDecision(false);
    }
  };

  const filteredModalItems = useMemo(() => {
    if (!selectedDetail) return [];
    const q = itemSearch.trim().toLowerCase();
    return selectedDetail.items.filter((it) => {
      if (itemFilter === 'variance' && (it.variance_qty === null || it.variance_qty === 0)) {
        return false;
      }
      if (itemFilter === 'approval' && !it.requires_approval) {
        return false;
      }
      if (itemFilter === 'conflict' && it.commit_status !== 'CONFLICT') {
        return false;
      }
      if (!q) return true;
      return (
        it.product_name.toLowerCase().includes(q) ||
        it.variant_name.toLowerCase().includes(q) ||
        (it.variant_sku || '').toLowerCase().includes(q) ||
        (it.location_note || '').toLowerCase().includes(q)
      );
    });
  }, [selectedDetail, itemFilter, itemSearch]);

  const conflictItemCount = useMemo(() => {
    if (!selectedDetail) return 0;
    return selectedDetail.items.filter((it) => it.commit_status === 'CONFLICT').length;
  }, [selectedDetail]);

  const liveMovedCount = useMemo(() => {
    if (!selectedDetail || selectedDetail.is_blind_masked) return 0;
    return selectedDetail.items.filter(
      (it) =>
        it.counted_qty_base !== null &&
        it.live_current_stock !== null &&
        it.system_stock_snapshot !== null &&
        Math.abs(it.live_current_stock - it.system_stock_snapshot) > 0.001
    ).length;
  }, [selectedDetail]);

  const currentPage = Math.floor(offset / PAGE_LIMIT) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  const showFinancialsInModal =
    Boolean(selectedDetail) &&
    canViewBuyPrice &&
    !selectedDetail?.is_blind_masked &&
    selectedDetail?.estimated_net_variance_buy_value !== null;

  const hasReservedViolation =
    Boolean(selectedDetail) && (selectedDetail?.items_below_reserved ?? 0) > 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <ClipboardCheck className="w-6 h-6" />
            </span>
            Stock Opname & Approval Selisih
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Tinjau sesi hitung fisik dari staf gudang, evaluasi dampak selisih stok & modal, lalu setujui atau minta hitung ulang.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          {summary?.can_approve && (
            <button
              type="button"
              onClick={handleOpenConfig}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-amber-300 dark:border-amber-700/80 bg-amber-50 dark:bg-amber-950/40 text-xs font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/70 transition-all"
            >
              <Settings2 className="w-4 h-4" />
              Ambang Approval (
              {summary.approval_config.always_require_approval
                ? 'Selalu Wajib'
                : `>= ${summary.approval_config.abs_qty_threshold} unit / ${summary.approval_config.pct_threshold}%`}
              )
            </button>
          )}
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-xs"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-500' : ''}`} />
            Muat Ulang
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <button
            type="button"
            onClick={() => setStatusFilter('PENDING_APPROVAL')}
            className={`text-left p-4 rounded-2xl border transition-all hover:shadow-md ${
              summary.pending_approval_count > 0
                ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800/80'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
            }`}
          >
            <div
              className={`flex items-center justify-between ${
                summary.pending_approval_count > 0
                  ? 'text-rose-700 dark:text-rose-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <span className="text-xs font-bold uppercase tracking-wider">Menunggu Approval</span>
              <ShieldAlert className="w-4 h-4" />
            </div>
            <p
              className={`text-2xl font-extrabold mt-1 ${
                summary.pending_approval_count > 0
                  ? 'text-rose-800 dark:text-rose-300'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {summary.pending_approval_count}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {summary.can_approve ? 'Klik untuk tinjau & setujui' : 'Menunggu Admin/Owner'}
            </p>
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('IN_PROGRESS')}
            className="text-left p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 hover:shadow-md transition-all"
          >
            <div className="flex items-center justify-between text-amber-700 dark:text-amber-400">
              <span className="text-xs font-bold uppercase tracking-wider">Sedang Dihitung</span>
              <Clock className="w-4 h-4" />
            </div>
            <p className="text-2xl font-extrabold text-amber-800 dark:text-amber-300 mt-1">
              {summary.in_progress_count}
            </p>
            <p className="text-[11px] text-amber-700/80 dark:text-amber-400/80 mt-0.5">
              Aktif di perangkat gudang
            </p>
          </button>

          <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
              <span className="text-xs font-bold uppercase tracking-wider">Item Flagged</span>
              <AlertTriangle className="w-4 h-4 text-amber-500" />
            </div>
            <p className="text-2xl font-extrabold text-slate-900 dark:text-white mt-1">
              {summary.flagged_items_pending_count}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Melewati ambang pada sesi pending
            </p>
          </div>

          <button
            type="button"
            onClick={() => setStatusFilter('COMPLETED')}
            className="text-left p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 hover:shadow-md transition-all"
          >
            <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
              <span className="text-xs font-bold uppercase tracking-wider">Selesai Hari Ini</span>
              <CheckCircle2 className="w-4 h-4" />
            </div>
            <p className="text-2xl font-extrabold text-emerald-800 dark:text-emerald-300 mt-1">
              {summary.completed_today_count}
            </p>
            <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80 mt-0.5">
              Telah dicommit ke stok
            </p>
          </button>
        </div>
      )}

      {/* Filter Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="relative md:col-span-5">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari kode OPN, judul sesi, zona, atau nama petugas..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <select
            value={scopeFilter}
            onChange={(e) => setScopeFilter(e.target.value)}
            className="md:col-span-3 px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white"
          >
            <option value="ALL">Semua Cakupan</option>
            <option value="CATEGORY">Per Kategori</option>
            <option value="ZONE">Per Zona / Rak</option>
            <option value="LOW_STOCK">Stok Kritis</option>
            <option value="CUSTOM">Pilihan Khusus</option>
            <option value="QUICK">Quick Opname</option>
          </select>

          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="md:col-span-4 px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white"
          >
            <option value="">Semua Kategori</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          {(
            [
              { id: 'ALL', label: 'Semua Status' },
              { id: 'PENDING_APPROVAL', label: 'Menunggu Approval' },
              { id: 'IN_PROGRESS', label: 'Sedang Dihitung' },
              { id: 'COMPLETED', label: 'Selesai & Commit' },
              { id: 'REJECTED', label: 'Ditolak Permanen' },
              { id: 'CANCELLED', label: 'Dibatalkan' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setStatusFilter(opt.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                statusFilter === opt.id
                  ? opt.id === 'PENDING_APPROVAL'
                    ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                    : 'bg-amber-500 text-white border-amber-500 shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        {loading && sessions.length === 0 ? (
          <div className="flex items-center justify-center py-16 text-slate-500">
            <Loader2 className="w-6 h-6 animate-spin mr-2 text-amber-500" />
            Memuat daftar sesi stock opname...
          </div>
        ) : sessions.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <ClipboardCheck className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto" />
            <h3 className="text-base font-bold text-slate-800 dark:text-slate-200">
              Tidak ada sesi stock opname pada filter ini
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sesi hitung fisik (Cycle Count) dari aplikasi Mobile akan muncul otomatis di sini untuk ditinjau.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-3 px-4">Kode & Sesi</th>
                    <th className="py-3 px-3">Cakupan</th>
                    <th className="py-3 px-3">Progres Hitung</th>
                    <th className="py-3 px-3">Selisih & Ambang</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {sessions.map((sess) => {
                    const meta = STATUS_META[sess.status] || STATUS_META.IN_PROGRESS;
                    const progressPct =
                      sess.total_items > 0
                        ? Math.round((sess.counted_items / sess.total_items) * 100)
                        : 0;
                    const isPending = sess.status === 'PENDING_APPROVAL';

                    return (
                      <tr
                        key={sess.id}
                        onClick={() => handleOpenDetail(sess.id)}
                        className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 cursor-pointer transition-colors ${
                          isPending ? 'bg-rose-50/30 dark:bg-rose-950/10' : ''
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono font-bold text-slate-900 dark:text-white">
                              {sess.session_code}
                            </span>
                            {sess.scope_type === 'QUICK' && (
                              <span
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-100 text-sky-700 border border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/60"
                                title="Sesi Quick Opname 1 item dari gudang"
                              >
                                Quick Opname
                              </span>
                            )}
                            {sess.is_blind_count && (
                              <span
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                                title="Mode Blind Count: stok sistem disembunyikan saat hitung"
                              >
                                <EyeOff className="w-2.5 h-2.5" />
                                Blind
                              </span>
                            )}
                          </div>
                          <div className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5">
                            {sess.title}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            Dibuat {formatDate(sess.created_at)} • {sess.created_by_name}
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <div className="font-semibold text-slate-700 dark:text-slate-300">
                            {SCOPE_LABELS[sess.scope_type] || sess.scope_type}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {sess.category_name || sess.zone_name || '-'}
                          </div>
                        </td>

                        <td className="py-3 px-3 min-w-[140px]">
                          <div className="flex items-center justify-between text-[11px] mb-1">
                            <span className="font-bold text-slate-700 dark:text-slate-200">
                              {sess.counted_items} / {sess.total_items} item
                            </span>
                            <span className="font-mono text-slate-400">{progressPct}%</span>
                          </div>
                          <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                            <div
                              className="h-full bg-amber-500 rounded-full"
                              style={{ width: `${progressPct}%` }}
                            />
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          {sess.is_blind_masked ? (
                            <span className="text-[11px] italic text-slate-400">
                              Tertutup (Blind Count)
                            </span>
                          ) : (
                            <div className="space-y-0.5">
                              <div className="font-bold text-slate-800 dark:text-slate-200">
                                {sess.items_with_variance ?? 0} item berselisih
                              </div>
                              {(sess.items_requiring_approval ?? 0) > 0 && (
                                <div className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                                  {sess.items_requiring_approval} melewati ambang
                                </div>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3">
                          <span
                            className={`inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                          {sess.reviewed_by_name && (
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              Review: {sess.reviewed_by_name}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenDetail(sess.id);
                            }}
                            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg font-bold text-[11px] transition-all ${
                              isPending && summary?.can_approve
                                ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-xs'
                                : 'bg-slate-100 dark:bg-slate-800 hover:bg-amber-100 dark:hover:bg-amber-950/60 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            <Eye className="w-3.5 h-3.5" />
                            {isPending && summary?.can_approve ? 'Tinjau & Putuskan' : 'Detail'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>
                Menampilkan {offset + 1}–{Math.min(offset + PAGE_LIMIT, total)} dari{' '}
                <strong>{total}</strong> sesi
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={offset === 0}
                  onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Sebelumnya
                </button>
                <span className="font-semibold">
                  Hal {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={offset + PAGE_LIMIT >= total}
                  onClick={() => setOffset((prev) => prev + PAGE_LIMIT)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                >
                  Berikutnya
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* ================================================================= */}
      {/* MODAL PENGATURAN AMBANG BATAS APPROVAL                            */}
      {/* ================================================================= */}
      {isConfigOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !savingConfig && setIsConfigOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <Settings2 className="w-4 h-4 text-amber-500" />
                Ambang Batas Approval Opname
              </h3>
              <button
                type="button"
                onClick={() => !savingConfig && setIsConfigOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs">
              <p className="text-slate-500 dark:text-slate-400">
                Saat staf gudang men-submit hasil hitung fisik, sesi akan ditahan ke antrean{' '}
                <strong>PENDING_APPROVAL</strong> apabila selisih melewati ambang batas berikut:
              </p>

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={configDraft.always_require_approval}
                  onChange={(e) =>
                    setConfigDraft((prev) => ({
                      ...prev,
                      always_require_approval: e.target.checked,
                    }))
                  }
                  className="mt-0.5 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <div>
                  <div className="font-bold text-slate-900 dark:text-white">
                    Selalu Wajib Approval Admin/Owner
                  </div>
                  <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                    Setiap sesi yang disubmit staf gudang wajib disetujui walau selisih kecil.
                  </div>
                </div>
              </label>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Selisih Minimal (Unit Dasar)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="1"
                    disabled={configDraft.always_require_approval}
                    value={configDraft.abs_qty_threshold}
                    onChange={(e) =>
                      setConfigDraft((prev) => ({
                        ...prev,
                        abs_qty_threshold: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Selisih Persentase (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="1"
                    disabled={configDraft.always_require_approval}
                    value={configDraft.pct_threshold}
                    onChange={(e) =>
                      setConfigDraft((prev) => ({
                        ...prev,
                        pct_threshold: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white disabled:opacity-50"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={() => setIsConfigOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-bold text-slate-700 dark:text-slate-200"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={handleSaveConfig}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold disabled:opacity-50"
                >
                  {savingConfig && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Simpan Pengaturan
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL DETAIL & APPROVAL STOCK OPNAME                              */}
      {/* ================================================================= */}
      {isDetailOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !submittingDecision && setIsDetailOpen(false)}
        >
          <div
            className="w-full max-w-5xl bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white font-mono">
                    {selectedDetail ? selectedDetail.session_code : 'Detail Sesi Stock Opname'}
                  </h3>
                  {selectedDetail && (
                    <span
                      className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                        STATUS_META[selectedDetail.status]?.badgeClass || ''
                      }`}
                    >
                      {STATUS_META[selectedDetail.status]?.label || selectedDetail.status}
                    </span>
                  )}
                  {selectedDetail?.scope_type === 'QUICK' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-700 border border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/60">
                      Quick Opname
                    </span>
                  )}
                  {selectedDetail?.is_blind_count && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      <EyeOff className="w-3 h-3" />
                      Blind Count
                    </span>
                  )}
                </div>
                {selectedDetail && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    <strong>{selectedDetail.title}</strong> • Dibuat oleh{' '}
                    {selectedDetail.created_by_name} ({formatDate(selectedDetail.created_at)})
                    {selectedDetail.submitted_by_name
                      ? ` • Disubmit oleh ${selectedDetail.submitted_by_name}`
                      : ''}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => !submittingDecision && setIsDetailOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
              {loadingDetail || !selectedDetail ? (
                <div className="flex items-center justify-center py-14 text-slate-500">
                  <Loader2 className="w-6 h-6 animate-spin mr-2 text-amber-500" />
                  Memuat rincian item sesi stock opname...
                </div>
              ) : (
                <>
                  {/* Summary Strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                      <div className="text-[10px] uppercase font-bold text-slate-400">
                        Item Dihitung
                      </div>
                      <div className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
                        {selectedDetail.counted_items} / {selectedDetail.total_items}
                      </div>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                      <div className="text-[10px] uppercase font-bold text-slate-400">
                        Item Berselisih
                      </div>
                      <div className="text-lg font-extrabold text-amber-600 dark:text-amber-400 mt-0.5">
                        {selectedDetail.is_blind_masked
                          ? 'Tertutup'
                          : selectedDetail.items_with_variance ?? 0}
                      </div>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                      <div className="text-[10px] uppercase font-bold text-slate-400">
                        Melewati Ambang
                      </div>
                      <div className="text-lg font-extrabold text-rose-600 dark:text-rose-400 mt-0.5">
                        {selectedDetail.is_blind_masked
                          ? 'Tertutup'
                          : selectedDetail.items_requiring_approval ?? 0}
                      </div>
                    </div>

                    {showFinancialsInModal ? (
                      <div className="p-3 rounded-xl bg-slate-900 dark:bg-slate-800 text-white border border-slate-800 dark:border-slate-700">
                        <div className="text-[10px] uppercase font-bold text-slate-400">
                          Est. Dampak Modal Selisih
                        </div>
                        <div
                          className={`text-base font-extrabold mt-0.5 truncate ${
                            (selectedDetail.estimated_net_variance_buy_value ?? 0) < 0
                              ? 'text-rose-400'
                              : (selectedDetail.estimated_net_variance_buy_value ?? 0) > 0
                                ? 'text-emerald-400'
                                : 'text-white'
                          }`}
                        >
                          {(selectedDetail.estimated_net_variance_buy_value ?? 0) > 0 ? '+' : ''}
                          {formatRupiah(selectedDetail.estimated_net_variance_buy_value ?? 0)}
                        </div>
                      </div>
                    ) : (
                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                        <div className="text-[10px] uppercase font-bold text-slate-400">
                          Total Selisih Absolut
                        </div>
                        <div className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
                          {selectedDetail.is_blind_masked
                            ? 'Tertutup'
                            : formatStock(selectedDetail.total_variance_abs ?? 0)}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Notes & Audit Banners */}
                  {(selectedDetail.submit_notes ||
                    selectedDetail.review_notes ||
                    selectedDetail.cancel_reason) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      {selectedDetail.submit_notes && (
                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                          <strong className="text-slate-700 dark:text-slate-200">
                            Catatan Submit ({selectedDetail.submitted_by_name}):
                          </strong>{' '}
                          <span className="text-slate-600 dark:text-slate-300">
                            {selectedDetail.submit_notes}
                          </span>
                        </div>
                      )}
                      {selectedDetail.review_notes && (
                        <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/50">
                          <strong className="text-indigo-900 dark:text-indigo-200">
                            Catatan Review ({selectedDetail.reviewed_by_name}):
                          </strong>{' '}
                          <span className="text-indigo-800 dark:text-indigo-300">
                            {selectedDetail.review_notes}
                          </span>
                        </div>
                      )}
                      {selectedDetail.cancel_reason && (
                        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50">
                          <strong className="text-rose-900 dark:text-rose-200">
                            Alasan Pembatalan:
                          </strong>{' '}
                          <span className="text-rose-800 dark:text-rose-300">
                            {selectedDetail.cancel_reason}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Critical Approver Warnings */}
                  {selectedDetail.status === 'PENDING_APPROVAL' && hasReservedViolation && (
                    <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border-2 border-rose-300 dark:border-rose-800 flex items-start gap-2.5 text-xs text-rose-900 dark:text-rose-200">
                      <AlertOctagon className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-extrabold">
                          Tidak Dapat Disetujui: {selectedDetail.items_below_reserved} item lebih rendah dari stok titipan (reservasi) aktif!
                        </div>
                        <p className="mt-0.5 text-rose-800/90 dark:text-rose-300/90">
                          Selesaikan/lepaskan reservasi pelanggan terlebih dahulu atau gunakan tombol{' '}
                          <strong>Tolak & Minta Hitung Ulang</strong> agar staf gudang mengecek ulang fisik barang titipan.
                        </p>
                      </div>
                    </div>
                  )}

                  {selectedDetail.status === 'PENDING_APPROVAL' && liveMovedCount > 0 && (
                    <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/70 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
                      <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-bold">
                          Perhatian: Stok live pada {liveMovedCount} varian telah berubah sejak snapshot opname dimulai.
                        </div>
                        <p className="mt-0.5 text-amber-800/90 dark:text-amber-300/90">
                          Menyetujui sesi ini akan menetapkan stok fisik sistem menjadi angka{' '}
                          <strong>Hitung Fisik</strong>. Jika ada transaksi masuk/keluar baru setelah penghitungan, sebaiknya pilih{' '}
                          <strong>Kembalikan untuk Hitung Ulang</strong>.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Item Filter Controls */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {(
                        [
                          { id: 'all', label: `Semua (${selectedDetail.items.length})` },
                          {
                            id: 'variance',
                            label: `Berselisih (${selectedDetail.items_with_variance ?? 0})`,
                          },
                          {
                            id: 'approval',
                            label: `Wajib Approval (${selectedDetail.items_requiring_approval ?? 0})`,
                          },
                          ...(conflictItemCount > 0
                            ? [{ id: 'conflict' as const, label: `Konflik (${conflictItemCount})` }]
                            : []),
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          disabled={selectedDetail.is_blind_masked && tab.id !== 'all'}
                          onClick={() => setItemFilter(tab.id)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all disabled:opacity-40 ${
                            itemFilter === tab.id
                              ? 'bg-slate-900 text-white border-slate-900 dark:bg-amber-600 dark:border-amber-600'
                              : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="relative w-full sm:w-64">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={itemSearch}
                        onChange={(e) => setItemSearch(e.target.value)}
                        placeholder="Filter item / SKU / rak..."
                        className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>

                  {/* Items Comparison Table */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-800/70 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                          <th className="py-2.5 px-3">Produk & Varian</th>
                          <th className="py-2.5 px-3 text-right">Snapshot Sistem</th>
                          <th className="py-2.5 px-3 text-right">Hitung Fisik</th>
                          <th className="py-2.5 px-3 text-right">Selisih</th>
                          <th className="py-2.5 px-3">Auto-Rebase Delta</th>
                          {showFinancialsInModal && (
                            <th className="py-2.5 px-3 text-right">Dampak Modal</th>
                          )}
                          <th className="py-2.5 px-3">Status / Catatan</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {filteredModalItems.length === 0 ? (
                          <tr>
                            <td
                              colSpan={showFinancialsInModal ? 7 : 6}
                              className="py-8 text-center text-slate-400"
                            >
                              Tidak ada item pada filter ini.
                            </td>
                          </tr>
                        ) : (
                          filteredModalItems.map((it) => {
                            const hasLiveDrift =
                              !selectedDetail.is_blind_masked &&
                              it.live_current_stock !== null &&
                              it.system_stock_snapshot !== null &&
                              Math.abs(it.live_current_stock - it.system_stock_snapshot) > 0.001;
                            const varQty = it.variance_qty;
                            const isConflict = it.commit_status === 'CONFLICT';
                            const stockAtCount = it.stock_at_count ?? it.system_stock_snapshot;
                            const drift = it.live_drift_since_count;
                            const rebasedStock = it.rebased_new_stock;
                            return (
                              <tr
                                key={it.id}
                                className={
                                  isConflict || it.below_live_reserved
                                    ? 'bg-rose-50/80 dark:bg-rose-950/30'
                                    : it.requires_approval
                                      ? 'bg-amber-50/50 dark:bg-amber-950/15'
                                      : ''
                                }
                              >
                                <td className="py-2.5 px-3">
                                  <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5 flex-wrap">
                                    <span>{it.product_name}</span>
                                    {it.was_unverified_at_count && (
                                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border border-amber-300/70 dark:border-amber-800 text-[10px] font-bold">
                                        Opname Pertama (Belum Opname)
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {it.variant_name} • {it.variant_sku}
                                  </div>
                                  {it.location_note && (
                                    <div className="text-[10px] text-indigo-600 dark:text-indigo-400 font-semibold">
                                      Rak: {it.location_note}
                                    </div>
                                  )}
                                </td>

                                <td className="py-2.5 px-3 text-right font-mono">
                                  {selectedDetail.is_blind_masked ? (
                                    <span className="text-slate-400 italic">Tertutup</span>
                                  ) : (
                                    <>
                                      <div className="font-semibold text-slate-800 dark:text-slate-200">
                                        {formatStock(it.system_stock_snapshot)} {it.base_unit}
                                      </div>
                                      {hasLiveDrift && (
                                        <div className="text-[10px] font-bold text-amber-600 dark:text-amber-400">
                                          Live: {formatStock(it.live_current_stock)}
                                        </div>
                                      )}
                                      {(it.live_reserved_stock ?? 0) > 0 && (
                                        <div className="text-[10px] text-purple-600 dark:text-purple-400">
                                          Titip: {formatStock(it.live_reserved_stock)}
                                        </div>
                                      )}
                                    </>
                                  )}
                                </td>

                                <td className="py-2.5 px-3 text-right font-mono">
                                  {it.counted_qty_base === null ? (
                                    <span className="text-slate-400 italic">Belum dihitung</span>
                                  ) : (
                                    <>
                                      <div className="font-extrabold text-slate-900 dark:text-white">
                                        {formatStock(it.counted_qty_base)} {it.base_unit}
                                      </div>
                                      {it.count_breakdown && it.count_breakdown.length > 0 && (
                                        <div className="text-[10px] text-slate-400">
                                          {it.count_breakdown
                                            .map((b) => `${b.qty_unit} ${b.unit_name}`)
                                            .join(' + ')}
                                        </div>
                                      )}
                                    </>
                                  )}
                                </td>

                                <td className="py-2.5 px-3 text-right font-mono">
                                  {selectedDetail.is_blind_masked || varQty === null ? (
                                    <span className="text-slate-400">-</span>
                                  ) : varQty === 0 ? (
                                    <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                                      0 (Cocok)
                                    </span>
                                  ) : (
                                    <div>
                                      <span
                                        className={`font-extrabold ${
                                          varQty < 0
                                            ? 'text-rose-600 dark:text-rose-400'
                                            : 'text-emerald-600 dark:text-emerald-400'
                                        }`}
                                      >
                                        {varQty > 0 ? '+' : ''}
                                        {formatStock(varQty)} {it.base_unit}
                                      </span>
                                      {it.variance_pct !== null && (
                                        <div className="text-[10px] text-slate-500">
                                          ({it.variance_pct > 0 ? '+' : ''}
                                          {it.variance_pct}%)
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </td>

                                <td className="py-2.5 px-3 font-mono text-[10px] whitespace-nowrap">
                                  {selectedDetail.is_blind_masked || it.counted_qty_base === null ? (
                                    <span className="text-slate-400">-</span>
                                  ) : (
                                    <div className="space-y-0.5 text-slate-600 dark:text-slate-300">
                                      <div>
                                        Saat hitung: <strong>{formatStock(stockAtCount)}</strong> &rarr; Fisik:{' '}
                                        <strong>{formatStock(it.counted_qty_base)}</strong>
                                      </div>
                                      <div>
                                        Mutasi berjalan:{' '}
                                        <strong
                                          className={
                                            drift === null || drift === undefined || drift === 0
                                              ? 'text-slate-500'
                                              : drift > 0
                                                ? 'text-emerald-600 dark:text-emerald-400'
                                                : 'text-rose-600 dark:text-rose-400'
                                          }
                                        >
                                          {drift === null || drift === undefined
                                            ? '0'
                                            : `${drift > 0 ? '+' : ''}${formatStock(drift)}`}
                                        </strong>
                                      </div>
                                      <div className={isConflict ? 'text-rose-600 dark:text-rose-400 font-bold' : 'text-sky-700 dark:text-sky-300 font-bold'}>
                                        Rebased:{' '}
                                        {rebasedStock !== null && rebasedStock !== undefined
                                          ? `${formatStock(rebasedStock)} ${it.base_unit}`
                                          : '-'}
                                      </div>
                                    </div>
                                  )}
                                </td>

                                {showFinancialsInModal && (
                                  <td className="py-2.5 px-3 text-right font-mono font-bold">
                                    {it.estimated_variance_buy_value === null ? (
                                      <span className="text-slate-400">-</span>
                                    ) : (
                                      <span
                                        className={
                                          it.estimated_variance_buy_value < 0
                                            ? 'text-rose-600 dark:text-rose-400'
                                            : it.estimated_variance_buy_value > 0
                                              ? 'text-emerald-600 dark:text-emerald-400'
                                              : 'text-slate-400'
                                        }
                                      >
                                        {it.estimated_variance_buy_value > 0 ? '+' : ''}
                                        {formatRupiah(it.estimated_variance_buy_value)}
                                      </span>
                                    )}
                                  </td>
                                )}

                                <td className="py-2.5 px-3 text-[11px] space-y-0.5">
                                  {isConflict && (
                                    <div className="space-y-0.5">
                                      <span className="inline-block px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                                        CONFLICT
                                      </span>
                                      {it.commit_conflict_reason && (
                                        <div className="text-[10px] text-rose-700 dark:text-rose-300 font-semibold">
                                          {it.commit_conflict_reason}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                  {it.below_live_reserved && !isConflict && (
                                    <span className="inline-block px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                                      &lt; Stok Titipan
                                    </span>
                                  )}
                                  {it.requires_approval && !it.below_live_reserved && (
                                    <span className="inline-block px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 text-[10px] font-bold">
                                      Lewat Ambang
                                    </span>
                                  )}
                                  {it.committed_new_stock !== null && (
                                    <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
                                      Commit: {formatStock(it.committed_previous_stock)} &rarr;{' '}
                                      {formatStock(it.committed_new_stock)}
                                    </div>
                                  )}
                                  {it.notes && (
                                    <div className="text-slate-500 dark:text-slate-400 italic">
                                      {it.notes}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Inline Decision Box (Approve / Reject / Cancel) */}
                  {decisionMode && (
                    <div
                      className={`p-4 rounded-xl border-2 space-y-3 ${
                        decisionMode === 'approve'
                          ? 'border-emerald-400 dark:border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/25'
                          : 'border-rose-400 dark:border-rose-600 bg-rose-50/70 dark:bg-rose-950/25'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">
                          {decisionMode === 'approve'
                            ? 'Konfirmasi Persetujuan & Commit Penyesuaian Stok'
                            : decisionMode === 'reject'
                              ? 'Tolak Sesi / Minta Hitung Ulang'
                              : 'Konfirmasi Pembatalan Sesi Opname'}
                        </h4>
                        <button
                          type="button"
                          onClick={() => {
                            setDecisionMode(null);
                            setReviewNotes('');
                          }}
                          className="text-xs text-slate-500 hover:text-slate-800"
                        >
                          Batal
                        </button>
                      </div>

                      {decisionMode === 'reject' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                          <label
                            className={`flex items-start gap-2 p-2.5 rounded-xl border cursor-pointer ${
                              reopenOnReject
                                ? 'bg-white dark:bg-slate-900 border-amber-500 ring-1 ring-amber-500'
                                : 'bg-white/60 dark:bg-slate-900/50 border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            <input
                              type="radio"
                              name="reject_mode"
                              checked={reopenOnReject}
                              onChange={() => setReopenOnReject(true)}
                              className="mt-0.5 text-amber-600"
                            />
                            <div>
                              <div className="font-bold text-slate-900 dark:text-white">
                                Kembalikan untuk Hitung Ulang (Disarankan)
                              </div>
                              <div className="text-[11px] text-slate-500">
                                Status kembali ke IN_PROGRESS agar staf gudang merevisi hasil hitung.
                              </div>
                            </div>
                          </label>
                          <label
                            className={`flex items-start gap-2 p-2.5 rounded-xl border cursor-pointer ${
                              !reopenOnReject
                                ? 'bg-white dark:bg-slate-900 border-rose-500 ring-1 ring-rose-500'
                                : 'bg-white/60 dark:bg-slate-900/50 border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            <input
                              type="radio"
                              name="reject_mode"
                              checked={!reopenOnReject}
                              onChange={() => setReopenOnReject(false)}
                              className="mt-0.5 text-rose-600"
                            />
                            <div>
                              <div className="font-bold text-slate-900 dark:text-white">
                                Tolak Permanen Tanpa Ubah Stok
                              </div>
                              <div className="text-[11px] text-slate-500">
                                Sesi ditutup sebagai REJECTED dan tidak ada stok yang berubah.
                              </div>
                            </div>
                          </label>
                        </div>
                      )}

                      <textarea
                        rows={2}
                        value={reviewNotes}
                        onChange={(e) => setReviewNotes(e.target.value)}
                        placeholder={
                          decisionMode === 'approve'
                            ? 'Catatan approval (opsional), misal: Sudah dicek fisik di gudang belakang.'
                            : decisionMode === 'reject'
                              ? 'Wajib isi alasan penolakan / instruksi hitung ulang untuk staf gudang...'
                              : 'Wajib isi alasan pembatalan sesi opname...'
                        }
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />

                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={submittingDecision}
                          onClick={() => {
                            setDecisionMode(null);
                            setReviewNotes('');
                          }}
                          className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
                        >
                          Batal
                        </button>
                        <button
                          type="button"
                          disabled={
                            submittingDecision ||
                            (decisionMode !== 'approve' && !reviewNotes.trim())
                          }
                          onClick={handleExecuteDecision}
                          className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-bold text-white disabled:opacity-50 ${
                            decisionMode === 'approve'
                              ? 'bg-emerald-600 hover:bg-emerald-700'
                              : decisionMode === 'reject' && reopenOnReject
                                ? 'bg-amber-600 hover:bg-amber-700'
                                : 'bg-rose-600 hover:bg-rose-700'
                          }`}
                        >
                          {submittingDecision && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {decisionMode === 'approve'
                            ? 'Ya, Setujui & Commit Stok'
                            : decisionMode === 'reject'
                              ? reopenOnReject
                                ? 'Kembalikan ke Gudang'
                                : 'Tolak Permanen'
                              : 'Ya, Batalkan Sesi'}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Footer */}
            {selectedDetail && (
              <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex flex-wrap items-center gap-2">
                  {selectedDetail.status === 'PENDING_APPROVAL' &&
                    selectedDetail.can_approve &&
                    !decisionMode && (
                      <>
                        <button
                          type="button"
                          disabled={hasReservedViolation}
                          onClick={() => {
                            setDecisionMode('approve');
                            setReviewNotes('');
                          }}
                          title={
                            hasReservedViolation
                              ? 'Tidak dapat disetujui karena ada item < stok titipan aktif'
                              : 'Setujui sesi dan commit penyesuaian stok ke sistem'
                          }
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <ShieldCheck className="w-4 h-4" />
                          Setujui & Commit Stok
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setDecisionMode('reject');
                            setReopenOnReject(true);
                            setReviewNotes('');
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-xs"
                        >
                          <RotateCcw className="w-4 h-4" />
                          Tolak / Hitung Ulang
                        </button>
                      </>
                    )}

                  {!decisionMode &&
                    ((selectedDetail.status === 'IN_PROGRESS' && canAdjustStock) ||
                      (selectedDetail.status === 'PENDING_APPROVAL' &&
                        selectedDetail.can_approve)) && (
                      <button
                        type="button"
                        onClick={() => {
                          setDecisionMode('cancel');
                          setReviewNotes('');
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-bold"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        Batalkan Sesi
                      </button>
                    )}

                  {selectedDetail.status === 'PENDING_APPROVAL' && !selectedDetail.can_approve && (
                    <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                      <XCircle className="w-4 h-4 text-amber-500" />
                      Hanya Admin/Owner yang berwenang menyetujui atau menolak sesi ini.
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={submittingDecision}
                  onClick={() => setIsDetailOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  Tutup
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

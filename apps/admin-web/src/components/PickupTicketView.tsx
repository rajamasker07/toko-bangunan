import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  Eye,
  History,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Package,
  Phone,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  UserCheck,
  Warehouse,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatStock } from '../utils/format';
import { sortStorageSites } from '../utils/siteStock';
import { Pagination } from './common/Pagination';
import type {
  StorageSite,
  WarehousePickupTicket,
  WarehousePickupTicketItem,
  WarehousePickupTicketSiteSummary,
  WarehousePickupTicketStatus,
  WarehousePickupTicketSummary,
} from '../types';

type PickupTicketStatusFilter =
  | 'ALL'
  | 'PENDING_PICKUP,PARTIAL_PICKUP'
  | WarehousePickupTicketStatus;

function getItemProgress(item: WarehousePickupTicketItem, ticketStatus: WarehousePickupTicketStatus) {
  const total = Number(item.qty_unit || 0);
  const hasExplicit =
    typeof item.qty_picked === 'number' || typeof item.qty_remaining === 'number';
  const picked = hasExplicit
    ? Math.max(0, Number(item.qty_picked ?? total - Number(item.qty_remaining ?? 0)))
    : ticketStatus === 'COMPLETED'
      ? total
      : 0;
  const remaining = hasExplicit
    ? Math.max(0, Number(item.qty_remaining ?? total - picked))
    : Math.max(0, total - picked);
  const pct = total > 0 ? Math.min(100, Math.round((picked / total) * 100)) : 0;
  return { total, picked, remaining, pct };
}

function getTicketProgress(ticket: WarehousePickupTicket) {
  const items = ticket.items || [];
  let totalUnit = 0;
  let pickedUnit = 0;
  let remainingUnit = 0;
  let completedItems = 0;
  for (const it of items) {
    const p = getItemProgress(it, ticket.status);
    totalUnit += p.total;
    pickedUnit += p.picked;
    remainingUnit += p.remaining;
    if (p.remaining <= 0 && p.total > 0) completedItems += 1;
  }
  const pct = totalUnit > 0 ? Math.min(100, Math.round((pickedUnit / totalUnit) * 100)) : 0;
  return {
    totalItems: items.length,
    completedItems,
    totalUnit,
    pickedUnit,
    remainingUnit,
    pct,
  };
}

interface PickupTicketViewProps {
  sites: StorageSite[];
  initialSiteId?: string;
  onClearInitialSiteId?: () => void;
  onSummaryChange?: (summary: WarehousePickupTicketSummary) => void;
  onRefreshGlobal: () => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const STATUS_META: Record<
  WarehousePickupTicketStatus,
  { label: string; badgeClass: string; Icon: typeof Clock }
> = {
  PENDING_PICKUP: {
    label: 'Belum Diambil',
    badgeClass:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
    Icon: Clock,
  },
  PARTIAL_PICKUP: {
    label: 'Diambil Sebagian',
    badgeClass:
      'bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/60',
    Icon: Package,
  },
  COMPLETED: {
    label: 'Selesai Muat',
    badgeClass:
      'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/60',
    Icon: CheckCircle2,
  },
  CANCELLED: {
    label: 'Dibatalkan',
    badgeClass:
      'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/60',
    Icon: XCircle,
  },
};

function formatPendingDuration(createdAtIso: string): string {
  const createdMs = new Date(createdAtIso).getTime();
  if (!Number.isFinite(createdMs)) return '';
  const diffMinutes = Math.max(0, Math.floor((Date.now() - createdMs) / 60000));
  if (diffMinutes < 60) return `Menunggu ${diffMinutes} mnt`;
  const hours = Math.floor(diffMinutes / 60);
  const mins = diffMinutes % 60;
  if (hours < 24) return mins > 0 ? `Menunggu ${hours}j ${mins}m` : `Menunggu ${hours} jam`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `Menunggu ${days}h ${remHours}j` : `Menunggu ${days} hari`;
}

export const PickupTicketView: React.FC<PickupTicketViewProps> = ({
  sites,
  initialSiteId,
  onClearInitialSiteId,
  onSummaryChange,
  onRefreshGlobal,
  showToast,
}) => {
  const { user } = useAuth();
  const isEmergencyAdminOrOwner = ['owner', 'admin'].includes(
    String(user?.role || '').trim().toLowerCase()
  );

  const [tickets, setTickets] = useState<WarehousePickupTicket[]>([]);
  const [summary, setSummary] = useState<WarehousePickupTicketSummary>({
    pending_pickup_count: 0,
    partial_pickup_count: 0,
    completed_today_count: 0,
    completed_count: 0,
    cancelled_count: 0,
    by_site: [],
  });
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  // Filters
  const [statusFilter, setStatusFilter] = useState<PickupTicketStatusFilter>('ALL');
  const [siteFilter, setSiteFilter] = useState<string>(initialSiteId || '');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);

  // Detail & Emergency Completion Modal
  const [selectedTicket, setSelectedTicket] = useState<WarehousePickupTicket | null>(null);
  const [emergencyReceiverName, setEmergencyReceiverName] = useState('');
  const [emergencyNotes, setEmergencyNotes] = useState('');
  const [completingTicket, setCompletingTicket] = useState(false);

  // Sync initialSiteId when navigated from Dashboard badge chip
  useEffect(() => {
    if (initialSiteId) {
      setSiteFilter(initialSiteId);
      setStatusFilter('PENDING_PICKUP,PARTIAL_PICKUP');
      setPage(1);
      onClearInitialSiteId?.();
    }
  }, [initialSiteId, onClearInitialSiteId]);

  const onSummaryChangeRef = useRef(onSummaryChange);
  onSummaryChangeRef.current = onSummaryChange;

  const loadTickets = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getPickupTickets({
        status: statusFilter,
        siteId: siteFilter || undefined,
        search: search.trim() || undefined,
        page,
        limit,
      });
      setTickets(res.data || []);
      setTotal(res.total || 0);
      if (res.summary) {
        setSummary(res.summary);
        onSummaryChangeRef.current?.(res.summary);
      }
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat daftar struk ambil gudang.', 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, siteFilter, search, page, limit, showToast]);

  useEffect(() => {
    loadTickets();
    const interval = window.setInterval(() => {
      loadTickets();
    }, 60 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [loadTickets]);

  // Merge API summary.by_site with active WAREHOUSE sites so all warehouses remain visible
  const warehouseBadges = useMemo<WarehousePickupTicketSiteSummary[]>(() => {
    const map = new Map<string, WarehousePickupTicketSiteSummary>();
    for (const s of summary.by_site || []) {
      map.set(s.site_id, s);
    }
    const activeWarehouses = sortStorageSites(
      sites.filter((s) => s.is_active !== false && s.site_type === 'WAREHOUSE')
    );
    for (const wh of activeWarehouses) {
      if (!map.has(wh.id)) {
        map.set(wh.id, {
          site_id: wh.id,
          site_code: wh.code,
          site_name: wh.name,
          pending_pickup_count: 0,
          partial_pickup_count: 0,
          completed_today_count: 0,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      const aActive = a.pending_pickup_count + (a.partial_pickup_count || 0);
      const bActive = b.pending_pickup_count + (b.partial_pickup_count || 0);
      if (bActive !== aActive) return bActive - aActive;
      return a.site_name.localeCompare(b.site_name);
    });
  }, [summary.by_site, sites]);

  const openDetailModal = (ticket: WarehousePickupTicket) => {
    setSelectedTicket(ticket);
    setEmergencyReceiverName(ticket.receiver_name || ticket.customer_name || '');
    setEmergencyNotes('');
  };

  const handleEmergencyComplete = async () => {
    if (
      !selectedTicket ||
      (selectedTicket.status !== 'PENDING_PICKUP' && selectedTicket.status !== 'PARTIAL_PICKUP') ||
      !isEmergencyAdminOrOwner
    ) {
      return;
    }
    const isPartial = selectedTicket.status === 'PARTIAL_PICKUP';
    const confirmed = window.confirm(
      isPartial
        ? `Konfirmasi darurat selesaikan SISA muatan untuk tiket ${selectedTicket.ticket_code}?\nStok fisik sisa di ${selectedTicket.site_name || 'Gudang'} akan langsung dipotong dan status menjadi COMPLETED.`
        : `Konfirmasi darurat selesai muat untuk tiket ${selectedTicket.ticket_code}?\nStok fisik di ${selectedTicket.site_name || 'Gudang'} akan langsung dipotong dan status menjadi COMPLETED.`
    );
    if (!confirmed) return;

    try {
      setCompletingTicket(true);
      const updated = await api.completePickupTicket(selectedTicket.id, {
        receiver_name: emergencyReceiverName.trim() || null,
        notes: emergencyNotes.trim()
          ? `[Konfirmasi Darurat Web Admin] ${emergencyNotes.trim()}`
          : '[Konfirmasi Darurat Web Admin]',
      });
      setSelectedTicket(updated);
      showToast(
        `Tiket ${updated.ticket_code} diselesaikan secara darurat & stok gudang telah dipotong.`,
        'success'
      );
      await loadTickets();
      onRefreshGlobal();
    } catch (err: any) {
      showToast(err?.message || 'Gagal menyelesaikan tiket ambil gudang.', 'error');
    } finally {
      setCompletingTicket(false);
    }
  };

  const partialPickupCount = summary.partial_pickup_count || 0;
  const activePickupCount = summary.pending_pickup_count + partialPickupCount;
  const totalAllTickets =
    summary.pending_pickup_count +
    partialPickupCount +
    summary.completed_count +
    summary.cancelled_count;

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <QrCode className="w-6 h-6" />
            </span>
            Pantauan Struk Ambil Gudang (PKP)
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Pantau struk yang menunggu diambil (PENDING_PICKUP), diambil bertahap (PARTIAL_PICKUP), dan riwayat selesai muat (COMPLETED) beserta progres per trip.
          </p>
        </div>

        <button
          type="button"
          onClick={loadTickets}
          title="Muat ulang data sekarang (auto-refresh otomatis tiap 1 jam)"
          className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors self-start sm:self-auto"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-500' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <button
          type="button"
          onClick={() => {
            setStatusFilter('PENDING_PICKUP');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all ${
            statusFilter === 'PENDING_PICKUP'
              ? 'bg-amber-100/80 dark:bg-amber-950/50 border-amber-400 dark:border-amber-600 ring-2 ring-amber-500/20'
              : 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-900/50 hover:border-amber-300'
          }`}
        >
          <div className="flex items-center justify-between text-amber-700 dark:text-amber-400">
            <span className="text-xs font-bold uppercase tracking-wider">Belum Diambil</span>
            <Clock className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-amber-900 dark:text-amber-200 mt-1 tabular-nums">
            {summary.pending_pickup_count}
          </p>
          <p className="text-[11px] text-amber-700/80 dark:text-amber-400/80 mt-0.5">
            Belum ada trip muat di Gudang
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('PARTIAL_PICKUP');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all ${
            statusFilter === 'PARTIAL_PICKUP'
              ? 'bg-sky-100/80 dark:bg-sky-950/50 border-sky-400 dark:border-sky-600 ring-2 ring-sky-500/20'
              : 'bg-sky-50/70 dark:bg-sky-950/20 border-sky-200/80 dark:border-sky-900/50 hover:border-sky-300'
          }`}
        >
          <div className="flex items-center justify-between text-sky-700 dark:text-sky-400">
            <span className="text-xs font-bold uppercase tracking-wider">Diambil Sebagian</span>
            <Package className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-sky-900 dark:text-sky-200 mt-1 tabular-nums">
            {partialPickupCount}
          </p>
          <p className="text-[11px] text-sky-700/80 dark:text-sky-400/80 mt-0.5">
            Ada sisa barang menunggu trip berikutnya
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('COMPLETED');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all ${
            statusFilter === 'COMPLETED'
              ? 'bg-emerald-100/80 dark:bg-emerald-950/50 border-emerald-400 dark:border-emerald-600 ring-2 ring-emerald-500/20'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-emerald-300'
          }`}
        >
          <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
            <span className="text-xs font-bold uppercase tracking-wider">Selesai Hari Ini</span>
            <CheckCircle2 className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
            {summary.completed_today_count}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Sudah dimuat &amp; dipotong hari ini
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('COMPLETED');
            setPage(1);
          }}
          className="text-left p-4 rounded-2xl border bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 transition-all"
        >
          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
            <span className="text-xs font-bold uppercase tracking-wider">Total Selesai</span>
            <Package className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
            {summary.completed_count}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Riwayat tiket COMPLETED
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('ALL');
            setSiteFilter('');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all ${
            statusFilter === 'ALL' && !siteFilter
              ? 'bg-slate-100 dark:bg-slate-800 border-slate-400 dark:border-slate-600'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
            <span className="text-xs font-bold uppercase tracking-wider">Semua Tiket</span>
            <QrCode className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
            {totalAllTickets}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Reset filter status &amp; gudang
          </p>
        </button>
      </div>

      {/* Per-Warehouse PENDING_PICKUP Badges */}
      {warehouseBadges.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Warehouse className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Antrean Struk Belum Diambil per Gudang
              </h2>
            </div>
            {siteFilter && (
              <button
                type="button"
                onClick={() => {
                  setSiteFilter('');
                  setPage(1);
                }}
                className="text-xs font-semibold text-amber-600 dark:text-amber-400 hover:underline"
              >
                Tampilkan Semua Gudang
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {warehouseBadges.map((wh) => {
              const isSelected = siteFilter === wh.site_id;
              const whPartial = wh.partial_pickup_count || 0;
              const whActive = wh.pending_pickup_count + whPartial;
              const hasPending = whActive > 0;
              return (
                <button
                  key={wh.site_id}
                  type="button"
                  onClick={() => {
                    setSiteFilter(isSelected ? '' : wh.site_id);
                    setPage(1);
                  }}
                  className={`flex items-center justify-between gap-3 p-3 rounded-xl border text-left transition-all ${
                    isSelected
                      ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-500 ring-2 ring-amber-500/20'
                      : hasPending
                        ? 'bg-amber-50/40 dark:bg-amber-950/15 border-amber-200 dark:border-amber-800/60 hover:border-amber-400'
                        : 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800 hover:border-slate-300'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {wh.site_name}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
                      <span className="font-mono">{wh.site_code}</span>
                      {whPartial > 0 && (
                        <>
                          <span>•</span>
                          <span className="text-sky-600 dark:text-sky-400 font-semibold">
                            {whPartial} parsial
                          </span>
                        </>
                      )}
                      <span>•</span>
                      <span>{wh.completed_today_count} selesai hari ini</span>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 px-2.5 py-1 rounded-full text-xs font-black tabular-nums ${
                      hasPending
                        ? 'bg-rose-600 text-white shadow-sm'
                        : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                    }`}
                    title={`${wh.pending_pickup_count} belum diambil, ${whPartial} diambil sebagian di ${wh.site_name}`}
                  >
                    {whActive}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Filter Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          {(
            [
              { value: 'ALL', label: 'Semua Status' },
              {
                value: 'PENDING_PICKUP,PARTIAL_PICKUP',
                label: `Aktif (${activePickupCount})`,
              },
              { value: 'PENDING_PICKUP', label: `Belum Diambil (${summary.pending_pickup_count})` },
              { value: 'PARTIAL_PICKUP', label: `Diambil Sebagian (${partialPickupCount})` },
              { value: 'COMPLETED', label: `Selesai (${summary.completed_count})` },
              ...(summary.cancelled_count > 0
                ? [{ value: 'CANCELLED', label: `Dibatalkan (${summary.cancelled_count})` }]
                : []),
            ] as Array<{ value: PickupTicketStatusFilter; label: string }>
          ).map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => {
                setStatusFilter(tab.value);
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                statusFilter === tab.value
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <select
            value={siteFilter}
            onChange={(e) => {
              setSiteFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter Gudang"
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500/30"
          >
            <option value="">Semua Gudang</option>
            {warehouseBadges.map((wh) => (
              <option key={wh.site_id} value={wh.site_id}>
                {wh.site_name} ({wh.pending_pickup_count + (wh.partial_pickup_count || 0)} aktif)
              </option>
            ))}
          </select>

          <div className="relative min-w-[240px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari PKP-..., P-..., pelanggan, pengambil..."
              className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/30"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setPage(1);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                aria-label="Hapus pencarian"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/60 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Tiket &amp; Nota</th>
                <th className="py-3 px-4">Gudang</th>
                <th className="py-3 px-4">Pelanggan</th>
                <th className="py-3 px-4">Barang Muatan</th>
                <th className="py-3 px-4">Status &amp; Pelaksana</th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500 dark:text-slate-400">
                    <div className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-amber-500" />
                      <span>Memuat daftar struk ambil gudang...</span>
                    </div>
                  </td>
                </tr>
              ) : tickets.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500 dark:text-slate-400">
                    Tidak ada tiket ambil gudang yang sesuai filter saat ini.
                  </td>
                </tr>
              ) : (
                tickets.map((ticket) => {
                  const meta = STATUS_META[ticket.status] || STATUS_META.PENDING_PICKUP;
                  const StatusIcon = meta.Icon;
                  const itemCount = ticket.items?.length || 0;
                  const previewItems = (ticket.items || []).slice(0, 2);
                  const progress = getTicketProgress(ticket);
                  const tripCount = ticket.trip_count ?? ticket.handovers?.length ?? 0;
                  const isPartial = ticket.status === 'PARTIAL_PICKUP';
                  const isActive = ticket.status === 'PENDING_PICKUP' || isPartial;

                  return (
                    <tr
                      key={ticket.id}
                      onClick={() => openDetailModal(ticket)}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 cursor-pointer transition-colors"
                    >
                      <td className="py-3.5 px-4 align-top">
                        <div className="font-mono font-extrabold text-slate-900 dark:text-white text-sm">
                          {ticket.ticket_code}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          Nota:{' '}
                          <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                            {ticket.queue_code || '-'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                          Terbit: {formatDate(ticket.created_at)}
                        </div>
                        {isActive && (
                          <div
                            className={`inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-md text-[10px] font-bold ${
                              isPartial
                                ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
                                : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            <Clock className="w-3 h-3" />
                            <span>{formatPendingDuration(ticket.created_at)}</span>
                          </div>
                        )}
                        {ticket.converted_reservation_code && (
                          <div className="inline-flex items-center gap-1 mt-1 ml-1 px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                            <ArrowRightLeft className="w-3 h-3" />
                            <span className="font-mono">{ticket.converted_reservation_code}</span>
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-4 align-top">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold">
                          <Warehouse className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                          <span>{ticket.site_name || ticket.site_code || '-'}</span>
                        </span>
                      </td>

                      <td className="py-3.5 px-4 align-top">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {ticket.customer_name || 'Pelanggan Umum'}
                        </div>
                        {ticket.customer_phone && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                            <Phone className="w-3 h-3" />
                            <span>{ticket.customer_phone}</span>
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-4 align-top max-w-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-slate-800 dark:text-slate-200">
                            {itemCount} jenis barang
                          </span>
                          {(isPartial || (tripCount > 0 && progress.totalUnit > 0)) && (
                            <span className="text-[10px] font-bold text-sky-700 dark:text-sky-300 tabular-nums">
                              {progress.pct}% diambil
                            </span>
                          )}
                        </div>
                        {(isPartial || (tripCount > 0 && progress.totalUnit > 0)) && (
                          <div className="mt-1 space-y-0.5">
                            <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  progress.pct >= 100 ? 'bg-emerald-500' : 'bg-sky-500'
                                }`}
                                style={{ width: `${progress.pct}%` }}
                              />
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {progress.completedItems}/{progress.totalItems} item selesai
                              {progress.remainingUnit > 0 && (
                                <span className="text-sky-700 dark:text-sky-300 font-semibold">
                                  {' '}
                                  • Sisa {formatStock(progress.remainingUnit)}
                                </span>
                              )}
                            </div>
                          </div>
                        )}
                        <ul className="mt-1 space-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {previewItems.map((it, idx) => {
                            const ip = getItemProgress(it, ticket.status);
                            return (
                              <li key={`${it.order_item_id}-${idx}`} className="truncate">
                                &bull; {it.product_name || 'Produk'} ({it.variant_name || 'Varian'}):{' '}
                                {isPartial || ip.picked > 0 ? (
                                  <strong className="text-slate-700 dark:text-slate-200">
                                    {formatStock(ip.picked)}/{formatStock(ip.total)} {it.unit_name}
                                  </strong>
                                ) : (
                                  <strong className="text-slate-700 dark:text-slate-200">
                                    {formatStock(it.qty_unit)} {it.unit_name}
                                  </strong>
                                )}
                              </li>
                            );
                          })}
                          {itemCount > 2 && (
                            <li className="text-amber-600 dark:text-amber-400 font-semibold">
                              +{itemCount - 2} barang lainnya...
                            </li>
                          )}
                        </ul>
                      </td>

                      <td className="py-3.5 px-4 align-top">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border ${meta.badgeClass}`}
                          >
                            <StatusIcon className="w-3.5 h-3.5" />
                            <span>{meta.label}</span>
                          </span>
                          {tripCount > 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-bold">
                              <History className="w-3 h-3" />
                              <span>{tripCount} trip</span>
                            </span>
                          )}
                        </div>

                        {(ticket.status === 'COMPLETED' || isPartial) && (
                          <div className="mt-1.5 space-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            {ticket.status === 'COMPLETED' && ticket.picked_up_at && (
                              <div>Selesai: {formatDate(ticket.picked_up_at)}</div>
                            )}
                            {ticket.handed_by_name && (
                              <div className="flex items-center gap-1">
                                <UserCheck className="w-3 h-3 text-emerald-500" />
                                <span>Staf: {ticket.handed_by_name}</span>
                              </div>
                            )}
                            {ticket.receiver_name && (
                              <div>Pengambil: {ticket.receiver_name}</div>
                            )}
                            {ticket.photo_url && (
                              <div className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 font-semibold">
                                <ImageIcon className="w-3 h-3" />
                                <span>Ada foto muatan</span>
                              </div>
                            )}
                          </div>
                        )}
                        {ticket.converted_reservation_code && (
                          <div className="mt-1 text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                            Konversi EOD ke Titipan
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-4 align-top text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openDetailModal(ticket);
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-amber-100 dark:hover:bg-amber-950/60 text-slate-700 dark:text-slate-200 hover:text-amber-800 dark:hover:text-amber-300 font-bold text-xs transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Detail</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <Pagination
          currentPage={page}
          totalItems={total}
          pageSize={limit}
          onPageChange={setPage}
          onPageSizeChange={(nextLimit) => {
            setLimit(nextLimit);
            setPage(1);
          }}
        />
      </div>

      {/* Detail & Emergency Completion Modal */}
      {selectedTicket && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setSelectedTicket(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Detail Tiket ${selectedTicket.ticket_code}`}
            className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden animate-in fade-in duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-lg font-black text-slate-900 dark:text-white">
                    {selectedTicket.ticket_code}
                  </span>
                  {(() => {
                    const meta = STATUS_META[selectedTicket.status] || STATUS_META.PENDING_PICKUP;
                    const Icon = meta.Icon;
                    return (
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${meta.badgeClass}`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{meta.label}</span>
                      </span>
                    );
                  })()}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Nota Pelayanan:{' '}
                  <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                    {selectedTicket.queue_code || '-'}
                  </span>{' '}
                  &bull; Gudang:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {selectedTicket.site_name || selectedTicket.site_code}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTicket(null)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Tutup modal detail"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* EOD Auto-Conversion Banner */}
              {selectedTicket.converted_reservation_code && (
                <div className="p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 flex items-start gap-2.5 text-xs">
                  <ArrowRightLeft className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-extrabold text-indigo-900 dark:text-indigo-200">
                      Sisa Barang Dikonversi Otomatis ke Titipan (RESERVATION)
                    </div>
                    <p className="text-[11px] text-indigo-700 dark:text-indigo-300">
                      Kode Titipan:{' '}
                      <span className="font-mono font-bold">
                        {selectedTicket.converted_reservation_code}
                      </span>
                      {selectedTicket.converted_at
                        ? ` • Waktu konversi: ${formatDate(selectedTicket.converted_at)}`
                        : ''}
                    </p>
                  </div>
                </div>
              )}

              {/* Metadata Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800 space-y-1">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Pelanggan &amp; Waktu Terbit
                  </div>
                  <div className="font-bold text-slate-900 dark:text-white">
                    {selectedTicket.customer_name || 'Pelanggan Umum'}
                  </div>
                  {selectedTicket.customer_phone && (
                    <div className="text-slate-600 dark:text-slate-300">
                      HP: {selectedTicket.customer_phone}
                    </div>
                  )}
                  <div className="text-slate-500 dark:text-slate-400">
                    Terbit: {formatDate(selectedTicket.created_at)}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800 space-y-1">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Realisasi Muat Gudang
                  </div>
                  {selectedTicket.status === 'COMPLETED' ? (
                    <>
                      <div className="font-bold text-emerald-700 dark:text-emerald-400">
                        Selesai: {selectedTicket.picked_up_at ? formatDate(selectedTicket.picked_up_at) : '-'}
                      </div>
                      <div className="text-slate-600 dark:text-slate-300">
                        Staf Penyerah: {selectedTicket.handed_by_name || '-'}
                      </div>
                      <div className="text-slate-600 dark:text-slate-300">
                        Pengambil: {selectedTicket.receiver_name || '-'}
                      </div>
                      {(selectedTicket.trip_count ?? selectedTicket.handovers?.length ?? 0) > 0 && (
                        <div className="text-slate-500 dark:text-slate-400">
                          Total Trip: {selectedTicket.trip_count ?? selectedTicket.handovers?.length}
                        </div>
                      )}
                    </>
                  ) : selectedTicket.status === 'PARTIAL_PICKUP' ? (
                    <>
                      <div className="font-bold text-sky-700 dark:text-sky-300">
                        Diambil Sebagian ({selectedTicket.trip_count ?? selectedTicket.handovers?.length ?? 1} trip)
                      </div>
                      {selectedTicket.handed_by_name && (
                        <div className="text-slate-600 dark:text-slate-300">
                          Staf Terakhir: {selectedTicket.handed_by_name}
                        </div>
                      )}
                      {selectedTicket.receiver_name && (
                        <div className="text-slate-600 dark:text-slate-300">
                          Pengambil Terakhir: {selectedTicket.receiver_name}
                        </div>
                      )}
                      <div className="text-amber-700 dark:text-amber-300 text-[11px] font-semibold">
                        {formatPendingDuration(selectedTicket.created_at)} — sisa menunggu diambil.
                      </div>
                    </>
                  ) : (
                    <div className="text-amber-700 dark:text-amber-300 font-semibold">
                      {formatPendingDuration(selectedTicket.created_at)} — belum discan di Gudang.
                    </div>
                  )}
                </div>
              </div>

              {selectedTicket.notes && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
                  <span className="font-bold">Catatan: </span>
                  {selectedTicket.notes}
                </div>
              )}

              {/* Items List */}
              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300 mb-2">
                  Daftar Barang Dikeluarkan ({selectedTicket.items?.length || 0} item)
                </h3>
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 text-[11px] text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="py-2.5 px-3">Produk / Varian</th>
                        <th className="py-2.5 px-3 text-right">Qty Total</th>
                        <th className="py-2.5 px-3 w-40">Progres Ambil</th>
                        <th className="py-2.5 px-3 text-right">Qty Dasar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {(selectedTicket.items || []).map((item, idx) => {
                        const ip = getItemProgress(item, selectedTicket.status);
                        return (
                          <tr key={`${item.order_item_id}-${idx}`}>
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-slate-900 dark:text-white">
                                {item.product_name || 'Produk'}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {item.variant_name || 'Varian'}
                                {item.sku ? ` • SKU: ${item.sku}` : ''}
                              </div>
                              {item.notes && (
                                <div className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5">
                                  Catatan: {item.notes}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-bold text-slate-900 dark:text-white whitespace-nowrap tabular-nums">
                              {formatStock(item.qty_unit)} {item.unit_name}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="flex items-center justify-between gap-2 text-[10px] font-bold tabular-nums">
                                <span
                                  className={
                                    ip.pct >= 100
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : ip.picked > 0
                                        ? 'text-sky-700 dark:text-sky-300'
                                        : 'text-slate-500 dark:text-slate-400'
                                  }
                                >
                                  {formatStock(ip.picked)}/{formatStock(ip.total)}
                                </span>
                                {ip.remaining > 0 ? (
                                  <span className="text-amber-700 dark:text-amber-300">
                                    Sisa {formatStock(ip.remaining)}
                                  </span>
                                ) : (
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    Lunas
                                  </span>
                                )}
                              </div>
                              <div className="mt-1 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    ip.pct >= 100
                                      ? 'bg-emerald-500'
                                      : ip.picked > 0
                                        ? 'bg-sky-500'
                                        : 'bg-slate-300 dark:bg-slate-600'
                                  }`}
                                  style={{ width: `${ip.pct}%` }}
                                />
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                              {formatStock(item.qty_base)} {item.base_unit || item.unit_name}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Handover Trip History */}
              {(selectedTicket.handovers?.length || 0) > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                    <span>
                      Riwayat Trip Pengambilan ({selectedTicket.handovers?.length || 0} trip)
                    </span>
                  </h3>
                  <div className="space-y-2.5">
                    {(selectedTicket.handovers || []).map((handover) => (
                      <div
                        key={handover.id}
                        className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-2.5 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2 flex-wrap">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="px-2 py-0.5 rounded-md bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300 text-[10px] font-extrabold">
                                Trip #{handover.trip_number}
                              </span>
                              <span className="font-semibold text-slate-700 dark:text-slate-200">
                                {formatDate(handover.handed_at || handover.created_at)}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-2 flex-wrap">
                              <span>Staf: {handover.handed_by_name || '-'}</span>
                              <span>•</span>
                              <span>Pengambil: {handover.receiver_name || '-'}</span>
                            </div>
                          </div>
                        </div>

                        {handover.notes && (
                          <div className="text-[11px] text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700 rounded-lg px-2.5 py-1.5">
                            <span className="font-bold">Catatan: </span>
                            {handover.notes}
                          </div>
                        )}

                        {(handover.items?.length || 0) > 0 && (
                          <div className="border border-slate-200/80 dark:border-slate-700/80 rounded-lg overflow-hidden bg-white dark:bg-slate-900">
                            <table className="w-full text-left text-[11px]">
                              <thead className="bg-slate-100/70 dark:bg-slate-800/70 text-[10px] text-slate-500 dark:text-slate-400">
                                <tr>
                                  <th className="py-1.5 px-2.5">Barang</th>
                                  <th className="py-1.5 px-2.5 text-right">Diserahkan</th>
                                  <th className="py-1.5 px-2.5 text-right">Sisa Setelah Trip</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                {handover.items.map((hi) => (
                                  <tr key={hi.id}>
                                    <td className="py-1.5 px-2.5 text-slate-800 dark:text-slate-200">
                                      <span className="font-semibold">
                                        {hi.product_name || 'Produk'}
                                      </span>
                                      {hi.variant_name ? ` (${hi.variant_name})` : ''}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-right font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap tabular-nums">
                                      {formatStock(hi.qty_unit)} {hi.unit_name}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-right text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                                      {typeof hi.qty_remaining_after === 'number'
                                        ? `${formatStock(hi.qty_remaining_after)} ${hi.unit_name}`
                                        : '-'}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        {handover.photo_url && (
                          <a
                            href={handover.photo_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-2 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 hover:border-sky-400 transition-colors"
                          >
                            <img
                              src={handover.photo_url}
                              alt={`Foto Trip #${handover.trip_number} ${selectedTicket.ticket_code}`}
                              className="w-16 h-16 object-cover rounded-md"
                            />
                            <span className="pr-2 text-[11px] font-semibold text-sky-600 dark:text-sky-400 flex items-center gap-1">
                              <ImageIcon className="w-3.5 h-3.5" />
                              Lihat foto Trip #{handover.trip_number}
                            </span>
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Photo Proof (if uploaded by gudang-mobile and not shown in handover) */}
              {selectedTicket.photo_url && (selectedTicket.handovers?.length || 0) === 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    Foto Bukti Muatan
                  </h3>
                  <a
                    href={selectedTicket.photo_url}
                    target="_blank"
                    rel="noreferrer"
                    className="block rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950"
                  >
                    <img
                      src={selectedTicket.photo_url}
                      alt={`Bukti muat ${selectedTicket.ticket_code}`}
                      className="w-full max-h-64 object-contain"
                    />
                  </a>
                </div>
              )}

              {/* Emergency Completion Panel (Owner / Admin Only) */}
              {(selectedTicket.status === 'PENDING_PICKUP' ||
                selectedTicket.status === 'PARTIAL_PICKUP') &&
                isEmergencyAdminOrOwner && (
                  <div className="p-4 rounded-2xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700/70 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div>
                        <h4 className="text-xs font-extrabold text-amber-950 dark:text-amber-200">
                          {selectedTicket.status === 'PARTIAL_PICKUP'
                            ? 'Konfirmasi Selesai Sisa Muatan Darurat (Khusus Owner / Admin)'
                            : 'Konfirmasi Selesai Muat Darurat (Khusus Owner / Admin)'}
                        </h4>
                        <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90 mt-0.5">
                          {selectedTicket.status === 'PARTIAL_PICKUP'
                            ? 'Gunakan hanya jika seluruh sisa barang sudah keluar dari Gudang namun HP Gudang terkendala. Stok fisik sisa akan langsung dipotong '
                            : 'Gunakan hanya jika barang sudah benar-benar keluar dari Gudang namun HP Gudang terkendala. Stok fisik Gudang akan langsung dipotong '}
                          (<span className="font-mono">SALE_DEDUCT</span>).
                        </p>
                      </div>
                    </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                        Nama Pengambil / Supir (Opsional)
                      </label>
                      <input
                        type="text"
                        value={emergencyReceiverName}
                        onChange={(e) => setEmergencyReceiverName(e.target.value)}
                        placeholder="Mis. Pak Budi / Pickup L300"
                        className="w-full px-3 py-2 rounded-xl border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500/30"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                        Alasan / Catatan Darurat (Opsional)
                      </label>
                      <input
                        type="text"
                        value={emergencyNotes}
                        onChange={(e) => setEmergencyNotes(e.target.value)}
                        placeholder="Mis. HP gudang lowbat, sudah muat sore"
                        className="w-full px-3 py-2 rounded-xl border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500/30"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={completingTicket}
                      onClick={handleEmergencyComplete}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-bold shadow-sm transition-colors"
                    >
                      {completingTicket ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <AlertTriangle className="w-4 h-4" />
                      )}
                      <span>
                        {completingTicket
                          ? 'Memproses Potong Stok...'
                          : 'Konfirmasi Selesai Muat (Darurat)'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

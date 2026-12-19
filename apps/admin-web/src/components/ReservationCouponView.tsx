import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Eye,
  Hourglass,
  Image as ImageIcon,
  Loader2,
  PenTool,
  RefreshCw,
  Search,
  Settings2,
  Ticket,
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
  ReservationPickupCoupon,
  ReservationPickupCouponSiteSummary,
  ReservationPickupCouponStatus,
  ReservationPickupCouponSummary,
  StorageSite,
} from '../types';

interface ReservationCouponViewProps {
  sites: StorageSite[];
  initialSiteId?: string;
  onClearInitialSiteId?: () => void;
  onSummaryChange?: (summary: ReservationPickupCouponSummary) => void;
  onRefreshGlobal: () => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const STATUS_META: Record<
  ReservationPickupCouponStatus,
  { label: string; badgeClass: string; Icon: typeof Clock }
> = {
  PENDING_PICKUP: {
    label: 'Menunggu Ambil',
    badgeClass:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
    Icon: Clock,
  },
  COMPLETED: {
    label: 'Selesai Muat',
    badgeClass:
      'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/60',
    Icon: CheckCircle2,
  },
  EXPIRED: {
    label: 'Kadaluarsa',
    badgeClass:
      'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/60',
    Icon: Hourglass,
  },
  CANCELLED: {
    label: 'Dibatalkan',
    badgeClass:
      'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    Icon: XCircle,
  },
};

const TTL_PRESETS = [2, 4, 8, 24] as const;

function formatTtlCountdown(expiresAtIso: string): string {
  const expMs = new Date(expiresAtIso).getTime();
  if (!Number.isFinite(expMs)) return '-';
  const diffMs = expMs - Date.now();
  if (diffMs <= 0) return 'Lewat batas TTL';
  const totalMinutes = Math.ceil(diffMs / 60_000);
  if (totalMinutes < 60) return `Sisa ${totalMinutes} mnt`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) return mins > 0 ? `Sisa ${hours}j ${mins}m` : `Sisa ${hours} jam`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `Sisa ${days}h ${remHours}j` : `Sisa ${days} hari`;
}

export const ReservationCouponView: React.FC<ReservationCouponViewProps> = ({
  sites,
  initialSiteId,
  onClearInitialSiteId,
  onSummaryChange,
  onRefreshGlobal,
  showToast,
}) => {
  const { can } = useAuth();
  const canEditConfig = can('master:write');
  const canCancelCoupon = can('reservations:pickup') || can('reservations:cancel');

  const [coupons, setCoupons] = useState<ReservationPickupCoupon[]>([]);
  const [summary, setSummary] = useState<ReservationPickupCouponSummary>({
    pending_pickup_count: 0,
    completed_today_count: 0,
    completed_count: 0,
    expired_count: 0,
    cancelled_count: 0,
    by_site: [],
  });
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  // Filters
  const [statusFilter, setStatusFilter] = useState<'ALL' | ReservationPickupCouponStatus>('ALL');
  const [siteFilter, setSiteFilter] = useState<string>(initialSiteId || '');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);

  // TTL Config Modal
  const [ttlHours, setTtlHours] = useState<number>(4);
  const [ttlDraft, setTtlDraft] = useState<string>('4');
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  // Detail & Cancel Modal
  const [selectedCoupon, setSelectedCoupon] = useState<ReservationPickupCoupon | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    if (initialSiteId) {
      setSiteFilter(initialSiteId);
      setStatusFilter('PENDING_PICKUP');
      setPage(1);
      onClearInitialSiteId?.();
    }
  }, [initialSiteId, onClearInitialSiteId]);

  const onSummaryChangeRef = useRef(onSummaryChange);
  onSummaryChangeRef.current = onSummaryChange;

  const loadConfig = useCallback(async () => {
    try {
      const cfg = await api.getReservationCouponConfig();
      if (cfg?.ttl_hours) {
        setTtlHours(cfg.ttl_hours);
        setTtlDraft(String(cfg.ttl_hours));
      }
    } catch {
      // Non-fatal fallback ke default 4 jam
    }
  }, []);

  const loadCoupons = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getReservationCoupons({
        status: statusFilter,
        siteId: siteFilter || undefined,
        search: search.trim() || undefined,
        page,
        limit,
      });
      setCoupons(res.data || []);
      setTotal(res.total || 0);
      if (res.summary) {
        setSummary(res.summary);
        onSummaryChangeRef.current?.(res.summary);
      }
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat daftar kupon titipan gudang.', 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, siteFilter, search, page, limit, showToast]);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    loadCoupons();
    const interval = window.setInterval(() => {
      loadCoupons();
    }, 5 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [loadCoupons]);

  const warehouseBadges = useMemo<ReservationPickupCouponSiteSummary[]>(() => {
    const map = new Map<string, ReservationPickupCouponSiteSummary>();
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
          completed_today_count: 0,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (b.pending_pickup_count !== a.pending_pickup_count) {
        return b.pending_pickup_count - a.pending_pickup_count;
      }
      return a.site_name.localeCompare(b.site_name);
    });
  }, [summary.by_site, sites]);

  const handleSaveConfig = async () => {
    const parsed = Math.round(Number(ttlDraft));
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 168) {
      showToast('Durasi TTL harus berupa bilangan bulat antara 1 sampai 168 jam.', 'error');
      return;
    }
    try {
      setSavingConfig(true);
      const updated = await api.updateReservationCouponConfig({ ttl_hours: parsed });
      setTtlHours(updated.ttl_hours);
      setTtlDraft(String(updated.ttl_hours));
      setIsConfigOpen(false);
      showToast(
        `Masa berlaku kupon KPT-... diperbarui menjadi ${updated.ttl_hours} jam.`,
        'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Gagal menyimpan konfigurasi TTL kupon.', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleOpenDetail = (coupon: ReservationPickupCoupon) => {
    setSelectedCoupon(coupon);
    setCancelReason('');
  };

  const handleCancelCoupon = async () => {
    if (!selectedCoupon || selectedCoupon.status !== 'PENDING_PICKUP' || !canCancelCoupon) return;
    const confirmed = window.confirm(
      `Batalkan kupon ${selectedCoupon.coupon_code}?\nKunci saldo akan langsung dilepas dan dikembalikan ke tiket ${selectedCoupon.reservation_code || 'TTP-...'}.`
    );
    if (!confirmed) return;

    try {
      setCancelling(true);
      const updated = await api.cancelReservationCoupon(
        selectedCoupon.id,
        cancelReason.trim() || 'Dibatalkan manual dari Sahabat Admin'
      );
      setSelectedCoupon(updated);
      showToast(
        `Kupon ${updated.coupon_code} dibatalkan dan saldo dikembalikan ke TTP.`,
        'success'
      );
      await loadCoupons();
      onRefreshGlobal();
    } catch (err: any) {
      showToast(err?.message || 'Gagal membatalkan kupon.', 'error');
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <Ticket className="w-6 h-6" />
            </span>
            Pantauan Kupon Titipan Gudang (KPT)
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Pantau status kupon pengambilan titipan parsial, riwayat muat aktual, pembatalan manual, dan atur durasi auto-expire (TTL).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {canEditConfig ? (
            <button
              type="button"
              onClick={() => {
                setTtlDraft(String(ttlHours));
                setIsConfigOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-amber-300 dark:border-amber-700/80 bg-amber-50 dark:bg-amber-950/40 text-xs font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/70 transition-colors"
            >
              <Settings2 className="w-4 h-4" />
              <span>TTL Auto-Expire: {ttlHours} Jam</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-600 dark:text-slate-300">
              <Hourglass className="w-3.5 h-3.5" />
              TTL: {ttlHours} Jam
            </span>
          )}
          <button
            type="button"
            onClick={loadCoupons}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-500' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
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
            <span className="text-xs font-bold uppercase tracking-wider">Menunggu Ambil</span>
            <Clock className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-amber-900 dark:text-amber-200 mt-1 tabular-nums">
            {summary.pending_pickup_count}
          </p>
          <p className="text-[11px] text-amber-700/80 dark:text-amber-400/80 mt-0.5">
            Saldo TTP sedang terkunci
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
            Total selesai: {summary.completed_count}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('EXPIRED');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all ${
            statusFilter === 'EXPIRED'
              ? 'bg-rose-100/80 dark:bg-rose-950/50 border-rose-400 dark:border-rose-600 ring-2 ring-rose-500/20'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-rose-300'
          }`}
        >
          <div className="flex items-center justify-between text-rose-700 dark:text-rose-400">
            <span className="text-xs font-bold uppercase tracking-wider">Kadaluarsa</span>
            <Hourglass className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
            {summary.expired_count}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Auto-release kembali ke TTP
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('CANCELLED');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all ${
            statusFilter === 'CANCELLED'
              ? 'bg-slate-200/80 dark:bg-slate-800 border-slate-400 dark:border-slate-600 ring-2 ring-slate-400/20'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
            <span className="text-xs font-bold uppercase tracking-wider">Dibatalkan</span>
            <XCircle className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
            {summary.cancelled_count}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Dibatalkan manual / induk tutup
          </p>
        </button>
      </div>

      {/* Per-Warehouse Badge Strip */}
      {warehouseBadges.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => {
              setSiteFilter('');
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
              siteFilter === ''
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <span>Semua Gudang</span>
          </button>
          {warehouseBadges.map((wh) => (
            <button
              key={wh.site_id}
              type="button"
              onClick={() => {
                setSiteFilter(wh.site_id);
                setStatusFilter('PENDING_PICKUP');
                setPage(1);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                siteFilter === wh.site_id
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-amber-300'
              }`}
            >
              <Warehouse className="w-3.5 h-3.5" />
              <span>{wh.site_name}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] tabular-nums ${
                  siteFilter === wh.site_id
                    ? 'bg-white/25 text-white'
                    : wh.pending_pickup_count > 0
                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                      : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                }`}
              >
                {wh.pending_pickup_count}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Filters & Search */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-col md:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Cari KPT-..., TTP-..., pelanggan, pengambil, atau plat..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500/40"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as 'ALL' | ReservationPickupCouponStatus);
            setPage(1);
          }}
          className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm font-semibold text-slate-700 dark:text-slate-200"
        >
          <option value="ALL">Semua Status</option>
          <option value="PENDING_PICKUP">Menunggu Ambil</option>
          <option value="COMPLETED">Selesai Muat</option>
          <option value="EXPIRED">Kadaluarsa</option>
          <option value="CANCELLED">Dibatalkan</option>
        </select>
        <select
          value={siteFilter}
          onChange={(e) => {
            setSiteFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm font-semibold text-slate-700 dark:text-slate-200"
        >
          <option value="">Semua Gudang</option>
          {sites
            .filter((s) => s.site_type === 'WAREHOUSE')
            .map((wh) => (
              <option key={wh.id} value={wh.id}>
                {wh.name} ({wh.code})
              </option>
            ))}
        </select>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="px-4 py-3">Kode Kupon / TTP</th>
                <th className="px-4 py-3">Gudang</th>
                <th className="px-4 py-3">Pelanggan & Pengambil</th>
                <th className="px-4 py-3">Item / Qty</th>
                <th className="px-4 py-3">Status & TTL</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {loading && coupons.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-amber-500" />
                    Memuat kupon titipan gudang...
                  </td>
                </tr>
              ) : coupons.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500 dark:text-slate-400">
                    Tidak ada kupon KPT-... pada filter ini.
                  </td>
                </tr>
              ) : (
                coupons.map((c) => {
                  const meta = STATUS_META[c.status];
                  const Icon = meta.Icon;
                  return (
                    <tr
                      key={c.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-4 py-3.5 align-top">
                        <div className="font-mono font-black text-amber-700 dark:text-amber-400">
                          {c.coupon_code}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                          Ref: {c.reservation_code || '-'}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">
                          {c.site_name || c.site_code || '-'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Terbit: {formatDate(c.created_at)}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <div className="font-bold text-slate-900 dark:text-white">
                          {c.receiver_name}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          Pelanggan: {c.customer_name || '-'}
                          {c.vehicle_plate ? ` • ${c.vehicle_plate}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 align-top tabular-nums">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">
                          {c.item_count ?? c.items?.length ?? 0} item •{' '}
                          {formatStock(c.total_qty_coupon_base || 0)} unit
                        </div>
                        {c.status === 'COMPLETED' && c.total_qty_actual_loaded_base !== null && (
                          <div className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold">
                            Aktual: {formatStock(c.total_qty_actual_loaded_base ?? 0)} unit
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${meta.badgeClass}`}
                        >
                          <Icon className="w-3 h-3" />
                          {meta.label}
                        </span>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                          {c.status === 'PENDING_PICKUP'
                            ? `${formatTtlCountdown(c.expires_at)} (${new Date(c.expires_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })})`
                            : c.status === 'COMPLETED' && c.picked_up_at
                              ? `Muat: ${formatDate(c.picked_up_at)}`
                              : `Batas: ${formatDate(c.expires_at)}`}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 align-top text-right">
                        <button
                          type="button"
                          onClick={() => handleOpenDetail(c)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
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

      {/* Modal Konfigurasi TTL Auto-Expire */}
      {isConfigOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <Settings2 className="w-5 h-5 text-amber-500" />
                  Konfigurasi TTL Kupon KPT-...
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Durasi berlaku kupon sejak diterbitkan Kasir sebelum otomatis kadaluarsa (EXPIRED) dan kunci saldo kembali ke tiket TTP-...
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsConfigOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                Durasi Masa Berlaku (Jam, 1–168)
              </label>
              <input
                type="number"
                min={1}
                max={168}
                step={1}
                value={ttlDraft}
                onChange={(e) => setTtlDraft(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-base font-bold text-slate-900 dark:text-white"
              />
              <div className="flex items-center gap-2 flex-wrap">
                {TTL_PRESETS.map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => setTtlDraft(String(h))}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                      Number(ttlDraft) === h
                        ? 'bg-amber-600 text-white border-amber-600'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-amber-400'
                    }`}
                  >
                    {h} Jam
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setIsConfigOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={savingConfig}
                onClick={handleSaveConfig}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-60"
              >
                {savingConfig && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Simpan Pengaturan</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Detail & Pembatalan Kupon */}
      {selectedCoupon && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-xl font-black font-mono text-amber-700 dark:text-amber-400">
                    {selectedCoupon.coupon_code}
                  </h2>
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${STATUS_META[selectedCoupon.status].badgeClass}`}
                  >
                    {STATUS_META[selectedCoupon.status].label}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Ref TTP: <span className="font-mono font-bold">{selectedCoupon.reservation_code || '-'}</span> •{' '}
                  Gudang: <span className="font-bold">{selectedCoupon.site_name || '-'}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCoupon(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3.5 border border-slate-200 dark:border-slate-700">
              <div>
                <span className="text-slate-500">Pelanggan:</span>{' '}
                <span className="font-bold text-slate-900 dark:text-white">
                  {selectedCoupon.customer_name || '-'}
                </span>
              </div>
              <div>
                <span className="text-slate-500">Pengambil / Supir:</span>{' '}
                <span className="font-bold text-slate-900 dark:text-white">
                  {selectedCoupon.receiver_name}
                  {selectedCoupon.vehicle_plate ? ` (${selectedCoupon.vehicle_plate})` : ''}
                </span>
              </div>
              <div>
                <span className="text-slate-500">Diterbitkan Kasir:</span>{' '}
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {selectedCoupon.issued_by_name || '-'} ({formatDate(selectedCoupon.created_at)})
                </span>
              </div>
              <div>
                <span className="text-slate-500">Batas TTL:</span>{' '}
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {new Date(selectedCoupon.expires_at).toLocaleString('id-ID')}
                </span>
              </div>
              {selectedCoupon.handed_by_name && (
                <div>
                  <span className="text-slate-500">Diserahkan Oleh:</span>{' '}
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    {selectedCoupon.handed_by_name}
                  </span>
                </div>
              )}
              {selectedCoupon.cancel_reason && (
                <div className="sm:col-span-2 text-rose-600 dark:text-rose-400">
                  <span className="font-bold">Alasan Batal:</span> {selectedCoupon.cancel_reason}
                </div>
              )}
            </div>

            {/* Items */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Rincian Barang ({selectedCoupon.items?.length || 0} item)
              </h3>
              <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 text-left">Barang</th>
                      <th className="px-3 py-2 text-right">Jatah Kupon</th>
                      <th className="px-3 py-2 text-right">Muat Aktual</th>
                      <th className="px-3 py-2 text-right">Kembali ke TTP</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(selectedCoupon.items || []).map((it) => {
                      const base = it.base_unit_name || it.unit_name;
                      return (
                        <tr key={it.id}>
                          <td className="px-3 py-2">
                            <div className="font-bold text-slate-900 dark:text-white">
                              {it.product_name || 'Produk'}
                            </div>
                            <div className="text-slate-500">{it.variant_name || '-'}</div>
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums font-semibold">
                            {formatStock(it.qty_coupon_base)} {base}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums font-bold text-emerald-700 dark:text-emerald-400">
                            {it.qty_actual_loaded_base !== null && it.qty_actual_loaded_base !== undefined
                              ? `${formatStock(it.qty_actual_loaded_base)} ${base}`
                              : '-'}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums font-semibold text-amber-700 dark:text-amber-400">
                            {it.qty_unloaded_returned_base !== null &&
                            it.qty_unloaded_returned_base !== undefined &&
                            it.qty_unloaded_returned_base > 0
                              ? `${formatStock(it.qty_unloaded_returned_base)} ${base}`
                              : '-'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Proof Media */}
            {(selectedCoupon.photo_url || selectedCoupon.signature_url) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {selectedCoupon.photo_url && (
                  <div className="space-y-1">
                    <div className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                      <ImageIcon className="w-3.5 h-3.5" /> Foto Bukti Muat
                    </div>
                    <img
                      src={selectedCoupon.photo_url}
                      alt="Bukti muat kupon"
                      className="w-full h-40 object-cover rounded-xl border border-slate-200 dark:border-slate-700"
                    />
                  </div>
                )}
                {selectedCoupon.signature_url && (
                  <div className="space-y-1">
                    <div className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                      <PenTool className="w-3.5 h-3.5" /> Tanda Tangan Penerima
                    </div>
                    <img
                      src={selectedCoupon.signature_url}
                      alt="Tanda tangan penerima"
                      className="w-full h-40 object-contain rounded-xl bg-white border border-slate-200 dark:border-slate-700 p-2"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Manual Cancel Section */}
            {selectedCoupon.status === 'PENDING_PICKUP' && canCancelCoupon && (
              <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold text-rose-700 dark:text-rose-300">
                  <AlertTriangle className="w-4 h-4" />
                  <span>Pembatalan Manual Kupon</span>
                </div>
                <input
                  type="text"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Alasan pembatalan (mis. pelanggan batal ambil / salah input)"
                  className="w-full px-3 py-2 rounded-lg border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                />
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={handleCancelCoupon}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-60"
                >
                  {cancelling ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Ban className="w-3.5 h-3.5" />
                  )}
                  <span>Batalkan Kupon & Lepas Saldo</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

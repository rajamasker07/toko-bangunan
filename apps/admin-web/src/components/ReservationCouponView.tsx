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
  Plus,
  RefreshCw,
  RotateCcw,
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
  ReservationItem,
  ReservationPickupCoupon,
  ReservationPickupCouponSiteSummary,
  ReservationPickupCouponStatus,
  ReservationPickupCouponSummary,
  StockReservation,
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

function getItemAvailableForCoupon(item: ReservationItem): number {
  if (
    typeof item.available_for_coupon_base === 'number' &&
    Number.isFinite(item.available_for_coupon_base)
  ) {
    return Math.max(0, Number(item.available_for_coupon_base));
  }
  const remaining = Math.max(
    0,
    Number(
      item.qty_remaining_base ??
        Number(item.qty_reserved_base) - Number(item.qty_picked_up_base || 0)
    )
  );
  const activeCoupons = Math.max(0, Number(item.qty_active_coupons_base || 0));
  return Math.max(0, Math.round((remaining - activeCoupons) * 100) / 100);
}

function getReservationAvailableTotal(reservation: StockReservation): number {
  const total = (reservation.items || []).reduce(
    (sum, item) => sum + getItemAvailableForCoupon(item),
    0
  );
  return Math.max(0, Math.round(total * 100) / 100);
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
  const canIssueCoupon = can('reservations:pickup');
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

  // Issue / Reissue Coupon Modal (Issue #46)
  const [isIssueOpen, setIsIssueOpen] = useState(false);
  const [issueSearch, setIssueSearch] = useState('');
  const [issueCandidates, setIssueCandidates] = useState<StockReservation[]>([]);
  const [searchingCandidates, setSearchingCandidates] = useState(false);
  const [issueReservation, setIssueReservation] = useState<StockReservation | null>(null);
  const [loadingIssueReservation, setLoadingIssueReservation] = useState(false);
  const [issueReceiverName, setIssueReceiverName] = useState('');
  const [issueVehiclePlate, setIssueVehiclePlate] = useState('');
  const [issueNotes, setIssueNotes] = useState('');
  const [issueQtyByItem, setIssueQtyByItem] = useState<Record<string, string>>({});
  const [issuingCoupon, setIssuingCoupon] = useState(false);
  const [issueOpenedFromCoupon, setIssueOpenedFromCoupon] = useState<ReservationPickupCoupon | null>(null);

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

  const canReissueFromCoupon = (coupon: ReservationPickupCoupon) =>
    canIssueCoupon &&
    coupon.status !== 'PENDING_PICKUP' &&
    (coupon.reservation_status === 'PENDING' || coupon.reservation_status === 'PARTIAL') &&
    Number(coupon.reservation_available_for_coupon_base || 0) > 0;

  const hydrateIssueForm = (reservation: StockReservation, sourceCoupon?: ReservationPickupCoupon | null) => {
    setIssueReservation(reservation);
    setIssueReceiverName(sourceCoupon?.receiver_name || reservation.customer_name || '');
    setIssueVehiclePlate(sourceCoupon?.vehicle_plate || '');
    setIssueNotes('');
    const initialQty: Record<string, string> = {};
    for (const item of reservation.items || []) {
      const avail = getItemAvailableForCoupon(item);
      initialQty[item.id] = avail > 0 ? String(avail) : '0';
    }
    setIssueQtyByItem(initialQty);
  };

  const loadIssueCandidates = useCallback(
    async (queryText: string) => {
      try {
        setSearchingCandidates(true);
        const res = await api.getReservations({
          search: queryText.trim() || undefined,
          limit: 30,
        });
        const eligible = (res.items || []).filter(
          (r) =>
            r.site_type === 'WAREHOUSE' &&
            (r.status === 'PENDING' || r.status === 'PARTIAL')
        );
        setIssueCandidates(eligible);
      } catch (err: any) {
        showToast(err?.message || 'Gagal mencari reservasi gudang aktif.', 'error');
      } finally {
        setSearchingCandidates(false);
      }
    },
    [showToast]
  );

  const handleOpenIssueModal = async (sourceCoupon?: ReservationPickupCoupon | null) => {
    setIssueOpenedFromCoupon(sourceCoupon || null);
    setIsIssueOpen(true);
    setIssueNotes('');
    setIssueQtyByItem({});

    if (sourceCoupon?.reservation_id) {
      setIssueReservation(null);
      setLoadingIssueReservation(true);
      try {
        const fresh = await api.getReservationById(sourceCoupon.reservation_id);
        hydrateIssueForm(fresh, sourceCoupon);
      } catch (err: any) {
        showToast(err?.message || 'Gagal memuat detail reservasi induk.', 'error');
        setIsIssueOpen(false);
      } finally {
        setLoadingIssueReservation(false);
      }
      return;
    }

    setIssueReservation(null);
    setIssueSearch('');
    setIssueReceiverName('');
    setIssueVehiclePlate('');
    await loadIssueCandidates('');
  };

  const handleSelectCandidate = async (candidate: StockReservation) => {
    setLoadingIssueReservation(true);
    try {
      const fresh = await api.getReservationById(candidate.id);
      hydrateIssueForm(fresh, null);
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat detail reservasi.', 'error');
    } finally {
      setLoadingIssueReservation(false);
    }
  };

  const handleSubmitIssueCoupon = async () => {
    if (!issueReservation) return;
    if (!issueReceiverName.trim()) {
      showToast('Nama pengambil / sopir wajib diisi.', 'error');
      return;
    }

    const itemsPayload: Array<{ item_id: string; qty_coupon_base: number }> = [];
    for (const item of issueReservation.items || []) {
      const raw = String(issueQtyByItem[item.id] ?? '').replace(',', '.').trim();
      if (!raw) continue;
      const qty = Math.round(Number(raw) * 100) / 100;
      if (!Number.isFinite(qty) || qty < 0) {
        showToast(`Qty kupon untuk ${item.product_name} tidak valid.`, 'error');
        return;
      }
      if (qty === 0) continue;
      const maxAvail = getItemAvailableForCoupon(item);
      if (qty > maxAvail) {
        showToast(
          `Qty kupon ${item.product_name} (${formatStock(qty)}) melebihi sisa tersedia (${formatStock(maxAvail)}).`,
          'error'
        );
        return;
      }
      itemsPayload.push({ item_id: item.id, qty_coupon_base: qty });
    }

    if (itemsPayload.length === 0) {
      showToast('Isi minimal 1 barang dengan jumlah kupon lebih dari 0.', 'error');
      return;
    }

    try {
      setIssuingCoupon(true);
      const created = await api.issueReservationCoupon(issueReservation.id, {
        receiver_name: issueReceiverName.trim(),
        vehicle_plate: issueVehiclePlate.trim() || null,
        notes: issueNotes.trim() || null,
        items: itemsPayload,
      });
      setIsIssueOpen(false);
      setSelectedCoupon(created);
      showToast(
        `Kupon ${created.coupon_code} berhasil diterbitkan untuk ${issueReservation.reservation_code}.`,
        'success'
      );
      await loadCoupons();
      onRefreshGlobal();
    } catch (err: any) {
      showToast(err?.message || 'Gagal menerbitkan kupon sisa.', 'error');
    } finally {
      setIssuingCoupon(false);
    }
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
          {canIssueCoupon && (
            <button
              type="button"
              onClick={() => handleOpenIssueModal(null)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-xs font-bold text-white shadow-xs transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Terbitkan Kupon</span>
            </button>
          )}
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
                        {canReissueFromCoupon(c) && (
                          <div className="text-[11px] font-bold text-amber-700 dark:text-amber-400 mt-0.5 tabular-nums">
                            Sisa TTP: {formatStock(c.reservation_available_for_coupon_base || 0)} unit
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 align-top text-right">
                        <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                          {canReissueFromCoupon(c) && (
                            <button
                              type="button"
                              onClick={() => handleOpenIssueModal(c)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white transition-colors"
                              title="Terbitkan kupon KPT baru untuk sisa barang pada reservasi induk"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Terbitkan Kupon Sisa</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleOpenDetail(c)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Detail</span>
                          </button>
                        </div>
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

            {/* Reissue Remaining Coupon Section (Issue #46) */}
            {canReissueFromCoupon(selectedCoupon) && (
              <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs space-y-0.5">
                  <div className="font-bold text-amber-800 dark:text-amber-300">
                    Reservasi induk {selectedCoupon.reservation_code} masih memiliki sisa barang
                  </div>
                  <div className="text-amber-700/90 dark:text-amber-400/90">
                    Status TTP: <span className="font-bold">{selectedCoupon.reservation_status}</span> • Sisa tersedia untuk kupon baru:{' '}
                    <span className="font-bold tabular-nums">
                      {formatStock(selectedCoupon.reservation_available_for_coupon_base || 0)} unit dasar
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenIssueModal(selectedCoupon)}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Terbitkan Kupon Sisa</span>
                </button>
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
      {/* Modal Terbitkan / Terbitkan Ulang Kupon Sisa (Issue #46) */}
      {isIssueOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <Ticket className="w-5 h-5 text-amber-500" />
                  {issueReservation
                    ? `Terbitkan Kupon Sisa (${issueReservation.reservation_code})`
                    : 'Terbitkan Kupon Pengambilan Gudang (KPT)'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {issueReservation
                    ? 'Kupon lama tetap sekali pakai. Kupon baru hanya dapat diterbitkan maksimal sebesar saldo bebas tersisa.'
                    : 'Cari reservasi gudang berstatus PENDING / PARTIAL menggunakan TTP-..., KPT-... lama, atau nama pelanggan.'}
                </p>
              </div>
              <button
                type="button"
                disabled={issuingCoupon}
                onClick={() => setIsIssueOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {loadingIssueReservation ? (
              <div className="py-12 text-center text-sm text-slate-500">
                <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-amber-500" />
                Memuat saldo reservasi terbaru...
              </div>
            ) : !issueReservation ? (
              <div className="space-y-3">
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={issueSearch}
                      onChange={(e) => setIssueSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          loadIssueCandidates(issueSearch);
                        }
                      }}
                      placeholder="Cari TTP-..., KPT-... lama, atau nama pelanggan..."
                      className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={searchingCandidates}
                    onClick={() => loadIssueCandidates(issueSearch)}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-900 dark:bg-white text-white dark:text-slate-900 disabled:opacity-60"
                  >
                    {searchingCandidates ? 'Mencari...' : 'Cari'}
                  </button>
                </div>

                <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                  {searchingCandidates ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto mb-1 text-amber-500" />
                      Mencari reservasi gudang aktif...
                    </div>
                  ) : issueCandidates.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                      Tidak ada reservasi gudang PENDING/PARTIAL yang cocok.
                    </div>
                  ) : (
                    issueCandidates.map((cand) => {
                      const availTotal = getReservationAvailableTotal(cand);
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          disabled={availTotal <= 0}
                          onClick={() => handleSelectCandidate(cand)}
                          className="w-full text-left px-4 py-3 hover:bg-amber-50/70 dark:hover:bg-slate-800/60 transition-colors flex items-center justify-between gap-3 disabled:opacity-50"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono font-black text-amber-700 dark:text-amber-400 text-sm">
                                {cand.reservation_code}
                              </span>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300">
                                {cand.status}
                              </span>
                            </div>
                            <div className="text-xs font-bold text-slate-900 dark:text-white truncate mt-0.5">
                              {cand.customer_name}
                              {cand.customer_phone ? ` • ${cand.customer_phone}` : ''}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {cand.site_name || cand.site_code || 'Gudang'}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-xs font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                              {formatStock(availTotal)} unit
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {availTotal > 0 ? 'Tersedia kupon' : 'Terkunci kupon aktif'}
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 border border-slate-200 dark:border-slate-700">
                  <div className="space-y-0.5">
                    <div>
                      Pelanggan: <span className="font-bold text-slate-900 dark:text-white">{issueReservation.customer_name}</span> • Status:{' '}
                      <span className="font-bold text-blue-700 dark:text-blue-300">{issueReservation.status}</span>
                    </div>
                    <div className="text-slate-500 dark:text-slate-400">
                      Gudang: <span className="font-semibold text-slate-800 dark:text-slate-200">{issueReservation.site_name || '-'}</span>
                      {issueOpenedFromCoupon ? ` • Dari kupon lama: ${issueOpenedFromCoupon.coupon_code}` : ''}
                    </div>
                  </div>
                  {!issueOpenedFromCoupon && (
                    <button
                      type="button"
                      onClick={() => setIssueReservation(null)}
                      className="text-xs font-bold text-amber-700 dark:text-amber-400 hover:underline"
                    >
                      Ganti Reservasi
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                      Nama Pengambil / Supir *
                    </label>
                    <input
                      type="text"
                      value={issueReceiverName}
                      onChange={(e) => setIssueReceiverName(e.target.value)}
                      placeholder="Contoh: Supir Budi"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                      Plat Kendaraan (Opsional)
                    </label>
                    <input
                      type="text"
                      value={issueVehiclePlate}
                      onChange={(e) => setIssueVehiclePlate(e.target.value)}
                      placeholder="Contoh: B 1234 XY"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                    Catatan Kupon (Opsional)
                  </label>
                  <input
                    type="text"
                    value={issueNotes}
                    onChange={(e) => setIssueNotes(e.target.value)}
                    placeholder="Contoh: Pengambilan sisa muatan tahap 2"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Jumlah Kupon per Barang (Satuan Dasar)
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        const maxMap: Record<string, string> = {};
                        for (const item of issueReservation.items || []) {
                          const avail = getItemAvailableForCoupon(item);
                          maxMap[item.id] = avail > 0 ? String(avail) : '0';
                        }
                        setIssueQtyByItem(maxMap);
                      }}
                      className="text-[11px] font-bold text-amber-700 dark:text-amber-400 hover:underline"
                    >
                      Isi Maksimal Semua Sisa
                    </button>
                  </div>

                  <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500">
                        <tr>
                          <th className="px-3 py-2 text-left">Barang</th>
                          <th className="px-3 py-2 text-right">Tersedia</th>
                          <th className="px-3 py-2 text-right w-36">Qty Kupon Baru</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {(issueReservation.items || []).map((item) => {
                          const avail = getItemAvailableForCoupon(item);
                          const locked = Math.max(0, Number(item.qty_active_coupons_base || 0));
                          const base = item.base_unit_name || item.unit_name;
                          return (
                            <tr key={item.id}>
                              <td className="px-3 py-2">
                                <div className="font-bold text-slate-900 dark:text-white">
                                  {item.product_name}
                                </div>
                                <div className="text-slate-500">
                                  {item.variant_name}
                                  {locked > 0 ? ` • Terkunci kupon aktif: ${formatStock(locked)} ${base}` : ''}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums font-semibold">
                                {formatStock(avail)} {base}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <input
                                  type="number"
                                  min={0}
                                  max={avail}
                                  step="any"
                                  disabled={avail <= 0}
                                  value={issueQtyByItem[item.id] ?? '0'}
                                  onChange={(e) =>
                                    setIssueQtyByItem((prev) => ({
                                      ...prev,
                                      [item.id]: e.target.value,
                                    }))
                                  }
                                  className="w-24 px-2.5 py-1.5 text-right rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold tabular-nums text-slate-900 dark:text-white disabled:opacity-50"
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    disabled={issuingCoupon}
                    onClick={() => setIsIssueOpen(false)}
                    className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    disabled={issuingCoupon}
                    onClick={handleSubmitIssueCoupon}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-60"
                  >
                    {issuingCoupon && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Terbitkan Kupon KPT</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

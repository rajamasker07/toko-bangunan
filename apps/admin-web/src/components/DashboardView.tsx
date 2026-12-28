import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  FolderTree,
  Layers,
  Loader2,
  MessageCircle,
  Package,
  PlusCircle,
  QrCode,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Store,
  Ticket,
  TrendingDown,
  Truck,
  Warehouse,
} from 'lucide-react';
import type {
  DailyStockFlowPoint,
  DashboardSummary,
  GoodsReceiptSummaryStats,
  MarginAlertItem,
  Product,
  ReservationPickupCoupon,
  ReservationPickupCouponSummary,
  StockAlertItem,
  StockAlertSeverity,
  StockAlertsResponse,
  StockMovement,
  StockOpnameSessionSummary,
  StockReservation,
  StorageSite,
  SupplierRestockGroup,
  VelocityOverviewResponse,
  WarehousePickupTicket,
  WarehousePickupTicketSummary,
} from '../types';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatRupiah, formatStock } from '../utils/format';
import { computeSiteVerificationProgress, sortStorageSites } from '../utils/siteStock';
import {
  buildSupplierRestockOrderMessage,
  buildWhatsAppUrl,
  pickBestSalesPhone,
} from '../utils/whatsapp';

type TriageCategoryId = 'pickup' | 'coupon' | 'opname' | 'reservation' | 'margin';
type MovementFilterGroup = 'ALL' | 'IN' | 'OUT' | 'OPNAME' | 'TRANSFER';

interface TriagePreviewRow {
  id: string;
  code: string;
  siteLabel: string;
  title: string;
  meta: string;
  ctaLabel: string;
  onClick: () => void;
}

interface DashboardViewProps {
  summary: DashboardSummary | null;
  loading: boolean;
  products?: Product[];
  storageSites?: StorageSite[];
  goodsReceiptSummary?: GoodsReceiptSummaryStats | null;
  inTransitTransferCount?: number;
  reservationAlerts?: {
    total_active?: number;
    overdue_count?: number;
    due_soon_count?: number;
    total_items_held?: number;
  } | null;
  opnameSummary?: {
    in_progress_count: number;
    pending_approval_count: number;
    flagged_items_pending_count: number;
    can_approve: boolean;
  } | null;
  pickupTicketSummary?: WarehousePickupTicketSummary | null;
  couponSummary?: ReservationPickupCouponSummary | null;
  onRefreshDashboard?: () => void;
  onOpenCreateProduct: () => void;
  onOpenStockAdjust: (variantId?: string) => void;
  onNavigateToProducts: (filterStatus?: string) => void;
  onNavigateToStockAlerts?: () => void;
  onNavigateToGoodsReceipts?: () => void;
  onNavigateToStockTransfers?: () => void;
  onNavigateToMovements: () => void;
  onNavigateToReservations?: () => void;
  onNavigateToPricing?: () => void;
  onNavigateToOpname?: (statusFilter?: string) => void;
  onNavigateToPickupTickets?: (siteId?: string) => void;
  onNavigateToReservationCoupons?: (siteId?: string) => void;
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const MOVEMENT_IN_TYPES = new Set([
  'RESTOCK_IN',
  'PURCHASE_RESTOCK',
  'RETURN_IN',
  'INITIAL_STOCK',
  'STOCK_TRANSFER_IN',
  'GOODS_ISSUE_VOID',
  'RESERVATION_RELEASE',
]);

const MOVEMENT_OUT_TYPES = new Set([
  'SALE_DEDUCT',
  'RESERVATION_PICKUP',
  'GOODS_ISSUE_INTERNAL',
  'DAMAGED_EXPIRED',
  'RETURN_OUT',
  'STOCK_TRANSFER_OUT',
  'RESERVATION_HOLD',
]);

const MOVEMENT_OPNAME_TYPES = new Set(['STOCK_OPNAME', 'MANUAL_ADJUSTMENT']);
const MOVEMENT_TRANSFER_TYPES = new Set(['STOCK_TRANSFER_IN', 'STOCK_TRANSFER_OUT']);

const MOVEMENT_LABELS: Record<string, string> = {
  INITIAL_STOCK: 'Stok Awal',
  PURCHASE_RESTOCK: 'Barang Masuk',
  RESTOCK_IN: 'Barang Masuk',
  SALE_DEDUCT: 'Penjualan',
  RESERVATION_HOLD: 'Hold Titipan',
  RESERVATION_PICKUP: 'Ambil Titipan',
  RESERVATION_RELEASE: 'Rilis Titipan',
  STOCK_OPNAME: 'Opname Fisik',
  MANUAL_ADJUSTMENT: 'Koreksi Manual',
  DAMAGED_EXPIRED: 'Rusak / Pecah',
  RETURN_IN: 'Retur Masuk',
  RETURN_OUT: 'Retur Keluar',
  GOODS_ISSUE_INTERNAL: 'Keluar Internal',
  GOODS_ISSUE_VOID: 'Batal Keluar',
  STOCK_TRANSFER_IN: 'Transfer Masuk',
  STOCK_TRANSFER_OUT: 'Transfer Keluar',
  VARIANT_MOVED: 'Pindah Produk',
};

function formatShortDay(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
    'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
  ];
  const m = Number(parts[1]) - 1;
  return `${Number(parts[2])} ${months[m] || parts[1]}`;
}

function getMovementBadgeLabel(type: string): string {
  return MOVEMENT_LABELS[type] || type;
}

function matchesMovementGroup(m: StockMovement, group: MovementFilterGroup): boolean {
  if (group === 'ALL') return true;
  if (group === 'IN') {
    return MOVEMENT_IN_TYPES.has(m.movement_type) || Number(m.quantity_change) > 0;
  }
  if (group === 'OUT') {
    return MOVEMENT_OUT_TYPES.has(m.movement_type) || Number(m.quantity_change) < 0;
  }
  if (group === 'OPNAME') {
    return MOVEMENT_OPNAME_TYPES.has(m.movement_type);
  }
  if (group === 'TRANSFER') {
    return MOVEMENT_TRANSFER_TYPES.has(m.movement_type);
  }
  return true;
}

const StockFlowSvgChart: React.FC<{
  points: DailyStockFlowPoint[];
  loading: boolean;
}> = ({ points, loading }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const maxVal = useMemo(() => {
    let max = 0;
    for (const p of points) {
      const outTotal = (p.demand_outflow_qty || 0) + (p.non_sale_outflow_qty || 0);
      max = Math.max(max, p.inflow_qty || 0, outTotal);
    }
    return max > 0 ? max : 10;
  }, [points]);

  if (loading && points.length === 0) {
    return (
      <div className="h-[220px] flex items-center justify-center text-xs text-slate-400">
        <Loader2 className="w-5 h-5 animate-spin mr-2 text-amber-500" />
        Memuat grafik arus pergerakan stok...
      </div>
    );
  }

  if (points.length === 0) {
    return (
      <div className="h-[220px] flex items-center justify-center text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">
        Belum ada data mutasi harian untuk lokasi dan periode ini.
      </div>
    );
  }

  const width = 620;
  const height = 195;
  const padLeft = 40;
  const padRight = 10;
  const padTop = 14;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const groupW = plotW / points.length;
  const barW = Math.min(18, Math.max(6, groupW * 0.32));
  const labelEvery = points.length > 10 ? 2 : 1;

  const activePoint =
    hoveredIdx !== null && points[hoveredIdx]
      ? points[hoveredIdx]
      : points[points.length - 1];
  const activeIn = activePoint ? Number(activePoint.inflow_qty || 0) : 0;
  const activeOut = activePoint
    ? Number(activePoint.demand_outflow_qty || 0) + Number(activePoint.non_sale_outflow_qty || 0)
    : 0;
  const activeNet = activeIn - activeOut;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 text-xs">
        <div className="flex items-center gap-3 flex-wrap">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
            Masuk
          </span>
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" />
            Keluar
          </span>
        </div>
        {activePoint && (
          <div className="font-mono text-[11px] sm:text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-2 flex-wrap">
            <span className="text-slate-500 dark:text-slate-400">
              {formatShortDay(activePoint.date)}:
            </span>
            <span className="text-emerald-600 dark:text-emerald-400">
              +{formatStock(activeIn)}
            </span>
            <span className="text-amber-600 dark:text-amber-400">
              -{formatStock(activeOut)}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                activeNet >= 0
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
              }`}
            >
              Net {activeNet >= 0 ? `+${formatStock(activeNet)}` : formatStock(activeNet)}
            </span>
          </div>
        )}
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[440px] h-auto select-none"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {[0, 0.5, 1].map((ratio) => {
            const y = padTop + plotH * (1 - ratio);
            const tickVal = Math.round(maxVal * ratio);
            return (
              <g key={ratio}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  className="stroke-slate-200 dark:stroke-slate-800"
                  strokeDasharray="3 3"
                />
                <text
                  x={padLeft - 6}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  className="fill-slate-400 dark:fill-slate-500 font-mono"
                >
                  {tickVal}
                </text>
              </g>
            );
          })}

          {points.map((pt, idx) => {
            const inQty = Number(pt.inflow_qty || 0);
            const outQty = Number(pt.demand_outflow_qty || 0) + Number(pt.non_sale_outflow_qty || 0);
            const cx = padLeft + idx * groupW + groupW / 2;
            const hIn = inQty > 0 ? Math.max(3, (inQty / maxVal) * plotH) : 0;
            const hOut = outQty > 0 ? Math.max(3, (outQty / maxVal) * plotH) : 0;
            const yIn = padTop + plotH - hIn;
            const yOut = padTop + plotH - hOut;
            const isHovered = hoveredIdx === idx;

            return (
              <g
                key={pt.date}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIdx(idx)}
                onClick={() => setHoveredIdx(idx)}
              >
                <rect
                  x={padLeft + idx * groupW}
                  y={padTop}
                  width={groupW}
                  height={plotH}
                  rx="4"
                  className={
                    isHovered
                      ? 'fill-amber-500/10 dark:fill-amber-400/10'
                      : 'fill-transparent'
                  }
                />
                <rect
                  x={cx - barW - 1.5}
                  y={yIn}
                  width={barW}
                  height={hIn}
                  rx="3"
                  className="fill-emerald-500 transition-all"
                  opacity={hoveredIdx === null || isHovered ? 0.92 : 0.45}
                />
                <rect
                  x={cx + 1.5}
                  y={yOut}
                  width={barW}
                  height={hOut}
                  rx="3"
                  className="fill-amber-500 transition-all"
                  opacity={hoveredIdx === null || isHovered ? 0.95 : 0.45}
                />
                {(idx % labelEvery === 0 || idx === points.length - 1) && (
                  <text
                    x={cx}
                    y={height - 8}
                    textAnchor="middle"
                    fontSize="11"
                    className={
                      isHovered
                        ? 'fill-slate-900 dark:fill-white font-bold'
                        : 'fill-slate-400 dark:fill-slate-500'
                    }
                  >
                    {formatShortDay(pt.date)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

export const DashboardView: React.FC<DashboardViewProps> = ({
  summary: parentSummary,
  loading: parentLoading,
  products = [],
  storageSites = [],
  goodsReceiptSummary,
  inTransitTransferCount = 0,
  reservationAlerts,
  opnameSummary,
  pickupTicketSummary,
  couponSummary,
  onRefreshDashboard,
  onOpenCreateProduct,
  onOpenStockAdjust,
  onNavigateToProducts,
  onNavigateToStockAlerts,
  onNavigateToGoodsReceipts,
  onNavigateToStockTransfers,
  onNavigateToMovements,
  onNavigateToReservations,
  onNavigateToPricing,
  onNavigateToOpname,
  onNavigateToPickupTickets,
  onNavigateToReservationCoupons,
  showToast,
}) => {
  const { can } = useAuth();
  const canCreateProduct = can('products:create');
  const canAdjustStock = can('stock:adjust');
  const canReadStock = can('stock:read');
  const canViewPricingAnalytics = can('pricing:analytics');
  const canReadOrders = can('orders:read');
  const canReadReservations = can('reservations:read');

  // Zone 1: Adaptive Hybrid Site Switcher state
  const [selectedSiteId, setSelectedSiteId] = useState<string>('');
  const [sitePopoverOpen, setSitePopoverOpen] = useState<boolean>(false);
  const [siteSearch, setSiteSearch] = useState<string>('');
  const [sitePopoverOnlyAlerts, setSitePopoverOnlyAlerts] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date>(() => new Date());
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const siteSelectorRef = useRef<HTMLDivElement>(null);
  const siteSearchInputRef = useRef<HTMLInputElement>(null);

  // Local site-scoped summary override
  const [siteSummary, setSiteSummary] = useState<DashboardSummary | null>(null);
  const [loadingSiteSummary, setLoadingSiteSummary] = useState<boolean>(false);

  // Zone 2: Unified Action & Triage Center state
  const [activeTriageId, setActiveTriageId] = useState<TriageCategoryId>('pickup');
  const [triageExpanded, setTriageExpanded] = useState<boolean>(true);
  const [triagePreviewItems, setTriagePreviewItems] = useState<TriagePreviewRow[]>([]);
  const [loadingTriagePreview, setLoadingTriagePreview] = useState<boolean>(false);

  // Zone 4: Stock Flow Chart & Velocity state
  const [chartRange, setChartRange] = useState<7 | 14>(7);
  const [velocityData, setVelocityData] = useState<VelocityOverviewResponse | null>(null);
  const [loadingVelocity, setLoadingVelocity] = useState<boolean>(false);

  // Zone 5A: Restock Watchlist state
  const [stockTab, setStockTab] = useState<'item' | 'supplier'>('item');
  const [stockSeverityFilter, setStockSeverityFilter] = useState<'ALL' | StockAlertSeverity>('ALL');
  const [stockAlertsData, setStockAlertsData] = useState<StockAlertsResponse | null>(null);
  const [loadingAlerts, setLoadingAlerts] = useState<boolean>(false);

  // Zone 5B: Live Movements state
  const [movementGroup, setMovementGroup] = useState<MovementFilterGroup>('ALL');
  const [movementSearch, setMovementSearch] = useState<string>('');
  const [debouncedMovementSearch, setDebouncedMovementSearch] = useState<string>('');
  const [liveMovements, setLiveMovements] = useState<StockMovement[] | null>(null);
  const [loadingMovements, setLoadingMovements] = useState<boolean>(false);

  // Active summary (uses site-specific summary when a site is selected)
  const summary = selectedSiteId ? siteSummary || parentSummary : parentSummary;
  const isInitialLoading = parentLoading && !parentSummary;

  // Sorted active sites for Adaptive Hybrid Site Switcher
  const activeSites = useMemo(
    () => sortStorageSites(storageSites.filter((s) => s.is_active !== false)),
    [storageSites]
  );

  const siteVerificationProgress = useMemo(() => {
    const all = computeSiteVerificationProgress(products, storageSites);
    if (selectedSiteId) {
      return all.filter((entry) => entry.site_id === selectedSiteId);
    }
    return all;
  }, [products, storageSites, selectedSiteId]);

  const totalVerificationStats = useMemo(() => {
    let verified = 0;
    let unverified = 0;
    for (const entry of siteVerificationProgress) {
      verified += entry.verified_count;
      unverified += entry.unverified_count;
    }
    const total = verified + unverified;
    return {
      verified,
      unverified,
      total,
      progressPct: total > 0 ? Math.round((verified / total) * 100) : 0,
    };
  }, [siteVerificationProgress]);

  // Per-site active workload map (PKP + KPT pending counts)
  const siteTaskCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of pickupTicketSummary?.by_site || []) {
      map.set(
        row.site_id,
        (map.get(row.site_id) || 0) +
          (row.pending_pickup_count || 0) +
          (row.partial_pickup_count || 0)
      );
    }
    for (const row of couponSummary?.by_site || []) {
      map.set(row.site_id, (map.get(row.site_id) || 0) + (row.pending_pickup_count || 0));
    }
    return map;
  }, [pickupTicketSummary, couponSummary]);

  const mainStoreSite = useMemo(
    () => activeSites.find((s) => s.site_type === 'MAIN_STORE') || activeSites[0] || null,
    [activeSites]
  );

  const warehouseSites = useMemo(
    () =>
      mainStoreSite ? activeSites.filter((s) => s.id !== mainStoreSite.id) : activeSites,
    [activeSites, mainStoreSite]
  );

  const selectedSite = useMemo(
    () => activeSites.find((s) => s.id === selectedSiteId) || null,
    [activeSites, selectedSiteId]
  );

  const warehousesWithTasksCount = useMemo(
    () => warehouseSites.filter((w) => (siteTaskCountMap.get(w.id) || 0) > 0).length,
    [warehouseSites, siteTaskCountMap]
  );

  // Close site popover on click outside or Escape
  useEffect(() => {
    if (!sitePopoverOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (siteSelectorRef.current && !siteSelectorRef.current.contains(e.target as Node)) {
        setSitePopoverOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSitePopoverOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    const t = window.setTimeout(() => siteSearchInputRef.current?.focus(), 20);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.clearTimeout(t);
    };
  }, [sitePopoverOpen]);

  // Debounce movement search
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedMovementSearch(movementSearch.trim());
    }, 300);
    return () => window.clearTimeout(t);
  }, [movementSearch]);

  // Fetch site-specific summary when selectedSiteId changes
  const fetchSiteSummary = useCallback(async (siteId: string) => {
    if (!siteId) {
      setSiteSummary(null);
      return;
    }
    try {
      setLoadingSiteSummary(true);
      const res = await api.getDashboardSummary(siteId);
      setSiteSummary(res);
    } catch {
      setSiteSummary(null);
    } finally {
      setLoadingSiteSummary(false);
    }
  }, []);

  useEffect(() => {
    if (selectedSiteId) {
      fetchSiteSummary(selectedSiteId);
    } else {
      setSiteSummary(null);
    }
  }, [selectedSiteId, fetchSiteSummary]);

  // Fetch Velocity & Daily Flow Trend (Zone 4)
  const fetchVelocity = useCallback(async () => {
    if (!canReadStock && !can('dashboard:read')) return;
    try {
      setLoadingVelocity(true);
      const data = await api.getStockVelocity({
        days: chartRange,
        siteId: selectedSiteId || undefined,
        limit: 1,
      });
      setVelocityData(data);
    } catch {
      setVelocityData(null);
    } finally {
      setLoadingVelocity(false);
    }
  }, [can, canReadStock, chartRange, selectedSiteId]);

  useEffect(() => {
    fetchVelocity();
  }, [fetchVelocity]);

  // Fetch Stock Alerts (Zone 5A)
  const fetchStockAlerts = useCallback(async () => {
    if (!canReadStock && !can('products:read') && !can('dashboard:read')) return;
    try {
      setLoadingAlerts(true);
      const data = await api.getStockAlerts({
        siteId: selectedSiteId || undefined,
        limit: 40,
      });
      setStockAlertsData(data);
    } catch {
      setStockAlertsData(null);
    } finally {
      setLoadingAlerts(false);
    }
  }, [can, canReadStock, selectedSiteId]);

  useEffect(() => {
    fetchStockAlerts();
  }, [fetchStockAlerts]);

  // Fetch Live Movements (Zone 5B)
  const fetchLiveMovements = useCallback(async () => {
    if (!canReadStock) return;
    if (!selectedSiteId && movementGroup === 'ALL' && !debouncedMovementSearch) {
      setLiveMovements(null);
      return;
    }
    try {
      setLoadingMovements(true);
      const res = await api.getStockMovements({
        siteId: selectedSiteId || undefined,
        search: debouncedMovementSearch || undefined,
        limit: 40,
      });
      setLiveMovements(res.items || []);
    } catch {
      setLiveMovements(null);
    } finally {
      setLoadingMovements(false);
    }
  }, [canReadStock, debouncedMovementSearch, movementGroup, selectedSiteId]);

  useEffect(() => {
    fetchLiveMovements();
  }, [fetchLiveMovements]);

  // Manual Refresh Handler
  const handleManualRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      onRefreshDashboard?.();
      await Promise.all([
        selectedSiteId ? fetchSiteSummary(selectedSiteId) : Promise.resolve(),
        fetchVelocity(),
        fetchStockAlerts(),
        fetchLiveMovements(),
      ]);
      setLastSyncedAt(new Date());
      showToast?.('Data ringkasan dashboard berhasil diperbarui', 'success');
    } finally {
      setIsRefreshing(false);
    }
  }, [
    fetchLiveMovements,
    fetchSiteSummary,
    fetchStockAlerts,
    fetchVelocity,
    onRefreshDashboard,
    selectedSiteId,
    showToast,
  ]);

  // Site-aware counts for Pickup Tickets & KPT Coupons
  const sitePickupPendingCount = useMemo(() => {
    if (!pickupTicketSummary) return 0;
    if (!selectedSiteId) {
      return (
        (pickupTicketSummary.pending_pickup_count || 0) +
        (pickupTicketSummary.partial_pickup_count || 0)
      );
    }
    const siteSummary = pickupTicketSummary.by_site.find((s) => s.site_id === selectedSiteId);
    return (
      (siteSummary?.pending_pickup_count || 0) +
      (siteSummary?.partial_pickup_count || 0)
    );
  }, [pickupTicketSummary, selectedSiteId]);

  const sitePickupCompletedTodayCount = useMemo(() => {
    if (!pickupTicketSummary) return 0;
    if (!selectedSiteId) return pickupTicketSummary.completed_today_count || 0;
    return (
      pickupTicketSummary.by_site.find((s) => s.site_id === selectedSiteId)
        ?.completed_today_count || 0
    );
  }, [pickupTicketSummary, selectedSiteId]);

  const siteCouponPendingCount = useMemo(() => {
    if (!couponSummary) return 0;
    if (!selectedSiteId) return couponSummary.pending_pickup_count || 0;
    return (
      couponSummary.by_site.find((s) => s.site_id === selectedSiteId)
        ?.pending_pickup_count || 0
    );
  }, [couponSummary, selectedSiteId]);

  const siteCouponCompletedTodayCount = useMemo(() => {
    if (!couponSummary) return 0;
    if (!selectedSiteId) return couponSummary.completed_today_count || 0;
    return (
      couponSummary.by_site.find((s) => s.site_id === selectedSiteId)
        ?.completed_today_count || 0
    );
  }, [couponSummary, selectedSiteId]);

  // Zone 2: Triage Categories
  const triageCategories = useMemo(() => {
    const list: Array<{
      id: TriageCategoryId;
      title: string;
      count: number;
      badgeLabel: string;
      desc: string;
      activeClass: string;
      badgeClass: string;
    }> = [];

    if (canReadOrders) {
      list.push({
        id: 'pickup',
        title: 'Struk Ambil (PKP)',
        count: sitePickupPendingCount,
        badgeLabel: `${sitePickupPendingCount} PKP`,
        desc: 'Sudah bayar di kasir, menunggu muat gudang',
        activeClass:
          'border-amber-500/60 bg-amber-500/10 dark:bg-amber-500/15 ring-1 ring-amber-500/40',
        badgeClass: 'bg-amber-600 text-white',
      });
    }

    if (canReadReservations) {
      list.push({
        id: 'coupon',
        title: 'Kupon Titipan (KPT)',
        count: siteCouponPendingCount,
        badgeLabel: `${siteCouponPendingCount} KPT`,
        desc: 'Kupon pengambilan parsial menunggu scan',
        activeClass:
          'border-sky-500/60 bg-sky-500/10 dark:bg-sky-500/15 ring-1 ring-sky-500/40',
        badgeClass: 'bg-sky-600 text-white',
      });
    }

    if (canReadStock) {
      const pendingOpname = opnameSummary?.pending_approval_count || 0;
      const flagged = opnameSummary?.flagged_items_pending_count || 0;
      list.push({
        id: 'opname',
        title: 'Approval Opname',
        count: pendingOpname,
        badgeLabel: `${pendingOpname} Sesi`,
        desc:
          flagged > 0
            ? `${flagged} item lewat ambang toleransi`
            : 'Tinjau hasil hitung fisik gudang',
        activeClass:
          'border-rose-500/60 bg-rose-500/10 dark:bg-rose-500/15 ring-1 ring-rose-500/40',
        badgeClass: 'bg-rose-600 text-white',
      });
    }

    if (canReadReservations) {
      const overdue = reservationAlerts?.overdue_count || 0;
      const dueSoon = reservationAlerts?.due_soon_count || 0;
      const total = overdue + dueSoon;
      list.push({
        id: 'reservation',
        title: 'Titipan Jatuh Tempo',
        count: total,
        badgeLabel: overdue > 0 ? `${overdue} Lewat` : `${dueSoon} H-2`,
        desc:
          total > 0
            ? `${overdue} lewat batas • ${dueSoon} jatuh tempo H-2`
            : 'Tidak ada titipan jatuh tempo',
        activeClass:
          'border-rose-500/60 bg-rose-500/10 dark:bg-rose-500/15 ring-1 ring-rose-500/40',
        badgeClass: overdue > 0 ? 'bg-rose-600 text-white' : 'bg-amber-500 text-slate-950',
      });
    }

    if (canViewPricingAnalytics) {
      const marginCount = summary?.critical_margin_count || 0;
      list.push({
        id: 'margin',
        title: 'Margin Kritis / Rugi',
        count: marginCount,
        badgeLabel: `${marginCount} SKU`,
        desc: 'Harga jual di bawah margin aman / modal',
        activeClass:
          'border-amber-500/60 bg-amber-500/10 dark:bg-amber-500/15 ring-1 ring-amber-500/40',
        badgeClass: 'bg-rose-600 text-white',
      });
    }

    return list;
  }, [
    canReadOrders,
    canReadReservations,
    canReadStock,
    canViewPricingAnalytics,
    opnameSummary,
    reservationAlerts,
    siteCouponPendingCount,
    sitePickupPendingCount,
    summary?.critical_margin_count,
  ]);

  const activeAlertsTotalCount = useMemo(
    () => triageCategories.reduce((sum, cat) => sum + cat.count, 0),
    [triageCategories]
  );

  const lastAutoSelectedSiteRef = useRef<string | null>(null);

  // Auto-select first non-zero triage tab once per site selection (never override manual clicks)
  useEffect(() => {
    if (triageCategories.length === 0) return;
    const current = triageCategories.find((c) => c.id === activeTriageId);
    if (!current) {
      const firstActive = triageCategories.find((c) => c.count > 0) || triageCategories[0];
      setActiveTriageId(firstActive.id);
      return;
    }
    if (lastAutoSelectedSiteRef.current !== selectedSiteId && activeAlertsTotalCount > 0) {
      lastAutoSelectedSiteRef.current = selectedSiteId;
      if (current.count === 0) {
        const firstActive = triageCategories.find((c) => c.count > 0);
        if (firstActive && firstActive.id !== activeTriageId) {
          setActiveTriageId(firstActive.id);
        }
      }
    }
  }, [activeAlertsTotalCount, activeTriageId, selectedSiteId, triageCategories]);

  // Lazy fetch inline preview rows for the active triage tab
  useEffect(() => {
    if (!triageExpanded || activeAlertsTotalCount === 0) {
      setTriagePreviewItems([]);
      return;
    }

    const activeCat = triageCategories.find((c) => c.id === activeTriageId);
    if (!activeCat || activeCat.count === 0) {
      setTriagePreviewItems([]);
      return;
    }

    let cancelled = false;
    const loadPreview = async () => {
      setLoadingTriagePreview(true);
      try {
        let rows: TriagePreviewRow[] = [];

        if (activeTriageId === 'pickup' && canReadOrders) {
          const res = await api
            .getPickupTickets({
              status: 'PENDING_PICKUP,PARTIAL_PICKUP',
              siteId: selectedSiteId || undefined,
              limit: 4,
            })
            .catch(() => null);
          rows = (res?.data || []).map((t: WarehousePickupTicket) => ({
            id: t.id,
            code: t.ticket_code,
            siteLabel: t.site_name || t.site_code || 'Gudang',
            title: t.customer_name || t.queue_code || 'Pelanggan Kasir',
            meta: `${t.items?.length || 0} item${
              t.status === 'PARTIAL_PICKUP' ? ` • Diambil sebagian (Trip ${t.trip_count || t.handovers?.length || 1})` : ''
            } • ${formatDate(t.created_at)}`,
            ctaLabel: 'Pantau PKP',
            onClick: () => onNavigateToPickupTickets?.(t.site_id),
          }));
        } else if (activeTriageId === 'coupon' && canReadReservations) {
          const res = await api
            .getReservationCoupons({
              status: 'PENDING_PICKUP',
              siteId: selectedSiteId || undefined,
              limit: 4,
            })
            .catch(() => null);
          rows = (res?.data || []).map((c: ReservationPickupCoupon) => ({
            id: c.id,
            code: c.coupon_code,
            siteLabel: c.site_name || c.site_code || 'Gudang',
            title: `${c.customer_name || c.receiver_name} (${c.items?.length || 0} item)`,
            meta: `Berakhir: ${formatDate(c.expires_at)}`,
            ctaLabel: 'Pantau KPT',
            onClick: () => onNavigateToReservationCoupons?.(c.site_id),
          }));
        } else if (activeTriageId === 'opname' && canReadStock) {
          const res = await api
            .getOpnameSessions({
              status: 'PENDING_APPROVAL',
              siteId: selectedSiteId || undefined,
              limit: 4,
            })
            .catch(() => null);
          rows = (res?.items || []).map((s: StockOpnameSessionSummary) => ({
            id: s.id,
            code: s.session_code,
            siteLabel: s.site_name || s.site_code || 'Global',
            title: s.title,
            meta: `${s.counted_items}/${s.total_items} dihitung • ${s.items_requiring_approval ?? 0} selisih lewat ambang`,
            ctaLabel: 'Tinjau Opname',
            onClick: () => onNavigateToOpname?.('PENDING_APPROVAL'),
          }));
        } else if (activeTriageId === 'reservation' && canReadReservations) {
          const res = await api
            .getReservations({
              deadlineStatus: 'overdue',
              siteId: selectedSiteId || undefined,
              limit: 4,
            })
            .catch(() => null);
          rows = (res?.items || []).map((r: StockReservation) => ({
            id: r.id,
            code: r.reservation_code,
            siteLabel: r.site_name || r.site_code || 'Gudang',
            title: `${r.customer_name} (${r.items?.length || 0} item)`,
            meta: `Batas ambil: ${formatDate(r.pickup_deadline)}`,
            ctaLabel: 'Kelola Titipan',
            onClick: () => onNavigateToReservations?.(),
          }));
        } else if (activeTriageId === 'margin' && canViewPricingAnalytics) {
          const res = await api.getPriceOverviewAnalytics().catch(() => null);
          rows = (res?.margin_alerts || []).slice(0, 4).map((m: MarginAlertItem) => ({
            id: `${m.variant_id}-${m.unit_name}`,
            code: m.sku || m.variant_sku || 'SKU',
            siteLabel: m.status === 'LOSS' ? 'RUGI' : 'KRITIS',
            title: `${m.product_name} — ${m.variant_name} (${m.unit_name})`,
            meta: `Jual ${formatRupiah(m.sell_price)}${
              m.buy_price !== null ? ` • Modal ${formatRupiah(m.buy_price)}` : ''
            }`,
            ctaLabel: 'Tinjau Harga',
            onClick: () => onNavigateToPricing?.(),
          }));
        }

        if (!cancelled) {
          setTriagePreviewItems(rows);
        }
      } finally {
        if (!cancelled) setLoadingTriagePreview(false);
      }
    };

    loadPreview();
    return () => {
      cancelled = true;
    };
  }, [
    activeAlertsTotalCount,
    activeTriageId,
    canReadOrders,
    canReadReservations,
    canReadStock,
    canViewPricingAnalytics,
    onNavigateToOpname,
    onNavigateToPickupTickets,
    onNavigateToPricing,
    onNavigateToReservationCoupons,
    onNavigateToReservations,
    selectedSiteId,
    triageCategories,
    triageExpanded,
  ]);

  // Popover filtered sites list
  const popoverSites = useMemo(() => {
    const q = siteSearch.trim().toLowerCase();
    return activeSites.filter((s) => {
      if (sitePopoverOnlyAlerts && (siteTaskCountMap.get(s.id) || 0) === 0) return false;
      if (!q) return true;
      return `${s.name} ${s.code}`.toLowerCase().includes(q);
    });
  }, [activeSites, sitePopoverOnlyAlerts, siteSearch, siteTaskCountMap]);

  // Restock Watchlist filtered items
  const filteredStockAlertItems = useMemo<StockAlertItem[]>(() => {
    const raw = stockAlertsData?.items || [];
    if (stockSeverityFilter === 'ALL') return raw;
    return raw.filter((item) => item.severity === stockSeverityFilter);
  }, [stockAlertsData, stockSeverityFilter]);

  const filteredSupplierGroups = useMemo<SupplierRestockGroup[]>(() => {
    const groups = stockAlertsData?.supplier_groups || [];
    if (stockSeverityFilter === 'ALL') return groups;
    return groups
      .map((g) => ({
        ...g,
        items: g.items.filter((it) => it.severity === stockSeverityFilter),
      }))
      .filter((g) => g.items.length > 0);
  }, [stockAlertsData, stockSeverityFilter]);

  // Filtered Live Movements
  const displayedMovements = useMemo(() => {
    const source = liveMovements ?? summary?.recent_movements ?? [];
    const filtered = source.filter((m) => matchesMovementGroup(m, movementGroup));
    return filtered.slice(0, 12);
  }, [liveMovements, movementGroup, summary?.recent_movements]);

  const handleOrderSupplierWa = (group: SupplierRestockGroup) => {
    const chosenSales = group.active_sales?.[0] || null;
    const bestSalesPhone = chosenSales ? pickBestSalesPhone(chosenSales) : null;
    const targetPhone = bestSalesPhone?.number || group.supplier_phone;
    if (!targetPhone) {
      showToast?.(
        `Belum ada nomor WhatsApp untuk ${group.supplier_name}. Lengkapi di Master Supplier.`,
        'info'
      );
      return;
    }
    const msg = buildSupplierRestockOrderMessage({
      supplierName: group.supplier_name,
      salesName: chosenSales?.name,
      items: group.items.map((it) => ({
        productName: it.product_name,
        variantName: it.variant_name,
        qty: Math.max(1, it.suggested_reorder_qty || Math.ceil(it.min_stock - it.available_stock)),
        baseUnit: it.base_unit,
        sku: it.sku,
      })),
    });
    const url = buildWhatsAppUrl(targetPhone, msg);
    if (!url) {
      showToast?.('Format nomor telepon supplier tidak valid untuk WhatsApp.', 'error');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  if (isInitialLoading || !summary) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-4 border-amber-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Memuat data ringkasan inventaris...
          </p>
        </div>
      </div>
    );
  }

  // Zone 3: KPI values
  const totalCriticalStock = (summary.low_stock_count || 0) + (summary.out_of_stock_count || 0);
  const totalQueueTickets = sitePickupPendingCount + siteCouponPendingCount;
  const completedTodayTotal = sitePickupCompletedTodayCount + siteCouponCompletedTodayCount;
  const velocitySum = velocityData?.summary;
  const totalVelocityAnalyzed = Math.max(
    1,
    (velocitySum?.fast_moving_count || 0) +
      (velocitySum?.medium_moving_count || 0) +
      (velocitySum?.slow_moving_count || 0) +
      (velocitySum?.dead_stock_count || 0)
  );

  const velPct = (count: number) =>
    velocitySum ? Math.round((count / totalVelocityAnalyzed) * 100) : 0;

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* ZONA 1: Compact Command Header & Adaptive Hybrid Site Switcher */}
      <header className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Live Operasional
            </span>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Sinkron: {lastSyncedAt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
            </span>
            {selectedSite && (
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20">
                Filter: {selectedSite.name} ({selectedSite.code})
              </span>
            )}
            {loadingSiteSummary && (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500" />
            )}
          </div>
          <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Pusat Kendali Operasional Toko &amp; Gudang
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Pantau antrean gudang, stok kritis, pergerakan harian, dan log mutasi secara instan lintas lokasi.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Adaptive Hybrid Site Switcher (Inline Pills for <=3, Pinned + Searchable Popover for 4+ sites) */}
          {activeSites.length > 0 && (
            <div
              ref={siteSelectorRef}
              className="relative flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              {activeSites.length <= 3 ? (
                <>
                  <button
                    type="button"
                    onClick={() => setSelectedSiteId('')}
                    className={`px-3 py-1.5 rounded-lg transition-all whitespace-nowrap ${
                      !selectedSiteId
                        ? 'bg-amber-600 text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    Semua Lokasi ({activeSites.length})
                  </button>
                  {activeSites.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSelectedSiteId(s.id)}
                      className={`px-3 py-1.5 rounded-lg transition-all whitespace-nowrap flex items-center gap-1.5 ${
                        selectedSiteId === s.id
                          ? 'bg-amber-600 text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {s.site_type === 'MAIN_STORE' ? (
                        <Store className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Warehouse className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{s.name}</span>
                    </button>
                  ))}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSiteId('');
                      setSitePopoverOpen(false);
                    }}
                    className={`px-2.5 sm:px-3 py-1.5 rounded-lg transition-all whitespace-nowrap ${
                      !selectedSiteId
                        ? 'bg-amber-600 text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    Semua ({activeSites.length})
                  </button>

                  {mainStoreSite && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSiteId(mainStoreSite.id);
                        setSitePopoverOpen(false);
                      }}
                      className={`px-2.5 sm:px-3 py-1.5 rounded-lg transition-all whitespace-nowrap flex items-center gap-1.5 ${
                        selectedSiteId === mainStoreSite.id
                          ? 'bg-amber-600 text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Store className="w-3.5 h-3.5 shrink-0" />
                      <span className="max-w-[110px] truncate">{mainStoreSite.name}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setSitePopoverOpen((prev) => !prev)}
                    className={`px-2.5 sm:px-3 py-1.5 rounded-lg transition-all whitespace-nowrap flex items-center gap-1.5 border ${
                      selectedSite && mainStoreSite && selectedSite.id !== mainStoreSite.id
                        ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-amber-500/60'
                    }`}
                  >
                    <Warehouse className="w-3.5 h-3.5 shrink-0" />
                    {selectedSite && mainStoreSite && selectedSite.id !== mainStoreSite.id ? (
                      <>
                        <span className="max-w-[120px] truncate">{selectedSite.name}</span>
                        <span className="opacity-85 font-mono text-[10px]">
                          ({selectedSite.code})
                        </span>
                      </>
                    ) : (
                      <>
                        <span>Pilih Gudang ({warehouseSites.length})</span>
                        {warehousesWithTasksCount > 0 && (
                          <span className="px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[10px] font-extrabold">
                            {warehousesWithTasksCount} Aktif
                          </span>
                        )}
                      </>
                    )}
                    <ChevronDown
                      className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                        sitePopoverOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {sitePopoverOpen && (
                    <div className="absolute right-0 sm:left-auto top-full mt-2 z-40 w-72 sm:w-80 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden">
                      <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                            Pilih Lokasi Operasional
                          </span>
                          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            {activeSites.length} Lokasi
                          </span>
                        </div>
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                          <input
                            ref={siteSearchInputRef}
                            type="text"
                            value={siteSearch}
                            onChange={(e) => setSiteSearch(e.target.value)}
                            placeholder="Cari nama atau kode gudang..."
                            className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-amber-500"
                          />
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setSitePopoverOnlyAlerts(false)}
                            className={`px-2 py-0.5 rounded-md font-bold transition-colors ${
                              !sitePopoverOnlyAlerts
                                ? 'bg-amber-600 text-white'
                                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            Semua
                          </button>
                          <button
                            type="button"
                            onClick={() => setSitePopoverOnlyAlerts(true)}
                            className={`px-2 py-0.5 rounded-md font-bold transition-colors ${
                              sitePopoverOnlyAlerts
                                ? 'bg-amber-600 text-white'
                                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            Ada Antrean
                          </button>
                        </div>
                      </div>

                      <div className="max-h-64 overflow-y-auto p-1.5 space-y-1">
                        {!siteSearch.trim() && !sitePopoverOnlyAlerts && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedSiteId('');
                              setSitePopoverOpen(false);
                            }}
                            className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-left text-xs transition-colors ${
                              !selectedSiteId
                                ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200 font-bold ring-1 ring-amber-500/30'
                                : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold'
                            }`}
                          >
                            <span>Semua Lokasi Gabungan ({activeSites.length})</span>
                            {!selectedSiteId && <Check className="w-3.5 h-3.5 text-amber-600" />}
                          </button>
                        )}

                        {popoverSites.length === 0 ? (
                          <div className="p-4 text-center text-xs text-slate-400">
                            Tidak ada lokasi yang cocok.
                          </div>
                        ) : (
                          (['MAIN_STORE', 'WAREHOUSE'] as const).map((typeKey) => {
                            const group = popoverSites.filter((s) => s.site_type === typeKey);
                            if (group.length === 0) return null;
                            return (
                              <div key={typeKey} className="space-y-0.5 pt-1">
                                <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                                  {typeKey === 'MAIN_STORE'
                                    ? 'Toko Utama'
                                    : `Daftar Gudang (${group.length})`}
                                </div>
                                {group.map((s) => {
                                  const taskCount = siteTaskCountMap.get(s.id) || 0;
                                  const isSelected = selectedSiteId === s.id;
                                  return (
                                    <button
                                      key={s.id}
                                      type="button"
                                      onClick={() => {
                                        setSelectedSiteId(s.id);
                                        setSitePopoverOpen(false);
                                      }}
                                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-xs transition-colors ${
                                        isSelected
                                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200 font-bold ring-1 ring-amber-500/30'
                                          : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                                      }`}
                                    >
                                      <div className="min-w-0">
                                        <div className="flex items-center gap-1.5 truncate">
                                          {typeKey === 'MAIN_STORE' ? (
                                            <Store className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                                          ) : (
                                            <Warehouse className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                                          )}
                                          <span className="truncate">{s.name}</span>
                                        </div>
                                        <div className="text-[10px] font-mono text-slate-400 pl-5">
                                          {s.code}
                                        </div>
                                      </div>
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        {taskCount > 0 ? (
                                          <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-extrabold tabular-nums">
                                            {taskCount} Tugas
                                          </span>
                                        ) : (
                                          <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                                            Aman
                                          </span>
                                        )}
                                        {isSelected && (
                                          <Check className="w-3.5 h-3.5 text-amber-600" />
                                        )}
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isRefreshing}
            title="Muat Ulang Data Dashboard"
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-amber-500/60 transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-amber-500' : ''}`} />
          </button>

          {canAdjustStock && (
            <button
              type="button"
              onClick={() => onOpenStockAdjust()}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl font-bold text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:border-amber-500/60 transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-amber-500" />
              <span>Adjust Stok</span>
            </button>
          )}

          {canCreateProduct && (
            <button
              type="button"
              onClick={onOpenCreateProduct}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-bold text-xs bg-amber-600 hover:bg-amber-700 text-white shadow-sm shadow-amber-600/20 transition-colors"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              <span>Produk Baru</span>
            </button>
          )}
        </div>
      </header>

      {/* ZONA 2: Unified Action & Triage Center (Replaces 5 Stacked Vertical Banners) */}
      {triageCategories.length > 0 && (
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`inline-flex items-center justify-center min-w-[24px] h-6 px-1.5 rounded-lg text-xs font-extrabold tabular-nums ${
                  activeAlertsTotalCount > 0
                    ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {activeAlertsTotalCount}
              </span>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Pusat Tindak Lanjut (Action Center)
              </h3>
              <span className="text-xs text-slate-500 dark:text-slate-400 hidden md:inline">
                • Pilih tab tugas untuk preview antrean langsung tanpa pindah halaman
              </span>
            </div>

            {activeAlertsTotalCount > 0 && (
              <button
                type="button"
                onClick={() => setTriageExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1 text-xs font-bold text-amber-600 dark:text-amber-400 hover:underline"
              >
                <span>{triageExpanded ? 'Sembunyikan Detail' : 'Tampilkan Detail'}</span>
                {triageExpanded ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            )}
          </div>

          {activeAlertsTotalCount === 0 ? (
            <div className="px-4 py-3 flex items-center gap-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/5">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
              <span>
                Semua antrean struk gudang, kupon titipan, approval opname, reservasi, dan margin
                dalam kondisi aman terkendali
                {selectedSite ? ` di ${selectedSite.name}` : ''}.
              </span>
            </div>
          ) : (
            <>
              <div
                className={`grid grid-cols-2 sm:grid-cols-3 ${
                  triageCategories.length >= 5
                    ? 'lg:grid-cols-5'
                    : triageCategories.length === 4
                      ? 'lg:grid-cols-4'
                      : 'lg:grid-cols-3'
                } gap-2.5 p-3.5`}
              >
                {triageCategories.map((cat) => {
                  const isActive = cat.id === activeTriageId;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        lastAutoSelectedSiteRef.current = selectedSiteId;
                        setActiveTriageId(cat.id);
                        setTriageExpanded(true);
                      }}
                      className={`text-left p-3 rounded-xl border transition-all ${
                        isActive
                          ? cat.activeClass
                          : 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200/80 dark:border-slate-700/70 hover:border-amber-500/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                          {cat.title}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold shrink-0 tabular-nums ${
                            cat.count > 0
                              ? cat.badgeClass
                              : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {cat.badgeLabel}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 line-clamp-1">
                        {cat.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              {triageExpanded && (
                <div className="px-4 pb-4 pt-2 border-t border-slate-100 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30">
                  {loadingTriagePreview ? (
                    <div className="py-4 flex items-center justify-center text-xs text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin mr-2 text-amber-500" />
                      Memuat daftar antrean terbaru...
                    </div>
                  ) : triagePreviewItems.length === 0 ? (
                    <div className="py-3 text-xs text-slate-500 dark:text-slate-400">
                      Tidak ada item tertunda untuk kategori &amp; lokasi yang dipilih.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {triagePreviewItems.map((row) => (
                        <div
                          key={row.id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                                {row.code}
                              </span>
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-300">
                                {row.siteLabel}
                              </span>
                              <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                {row.title}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                              {row.meta}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={row.onClick}
                            className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shrink-0 transition-colors"
                          >
                            <span>{row.ctaLabel}</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* ZONA 3: 4 Contextual KPI Cards with Micro-Progress Bars & RBAC Adaptation */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* KPI 1: Katalog & Varian */}
        <div
          onClick={() => onNavigateToProducts('all')}
          className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-500/50 hover:shadow-md transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Katalog &amp; Varian Aktif
            </span>
            <div className="p-2 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400">
              <Package className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-slate-900 dark:text-white mt-2">
            {summary.total_products.toLocaleString('id-ID')}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1.5 flex-wrap">
            <Layers className="w-3.5 h-3.5 text-indigo-500" />
            <span>{summary.total_variants.toLocaleString('id-ID')} Varian</span>
            <span>•</span>
            <FolderTree className="w-3.5 h-3.5 text-emerald-500" />
            <span>{summary.total_categories} Kategori</span>
          </p>
          <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div className="h-full bg-blue-500 rounded-full" style={{ width: '88%' }} />
          </div>
        </div>

        {/* KPI 2: Stok Kritis & Kosong */}
        <div
          onClick={() =>
            onNavigateToStockAlerts ? onNavigateToStockAlerts() : onNavigateToProducts('low')
          }
          className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-amber-500/50 hover:shadow-md transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Stok Kritis &amp; Kosong
            </span>
            <div
              className={`p-2 rounded-xl ${
                summary.out_of_stock_count > 0
                  ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                  : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
              }`}
            >
              <AlertTriangle className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline justify-between mt-2">
            <div className="text-2xl sm:text-3xl font-extrabold font-mono text-slate-900 dark:text-white">
              {totalCriticalStock.toLocaleString('id-ID')}
            </div>
            {summary.out_of_stock_count > 0 && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400">
                Perlu PO
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {summary.out_of_stock_count} Habis Total • {summary.low_stock_count} Menipis
          </p>
          <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full ${
                summary.out_of_stock_count > 0 ? 'bg-rose-500' : 'bg-amber-500'
              }`}
              style={{
                width: `${Math.min(
                  100,
                  Math.max(
                    totalCriticalStock > 0 ? 8 : 0,
                    Math.round((totalCriticalStock / Math.max(1, summary.total_variants)) * 100)
                  )
                )}%`,
              }}
            />
          </div>
        </div>

        {/* KPI 3: Beban Antrean Gudang */}
        <div
          onClick={() => onNavigateToPickupTickets?.(selectedSiteId || undefined)}
          className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-amber-500/50 hover:shadow-md transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Beban Antrean Gudang
            </span>
            <div className="p-2 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400">
              <QrCode className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-slate-900 dark:text-white mt-2">
            {totalQueueTickets}{' '}
            <span className="text-sm font-bold text-slate-500 dark:text-slate-400">Tiket</span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {sitePickupPendingCount} PKP • {siteCouponPendingCount} KPT • {completedTodayTotal} Selesai
          </p>
          <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-amber-500 rounded-full"
              style={{
                width: `${Math.min(
                  100,
                  totalQueueTickets + completedTodayTotal > 0
                    ? Math.round(
                        (totalQueueTickets / (totalQueueTickets + completedTodayTotal)) * 100
                      )
                    : 0
                )}%`,
              }}
            />
          </div>
        </div>

        {/* KPI 4: RBAC Adaptive (Owner/Admin -> Margin Health, Warehouse -> Stock Opname Status) */}
        {canViewPricingAnalytics ? (
          <div
            onClick={() => onNavigateToPricing?.()}
            className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-500/50 hover:shadow-md transition-all cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Kesehatan Harga &amp; Margin
              </span>
              <div
                className={`p-2 rounded-xl ${
                  (summary.critical_margin_count || 0) > 0
                    ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                    : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                }`}
              >
                <TrendingDown className="w-4 h-4" />
              </div>
            </div>
            <div className="text-2xl sm:text-3xl font-extrabold font-mono text-slate-900 dark:text-white mt-2">
              {summary.critical_margin_count || 0}{' '}
              <span className="text-sm font-bold text-slate-500 dark:text-slate-400">Kritis</span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {summary.price_alerts_count || 0} Total unit di bawah margin aman
            </p>
            <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full ${
                  (summary.critical_margin_count || 0) > 0 ? 'bg-rose-500' : 'bg-emerald-500'
                }`}
                style={{
                  width: `${
                    (summary.critical_margin_count || 0) > 0
                      ? Math.min(100, Math.max(15, (summary.critical_margin_count || 0) * 10))
                      : 100
                  }%`,
                }}
              />
            </div>
          </div>
        ) : (
          <div
            onClick={() => onNavigateToOpname?.()}
            className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-500/50 hover:shadow-md transition-all cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Status Stock Opname
              </span>
              <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                <ClipboardCheck className="w-4 h-4" />
              </div>
            </div>
            <div className="text-2xl sm:text-3xl font-extrabold font-mono text-slate-900 dark:text-white mt-2">
              {opnameSummary?.pending_approval_count || 0}{' '}
              <span className="text-sm font-bold text-slate-500 dark:text-slate-400">Pending</span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {opnameSummary?.in_progress_count || 0} sesi berjalan •{' '}
              {opnameSummary?.flagged_items_pending_count || 0} item selisih
            </p>
            <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-emerald-500 rounded-full"
                style={{
                  width: `${(opnameSummary?.pending_approval_count || 0) > 0 ? 60 : 100}%`,
                }}
              />
            </div>
          </div>
        )}
      </section>

      {/* Indikator Progres Verifikasi Opname (Terverifikasi vs Belum Opname) */}
      {totalVerificationStats.total > 0 && (
        <section className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4 text-amber-500" />
                Progres Verifikasi Opname per Lokasi
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                <span className="font-bold text-emerald-600 dark:text-emerald-400">
                  {totalVerificationStats.verified}
                </span>{' '}
                Terverifikasi •{' '}
                <span className="font-bold text-amber-600 dark:text-amber-400">
                  {totalVerificationStats.unverified}
                </span>{' '}
                Belum Opname ({totalVerificationStats.progressPct}%)
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateToProducts('unverified')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20 hover:bg-amber-500/20 transition-colors"
            >
              <span>Filter Belum Opname</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {siteVerificationProgress.map((entry) => (
              <div
                key={entry.site_id}
                onClick={() => onNavigateToProducts('unverified')}
                className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 hover:border-amber-500/50 cursor-pointer transition-colors"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                    {entry.site_name}
                  </span>
                  <span className="font-mono font-bold text-slate-600 dark:text-slate-300 shrink-0">
                    {entry.progress_pct}%
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      entry.unverified_count === 0 ? 'bg-emerald-500' : 'bg-amber-500'
                    }`}
                    style={{ width: `${entry.progress_pct}%` }}
                  />
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px]">
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                    {entry.verified_count} Terverifikasi
                  </span>
                  <span
                    className={
                      entry.unverified_count > 0
                        ? 'text-amber-600 dark:text-amber-400 font-bold'
                        : 'text-slate-400 font-medium'
                    }
                  >
                    {entry.unverified_count} Belum Opname
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ZONA 4: Stock Flow SVG Chart (7 col) + Velocity & Warehouse Pipeline (5 col) */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-4 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Arus Pergerakan Barang (Inbound vs Outbound)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Arahkan kursor pada grafik untuk melihat rincian unit masuk &amp; keluar harian
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold">
              {([7, 14] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setChartRange(days)}
                  className={`px-2.5 py-1 rounded-lg transition-colors ${
                    chartRange === days
                      ? 'bg-amber-600 text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {days} Hari
                </button>
              ))}
            </div>
          </div>

          <StockFlowSvgChart points={velocityData?.daily_trend || []} loading={loadingVelocity} />
        </div>

        <div className="lg:col-span-5 p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Kesehatan Perputaran Stok (Velocity)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Klasifikasi {chartRange} hari terakhir
                  {selectedSite ? ` • ${selectedSite.name}` : ''}
                </p>
              </div>
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 shrink-0">
                {velocitySum?.total_variants_analyzed ?? summary.total_variants} Varian
              </span>
            </div>

            <div className="h-3 w-full rounded-full overflow-hidden flex bg-slate-100 dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700/70">
              <div
                className="bg-emerald-500 h-full transition-all"
                style={{ width: `${velPct(velocitySum?.fast_moving_count || 0)}%` }}
                title={`Fast Moving: ${velocitySum?.fast_moving_count || 0}`}
              />
              <div
                className="bg-sky-500 h-full transition-all"
                style={{ width: `${velPct(velocitySum?.medium_moving_count || 0)}%` }}
                title={`Medium: ${velocitySum?.medium_moving_count || 0}`}
              />
              <div
                className="bg-amber-500 h-full transition-all"
                style={{ width: `${velPct(velocitySum?.slow_moving_count || 0)}%` }}
                title={`Slow Moving: ${velocitySum?.slow_moving_count || 0}`}
              />
              <div
                className="bg-rose-500 h-full transition-all"
                style={{ width: `${velPct(velocitySum?.dead_stock_count || 0)}%` }}
                title={`Dead Stock: ${velocitySum?.dead_stock_count || 0}`}
              />
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              {[
                {
                  label: 'Fast Moving',
                  count: velocitySum?.fast_moving_count || 0,
                  color: 'text-emerald-600 dark:text-emerald-400',
                  border: 'hover:border-emerald-500/60',
                  desc: 'Jaga safety stock',
                },
                {
                  label: 'Medium',
                  count: velocitySum?.medium_moving_count || 0,
                  color: 'text-sky-600 dark:text-sky-400',
                  border: 'hover:border-sky-500/60',
                  desc: 'Perputaran stabil',
                },
                {
                  label: 'Slow Moving',
                  count: velocitySum?.slow_moving_count || 0,
                  color: 'text-amber-600 dark:text-amber-400',
                  border: 'hover:border-amber-500/60',
                  desc: 'Batasi repeat PO',
                },
                {
                  label: 'Dead Stock',
                  count: velocitySum?.dead_stock_count || 0,
                  color: 'text-rose-600 dark:text-rose-400',
                  border: 'hover:border-rose-500/60',
                  desc: '0 keluar periode ini',
                },
              ].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => onNavigateToStockAlerts?.()}
                  className={`p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 ${item.border} text-left transition-all`}
                >
                  <div className="flex items-center justify-between">
                    <span className={`font-bold ${item.color}`}>{item.label}</span>
                    <span className="font-mono font-extrabold text-slate-900 dark:text-white">
                      {item.count}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {velPct(item.count)}% • {item.desc}
                  </p>
                </button>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
            <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-2">
              Status Pipa Operasional Gudang Hari Ini
            </div>
            <div className="grid grid-cols-3 gap-2 text-center text-xs">
              <button
                type="button"
                onClick={() => onNavigateToGoodsReceipts?.()}
                className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 hover:border-sky-500/50 transition-colors"
              >
                <div className="font-mono font-extrabold text-base text-sky-600 dark:text-sky-400 flex items-center justify-center gap-1">
                  <Truck className="w-3.5 h-3.5" />
                  <span>{goodsReceiptSummary?.active_count || 0}</span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Truk Bongkar</div>
              </button>
              <button
                type="button"
                onClick={() => onNavigateToStockTransfers?.()}
                className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 hover:border-amber-500/50 transition-colors"
              >
                <div className="font-mono font-extrabold text-base text-amber-600 dark:text-amber-400 flex items-center justify-center gap-1">
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  <span>{inTransitTransferCount}</span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Transfer Jalan</div>
              </button>
              <button
                type="button"
                onClick={() => onNavigateToPickupTickets?.(selectedSiteId || undefined)}
                className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 hover:border-emerald-500/50 transition-colors"
              >
                <div className="font-mono font-extrabold text-base text-emerald-600 dark:text-emerald-400 flex items-center justify-center gap-1">
                  <Ticket className="w-3.5 h-3.5" />
                  <span>{completedTodayTotal}</span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Struk Selesai</div>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* ZONA 5: Operational Workbench — Restock Watchlist (5 col) + Live Filterable Movements (7 col) */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Dual-Mode Restock Watchlist */}
        <div className="lg:col-span-5 p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-3.5 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Prioritas Restock &amp; Stok Kritis
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Defisit stok &amp; draft order supplier cepat
              </p>
            </div>
            <div className="flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setStockTab('item')}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  stockTab === 'item'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Per Barang
              </button>
              <button
                type="button"
                onClick={() => setStockTab('supplier')}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  stockTab === 'supplier'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Per Supplier
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 text-[11px] font-bold">
            {(
              [
                { id: 'ALL', label: `Semua (${stockAlertsData?.summary.total_alerts ?? summary.low_stock_items.length})` },
                { id: 'OUT_OF_STOCK', label: `Habis (${stockAlertsData?.summary.out_of_stock_count ?? 0})` },
                { id: 'RESERVED_DEPLETED', label: `Tertahan (${stockAlertsData?.summary.reserved_depleted_count ?? 0})` },
                { id: 'LOW_STOCK', label: `Menipis (${stockAlertsData?.summary.low_stock_count ?? 0})` },
              ] as const
            ).map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setStockSeverityFilter(chip.id)}
                className={`px-2.5 py-1 rounded-lg border whitespace-nowrap transition-colors ${
                  stockSeverityFilter === chip.id
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-amber-500/40'
                }`}
              >
                {chip.label}
              </button>
            ))}
          </div>

          {loadingAlerts && !stockAlertsData ? (
            <div className="py-8 flex items-center justify-center text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin mr-2 text-amber-500" />
              Memuat prioritas restock...
            </div>
          ) : stockTab === 'supplier' ? (
            filteredSupplierGroups.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Tidak ada grup supplier kritis untuk filter ini.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredSupplierGroups.slice(0, 5).map((group) => {
                  const key = group.supplier_id || '__UNASSIGNED__';
                  const sales = group.active_sales?.[0];
                  const phone = sales ? pickBestSalesPhone(sales)?.number : group.supplier_phone;
                  return (
                    <div
                      key={key}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                            {group.supplier_name}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {group.items.length} SKU kritis
                            {phone ? ` • WA: ${phone}` : ' • Belum ada nomor WA'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleOrderSupplierWa(group)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold shrink-0 transition-colors"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>Order WA</span>
                        </button>
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-300 border-t border-slate-200/70 dark:border-slate-700/60 pt-1.5 space-y-0.5">
                        {group.items.slice(0, 3).map((it) => (
                          <div key={it.variant_id} className="truncate">
                            • {it.product_name} ({it.variant_name}):{' '}
                            <b className="font-mono">{formatStock(it.available_stock)}</b> / Min{' '}
                            {formatStock(it.min_stock)} {it.base_unit}
                          </div>
                        ))}
                        {group.items.length > 3 && (
                          <div className="text-slate-400 italic">
                            +{group.items.length - 3} item lainnya...
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : stockAlertsData ? (
            filteredStockAlertItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <CheckCircle2 className="w-9 h-9 text-emerald-500 mb-2 opacity-80" />
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                  Semua Stok Aman
                </p>
                <p className="text-xs text-slate-400">
                  Tidak ada varian yang cocok dengan filter keparahan ini.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredStockAlertItems.slice(0, 6).map((item) => {
                  const pct =
                    item.min_stock > 0
                      ? Math.min(100, Math.max(0, Math.round((item.available_stock / item.min_stock) * 100)))
                      : 0;
                  const barColor =
                    item.severity === 'OUT_OF_STOCK' || item.severity === 'RESERVED_DEPLETED'
                      ? 'bg-rose-500'
                      : 'bg-amber-500';
                  return (
                    <div
                      key={item.variant_id}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                              {item.product_name}
                            </span>
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                item.severity === 'OUT_OF_STOCK'
                                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                                  : item.severity === 'RESERVED_DEPLETED'
                                    ? 'bg-purple-500/15 text-purple-600 dark:text-purple-300'
                                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {item.severity === 'OUT_OF_STOCK'
                                ? 'Habis'
                                : item.severity === 'RESERVED_DEPLETED'
                                  ? 'Tertahan'
                                  : 'Menipis'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {item.variant_name} • <span className="font-mono">{item.sku || '-'}</span>
                          </p>
                        </div>
                        {canAdjustStock && (
                          <button
                            type="button"
                            onClick={() => onOpenStockAdjust(item.variant_id)}
                            className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-amber-600 text-white hover:bg-amber-700 transition-colors shrink-0"
                          >
                            + Restock
                          </button>
                        )}
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-500 dark:text-slate-400">
                            Tersedia:{' '}
                            <b className="font-mono text-slate-900 dark:text-white">
                              {formatStock(item.available_stock)} {item.base_unit}
                            </b>
                            {item.reserved_stock > 0 && (
                              <span className="ml-1 text-purple-600 dark:text-purple-400">
                                (Titip {formatStock(item.reserved_stock)})
                              </span>
                            )}
                          </span>
                          <span className="font-mono text-slate-400">
                            Min: {formatStock(item.min_stock)}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${barColor}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div className="space-y-2.5">
              {summary.low_stock_items.map((item) => (
                <div
                  key={item.variant_id}
                  className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70"
                >
                  <div>
                    <p className="text-xs font-bold text-slate-900 dark:text-white">
                      {item.product_name}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {item.variant_name} • SKU: {item.sku}
                    </p>
                    <div className="text-[10px] font-bold text-rose-600 dark:text-rose-400 mt-1">
                      Sisa: {formatStock(item.current_stock)} / Min: {formatStock(item.min_stock)}
                    </div>
                  </div>
                  {canAdjustStock && (
                    <button
                      type="button"
                      onClick={() => onOpenStockAdjust(item.variant_id)}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-amber-600 text-white hover:bg-amber-700"
                    >
                      Adjust
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex justify-end">
            <button
              type="button"
              onClick={() =>
                onNavigateToStockAlerts ? onNavigateToStockAlerts() : onNavigateToProducts('low')
              }
              className="inline-flex items-center gap-1 text-xs font-bold text-amber-600 hover:text-amber-700 dark:text-amber-400"
            >
              <span>Lihat Semua &amp; Order Supplier</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Right: Filterable Live Stock Movements */}
        <div className="lg:col-span-7 p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-3.5 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                <Clock className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Jejak Mutasi Stok Live
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Filter tipe transaksi &amp; cari barang/SKU langsung
                </p>
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                type="text"
                value={movementSearch}
                onChange={(e) => setMovementSearch(e.target.value)}
                placeholder="Cari barang / ref..."
                className="pl-8 pr-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white w-44 sm:w-52 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 text-[11px] font-bold">
            {(
              [
                { id: 'ALL', label: 'Semua' },
                { id: 'IN', label: 'Masuk (+)' },
                { id: 'OUT', label: 'Keluar (-)' },
                { id: 'OPNAME', label: 'Opname / Koreksi' },
                { id: 'TRANSFER', label: 'Transfer Lokasi' },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setMovementGroup(pill.id)}
                className={`px-2.5 py-1 rounded-lg border whitespace-nowrap transition-colors ${
                  movementGroup === pill.id
                    ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-amber-500/40'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>

          {loadingMovements ? (
            <div className="py-10 flex items-center justify-center text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin mr-2 text-amber-500" />
              Memuat jejak mutasi...
            </div>
          ) : displayedMovements.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              Tidak ada log mutasi stok yang cocok dengan filter ini.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-400 dark:text-slate-500">
                    <th className="pb-2 pr-2 font-semibold">Waktu &amp; Lokasi</th>
                    <th className="pb-2 pr-2 font-semibold">Barang &amp; Varian</th>
                    <th className="pb-2 pr-2 font-semibold">Tipe</th>
                    <th className="pb-2 text-right font-semibold">Mutasi</th>
                    <th className="pb-2 text-right font-semibold pl-2">Saldo</th>
                    <th className="pb-2 pl-3 font-semibold">Operator / Ket.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {displayedMovements.map((m) => {
                    const change = Number(m.quantity_change);
                    const isPositive = change > 0;
                    return (
                      <tr
                        key={m.id}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-2.5 pr-2 whitespace-nowrap">
                          <div className="font-mono text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                            {formatDate(m.created_at)}
                          </div>
                          {m.site_code && (
                            <span className="inline-block mt-0.5 text-[10px] font-mono font-bold px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                              {m.site_code}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 pr-2">
                          <div className="font-bold text-slate-800 dark:text-slate-100">
                            {m.product_name}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {m.variant_name}
                            {m.variant_sku ? ` • ${m.variant_sku}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 pr-2 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700/70 text-[10px] font-bold text-slate-700 dark:text-slate-300">
                            {getMovementBadgeLabel(m.movement_type)}
                          </span>
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-0.5 font-mono font-extrabold px-2 py-0.5 rounded-full text-[11px] ${
                              isPositive
                                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {isPositive ? (
                              <ArrowUpRight className="w-3 h-3" />
                            ) : (
                              <ArrowDownLeft className="w-3 h-3" />
                            )}
                            {isPositive ? `+${formatStock(change)}` : formatStock(change)}
                          </span>
                        </td>
                        <td className="py-2.5 pl-2 text-right font-mono font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {formatStock(m.current_stock)}
                        </td>
                        <td
                          className="py-2.5 pl-3 text-slate-500 dark:text-slate-400 max-w-[160px] truncate"
                          title={m.notes || m.reference_no || ''}
                        >
                          <span className="font-semibold text-slate-600 dark:text-slate-300">
                            {m.created_by_username || m.created_by}
                          </span>
                          {(m.reference_no || m.notes) && (
                            <span className="block text-[10px] truncate">
                              {m.reference_no ? `${m.reference_no} • ` : ''}
                              {m.notes || ''}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {canReadStock && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={onNavigateToMovements}
                className="inline-flex items-center gap-1 text-xs font-bold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
              >
                <span>Buka Semua Log Mutasi</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

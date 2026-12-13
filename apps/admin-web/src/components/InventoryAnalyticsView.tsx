import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  Building2,
  Calendar,
  Clock,
  Download,
  Flame,
  Layers,
  Loader2,
  MessageCircle,
  PackageX,
  RefreshCw,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Snowflake,
  Store,
  Table2,
  TrendingUp,
  Warehouse,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import type {
  Brand,
  Category,
  DailyStockFlowPoint,
  MovementClass,
  StockAlertSeverity,
  StockAlertsResponse,
  StorageSite,
  StoreReplenishmentAlertsResponse,
  Supplier,
  SupplierRestockGroup,
  VariantVelocityDetailResponse,
  VariantVelocityItem,
  VelocityOverviewResponse,
} from '../types';
import { formatRupiah, formatDate, formatStock } from '../utils/format';
import {
  buildSupplierRestockOrderMessage,
  buildWhatsAppUrl,
  pickBestSalesPhone,
} from '../utils/whatsapp';
import type { TransferPrefillPayload } from './StockTransferView';

interface InventoryAnalyticsViewProps {
  categories: Category[];
  brands: Brand[];
  suppliers: Supplier[];
  storageSites?: StorageSite[];
  initialSubTab?: 'alerts' | 'replenishment' | 'velocity';
  onOpenStockAdjust: (variantId?: string) => void;
  onOpenTransferPrefill?: (prefill: TransferPrefillPayload) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const SEVERITY_META: Record<
  StockAlertSeverity,
  { label: string; badgeClass: string; shortLabel: string }
> = {
  OUT_OF_STOCK: {
    label: 'Habis Total',
    shortLabel: 'Habis',
    badgeClass:
      'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/60',
  },
  RESERVED_DEPLETED: {
    label: 'Bebas Jual Habis',
    shortLabel: 'Tertahan Titipan',
    badgeClass:
      'bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-950/60 dark:text-purple-300 dark:border-purple-800/60',
  },
  LOW_STOCK: {
    label: 'Stok Menipis',
    shortLabel: 'Menipis',
    badgeClass:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
  },
};

const MOVEMENT_META: Record<
  MovementClass,
  { label: string; badgeClass: string }
> = {
  FAST_MOVING: {
    label: 'Fast Moving',
    badgeClass:
      'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/60',
  },
  MEDIUM_MOVING: {
    label: 'Medium',
    badgeClass:
      'bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/60',
  },
  SLOW_MOVING: {
    label: 'Slow Moving',
    badgeClass:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
  },
  DEAD_STOCK: {
    label: 'Dead Stock',
    badgeClass:
      'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/60',
  },
  NO_STOCK_NO_HISTORY: {
    label: 'Kosong / Non-Aktif',
    badgeClass:
      'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
};

const DailyFlowChart: React.FC<{
  points: DailyStockFlowPoint[];
  heightClass?: string;
  unitLabel?: string;
}> = ({ points, heightClass = 'h-44', unitLabel = '' }) => {
  const maxVal = useMemo(() => {
    let max = 0;
    for (const p of points) {
      max = Math.max(max, p.inflow_qty, p.demand_outflow_qty);
    }
    return max || 1;
  }, [points]);

  if (!points || points.length === 0) {
    return (
      <div className="flex items-center justify-center h-32 text-xs text-slate-500 dark:text-slate-400">
        Belum ada data pergerakan pada periode ini.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className={`flex items-end gap-1 ${heightClass} pt-4 pb-1 px-1 overflow-x-auto`}>
        {points.map((pt) => {
          const inPct = Math.round((pt.inflow_qty / maxVal) * 100);
          const outPct = Math.round((pt.demand_outflow_qty / maxVal) * 100);
          const shortDate = pt.date.slice(5);
          return (
            <div
              key={pt.date}
              className="flex-1 min-w-[14px] h-full flex flex-col justify-end items-center group relative"
              title={`${pt.date}\nMasuk (Restock): ${pt.inflow_qty}${unitLabel ? ` ${unitLabel}` : ''}\nKeluar (Demand): ${pt.demand_outflow_qty}${unitLabel ? ` ${unitLabel}` : ''}${
                pt.non_sale_outflow_qty > 0 ? `\nNon-Jual: ${pt.non_sale_outflow_qty}` : ''
              }`}
            >
              <div className="w-full h-full flex items-end justify-center gap-[2px]">
                <div
                  className="w-1/2 max-w-[10px] rounded-t bg-emerald-500/80 dark:bg-emerald-400/80 transition-all group-hover:bg-emerald-600"
                  style={{ height: `${pt.inflow_qty > 0 ? Math.max(inPct, 4) : 0}%` }}
                />
                <div
                  className="w-1/2 max-w-[10px] rounded-t bg-amber-500/90 dark:bg-amber-400/90 transition-all group-hover:bg-amber-600"
                  style={{ height: `${pt.demand_outflow_qty > 0 ? Math.max(outPct, 4) : 0}%` }}
                />
              </div>
              {points.length <= 31 && (
                <span className="text-[9px] text-slate-400 dark:text-slate-500 mt-1 truncate max-w-full">
                  {shortDate.slice(3)}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800">
        <span>{points[0]?.date}</span>
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
            Masuk (Restock)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" />
            Keluar (Demand)
          </span>
        </div>
        <span>{points[points.length - 1]?.date}</span>
      </div>
    </div>
  );
};

export const InventoryAnalyticsView: React.FC<InventoryAnalyticsViewProps> = ({
  categories,
  brands,
  suppliers,
  storageSites = [],
  initialSubTab = 'alerts',
  onOpenStockAdjust,
  onOpenTransferPrefill,
  showToast,
}) => {
  const { can } = useAuth();
  const canAdjustStock = can('stock:adjust');
  const canViewBuyPrice = can('products:view_buy_price');
  const canCreateTransfer = can('transfers:create');

  const [subTab, setSubTab] = useState<'alerts' | 'replenishment' | 'velocity'>(initialSubTab);

  // Sync subTab when navigated externally (e.g. Navbar low-stock bell)
  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  // Shared filters
  const [search, setSearch] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [warehouseSiteId, setWarehouseSiteId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [brand, setBrand] = useState('');
  const [targetCoverDays, setTargetCoverDays] = useState<number>(14);

  // Sub-tab 1: Stock Alerts state
  const [severity, setSeverity] = useState<string>('ALL');
  const [alertsViewMode, setAlertsViewMode] = useState<'supplier' | 'table'>('supplier');
  const [alertsData, setAlertsData] = useState<StockAlertsResponse | null>(null);
  const [loadingAlerts, setLoadingAlerts] = useState<boolean>(false);
  const [exportingRestock, setExportingRestock] = useState<boolean>(false);
  const [customOrderQty, setCustomOrderQty] = useState<Record<string, number>>({});
  const [selectedSalesBySupplier, setSelectedSalesBySupplier] = useState<Record<string, string>>({});

  // Sub-tab 2: Store Replenishment Alerts ("Stok Toko Menipis (Cadangan Gudang Tersedia)")
  const [replSeverity, setReplSeverity] = useState<'ALL' | 'STORE_OUT_OF_STOCK' | 'STORE_LOW_STOCK'>('ALL');
  const [replData, setReplData] = useState<StoreReplenishmentAlertsResponse | null>(null);
  const [loadingRepl, setLoadingRepl] = useState<boolean>(false);

  // Sub-tab 3: Velocity state
  const [periodMode, setPeriodMode] = useState<'preset' | 'custom'>('preset');
  const [days, setDays] = useState<number>(30);
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [movementClass, setMovementClass] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<string>('adjusted_daily_outflow');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [velocityData, setVelocityData] = useState<VelocityOverviewResponse | null>(null);
  const [loadingVelocity, setLoadingVelocity] = useState<boolean>(false);
  const [exportingVelocity, setExportingVelocity] = useState<boolean>(false);

  // Variant trend detail modal
  const [selectedVariantDetail, setSelectedVariantDetail] =
    useState<VariantVelocityDetailResponse | null>(null);
  const [loadingVariantDetail, setLoadingVariantDetail] = useState<boolean>(false);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState<boolean>(false);

  const loadAlerts = useCallback(async () => {
    try {
      setLoadingAlerts(true);
      const res = await api.getStockAlerts({
        severity,
        supplierId: supplierId || undefined,
        categoryId: categoryId || undefined,
        brand: brand || undefined,
        search: search.trim() || undefined,
        targetCoverDays,
        limit: 500,
      });
      setAlertsData(res);
    } catch (err: any) {
      showToast(err.message || 'Gagal memuat pusat stok kosong & kritis', 'error');
    } finally {
      setLoadingAlerts(false);
    }
  }, [severity, supplierId, categoryId, brand, search, targetCoverDays, showToast]);

  const loadVelocity = useCallback(async () => {
    try {
      setLoadingVelocity(true);
      const res = await api.getStockVelocity({
        days: periodMode === 'preset' ? days : undefined,
        dateFrom: periodMode === 'custom' && dateFrom ? dateFrom : undefined,
        dateTo: periodMode === 'custom' && dateTo ? dateTo : undefined,
        targetCoverDays,
        movementClass,
        supplierId: supplierId || undefined,
        categoryId: categoryId || undefined,
        brand: brand || undefined,
        search: search.trim() || undefined,
        sortBy,
        sortDir,
        limit: 500,
      });
      setVelocityData(res);
    } catch (err: any) {
      showToast(err.message || 'Gagal memuat analisa kecepatan produk', 'error');
    } finally {
      setLoadingVelocity(false);
    }
  }, [
    periodMode,
    days,
    dateFrom,
    dateTo,
    targetCoverDays,
    movementClass,
    supplierId,
    categoryId,
    brand,
    search,
    sortBy,
    sortDir,
    showToast,
  ]);

  const loadReplenishment = useCallback(async () => {
    try {
      setLoadingRepl(true);
      const res = await api.getStoreReplenishmentAlerts({
        severity: replSeverity,
        warehouseSiteId: warehouseSiteId || undefined,
        categoryId: categoryId || undefined,
        brand: brand || undefined,
        search: search.trim() || undefined,
        targetCoverDays,
        limit: 500,
      });
      setReplData(res);
    } catch (err: any) {
      showToast(err.message || 'Gagal memuat peringatan isi ulang rak toko', 'error');
    } finally {
      setLoadingRepl(false);
    }
  }, [replSeverity, warehouseSiteId, categoryId, brand, search, targetCoverDays, showToast]);

  useEffect(() => {
    if (subTab === 'alerts') {
      loadAlerts();
    } else if (subTab === 'replenishment') {
      loadReplenishment();
    } else {
      loadVelocity();
    }
  }, [subTab, loadAlerts, loadReplenishment, loadVelocity]);

  const handleOpenVariantDetail = async (variantId: string) => {
    setIsDetailModalOpen(true);
    setSelectedVariantDetail(null);
    setLoadingVariantDetail(true);
    try {
      const detail = await api.getVariantVelocityDetail(variantId, {
        days: periodMode === 'preset' ? days : 30,
        targetCoverDays,
      });
      setSelectedVariantDetail(detail);
    } catch (err: any) {
      showToast(err.message || 'Gagal memuat detail tren varian', 'error');
      setIsDetailModalOpen(false);
    } finally {
      setLoadingVariantDetail(false);
    }
  };

  const handleExportRestock = async () => {
    try {
      setExportingRestock(true);
      await api.downloadRestockExport({
        severity,
        supplierId: supplierId || undefined,
        categoryId: categoryId || undefined,
        brand: brand || undefined,
        search: search.trim() || undefined,
        targetCoverDays,
      });
      showToast('File Excel Daftar Belanja berhasil diunduh', 'success');
    } catch (err: any) {
      showToast(err.message || 'Gagal mengunduh Excel daftar belanja', 'error');
    } finally {
      setExportingRestock(false);
    }
  };

  const handleExportVelocity = async () => {
    try {
      setExportingVelocity(true);
      await api.downloadVelocityExport({
        days: periodMode === 'preset' ? days : undefined,
        dateFrom: periodMode === 'custom' && dateFrom ? dateFrom : undefined,
        dateTo: periodMode === 'custom' && dateTo ? dateTo : undefined,
        targetCoverDays,
        movementClass,
        supplierId: supplierId || undefined,
        categoryId: categoryId || undefined,
        brand: brand || undefined,
        search: search.trim() || undefined,
        sortBy,
        sortDir,
      });
      showToast('File Excel Analisa Velocity berhasil diunduh', 'success');
    } catch (err: any) {
      showToast(err.message || 'Gagal mengunduh Excel velocity', 'error');
    } finally {
      setExportingVelocity(false);
    }
  };

  const handleOrderViaWhatsApp = (group: SupplierRestockGroup) => {
    const groupKey = group.supplier_id || '__UNASSIGNED__';
    const selectedSalesId = selectedSalesBySupplier[groupKey];
    const chosenSales =
      group.active_sales.find((s) => s.id === selectedSalesId) || group.active_sales[0] || null;
    const bestSalesPhone = chosenSales ? pickBestSalesPhone(chosenSales) : null;
    const targetPhone = bestSalesPhone?.number || group.supplier_phone;

    if (!targetPhone) {
      showToast(
        `Belum ada nomor WhatsApp/telepon untuk ${group.supplier_name}. Lengkapi di Master Supplier.`,
        'info'
      );
      return;
    }

    const orderItems = group.items.map((it) => ({
      productName: it.product_name,
      variantName: it.variant_name,
      qty: customOrderQty[it.variant_id] ?? it.suggested_reorder_qty,
      baseUnit: it.base_unit,
      sku: it.sku,
    }));

    const message = buildSupplierRestockOrderMessage({
      supplierName: group.supplier_name,
      salesName: chosenSales?.name,
      items: orderItems,
    });

    const url = buildWhatsAppUrl(targetPhone, message);
    if (!url) {
      showToast('Format nomor telepon supplier/sales tidak valid untuk WhatsApp.', 'error');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleSortClick = (field: string) => {
    if (sortBy === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortDir(field === 'days_of_supply' || field === 'product_name' ? 'asc' : 'desc');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <BarChart3 className="w-6 h-6" />
            </span>
            Stok Kritis & Analisa Kecepatan Produk
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Pantau barang habis total, buat daftar belanja per supplier via WhatsApp/Excel, dan ukur kecepatan laku vs dead stock.
          </p>
        </div>

        {/* Sub-tab Switcher */}
        <div className="inline-flex flex-wrap p-1 rounded-xl bg-slate-200/80 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 self-start gap-1">
          <button
            type="button"
            onClick={() => setSubTab('alerts')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-bold transition-all ${
              subTab === 'alerts'
                ? 'bg-white dark:bg-slate-900 text-amber-700 dark:text-amber-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <ShoppingCart className="w-4 h-4" />
            Stok Kosong & Belanja Supplier
            {alertsData && alertsData.summary.total_alerts > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300">
                {alertsData.summary.total_alerts}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('replenishment')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-bold transition-all ${
              subTab === 'replenishment'
                ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Store className="w-4 h-4" />
            Stok Toko Menipis (Cadangan Gudang Tersedia)
            {replData && replData.summary.total_items > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                {replData.summary.total_items}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('velocity')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-bold transition-all ${
              subTab === 'velocity'
                ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <TrendingUp className="w-4 h-4" />
            Kecepatan Habis & Dead Stock
          </button>
        </div>
      </div>

      {/* Shared Filter Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          {/* Search */}
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari produk, varian, SKU, supplier..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          {/* Supplier or Warehouse Source */}
          {subTab === 'replenishment' ? (
            <select
              value={warehouseSiteId}
              onChange={(e) => setWarehouseSiteId(e.target.value)}
              className="px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white"
            >
              <option value="">Semua Gudang Sumber</option>
              {(replData?.warehouses ||
                storageSites.filter((s) => s.site_type === 'WAREHOUSE' && s.is_active)
              ).map((w) => (
                <option key={w.id} value={w.id}>
                  Gudang: {w.name}
                </option>
              ))}
            </select>
          ) : (
            <select
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              className="px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white"
            >
              <option value="">Semua Supplier</option>
              <option value="UNASSIGNED">Belum Ada Supplier</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}

          {/* Category */}
          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white"
          >
            <option value="">Semua Kategori</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          {/* Brand */}
          <select
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            className="px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white"
          >
            <option value="">Semua Merek</option>
            {brands.map((b) => (
              <option key={b.id} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>

          {/* Target Coverage Days */}
          <select
            value={targetCoverDays}
            onChange={(e) => setTargetCoverDays(Number(e.target.value))}
            title="Target cakupan hari stok untuk rumus Saran Order"
            className="px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white"
          >
            <option value={7}>Target Stok: 7 Hari</option>
            <option value={14}>Target Stok: 14 Hari</option>
            <option value={30}>Target Stok: 30 Hari</option>
            <option value={60}>Target Stok: 60 Hari</option>
          </select>
        </div>

        {/* Sub-tab Specific Controls */}
        {subTab === 'alerts' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: 'ALL', label: 'Semua Kritis' },
                  { id: 'OUT_OF_STOCK', label: 'Habis Total (<= 0)' },
                  { id: 'RESERVED_DEPLETED', label: 'Tertahan Titipan' },
                  { id: 'LOW_STOCK', label: 'Stok Menipis' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSeverity(opt.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                    severity === opt.id
                      ? 'bg-amber-500 text-white border-amber-500 shadow-sm'
                      : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setAlertsViewMode('supplier')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold ${
                    alertsViewMode === 'supplier'
                      ? 'bg-slate-900 text-white dark:bg-amber-600'
                      : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Building2 className="w-3.5 h-3.5" />
                  Per Supplier
                </button>
                <button
                  type="button"
                  onClick={() => setAlertsViewMode('table')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold ${
                    alertsViewMode === 'table'
                      ? 'bg-slate-900 text-white dark:bg-amber-600'
                      : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" />
                  Semua Item
                </button>
              </div>

              <button
                type="button"
                onClick={handleExportRestock}
                disabled={exportingRestock}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
              >
                {exportingRestock ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                Export Excel
              </button>

              <button
                type="button"
                onClick={loadAlerts}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                title="Muat Ulang"
              >
                <RefreshCw className={`w-4 h-4 ${loadingAlerts ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        ) : subTab === 'replenishment' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: 'ALL', label: 'Semua Rak Menipis' },
                  { id: 'STORE_OUT_OF_STOCK', label: 'Habis di Toko (<= 0)' },
                  { id: 'STORE_LOW_STOCK', label: 'Menipis di Toko (<= Min)' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setReplSeverity(opt.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                    replSeverity === opt.id
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                      : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={loadReplenishment}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Muat Ulang"
            >
              <RefreshCw className={`w-4 h-4 ${loadingRepl ? 'animate-spin' : ''}`} />
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                {[7, 14, 30, 60, 90].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => {
                      setPeriodMode('preset');
                      setDays(d);
                    }}
                    className={`px-2.5 py-1 rounded-md text-xs font-bold transition-all ${
                      periodMode === 'preset' && days === d
                        ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-xs'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {d} Hr
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setPeriodMode('custom')}
                  className={`px-2.5 py-1 rounded-md text-xs font-bold flex items-center gap-1 ${
                    periodMode === 'custom'
                      ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Calendar className="w-3 h-3" />
                  Kustom
                </button>
              </div>

              {periodMode === 'custom' && (
                <div className="flex items-center gap-1.5 text-xs">
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                  <span>s/d</span>
                  <input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              )}

              <select
                value={movementClass}
                onChange={(e) => setMovementClass(e.target.value)}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200"
              >
                <option value="ALL">Semua Klasifikasi</option>
                <option value="FAST_MOVING">Fast Moving</option>
                <option value="MEDIUM_MOVING">Medium Moving</option>
                <option value="SLOW_MOVING">Slow Moving</option>
                <option value="DEAD_STOCK">Dead Stock (0 Keluar)</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportVelocity}
                disabled={exportingVelocity}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
              >
                {exportingVelocity ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                Export Excel
              </button>
              <button
                type="button"
                onClick={loadVelocity}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                title="Muat Ulang"
              >
                <RefreshCw className={`w-4 h-4 ${loadingVelocity ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ================================================================= */}
      {/* SUB-TAB 1: PUSAT STOK KOSONG & DAFTAR BELANJA SUPPLIER            */}
      {/* ================================================================= */}
      {subTab === 'alerts' && (
        <>
          {alertsData && (
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
              <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50">
                <div className="flex items-center justify-between text-rose-600 dark:text-rose-400">
                  <span className="text-xs font-bold uppercase tracking-wider">Habis Total</span>
                  <PackageX className="w-4 h-4" />
                </div>
                <p className="text-2xl font-extrabold text-rose-700 dark:text-rose-300 mt-1">
                  {alertsData.summary.out_of_stock_count}
                </p>
                <p className="text-[11px] text-rose-600/80 dark:text-rose-400/80 mt-0.5">
                  Stok fisik &le; 0
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-900/50">
                <div className="flex items-center justify-between text-purple-600 dark:text-purple-400">
                  <span className="text-xs font-bold uppercase tracking-wider">Tertahan Titipan</span>
                  <AlertOctagon className="w-4 h-4" />
                </div>
                <p className="text-2xl font-extrabold text-purple-700 dark:text-purple-300 mt-1">
                  {alertsData.summary.reserved_depleted_count}
                </p>
                <p className="text-[11px] text-purple-600/80 dark:text-purple-400/80 mt-0.5">
                  Bebas jual &le; 0 (fisik ada)
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50">
                <div className="flex items-center justify-between text-amber-600 dark:text-amber-400">
                  <span className="text-xs font-bold uppercase tracking-wider">Stok Menipis</span>
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <p className="text-2xl font-extrabold text-amber-700 dark:text-amber-300 mt-1">
                  {alertsData.summary.low_stock_count}
                </p>
                <p className="text-[11px] text-amber-600/80 dark:text-amber-400/80 mt-0.5">
                  Di bawah batas minimal
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                  <span className="text-xs font-bold uppercase tracking-wider">Supplier Terdampak</span>
                  <Building2 className="w-4 h-4" />
                </div>
                <p className="text-2xl font-extrabold text-slate-900 dark:text-white mt-1">
                  {alertsData.summary.affected_suppliers_count}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {alertsData.summary.unassigned_supplier_items_count > 0
                    ? `${alertsData.summary.unassigned_supplier_items_count} item tanpa supplier`
                    : 'Semua item terpetakan'}
                </p>
              </div>

              {canViewBuyPrice && alertsData.include_buy_price && (
                <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50">
                  <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
                    <span className="text-xs font-bold uppercase tracking-wider">Est. Modal Restock</span>
                    <ShoppingCart className="w-4 h-4" />
                  </div>
                  <p className="text-xl font-extrabold text-emerald-800 dark:text-emerald-300 mt-1 truncate">
                    {formatRupiah(alertsData.summary.total_estimated_restock_cost ?? 0)}
                  </p>
                  <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80 mt-0.5">
                    Cakupan {alertsData.target_cover_days} hari
                  </p>
                </div>
              )}
            </div>
          )}

          {loadingAlerts && !alertsData ? (
            <div className="flex items-center justify-center py-16 text-slate-500">
              <Loader2 className="w-6 h-6 animate-spin mr-2 text-amber-500" />
              Memuat daftar stok kosong & kritis...
            </div>
          ) : !alertsData || alertsData.items.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-12 text-center space-y-2">
              <Layers className="w-10 h-10 text-emerald-500 mx-auto" />
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Tidak ada stok kosong atau kritis pada filter ini
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Semua varian yang sesuai filter berada di atas ambang batas minimal.
              </p>
            </div>
          ) : alertsViewMode === 'supplier' ? (
            <div className="space-y-4">
              {alertsData.supplier_groups.map((group) => {
                const groupKey = group.supplier_id || '__UNASSIGNED__';
                const selectedSalesId =
                  selectedSalesBySupplier[groupKey] || group.active_sales[0]?.id || '';

                return (
                  <div
                    key={groupKey}
                    className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden"
                  >
                    {/* Supplier Group Header */}
                    <div className="p-4 bg-slate-50/80 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                            {group.supplier_name}
                          </h3>
                          {group.supplier_city && (
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                              • {group.supplier_city}
                            </span>
                          )}
                          {group.out_of_stock_count > 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300">
                              {group.out_of_stock_count} Habis
                            </span>
                          )}
                          {group.reserved_depleted_count > 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-purple-100 text-purple-700 dark:bg-purple-950/70 dark:text-purple-300">
                              {group.reserved_depleted_count} Tertahan
                            </span>
                          )}
                          {group.low_stock_count > 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300">
                              {group.low_stock_count} Menipis
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {group.total_items} varian perlu restock
                          {canViewBuyPrice && group.estimated_restock_cost !== null
                            ? ` • Est. modal ${formatRupiah(group.estimated_restock_cost)}`
                            : ''}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {group.active_sales.length > 0 && (
                          <select
                            value={selectedSalesId}
                            onChange={(e) =>
                              setSelectedSalesBySupplier((prev) => ({
                                ...prev,
                                [groupKey]: e.target.value,
                              }))
                            }
                            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                          >
                            {group.active_sales.map((s) => {
                              const phone = pickBestSalesPhone(s);
                              return (
                                <option key={s.id} value={s.id}>
                                  Sales: {s.name}
                                  {phone?.number ? ` (${phone.number})` : ''}
                                </option>
                              );
                            })}
                          </select>
                        )}

                        <button
                          type="button"
                          onClick={() => handleOrderViaWhatsApp(group)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-all"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          Order via WhatsApp
                        </button>
                      </div>
                    </div>

                    {/* Items Table inside Supplier Group */}
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                            <th className="py-2.5 px-4">Produk / Varian</th>
                            <th className="py-2.5 px-3">Status</th>
                            <th className="py-2.5 px-3 text-right">Fisik / Bebas</th>
                            <th className="py-2.5 px-3 text-right">Laju / Hari</th>
                            <th className="py-2.5 px-3 text-right">Saran Order</th>
                            {canViewBuyPrice && alertsData.include_buy_price && (
                              <th className="py-2.5 px-3 text-right">Est. Modal</th>
                            )}
                            <th className="py-2.5 px-4 text-right">Aksi</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                          {group.items.map((item) => {
                            const sev = SEVERITY_META[item.severity];
                            const orderQty = customOrderQty[item.variant_id] ?? item.suggested_reorder_qty;
                            return (
                              <tr
                                key={item.variant_id}
                                className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                              >
                                <td className="py-2.5 px-4">
                                  <div className="font-bold text-slate-900 dark:text-white">
                                    {item.product_name}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {item.variant_name}
                                    {item.sku ? ` • ${item.sku}` : ''}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3">
                                  <span
                                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${sev.badgeClass}`}
                                  >
                                    {sev.shortLabel}
                                  </span>
                                  {item.severity === 'OUT_OF_STOCK' && item.days_out_of_stock !== null && (
                                    <div className="text-[10px] text-rose-600 dark:text-rose-400 mt-0.5 font-medium">
                                      Kosong {item.days_out_of_stock} hr
                                    </div>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono">
                                  <div className="font-bold text-slate-900 dark:text-white">
                                    {formatStock(item.current_stock)} / {formatStock(item.available_stock)}{' '}
                                    <span className="font-sans text-slate-400">{item.base_unit}</span>
                                  </div>
                                  <div className="text-[10px] text-slate-400">
                                    Min: {formatStock(item.min_stock)}
                                    {item.reserved_stock > 0
                                      ? ` • Titip: ${formatStock(item.reserved_stock)}`
                                      : ''}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-right">
                                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                                    {item.avg_daily_outflow_30d}
                                  </span>
                                  <span className="text-slate-400"> /{item.base_unit}</span>
                                </td>
                                <td className="py-2.5 px-3 text-right">
                                  <input
                                    type="number"
                                    min={0}
                                    value={orderQty}
                                    onChange={(e) =>
                                      setCustomOrderQty((prev) => ({
                                        ...prev,
                                        [item.variant_id]: Math.max(0, Number(e.target.value) || 0),
                                      }))
                                    }
                                    className="w-20 px-2 py-1 text-right font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                                  />
                                </td>
                                {canViewBuyPrice && alertsData.include_buy_price && (
                                  <td className="py-2.5 px-3 text-right font-semibold text-slate-700 dark:text-slate-200">
                                    {formatRupiah(orderQty * (item.base_buy_price ?? 0))}
                                  </td>
                                )}
                                <td className="py-2.5 px-4 text-right">
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleOpenVariantDetail(item.variant_id)}
                                      className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                                    >
                                      Tren
                                    </button>
                                    {canAdjustStock && (
                                      <button
                                        type="button"
                                        onClick={() => onOpenStockAdjust(item.variant_id)}
                                        className="px-2 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 text-[11px] font-bold"
                                      >
                                        Restock
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Flat Table View */
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                      <th className="py-3 px-4">Produk & Varian</th>
                      <th className="py-3 px-3">Supplier</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-3 text-right">Fisik / Bebas</th>
                      <th className="py-3 px-3 text-right">Lama Kosong</th>
                      <th className="py-3 px-3 text-right">Saran Order</th>
                      <th className="py-3 px-4 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {alertsData.items.map((item) => {
                      const sev = SEVERITY_META[item.severity];
                      return (
                        <tr
                          key={item.variant_id}
                          className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                        >
                          <td className="py-2.5 px-4">
                            <div className="font-bold text-slate-900 dark:text-white">
                              {item.product_name}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {item.variant_name}
                              {item.sku ? ` • ${item.sku}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                            {item.supplier_name || (
                              <span className="text-slate-400 italic">Belum ada</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border ${sev.badgeClass}`}
                            >
                              {sev.label}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono">
                            {formatStock(item.current_stock)} / {formatStock(item.available_stock)}{' '}
                            {item.base_unit}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {item.days_out_of_stock !== null ? `${item.days_out_of_stock} hari` : '-'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold text-amber-700 dark:text-amber-400">
                            {item.suggested_reorder_qty} {item.base_unit}
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleOpenVariantDetail(item.variant_id)}
                                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold"
                              >
                                Tren
                              </button>
                              {canAdjustStock && (
                                <button
                                  type="button"
                                  onClick={() => onOpenStockAdjust(item.variant_id)}
                                  className="px-2 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-bold"
                                >
                                  Restock
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* ================================================================= */}
      {/* SUB-TAB 2: STOK TOKO MENIPIS (CADANGAN GUDANG TERSEDIA)           */}
      {/* ================================================================= */}
      {subTab === 'replenishment' && (
        <>
          {replData && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-2xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/50">
                <div className="flex items-center justify-between text-indigo-600 dark:text-indigo-400">
                  <span className="text-xs font-bold uppercase tracking-wider">Perlu Isi Ulang Rak</span>
                  <Store className="w-4 h-4" />
                </div>
                <p className="text-2xl font-extrabold text-indigo-800 dark:text-indigo-300 mt-1">
                  {replData.summary.total_items}
                </p>
                <p className="text-[11px] text-indigo-600/80 dark:text-indigo-400/80 mt-0.5">
                  {replData.main_store_site
                    ? `Target: ${replData.main_store_site.name}`
                    : 'Toko Utama'}
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50">
                <div className="flex items-center justify-between text-rose-600 dark:text-rose-400">
                  <span className="text-xs font-bold uppercase tracking-wider">Habis di Toko</span>
                  <PackageX className="w-4 h-4" />
                </div>
                <p className="text-2xl font-extrabold text-rose-700 dark:text-rose-300 mt-1">
                  {replData.summary.store_out_of_stock_count}
                </p>
                <p className="text-[11px] text-rose-600/80 dark:text-rose-400/80 mt-0.5">
                  Stok siap jual di toko &le; 0
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50">
                <div className="flex items-center justify-between text-amber-600 dark:text-amber-400">
                  <span className="text-xs font-bold uppercase tracking-wider">Menipis di Toko</span>
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <p className="text-2xl font-extrabold text-amber-700 dark:text-amber-300 mt-1">
                  {replData.summary.store_low_stock_count}
                </p>
                <p className="text-[11px] text-amber-600/80 dark:text-amber-400/80 mt-0.5">
                  Di bawah batas min_stock varian
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50">
                <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
                  <span className="text-xs font-bold uppercase tracking-wider">Gudang Penyedia</span>
                  <Warehouse className="w-4 h-4" />
                </div>
                <p className="text-2xl font-extrabold text-emerald-800 dark:text-emerald-300 mt-1">
                  {replData.summary.warehouses_with_stock_count}
                </p>
                <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80 mt-0.5">
                  Gudang aktif punya cadangan bebas
                </p>
              </div>
            </div>
          )}

          {loadingRepl && !replData ? (
            <div className="flex items-center justify-center py-16 text-slate-500">
              <Loader2 className="w-6 h-6 animate-spin mr-2 text-indigo-500" />
              Memeriksa stok Toko Utama vs cadangan Gudang...
            </div>
          ) : !replData || replData.items.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-12 text-center space-y-2">
              <Layers className="w-10 h-10 text-emerald-500 mx-auto" />
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Tidak ada rak Toko Utama yang perlu diisi ulang dari Gudang
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Stok di {replData?.main_store_site?.name || 'Toko Utama'} aman atau belum ada cadangan tersedia di Gudang.
              </p>
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-[11px] uppercase">
                    <tr>
                      <th className="py-3 px-4">Produk & Varian</th>
                      <th className="py-3 px-3">Status Rak</th>
                      <th className="py-3 px-3 text-right">
                        Stok {replData.main_store_site?.name || 'Toko'}
                      </th>
                      <th className="py-3 px-3">Cadangan di Gudang</th>
                      <th className="py-3 px-3 text-right">Laju / Hr</th>
                      <th className="py-3 px-3 text-right">Saran Transfer</th>
                      {canCreateTransfer && onOpenTransferPrefill && (
                        <th className="py-3 px-4 text-right">Aksi</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {replData.items.map((item) => {
                      const bestWarehouse = item.warehouse_sources[0];
                      return (
                        <tr
                          key={item.variant_id}
                          className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                        >
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900 dark:text-white">
                              {item.product_name}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {item.variant_name}
                              {item.sku ? ` • ${item.sku}` : ''}
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                item.severity === 'STORE_OUT_OF_STOCK'
                                  ? 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/60'
                                  : 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60'
                              }`}
                            >
                              {item.severity === 'STORE_OUT_OF_STOCK'
                                ? 'Habis di Toko'
                                : 'Menipis di Toko'}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-right font-mono">
                            <div className="font-extrabold text-rose-600 dark:text-rose-400">
                              {formatStock(item.store_available_stock)} {item.base_unit}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              Fisik: {formatStock(item.store_current_stock)} • Min:{' '}
                              {formatStock(item.min_stock)}
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex flex-wrap gap-1.5">
                              {item.warehouse_sources.map((src) => (
                                <span
                                  key={src.site_id}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 text-[11px] font-mono"
                                >
                                  <span className="font-sans font-semibold">{src.site_name}:</span>
                                  <span className="font-extrabold">
                                    {formatStock(src.available_stock)}
                                  </span>
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-right font-mono text-slate-600 dark:text-slate-300">
                            {item.avg_daily_outflow_30d > 0
                              ? `${item.avg_daily_outflow_30d}/hr`
                              : '-'}
                          </td>
                          <td className="py-3 px-3 text-right font-mono font-extrabold text-indigo-700 dark:text-indigo-400">
                            {formatStock(item.suggested_transfer_qty)} {item.base_unit}
                          </td>
                          {canCreateTransfer && onOpenTransferPrefill && (
                            <td className="py-3 px-4 text-right">
                              <button
                                type="button"
                                disabled={!bestWarehouse}
                                onClick={() => {
                                  if (!bestWarehouse) return;
                                  onOpenTransferPrefill({
                                    fromSiteId: bestWarehouse.site_id,
                                    toSiteId: item.main_store_site_id,
                                    variantId: item.variant_id,
                                    qtyUnit: Math.max(
                                      1,
                                      Math.min(
                                        bestWarehouse.available_stock,
                                        item.suggested_transfer_qty
                                      )
                                    ),
                                    notes: `Isi ulang rak ${item.main_store_site_name} dari ${bestWarehouse.site_name}`,
                                  });
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold shadow-2xs disabled:opacity-50"
                              >
                                <ArrowLeftRight className="w-3 h-3" />
                                <span>Transfer ke Toko</span>
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* ================================================================= */}
      {/* SUB-TAB 3: ANALISA KECEPATAN HABIS (VELOCITY) & DEAD STOCK        */}
      {/* ================================================================= */}
      {subTab === 'velocity' && (
        <>
          {velocityData && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50">
                  <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
                    <span className="text-xs font-bold uppercase tracking-wider">Fast Moving</span>
                    <Flame className="w-4 h-4" />
                  </div>
                  <p className="text-2xl font-extrabold text-emerald-800 dark:text-emerald-300 mt-1">
                    {velocityData.summary.fast_moving_count}
                  </p>
                  <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80 mt-0.5">
                    Dari {velocityData.summary.total_variants_analyzed} varian aktif
                  </p>
                </div>

                <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50">
                  <div className="flex items-center justify-between text-amber-700 dark:text-amber-400">
                    <span className="text-xs font-bold uppercase tracking-wider">Segera Habis</span>
                    <Clock className="w-4 h-4" />
                  </div>
                  <p className="text-2xl font-extrabold text-amber-800 dark:text-amber-300 mt-1">
                    {velocityData.summary.critical_dos_count}
                  </p>
                  <p className="text-[11px] text-amber-700/80 dark:text-amber-400/80 mt-0.5">
                    Estimasi habis &le; 7 hari
                  </p>
                </div>

                <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50">
                  <div className="flex items-center justify-between text-rose-700 dark:text-rose-400">
                    <span className="text-xs font-bold uppercase tracking-wider">Dead Stock</span>
                    <Snowflake className="w-4 h-4" />
                  </div>
                  <p className="text-2xl font-extrabold text-rose-800 dark:text-rose-300 mt-1">
                    {velocityData.summary.dead_stock_count}
                  </p>
                  <p className="text-[11px] text-rose-700/80 dark:text-rose-400/80 mt-0.5">
                    Ada stok, 0 keluar ({velocityData.period.days} hr)
                  </p>
                </div>

                <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                    <span className="text-xs font-bold uppercase tracking-wider">Demand Keluar</span>
                    <TrendingUp className="w-4 h-4" />
                  </div>
                  <p className="text-2xl font-extrabold text-slate-900 dark:text-white mt-1">
                    {formatStock(velocityData.summary.total_net_demand_qty)}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Restock masuk: {formatStock(velocityData.summary.total_inflow_qty)}
                  </p>
                </div>

                {canViewBuyPrice && velocityData.include_buy_price && (
                  <div className="p-4 rounded-2xl bg-slate-900 dark:bg-slate-800 text-white border border-slate-800 dark:border-slate-700">
                    <div className="flex items-center justify-between text-rose-300">
                      <span className="text-xs font-bold uppercase tracking-wider">Modal Dead Stock</span>
                      <Snowflake className="w-4 h-4" />
                    </div>
                    <p className="text-xl font-extrabold mt-1 truncate">
                      {formatRupiah(velocityData.summary.dead_stock_capital_value ?? 0)}
                    </p>
                    <p className="text-[11px] text-slate-300 mt-0.5">
                      Nilai stok tidak bergerak
                    </p>
                  </div>
                )}
              </div>

              {/* Global Daily Inflow vs Outflow Chart */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      Tren Harian Barang Masuk vs Keluar (Demand Murni)
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Periode {velocityData.period.date_from} s/d {velocityData.period.date_to} (tidak menghitung pemakaian internal / barang rusak)
                    </p>
                  </div>
                </div>
                <DailyFlowChart points={velocityData.daily_trend} />
              </div>
            </>
          )}

          {/* Velocity Table */}
          {loadingVelocity && !velocityData ? (
            <div className="flex items-center justify-center py-16 text-slate-500">
              <Loader2 className="w-6 h-6 animate-spin mr-2 text-emerald-500" />
              Menghitung kecepatan habis & dead stock...
            </div>
          ) : !velocityData || velocityData.items.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-12 text-center text-sm text-slate-500">
              Tidak ada varian yang sesuai dengan filter analisa velocity.
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                      <th
                        className="py-3 px-4 cursor-pointer hover:text-amber-600"
                        onClick={() => handleSortClick('product_name')}
                      >
                        Produk & Varian
                      </th>
                      <th className="py-3 px-3">Klasifikasi</th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-amber-600"
                        onClick={() => handleSortClick('current_stock')}
                      >
                        Bebas / Fisik
                      </th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-amber-600"
                        onClick={() => handleSortClick('net_demand_qty')}
                      >
                        Keluar ({velocityData.period.days} Hr)
                      </th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-amber-600"
                        onClick={() => handleSortClick('adjusted_daily_outflow')}
                      >
                        Laju / Hari
                      </th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-amber-600"
                        onClick={() => handleSortClick('days_of_supply')}
                      >
                        Est. Habis
                      </th>
                      <th
                        className="py-3 px-3 text-right cursor-pointer hover:text-amber-600"
                        onClick={() => handleSortClick('suggested_reorder_qty')}
                      >
                        Saran Order
                      </th>
                      {canViewBuyPrice && velocityData.include_buy_price && (
                        <th
                          className="py-3 px-3 text-right cursor-pointer hover:text-amber-600"
                          onClick={() => handleSortClick('tied_up_capital_value')}
                        >
                          Nilai Stok
                        </th>
                      )}
                      <th className="py-3 px-4 text-right">Tren</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {velocityData.items.map((item: VariantVelocityItem) => {
                      const cls = MOVEMENT_META[item.movement_class];
                      const dosCritical =
                        item.days_of_supply !== null && item.days_of_supply <= 7;
                      return (
                        <tr
                          key={item.variant_id}
                          onClick={() => handleOpenVariantDetail(item.variant_id)}
                          className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 cursor-pointer"
                        >
                          <td className="py-2.5 px-4">
                            <div className="font-bold text-slate-900 dark:text-white">
                              {item.product_name}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {item.variant_name}
                              {item.supplier_name ? ` • ${item.supplier_name}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border ${cls.badgeClass}`}
                            >
                              {cls.label}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono">
                            <span className="font-bold text-slate-900 dark:text-white">
                              {formatStock(item.available_stock)}
                            </span>
                            <span className="text-slate-400">
                              {' '}
                              / {formatStock(item.current_stock)} {item.base_unit}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div className="font-bold text-slate-900 dark:text-white">
                              {formatStock(item.net_demand_qty)} {item.base_unit}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {item.outbound_tx_count}x transaksi
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-semibold">
                            {item.adjusted_daily_outflow}{' '}
                            <span className="text-slate-400 font-normal">/hr</span>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {item.days_of_supply === null ? (
                              <span className="text-slate-400">-</span>
                            ) : (
                              <span
                                className={`font-extrabold ${
                                  dosCritical
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-slate-800 dark:text-slate-200'
                                }`}
                              >
                                {item.days_of_supply} hr
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold text-amber-700 dark:text-amber-400">
                            {item.suggested_reorder_qty > 0
                              ? `${item.suggested_reorder_qty} ${item.base_unit}`
                              : '-'}
                          </td>
                          {canViewBuyPrice && velocityData.include_buy_price && (
                            <td className="py-2.5 px-3 text-right font-semibold text-slate-700 dark:text-slate-300">
                              {formatRupiah(item.tied_up_capital_value ?? 0)}
                            </td>
                          )}
                          <td className="py-2.5 px-4 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenVariantDetail(item.variant_id);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-amber-100 dark:hover:bg-amber-950/60 text-slate-700 dark:text-slate-200 text-[11px] font-bold"
                            >
                              Detail
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* ================================================================= */}
      {/* MODAL DETAIL TREN PER VARIAN                                      */}
      {/* ================================================================= */}
      {isDetailModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          onClick={() => setIsDetailModalOpen(false)}
        >
          <div
            className="w-full max-w-2xl bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  {selectedVariantDetail
                    ? `${selectedVariantDetail.variant.product_name} — ${selectedVariantDetail.variant.variant_name}`
                    : 'Analisa Kecepatan Varian'}
                </h3>
                {selectedVariantDetail && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Periode {selectedVariantDetail.period.date_from} s/d{' '}
                    {selectedVariantDetail.period.date_to}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsDetailModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
              {loadingVariantDetail || !selectedVariantDetail ? (
                <div className="flex items-center justify-center py-12 text-slate-500">
                  <Loader2 className="w-6 h-6 animate-spin mr-2 text-amber-500" />
                  Memuat statistik varian...
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                      <div className="text-[10px] uppercase font-bold text-slate-400">Laju Keluar</div>
                      <div className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
                        {selectedVariantDetail.variant.adjusted_daily_outflow}{' '}
                        <span className="text-xs font-normal text-slate-400">
                          {selectedVariantDetail.variant.base_unit}/hr
                        </span>
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                      <div className="text-[10px] uppercase font-bold text-slate-400">Est. Sisa Hari</div>
                      <div className="text-lg font-extrabold text-amber-600 dark:text-amber-400 mt-0.5">
                        {selectedVariantDetail.variant.days_of_supply !== null
                          ? `${selectedVariantDetail.variant.days_of_supply} hari`
                          : '-'}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                      <div className="text-[10px] uppercase font-bold text-slate-400">Total Keluar</div>
                      <div className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
                        {formatStock(selectedVariantDetail.variant.net_demand_qty)}{' '}
                        <span className="text-xs font-normal text-slate-400">
                          {selectedVariantDetail.variant.base_unit}
                        </span>
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50">
                      <div className="text-[10px] uppercase font-bold text-amber-600 dark:text-amber-400">
                        Saran Restock
                      </div>
                      <div className="text-lg font-extrabold text-amber-700 dark:text-amber-300 mt-0.5">
                        {selectedVariantDetail.variant.suggested_reorder_qty}{' '}
                        <span className="text-xs font-normal">
                          {selectedVariantDetail.variant.base_unit}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap gap-x-5 gap-y-1">
                    <span>
                      Stok Bebas / Fisik:{' '}
                      <strong>
                        {formatStock(selectedVariantDetail.variant.available_stock)} /{' '}
                        {formatStock(selectedVariantDetail.variant.current_stock)}{' '}
                        {selectedVariantDetail.variant.base_unit}
                      </strong>
                    </span>
                    <span>
                      Keluar Terakhir:{' '}
                      <strong>
                        {selectedVariantDetail.variant.last_outbound_at
                          ? formatDate(selectedVariantDetail.variant.last_outbound_at)
                          : 'Belum pernah'}
                      </strong>
                    </span>
                    {selectedVariantDetail.variant.non_sale_outflow_qty > 0 && (
                      <span>
                        Non-Jual (Internal/Rusak):{' '}
                        <strong>
                          {formatStock(selectedVariantDetail.variant.non_sale_outflow_qty)}{' '}
                          {selectedVariantDetail.variant.base_unit}
                        </strong>
                      </span>
                    )}
                  </div>

                  <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                    <div className="text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                      Grafik Harian Masuk vs Keluar Varian
                    </div>
                    <DailyFlowChart
                      points={selectedVariantDetail.daily_trend}
                      heightClass="h-36"
                      unitLabel={selectedVariantDetail.variant.base_unit}
                    />
                  </div>

                  <div className="flex justify-end gap-2 pt-2">
                    {canAdjustStock && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsDetailModalOpen(false);
                          onOpenStockAdjust(selectedVariantDetail.variant.variant_id);
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        Sesuaikan / Restock Varian
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setIsDetailModalOpen(false)}
                      className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
                    >
                      Tutup
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

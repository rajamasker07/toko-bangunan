import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  MapPin,
  Package,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Truck,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatStock } from '../utils/format';
import { getVariantStockMetricsForSite, sortStorageSites } from '../utils/siteStock';
import { Pagination } from './common/Pagination';
import type {
  Product,
  ProductVariant,
  StockTransfer,
  StockTransferStatus,
  StockTransferSummary,
  StorageSite,
  VariantUnit,
} from '../types';

export interface TransferPrefillPayload {
  fromSiteId: string;
  toSiteId: string;
  variantId: string;
  qtyUnit: number;
  notes?: string;
}

interface StockTransferViewProps {
  sites: StorageSite[];
  products: Product[];
  prefillTransfer?: TransferPrefillPayload | null;
  onClearPrefill?: () => void;
  onRefreshGlobal: () => void;
  onSummaryChange?: (summary: StockTransferSummary) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

interface TransferCartItem {
  variantId: string;
  productName: string;
  variantName: string;
  sku: string;
  baseUnitName: string;
  units: VariantUnit[];
  selectedUnitName: string;
  conversionFactor: number;
  availableAtSource: number;
  qtyInput: string;
}

const STATUS_META: Record<
  StockTransferStatus,
  { label: string; badgeClass: string; Icon: typeof Clock }
> = {
  IN_TRANSIT: {
    label: 'IN_TRANSIT (Dalam Perjalanan)',
    badgeClass:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
    Icon: Truck,
  },
  COMPLETED: {
    label: 'Selesai Diterima',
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

export const StockTransferView: React.FC<StockTransferViewProps> = ({
  sites,
  products,
  prefillTransfer,
  onClearPrefill,
  onRefreshGlobal,
  onSummaryChange,
  showToast,
}) => {
  const { can } = useAuth();
  const canCreateTransfer = can('transfers:create');

  const [transfers, setTransfers] = useState<StockTransfer[]>([]);
  const [summary, setSummary] = useState<StockTransferSummary>({
    in_transit_count: 0,
    completed_today_count: 0,
    completed_count: 0,
    cancelled_count: 0,
  });
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  // Filters
  const [statusFilter, setStatusFilter] = useState<'ALL' | StockTransferStatus>('ALL');
  const [fromSiteFilter, setFromSiteFilter] = useState('');
  const [toSiteFilter, setToSiteFilter] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);

  // Detail modal
  const [selectedDetail, setSelectedDetail] = useState<StockTransfer | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Create modal
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [fromSiteId, setFromSiteId] = useState('');
  const [toSiteId, setToSiteId] = useState('');
  const [notes, setNotes] = useState('');
  const [variantQuery, setVariantQuery] = useState('');
  const [cart, setCart] = useState<TransferCartItem[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const activeSortedSites = useMemo(
    () => sortStorageSites(sites.filter((s) => s.is_active !== false)),
    [sites]
  );

  const variantLookupMap = useMemo(() => {
    const map = new Map<string, { product: Product; variant: ProductVariant }>();
    for (const p of products) {
      for (const v of p.variants || []) {
        map.set(v.id, { product: p, variant: v });
      }
    }
    return map;
  }, [products]);

  const loadTransfers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getStockTransfers({
        status: statusFilter,
        fromSiteId: fromSiteFilter || undefined,
        toSiteId: toSiteFilter || undefined,
        search: search.trim() || undefined,
        page,
        limit,
      });
      setTransfers(res.data || []);
      setTotal(res.total || 0);
      if (res.summary) {
        setSummary(res.summary);
        onSummaryChange?.(res.summary);
      }
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat daftar transfer stok.', 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, fromSiteFilter, toSiteFilter, search, page, limit, onSummaryChange, showToast]);

  useEffect(() => {
    loadTransfers();
  }, [loadTransfers]);

  // Recalculate available stock in cart whenever fromSiteId or products updates
  useEffect(() => {
    if (!fromSiteId) return;
    setCart((prev) =>
      prev.map((line) => {
        const found = variantLookupMap.get(line.variantId);
        if (!found) return line;
        const metrics = getVariantStockMetricsForSite(found.variant, fromSiteId);
        return { ...line, availableAtSource: metrics.available };
      })
    );
  }, [fromSiteId, variantLookupMap]);

  // Handle prefill from Store Replenishment Analytics
  useEffect(() => {
    if (!prefillTransfer || !canCreateTransfer) return;

    const found = variantLookupMap.get(prefillTransfer.variantId);
    setFromSiteId(prefillTransfer.fromSiteId);
    setToSiteId(prefillTransfer.toSiteId);
    setNotes(prefillTransfer.notes || 'Isi ulang rak Toko Utama dari Gudang');
    setVariantQuery('');

    if (found) {
      const { product, variant } = found;
      const units = variant.units || [];
      const baseUnit = units.find((u) => u.is_base_unit) || units[0];
      const baseName = baseUnit?.unit_name || 'Pcs';
      const metrics = getVariantStockMetricsForSite(variant, prefillTransfer.fromSiteId);
      setCart([
        {
          variantId: variant.id,
          productName: product.name,
          variantName: variant.variant_name,
          sku: variant.sku,
          baseUnitName: baseName,
          units,
          selectedUnitName: baseName,
          conversionFactor: 1,
          availableAtSource: metrics.available,
          qtyInput: String(Math.max(1, prefillTransfer.qtyUnit || 1)),
        },
      ]);
    } else {
      setCart([]);
    }

    setIsCreateOpen(true);
    onClearPrefill?.();
  }, [prefillTransfer, canCreateTransfer, variantLookupMap, onClearPrefill]);

  const openCreateModal = () => {
    const defaultFrom =
      activeSortedSites.find((s) => s.site_type === 'WAREHOUSE') || activeSortedSites[0];
    const defaultTo =
      activeSortedSites.find((s) => s.site_type === 'MAIN_STORE' && s.id !== defaultFrom?.id) ||
      activeSortedSites.find((s) => s.id !== defaultFrom?.id);

    setFromSiteId(defaultFrom?.id || '');
    setToSiteId(defaultTo?.id || '');
    setNotes('');
    setVariantQuery('');
    setCart([]);
    setIsCreateOpen(true);
  };

  const openDetailModal = async (transferId: string) => {
    setLoadingDetail(true);
    setSelectedDetail(null);
    try {
      const detail = await api.getStockTransferById(transferId);
      setSelectedDetail(detail);
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat detail transfer stok.', 'error');
    } finally {
      setLoadingDetail(false);
    }
  };

  const matchingVariants = useMemo(() => {
    const q = variantQuery.trim().toLowerCase();
    const results: Array<{ product: Product; variant: ProductVariant; available: number }> = [];
    for (const p of products) {
      if (p.is_active === false) continue;
      for (const v of p.variants || []) {
        if (v.is_active === false) continue;
        if (q) {
          const match =
            p.name.toLowerCase().includes(q) ||
            v.variant_name.toLowerCase().includes(q) ||
            (v.sku || '').toLowerCase().includes(q) ||
            (v.barcode || '').toLowerCase().includes(q);
          if (!match) continue;
        }
        const metrics = getVariantStockMetricsForSite(v, fromSiteId || undefined);
        if (!q && metrics.available <= 0) continue;
        results.push({ product: p, variant: v, available: metrics.available });
        if (results.length >= 20) break;
      }
      if (results.length >= 20) break;
    }
    return results.sort((a, b) => b.available - a.available);
  }, [products, variantQuery, fromSiteId]);

  const handleAddVariantToCart = (product: Product, variant: ProductVariant) => {
    if (cart.some((c) => c.variantId === variant.id)) {
      showToast('Varian ini sudah ada di daftar pengiriman.', 'info');
      return;
    }
    const units = variant.units || [];
    const baseUnit = units.find((u) => u.is_base_unit) || units[0];
    const baseName = baseUnit?.unit_name || 'Pcs';
    const metrics = getVariantStockMetricsForSite(variant, fromSiteId || undefined);

    setCart((prev) => [
      ...prev,
      {
        variantId: variant.id,
        productName: product.name,
        variantName: variant.variant_name,
        sku: variant.sku,
        baseUnitName: baseName,
        units,
        selectedUnitName: baseName,
        conversionFactor: 1,
        availableAtSource: metrics.available,
        qtyInput: '1',
      },
    ]);
    setVariantQuery('');
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fromSiteId || !toSiteId) {
      showToast('Pilih lokasi asal dan lokasi tujuan.', 'error');
      return;
    }
    if (fromSiteId === toSiteId) {
      showToast('Lokasi asal dan lokasi tujuan tidak boleh sama.', 'error');
      return;
    }
    if (cart.length === 0) {
      showToast('Tambahkan minimal satu item varian untuk ditransfer.', 'error');
      return;
    }

    const itemsPayload: Array<{ variant_id: string; unit_name: string; qty_unit: number }> = [];
    for (const line of cart) {
      const qtyUnit = Number(line.qtyInput);
      if (!Number.isFinite(qtyUnit) || qtyUnit <= 0) {
        showToast(`Qty untuk "${line.productName} - ${line.variantName}" harus lebih dari 0.`, 'error');
        return;
      }
      const qtyBase = qtyUnit * line.conversionFactor;
      if (qtyBase > line.availableAtSource) {
        showToast(
          `Stok bebas "${line.productName} - ${line.variantName}" di lokasi asal hanya ${formatStock(line.availableAtSource)} ${line.baseUnitName}.`,
          'error'
        );
        return;
      }
      itemsPayload.push({
        variant_id: line.variantId,
        unit_name: line.selectedUnitName,
        qty_unit: qtyUnit,
      });
    }

    try {
      setSubmitting(true);
      const created = await api.createStockTransfer({
        from_site_id: fromSiteId,
        to_site_id: toSiteId,
        notes: notes.trim() || null,
        items: itemsPayload,
      });
      showToast(`Transfer stok ${created.transfer_code} berhasil dicatat (${created.status}).`, 'success');
      setIsCreateOpen(false);
      setCart([]);
      await loadTransfers();
      onRefreshGlobal();
    } catch (err: any) {
      showToast(err?.message || 'Gagal memproses transfer stok.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <ArrowLeftRight className="w-6 h-6" />
            </span>
            Monitoring & Transfer Stok Antar-Lokasi
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Pantau pengiriman stok mengambang (IN_TRANSIT), riwayat penerimaan antar-gudang/toko, beserta pelaku kirim & terima.
          </p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={loadTransfers}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-500' : ''}`} />
            <span>Refresh</span>
          </button>
          {canCreateTransfer && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-sm shadow-amber-600/20 transition-all"
            >
              <Plus className="w-4 h-4" />
              <span>Buat Transfer Stok</span>
            </button>
          )}
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => {
            setStatusFilter('IN_TRANSIT');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all ${
            statusFilter === 'IN_TRANSIT'
              ? 'bg-amber-100/80 dark:bg-amber-950/50 border-amber-400 dark:border-amber-600 ring-2 ring-amber-500/20'
              : 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-900/50 hover:border-amber-300'
          }`}
        >
          <div className="flex items-center justify-between text-amber-700 dark:text-amber-400">
            <span className="text-xs font-bold uppercase tracking-wider">Sedang IN_TRANSIT</span>
            <Truck className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-amber-900 dark:text-amber-200 mt-1">
            {summary.in_transit_count}
          </p>
          <p className="text-[11px] text-amber-700/80 dark:text-amber-400/80 mt-0.5">
            Menunggu verifikasi lokasi tujuan
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('COMPLETED');
            setPage(1);
          }}
          className="text-left p-4 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-900/50 hover:border-emerald-300 transition-all"
        >
          <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
            <span className="text-xs font-bold uppercase tracking-wider">Selesai Hari Ini</span>
            <CheckCircle2 className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-emerald-900 dark:text-emerald-200 mt-1">
            {summary.completed_today_count}
          </p>
          <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80 mt-0.5">
            Diterima hari ini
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
              ? 'bg-white dark:bg-slate-900 border-emerald-400 ring-2 ring-emerald-500/20'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
            <span className="text-xs font-bold uppercase tracking-wider">Total Selesai</span>
            <UserCheck className="w-4 h-4 text-emerald-500" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-1">
            {summary.completed_count}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Semua transfer COMPLETED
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
              ? 'bg-rose-100/70 dark:bg-rose-950/40 border-rose-400 ring-2 ring-rose-500/20'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-rose-600 dark:text-rose-400">
            <span className="text-xs font-bold uppercase tracking-wider">Dibatalkan</span>
            <XCircle className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-rose-700 dark:text-rose-300 mt-1">
            {summary.cancelled_count}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Transfer dibatalkan
          </p>
        </button>
      </div>

      {/* Filter Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari kode TRF, produk, SKU, lokasi, atau catatan..."
              className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setPage(1);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <select
            value={fromSiteFilter}
            onChange={(e) => {
              setFromSiteFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold text-slate-700 dark:text-slate-200"
          >
            <option value="">Semua Lokasi Asal</option>
            {activeSortedSites.map((s) => (
              <option key={s.id} value={s.id}>
                Dari: {s.name}
              </option>
            ))}
          </select>

          <select
            value={toSiteFilter}
            onChange={(e) => {
              setToSiteFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold text-slate-700 dark:text-slate-200"
          >
            <option value="">Semua Lokasi Tujuan</option>
            {activeSortedSites.map((s) => (
              <option key={s.id} value={s.id}>
                Ke: {s.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: 'Semua Status' },
                { id: 'IN_TRANSIT', label: `IN_TRANSIT (${summary.in_transit_count})` },
                { id: 'COMPLETED', label: `Selesai (${summary.completed_count})` },
                { id: 'CANCELLED', label: `Dibatalkan (${summary.cancelled_count})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setStatusFilter(opt.id);
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg font-bold transition-colors ${
                  statusFilter === opt.id
                    ? 'bg-amber-600 text-white shadow-2xs'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {(statusFilter !== 'ALL' || fromSiteFilter || toSiteFilter || search) && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter('ALL');
                setFromSiteFilter('');
                setToSiteFilter('');
                setSearch('');
                setPage(1);
              }}
              className="text-[11px] font-bold text-amber-600 dark:text-amber-400 hover:underline"
            >
              Reset Filter
            </button>
          )}
        </div>
      </div>

      {/* Transfers Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
        {loading && transfers.length === 0 ? (
          <div className="py-16 text-center text-slate-500 text-sm">
            <Loader2 className="w-6 h-6 animate-spin text-amber-500 mx-auto mb-2" />
            Memuat riwayat transfer stok...
          </div>
        ) : transfers.length === 0 ? (
          <div className="py-14 text-center space-y-2">
            <ArrowLeftRight className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
              Belum ada transfer stok yang cocok
            </p>
            <p className="text-xs text-slate-500">
              Transfer antar-gudang atau ke Toko Utama akan tercatat lengkap beserta pelaku kirim & terima.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
                  <tr>
                    <th className="py-3 px-4">Kode Transfer</th>
                    <th className="py-3 px-4">Rute Lokasi</th>
                    <th className="py-3 px-4 text-right">Muatan</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Pelaku Kirim</th>
                    <th className="py-3 px-4">Pelaku Terima</th>
                    <th className="py-3 px-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {transfers.map((trf) => {
                    const meta = STATUS_META[trf.status] || STATUS_META.COMPLETED;
                    const StatusIcon = meta.Icon;
                    return (
                      <tr
                        key={trf.id}
                        onClick={() => openDetailModal(trf.id)}
                        className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors cursor-pointer ${
                          trf.status === 'IN_TRANSIT' ? 'bg-amber-500/[0.03]' : ''
                        }`}
                      >
                        <td className="py-3.5 px-4">
                          <div className="font-mono font-extrabold text-slate-900 dark:text-white">
                            {trf.transfer_code}
                          </div>
                          {trf.notes && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-1 max-w-[200px] mt-0.5">
                              {trf.notes}
                            </p>
                          )}
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-1.5 flex-wrap font-bold text-slate-800 dark:text-slate-200">
                            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px]">
                              {trf.from_site_name || trf.from_site_code || '-'}
                            </span>
                            <ArrowRight className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                            <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-[11px]">
                              {trf.to_site_name || trf.to_site_code || '-'}
                            </span>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 text-right font-mono">
                          <span className="font-bold text-slate-900 dark:text-white">
                            {trf.item_count ?? trf.items?.length ?? 0} item
                          </span>
                          <span className="text-[10px] text-slate-400 block">
                            Total qty: {formatStock(trf.total_qty_base ?? 0)}
                          </span>
                        </td>

                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${meta.badgeClass}`}
                          >
                            <StatusIcon className="w-3 h-3" />
                            {meta.label}
                          </span>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="font-bold text-slate-900 dark:text-white">
                            {trf.sent_by_name || 'Sistem'}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {formatDate(trf.sent_at)}
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          {trf.status === 'IN_TRANSIT' ? (
                            <span className="text-[11px] font-bold text-amber-600 dark:text-amber-400">
                              Menunggu verifikasi...
                            </span>
                          ) : trf.received_by_name || trf.received_at ? (
                            <>
                              <div className="font-bold text-slate-900 dark:text-white">
                                {trf.received_by_name || '-'}
                              </div>
                              {trf.received_at && (
                                <div className="text-[10px] text-slate-400">
                                  {formatDate(trf.received_at)}
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openDetailModal(trf.id);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-amber-100 dark:hover:bg-amber-950/60 text-slate-700 dark:text-slate-200 font-bold text-[11px]"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Detail
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <Pagination
              currentPage={page}
              totalItems={total}
              pageSize={limit}
              onPageChange={(nextPage) => setPage(nextPage)}
              onPageSizeChange={(nextLimit) => {
                setLimit(nextLimit);
                setPage(1);
              }}
              pageSizeOptions={[10, 20, 50]}
            />
          </>
        )}
      </div>

      {/* Transfer Detail Modal */}
      {(loadingDetail || selectedDetail) && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !loadingDetail && setSelectedDetail(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[85vh] flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-amber-500" />
                {selectedDetail
                  ? `Detail Transfer ${selectedDetail.transfer_code}`
                  : 'Memuat Detail Transfer...'}
              </h3>
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              {loadingDetail || !selectedDetail ? (
                <div className="py-12 text-center text-slate-500">
                  <Loader2 className="w-5 h-5 animate-spin text-amber-500 mx-auto mb-2" />
                  Memuat rincian item...
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700">
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-400">Rute</span>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5 flex items-center gap-1.5 flex-wrap">
                        <span>{selectedDetail.from_site_name}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-amber-500" />
                        <span>{selectedDetail.to_site_name}</span>
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-400">Status</span>
                      <div className="mt-0.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                            STATUS_META[selectedDetail.status]?.badgeClass || ''
                          }`}
                        >
                          {STATUS_META[selectedDetail.status]?.label || selectedDetail.status}
                        </span>
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-400">
                        Pelaku Kirim
                      </span>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                        {selectedDetail.sent_by_name || '-'} ({formatDate(selectedDetail.sent_at)})
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-400">
                        Pelaku Terima
                      </span>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                        {selectedDetail.received_by_name
                          ? `${selectedDetail.received_by_name} (${selectedDetail.received_at ? formatDate(selectedDetail.received_at) : '-'})`
                          : 'Belum diverifikasi'}
                      </div>
                    </div>
                    {selectedDetail.notes && (
                      <div className="sm:col-span-2">
                        <span className="text-[10px] font-bold uppercase text-slate-400">
                          Catatan Pengiriman
                        </span>
                        <p className="text-slate-700 dark:text-slate-300 mt-0.5">
                          {selectedDetail.notes}
                        </p>
                      </div>
                    )}
                    {selectedDetail.receive_notes && (
                      <div className="sm:col-span-2">
                        <span className="text-[10px] font-bold uppercase text-slate-400">
                          Catatan Penerimaan
                        </span>
                        <p className="text-slate-700 dark:text-slate-300 mt-0.5">
                          {selectedDetail.receive_notes}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                        <tr>
                          <th className="py-2.5 px-3">Produk & Varian</th>
                          <th className="py-2.5 px-3 text-right">Qty Kirim</th>
                          <th className="py-2.5 px-3 text-right">Qty Satuan Dasar</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {(selectedDetail.items || []).map((item) => (
                          <tr key={item.id}>
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-slate-900 dark:text-white">
                                {item.product_name}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {item.variant_name} {item.sku ? `• ${item.sku}` : ''}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 dark:text-white">
                              {formatStock(item.qty_unit)} {item.unit_name}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-600 dark:text-slate-300">
                              {formatStock(item.qty_base)} {item.base_unit || ''}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create Transfer Modal */}
      {isCreateOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !submitting && setIsCreateOpen(false)}
        >
          <div
            className="w-full max-w-3xl max-h-[90vh] flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-amber-500" />
                Buat Transfer Stok Antar-Lokasi
              </h3>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setIsCreateOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitTransfer} className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Lokasi Asal *
                  </label>
                  <div className="relative">
                    <MapPin className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <select
                      value={fromSiteId}
                      onChange={(e) => setFromSiteId(e.target.value)}
                      required
                      className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold text-slate-900 dark:text-white"
                    >
                      <option value="">-- Pilih Lokasi Asal --</option>
                      {activeSortedSites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.code})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Lokasi Tujuan *
                  </label>
                  <div className="relative">
                    <MapPin className="w-3.5 h-3.5 text-amber-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <select
                      value={toSiteId}
                      onChange={(e) => setToSiteId(e.target.value)}
                      required
                      className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold text-slate-900 dark:text-white"
                    >
                      <option value="">-- Pilih Lokasi Tujuan --</option>
                      {activeSortedSites
                        .filter((s) => s.id !== fromSiteId)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.code})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Tambah Item Varian
                </label>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={variantQuery}
                    onChange={(e) => setVariantQuery(e.target.value)}
                    placeholder="Ketik nama produk, varian, SKU, atau barcode..."
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                {variantQuery.trim() && (
                  <div className="mt-1.5 max-h-44 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 shadow-lg">
                    {matchingVariants.length === 0 ? (
                      <div className="p-3 text-center text-slate-400">
                        Tidak ada varian aktif yang cocok.
                      </div>
                    ) : (
                      matchingVariants.map(({ product, variant, available }) => {
                        const baseName =
                          variant.units?.find((u) => u.is_base_unit)?.unit_name ||
                          variant.units?.[0]?.unit_name ||
                          'Pcs';
                        return (
                          <button
                            key={variant.id}
                            type="button"
                            onClick={() => handleAddVariantToCart(product, variant)}
                            className="w-full px-3 py-2 flex items-center justify-between text-left hover:bg-amber-50 dark:hover:bg-amber-950/30 transition-colors"
                          >
                            <div>
                              <div className="font-bold text-slate-900 dark:text-white">
                                {product.name} — {variant.variant_name}
                              </div>
                              <div className="text-[10px] font-mono text-slate-400">
                                SKU: {variant.sku}
                              </div>
                            </div>
                            <span
                              className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded ${
                                available > 0
                                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                              }`}
                            >
                              Bebas: {formatStock(available)} {baseName}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {/* Cart Items */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                {cart.length === 0 ? (
                  <div className="py-8 text-center text-slate-400">
                    <Package className="w-8 h-8 mx-auto mb-1 opacity-50" />
                    Belum ada item dipilih. Cari varian di atas untuk menambahkan.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="py-2 px-3">Produk & Varian</th>
                        <th className="py-2 px-3">Satuan</th>
                        <th className="py-2 px-3 text-right">Qty Transfer</th>
                        <th className="py-2 px-3 text-right">Bebas Asal</th>
                        <th className="py-2 px-3 text-right">Hapus</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {cart.map((line, idx) => {
                        const qtyUnit = Number(line.qtyInput) || 0;
                        const qtyBase = qtyUnit * line.conversionFactor;
                        const overStock = qtyBase > line.availableAtSource;

                        return (
                          <tr key={line.variantId}>
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-slate-900 dark:text-white">
                                {line.productName}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {line.variantName} ({line.sku})
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              <select
                                value={line.selectedUnitName}
                                onChange={(e) => {
                                  const nextName = e.target.value;
                                  const matchedUnit = line.units.find(
                                    (u) => u.unit_name === nextName
                                  );
                                  const nextFactor = Number(matchedUnit?.conversion_factor || 1);
                                  setCart((prev) =>
                                    prev.map((c, i) =>
                                      i === idx
                                        ? {
                                            ...c,
                                            selectedUnitName: nextName,
                                            conversionFactor: nextFactor,
                                          }
                                        : c
                                    )
                                  );
                                }}
                                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold"
                              >
                                {(line.units.length > 0
                                  ? line.units
                                  : [
                                      {
                                        id: 'base',
                                        unit_name: line.baseUnitName,
                                        conversion_factor: 1,
                                        is_base_unit: true,
                                        sell_price: 0,
                                      },
                                    ]
                                ).map((u) => (
                                  <option key={u.id || u.unit_name} value={u.unit_name}>
                                    {u.unit_name} (×{Number(u.conversion_factor || 1)})
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <input
                                type="number"
                                min="0.01"
                                step="any"
                                value={line.qtyInput}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setCart((prev) =>
                                    prev.map((c, i) =>
                                      i === idx ? { ...c, qtyInput: val } : c
                                    )
                                  );
                                }}
                                className={`w-24 text-right px-2 py-1 rounded-lg border font-mono font-bold ${
                                  overStock
                                    ? 'border-rose-400 bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800'
                                }`}
                              />
                              <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                                = {formatStock(qtyBase)} {line.baseUnitName}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono">
                              <span
                                className={
                                  overStock
                                    ? 'text-rose-600 font-bold'
                                    : 'text-emerald-600 dark:text-emerald-400 font-bold'
                                }
                              >
                                {formatStock(line.availableAtSource)} {line.baseUnitName}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  setCart((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="p-1 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Catatan Transfer
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Contoh: Isi ulang rak depan pagi / Kiriman antar-gudang"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setIsCreateOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-bold text-slate-600 dark:text-slate-300"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submitting || cart.length === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold shadow-sm disabled:opacity-50"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Proses Transfer Stok</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  FileDown,
  FileSpreadsheet,
  Layers,
  Loader2,
  PackageCheck,
  Printer,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { APP_BRAND } from '../../config/branding';
import { formatDate, formatStock } from '../../utils/format';
import {
  exportStockCardCsv,
  exportStockCardXlsx,
  getStockMovementLabel,
  printStockCardReport,
  type StockCardMovementItem,
  type StockCardSummaryRow,
} from '../../utils/stockCardExport';
import { Pagination } from '../common/Pagination';
import type { Product, StockMovement, StorageSite } from '../../types';

interface StockCardReportTabProps {
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

interface VariantOption {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string;
  sku: string;
  unitName: string;
  currentStock: number;
  siteStocks: Array<{ siteId: string; siteName: string; currentStock: number }>;
}

type DatePresetId = 'today' | '7d' | '30d' | '90d' | 'this_month' | 'last_month';

function formatLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getPresetRange(preset: DatePresetId): { start: string; end: string } {
  const now = new Date();
  const todayStr = formatLocalIsoDate(now);

  switch (preset) {
    case 'today':
      return { start: todayStr, end: todayStr };
    case '7d': {
      const s = new Date(now);
      s.setDate(s.getDate() - 6);
      return { start: formatLocalIsoDate(s), end: todayStr };
    }
    case '30d': {
      const s = new Date(now);
      s.setDate(s.getDate() - 29);
      return { start: formatLocalIsoDate(s), end: todayStr };
    }
    case '90d': {
      const s = new Date(now);
      s.setDate(s.getDate() - 89);
      return { start: formatLocalIsoDate(s), end: todayStr };
    }
    case 'this_month': {
      const s = new Date(now.getFullYear(), now.getMonth(), 1);
      return { start: formatLocalIsoDate(s), end: todayStr };
    }
    case 'last_month': {
      const s = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const e = new Date(now.getFullYear(), now.getMonth(), 0);
      return { start: formatLocalIsoDate(s), end: formatLocalIsoDate(e) };
    }
  }
}

const DATE_PRESETS: Array<{ id: DatePresetId; label: string }> = [
  { id: 'today', label: 'Hari Ini' },
  { id: '7d', label: '7 Hari' },
  { id: '30d', label: '30 Hari' },
  { id: '90d', label: '90 Hari' },
  { id: 'this_month', label: 'Bulan Ini' },
  { id: 'last_month', label: 'Bulan Lalu' },
];

const PAGE_SIZE = 20;
const FETCH_CHUNK = 1000;
const MAX_FETCH_MOVEMENTS = 3000;
const PRODUCT_PICKER_PAGE_SIZE = 25;

function roundQty(n: number): number {
  return Math.round(n * 100) / 100;
}

function mapProductsToVariantOptions(products: Product[], rawQuery: string): VariantOption[] {
  const q = rawQuery.trim().toLowerCase();
  const opts: VariantOption[] = [];

  for (const p of products) {
    const variants = p.variants || [];
    const productMatches = !q || p.name.toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q);
    const matchingSubVariants = !productMatches
      ? variants.filter(
          (v) =>
            v.variant_name.toLowerCase().includes(q) ||
            (v.sku || '').toLowerCase().includes(q) ||
            (v.barcode || '').toLowerCase().includes(q)
        )
      : [];
    const targetVariants = matchingSubVariants.length > 0 ? matchingSubVariants : variants;

    for (const v of targetVariants) {
      const baseUnit =
        v.units?.find((u) => u.is_base_unit)?.unit_name ||
        v.units?.[0]?.unit_name ||
        'unit';
      opts.push({
        variantId: v.id,
        productId: p.id,
        productName: p.name,
        variantName: v.variant_name,
        sku: v.sku || '',
        unitName: baseUnit,
        currentStock: Number(v.current_stock) || 0,
        siteStocks: (v.site_stocks || []).map((ss) => ({
          siteId: ss.site_id,
          siteName: ss.site_name || 'Gudang Utama',
          currentStock: Number(ss.current_stock) || 0,
        })),
      });
    }
  }
  return opts;
}

export const StockCardReportTab: React.FC<StockCardReportTabProps> = ({ showToast }) => {
  const { user } = useAuth();
  const initialRange = useMemo(() => getPresetRange('30d'), []);

  const [startDate, setStartDate] = useState(initialRange.start);
  const [endDate, setEndDate] = useState(initialRange.end);
  const [siteId, setSiteId] = useState('');
  const [selectedVariant, setSelectedVariant] = useState<VariantOption | null>(null);
  const selectedVariantId = selectedVariant?.variantId || '';
  const selectedVariantRef = useRef<VariantOption | null>(null);
  selectedVariantRef.current = selectedVariant;

  const [search, setSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());

  const [sites, setSites] = useState<StorageSite[]>([]);
  const [summaryRows, setSummaryRows] = useState<StockCardSummaryRow[]>([]);
  const [loading, setLoading] = useState(true);

  // Searchable + lazy-loaded Produk / Varian combobox state
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [debouncedPickerQuery, setDebouncedPickerQuery] = useState('');
  const [variantOptions, setVariantOptions] = useState<VariantOption[]>([]);
  const [nextProductOffset, setNextProductOffset] = useState(0);
  const [hasMoreProducts, setHasMoreProducts] = useState(true);
  const [loadingVariants, setLoadingVariants] = useState(false);
  const pickerWrapperRef = useRef<HTMLDivElement>(null);
  const pickerInputRef = useRef<HTMLInputElement>(null);
  const pickerAbortRef = useRef<AbortController | null>(null);

  const activePreset = useMemo<DatePresetId | null>(() => {
    for (const p of DATE_PRESETS) {
      const r = getPresetRange(p.id);
      if (r.start === startDate && r.end === endDate) return p.id;
    }
    return null;
  }, [startDate, endDate]);

  const handleApplyPreset = (preset: DatePresetId) => {
    const r = getPresetRange(preset);
    setStartDate(r.start);
    setEndDate(r.end);
    setCurrentPage(1);
  };

  const loadSites = useCallback(async () => {
    try {
      const siteList = await api.getSites({ isActive: true });
      setSites(siteList || []);
    } catch {
      // Non-blocking fallback
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedPickerQuery(pickerQuery.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [pickerQuery]);

  const fetchVariantBatch = useCallback(
    async (offset: number, queryStr: string, replace: boolean) => {
      if (pickerAbortRef.current) {
        pickerAbortRef.current.abort();
      }
      const controller = new AbortController();
      pickerAbortRef.current = controller;

      try {
        setLoadingVariants(true);
        const productBatch = await api.getProducts(
          {
            search: queryStr || undefined,
            mode: 'keyword',
            limit: PRODUCT_PICKER_PAGE_SIZE,
            offset,
          },
          { signal: controller.signal }
        );
        if (controller.signal.aborted) return;

        const list = productBatch || [];
        const mapped = mapProductsToVariantOptions(list, queryStr);

        setVariantOptions((prev) => {
          if (replace) return mapped;
          const seen = new Set(prev.map((item) => item.variantId));
          const merged = [...prev];
          for (const item of mapped) {
            if (!seen.has(item.variantId)) {
              seen.add(item.variantId);
              merged.push(item);
            }
          }
          return merged;
        });
        setNextProductOffset(offset + list.length);
        setHasMoreProducts(list.length >= PRODUCT_PICKER_PAGE_SIZE);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
      } finally {
        if (!controller.signal.aborted) {
          setLoadingVariants(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!pickerOpen) return;
    const focusTimer = window.setTimeout(() => pickerInputRef.current?.focus(), 0);
    void fetchVariantBatch(0, debouncedPickerQuery, true);
    return () => window.clearTimeout(focusTimer);
  }, [pickerOpen, debouncedPickerQuery, fetchVariantBatch]);

  useEffect(() => {
    if (!pickerOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (pickerWrapperRef.current && !pickerWrapperRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [pickerOpen]);

  useEffect(() => {
    return () => {
      pickerAbortRef.current?.abort();
    };
  }, []);

  const handlePickerScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (loadingVariants || !hasMoreProducts) return;
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 36) {
      void fetchVariantBatch(nextProductOffset, debouncedPickerQuery, false);
    }
  };

  const loadReport = useCallback(async () => {
    if (startDate && endDate && startDate > endDate) {
      showToast('Tanggal awal tidak boleh lebih besar dari tanggal akhir', 'error');
      return;
    }

    try {
      setLoading(true);
      const activeSelected = selectedVariantRef.current;
      const dateFromIso = startDate ? new Date(`${startDate}T00:00:00`).toISOString() : undefined;
      const dateToIso = endDate ? new Date(`${endDate}T23:59:59.999`).toISOString() : undefined;

      const allMovements: StockMovement[] = [];
      let offset = 0;

      while (offset < MAX_FETCH_MOVEMENTS) {
        const res = await api.getStockMovements({
          variantId: selectedVariantId || undefined,
          siteId: siteId || undefined,
          dateFrom: dateFromIso,
          dateTo: dateToIso,
          limit: FETCH_CHUNK,
          offset,
        });
        const batch = res.items || [];
        allMovements.push(...batch);
        if (batch.length < FETCH_CHUNK || allMovements.length >= res.total) {
          break;
        }
        offset += FETCH_CHUNK;
      }

      // Group movements by (variant_id, site_id)
      const grouped = new Map<string, StockMovement[]>();
      for (const m of allMovements) {
        const sKey = m.site_id || 'DEFAULT';
        const gKey = `${m.variant_id}::${sKey}`;
        const list = grouped.get(gKey);
        if (list) {
          list.push(m);
        } else {
          grouped.set(gKey, [m]);
        }
      }

      const builtRows: StockCardSummaryRow[] = [];

      for (const [gKey, list] of grouped.entries()) {
        // Sort ascending chronologically to derive accurate opening & closing stock
        list.sort(
          (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
        );
        const first = list[0];
        const last = list[list.length - 1];

        const openingStock = roundQty(Number(first.previous_stock) || 0);
        let inQty = 0;
        let outQty = 0;

        const detailItems: StockCardMovementItem[] = list.map((m) => {
          const change = Number(m.quantity_change) || 0;
          const mIn = change > 0 ? roundQty(change) : 0;
          const mOut = change < 0 ? roundQty(Math.abs(change)) : 0;
          inQty = roundQty(inQty + mIn);
          outQty = roundQty(outQty + mOut);

          return {
            id: m.id,
            createdAt: m.created_at,
            movementType: m.movement_type,
            movementLabel: getStockMovementLabel(m.movement_type),
            referenceNo: m.reference_no || '-',
            previousStock: roundQty(Number(m.previous_stock) || 0),
            inQty: mIn,
            outQty: mOut,
            currentStock: roundQty(Number(m.current_stock) || 0),
            notes: m.notes || '-',
            createdBy: m.created_by || m.created_by_username || '-',
          };
        });

        const closingStock =
          last.current_stock !== undefined && last.current_stock !== null
            ? roundQty(Number(last.current_stock))
            : roundQty(openingStock + inQty - outQty);

        const unitName =
          first.base_unit_name ||
          (activeSelected?.variantId === first.variant_id ? activeSelected.unitName : undefined) ||
          'unit';

        builtRows.push({
          key: gKey,
          productId: first.product_id,
          variantId: first.variant_id,
          productName: first.product_name,
          variantName: first.variant_name,
          sku: first.variant_sku || '',
          siteId: first.site_id || '',
          siteName: first.site_name || 'Gudang Utama',
          unitName,
          openingStock,
          inQty,
          outQty,
          closingStock,
          movementCount: detailItems.length,
          movements: detailItems,
        });
      }

      // Fallback when a specific variant is selected but had 0 movements in the period
      if (builtRows.length === 0 && selectedVariantId) {
        const opt =
          activeSelected && activeSelected.variantId === selectedVariantId ? activeSelected : null;
        if (opt) {
          const beforeIso = startDate
            ? new Date(new Date(`${startDate}T00:00:00`).getTime() - 1).toISOString()
            : undefined;
          const priorRes = await api
            .getStockMovements({
              variantId: selectedVariantId,
              siteId: siteId || undefined,
              dateTo: beforeIso,
              limit: 20,
              offset: 0,
            })
            .catch(() => ({ total: 0, items: [] as StockMovement[] }));

          if (priorRes.items.length > 0) {
            const seenSites = new Set<string>();
            for (const pm of priorRes.items) {
              const sKey = pm.site_id || 'DEFAULT';
              if (seenSites.has(sKey)) continue;
              seenSites.add(sKey);
              const bal = roundQty(Number(pm.current_stock) || 0);
              builtRows.push({
                key: `${opt.variantId}::${sKey}`,
                productId: opt.productId,
                variantId: opt.variantId,
                productName: opt.productName,
                variantName: opt.variantName,
                sku: opt.sku,
                siteId: pm.site_id || '',
                siteName: pm.site_name || 'Gudang Utama',
                unitName: pm.base_unit_name || opt.unitName,
                openingStock: bal,
                inQty: 0,
                outQty: 0,
                closingStock: bal,
                movementCount: 0,
                movements: [],
              });
            }
          } else if (opt.siteStocks.length > 0) {
            for (const ss of opt.siteStocks) {
              if (siteId && ss.siteId !== siteId) continue;
              builtRows.push({
                key: `${opt.variantId}::${ss.siteId}`,
                productId: opt.productId,
                variantId: opt.variantId,
                productName: opt.productName,
                variantName: opt.variantName,
                sku: opt.sku,
                siteId: ss.siteId,
                siteName: ss.siteName,
                unitName: opt.unitName,
                openingStock: ss.currentStock,
                inQty: 0,
                outQty: 0,
                closingStock: ss.currentStock,
                movementCount: 0,
                movements: [],
              });
            }
          }
        }
      }

      builtRows.sort((a, b) =>
        `${a.productName} ${a.variantName} ${a.siteName}`.localeCompare(
          `${b.productName} ${b.variantName} ${b.siteName}`,
          'id'
        )
      );

      setSummaryRows(builtRows);
      setCurrentPage(1);

      // Auto-expand when user explicitly filtered to a single variant
      if (selectedVariantId && builtRows.length <= 5) {
        setExpandedKeys(new Set(builtRows.filter((r) => r.movements.length > 0).map((r) => r.key)));
      } else {
        setExpandedKeys(new Set());
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat Kartu Stok';
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, siteId, selectedVariantId, showToast]);

  useEffect(() => {
    void loadSites();
  }, [loadSites]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return summaryRows;
    return summaryRows.filter((r) => {
      const summaryHay = `${r.productName} ${r.variantName} ${r.sku} ${r.siteName}`.toLowerCase();
      if (summaryHay.includes(q)) return true;
      return r.movements.some((m) =>
        `${m.referenceNo} ${m.notes} ${m.movementLabel} ${m.createdBy}`.toLowerCase().includes(q)
      );
    });
  }, [summaryRows, search]);

  const stats = useMemo(() => {
    let totalOpening = 0;
    let totalIn = 0;
    let totalOut = 0;
    let totalClosing = 0;
    let totalMovements = 0;
    for (const r of filteredRows) {
      totalOpening = roundQty(totalOpening + r.openingStock);
      totalIn = roundQty(totalIn + r.inQty);
      totalOut = roundQty(totalOut + r.outQty);
      totalClosing = roundQty(totalClosing + r.closingStock);
      totalMovements += r.movementCount;
    }
    return { totalOpening, totalIn, totalOut, totalClosing, totalMovements };
  }, [filteredRows]);

  const paginatedRows = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredRows.slice(start, start + PAGE_SIZE);
  }, [filteredRows, currentPage]);

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const locationLabel = siteId
    ? sites.find((s) => s.id === siteId)?.name || 'Lokasi terpilih'
    : 'Semua Lokasi';

  const productLabel = useMemo(() => {
    if (!selectedVariant) return 'Semua Produk & Varian';
    return `${selectedVariant.productName} — ${selectedVariant.variantName}${
      selectedVariant.sku ? ` (${selectedVariant.sku})` : ''
    }`;
  }, [selectedVariant]);

  const buildMeta = () => ({
    storeName: APP_BRAND.name,
    tagline: APP_BRAND.tagline,
    printedBy: user?.full_name || user?.username || 'Admin',
    startDate,
    endDate,
    locationLabel,
    productLabel,
    searchQuery: search.trim() || undefined,
    totalOpening: stats.totalOpening,
    totalIn: stats.totalIn,
    totalOut: stats.totalOut,
    totalClosing: stats.totalClosing,
    includeAllDetailsInPrint: Boolean(selectedVariantId),
    expandedKeys,
  });

  const handleExportCsv = () => {
    if (filteredRows.length === 0) {
      showToast('Tidak ada data untuk diexport', 'info');
      return;
    }
    exportStockCardCsv(filteredRows, buildMeta());
    showToast('File CSV (.csv) berhasil diunduh', 'success');
  };

  const handleExportXlsx = () => {
    if (filteredRows.length === 0) {
      showToast('Tidak ada data untuk diexport', 'info');
      return;
    }
    exportStockCardXlsx(filteredRows, buildMeta());
    showToast('File Excel (.xlsx) berhasil diunduh', 'success');
  };

  const handlePrint = () => {
    if (filteredRows.length === 0) {
      showToast('Tidak ada data untuk dicetak', 'info');
      return;
    }
    const opened = printStockCardReport(filteredRows, buildMeta());
    if (!opened) {
      showToast('Pop-up cetak diblokir browser. Izinkan pop-up untuk mencetak laporan.', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* Toolbar & filters */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Kartu Stok / Mutasi per Produk &amp; Lokasi
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Ringkasan saldo awal, masuk, keluar, dan saldo akhir. Klik baris untuk melihat rincian mutasi kronologis.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadReport()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={loading || filteredRows.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <FileDown className="w-3.5 h-3.5" />
              Export .csv
            </button>
            <button
              type="button"
              onClick={handleExportXlsx}
              disabled={loading || filteredRows.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Export .xlsx
            </button>
            <button
              type="button"
              onClick={handlePrint}
              disabled={loading || filteredRows.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5" />
              Cetak / PDF
            </button>
          </div>
        </div>

        {/* Quick date preset pins */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-1">
            Periode Cepat:
          </span>
          {DATE_PRESETS.map((preset) => {
            const isActive = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleApplyPreset(preset.id)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${
                  isActive
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Dari Tanggal</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Sampai Tanggal</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Titik Lokasi</label>
            <select
              value={siteId}
              onChange={(e) => {
                setSiteId(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="">Semua Lokasi</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2 relative" ref={pickerWrapperRef}>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Produk / Varian
            </label>
            <div className="relative">
              <button
                type="button"
                onClick={() => setPickerOpen((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-left hover:border-slate-400 dark:hover:border-slate-600"
              >
                <span className="truncate">
                  {selectedVariant
                    ? `${selectedVariant.productName} — ${selectedVariant.variantName}${
                        selectedVariant.sku ? ` (${selectedVariant.sku})` : ''
                      }`
                    : 'Semua Produk & Varian (yang bermutasi)'}
                </span>
                <span className="flex items-center gap-1 shrink-0 text-slate-400">
                  {selectedVariant && (
                    <span
                      role="button"
                      tabIndex={0}
                      title="Reset pilihan produk/varian"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedVariant(null);
                        setCurrentPage(1);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          setSelectedVariant(null);
                          setCurrentPage(1);
                        }
                      }}
                      className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                    >
                      <X className="w-3 h-3" />
                    </span>
                  )}
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform ${pickerOpen ? 'rotate-180' : ''}`}
                  />
                </span>
              </button>

              {pickerOpen && (
                <div
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setPickerOpen(false);
                  }}
                  className="absolute z-30 mt-1 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden"
                >
                  <div className="p-2 border-b border-slate-200 dark:border-slate-800">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        ref={pickerInputRef}
                        type="text"
                        value={pickerQuery}
                        onChange={(e) => setPickerQuery(e.target.value)}
                        placeholder="Ketik nama produk, varian, SKU, atau barcode..."
                        className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-500"
                      />
                      {pickerQuery && (
                        <button
                          type="button"
                          onClick={() => setPickerQuery('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div
                    onScroll={handlePickerScroll}
                    className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedVariant(null);
                        setPickerOpen(false);
                        setCurrentPage(1);
                      }}
                      className={`w-full flex items-center justify-between px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                        !selectedVariant
                          ? 'bg-slate-50 dark:bg-slate-800/50 font-semibold text-slate-900 dark:text-slate-100'
                          : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <span>Semua Produk &amp; Varian (yang bermutasi)</span>
                      {!selectedVariant && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                    </button>

                    {variantOptions.map((v) => {
                      const isSelected = selectedVariant?.variantId === v.variantId;
                      return (
                        <button
                          key={v.variantId}
                          type="button"
                          onClick={() => {
                            setSelectedVariant(v);
                            setPickerOpen(false);
                            setCurrentPage(1);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                            isSelected
                              ? 'bg-emerald-50/70 dark:bg-emerald-950/30 text-slate-900 dark:text-slate-100'
                              : 'text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">{v.productName}</div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {v.variantName}
                              {v.sku ? ` • ${v.sku}` : ''}
                              {` • Stok: ${formatStock(v.currentStock)} ${v.unitName}`}
                            </div>
                          </div>
                          {isSelected && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                        </button>
                      );
                    })}

                    {loadingVariants && (
                      <div className="px-3 py-2.5 flex items-center justify-center gap-1.5 text-[11px] text-slate-500">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Memuat produk/varian...
                      </div>
                    )}

                    {!loadingVariants && variantOptions.length === 0 && (
                      <div className="px-3 py-4 text-center text-[11px] text-slate-500">
                        Produk atau varian tidak ditemukan.
                      </div>
                    )}

                    {!loadingVariants && hasMoreProducts && variantOptions.length > 0 && (
                      <div className="px-3 py-1.5 text-center text-[10px] text-slate-400">
                        Gulir ke bawah untuk memuat lebih banyak...
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setCurrentPage(1);
            }}
            placeholder="Filter cepat nama produk, varian, SKU, lokasi, no. referensi, atau catatan..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Summary KPI cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Saldo Awal</span>
            <Layers className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
            {formatStock(stats.totalOpening)}
          </div>
          <div className="text-[11px] text-slate-500">{filteredRows.length} produk-lokasi</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Total Masuk</span>
            <ArrowDownLeft className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="mt-1 text-lg font-bold text-emerald-700 dark:text-emerald-400">
            +{formatStock(stats.totalIn)}
          </div>
          <div className="text-[11px] text-slate-500">Akumulasi penambahan</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Total Keluar</span>
            <ArrowUpRight className="w-4 h-4 text-rose-500" />
          </div>
          <div className="mt-1 text-lg font-bold text-rose-700 dark:text-rose-400">
            -{formatStock(stats.totalOut)}
          </div>
          <div className="text-[11px] text-slate-500">Akumulasi pengurangan</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Saldo Akhir</span>
            <PackageCheck className="w-4 h-4 text-sky-500" />
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
            {formatStock(stats.totalClosing)}
          </div>
          <div className="text-[11px] text-slate-500">{stats.totalMovements} transaksi mutasi</div>
        </div>
      </div>

      {/* Summary + Expandable Chronological Mutations Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        {loading ? (
          <div className="py-16 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Memuat data Kartu Stok...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-500">
            Tidak ada mutasi stok pada rentang tanggal dan filter ini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="w-8 px-2 py-2.5" />
                  <th className="text-left px-3 py-2.5 font-semibold">Produk / Varian</th>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Lokasi</th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">
                    Saldo Awal
                  </th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Masuk</th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Keluar</th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">
                    Saldo Akhir
                  </th>
                  <th className="text-center px-3 py-2.5 font-semibold whitespace-nowrap">
                    Mutasi
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {paginatedRows.map((r) => {
                  const isExpanded = expandedKeys.has(r.key);
                  const canExpand = r.movements.length > 0;
                  return (
                    <React.Fragment key={r.key}>
                      <tr
                        onClick={() => canExpand && toggleExpand(r.key)}
                        className={`text-slate-700 dark:text-slate-200 transition-colors ${
                          canExpand
                            ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            : ''
                        } ${isExpanded ? 'bg-slate-50/80 dark:bg-slate-800/30' : ''}`}
                      >
                        <td className="px-2 py-2.5 text-center text-slate-400">
                          {canExpand ? (
                            isExpanded ? (
                              <ChevronDown className="w-4 h-4 inline" />
                            ) : (
                              <ChevronRight className="w-4 h-4 inline" />
                            )
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {r.productName}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {r.variantName}
                            {r.sku ? ` • ${r.sku}` : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">{r.siteName}</td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap font-medium">
                          {formatStock(r.openingStock)} {r.unitName}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap font-semibold text-emerald-700 dark:text-emerald-400">
                          +{formatStock(r.inQty)} {r.unitName}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap font-semibold text-rose-700 dark:text-rose-400">
                          -{formatStock(r.outQty)} {r.unitName}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap font-bold text-slate-900 dark:text-slate-100">
                          {formatStock(r.closingStock)} {r.unitName}
                        </td>
                        <td className="px-3 py-2.5 text-center whitespace-nowrap">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            {r.movementCount}x
                          </span>
                        </td>
                      </tr>

                      {isExpanded && r.movements.length > 0 && (
                        <tr className="bg-slate-50/60 dark:bg-slate-950/50">
                          <td colSpan={8} className="px-4 py-3">
                            <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden bg-white dark:bg-slate-900">
                              <div className="px-3 py-2 bg-slate-100/80 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                <span className="font-semibold text-slate-700 dark:text-slate-200">
                                  Rincian Mutasi Kronologis — {r.productName} ({r.variantName}) @{' '}
                                  {r.siteName}
                                </span>
                                <span className="text-slate-500">
                                  Saldo Awal: <strong>{formatStock(r.openingStock)}</strong> &rarr; Saldo Akhir:{' '}
                                  <strong>{formatStock(r.closingStock)}</strong> {r.unitName}
                                </span>
                              </div>
                              <div className="overflow-x-auto">
                                <table className="w-full text-[11px]">
                                  <thead className="bg-slate-50 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                                    <tr>
                                      <th className="text-left px-3 py-1.5 font-semibold whitespace-nowrap">
                                        Tanggal
                                      </th>
                                      <th className="text-left px-3 py-1.5 font-semibold whitespace-nowrap">
                                        Tipe Mutasi
                                      </th>
                                      <th className="text-left px-3 py-1.5 font-semibold whitespace-nowrap">
                                        Referensi
                                      </th>
                                      <th className="text-right px-3 py-1.5 font-semibold whitespace-nowrap">
                                        Masuk
                                      </th>
                                      <th className="text-right px-3 py-1.5 font-semibold whitespace-nowrap">
                                        Keluar
                                      </th>
                                      <th className="text-right px-3 py-1.5 font-semibold whitespace-nowrap">
                                        Saldo
                                      </th>
                                      <th className="text-left px-3 py-1.5 font-semibold">
                                        Catatan
                                      </th>
                                      <th className="text-left px-3 py-1.5 font-semibold whitespace-nowrap">
                                        Oleh
                                      </th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                                    {r.movements.map((m) => (
                                      <tr
                                        key={m.id}
                                        className="text-slate-700 dark:text-slate-300"
                                      >
                                        <td className="px-3 py-1.5 whitespace-nowrap">
                                          {formatDate(m.createdAt)}
                                        </td>
                                        <td className="px-3 py-1.5 whitespace-nowrap">
                                          <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                            {m.movementLabel}
                                          </span>
                                        </td>
                                        <td className="px-3 py-1.5 font-mono whitespace-nowrap">
                                          {m.referenceNo}
                                        </td>
                                        <td className="px-3 py-1.5 text-right whitespace-nowrap font-semibold text-emerald-700 dark:text-emerald-400">
                                          {m.inQty > 0 ? `+${formatStock(m.inQty)}` : '-'}
                                        </td>
                                        <td className="px-3 py-1.5 text-right whitespace-nowrap font-semibold text-rose-700 dark:text-rose-400">
                                          {m.outQty > 0 ? `-${formatStock(m.outQty)}` : '-'}
                                        </td>
                                        <td className="px-3 py-1.5 text-right whitespace-nowrap font-bold text-slate-900 dark:text-slate-100">
                                          {formatStock(m.currentStock)} {r.unitName}
                                        </td>
                                        <td className="px-3 py-1.5 text-slate-500 dark:text-slate-400 max-w-[240px] truncate">
                                          {m.notes}
                                        </td>
                                        <td className="px-3 py-1.5 whitespace-nowrap text-slate-500">
                                          {m.createdBy}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {!loading && filteredRows.length > PAGE_SIZE && (
          <div className="border-t border-slate-200 dark:border-slate-800 px-3 py-2">
            <Pagination
              currentPage={currentPage}
              totalItems={filteredRows.length}
              pageSize={PAGE_SIZE}
              onPageChange={setCurrentPage}
            />
          </div>
        )}
      </div>
    </div>
  );
};

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ClipboardCheck,
  FileDown,
  FileSpreadsheet,
  Loader2,
  Printer,
  RefreshCw,
  Scale,
  Search,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { APP_BRAND } from '../../config/branding';
import { formatDate, formatRupiah, formatStock } from '../../utils/format';
import {
  exportOpnameVarianceCsv,
  exportOpnameVarianceXlsx,
  formatSignedRupiah,
  getBasisLabel,
  getOpnameStatusLabel,
  getUnitPriceByBasis,
  getVarianceValueByBasis,
  printOpnameVarianceReport,
  type OpnameValuationBasis,
  type OpnameVarianceStats,
} from '../../utils/opnameVarianceExport';
import { Pagination } from '../common/Pagination';
import type {
  StockOpnameSessionSummary,
  StockOpnameVarianceReportItem,
  StorageSite,
} from '../../types';

interface OpnameVarianceReportTabProps {
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type DatePresetId = 'today' | '7d' | '30d' | '90d' | 'this_month' | 'last_month';
type StatusFilterMode = 'COMPLETED' | 'COMPLETED,PENDING_APPROVAL' | 'PENDING_APPROVAL';
type RowFilterMode = 'ONLY_VARIANCE' | 'ALL_COUNTED';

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

const STATUS_FILTER_LABELS: Record<StatusFilterMode, string> = {
  COMPLETED: 'Selesai (Committed)',
  'COMPLETED,PENDING_APPROVAL': 'Selesai + Menunggu Approval',
  PENDING_APPROVAL: 'Menunggu Approval',
};

const ROW_MODE_LABELS: Record<RowFilterMode, string> = {
  ONLY_VARIANCE: 'Hanya Item Berselisih',
  ALL_COUNTED: 'Semua Item Terhitung',
};

const PAGE_SIZE = 20;
const FETCH_CHUNK = 1000;
const MAX_FETCH_ITEMS = 3000;
const SESSION_PICKER_PAGE_SIZE = 25;

function roundNum(n: number): number {
  return Math.round(n * 100) / 100;
}

export const OpnameVarianceReportTab: React.FC<OpnameVarianceReportTabProps> = ({ showToast }) => {
  const { user } = useAuth();
  const initialRange = useMemo(() => getPresetRange('30d'), []);

  const [startDate, setStartDate] = useState(initialRange.start);
  const [endDate, setEndDate] = useState(initialRange.end);
  const [siteId, setSiteId] = useState('');
  const [selectedSession, setSelectedSession] = useState<StockOpnameSessionSummary | null>(null);
  const selectedSessionId = selectedSession?.id || '';
  const [statusFilter, setStatusFilter] = useState<StatusFilterMode>('COMPLETED');
  const [rowMode, setRowMode] = useState<RowFilterMode>('ONLY_VARIANCE');
  const [valuationBasis, setValuationBasis] = useState<OpnameValuationBasis>('BUY');
  const [canViewBuyPrice, setCanViewBuyPrice] = useState(true);
  const [search, setSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  const [sites, setSites] = useState<StorageSite[]>([]);
  const [rawItems, setRawItems] = useState<StockOpnameVarianceReportItem[]>([]);
  const [loading, setLoading] = useState(true);

  // Searchable + lazy-loaded Sesi Opname combobox state
  const [sessionPickerOpen, setSessionPickerOpen] = useState(false);
  const [sessionQuery, setSessionQuery] = useState('');
  const [debouncedSessionQuery, setDebouncedSessionQuery] = useState('');
  const [sessionOptions, setSessionOptions] = useState<StockOpnameSessionSummary[]>([]);
  const [nextSessionOffset, setNextSessionOffset] = useState(0);
  const [hasMoreSessions, setHasMoreSessions] = useState(true);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const sessionWrapperRef = useRef<HTMLDivElement>(null);
  const sessionInputRef = useRef<HTMLInputElement>(null);
  const sessionAbortRef = useRef<AbortController | null>(null);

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
      const list = await api.getSites({ isActive: true });
      setSites(list || []);
    } catch {
      // Non-blocking fallback
    }
  }, []);

  useEffect(() => {
    void loadSites();
  }, [loadSites]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSessionQuery(sessionQuery.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [sessionQuery]);

  const fetchSessionBatch = useCallback(
    async (offset: number, queryStr: string, replace: boolean) => {
      if (sessionAbortRef.current) {
        sessionAbortRef.current.abort();
      }
      const controller = new AbortController();
      sessionAbortRef.current = controller;

      try {
        setLoadingSessions(true);
        const dateFromIso = startDate ? new Date(`${startDate}T00:00:00`).toISOString() : undefined;
        const dateToIso = endDate ? new Date(`${endDate}T23:59:59.999`).toISOString() : undefined;

        const res = await api.getOpnameSessions(
          {
            status: statusFilter,
            siteId: siteId || undefined,
            search: queryStr || undefined,
            dateFrom: dateFromIso,
            dateTo: dateToIso,
            limit: SESSION_PICKER_PAGE_SIZE,
            offset,
          },
          { signal: controller.signal }
        );
        if (controller.signal.aborted) return;

        const batch = res.items || [];
        setSessionOptions((prev) => {
          if (replace) return batch;
          const seen = new Set(prev.map((s) => s.id));
          const merged = [...prev];
          for (const item of batch) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
          return merged;
        });
        const newOffset = offset + batch.length;
        setNextSessionOffset(newOffset);
        setHasMoreSessions(batch.length >= SESSION_PICKER_PAGE_SIZE && newOffset < res.total);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
      } finally {
        if (!controller.signal.aborted) {
          setLoadingSessions(false);
        }
      }
    },
    [startDate, endDate, statusFilter, siteId]
  );

  useEffect(() => {
    if (!sessionPickerOpen) return;
    const focusTimer = window.setTimeout(() => sessionInputRef.current?.focus(), 0);
    void fetchSessionBatch(0, debouncedSessionQuery, true);
    return () => window.clearTimeout(focusTimer);
  }, [sessionPickerOpen, debouncedSessionQuery, fetchSessionBatch]);

  useEffect(() => {
    if (!sessionPickerOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (sessionWrapperRef.current && !sessionWrapperRef.current.contains(e.target as Node)) {
        setSessionPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [sessionPickerOpen]);

  useEffect(() => {
    return () => {
      sessionAbortRef.current?.abort();
    };
  }, []);

  const handleSessionScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (loadingSessions || !hasMoreSessions) return;
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 36) {
      void fetchSessionBatch(nextSessionOffset, debouncedSessionQuery, false);
    }
  };

  const loadReport = useCallback(async () => {
    if (startDate && endDate && startDate > endDate) {
      showToast('Tanggal awal tidak boleh lebih besar dari tanggal akhir', 'error');
      return;
    }

    try {
      setLoading(true);
      const dateFromIso = startDate ? new Date(`${startDate}T00:00:00`).toISOString() : undefined;
      const dateToIso = endDate ? new Date(`${endDate}T23:59:59.999`).toISOString() : undefined;

      const collected: StockOpnameVarianceReportItem[] = [];
      let offset = 0;
      let allowBuyPrice = true;

      while (offset < MAX_FETCH_ITEMS) {
        const res = await api.getOpnameVarianceItems({
          status: statusFilter,
          siteId: siteId || undefined,
          sessionId: selectedSessionId || undefined,
          dateFrom: dateFromIso,
          dateTo: dateToIso,
          onlyVariance: rowMode === 'ONLY_VARIANCE',
          limit: FETCH_CHUNK,
          offset,
        });
        allowBuyPrice = Boolean(res.can_view_buy_price);
        const batch = res.items || [];
        collected.push(...batch);
        if (batch.length < FETCH_CHUNK || collected.length >= res.total) {
          break;
        }
        offset += FETCH_CHUNK;
      }

      setCanViewBuyPrice(allowBuyPrice);
      if (!allowBuyPrice) {
        setValuationBasis('SELL');
      }
      setRawItems(collected);
      setCurrentPage(1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat Laporan Selisih Opname';
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, siteId, selectedSessionId, statusFilter, rowMode, showToast]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const effectiveBasis: OpnameValuationBasis =
    !canViewBuyPrice && valuationBasis === 'BUY' ? 'SELL' : valuationBasis;

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rawItems;
    return rawItems.filter((r) => {
      const hay = `${r.session_code} ${r.session_title} ${r.product_name} ${r.variant_name} ${
        r.variant_sku
      } ${r.site_name || ''} ${r.counted_by_name || ''} ${r.location_note || ''} ${
        r.notes || ''
      }`.toLowerCase();
      return hay.includes(q);
    });
  }, [rawItems, search]);

  const stats = useMemo<OpnameVarianceStats>(() => {
    let lossItemsCount = 0;
    let lossQty = 0;
    let lossValue = 0;
    let gainItemsCount = 0;
    let gainQty = 0;
    let gainValue = 0;
    let hasAnyPrice = effectiveBasis === 'SELL' || canViewBuyPrice;
    const sessionSet = new Set<string>();

    for (const r of filteredItems) {
      sessionSet.add(r.session_id);
      const val = getVarianceValueByBasis(r, effectiveBasis);
      if (val === null) {
        hasAnyPrice = false;
      }
      if (r.variance_qty < 0) {
        lossItemsCount += 1;
        lossQty = roundNum(lossQty + Math.abs(r.variance_qty));
        if (val !== null) {
          lossValue = roundNum(lossValue + Math.abs(val));
        }
      } else if (r.variance_qty > 0) {
        gainItemsCount += 1;
        gainQty = roundNum(gainQty + r.variance_qty);
        if (val !== null) {
          gainValue = roundNum(gainValue + val);
        }
      }
    }

    return {
      lossItemsCount,
      lossQty,
      lossValue: hasAnyPrice ? lossValue : null,
      gainItemsCount,
      gainQty,
      gainValue: hasAnyPrice ? gainValue : null,
      netQty: roundNum(gainQty - lossQty),
      netValue: hasAnyPrice ? roundNum(gainValue - lossValue) : null,
      sessionCount: sessionSet.size,
      varianceItemsCount: lossItemsCount + gainItemsCount,
    };
  }, [filteredItems, effectiveBasis, canViewBuyPrice]);

  const paginatedItems = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredItems.slice(start, start + PAGE_SIZE);
  }, [filteredItems, currentPage]);

  const locationLabel = siteId
    ? sites.find((s) => s.id === siteId)?.name || 'Lokasi terpilih'
    : 'Semua Lokasi';

  const sessionLabel = selectedSession
    ? `${selectedSession.session_code} — ${selectedSession.title}`
    : 'Semua Sesi Opname';

  const shortBasis = effectiveBasis === 'BUY' ? 'HPP' : 'Harga Jual';

  const buildMeta = () => ({
    storeName: APP_BRAND.name,
    tagline: APP_BRAND.tagline,
    printedBy: user?.full_name || user?.username || 'Admin',
    startDate,
    endDate,
    locationLabel,
    sessionLabel,
    statusLabel: STATUS_FILTER_LABELS[statusFilter],
    rowModeLabel: ROW_MODE_LABELS[rowMode],
    valuationBasis: effectiveBasis,
    canViewBuyPrice,
    searchQuery: search.trim() || undefined,
    stats,
  });

  const handleExportCsv = () => {
    if (filteredItems.length === 0) {
      showToast('Tidak ada data untuk diexport', 'info');
      return;
    }
    exportOpnameVarianceCsv(filteredItems, buildMeta());
    showToast('File CSV (.csv) berhasil diunduh', 'success');
  };

  const handleExportXlsx = () => {
    if (filteredItems.length === 0) {
      showToast('Tidak ada data untuk diexport', 'info');
      return;
    }
    exportOpnameVarianceXlsx(filteredItems, buildMeta());
    showToast('File Excel (.xlsx) berhasil diunduh', 'success');
  };

  const handlePrint = () => {
    if (filteredItems.length === 0) {
      showToast('Tidak ada data untuk dicetak', 'info');
      return;
    }
    const opened = printOpnameVarianceReport(filteredItems, buildMeta());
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
              Laporan Selisih Stok Opname
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Perbandingan stok sistem vs hasil hitung fisik beserta estimasi nilai kerugian/kelebihan ({getBasisLabel(effectiveBasis)}).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* Valuation Basis Switcher (HPP vs Harga Jual) */}
            <div className="inline-flex items-center rounded-lg border border-slate-300 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950 text-xs">
              <button
                type="button"
                disabled={!canViewBuyPrice}
                title={
                  canViewBuyPrice
                    ? 'Hitung nilai selisih berdasarkan HPP / Harga Beli'
                    : 'Akun Anda tidak memiliki izin melihat HPP'
                }
                onClick={() => setValuationBasis('BUY')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                  effectiveBasis === 'BUY'
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 disabled:opacity-40'
                }`}
              >
                Basis: HPP
              </button>
              <button
                type="button"
                title="Hitung tingkat kerugian/kelebihan berdasarkan Harga Jual"
                onClick={() => setValuationBasis('SELL')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                  effectiveBasis === 'SELL'
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Basis: Harga Jual
              </button>
            </div>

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
              disabled={loading || filteredItems.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <FileDown className="w-3.5 h-3.5" />
              Export .csv
            </button>
            <button
              type="button"
              onClick={handleExportXlsx}
              disabled={loading || filteredItems.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Export .xlsx
            </button>
            <button
              type="button"
              onClick={handlePrint}
              disabled={loading || filteredItems.length === 0}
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

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Dari Tanggal</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Sampai Tanggal</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                setEndDate(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Titik Lokasi</label>
            <select
              value={siteId}
              onChange={(e) => {
                setSiteId(e.target.value);
                setSelectedSession(null);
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

          {/* Searchable + lazy-loaded Sesi Opname picker */}
          <div className="relative" ref={sessionWrapperRef}>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Sesi Opname</label>
            <div className="relative">
              <button
                type="button"
                onClick={() => setSessionPickerOpen((prev) => !prev)}
                className="w-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-left hover:border-slate-400 dark:hover:border-slate-600"
              >
                <span className="truncate">
                  {selectedSession
                    ? `${selectedSession.session_code} — ${selectedSession.title}`
                    : 'Semua Sesi Opname'}
                </span>
                <span className="flex items-center gap-1 shrink-0 text-slate-400">
                  {selectedSession && (
                    <span
                      role="button"
                      tabIndex={0}
                      title="Reset pilihan sesi opname"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedSession(null);
                        setCurrentPage(1);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          setSelectedSession(null);
                          setCurrentPage(1);
                        }
                      }}
                      className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                    >
                      <X className="w-3 h-3" />
                    </span>
                  )}
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform ${
                      sessionPickerOpen ? 'rotate-180' : ''
                    }`}
                  />
                </span>
              </button>

              {sessionPickerOpen && (
                <div
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setSessionPickerOpen(false);
                  }}
                  className="absolute z-30 mt-1 w-80 max-w-[90vw] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden"
                >
                  <div className="p-2 border-b border-slate-200 dark:border-slate-800">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        ref={sessionInputRef}
                        type="text"
                        value={sessionQuery}
                        onChange={(e) => setSessionQuery(e.target.value)}
                        placeholder="Cari kode OPN-..., judul, atau zona..."
                        className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-500"
                      />
                      {sessionQuery && (
                        <button
                          type="button"
                          onClick={() => setSessionQuery('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div
                    onScroll={handleSessionScroll}
                    className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSession(null);
                        setSessionPickerOpen(false);
                        setCurrentPage(1);
                      }}
                      className={`w-full flex items-center justify-between px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                        !selectedSession
                          ? 'bg-slate-50 dark:bg-slate-800/50 font-semibold text-slate-900 dark:text-slate-100'
                          : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <span>Semua Sesi Opname</span>
                      {!selectedSession && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                    </button>

                    {sessionOptions.map((s) => {
                      const isSelected = selectedSession?.id === s.id;
                      const refDate = s.committed_at || s.submitted_at || s.created_at;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            setSelectedSession(s);
                            setSessionPickerOpen(false);
                            setCurrentPage(1);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                            isSelected
                              ? 'bg-emerald-50/70 dark:bg-emerald-950/30 text-slate-900 dark:text-slate-100'
                              : 'text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-mono font-semibold text-[11px] truncate">
                              {s.session_code}
                            </div>
                            <div className="font-medium truncate">{s.title}</div>
                            <div className="text-[10px] text-slate-500 truncate">
                              {s.site_name || 'Gudang Utama'} &bull; {formatDate(refDate)}
                            </div>
                          </div>
                          {isSelected && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                        </button>
                      );
                    })}

                    {loadingSessions && (
                      <div className="px-3 py-2.5 flex items-center justify-center gap-1.5 text-[11px] text-slate-500">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Memuat sesi opname...
                      </div>
                    )}

                    {!loadingSessions && sessionOptions.length === 0 && (
                      <div className="px-3 py-4 text-center text-[11px] text-slate-500">
                        Tidak ada sesi opname pada filter ini.
                      </div>
                    )}

                    {!loadingSessions && hasMoreSessions && sessionOptions.length > 0 && (
                      <div className="px-3 py-1.5 text-center text-[10px] text-slate-400">
                        Gulir ke bawah untuk memuat lebih banyak...
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Status Sesi</label>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as StatusFilterMode);
                setSelectedSession(null);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="COMPLETED">Selesai (Committed)</option>
              <option value="COMPLETED,PENDING_APPROVAL">Selesai + Menunggu Approval</option>
              <option value="PENDING_APPROVAL">Menunggu Approval</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Tampilan Item
            </label>
            <select
              value={rowMode}
              onChange={(e) => {
                setRowMode(e.target.value as RowFilterMode);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="ONLY_VARIANCE">Hanya Item Berselisih</option>
              <option value="ALL_COUNTED">Semua Item Terhitung</option>
            </select>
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
            placeholder="Cari kode sesi (OPN-...), nama produk, varian, SKU, lokasi, pencatat, atau catatan..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Summary KPI cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Selisih Kurang / Defisit</span>
            <TrendingDown className="w-4 h-4 text-rose-500" />
          </div>
          <div className="mt-1 text-lg font-bold text-rose-700 dark:text-rose-400">
            {stats.lossValue !== null ? `-${formatRupiah(stats.lossValue)}` : '-'}
          </div>
          <div className="text-[11px] text-slate-500">
            -{formatStock(stats.lossQty)} unit ({stats.lossItemsCount} item)
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Selisih Lebih / Surplus</span>
            <TrendingUp className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="mt-1 text-lg font-bold text-emerald-700 dark:text-emerald-400">
            {stats.gainValue !== null ? `+${formatRupiah(stats.gainValue)}` : '-'}
          </div>
          <div className="text-[11px] text-slate-500">
            +{formatStock(stats.gainQty)} unit ({stats.gainItemsCount} item)
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Selisih Bersih ({shortBasis})</span>
            <Scale className="w-4 h-4 text-sky-500" />
          </div>
          <div
            className={`mt-1 text-lg font-bold ${
              stats.netQty < 0
                ? 'text-rose-700 dark:text-rose-400'
                : stats.netQty > 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-900 dark:text-slate-100'
            }`}
          >
            {formatSignedRupiah(stats.netValue)}
          </div>
          <div className="text-[11px] text-slate-500">
            {stats.netQty > 0 ? `+${formatStock(stats.netQty)}` : formatStock(stats.netQty)} unit dasar
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Cakupan Opname</span>
            <ClipboardCheck className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
            {filteredItems.length} baris
          </div>
          <div className="text-[11px] text-slate-500">
            {stats.sessionCount} sesi ({stats.varianceItemsCount} item berselisih)
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        {loading ? (
          <div className="py-16 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Memuat data Selisih Stok Opname...
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-500">
            Tidak ada data selisih stok opname pada filter ini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">
                    Sesi / Tanggal
                  </th>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Lokasi</th>
                  <th className="text-left px-3 py-2.5 font-semibold">Produk / Varian</th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">
                    Stok Sistem
                  </th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">
                    Stok Fisik
                  </th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">
                    Selisih Qty
                  </th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">
                    Harga ({shortBasis})
                  </th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">
                    Est. Nilai ({shortBasis})
                  </th>
                  <th className="text-left px-3 py-2.5 font-semibold">Keterangan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {paginatedItems.map((r) => {
                  const unitPrice = getUnitPriceByBasis(r, effectiveBasis);
                  const estVal = getVarianceValueByBasis(r, effectiveBasis);
                  const isLoss = r.variance_qty < 0;
                  const isGain = r.variance_qty > 0;
                  const diffColor = isLoss
                    ? 'text-rose-700 dark:text-rose-400'
                    : isGain
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-600 dark:text-slate-400';
                  const noteParts = [
                    r.counted_by_name ? `Oleh: ${r.counted_by_name}` : '',
                    r.location_note ? `Rak: ${r.location_note}` : '',
                    r.notes || '',
                  ]
                    .filter(Boolean)
                    .join(' • ');

                  return (
                    <tr
                      key={r.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 text-slate-700 dark:text-slate-200"
                    >
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {r.session_code}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {formatDate(r.effective_date)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div>{r.site_name || 'Gudang Utama'}</div>
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 mt-0.5 rounded text-[10px] font-semibold ${
                            r.session_status === 'COMPLETED'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                          }`}
                        >
                          {getOpnameStatusLabel(r.session_status)}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {r.product_name}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {r.variant_name}
                          {r.variant_sku ? ` • ${r.variant_sku}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        {formatStock(r.system_qty)} {r.base_unit}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap font-semibold text-slate-900 dark:text-slate-100">
                        {formatStock(r.physical_qty)} {r.base_unit}
                      </td>
                      <td className={`px-3 py-2.5 text-right whitespace-nowrap font-semibold ${diffColor}`}>
                        <div>
                          {isGain ? '+' : ''}
                          {formatStock(r.variance_qty)} {r.base_unit}
                        </div>
                        <div className="text-[10px] opacity-80">
                          ({r.variance_pct > 0 ? '+' : ''}
                          {formatStock(r.variance_pct)}%)
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap text-slate-600 dark:text-slate-300">
                        {unitPrice !== null ? formatRupiah(unitPrice) : '-'}
                      </td>
                      <td className={`px-3 py-2.5 text-right whitespace-nowrap font-bold ${diffColor}`}>
                        {formatSignedRupiah(estVal)}
                      </td>
                      <td className="px-3 py-2.5 text-slate-500 dark:text-slate-400 max-w-[220px] truncate">
                        {noteParts || '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {!loading && filteredItems.length > PAGE_SIZE && (
          <div className="border-t border-slate-200 dark:border-slate-800 px-3 py-2">
            <Pagination
              currentPage={currentPage}
              totalItems={filteredItems.length}
              pageSize={PAGE_SIZE}
              onPageChange={setCurrentPage}
            />
          </div>
        )}
      </div>
    </div>
  );
};

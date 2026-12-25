import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronRight,
  Clock,
  FileDown,
  FileSpreadsheet,
  Hourglass,
  Loader2,
  Printer,
  RefreshCw,
  Search,
} from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { APP_BRAND } from '../../config/branding';
import { formatDate, formatStock } from '../../utils/format';
import {
  AGING_BUCKET_LABELS,
  AGING_DOC_TYPE_LABELS,
  exportAgingReportCsv,
  exportAgingReportXlsx,
  normalizeCouponToAgingRow,
  normalizePickupTicketToAgingRow,
  normalizeReservationToAgingRow,
  printAgingReport,
  type AgingBucket,
  type AgingDocType,
  type AgingReportRow,
  type AgingReportStats,
} from '../../utils/agingReportExport';
import { Pagination } from '../common/Pagination';
import type { StorageSite } from '../../types';

interface AgingMonitoringReportTabProps {
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type DatePresetId = 'today' | '7d' | '30d' | '90d' | 'this_month' | 'last_month' | 'all';
type DocTypeFilter = 'ALL' | AgingDocType;
type StatusUrgencyFilter = 'UNCOLLECTED' | 'OVERDUE' | 'DUE_SOON' | 'COMPLETED' | 'ALL';
type BucketFilter = 'ALL' | AgingBucket;

function formatLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getPresetRange(preset: DatePresetId): { start: string; end: string } {
  if (preset === 'all') {
    return { start: '', end: '' };
  }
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
  { id: 'all', label: 'Semua Tanggal' },
];

const URGENCY_FILTER_LABELS: Record<StatusUrgencyFilter, string> = {
  UNCOLLECTED: 'Belum Diambil / Perlu Perhatian',
  OVERDUE: 'Lewat Jatuh Tempo / Mengendap',
  DUE_SOON: 'Segera Jatuh Tempo / Tertahan',
  COMPLETED: 'Selesai Diambil',
  ALL: 'Semua Status',
};

const URGENCY_RANK: Record<AgingReportRow['urgency'], number> = {
  OVERDUE: 0,
  DUE_SOON: 1,
  ON_TRACK: 2,
  RESOLVED: 3,
};

const PAGE_SIZE = 20;

export const AgingMonitoringReportTab: React.FC<AgingMonitoringReportTabProps> = ({
  showToast,
}) => {
  const { user } = useAuth();
  const initialRange = useMemo(() => getPresetRange('30d'), []);

  const [startDate, setStartDate] = useState(initialRange.start);
  const [endDate, setEndDate] = useState(initialRange.end);
  const [siteId, setSiteId] = useState('');
  const [docTypeFilter, setDocTypeFilter] = useState<DocTypeFilter>('ALL');
  const [urgencyFilter, setUrgencyFilter] = useState<StatusUrgencyFilter>('UNCOLLECTED');
  const [bucketFilter, setBucketFilter] = useState<BucketFilter>('ALL');
  const [search, setSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());

  const [sites, setSites] = useState<StorageSite[]>([]);
  const [rawRows, setRawRows] = useState<AgingReportRow[]>([]);
  const [olderOverdueCounts, setOlderOverdueCounts] = useState<{
    titipan: number;
    pkp: number;
  }>({ titipan: 0, pkp: 0 });
  const [loading, setLoading] = useState(true);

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

  const loadReport = useCallback(async () => {
    if (startDate && endDate && startDate > endDate) {
      showToast('Tanggal awal tidak boleh lebih besar dari tanggal akhir', 'error');
      return;
    }

    try {
      setLoading(true);
      const nowMs = Date.now();
      const dateFromIso = startDate ? new Date(`${startDate}T00:00:00`).toISOString() : undefined;
      const dateToIso = endDate ? new Date(`${endDate}T23:59:59.999`).toISOString() : undefined;

      const needTitipan = docTypeFilter === 'ALL' || docTypeFilter === 'TITIPAN';
      const needPkp = docTypeFilter === 'ALL' || docTypeFilter === 'PKP';
      const needKpt = docTypeFilter === 'ALL' || docTypeFilter === 'KPT';

      const rsvStatusParam =
        urgencyFilter === 'COMPLETED'
          ? 'COMPLETED'
          : urgencyFilter === 'ALL'
            ? 'ALL'
            : 'PENDING,PARTIAL';

      const pkpStatusParam =
        urgencyFilter === 'COMPLETED'
          ? 'COMPLETED'
          : urgencyFilter === 'ALL'
            ? 'ALL'
            : 'PENDING_PICKUP';

      const kptStatusParam =
        urgencyFilter === 'COMPLETED'
          ? 'COMPLETED'
          : urgencyFilter === 'ALL'
            ? 'ALL'
            : 'PENDING_PICKUP,EXPIRED';

      // Cutoff for checking older overdue documents hidden outside startDate
      const beforeStartMs = startDate ? new Date(`${startDate}T00:00:00`).getTime() - 1 : null;
      const olderPkpCutoffMs =
        beforeStartMs !== null ? Math.min(beforeStartMs, nowMs - 24 * 3_600_000) : null;

      const [rsvRes, pkpRes, kptRes, olderRsvOverdue, olderPkpOverdue] = await Promise.all([
        needTitipan
          ? api.getReservations({
              status: rsvStatusParam,
              siteId: siteId || undefined,
              dateFrom: dateFromIso,
              dateTo: dateToIso,
              limit: 500,
              offset: 0,
            })
          : Promise.resolve({ items: [], total: 0 }),
        needPkp
          ? api.getPickupTickets({
              status: pkpStatusParam,
              siteId: siteId || undefined,
              dateFrom: dateFromIso,
              dateTo: dateToIso,
              page: 1,
              limit: 500,
            })
          : Promise.resolve({ data: [], total: 0 }),
        needKpt
          ? api.getReservationCoupons({
              status: kptStatusParam,
              siteId: siteId || undefined,
              dateFrom: dateFromIso,
              dateTo: dateToIso,
              page: 1,
              limit: 500,
            })
          : Promise.resolve({ data: [], total: 0 }),
        // Check if there are overdue Titipan older than startDate
        beforeStartMs !== null && needTitipan
          ? api
              .getReservations({
                deadlineStatus: 'overdue',
                siteId: siteId || undefined,
                dateTo: new Date(beforeStartMs).toISOString(),
                limit: 1,
                offset: 0,
              })
              .then((r) => Number(r.total || 0))
              .catch(() => 0)
          : Promise.resolve(0),
        // Check if there are pending PKP (>24h overdue) older than startDate
        olderPkpCutoffMs !== null && beforeStartMs !== null && olderPkpCutoffMs === beforeStartMs && needPkp
          ? api
              .getPickupTickets({
                status: 'PENDING_PICKUP',
                siteId: siteId || undefined,
                dateTo: new Date(olderPkpCutoffMs).toISOString(),
                page: 1,
                limit: 1,
              })
              .then((r) => Number(r.total || 0))
              .catch(() => 0)
          : Promise.resolve(0),
      ]);

      const merged: AgingReportRow[] = [];
      for (const r of rsvRes.items || []) {
        merged.push(normalizeReservationToAgingRow(r, nowMs));
      }
      for (const t of pkpRes.data || []) {
        merged.push(normalizePickupTicketToAgingRow(t, nowMs));
      }
      for (const c of kptRes.data || []) {
        merged.push(normalizeCouponToAgingRow(c, nowMs));
      }

      merged.sort((a, b) => {
        const uDiff = URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency];
        if (uDiff !== 0) return uDiff;
        return b.ageHours - a.ageHours;
      });

      setRawRows(merged);
      setOlderOverdueCounts({ titipan: olderRsvOverdue, pkp: olderPkpOverdue });
      setCurrentPage(1);
      setExpandedKeys(new Set());
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat Laporan Aging';
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, siteId, docTypeFilter, urgencyFilter, showToast]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rawRows.filter((r) => {
      if (urgencyFilter === 'UNCOLLECTED' && !r.isUncollected) return false;
      if (urgencyFilter === 'OVERDUE' && r.urgency !== 'OVERDUE') return false;
      if (urgencyFilter === 'DUE_SOON' && r.urgency !== 'DUE_SOON') return false;
      if (urgencyFilter === 'COMPLETED' && r.rawStatus !== 'COMPLETED') return false;
      if (bucketFilter !== 'ALL' && r.agingBucket !== bucketFilter) return false;
      if (q) {
        const hay = `${r.docCode} ${r.parentRef} ${r.customerName} ${r.contactInfo} ${r.siteName} ${r.itemsSummary} ${r.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rawRows, urgencyFilter, bucketFilter, search]);

  const stats = useMemo<AgingReportStats>(() => {
    let uncollectedTotal = 0;
    let titipanActive = 0;
    let pkpActive = 0;
    let kptActive = 0;
    let overdueCount = 0;
    let dueSoonCount = 0;
    let agedOver14dCount = 0;
    let bucket0to7 = 0;
    let bucket8to14 = 0;
    let bucket15to30 = 0;
    let bucketGt30 = 0;

    for (const r of filteredRows) {
      if (r.isUncollected) {
        uncollectedTotal += 1;
        if (r.docType === 'TITIPAN') titipanActive += 1;
        else if (r.docType === 'PKP') pkpActive += 1;
        else if (r.docType === 'KPT') kptActive += 1;
        if (r.ageDays > 14) agedOver14dCount += 1;
      }
      if (r.urgency === 'OVERDUE') overdueCount += 1;
      if (r.urgency === 'DUE_SOON') dueSoonCount += 1;

      if (r.agingBucket === '0_7D') bucket0to7 += 1;
      else if (r.agingBucket === '8_14D') bucket8to14 += 1;
      else if (r.agingBucket === '15_30D') bucket15to30 += 1;
      else bucketGt30 += 1;
    }

    return {
      uncollectedTotal,
      titipanActive,
      pkpActive,
      kptActive,
      overdueCount,
      dueSoonCount,
      agedOver14dCount,
      bucket0to7,
      bucket8to14,
      bucket15to30,
      bucketGt30,
    };
  }, [filteredRows]);

  const paginatedRows = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredRows.slice(start, start + PAGE_SIZE);
  }, [filteredRows, currentPage]);

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const olderOverdueTotal = olderOverdueCounts.titipan + olderOverdueCounts.pkp;
  const olderOverdueAlertNote = useMemo(() => {
    if (!startDate || olderOverdueTotal <= 0) return undefined;
    const parts: string[] = [];
    if (olderOverdueCounts.titipan > 0) {
      parts.push(`${olderOverdueCounts.titipan} Titipan pelanggan`);
    }
    if (olderOverdueCounts.pkp > 0) {
      parts.push(`${olderOverdueCounts.pkp} Struk Ambil Gudang (PKP)`);
    }
    return `Terdapat ${parts.join(' dan ')} yang sudah mengendap melebihi batas pengambilan dari periode sebelum ${startDate} (di luar filter tanggal saat ini).`;
  }, [startDate, olderOverdueTotal, olderOverdueCounts]);

  const activeOverdueSummaryNote = useMemo(() => {
    if (stats.overdueCount <= 0) return undefined;
    return `${stats.overdueCount} dokumen pada daftar saat ini sudah melewati batas pengambilan / mengendap lebih dari batas SLA dan memerlukan tindak lanjut.`;
  }, [stats.overdueCount]);

  const locationLabel = siteId
    ? sites.find((s) => s.id === siteId)?.name || 'Lokasi terpilih'
    : 'Semua Lokasi';

  const periodLabel =
    startDate && endDate
      ? `${startDate} s/d ${endDate}`
      : startDate
        ? `Sejak ${startDate}`
        : endDate
          ? `Sampai ${endDate}`
          : 'Semua Tanggal';

  const filePeriodSlug =
    startDate && endDate ? `${startDate}_sd_${endDate}` : 'semua-tanggal';

  const docTypeLabel =
    docTypeFilter === 'ALL'
      ? 'Semua (Titipan + PKP + KPT)'
      : AGING_DOC_TYPE_LABELS[docTypeFilter];

  const bucketFilterLabel =
    bucketFilter === 'ALL' ? 'Semua Umur' : AGING_BUCKET_LABELS[bucketFilter];

  const buildMeta = () => ({
    storeName: APP_BRAND.name,
    tagline: APP_BRAND.tagline,
    printedBy: user?.full_name || user?.username || 'Admin',
    periodLabel,
    filePeriodSlug,
    docTypeLabel,
    urgencyFilterLabel: URGENCY_FILTER_LABELS[urgencyFilter],
    bucketFilterLabel,
    locationLabel,
    searchQuery: search.trim() || undefined,
    olderOverdueAlertNote:
      [olderOverdueAlertNote, activeOverdueSummaryNote].filter(Boolean).join(' ') || undefined,
    expandedKeys,
    stats,
  });

  const handleExportCsv = () => {
    if (filteredRows.length === 0) {
      showToast('Tidak ada data untuk diexport', 'info');
      return;
    }
    exportAgingReportCsv(filteredRows, buildMeta());
    showToast('File CSV (.csv) berhasil diunduh', 'success');
  };

  const handleExportXlsx = () => {
    if (filteredRows.length === 0) {
      showToast('Tidak ada data untuk diexport', 'info');
      return;
    }
    exportAgingReportXlsx(filteredRows, buildMeta());
    showToast('File Excel (.xlsx) berhasil diunduh', 'success');
  };

  const handlePrint = () => {
    if (filteredRows.length === 0) {
      showToast('Tidak ada data untuk dicetak', 'info');
      return;
    }
    const opened = printAgingReport(filteredRows, buildMeta());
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
              Aging / Monitoring Titipan, PKP &amp; KPT
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Pantauan umur simpan Titipan pelanggan (RSV), Struk Ambil Gudang (PKP &gt;24 jam = mengendap), dan Kupon Titipan (KPT). Klik baris untuk rincian barang.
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
            Periode Terbit:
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
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Jenis Dokumen
            </label>
            <select
              value={docTypeFilter}
              onChange={(e) => {
                setDocTypeFilter(e.target.value as DocTypeFilter);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="ALL">Semua (Titipan + PKP + KPT)</option>
              <option value="TITIPAN">Titipan Pelanggan (RSV)</option>
              <option value="PKP">Struk Ambil Gudang (PKP)</option>
              <option value="KPT">Kupon Titipan Gudang (KPT)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Status / Urgensi
            </label>
            <select
              value={urgencyFilter}
              onChange={(e) => {
                setUrgencyFilter(e.target.value as StatusUrgencyFilter);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="UNCOLLECTED">Belum Diambil / Perlu Perhatian</option>
              <option value="OVERDUE">Lewat Jatuh Tempo / Mengendap</option>
              <option value="DUE_SOON">Segera Jatuh Tempo / Tertahan</option>
              <option value="COMPLETED">Selesai Diambil</option>
              <option value="ALL">Semua Status</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Aging Bucket</label>
            <select
              value={bucketFilter}
              onChange={(e) => {
                setBucketFilter(e.target.value as BucketFilter);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="ALL">Semua Umur</option>
              <option value="0_7D">0–7 Hari</option>
              <option value="8_14D">8–14 Hari</option>
              <option value="15_30D">15–30 Hari</option>
              <option value="GT_30D">&gt; 30 Hari</option>
            </select>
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
            placeholder="Cari kode RSV / PKP / KPT, no. nota/antrean, pelanggan, no. HP, plat kendaraan, atau nama produk..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Alert & Catatan Titipan / Dokumen Mengendap */}
      {!loading && (olderOverdueAlertNote || activeOverdueSummaryNote) && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/40 p-3.5 flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-950 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold">
                Peringatan Barang Mengendap / Melewati Batas Pengambilan
              </div>
              {activeOverdueSummaryNote && <p>{activeOverdueSummaryNote}</p>}
              {olderOverdueAlertNote && <p>{olderOverdueAlertNote}</p>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {olderOverdueAlertNote && (
              <button
                type="button"
                onClick={() => handleApplyPreset('all')}
                className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-amber-600 text-white hover:bg-amber-700"
              >
                Tampilkan Semua Tanggal
              </button>
            )}
            {stats.overdueCount > 0 && urgencyFilter !== 'OVERDUE' && (
              <button
                type="button"
                onClick={() => {
                  setUrgencyFilter('OVERDUE');
                  setCurrentPage(1);
                }}
                className="px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-amber-400 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40"
              >
                Filter Hanya Overdue ({stats.overdueCount})
              </button>
            )}
          </div>
        </div>
      )}

      {/* Summary KPI cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Belum Diambil (Aktif)</span>
            <Archive className="w-4 h-4 text-sky-500" />
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
            {stats.uncollectedTotal} dokumen
          </div>
          <div className="text-[11px] text-slate-500">
            {stats.titipanActive} Titipan &bull; {stats.pkpActive} PKP &bull; {stats.kptActive} KPT
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Lewat Jatuh Tempo</span>
            <AlertTriangle className="w-4 h-4 text-rose-500" />
          </div>
          <div className="mt-1 text-lg font-bold text-rose-700 dark:text-rose-400">
            {stats.overdueCount} dokumen
          </div>
          <div className="text-[11px] text-slate-500">
            {olderOverdueTotal > 0
              ? `+${olderOverdueTotal} mengendap sebelum periode ini`
              : 'Termasuk PKP >24 jam & KPT expired'}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Segera Jatuh Tempo</span>
            <Clock className="w-4 h-4 text-amber-500" />
          </div>
          <div className="mt-1 text-lg font-bold text-amber-700 dark:text-amber-400">
            {stats.dueSoonCount} dokumen
          </div>
          <div className="text-[11px] text-slate-500">
            Titipan &le;3 hr &bull; PKP 2–24j &bull; KPT &le;60m
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Mengendap &gt; 14 Hari</span>
            <Hourglass className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
            {stats.agedOver14dCount} dokumen
          </div>
          <div className="text-[11px] text-slate-500">
            15–30 hr: {stats.bucket15to30} &bull; &gt;30 hr: {stats.bucketGt30}
          </div>
        </div>
      </div>

      {/* Table with expandable item details */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        {loading ? (
          <div className="py-16 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Memuat data Aging Titipan, PKP &amp; KPT...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-500">
            Tidak ada dokumen Titipan / PKP / KPT pada filter ini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="w-8 px-2 py-2.5" />
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Jenis</th>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">
                    Kode / Referensi
                  </th>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Lokasi</th>
                  <th className="text-left px-3 py-2.5 font-semibold">Pelanggan / Kontak</th>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">
                    Terbit &amp; Batas Ambil
                  </th>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">
                    Umur &amp; Status
                  </th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">
                    Sisa Barang
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {paginatedRows.map((r) => {
                  const isExpanded = expandedKeys.has(r.key);
                  const canExpand = r.items.length > 0;
                  const typeBadge =
                    r.docType === 'TITIPAN'
                      ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300'
                      : r.docType === 'PKP'
                        ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'
                        : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300';

                  const urgencyBadge =
                    r.urgency === 'OVERDUE'
                      ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300'
                      : r.urgency === 'DUE_SOON'
                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                        : r.urgency === 'ON_TRACK'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';

                  return (
                    <React.Fragment key={r.key}>
                      <tr
                        onClick={() => canExpand && toggleExpand(r.key)}
                        className={`text-slate-700 dark:text-slate-200 transition-colors ${
                          canExpand
                            ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            : ''
                        } ${
                          r.urgency === 'OVERDUE'
                            ? 'bg-rose-50/30 dark:bg-rose-950/10'
                            : isExpanded
                              ? 'bg-slate-50/80 dark:bg-slate-800/30'
                              : ''
                        }`}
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
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${typeBadge}`}
                          >
                            {r.docType}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {r.docCode}
                          </div>
                          <div className="text-[11px] text-slate-500">{r.parentRef}</div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">{r.siteName}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {r.customerName}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[220px]">
                            {r.contactInfo}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div>{formatDate(r.createdAt)}</div>
                          <div className="text-[11px] text-slate-500">
                            Batas: {r.deadlineLabel}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {r.ageLabel}{' '}
                            <span className="text-[10px] font-normal text-slate-500">
                              ({AGING_BUCKET_LABELS[r.agingBucket]})
                            </span>
                          </div>
                          <span
                            className={`inline-flex items-center px-2 py-0.5 mt-0.5 rounded-full text-[10px] font-semibold ${urgencyBadge}`}
                          >
                            {r.urgencyLabel}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {formatStock(r.totalRemainingBase)} unit
                          </div>
                          <div className="text-[11px] text-slate-500">{r.itemCount} produk</div>
                        </td>
                      </tr>

                      {isExpanded && r.items.length > 0 && (
                        <tr className="bg-slate-50/60 dark:bg-slate-950/50">
                          <td colSpan={8} className="px-4 py-3">
                            <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden bg-white dark:bg-slate-900">
                              <div className="px-3 py-2 bg-slate-100/80 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                <span className="font-semibold text-slate-700 dark:text-slate-200">
                                  Rincian Barang — {r.docCode} ({AGING_DOC_TYPE_LABELS[r.docType]})
                                </span>
                                {r.notes && r.notes !== '-' && (
                                  <span className="text-slate-500">Catatan: {r.notes}</span>
                                )}
                              </div>
                              <div className="overflow-x-auto">
                                <table className="w-full text-[11px]">
                                  <thead className="bg-slate-50 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                                    <tr>
                                      <th className="text-left px-3 py-1.5 font-semibold">
                                        Produk / Varian
                                      </th>
                                      <th className="text-left px-3 py-1.5 font-semibold whitespace-nowrap">
                                        SKU
                                      </th>
                                      <th className="text-right px-3 py-1.5 font-semibold whitespace-nowrap">
                                        Qty Dokumen
                                      </th>
                                      <th className="text-right px-3 py-1.5 font-semibold whitespace-nowrap">
                                        Sudah Diambil
                                      </th>
                                      <th className="text-right px-3 py-1.5 font-semibold whitespace-nowrap">
                                        Sisa Belum Diambil
                                      </th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                                    {r.items.map((it) => (
                                      <tr
                                        key={it.key}
                                        className="text-slate-700 dark:text-slate-300"
                                      >
                                        <td className="px-3 py-1.5">
                                          <span className="font-medium text-slate-900 dark:text-slate-100">
                                            {it.productName}
                                          </span>{' '}
                                          <span className="text-slate-500">({it.variantName})</span>
                                        </td>
                                        <td className="px-3 py-1.5 font-mono whitespace-nowrap">
                                          {it.sku || '-'}
                                        </td>
                                        <td className="px-3 py-1.5 text-right whitespace-nowrap">
                                          {formatStock(it.orderedQty)} {it.unitName}
                                        </td>
                                        <td className="px-3 py-1.5 text-right whitespace-nowrap text-emerald-700 dark:text-emerald-400">
                                          {formatStock(it.pickedQty)} {it.unitName}
                                        </td>
                                        <td className="px-3 py-1.5 text-right whitespace-nowrap font-bold text-slate-900 dark:text-slate-100">
                                          {formatStock(it.remainingQty)} {it.unitName}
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

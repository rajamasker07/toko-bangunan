import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Download,
  FileSpreadsheet,
  FileText,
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
  exportInboundOutboundXlsx,
  printInboundOutboundReport,
  type InboundOutboundRow,
} from '../../utils/inboundOutboundExport';
import { Pagination } from '../common/Pagination';
import type { GoodsIssueType, StorageSite, Supplier } from '../../types';

interface InboundOutboundReportTabProps {
  suppliers: Supplier[];
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const ISSUE_TYPE_LABELS: Record<GoodsIssueType, string> = {
  SALE_MANUAL: 'Penjualan Manual',
  PROJECT_DELIVERY: 'Kirim Proyek',
  INTERNAL_USE: 'Pemakaian Internal',
  SAMPLE_PROMO: 'Sampel / Promo',
};

function getDefaultDateRange(): { start: string; end: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return { start: `${y}-${m}-01`, end: `${y}-${m}-${d}` };
}

function toDateOnly(iso: string | null | undefined): string {
  if (!iso) return '';
  return iso.slice(0, 10);
}

const PAGE_SIZE = 20;

export const InboundOutboundReportTab: React.FC<InboundOutboundReportTabProps> = ({
  suppliers,
  showToast,
}) => {
  const { user } = useAuth();
  const defaults = useMemo(() => getDefaultDateRange(), []);

  const [startDate, setStartDate] = useState(defaults.start);
  const [endDate, setEndDate] = useState(defaults.end);
  const [siteId, setSiteId] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'IN' | 'OUT'>('ALL');
  const [supplierId, setSupplierId] = useState('');
  const [purposeFilter, setPurposeFilter] = useState<'ALL' | GoodsIssueType>('ALL');
  const [search, setSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  const [sites, setSites] = useState<StorageSite[]>([]);
  const [rawRows, setRawRows] = useState<InboundOutboundRow[]>([]);
  const [loading, setLoading] = useState(true);

  const loadSites = useCallback(async () => {
    try {
      const list = await api.getSites({ isActive: true });
      setSites(list || []);
    } catch {
      // Non-blocking: dropdown falls back to "Semua Lokasi"
    }
  }, []);

  const loadReport = useCallback(async () => {
    try {
      setLoading(true);
      const [grRes, giRes] = await Promise.all([
        api.getGoodsReceipts({
          supplierId: supplierId || undefined,
          limit: 500,
          offset: 0,
        }),
        api.getGoodsIssues({
          issueType: purposeFilter !== 'ALL' ? purposeFilter : undefined,
          dateFrom: startDate || undefined,
          dateTo: endDate || undefined,
          limit: 500,
          offset: 0,
        }),
      ]);

      const rows: InboundOutboundRow[] = [];

      for (const gr of grRes.items || []) {
        if (gr.status === 'CANCELLED') continue;
        const dateStr = gr.received_at || gr.completed_at || gr.created_at;
        const day = toDateOnly(dateStr);
        if (startDate && day < startDate) continue;
        if (endDate && day > endDate) continue;

        for (const item of gr.items || []) {
          const qty = Number(item.qty_received_base || 0);
          if (qty <= 0) continue;
          rows.push({
            key: `gr-${gr.id}-${item.id}`,
            date: dateStr,
            docCode: gr.receipt_code,
            type: 'IN',
            typeLabel: 'Goods Receipt',
            siteId: gr.site_id || '',
            siteName: gr.site_name || 'Gudang Utama',
            party: gr.supplier_name || '-',
            sku: item.variant_sku || '',
            productName: item.product_name || '-',
            variantName: item.variant_name || '-',
            qtyBase: qty,
            unitName: item.base_unit_name || item.unit_name || 'unit',
            notes: gr.delivery_note_no ? `SJ ${gr.delivery_note_no}` : gr.notes || '-',
            recordedBy: gr.created_by || '-',
            status: gr.status,
          });
        }
      }

      for (const gi of giRes.items || []) {
        if (gi.status === 'VOIDED') continue;
        const dateStr = gi.issued_at || gi.created_at;
        const day = toDateOnly(dateStr);
        if (startDate && day < startDate) continue;
        if (endDate && day > endDate) continue;

        const purposeText = ISSUE_TYPE_LABELS[gi.issue_type] || gi.issue_type;
        const partyText = gi.recipient_name
          ? `${gi.recipient_name} (${purposeText})`
          : purposeText;

        for (const item of gi.items || []) {
          const qty = Number(item.qty_base || item.qty_input || 0);
          if (qty <= 0) continue;
          rows.push({
            key: `gi-${gi.id}-${item.id}`,
            date: dateStr,
            docCode: gi.issue_code,
            type: 'OUT',
            typeLabel: purposeText,
            siteId: gi.site_id || '',
            siteName: gi.site_name || 'Gudang Utama',
            party: partyText,
            sku: item.sku || '',
            productName: item.product_name || '-',
            variantName: item.variant_name || '-',
            qtyBase: qty,
            unitName: item.base_unit_name || item.unit_name || 'unit',
            notes: gi.manual_invoice_no ? `Nota ${gi.manual_invoice_no}` : gi.notes || '-',
            recordedBy: gi.issued_by_name || '-',
            status: gi.status,
          });
        }
      }

      rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      setRawRows(rows);
      setCurrentPage(1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat laporan';
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, supplierId, purposeFilter, showToast]);

  useEffect(() => {
    void loadSites();
  }, [loadSites]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rawRows.filter((r) => {
      if (typeFilter !== 'ALL' && r.type !== typeFilter) return false;
      if (siteId && r.siteId !== siteId) return false;
      if (supplierId && r.type === 'OUT') return false;
      if (purposeFilter !== 'ALL' && r.type === 'IN') return false;
      if (q) {
        const hay = `${r.docCode} ${r.productName} ${r.variantName} ${r.sku} ${r.party} ${r.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rawRows, typeFilter, siteId, supplierId, purposeFilter, search]);

  const stats = useMemo(() => {
    const inDocs = new Set<string>();
    const outDocs = new Set<string>();
    let inQty = 0;
    let outQty = 0;
    for (const r of filteredRows) {
      if (r.type === 'IN') {
        inDocs.add(r.docCode);
        inQty += r.qtyBase;
      } else {
        outDocs.add(r.docCode);
        outQty += r.qtyBase;
      }
    }
    return {
      totalInDocs: inDocs.size,
      totalOutDocs: outDocs.size,
      totalDocs: inDocs.size + outDocs.size,
      totalInQty: inQty,
      totalOutQty: outQty,
      netQty: inQty - outQty,
    };
  }, [filteredRows]);

  const paginatedRows = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredRows.slice(start, start + PAGE_SIZE);
  }, [filteredRows, currentPage]);

  const locationLabel = siteId
    ? sites.find((s) => s.id === siteId)?.name || 'Lokasi terpilih'
    : 'Semua Lokasi';
  const supplierLabel = supplierId
    ? suppliers.find((s) => s.id === supplierId)?.name || 'Supplier terpilih'
    : 'Semua Supplier';
  const purposeLabel =
    purposeFilter !== 'ALL' ? ISSUE_TYPE_LABELS[purposeFilter] : 'Semua Tujuan';

  const handleExportXlsx = () => {
    if (filteredRows.length === 0) {
      showToast('Tidak ada data untuk diexport', 'info');
      return;
    }
    exportInboundOutboundXlsx(filteredRows, {
      storeName: APP_BRAND.name,
      startDate,
      endDate,
      locationLabel,
      supplierLabel,
      purposeLabel,
      totalInDocs: stats.totalInDocs,
      totalInQty: stats.totalInQty,
      totalOutDocs: stats.totalOutDocs,
      totalOutQty: stats.totalOutQty,
      netQty: stats.netQty,
    });
    showToast('File Excel (.xlsx) berhasil diunduh', 'success');
  };

  const handlePrint = () => {
    if (filteredRows.length === 0) {
      showToast('Tidak ada data untuk dicetak', 'info');
      return;
    }
    const typeLabel =
      typeFilter === 'IN'
        ? 'Barang Masuk (GR)'
        : typeFilter === 'OUT'
          ? 'Barang Keluar (GI)'
          : 'Semua (Masuk & Keluar)';
    const opened = printInboundOutboundReport(filteredRows, {
      storeName: APP_BRAND.name,
      tagline: APP_BRAND.tagline,
      printedBy: user?.full_name || user?.username || 'Admin',
      typeLabel,
      searchQuery: search.trim() || undefined,
      startDate,
      endDate,
      locationLabel,
      supplierLabel,
      purposeLabel,
      totalInDocs: stats.totalInDocs,
      totalInQty: stats.totalInQty,
      totalOutDocs: stats.totalOutDocs,
      totalOutQty: stats.totalOutQty,
      netQty: stats.netQty,
    });
    if (!opened) {
      showToast('Pop-up cetak diblokir browser. Izinkan pop-up untuk mencetak laporan.', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* Screen-only toolbar & filters */}
      <div className="print:hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Rekap Barang Masuk & Keluar
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              1 baris per item produk dari Goods Receipt & Goods Issue (non-batal/void).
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

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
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
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Lokasi</label>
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
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Tipe</label>
            <select
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value as 'ALL' | 'IN' | 'OUT');
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="ALL">Semua (Masuk & Keluar)</option>
              <option value="IN">Barang Masuk (GR)</option>
              <option value="OUT">Barang Keluar (GI)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Supplier (Masuk)
            </label>
            <select
              value={supplierId}
              onChange={(e) => {
                setSupplierId(e.target.value);
                setCurrentPage(1);
              }}
              disabled={typeFilter === 'OUT'}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 disabled:opacity-50"
            >
              <option value="">Semua Supplier</option>
              {suppliers.map((sup) => (
                <option key={sup.id} value={sup.id}>
                  {sup.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Tujuan (Keluar)
            </label>
            <select
              value={purposeFilter}
              onChange={(e) => {
                setPurposeFilter(e.target.value as 'ALL' | GoodsIssueType);
                setCurrentPage(1);
              }}
              disabled={typeFilter === 'IN'}
              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 disabled:opacity-50"
            >
              <option value="ALL">Semua Tujuan</option>
              <option value="SALE_MANUAL">Penjualan Manual</option>
              <option value="PROJECT_DELIVERY">Kirim Proyek</option>
              <option value="INTERNAL_USE">Pemakaian Internal</option>
              <option value="SAMPLE_PROMO">Sampel / Promo</option>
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
            placeholder="Cari no. dokumen, produk, varian, SKU, supplier/tujuan..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Print-only header */}
      <div className="hidden print:block border-b-2 border-slate-900 pb-3 mb-4 text-slate-900">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-lg font-bold tracking-tight">{APP_BRAND.name}</h1>
            <p className="text-xs text-slate-600">{APP_BRAND.tagline}</p>
          </div>
          <div className="text-right text-[11px] text-slate-700">
            <div>Dicetak: {new Date().toLocaleString('id-ID')}</div>
            <div>Oleh: {user?.full_name || user?.username || 'Admin'}</div>
          </div>
        </div>
        <div className="mt-3 text-center">
          <h2 className="text-sm font-bold uppercase tracking-wide">
            Laporan Rekap Barang Masuk &amp; Keluar
          </h2>
          <p className="text-xs text-slate-700 mt-0.5">
            Periode: {startDate} s/d {endDate} &bull; Lokasi: {locationLabel}
          </p>
          <p className="text-[11px] text-slate-600">
            Supplier: {supplierLabel} &bull; Tujuan: {purposeLabel}
          </p>
        </div>
      </div>

      {/* Summary KPI cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 print:grid-cols-4 print:gap-2">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 print:border-slate-400">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Barang Masuk (GR)</span>
            <ArrowDownLeft className="w-4 h-4 text-emerald-500 print:hidden" />
          </div>
          <div className="mt-1 text-lg font-bold text-emerald-700 dark:text-emerald-400 print:text-slate-900">
            +{formatStock(stats.totalInQty)}
          </div>
          <div className="text-[11px] text-slate-500">{stats.totalInDocs} dokumen</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 print:border-slate-400">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Barang Keluar (GI)</span>
            <ArrowUpRight className="w-4 h-4 text-rose-500 print:hidden" />
          </div>
          <div className="mt-1 text-lg font-bold text-rose-700 dark:text-rose-400 print:text-slate-900">
            -{formatStock(stats.totalOutQty)}
          </div>
          <div className="text-[11px] text-slate-500">{stats.totalOutDocs} dokumen</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 print:border-slate-400">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Selisih Net</span>
            <Download className="w-4 h-4 text-sky-500 print:hidden" />
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
            {stats.netQty >= 0 ? `+${formatStock(stats.netQty)}` : formatStock(stats.netQty)}
          </div>
          <div className="text-[11px] text-slate-500">
            {stats.netQty >= 0 ? 'Surplus unit' : 'Defisit unit'}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 print:border-slate-400">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Total Baris / Dok.</span>
            <FileText className="w-4 h-4 text-slate-400 print:hidden" />
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
            {filteredRows.length}
          </div>
          <div className="text-[11px] text-slate-500">{stats.totalDocs} dokumen unik</div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden print:border-slate-400">
        {loading ? (
          <div className="py-16 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Memuat data laporan...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-500">
            Tidak ada transaksi barang masuk/keluar pada filter ini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Tanggal</th>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">No. Dok</th>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Tipe</th>
                  <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Lokasi</th>
                  <th className="text-left px-3 py-2.5 font-semibold">Supplier / Tujuan</th>
                  <th className="text-left px-3 py-2.5 font-semibold">Produk / Varian</th>
                  <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Qty</th>
                  <th className="text-left px-3 py-2.5 font-semibold">Keterangan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(typeof window !== 'undefined' ? paginatedRows : filteredRows).map((r) => (
                  <tr
                    key={r.key}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 text-slate-700 dark:text-slate-200"
                  >
                    <td className="px-3 py-2 whitespace-nowrap">{formatDate(r.date)}</td>
                    <td className="px-3 py-2 font-mono whitespace-nowrap">{r.docCode}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          r.type === 'IN'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                        }`}
                      >
                        {r.type === 'IN' ? 'MASUK' : 'KELUAR'}
                      </span>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{r.siteName}</td>
                    <td className="px-3 py-2">{r.party}</td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {r.productName}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {r.variantName}
                        {r.sku ? ` • ${r.sku}` : ''}
                      </div>
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-semibold whitespace-nowrap ${
                        r.type === 'IN'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {r.type === 'IN' ? '+' : '-'}
                      {formatStock(r.qtyBase)} {r.unitName}
                    </td>
                    <td className="px-3 py-2 text-slate-500 dark:text-slate-400 max-w-[200px] truncate">
                      {r.notes}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!loading && filteredRows.length > PAGE_SIZE && (
          <div className="print:hidden border-t border-slate-200 dark:border-slate-800 px-3 py-2">
            <Pagination
              currentPage={currentPage}
              totalItems={filteredRows.length}
              pageSize={PAGE_SIZE}
              onPageChange={setCurrentPage}
            />
          </div>
        )}
      </div>

      {/* Print-only signature block */}
      <div className="hidden print:grid grid-cols-3 gap-6 mt-10 pt-4 text-center text-xs text-slate-900">
        <div>
          <p>Mengetahui,</p>
          <div className="h-16" />
          <p className="font-semibold border-t border-slate-700 inline-block px-6 pt-1">Owner</p>
        </div>
        <div>
          <p>Diperiksa oleh,</p>
          <div className="h-16" />
          <p className="font-semibold border-t border-slate-700 inline-block px-6 pt-1">
            Kepala Gudang
          </p>
        </div>
        <div>
          <p>Dibuat oleh,</p>
          <div className="h-16" />
          <p className="font-semibold border-t border-slate-700 inline-block px-6 pt-1">
            {user?.full_name || user?.username || 'Admin'}
          </p>
        </div>
      </div>
    </div>
  );
};

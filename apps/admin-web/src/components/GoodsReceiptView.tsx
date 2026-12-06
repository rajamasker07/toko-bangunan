import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  FileCheck2,
  FileText,
  History,
  Loader2,
  MessageCircle,
  PackageCheck,
  PackagePlus,
  RefreshCw,
  Search,
  Truck,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import type {
  GoodsReceiptDetail,
  GoodsReceiptStatus,
  GoodsReceiptSummaryStats,
  Supplier,
} from '../types';
import { formatDate, formatStock } from '../utils/format';
import {
  buildGoodsReceiptRejectionWaMessage,
  buildWhatsAppUrl,
  pickBestSalesPhone,
} from '../utils/whatsapp';

interface GoodsReceiptViewProps {
  suppliers: Supplier[];
  onRefreshGlobal?: () => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const STATUS_META: Record<
  GoodsReceiptStatus,
  { label: string; badgeClass: string }
> = {
  PENDING: {
    label: 'Menunggu Bongkar',
    badgeClass:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
  },
  PARTIAL: {
    label: 'Diterima Sebagian',
    badgeClass:
      'bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/60',
  },
  COMPLETED: {
    label: 'Selesai Penuh',
    badgeClass:
      'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/60',
  },
  CLOSED_PARTIAL: {
    label: 'Ditutup Parsial',
    badgeClass:
      'bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800/60',
  },
  CANCELLED: {
    label: 'Dibatalkan',
    badgeClass:
      'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/60',
  },
};

const PAGE_LIMIT = 20;

export const GoodsReceiptView: React.FC<GoodsReceiptViewProps> = ({
  suppliers,
  onRefreshGlobal,
  showToast,
}) => {
  const { can } = useAuth();
  const canAdjustStock = can('stock:adjust');

  const [summary, setSummary] = useState<GoodsReceiptSummaryStats | null>(null);
  const [receipts, setReceipts] = useState<GoodsReceiptDetail[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [supplierId, setSupplierId] = useState<string>('');
  const [hasRejectionOnly, setHasRejectionOnly] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [offset, setOffset] = useState<number>(0);

  // Detail modal state
  const [selectedDetail, setSelectedDetail] = useState<GoodsReceiptDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [isDetailOpen, setIsDetailOpen] = useState<boolean>(false);
  const [selectedSalesId, setSelectedSalesId] = useState<string>('');

  // Action modal (Close Partial / Cancel)
  const [actionMode, setActionMode] = useState<'close-partial' | 'cancel' | null>(null);
  const [actionNote, setActionNote] = useState<string>('');
  const [submittingAction, setSubmittingAction] = useState<boolean>(false);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [sumRes, listRes] = await Promise.all([
        api.getGoodsReceiptSummary(),
        api.getGoodsReceipts({
          status: statusFilter,
          supplierId: supplierId || undefined,
          hasRejection: hasRejectionOnly ? true : undefined,
          search: search.trim() || undefined,
          limit: PAGE_LIMIT,
          offset,
        }),
      ]);
      setSummary(sumRes);
      setReceipts(listRes.items || []);
      setTotal(listRes.total || 0);
    } catch (err: any) {
      showToast(err.message || 'Gagal memuat data penerimaan barang (Goods Receipts)', 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, supplierId, hasRejectionOnly, search, offset, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Reset pagination when filters change
  useEffect(() => {
    setOffset(0);
  }, [statusFilter, supplierId, hasRejectionOnly, search]);

  const handleOpenDetail = async (id: string) => {
    setIsDetailOpen(true);
    setSelectedDetail(null);
    setActionMode(null);
    setActionNote('');
    setSelectedSalesId('');
    setLoadingDetail(true);
    try {
      const detail = await api.getGoodsReceiptById(id);
      setSelectedDetail(detail);
      if (detail.active_sales && detail.active_sales.length > 0) {
        setSelectedSalesId(detail.active_sales[0].id);
      }
    } catch (err: any) {
      showToast(err.message || 'Gagal memuat detail dokumen penerimaan', 'error');
      setIsDetailOpen(false);
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleExecuteAction = async () => {
    if (!selectedDetail || !actionMode) return;
    const trimmed = actionNote.trim();
    if (!trimmed) {
      showToast(
        actionMode === 'close-partial'
          ? 'Catatan penutupan parsial wajib diisi.'
          : 'Alasan pembatalan dokumen wajib diisi.',
        'error'
      );
      return;
    }

    try {
      setSubmittingAction(true);
      let updated: GoodsReceiptDetail;
      if (actionMode === 'close-partial') {
        updated = await api.closePartialGoodsReceipt(selectedDetail.id, { notes: trimmed });
        showToast(`Dokumen ${updated.receipt_code} berhasil ditutup parsial.`, 'success');
      } else {
        updated = await api.cancelGoodsReceipt(selectedDetail.id, { reason: trimmed });
        showToast(`Dokumen ${updated.receipt_code} berhasil dibatalkan.`, 'success');
      }
      setSelectedDetail(updated);
      setActionMode(null);
      setActionNote('');
      await loadData();
      onRefreshGlobal?.();
    } catch (err: any) {
      showToast(err.message || 'Gagal memproses aksi dokumen penerimaan', 'error');
    } finally {
      setSubmittingAction(false);
    }
  };

  const handleSendRejectionWa = () => {
    if (!selectedDetail) return;
    const rejectedItems = selectedDetail.items
      .filter((it) => Number(it.qty_rejected_base || 0) > 0)
      .map((it) => ({
        productName: it.product_name,
        variantName: it.variant_name,
        qtyRejected: formatStock(it.qty_rejected_base),
        unitName: it.base_unit_name || it.unit_name,
        reason: it.rejection_reason,
      }));

    if (rejectedItems.length === 0) {
      showToast('Tidak ada item rusak/ditolak pada dokumen ini.', 'info');
      return;
    }

    const salesList = selectedDetail.active_sales || [];
    const chosenSales = salesList.find((s) => s.id === selectedSalesId) || salesList[0] || null;
    const bestPhone = chosenSales ? pickBestSalesPhone(chosenSales) : null;
    const phone = bestPhone?.number || selectedDetail.supplier_phone;

    if (!phone) {
      showToast(
        `Belum ada nomor WhatsApp/telepon untuk ${selectedDetail.supplier_name}. Lengkapi di Master Supplier.`,
        'info'
      );
      return;
    }

    const msg = buildGoodsReceiptRejectionWaMessage({
      supplierName: selectedDetail.supplier_name,
      salesName: chosenSales?.name,
      receiptCode: selectedDetail.receipt_code,
      deliveryNoteNo: selectedDetail.delivery_note_no,
      vehiclePlate: selectedDetail.vehicle_plate,
      rejectedItems,
    });

    const url = buildWhatsAppUrl(phone, msg);
    if (!url) {
      showToast('Format nomor telepon supplier/sales tidak valid untuk WhatsApp.', 'error');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const currentPage = Math.floor(offset / PAGE_LIMIT) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <PackagePlus className="w-6 h-6" />
            </span>
            Monitoring Barang Masuk (Goods Receipts)
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Pantau penerimaan truk supplier, verifikasi barang diterima vs rusak di dok, dan kelola tutup parsial atau pembatalan.
          </p>
        </div>

        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-xs self-start"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-500' : ''}`} />
          Muat Ulang
        </button>
      </div>

      {/* KPI Summary Cards */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <button
            type="button"
            onClick={() => {
              setHasRejectionOnly(false);
              setStatusFilter('ACTIVE');
            }}
            className="text-left p-4 rounded-2xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900/50 hover:shadow-md transition-all"
          >
            <div className="flex items-center justify-between text-sky-700 dark:text-sky-400">
              <span className="text-xs font-bold uppercase tracking-wider">Antrean Aktif</span>
              <Truck className="w-4 h-4" />
            </div>
            <p className="text-2xl font-extrabold text-sky-800 dark:text-sky-300 mt-1">
              {summary.active_count}
            </p>
            <p className="text-[11px] text-sky-700/80 dark:text-sky-400/80 mt-0.5">
              Menunggu & bertahap
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setHasRejectionOnly(false);
              setStatusFilter('PENDING');
            }}
            className="text-left p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 hover:shadow-md transition-all"
          >
            <div className="flex items-center justify-between text-amber-700 dark:text-amber-400">
              <span className="text-xs font-bold uppercase tracking-wider">Menunggu Bongkar</span>
              <Clock className="w-4 h-4" />
            </div>
            <p className="text-2xl font-extrabold text-amber-800 dark:text-amber-300 mt-1">
              {summary.pending_count}
            </p>
            <p className="text-[11px] text-amber-700/80 dark:text-amber-400/80 mt-0.5">
              Status PENDING
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setHasRejectionOnly(false);
              setStatusFilter('PARTIAL');
            }}
            className="text-left p-4 rounded-2xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/50 hover:shadow-md transition-all"
          >
            <div className="flex items-center justify-between text-indigo-700 dark:text-indigo-400">
              <span className="text-xs font-bold uppercase tracking-wider">Diterima Sebagian</span>
              <PackageCheck className="w-4 h-4" />
            </div>
            <p className="text-2xl font-extrabold text-indigo-800 dark:text-indigo-300 mt-1">
              {summary.partial_count}
            </p>
            <p className="text-[11px] text-indigo-700/80 dark:text-indigo-400/80 mt-0.5">
              Bisa tutup parsial
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setHasRejectionOnly(false);
              setStatusFilter('COMPLETED');
            }}
            className="text-left p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 hover:shadow-md transition-all"
          >
            <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
              <span className="text-xs font-bold uppercase tracking-wider">Selesai Hari Ini</span>
              <CheckCircle2 className="w-4 h-4" />
            </div>
            <p className="text-2xl font-extrabold text-emerald-800 dark:text-emerald-300 mt-1">
              {summary.completed_today_count}
            </p>
            <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80 mt-0.5">
              Truk tuntas masuk rak
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter('ALL');
              setHasRejectionOnly((prev) => !prev);
            }}
            className={`text-left p-4 rounded-2xl border transition-all hover:shadow-md ${
              hasRejectionOnly
                ? 'bg-rose-600 text-white border-rose-600 shadow-md'
                : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/50'
            }`}
          >
            <div
              className={`flex items-center justify-between ${
                hasRejectionOnly ? 'text-rose-100' : 'text-rose-700 dark:text-rose-400'
              }`}
            >
              <span className="text-xs font-bold uppercase tracking-wider">Ada Ditolak/Rusak</span>
              <AlertTriangle className="w-4 h-4" />
            </div>
            <p
              className={`text-2xl font-extrabold mt-1 ${
                hasRejectionOnly ? 'text-white' : 'text-rose-800 dark:text-rose-300'
              }`}
            >
              {summary.with_rejection_count}
            </p>
            <p
              className={`text-[11px] mt-0.5 ${
                hasRejectionOnly ? 'text-rose-100' : 'text-rose-700/80 dark:text-rose-400/80'
              }`}
            >
              {hasRejectionOnly ? 'Filter aktif (klik reset)' : 'Klik untuk filter klaim'}
            </p>
          </button>
        </div>
      )}

      {/* Filter Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="relative md:col-span-5">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari kode GR, No. Surat Jalan, PO, sopir, plat, supplier, produk..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <select
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
            className="md:col-span-4 px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white"
          >
            <option value="">Semua Supplier</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <label className="md:col-span-3 inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hasRejectionOnly}
              onChange={(e) => setHasRejectionOnly(e.target.checked)}
              className="rounded border-slate-300 text-rose-600 focus:ring-rose-500"
            />
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              Hanya dengan barang ditolak
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          {(
            [
              { id: 'ALL', label: 'Semua Status' },
              { id: 'ACTIVE', label: 'Aktif (Pending + Parsial)' },
              { id: 'PENDING', label: 'Menunggu Bongkar' },
              { id: 'PARTIAL', label: 'Diterima Sebagian' },
              { id: 'COMPLETED', label: 'Selesai Penuh' },
              { id: 'CLOSED_PARTIAL', label: 'Ditutup Parsial' },
              { id: 'CANCELLED', label: 'Dibatalkan' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setStatusFilter(opt.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                statusFilter === opt.id
                  ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        {loading && receipts.length === 0 ? (
          <div className="flex items-center justify-center py-16 text-slate-500">
            <Loader2 className="w-6 h-6 animate-spin mr-2 text-amber-500" />
            Memuat daftar penerimaan barang...
          </div>
        ) : receipts.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Truck className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto" />
            <h3 className="text-base font-bold text-slate-800 dark:text-slate-200">
              Belum ada dokumen penerimaan barang
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Dokumen penerimaan truk yang dibuat staf gudang di aplikasi Mobile akan muncul secara real-time di sini.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-3 px-4">Kode & Waktu</th>
                    <th className="py-3 px-3">Supplier & Referensi</th>
                    <th className="py-3 px-3">Sopir / Truk</th>
                    <th className="py-3 px-3">Progres Bongkar</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {receipts.map((gr) => {
                    const meta = STATUS_META[gr.status] || STATUS_META.PENDING;
                    const expected = Number(gr.total_expected_base || 0);
                    const received = Number(gr.total_received_base || 0);
                    const rejected = Number(gr.total_rejected_base || 0);
                    const pct =
                      expected > 0
                        ? Math.min(100, Math.round(((received + rejected) / expected) * 100))
                        : received > 0
                          ? 100
                          : 0;

                    return (
                      <tr
                        key={gr.id}
                        onClick={() => handleOpenDetail(gr.id)}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-4">
                          <div className="font-mono font-bold text-slate-900 dark:text-white">
                            {gr.receipt_code}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {formatDate(gr.created_at)}
                          </div>
                          <div className="text-[10px] text-slate-400">Oleh: {gr.created_by}</div>
                        </td>

                        <td className="py-3 px-3">
                          <div className="font-bold text-slate-900 dark:text-white">
                            {gr.supplier_name}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-2">
                            {gr.delivery_note_no && <span>SJ: {gr.delivery_note_no}</span>}
                            {gr.purchase_order_no && <span>PO: {gr.purchase_order_no}</span>}
                            {gr.supplier_invoice_number && (
                              <span>Faktur: {gr.supplier_invoice_number}</span>
                            )}
                            {!gr.delivery_note_no &&
                              !gr.purchase_order_no &&
                              !gr.supplier_invoice_number && <span>{gr.item_count || gr.items.length} item</span>}
                          </div>
                        </td>

                        <td className="py-3 px-3 text-slate-700 dark:text-slate-300">
                          <div>{gr.driver_name || <span className="text-slate-400">-</span>}</div>
                          {gr.vehicle_plate && (
                            <div className="font-mono text-[11px] text-slate-500">
                              {gr.vehicle_plate}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 min-w-[180px]">
                          <div className="flex items-center justify-between text-[11px] mb-1">
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              Masuk: {formatStock(received)}
                              {expected > 0 ? ` / ${formatStock(expected)}` : ''}
                            </span>
                            <span className="text-slate-400 font-mono">{pct}%</span>
                          </div>
                          <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                            <div
                              className="h-full bg-emerald-500 rounded-full transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          {rejected > 0 && (
                            <div className="mt-1 inline-flex items-center gap-1 text-[10px] font-bold text-rose-600 dark:text-rose-400">
                              <AlertTriangle className="w-3 h-3" />
                              Ditolak/Rusak: {formatStock(rejected)}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3">
                          <span
                            className={`inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                        </td>

                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenDetail(gr.id);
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

            {/* Pagination Footer */}
            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>
                Menampilkan {offset + 1}–{Math.min(offset + PAGE_LIMIT, total)} dari{' '}
                <strong>{total}</strong> dokumen
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={offset === 0}
                  onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Sebelumnya
                </button>
                <span className="font-semibold">
                  Hal {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={offset + PAGE_LIMIT >= total}
                  onClick={() => setOffset((prev) => prev + PAGE_LIMIT)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                >
                  Berikutnya
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* ================================================================= */}
      {/* MODAL DETAIL GOODS RECEIPT                                        */}
      {/* ================================================================= */}
      {isDetailOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !submittingAction && setIsDetailOpen(false)}
        >
          <div
            className="w-full max-w-4xl bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white font-mono">
                    {selectedDetail ? selectedDetail.receipt_code : 'Detail Penerimaan Barang'}
                  </h3>
                  {selectedDetail && (
                    <span
                      className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                        STATUS_META[selectedDetail.status]?.badgeClass || ''
                      }`}
                    >
                      {STATUS_META[selectedDetail.status]?.label || selectedDetail.status}
                    </span>
                  )}
                </div>
                {selectedDetail && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Supplier: <strong>{selectedDetail.supplier_name}</strong> • Dibuat{' '}
                    {formatDate(selectedDetail.created_at)} oleh {selectedDetail.created_by}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => !submittingAction && setIsDetailOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-4 sm:p-5 overflow-y-auto space-y-5 flex-1">
              {loadingDetail || !selectedDetail ? (
                <div className="flex items-center justify-center py-14 text-slate-500">
                  <Loader2 className="w-6 h-6 animate-spin mr-2 text-amber-500" />
                  Memuat rincian penerimaan truk...
                </div>
              ) : (
                <>
                  {/* Metadata Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">
                      <div className="text-[10px] uppercase font-bold text-slate-400">
                        No. Surat Jalan
                      </div>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                        {selectedDetail.delivery_note_no || '-'}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">
                      <div className="text-[10px] uppercase font-bold text-slate-400">
                        No. PO / Faktur
                      </div>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                        {selectedDetail.purchase_order_no ||
                          selectedDetail.supplier_invoice_number ||
                          '-'}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">
                      <div className="text-[10px] uppercase font-bold text-slate-400">
                        Sopir & Kendaraan
                      </div>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                        {selectedDetail.driver_name || '-'}
                        {selectedDetail.vehicle_plate ? ` (${selectedDetail.vehicle_plate})` : ''}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">
                      <div className="text-[10px] uppercase font-bold text-slate-400">
                        Ringkasan Qty (Base)
                      </div>
                      <div className="font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                        +{formatStock(selectedDetail.total_received_base)} Masuk
                        {Number(selectedDetail.total_rejected_base || 0) > 0 && (
                          <span className="text-rose-600 dark:text-rose-400 ml-1.5">
                            • {formatStock(selectedDetail.total_rejected_base)} Ditolak
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Cancel Reason / Notes Banner */}
                  {selectedDetail.cancel_reason && (
                    <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 text-xs text-rose-800 dark:text-rose-200">
                      <strong>Alasan Pembatalan:</strong> {selectedDetail.cancel_reason}
                    </div>
                  )}
                  {selectedDetail.notes && (
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 whitespace-pre-line">
                      <strong>Catatan Dokumen:</strong> {selectedDetail.notes}
                    </div>
                  )}

                  {/* WA Klaim Barang Rusak Bar */}
                  {Number(selectedDetail.total_rejected_base || 0) > 0 && (
                    <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/25 border border-rose-200 dark:border-rose-900/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                        <div className="text-xs">
                          <div className="font-bold text-rose-900 dark:text-rose-200">
                            Terdapat {formatStock(selectedDetail.total_rejected_base)} unit barang rusak/ditolak di dok
                          </div>
                          <div className="text-rose-700/80 dark:text-rose-300/80">
                            Barang ditolak tidak menambah stok rak. Kirim rincian klaim ke sales supplier via WhatsApp.
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {selectedDetail.active_sales && selectedDetail.active_sales.length > 0 && (
                          <select
                            value={selectedSalesId}
                            onChange={(e) => setSelectedSalesId(e.target.value)}
                            className="px-2.5 py-1.5 text-xs rounded-lg border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                          >
                            {selectedDetail.active_sales.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          type="button"
                          onClick={handleSendRejectionWa}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          Lapor WA Sales
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Items Table */}
                  <div className="space-y-2">
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5" />
                      Rincian Item Penerimaan ({selectedDetail.items.length})
                    </h4>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 dark:bg-slate-800/70 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                            <th className="py-2.5 px-3">Produk & Varian</th>
                            <th className="py-2.5 px-3 text-right">Diharapkan</th>
                            <th className="py-2.5 px-3 text-right">Diterima Bagus</th>
                            <th className="py-2.5 px-3 text-right">Ditolak / Rusak</th>
                            <th className="py-2.5 px-3 text-right">Sisa</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {selectedDetail.items.map((item) => {
                            const rejected = Number(item.qty_rejected_base || 0);
                            const remaining = Number(item.remaining_base || 0);
                            return (
                              <tr key={item.id}>
                                <td className="py-2.5 px-3">
                                  <div className="font-bold text-slate-900 dark:text-white">
                                    {item.product_name}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {item.variant_name}
                                    {item.variant_sku ? ` • ${item.variant_sku}` : ''}
                                  </div>
                                  {item.rejection_reason && (
                                    <div className="text-[11px] text-rose-600 dark:text-rose-400 mt-0.5 font-medium">
                                      Alasan tolak: {item.rejection_reason}
                                    </div>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono">
                                  <div>
                                    {formatStock(item.qty_expected_base)} {item.base_unit_name}
                                  </div>
                                  {Number(item.conversion_factor || 1) !== 1 && (
                                    <div className="text-[10px] text-slate-400">
                                      ({formatStock(item.qty_expected_unit)} {item.unit_name})
                                    </div>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700 dark:text-emerald-400">
                                  {formatStock(item.qty_received_base)} {item.base_unit_name}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono">
                                  {rejected > 0 ? (
                                    <span className="font-bold text-rose-600 dark:text-rose-400">
                                      {formatStock(rejected)} {item.base_unit_name}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400">0</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono">
                                  <span
                                    className={
                                      remaining > 0
                                        ? 'font-bold text-amber-700 dark:text-amber-400'
                                        : 'text-slate-400'
                                    }
                                  >
                                    {formatStock(remaining)} {item.base_unit_name}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Timeline Events */}
                  {selectedDetail.events && selectedDetail.events.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                        <History className="w-3.5 h-3.5" />
                        Riwayat Tahapan Bongkar ({selectedDetail.events.length})
                      </h4>
                      <div className="space-y-2">
                        {selectedDetail.events.map((ev) => (
                          <div
                            key={ev.id}
                            className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 text-xs space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-bold text-slate-900 dark:text-white">
                                Diterima oleh {ev.received_by}
                              </span>
                              <span className="text-[11px] text-slate-500">
                                {formatDate(ev.received_at)}
                              </span>
                            </div>
                            {(ev.driver_name || ev.vehicle_plate || ev.delivery_note_no) && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {[
                                  ev.delivery_note_no ? `SJ: ${ev.delivery_note_no}` : null,
                                  ev.driver_name ? `Sopir: ${ev.driver_name}` : null,
                                  ev.vehicle_plate ? `Plat: ${ev.vehicle_plate}` : null,
                                ]
                                  .filter(Boolean)
                                  .join(' • ')}
                              </div>
                            )}
                            {ev.notes && (
                              <div className="text-[11px] italic text-slate-600 dark:text-slate-300">
                                "{ev.notes}"
                              </div>
                            )}
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {(ev.items || []).map((ei, idx) => (
                                <span
                                  key={`${ev.id}-${idx}`}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px]"
                                >
                                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                                    {ei.product_name} ({ei.variant_name}):
                                  </span>
                                  <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                                    +{formatStock(ei.qty_received_base)}
                                  </span>
                                  {Number(ei.qty_rejected_base || 0) > 0 && (
                                    <span className="text-rose-600 dark:text-rose-400 font-bold">
                                      / -{formatStock(ei.qty_rejected_base)} rusak
                                    </span>
                                  )}
                                  <span className="text-slate-400">{ei.base_unit_name}</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Inline Action Form (Close Partial / Cancel) */}
                  {actionMode && (
                    <div className="p-4 rounded-xl border-2 border-amber-400/70 dark:border-amber-500/50 bg-amber-50/70 dark:bg-amber-950/25 space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">
                          {actionMode === 'close-partial'
                            ? 'Konfirmasi Tutup Parsial Surat Jalan'
                            : 'Konfirmasi Pembatalan Dokumen Penerimaan'}
                        </h4>
                        <button
                          type="button"
                          onClick={() => {
                            setActionMode(null);
                            setActionNote('');
                          }}
                          className="text-xs text-slate-500 hover:text-slate-800"
                        >
                          Batal
                        </button>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300">
                        {actionMode === 'close-partial'
                          ? 'Stok barang bagus yang sudah masuk rak tetap tersimpan. Sisa kuantitas yang belum dikirim akan ditandai selesai (CLOSED_PARTIAL).'
                          : 'Dokumen berstatus PENDING tanpa stok masuk akan dibatalkan (CANCELLED) dan tidak dapat dibongkar lagi.'}
                      </p>
                      <textarea
                        rows={2}
                        value={actionNote}
                        onChange={(e) => setActionNote(e.target.value)}
                        placeholder={
                          actionMode === 'close-partial'
                            ? 'Contoh: Sisa 10 sak stok supplier kosong, disepakati tutup nota.'
                            : 'Contoh: Truk batal kirim / salah buat dokumen.'
                        }
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={submittingAction}
                          onClick={() => {
                            setActionMode(null);
                            setActionNote('');
                          }}
                          className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
                        >
                          Batal
                        </button>
                        <button
                          type="button"
                          disabled={submittingAction || !actionNote.trim()}
                          onClick={handleExecuteAction}
                          className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-bold text-white disabled:opacity-50 ${
                            actionMode === 'close-partial'
                              ? 'bg-indigo-600 hover:bg-indigo-700'
                              : 'bg-rose-600 hover:bg-rose-700'
                          }`}
                        >
                          {submittingAction && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {actionMode === 'close-partial'
                            ? 'Simpan & Tutup Parsial'
                            : 'Ya, Batalkan Dokumen'}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Modal Footer */}
            {selectedDetail && (
              <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex flex-wrap items-center gap-2">
                  {canAdjustStock && selectedDetail.status === 'PARTIAL' && !actionMode && (
                    <button
                      type="button"
                      onClick={() => {
                        setActionMode('close-partial');
                        setActionNote('');
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs"
                    >
                      <FileCheck2 className="w-4 h-4" />
                      Tutup Parsial
                    </button>
                  )}

                  {canAdjustStock &&
                    selectedDetail.status === 'PENDING' &&
                    Number(selectedDetail.total_received_base || 0) === 0 &&
                    !actionMode && (
                      <button
                        type="button"
                        onClick={() => {
                          setActionMode('cancel');
                          setActionNote('');
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs"
                      >
                        <Ban className="w-4 h-4" />
                        Batalkan Dokumen
                      </button>
                    )}
                </div>

                <button
                  type="button"
                  disabled={submittingAction}
                  onClick={() => setIsDetailOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  Tutup
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

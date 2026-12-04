import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PackageMinus,
  Plus,
  Search,
  RefreshCw,
  Trash2,
  Eye,
  X,
  Ban,
  CheckCircle2,
  AlertTriangle,
  FileText,
  Truck,
  ShoppingCart,
  Image as ImageIcon,
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatStock } from '../utils/format';
import { Pagination } from './common/Pagination';
import type {
  GoodsIssueDetail,
  GoodsIssueSummary,
  GoodsIssueType,
  Product,
  ProductVariant,
  VariantUnit,
} from '../types';

interface GoodsIssueViewProps {
  products: Product[];
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  onRefreshGlobal: () => void;
}

interface CartLine {
  key: string;
  productId: string;
  productName: string;
  variantId: string;
  variantName: string;
  sku: string;
  availableStock: number;
  currentStock: number;
  reservedStock: number;
  units: VariantUnit[];
  selectedUnitName: string;
  conversionFactor: number;
  baseUnitName: string;
  qtyInput: string;
  notes: string;
}

const ISSUE_TYPE_META: Record<
  GoodsIssueType,
  { label: string; shortLabel: string; badgeClass: string; velocityNote: string }
> = {
  SALE_MANUAL: {
    label: 'Penjualan / Nota Manual',
    shortLabel: 'Penjualan Manual',
    badgeClass:
      'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300',
    velocityNote: 'Masuk analisa kecepatan penjualan',
  },
  PROJECT_DELIVERY: {
    label: 'Kirim Proyek / Borongan',
    shortLabel: 'Kirim Proyek',
    badgeClass:
      'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300',
    velocityNote: 'Masuk analisa kecepatan penjualan',
  },
  INTERNAL_USE: {
    label: 'Pemakaian Internal',
    shortLabel: 'Internal',
    badgeClass:
      'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
    velocityNote: 'Dipisahkan dari analisa penjualan',
  },
  SAMPLE_PROMO: {
    label: 'Sampel / Promosi',
    shortLabel: 'Sampel / Promo',
    badgeClass:
      'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300',
    velocityNote: 'Dipisahkan dari analisa penjualan',
  },
};

function makeClientIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`.slice(0, 120);
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export const GoodsIssueView: React.FC<GoodsIssueViewProps> = ({
  products,
  showToast,
  onRefreshGlobal,
}) => {
  const { can } = useAuth();
  const canCreateOrVoid = can('stock:adjust');

  // List & Summary state
  const [summary, setSummary] = useState<GoodsIssueSummary | null>(null);
  const [issues, setIssues] = useState<GoodsIssueDetail[]>([]);
  const [totalIssues, setTotalIssues] = useState(0);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [searchText, setSearchText] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  // Create Modal state
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [issueType, setIssueType] = useState<GoodsIssueType>('SALE_MANUAL');
  const [recipientName, setRecipientName] = useState('');
  const [manualInvoiceNo, setManualInvoiceNo] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [driverName, setDriverName] = useState('');
  const [notes, setNotes] = useState('');
  const [variantQuery, setVariantQuery] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const createIdemRef = useRef<string>(makeClientIdempotencyKey('web-out'));

  // Detail & Void Modal state
  const [selectedDetail, setSelectedDetail] = useState<GoodsIssueDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [showVoidForm, setShowVoidForm] = useState(false);
  const [voiding, setVoiding] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const offset = (currentPage - 1) * pageSize;
      const [sumRes, listRes] = await Promise.all([
        api.getGoodsIssueSummary(),
        api.getGoodsIssues({
          status: statusFilter,
          issueType: typeFilter,
          search: searchText.trim() || undefined,
          limit: pageSize,
          offset,
        }),
      ]);
      setSummary(sumRes);
      setIssues(listRes.items || []);
      setTotalIssues(listRes.total || 0);
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat data barang keluar.', 'error');
    } finally {
      setLoading(false);
    }
  }, [currentPage, pageSize, statusFilter, typeFilter, searchText, showToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Flatten daftar varian aktif untuk pencarian cepat & scan barcode USB
  const searchableVariants = useMemo(() => {
    const list: Array<{
      product: Product;
      variant: ProductVariant;
      searchKey: string;
      availableStock: number;
      currentStock: number;
      reservedStock: number;
    }> = [];
    for (const p of products) {
      if (p.is_active === false) continue;
      for (const v of p.variants || []) {
        if (v.is_active === false) continue;
        const cur = Number(v.current_stock || 0);
        const resv = Number(v.reserved_stock || 0);
        const avail = round2(Math.max(0, cur - resv));
        list.push({
          product: p,
          variant: v,
          searchKey: `${p.name} ${p.sku} ${p.barcode || ''} ${v.variant_name} ${v.sku} ${v.barcode || ''}`.toLowerCase(),
          availableStock: avail,
          currentStock: cur,
          reservedStock: resv,
        });
      }
    }
    return list;
  }, [products]);

  const matchingVariants = useMemo(() => {
    const q = variantQuery.trim().toLowerCase();
    if (!q) return searchableVariants.slice(0, 8);
    const tokens = q.split(/\s+/).filter(Boolean);
    return searchableVariants
      .filter((entry) => tokens.every((t) => entry.searchKey.includes(t)))
      .slice(0, 10);
  }, [searchableVariants, variantQuery]);

  const addVariantToCart = (entry: (typeof searchableVariants)[number]) => {
    const existingIdx = cart.findIndex((c) => c.variantId === entry.variant.id);
    if (existingIdx !== -1) {
      setCart((prev) =>
        prev.map((line, i) => {
          if (i !== existingIdx) return line;
          const nextVal = round2((Number(line.qtyInput) || 0) + 1);
          return { ...line, qtyInput: String(nextVal) };
        })
      );
      setVariantQuery('');
      return;
    }

    const sortedUnits = [...(entry.variant.units || [])].sort((a, b) => {
      if (Boolean(a.is_base_unit) !== Boolean(b.is_base_unit)) {
        return a.is_base_unit ? -1 : 1;
      }
      return Number(a.conversion_factor || 1) - Number(b.conversion_factor || 1);
    });
    const baseUnit = sortedUnits.find((u) => u.is_base_unit) || sortedUnits[0];
    const baseName = baseUnit?.unit_name || 'Unit';

    setCart((prev) => [
      ...prev,
      {
        key: `${entry.variant.id}-${Date.now()}`,
        productId: entry.product.id,
        productName: entry.product.name,
        variantId: entry.variant.id,
        variantName: entry.variant.variant_name,
        sku: entry.variant.sku,
        availableStock: entry.availableStock,
        currentStock: entry.currentStock,
        reservedStock: entry.reservedStock,
        units: sortedUnits,
        selectedUnitName: baseName,
        conversionFactor: Number(baseUnit?.conversion_factor || 1),
        baseUnitName: baseName,
        qtyInput: '1',
        notes: '',
      },
    ]);
    setVariantQuery('');
  };

  const handleVariantKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = variantQuery.trim().toLowerCase();
    if (!q) return;
    // Prioritaskan kecocokan persis barcode/SKU (USB Barcode Scanner)
    const exact = searchableVariants.find(
      (entry) =>
        (entry.variant.barcode || '').trim().toLowerCase() === q ||
        (entry.variant.sku || '').trim().toLowerCase() === q ||
        (entry.product.barcode || '').trim().toLowerCase() === q
    );
    if (exact) {
      addVariantToCart(exact);
    } else if (matchingVariants.length === 1) {
      addVariantToCart(matchingVariants[0]);
    }
  };

  // Hitung total permintaan per varian di keranjang untuk guardrail live
  const cartTotalByVariant = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of cart) {
      const qty = Number(line.qtyInput.replace(',', '.')) || 0;
      const base = round2(qty * line.conversionFactor);
      map.set(line.variantId, round2((map.get(line.variantId) || 0) + base));
    }
    return map;
  }, [cart]);

  const hasCartShortage = useMemo(
    () =>
      cart.some((line) => {
        const totalReq = cartTotalByVariant.get(line.variantId) || 0;
        return totalReq <= 0 || totalReq > line.availableStock;
      }),
    [cart, cartTotalByVariant]
  );

  const openCreateModal = () => {
    setIssueType('SALE_MANUAL');
    setRecipientName('');
    setManualInvoiceNo('');
    setVehiclePlate('');
    setDriverName('');
    setNotes('');
    setVariantQuery('');
    setCart([]);
    createIdemRef.current = makeClientIdempotencyKey('web-out');
    setIsCreateOpen(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (cart.length === 0) {
      showToast('Tambahkan minimal 1 barang ke daftar keluar.', 'info');
      return;
    }
    if (hasCartShortage) {
      showToast('Periksa jumlah keluar: ada barang yang melebihi stok bebas jual.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const itemsPayload = cart.map((line) => {
        const qtyNum = round2(Number(line.qtyInput.replace(',', '.')));
        return {
          variant_id: line.variantId,
          unit_name: line.selectedUnitName,
          conversion_factor: line.conversionFactor,
          qty_input: qtyNum,
          qty_base: round2(qtyNum * line.conversionFactor),
          notes: line.notes.trim() || undefined,
        };
      });

      const created = await api.createGoodsIssue(
        {
          issue_type: issueType,
          recipient_name: recipientName.trim() || undefined,
          manual_invoice_no: manualInvoiceNo.trim() || undefined,
          vehicle_plate: vehiclePlate.trim().toUpperCase() || undefined,
          driver_name: driverName.trim() || undefined,
          notes: notes.trim() || undefined,
          items: itemsPayload,
        },
        createIdemRef.current
      );

      createIdemRef.current = makeClientIdempotencyKey('web-out');
      setIsCreateOpen(false);
      showToast(`Dokumen barang keluar ${created.issue_code} berhasil disimpan!`, 'success');
      await loadData();
      onRefreshGlobal();
    } catch (err: any) {
      showToast(err?.message || 'Gagal mencatat barang keluar.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const openDetailModal = async (issueId: string) => {
    setLoadingDetail(true);
    setShowVoidForm(false);
    setVoidReason('');
    try {
      const detail = await api.getGoodsIssueById(issueId);
      setSelectedDetail(detail);
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat detail barang keluar.', 'error');
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleVoidSubmit = async () => {
    if (!selectedDetail || voiding) return;
    const trimmed = voidReason.trim();
    if (trimmed.length < 3) {
      showToast('Alasan pembatalan minimal 3 karakter.', 'info');
      return;
    }
    setVoiding(true);
    try {
      const updated = await api.voidGoodsIssue(
        selectedDetail.id,
        { void_reason: trimmed },
        makeClientIdempotencyKey('web-void')
      );
      setSelectedDetail(updated);
      setShowVoidForm(false);
      setVoidReason('');
      showToast(
        `Dokumen ${updated.issue_code} dibatalkan dan seluruh stok dikembalikan.`,
        'success'
      );
      await loadData();
      onRefreshGlobal();
    } catch (err: any) {
      showToast(err?.message || 'Gagal membatalkan dokumen barang keluar.', 'error');
    } finally {
      setVoiding(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <PackageMinus className="w-6 h-6 text-amber-500" />
            <span>Barang Keluar (Outbound Gudang)</span>
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Catat pengeluaran barang multi-item & multi-satuan (penjualan nota manual, kirim proyek,
            maupun pemakaian internal) secara akurat.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          {canCreateOrVoid && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-sm shadow-sm transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Catat Barang Keluar</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
          <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Dokumen Keluar Hari Ini
          </div>
          <div className="text-2xl font-extrabold text-slate-900 dark:text-white mt-1">
            {summary?.today_count ?? 0}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Total qty dasar: <span className="font-bold">{formatStock(summary?.today_qty_base ?? 0)}</span>
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
          <div className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
            Penjualan / Proyek Hari Ini
          </div>
          <div className="text-2xl font-extrabold text-indigo-700 dark:text-indigo-300 mt-1">
            {summary?.today_sale_count ?? 0}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Masuk hitungan analisa cepat habis
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
          <div className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
            Keluar 7 Hari Terakhir
          </div>
          <div className="text-2xl font-extrabold text-emerald-700 dark:text-emerald-300 mt-1">
            {summary?.week_count ?? 0}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Total selesai: {summary?.total_completed ?? 0} dokumen
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
          <div className="text-xs font-semibold text-rose-600 dark:text-rose-400">
            Dokumen Dibatalkan (Void)
          </div>
          <div className="text-2xl font-extrabold text-rose-700 dark:text-rose-300 mt-1">
            {summary?.voided_count ?? 0}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Stok otomatis dikembalikan
          </div>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchText}
            onChange={(e) => {
              setSearchText(e.target.value);
              setCurrentPage(1);
            }}
            placeholder="Cari kode OUT-..., nota manual, pembeli, plat, atau produk..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <select
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-medium text-slate-700 dark:text-slate-200"
          >
            <option value="ALL">Semua Tujuan Keluar</option>
            <option value="SALE_MANUAL">Penjualan / Nota Manual</option>
            <option value="PROJECT_DELIVERY">Kirim Proyek / Borongan</option>
            <option value="INTERNAL_USE">Pemakaian Internal</option>
            <option value="SAMPLE_PROMO">Sampel / Promosi</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-medium text-slate-700 dark:text-slate-200"
          >
            <option value="ALL">Semua Status</option>
            <option value="COMPLETED">Selesai</option>
            <option value="VOIDED">Dibatalkan (Void)</option>
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase">
                <th className="py-3 px-4">Kode & Waktu</th>
                <th className="py-3 px-4">Tujuan Keluar</th>
                <th className="py-3 px-4">Penerima / No. Nota</th>
                <th className="py-3 px-4">Ringkasan Barang</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    Memuat dokumen barang keluar...
                  </td>
                </tr>
              ) : issues.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    Belum ada dokumen barang keluar yang sesuai filter.
                  </td>
                </tr>
              ) : (
                issues.map((issue) => {
                  const typeMeta = ISSUE_TYPE_META[issue.issue_type] || ISSUE_TYPE_META.SALE_MANUAL;
                  const isVoided = issue.status === 'VOIDED';
                  return (
                    <tr
                      key={issue.id}
                      onClick={() => void openDetailModal(issue.id)}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-4">
                        <div className="font-mono font-bold text-slate-900 dark:text-white">
                          {issue.issue_code}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {formatDate(issue.issued_at)} • {issue.issued_by_name}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${typeMeta.badgeClass}`}
                        >
                          {typeMeta.shortLabel}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">
                          {issue.recipient_name || '—'}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                          {issue.manual_invoice_no && <span>Nota: {issue.manual_invoice_no}</span>}
                          {issue.vehicle_plate && <span>• {issue.vehicle_plate}</span>}
                          {!issue.manual_invoice_no && !issue.vehicle_plate && <span>Tanpa no. nota</span>}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">
                          {issue.item_count} item (Total {formatStock(issue.total_qty_base)})
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-xs">
                          {(issue.items || [])
                            .slice(0, 2)
                            .map((it) => `${it.product_name} (${formatStock(it.qty_input)} ${it.unit_name})`)
                            .join(', ')}
                          {issue.item_count > 2 ? ` +${issue.item_count - 2} lainnya` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        {isVoided ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                            <Ban className="w-3 h-3" /> Dibatalkan
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                            <CheckCircle2 className="w-3 h-3" /> Selesai
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openDetailModal(issue.id);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-slate-700 dark:text-slate-200 text-xs font-semibold"
                        >
                          <Eye className="w-3.5 h-3.5" /> Detail
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="p-4 border-t border-slate-100 dark:border-slate-800">
          <Pagination
            currentPage={currentPage}
            totalItems={totalIssues}
            pageSize={pageSize}
            onPageChange={setCurrentPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setCurrentPage(1);
            }}
          />
        </div>
      </div>

      {/* Modal Catat Barang Keluar (Multi-Item) */}
      {isCreateOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 w-full max-w-4xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <ShoppingCart className="w-5 h-5 text-amber-500" />
                  <span>Catat Barang Keluar (Multi-Item)</span>
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Pilih tujuan keluar, scan/cari produk, lalu sesuaikan satuan & jumlah keluar.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="flex-1 overflow-y-auto p-6 space-y-5">
              {/* Tipe Keluar */}
              <div>
                <label className="block text-xs font-bold uppercase text-slate-500 dark:text-slate-400 mb-2">
                  Tujuan / Jenis Pengeluaran
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(Object.keys(ISSUE_TYPE_META) as GoodsIssueType[]).map((key) => {
                    const meta = ISSUE_TYPE_META[key];
                    const active = issueType === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setIssueType(key)}
                        className={`text-left p-2.5 rounded-xl border transition-all ${
                          active
                            ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/30 ring-2 ring-amber-500/20'
                            : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <div className="text-xs font-bold text-slate-900 dark:text-white">
                          {meta.shortLabel}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          {meta.velocityNote}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Metadata */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Pembeli / Penerima / Proyek
                  </label>
                  <input
                    type="text"
                    value={recipientName}
                    onChange={(e) => setRecipientName(e.target.value)}
                    placeholder="Contoh: Bpk. Hendra / Proyek A"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    No. Nota Manual (Opsional)
                  </label>
                  <input
                    type="text"
                    value={manualInvoiceNo}
                    onChange={(e) => setManualInvoiceNo(e.target.value)}
                    placeholder="Contoh: NOTA-0412"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Plat Kendaraan (Opsional)
                  </label>
                  <input
                    type="text"
                    value={vehiclePlate}
                    onChange={(e) => setVehiclePlate(e.target.value)}
                    placeholder="Contoh: B 1234 XYZ"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm uppercase text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Supir / Pengambil (Opsional)
                  </label>
                  <input
                    type="text"
                    value={driverName}
                    onChange={(e) => setDriverName(e.target.value)}
                    placeholder="Nama supir"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Search & Add Item */}
              <div className="bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 p-4 space-y-3">
                <label className="block text-xs font-bold uppercase text-slate-600 dark:text-slate-300">
                  Tambah Barang (Ketik Nama/SKU atau Scan Barcode USB + Enter)
                </label>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={variantQuery}
                    onChange={(e) => setVariantQuery(e.target.value)}
                    onKeyDown={handleVariantKeyDown}
                    placeholder="Cari semen, pipa, cat, SKU, atau pindai barcode..."
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                {variantQuery.trim().length > 0 && (
                  <div className="max-h-48 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-700 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                    {matchingVariants.length === 0 ? (
                      <div className="p-3 text-xs text-slate-400 text-center">
                        Tidak ditemukan varian aktif yang cocok.
                      </div>
                    ) : (
                      matchingVariants.map((entry) => (
                        <button
                          key={entry.variant.id}
                          type="button"
                          onClick={() => addVariantToCart(entry)}
                          className="w-full px-3 py-2 text-left hover:bg-amber-50 dark:hover:bg-amber-950/30 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                              {entry.product.name} — {entry.variant.variant_name}
                            </div>
                            <div className="text-xs text-slate-500 dark:text-slate-400">
                              SKU: {entry.variant.sku}
                              {entry.variant.barcode ? ` • Barcode: ${entry.variant.barcode}` : ''}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <span
                              className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                                entry.availableStock <= 0
                                  ? 'bg-rose-100 text-rose-700'
                                  : 'bg-emerald-100 text-emerald-700'
                              }`}
                            >
                              Bebas: {formatStock(entry.availableStock)}
                            </span>
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Cart Items Table */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase text-slate-500 dark:text-slate-400">
                    Daftar Barang Keluar ({cart.length} baris)
                  </span>
                </div>

                {cart.length === 0 ? (
                  <div className="rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-700 py-8 text-center text-sm text-slate-400">
                    Belum ada barang ditambahkan. Gunakan kotak pencarian di atas untuk memilih barang.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {cart.map((line) => {
                      const qtyNum = Number(line.qtyInput.replace(',', '.')) || 0;
                      const qtyBase = round2(qtyNum * line.conversionFactor);
                      const totalForVar = cartTotalByVariant.get(line.variantId) || 0;
                      const exceeds = totalForVar > line.availableStock || qtyBase <= 0;

                      return (
                        <div
                          key={line.key}
                          className={`rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center gap-3 ${
                            exceeds
                              ? 'border-rose-300 bg-rose-50/50 dark:border-rose-800 dark:bg-rose-950/20'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                          }`}
                        >
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                              {line.productName} — {line.variantName}
                            </div>
                            <div className="text-xs text-slate-500 dark:text-slate-400">
                              SKU: {line.sku} • Bebas Jual:{' '}
                              <span className="font-bold text-slate-700 dark:text-slate-200">
                                {formatStock(line.availableStock)} {line.baseUnitName}
                              </span>
                              {line.reservedStock > 0 && (
                                <span className="text-amber-600 ml-1">
                                  (Ditahan: {formatStock(line.reservedStock)})
                                </span>
                              )}
                            </div>
                            {exceeds && (
                              <div className="text-xs font-bold text-rose-600 mt-1 flex items-center gap-1">
                                <AlertTriangle className="w-3.5 h-3.5" />
                                {qtyBase <= 0
                                  ? 'Jumlah harus lebih besar dari 0'
                                  : `Melebihi stok bebas jual (${formatStock(totalForVar)} > ${formatStock(line.availableStock)})`}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              value={line.qtyInput}
                              onChange={(e) =>
                                setCart((prev) =>
                                  prev.map((c) =>
                                    c.key === line.key ? { ...c, qtyInput: e.target.value } : c
                                  )
                                )
                              }
                              className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm font-bold text-right text-slate-900 dark:text-white"
                            />
                            <select
                              value={line.selectedUnitName}
                              onChange={(e) => {
                                const unitName = e.target.value;
                                const u = line.units.find((x) => x.unit_name === unitName);
                                setCart((prev) =>
                                  prev.map((c) =>
                                    c.key === line.key
                                      ? {
                                          ...c,
                                          selectedUnitName: unitName,
                                          conversionFactor: Number(u?.conversion_factor || 1),
                                        }
                                      : c
                                  )
                                );
                              }}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm font-medium text-slate-800 dark:text-slate-100"
                            >
                              {(line.units.length > 0
                                ? line.units
                                : [{ id: 'base', unit_name: line.baseUnitName, conversion_factor: 1 }]
                              ).map((u) => (
                                <option key={u.id || u.unit_name} value={u.unit_name}>
                                  {u.unit_name}
                                  {Number(u.conversion_factor) !== 1
                                    ? ` (${u.conversion_factor} ${line.baseUnitName})`
                                    : ''}
                                </option>
                              ))}
                            </select>

                            <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 w-24 text-right">
                              = {formatStock(qtyBase)} {line.baseUnitName}
                            </div>

                            <button
                              type="button"
                              onClick={() => setCart((prev) => prev.filter((c) => c.key !== line.key))}
                              className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Catatan Umum */}
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Catatan Tambahan (Opsional)
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Contoh: Muat via pintu gudang belakang..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                />
              </div>
            </form>

            <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-3 bg-slate-50/70 dark:bg-slate-800/40">
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={submitting || cart.length === 0 || hasCartShortage}
                onClick={(e) => void handleCreateSubmit(e as any)}
                className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 font-bold text-sm transition-colors"
              >
                {submitting ? 'Menyimpan...' : `Simpan Barang Keluar (${cart.length} Item)`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Detail & Void Dokumen */}
      {(selectedDetail || loadingDetail) && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 w-full max-w-3xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <FileText className="w-5 h-5 text-amber-500" />
                <div>
                  <h2 className="text-lg font-extrabold text-slate-900 dark:text-white font-mono">
                    {selectedDetail?.issue_code || 'Memuat...'}
                  </h2>
                  {selectedDetail && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Dicatat oleh {selectedDetail.issued_by_name} •{' '}
                      {formatDate(selectedDetail.issued_at)}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {loadingDetail || !selectedDetail ? (
                <div className="py-12 text-center text-slate-400">Memuat detail dokumen...</div>
              ) : (
                <>
                  {/* Status & Metadata */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                      <div className="text-xs text-slate-500">Tujuan</div>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                        {ISSUE_TYPE_META[selectedDetail.issue_type]?.shortLabel}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                      <div className="text-xs text-slate-500">Penerima</div>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                        {selectedDetail.recipient_name || '—'}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                      <div className="text-xs text-slate-500">No. Nota Manual</div>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                        {selectedDetail.manual_invoice_no || '—'}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                      <div className="text-xs text-slate-500">Kendaraan / Supir</div>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5 flex items-center gap-1">
                        <Truck className="w-3.5 h-3.5 text-slate-400" />
                        <span>
                          {[selectedDetail.vehicle_plate, selectedDetail.driver_name]
                            .filter(Boolean)
                            .join(' • ') || '—'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {selectedDetail.status === 'VOIDED' && (
                    <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-sm">
                      <div className="font-bold text-rose-700 dark:text-rose-300">
                        Dokumen Ini Telah Dibatalkan (Void) — Stok Sudah Dikembalikan
                      </div>
                      <div className="text-xs text-rose-600 dark:text-rose-400 mt-1">
                        Oleh {selectedDetail.voided_by_name} pada{' '}
                        {selectedDetail.voided_at ? formatDate(selectedDetail.voided_at) : '-'} •
                        Alasan: {selectedDetail.void_reason}
                      </div>
                    </div>
                  )}

                  {selectedDetail.notes && (
                    <div className="text-sm text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl">
                      <span className="font-semibold">Catatan:</span> {selectedDetail.notes}
                    </div>
                  )}

                  {/* Rincian Item */}
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-500 uppercase">
                        <tr>
                          <th className="py-2.5 px-3">Produk / Varian</th>
                          <th className="py-2.5 px-3 text-right">Qty Keluar</th>
                          <th className="py-2.5 px-3 text-right">Stok Sebelum → Sesudah</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {selectedDetail.items.map((it) => (
                          <tr key={it.id}>
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-slate-900 dark:text-white">
                                {it.product_name} — {it.variant_name}
                              </div>
                              <div className="text-xs text-slate-500">SKU: {it.sku}</div>
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <div className="font-bold text-rose-600 dark:text-rose-400">
                                -{formatStock(it.qty_input)} {it.unit_name}
                              </div>
                              {it.conversion_factor !== 1 && (
                                <div className="text-xs text-slate-500">
                                  ({formatStock(it.qty_base)} {it.base_unit_name || 'Unit'})
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-xs text-slate-600 dark:text-slate-300">
                              {formatStock(it.stock_before)} → {formatStock(it.stock_after)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Lampiran POD (Foto & Tanda Tangan) jika ada */}
                  {(selectedDetail.photo_url || selectedDetail.signature_url) && (
                    <div className="space-y-2">
                      <div className="text-xs font-bold uppercase text-slate-500 flex items-center gap-1.5">
                        <ImageIcon className="w-3.5 h-3.5" /> Bukti Serah Terima (POD)
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {selectedDetail.photo_url && (
                          <a
                            href={selectedDetail.photo_url}
                            target="_blank"
                            rel="noreferrer"
                            className="block border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden"
                          >
                            <img
                              src={selectedDetail.photo_url}
                              alt="Foto muatan barang keluar"
                              className="w-full h-44 object-cover"
                            />
                            <div className="px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                              Foto Muatan (Klik untuk perbesar)
                            </div>
                          </a>
                        )}
                        {selectedDetail.signature_url && (
                          <a
                            href={selectedDetail.signature_url}
                            target="_blank"
                            rel="noreferrer"
                            className="block border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden bg-white"
                          >
                            <img
                              src={selectedDetail.signature_url}
                              alt="Tanda tangan penerima"
                              className="w-full h-44 object-contain p-2"
                            />
                            <div className="px-3 py-1.5 text-xs font-semibold text-slate-600 bg-slate-50">
                              Tanda Tangan Penerima
                            </div>
                          </a>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Form Void */}
                  {canCreateOrVoid && selectedDetail.status === 'COMPLETED' && (
                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                      {!showVoidForm ? (
                        <button
                          type="button"
                          onClick={() => setShowVoidForm(true)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-bold hover:bg-rose-50 dark:hover:bg-rose-950/30"
                        >
                          <Ban className="w-4 h-4" /> Batalkan (Void) & Kembalikan Stok
                        </button>
                      ) : (
                        <div className="space-y-3 p-4 rounded-xl bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-800">
                          <div className="text-xs font-bold text-rose-700 dark:text-rose-300">
                            Konfirmasi Pembatalan Dokumen {selectedDetail.issue_code}
                          </div>
                          <input
                            type="text"
                            value={voidReason}
                            onChange={(e) => setVoidReason(e.target.value)}
                            placeholder="Tuliskan alasan pembatalan (min. 3 karakter)..."
                            className="w-full px-3 py-2 rounded-xl border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white"
                          />
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={voiding}
                              onClick={() => void handleVoidSubmit()}
                              className="px-4 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold"
                            >
                              {voiding ? 'Memproses...' : 'Ya, Batalkan & Kembalikan Stok'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowVoidForm(false)}
                              className="px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300"
                            >
                              Tutup
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

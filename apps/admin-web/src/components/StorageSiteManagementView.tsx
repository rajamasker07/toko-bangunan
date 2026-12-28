import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Edit2,
  Eye,
  Loader2,
  MapPin,
  Package,
  Plus,
  Power,
  RefreshCw,
  Search,
  Star,
  Store,
  Warehouse,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { formatStock } from '../utils/format';
import { sortStorageSites } from '../utils/siteStock';
import type {
  CreateStorageSiteRequest,
  SiteVariantStock,
  StorageSite,
  StorageSiteType,
  UpdateStorageSiteRequest,
} from '../types';

interface StorageSiteManagementViewProps {
  sites: StorageSite[];
  loading: boolean;
  onRefresh: () => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

const SITE_TYPE_META: Record<
  StorageSiteType,
  { label: string; badgeClass: string; Icon: typeof Store }
> = {
  MAIN_STORE: {
    label: 'Toko Utama',
    badgeClass:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
    Icon: Store,
  },
  WAREHOUSE: {
    label: 'Gudang',
    badgeClass:
      'bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800/60',
    Icon: Warehouse,
  },
};

export const StorageSiteManagementView: React.FC<StorageSiteManagementViewProps> = ({
  sites,
  loading,
  onRefresh,
  showToast,
}) => {
  const { can } = useAuth();
  const canWrite = can('master:write');

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | StorageSiteType>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');

  // Form Modal
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<StorageSite | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [siteType, setSiteType] = useState<StorageSiteType>('WAREHOUSE');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [allowAutoAllocation, setAllowAutoAllocation] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Stock Preview Modal
  const [stockModalSite, setStockModalSite] = useState<StorageSite | null>(null);
  const [siteStocks, setSiteStocks] = useState<SiteVariantStock[]>([]);
  const [siteStocksTotal, setSiteStocksTotal] = useState(0);
  const [siteStocksLoading, setSiteStocksLoading] = useState(false);
  const [siteStocksSearch, setSiteStocksSearch] = useState('');

  const sortedSites = useMemo(() => sortStorageSites(sites), [sites]);

  const metrics = useMemo(() => {
    let mainStoreCount = 0;
    let warehouseCount = 0;
    let activeCount = 0;
    let totalStock = 0;
    for (const s of sortedSites) {
      if (s.site_type === 'MAIN_STORE') mainStoreCount++;
      else warehouseCount++;
      if (s.is_active) activeCount++;
      totalStock += Number(s.total_current_stock || 0);
    }
    return {
      total: sortedSites.length,
      mainStoreCount,
      warehouseCount,
      activeCount,
      totalStock,
    };
  }, [sortedSites]);

  const filteredSites = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sortedSites.filter((s) => {
      if (typeFilter !== 'ALL' && s.site_type !== typeFilter) return false;
      if (statusFilter === 'ACTIVE' && !s.is_active) return false;
      if (statusFilter === 'INACTIVE' && s.is_active) return false;
      if (!q) return true;
      return (
        s.code.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        (s.address || '').toLowerCase().includes(q) ||
        (s.notes || '').toLowerCase().includes(q)
      );
    });
  }, [sortedSites, search, typeFilter, statusFilter]);

  const openCreateModal = () => {
    const nextWarehouseNo =
      sites.filter((s) => s.site_type === 'WAREHOUSE').length + 1;
    setEditingSite(null);
    setCode(`GUDANG-${nextWarehouseNo}`);
    setName(`Gudang ${nextWarehouseNo}`);
    setSiteType('WAREHOUSE');
    setAddress('');
    setNotes('');
    setIsDefault(false);
    setIsActive(true);
    setAllowAutoAllocation(true);
    setIsFormOpen(true);
  };

  const openEditModal = (site: StorageSite) => {
    setEditingSite(site);
    setCode(site.code);
    setName(site.name);
    setSiteType(site.site_type);
    setAddress(site.address || '');
    setNotes(site.notes || '');
    setIsDefault(site.is_default);
    setIsActive(site.is_active);
    setAllowAutoAllocation(site.allow_auto_allocation !== false);
    setIsFormOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = code.trim().toUpperCase().replace(/\s+/g, '-');
    const cleanName = name.trim();
    if (cleanCode.length < 2) {
      showToast('Kode lokasi minimal 2 karakter (contoh: GUDANG-2).', 'error');
      return;
    }
    if (cleanName.length < 2) {
      showToast('Nama lokasi minimal 2 karakter.', 'error');
      return;
    }

    try {
      setSubmitting(true);
      if (editingSite) {
        const payload: UpdateStorageSiteRequest = {
          code: cleanCode,
          name: cleanName,
          site_type: siteType,
          address: address.trim() || null,
          notes: notes.trim() || null,
          is_default: isDefault,
          is_active: isActive,
          allow_auto_allocation: allowAutoAllocation,
        };
        await api.updateSite(editingSite.id, payload);
        showToast(`Titik lokasi "${cleanName}" (${cleanCode}) berhasil diperbarui.`, 'success');
      } else {
        const payload: CreateStorageSiteRequest = {
          code: cleanCode,
          name: cleanName,
          site_type: siteType,
          address: address.trim() || null,
          notes: notes.trim() || null,
          is_default: isDefault,
          is_active: isActive,
          allow_auto_allocation: allowAutoAllocation,
        };
        await api.createSite(payload);
        showToast(`Titik lokasi "${cleanName}" (${cleanCode}) berhasil ditambahkan.`, 'success');
      }
      setIsFormOpen(false);
      onRefresh();
    } catch (err: any) {
      showToast(err?.message || 'Gagal menyimpan data titik lokasi.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (site: StorageSite) => {
    if (!canWrite) return;
    if (site.is_default && site.is_active) {
      showToast(
        'Lokasi default tidak dapat dinonaktifkan. Tetapkan lokasi aktif lain sebagai default terlebih dahulu.',
        'info'
      );
      return;
    }
    const nextActive = !site.is_active;
    try {
      setTogglingId(site.id);
      await api.updateSite(site.id, { is_active: nextActive });
      showToast(
        `Lokasi "${site.name}" berhasil ${nextActive ? 'diaktifkan kembali' : 'dinonaktifkan'}.`,
        'success'
      );
      onRefresh();
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengubah status lokasi.', 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const handleSetDefault = async (site: StorageSite) => {
    if (!canWrite || site.is_default) return;
    try {
      setTogglingId(site.id);
      await api.updateSite(site.id, { is_default: true, is_active: true });
      showToast(`"${site.name}" kini menjadi lokasi default sistem.`, 'success');
      onRefresh();
    } catch (err: any) {
      showToast(err?.message || 'Gagal menetapkan lokasi default.', 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const loadSiteStocksModal = async (site: StorageSite, q = '') => {
    setStockModalSite(site);
    setSiteStocksLoading(true);
    try {
      const res = await api.getSiteStocks(site.id, {
        search: q.trim() || undefined,
        onlyInStock: false,
        limit: 100,
      });
      setSiteStocks(res.items || []);
      setSiteStocksTotal(res.total || 0);
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat rincian stok lokasi.', 'error');
    } finally {
      setSiteStocksLoading(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <MapPin className="w-6 h-6" />
            </span>
            Master Titik Lokasi Penyimpanan
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Kelola Toko Utama dan seluruh Gudang penyimpanan untuk pemisahan saldo stok real-time & transfer antar-lokasi.
          </p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors"
            title="Muat ulang daftar lokasi"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-500' : ''}`} />
            <span>Refresh</span>
          </button>
          {canWrite && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-sm shadow-amber-600/20 transition-all"
            >
              <Plus className="w-4 h-4" />
              <span>Tambah Lokasi / Gudang</span>
            </button>
          )}
        </div>
      </div>

      {/* Metrics Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-xs font-bold uppercase tracking-wider">Total Lokasi</span>
            <Building2 className="w-4 h-4 text-amber-500" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-1">{metrics.total}</p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {metrics.activeCount} lokasi aktif
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/50">
          <div className="flex items-center justify-between text-amber-700 dark:text-amber-400">
            <span className="text-xs font-bold uppercase tracking-wider">Toko Utama</span>
            <Store className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-amber-900 dark:text-amber-200 mt-1">
            {metrics.mainStoreCount}
          </p>
          <p className="text-[11px] text-amber-700/80 dark:text-amber-400/80 mt-0.5">
            Tipe MAIN_STORE
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/20 border border-indigo-200/80 dark:border-indigo-900/50">
          <div className="flex items-center justify-between text-indigo-700 dark:text-indigo-400">
            <span className="text-xs font-bold uppercase tracking-wider">Gudang</span>
            <Warehouse className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-indigo-900 dark:text-indigo-200 mt-1">
            {metrics.warehouseCount}
          </p>
          <p className="text-[11px] text-indigo-700/80 dark:text-indigo-400/80 mt-0.5">
            Tipe WAREHOUSE
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-900/50">
          <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
            <span className="text-xs font-bold uppercase tracking-wider">Total Unit Terpetakan</span>
            <Package className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black font-mono text-emerald-900 dark:text-emerald-200 mt-1">
            {formatStock(metrics.totalStock)}
          </p>
          <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80 mt-0.5">
            Akumulasi stok fisik lintas lokasi
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari kode, nama lokasi, atau alamat..."
            className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
            {(
              [
                { id: 'ALL', label: 'Semua Tipe' },
                { id: 'MAIN_STORE', label: 'Toko Utama' },
                { id: 'WAREHOUSE', label: 'Gudang' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTypeFilter(opt.id)}
                className={`px-3 py-1.5 rounded-lg font-bold transition-colors ${
                  typeFilter === opt.id
                    ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE')}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200"
          >
            <option value="ALL">Semua Status</option>
            <option value="ACTIVE">Aktif Saja</option>
            <option value="INACTIVE">Nonaktif Saja</option>
          </select>
        </div>
      </div>

      {/* Sites Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
        {loading && sortedSites.length === 0 ? (
          <div className="py-16 text-center text-slate-500 text-sm">
            <Loader2 className="w-6 h-6 animate-spin text-amber-500 mx-auto mb-2" />
            Memuat daftar titik lokasi...
          </div>
        ) : filteredSites.length === 0 ? (
          <div className="py-14 text-center space-y-2">
            <MapPin className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
              Tidak ada titik lokasi yang cocok
            </p>
            <p className="text-xs text-slate-500">
              Ubah filter pencarian atau tambahkan titik lokasi penyimpanan baru.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="py-3 px-4">Titik Lokasi</th>
                  <th className="py-3 px-4">Tipe & Status</th>
                  <th className="py-3 px-4">Alamat & Catatan</th>
                  <th className="py-3 px-4 text-right">Varian Berisi</th>
                  <th className="py-3 px-4 text-right">Saldo Stok Fisik</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredSites.map((site) => {
                  const meta = SITE_TYPE_META[site.site_type] || SITE_TYPE_META.WAREHOUSE;
                  const TypeIcon = meta.Icon;
                  const totalPhysical = Number(site.total_current_stock || 0);
                  const totalHeld =
                    Number(site.total_reserved_stock || 0) + Number(site.total_soft_hold_stock || 0);
                  const hasActiveStock = totalPhysical > 0 || totalHeld > 0;
                  const isBusy = togglingId === site.id;

                  return (
                    <tr
                      key={site.id}
                      className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors ${
                        !site.is_active ? 'opacity-65 bg-slate-50/40 dark:bg-slate-950/30' : ''
                      }`}
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-sm text-slate-900 dark:text-white">
                            {site.name}
                          </span>
                          {site.is_default && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500 text-white shadow-2xs">
                              <Star className="w-2.5 h-2.5 fill-current" />
                              Default
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-2">
                          <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold">
                            {site.code}
                          </span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex flex-col items-start gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${meta.badgeClass}`}
                          >
                            <TypeIcon className="w-3 h-3" />
                            {meta.label}
                          </span>
                          {site.is_active ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                              <CheckCircle2 className="w-3 h-3" />
                              Aktif
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-600 dark:text-rose-400">
                              <AlertTriangle className="w-3 h-3" />
                              Nonaktif
                            </span>
                          )}
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              site.allow_auto_allocation !== false
                                ? 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800/60'
                                : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
                            }`}
                          >
                            {site.allow_auto_allocation !== false ? 'Auto' : 'Manual'}
                          </span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 max-w-xs">
                        <p className="text-slate-700 dark:text-slate-300 text-xs">
                          {site.address || <span className="text-slate-400 italic">Alamat belum diisi</span>}
                        </p>
                        {site.notes && (
                          <p className="text-[11px] text-slate-400 mt-0.5 line-clamp-2">{site.notes}</p>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-right font-mono">
                        <span className="font-bold text-slate-900 dark:text-white">
                          {site.in_stock_variant_count ?? 0}
                        </span>
                        <span className="text-[10px] text-slate-400 block">
                          dari {site.variant_count ?? 0} terpetakan
                        </span>
                      </td>

                      <td className="py-3.5 px-4 text-right font-mono">
                        <span className="font-extrabold text-sm text-slate-900 dark:text-white">
                          {formatStock(totalPhysical)}
                        </span>
                        {totalHeld > 0 && (
                          <span className="text-[10px] text-amber-600 dark:text-amber-400 block font-semibold">
                            Ditahan: {formatStock(totalHeld)}
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setSiteStocksSearch('');
                              loadSiteStocksModal(site, '');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-[11px] transition-colors"
                            title="Lihat daftar stok varian di lokasi ini"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Stok</span>
                          </button>

                          {canWrite && (
                            <>
                              {!site.is_default && site.is_active && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSetDefault(site)}
                                  className="p-1.5 rounded-lg text-amber-600 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950/40 transition-colors disabled:opacity-50"
                                  title="Jadikan Lokasi Default"
                                >
                                  <Star className="w-4 h-4" />
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => openEditModal(site)}
                                className="p-1.5 rounded-lg text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40 transition-colors"
                                title="Ubah Lokasi"
                              >
                                <Edit2 className="w-4 h-4" />
                              </button>

                              <button
                                type="button"
                                disabled={
                                  isBusy ||
                                  (site.is_active && (site.is_default || hasActiveStock))
                                }
                                onClick={() => handleToggleActive(site)}
                                className={`p-1.5 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                                  site.is_active
                                    ? 'text-emerald-600 hover:bg-rose-50 hover:text-rose-600 dark:text-emerald-400 dark:hover:bg-rose-950/40'
                                    : 'text-rose-500 hover:bg-emerald-50 hover:text-emerald-600 dark:text-rose-400 dark:hover:bg-emerald-950/40'
                                }`}
                                title={
                                  site.is_active && site.is_default
                                    ? 'Lokasi default tidak bisa dinonaktifkan'
                                    : site.is_active && hasActiveStock
                                      ? 'Masih ada saldo stok aktif. Pindahkan stok sebelum menonaktifkan.'
                                      : site.is_active
                                        ? 'Nonaktifkan Lokasi'
                                        : 'Aktifkan Kembali Lokasi'
                                }
                              >
                                <Power className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      {isFormOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !submitting && setIsFormOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <MapPin className="w-4 h-4 text-amber-500" />
                {editingSite ? `Ubah Lokasi: ${editingSite.name}` : 'Tambah Titik Lokasi Baru'}
              </h3>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setIsFormOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Kode Lokasi *
                  </label>
                  <input
                    type="text"
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value.toUpperCase())}
                    placeholder="Contoh: GUDANG-2"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                  <span className="text-[10px] text-slate-400 block mt-0.5">
                    Huruf besar, angka, strip (-), atau garis bawah (_)
                  </span>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Tipe Lokasi *
                  </label>
                  <select
                    value={siteType}
                    onChange={(e) => setSiteType(e.target.value as StorageSiteType)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  >
                    <option value="MAIN_STORE">Toko Utama (MAIN_STORE)</option>
                    <option value="WAREHOUSE">Gudang (WAREHOUSE)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Nama Lokasi *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Contoh: Gudang Timur (Besi & Semen)"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Alamat / Zona Fisik
                </label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Opsional, misal: Jl. Merdeka No. 12 / Blok B"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Catatan
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Opsional, catatan operasional atau jam buka gudang..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={isDefault}
                    disabled={Boolean(editingSite?.is_default)}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setIsDefault(checked);
                      if (checked) setIsActive(true);
                    }}
                    className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                  />
                  <span>Jadikan lokasi default mutasi</span>
                </label>

                <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={isActive}
                    disabled={isDefault}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Status Aktif</span>
                </label>
              </div>

              <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={allowAutoAllocation}
                    onChange={(e) => setAllowAutoAllocation(e.target.checked)}
                    className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span>Izinkan alokasi otomatis (kasir)</span>
                </label>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 pl-6">
                  Nonaktifkan untuk gudang retur, rusak, atau transit agar tidak dipilih otomatis saat checkout kasir.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setIsFormOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold shadow-sm disabled:opacity-50"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{editingSite ? 'Simpan Perubahan' : 'Simpan Lokasi'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Site Stock Breakdown Modal */}
      {stockModalSite && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setStockModalSite(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[85vh] flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <Package className="w-4 h-4 text-amber-500" />
                  Saldo Stok di {stockModalSite.name} ({stockModalSite.code})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Menampilkan {siteStocks.length} dari {siteStocksTotal} varian terpetakan di lokasi ini.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStockModalSite(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={siteStocksSearch}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSiteStocksSearch(val);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      loadSiteStocksModal(stockModalSite, siteStocksSearch);
                    }
                  }}
                  placeholder="Cari nama produk, varian, atau SKU..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <button
                type="button"
                onClick={() => loadSiteStocksModal(stockModalSite, siteStocksSearch)}
                className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
              >
                Cari
              </button>
            </div>

            <div className="flex-1 overflow-y-auto">
              {siteStocksLoading ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  <Loader2 className="w-5 h-5 animate-spin text-amber-500 mx-auto mb-2" />
                  Memuat stok lokasi...
                </div>
              ) : siteStocks.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  Belum ada catatan stok varian di lokasi ini.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-[11px] uppercase sticky top-0">
                    <tr>
                      <th className="py-2.5 px-4">Produk & Varian</th>
                      <th className="py-2.5 px-4 text-right">Fisik</th>
                      <th className="py-2.5 px-4 text-right">Titipan / Hold</th>
                      <th className="py-2.5 px-4 text-right">Siap Jual</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {siteStocks.map((row) => (
                      <tr key={`${row.site_id}-${row.variant_id}`}>
                        <td className="py-2.5 px-4">
                          <div className="font-bold text-slate-900 dark:text-white">
                            {row.product_name}
                          </div>
                          <div className="text-[11px] text-slate-500 flex items-center gap-2">
                            <span>{row.variant_name}</span>
                            {row.sku && <span className="font-mono">({row.sku})</span>}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900 dark:text-white">
                          {formatStock(row.current_stock)} {row.base_unit || ''}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-amber-600 dark:text-amber-400">
                          {formatStock(Number(row.reserved_stock || 0) + Number(row.soft_hold_stock || 0))}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
                          {formatStock(row.available_stock)} {row.base_unit || ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

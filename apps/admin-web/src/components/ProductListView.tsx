import React, { useState, useEffect, useMemo, useDeferredValue, useRef } from 'react';
import {
  Product,
  Category,
  Brand,
  ProductSearchMode,
  EmbeddingStatusResponse,
  StorageSite,
} from '../types';
import { formatRupiah, formatStock } from '../utils/format';
import {
  checkStoreLowWithWarehouseBackup,
  getProductStockMetricsForSite,
  hasUnverifiedStock,
  sortStorageSites,
} from '../utils/siteStock';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { Pagination } from './common/Pagination';
import { SearchableSelect, SearchableOption } from './common/SearchableSelect';
import { 
  Search, 
  Filter, 
  Plus, 
  Layers, 
  SlidersHorizontal, 
  Eye, 
  AlertTriangle, 
  ShieldCheck, 
  Download,
  Trash2,
  Package,
  ChevronRight,
  Edit2,
  Power,
  Folder,
  Tag,
  Upload,
  Sparkles,
  Brain,
  RefreshCw,
  X,
  GitMerge,
  Loader2,
  MapPin,
} from 'lucide-react';

interface ProductListViewProps {
  products: Product[];
  categories: Category[];
  brands?: Brand[];
  storageSites?: StorageSite[];
  loading: boolean;
  onRefresh: () => void;
  onOpenCreate: () => void;
  onOpenImport?: () => void;
  onOpenExport?: () => void;
  onOpenDetail: (product: Product) => void;
  onOpenAdjust: (variantId: string) => void;
  onEditProduct?: (product: Product) => void;
  onDeleteProduct: (id: string, name: string) => void;
  onToggleProductStatus?: (product: Product) => void;
  onOpenBulkMerge?: (selectedProducts: Product[]) => void;
  onOpenDetector?: () => void;
  initialStockFilter?: string;
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const EXAMPLE_SEARCH_QUERIES = [
  { label: 'nambal tembok rembes', emoji: '💧' },
  { label: 'sambungan pipa belok', emoji: '🚰' },
  { label: 'cat besi anti karat', emoji: '🎨' },
  { label: 'perekat keramik lantai', emoji: '🧱' },
  { label: 'atap bening kanopi', emoji: '🏠' },
];

/**
 * Menghitung skor relevansi pencarian leksikal di sisi klien (fallback/debouncing)
 * Mengurutkan hasil dari yang paling relevan (exact match > prefix > contains > tokens)
 */
function computeClientRelevanceScore(p: Product, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 0;

  const sku = (p.sku || '').toLowerCase();
  const barcode = (p.barcode || '').toLowerCase();
  const name = (p.name || '').toLowerCase();
  const brand = (p.brand || '').toLowerCase();
  const category = (p.category_name || '').toLowerCase();

  let score = 0;

  // 1. Exact match (prioritas tertinggi)
  if (sku === q || barcode === q) score += 1000;
  else if (name === q) score += 800;
  else if (brand === q) score += 300;
  else if (category === q) score += 200;

  // 2. Prefix match (diawali teks kueri)
  if (sku.startsWith(q) || barcode.startsWith(q)) score += 500;
  if (name.startsWith(q)) score += 450;
  if (brand.startsWith(q)) score += 180;
  if (category.startsWith(q)) score += 120;

  // 3. Phrase match (mengandung frase kueri)
  if (name.includes(q)) score += 250;
  if (sku.includes(q) || barcode.includes(q)) score += 200;
  if (brand.includes(q)) score += 100;
  if (category.includes(q)) score += 70;

  // 4. Variant matching
  if (Array.isArray(p.variants)) {
    for (const v of p.variants) {
      const vSku = (v.sku || '').toLowerCase();
      const vBarcode = (v.barcode || '').toLowerCase();
      const vName = (v.variant_name || '').toLowerCase();

      if (vSku === q || vBarcode === q) score += 900;
      else if (vSku.startsWith(q) || vBarcode.startsWith(q)) score += 400;
      else if (vSku.includes(q) || vBarcode.includes(q)) score += 180;

      if (vName === q) score += 250;
      else if (vName.startsWith(q)) score += 150;
      else if (vName.includes(q)) score += 80;
    }
  }

  // 5. Multi-token match
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    let tokenMatches = 0;
    for (const token of tokens) {
      if (name.startsWith(token)) {
        score += 70;
        tokenMatches++;
      } else if (name.includes(token)) {
        score += 50;
        tokenMatches++;
      } else if (brand.includes(token)) {
        score += 35;
        tokenMatches++;
      } else if (category.includes(token)) {
        score += 25;
        tokenMatches++;
      }
    }
    if (tokenMatches === tokens.length) {
      score += 200; // Bonus jika semua kata kueri ditemukan
    }
  }

  return score;
}

const CATALOG_FILTER_STORAGE_KEY = 'sahabat_admin_catalog_filter_state';
const LEGACY_CATALOG_FILTER_STORAGE_KEY = 'bangunjaya_catalog_filter_state';

interface CatalogFilterState {
  search: string;
  searchMode: ProductSearchMode;
  selectedCategory: string;
  selectedBrand: string;
  selectedSiteId: string;
  stockFilter: string;
  saleFilter: 'all' | 'active' | 'inactive';
  currentPage: number;
  pageSize: number;
}

function getStoredFilterState(): Partial<CatalogFilterState> {
  try {
    const raw =
      sessionStorage.getItem(CATALOG_FILTER_STORAGE_KEY) ??
      sessionStorage.getItem(LEGACY_CATALOG_FILTER_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return {};
}

function storeFilterState(state: CatalogFilterState) {
  try {
    sessionStorage.setItem(CATALOG_FILTER_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export const ProductListView: React.FC<ProductListViewProps> = ({
  products,
  categories,
  brands = [],
  storageSites = [],
  loading,
  onRefresh,
  onOpenCreate,
  onOpenImport,
  onOpenExport,
  onOpenDetail,
  onOpenAdjust,
  onEditProduct,
  onDeleteProduct,
  onToggleProductStatus,
  onOpenBulkMerge,
  onOpenDetector,
  initialStockFilter = 'all',
  showToast,
}) => {
  const { can } = useAuth();
  const canCreate = can('products:create');
  const canImport = can('data:import') && canCreate;
  const canExport = can('data:export');
  const canUpdate = can('products:update');
  const canDelete = can('products:delete');
  const canAdjust = can('stock:adjust');
  const canManageAI = can('products:update') || can('products:create') || can('master:write');

  const [isExporting, setIsExporting] = useState(false);
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);

  const savedState = useMemo(() => getStoredFilterState(), []);

  const [search, setSearch] = useState<string>(savedState.search ?? '');
  const deferredSearch = useDeferredValue(search);
  const [searchMode, setSearchMode] = useState<ProductSearchMode>(savedState.searchMode ?? 'keyword');
  const [selectedCategory, setSelectedCategory] = useState<string>(savedState.selectedCategory ?? '');
  const [selectedBrand, setSelectedBrand] = useState<string>(savedState.selectedBrand ?? '');
  const [selectedSiteId, setSelectedSiteId] = useState<string>(savedState.selectedSiteId ?? '');
  const [stockFilter, setStockFilter] = useState<string>(
    initialStockFilter !== 'all' ? initialStockFilter : (savedState.stockFilter ?? initialStockFilter)
  );
  const [saleFilter, setSaleFilter] = useState<'all' | 'active' | 'inactive'>(
    savedState.saleFilter ?? 'active'
  );

  // Pagination states
  const [currentPage, setCurrentPage] = useState<number>(savedState.currentPage ?? 1);
  const [pageSize, setPageSize] = useState<number>(savedState.pageSize ?? 10);

  // Sinkronkan filter jika initialStockFilter berubah dari props (misal dari dashboard card)
  useEffect(() => {
    if (initialStockFilter && initialStockFilter !== 'all') {
      setStockFilter(initialStockFilter);
      setCurrentPage(1);
    }
  }, [initialStockFilter]);

  const activeSortedSites = useMemo(
    () => sortStorageSites(storageSites.filter((s) => s.is_active !== false)),
    [storageSites]
  );

  // Reset selectedSiteId if site no longer exists
  useEffect(() => {
    if (
      selectedSiteId &&
      activeSortedSites.length > 0 &&
      !activeSortedSites.some((s) => s.id === selectedSiteId)
    ) {
      setSelectedSiteId('');
    }
  }, [activeSortedSites, selectedSiteId]);

  // Simpan state filter ke sessionStorage agar tidak hilang saat navigasi
  useEffect(() => {
    storeFilterState({
      search,
      searchMode,
      selectedCategory,
      selectedBrand,
      selectedSiteId,
      stockFilter,
      saleFilter,
      currentPage,
      pageSize,
    });
  }, [search, searchMode, selectedCategory, selectedBrand, selectedSiteId, stockFilter, saleFilter, currentPage, pageSize]);

  // Server Hybrid Search State
  const [serverSearchResults, setServerSearchResults] = useState<Product[] | null>(null);
  const [isSearchingServer, setIsSearchingServer] = useState(false);
  const prevSearchModeRef = useRef<ProductSearchMode>(searchMode);
  const [embeddingStatus, setEmbeddingStatus] = useState<EmbeddingStatusResponse | null>(null);
  const [isReindexing, setIsReindexing] = useState(false);

  // Sinkronkan serverSearchResults dengan props products terbaru saat terjadi edit/delete produk
  useEffect(() => {
    if (serverSearchResults !== null) {
      const prodMap = new Map(products.map((p) => [p.id, p]));
      setServerSearchResults((prev) => {
        if (!prev) return null;
        return prev
          .filter((p) => prodMap.has(p.id))
          .map((p) => prodMap.get(p.id)!);
      });
    }
  }, [products]);

  // Load Embedding Status
  const fetchEmbeddingStatus = async () => {
    try {
      const res = await api.getEmbeddingStatus();
      setEmbeddingStatus(res);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    fetchEmbeddingStatus();
    const interval = setInterval(fetchEmbeddingStatus, 60 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  // Trigger Reindexing
  const handleReindex = async () => {
    if (isReindexing) return;
    setIsReindexing(true);
    try {
      const res = await api.reindexProductEmbeddings({ force: true });
      await fetchEmbeddingStatus();
      onRefresh();
      showToast?.(
        `Indeks AI berhasil disinkronkan: ${res.indexed} produk diindeks!`,
        'success'
      );
    } catch (err: any) {
      showToast?.(err.message || 'Gagal menyinkronkan indeks AI', 'error');
    } finally {
      setIsReindexing(false);
    }
  };

  // Debounced server search with AbortController (anti-race condition)
  useEffect(() => {
    const query = search.trim();
    const modeChanged = prevSearchModeRef.current !== searchMode;
    prevSearchModeRef.current = searchMode;

    if (!query) {
      setServerSearchResults(null);
      setIsSearchingServer(false);
      return;
    }

    setIsSearchingServer(true);
    const controller = new AbortController();
    // Jika pengguna hanya mengganti mode pencarian pada kueri yang sudah ada, jalankan langsung (0ms)
    const delayMs = modeChanged ? 0 : 300;

    const timer = setTimeout(async () => {
      try {
        const results = await api.getProducts(
          { search: query, mode: searchMode },
          { signal: controller.signal }
        );
        if (!controller.signal.aborted) {
          setServerSearchResults(results);
        }
      } catch (err: any) {
        if (err.name !== 'AbortError' && !controller.signal.aborted) {
          console.error('Hybrid search error:', err);
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsSearchingServer(false);
        }
      }
    }, delayMs);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [search, searchMode]);

  // Produk yang cocok dengan pencarian (server/lokal), status penjualan, dan filter kondisi stok
  const searchMatchedProducts = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    const baseList = serverSearchResults !== null ? serverSearchResults : products;

    const filtered = baseList.filter((p) => {
      let matchSearch = true;
      if (serverSearchResults === null && query) {
        matchSearch =
          p.name.toLowerCase().includes(query) ||
          p.sku.toLowerCase().includes(query) ||
          (p.brand && p.brand.toLowerCase().includes(query)) ||
          (p.category_name && p.category_name.toLowerCase().includes(query)) ||
          (p.material && p.material.toLowerCase().includes(query)) ||
          (p.specifications && p.specifications.toLowerCase().includes(query)) ||
          (p.description && p.description.toLowerCase().includes(query)) ||
          p.variants?.some(
            (v) =>
              v.variant_name.toLowerCase().includes(query) ||
              v.sku.toLowerCase().includes(query)
          );
      }

      const siteMetrics = getProductStockMetricsForSite(p, selectedSiteId || undefined, storageSites);
      let matchStock = true;
      if (stockFilter === 'low') {
        matchStock = siteMetrics.isLow;
      } else if (stockFilter === 'out') {
        matchStock = siteMetrics.isOut;
      } else if (stockFilter === 'normal') {
        matchStock = !siteMetrics.isLow && !siteMetrics.isOut;
      } else if (stockFilter === 'unverified') {
        matchStock = hasUnverifiedStock(p, selectedSiteId || undefined);
      }

      let matchSale = true;
      if (saleFilter === 'active') {
        matchSale = p.is_active !== false;
      } else if (saleFilter === 'inactive') {
        matchSale = p.is_active === false;
      }

      return matchSearch && matchStock && matchSale;
    });

    // Jika pencarian lokal (sebelum server merespons), urutkan dari yang paling relevan
    if (serverSearchResults === null && query) {
      return [...filtered].sort((a, b) => {
        const scoreA = computeClientRelevanceScore(a, query);
        const scoreB = computeClientRelevanceScore(b, query);
        if (scoreB !== scoreA) {
          return scoreB - scoreA;
        }
        return a.name.localeCompare(b.name);
      });
    }

    return filtered;
  }, [products, serverSearchResults, deferredSearch, stockFilter, saleFilter, selectedSiteId, storageSites]);

  const stockConditionCounts = useMemo(() => {
    let low = 0;
    let out = 0;
    let normal = 0;
    let unverified = 0;
    for (const p of products) {
      const m = getProductStockMetricsForSite(p, selectedSiteId || undefined, storageSites);
      if (m.isOut) out++;
      else if (m.isLow) low++;
      else normal++;
      if (hasUnverifiedStock(p, selectedSiteId || undefined)) unverified++;
    }
    return { total: products.length, low, out, normal, unverified };
  }, [products, selectedSiteId, storageSites]);

  // Searchable options Kategori: DIBATASI HANYA dari produk yang sedang tampil / cocok
  const categoryOptions = useMemo<SearchableOption[]>(() => {
    // Jika sedang memilih merek tertentu, opsi kategori hanya menampilkan kategori produk merek tersebut
    const candidates = selectedBrand
      ? searchMatchedProducts.filter((p) => p.brand && p.brand.toLowerCase() === selectedBrand.toLowerCase())
      : searchMatchedProducts;

    const catCountMap = new Map<string, { name: string; count: number }>();
    for (const p of candidates) {
      if (p.category_id) {
        const existing = catCountMap.get(p.category_id);
        const name = p.category_name || categories.find((c) => c.id === p.category_id)?.name || 'Kategori';
        if (existing) {
          existing.count += 1;
        } else {
          catCountMap.set(p.category_id, { name, count: 1 });
        }
      }
    }

    const options: SearchableOption[] = [];
    for (const [id, data] of catCountMap.entries()) {
      options.push({
        value: id,
        label: data.name,
        subtitle: `${data.count} produk`,
      });
    }

    return options.sort((a, b) => a.label.localeCompare(b.label));
  }, [searchMatchedProducts, selectedBrand, categories]);

  // Searchable options Merek: DIBATASI HANYA dari produk yang sedang tampil / cocok
  const brandOptions = useMemo<SearchableOption[]>(() => {
    // Jika sedang memilih kategori tertentu, opsi merek hanya menampilkan merek yang ada di kategori tersebut
    const candidates = selectedCategory
      ? searchMatchedProducts.filter((p) => p.category_id === selectedCategory)
      : searchMatchedProducts;

    const brandCountMap = new Map<string, { name: string; count: number }>();
    for (const p of candidates) {
      if (p.brand && p.brand.trim()) {
        const key = p.brand.toLowerCase();
        const existing = brandCountMap.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          brandCountMap.set(key, { name: p.brand, count: 1 });
        }
      }
    }

    const options: SearchableOption[] = [];
    for (const [, data] of brandCountMap.entries()) {
      options.push({
        value: data.name,
        label: data.name,
        subtitle: `${data.count} produk`,
      });
    }

    return options.sort((a, b) => a.label.localeCompare(b.label));
  }, [searchMatchedProducts, selectedCategory]);

  // Otomatis reset kategori terpilih jika tidak ada lagi pada produk yang cocok
  useEffect(() => {
    if (selectedCategory && !categoryOptions.some((opt) => opt.value === selectedCategory)) {
      setSelectedCategory('');
    }
  }, [categoryOptions, selectedCategory]);

  // Otomatis reset merek terpilih jika tidak ada lagi pada produk yang cocok
  useEffect(() => {
    if (selectedBrand && !brandOptions.some((opt) => opt.value.toLowerCase() === selectedBrand.toLowerCase())) {
      setSelectedBrand('');
    }
  }, [brandOptions, selectedBrand]);

  // Reset ke halaman 1 saat filter atau pencarian diubah (kecuali saat initial mount restore)
  const isInitialFilterRender = useRef(true);
  useEffect(() => {
    if (isInitialFilterRender.current) {
      isInitialFilterRender.current = false;
      return;
    }
    setCurrentPage(1);
  }, [deferredSearch, searchMode, selectedCategory, selectedBrand, selectedSiteId, stockFilter, saleFilter]);

  // Filter produk akhir untuk tabel (setelah filter kategori dan merek diaplikasikan)
  const filteredProducts = useMemo(() => {
    return searchMatchedProducts.filter((p) => {
      const matchCategory =
        !selectedCategory || p.category_id === selectedCategory;

      const matchBrand =
        !selectedBrand || (p.brand && p.brand.toLowerCase() === selectedBrand.toLowerCase());

      return matchCategory && matchBrand;
    });
  }, [searchMatchedProducts, selectedCategory, selectedBrand]);

  // Paginated slice
  const paginatedProducts = useMemo(() => {
    return filteredProducts.slice(
      (currentPage - 1) * pageSize,
      currentPage * pageSize
    );
  }, [filteredProducts, currentPage, pageSize]);

  const handleExportProducts = async (format: 'xlsx' | 'csv' = 'xlsx') => {
    setIsExporting(true);
    try {
      await api.downloadEntityExport('products', format);
    } catch (err: any) {
      console.error('Export products failed:', err);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Header & Action */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Katalog Data Produk & Varian
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Kelola barang bahan bangunan, varian ukuran/warna, dan multi-satuan harga
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {canManageAI && (
            <div
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs ${
                embeddingStatus?.needs_reindex
                  ? 'border-amber-300 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300'
                  : 'border-violet-200 dark:border-violet-900/50 bg-violet-50/70 dark:bg-violet-950/30 text-violet-700 dark:text-violet-300'
              }`}
              title={
                embeddingStatus?.needs_reindex
                  ? 'Format indeks AI telah diperbarui. Klik ikon refresh untuk menyinkronkan ulang seluruh produk.'
                  : embeddingStatus?.reranker_enabled
                    ? `Bi-Encoder: ${embeddingStatus.model_name} | Cross-Encoder Reranker: ${embeddingStatus.reranker_status} (${embeddingStatus.reranker_model})`
                    : `Bi-Encoder Lokal: ${embeddingStatus?.model_name || 'multilingual-e5-small'}`
              }
            >
              <Brain
                className={`w-3.5 h-3.5 ${
                  embeddingStatus?.needs_reindex
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-violet-600 dark:text-violet-400'
                }`}
              />
              <span className="font-semibold text-[11px]">
                {embeddingStatus?.status === 'downloading'
                  ? 'Mengunduh AI...'
                  : embeddingStatus?.needs_reindex
                    ? `AI Perlu Re-Index (${embeddingStatus?.indexed_products ?? products.length}/${embeddingStatus?.total_products ?? products.length})`
                    : `AI Lokal: Siap (${embeddingStatus?.indexed_products ?? products.length}/${embeddingStatus?.total_products ?? products.length})${
                        embeddingStatus?.reranker_enabled && embeddingStatus?.reranker_status === 'ready'
                          ? ' + Reranker'
                          : ''
                      }`}
              </span>
              <button
                type="button"
                onClick={handleReindex}
                disabled={isReindexing}
                className={`relative ml-1 p-1 rounded-md transition-colors ${
                  embeddingStatus?.needs_reindex
                    ? 'hover:bg-amber-200/80 dark:hover:bg-amber-900/60'
                    : 'hover:bg-violet-200 dark:hover:bg-violet-900/60'
                }`}
                title="Sinkronkan Indeks Vektor AI Produk"
              >
                {embeddingStatus?.needs_reindex && !isReindexing && (
                  <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                )}
                <RefreshCw
                  className={`w-3 h-3 ${
                    embeddingStatus?.needs_reindex
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-violet-600 dark:text-violet-400'
                  } ${isReindexing ? 'animate-spin' : ''}`}
                />
              </button>
            </div>
          )}

          {canUpdate && onOpenDetector && (
            <button
              type="button"
              onClick={onOpenDetector}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-violet-200 dark:border-violet-900/60 bg-violet-50/70 hover:bg-violet-100 dark:bg-violet-950/40 dark:hover:bg-violet-900/60 text-violet-700 dark:text-violet-300 shadow-sm transition-colors"
              title="Pindai otomatis produk terpisah yang kemungkinan adalah varian untuk digabungkan massal"
            >
              <Sparkles className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
              <span>Deteksi Produk Mirip</span>
            </button>
          )}

          {canExport && (
            <button
              onClick={() => handleExportProducts('xlsx')}
              disabled={isExporting}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/60 shadow-sm transition-colors disabled:opacity-50"
              title="Unduh data katalog lengkap dalam format Excel yang siap di-import ulang"
            >
              <Download className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{isExporting ? 'Mengekspor...' : 'Export Excel'}</span>
            </button>
          )}
          {canImport && onOpenImport && (
            <button
              type="button"
              onClick={onOpenImport}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/60 shadow-sm transition-colors"
              title="Import Produk, Varian & Multi-Satuan dari Excel/CSV"
            >
              <Upload className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
              <span>Import</span>
            </button>
          )}
          {canCreate && (
            <button
              onClick={onOpenCreate}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-md shadow-amber-600/20 transition-all"
            >
              <Plus className="w-4 h-4" />
              <span>Tambah Produk</span>
            </button>
          )}
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        {/* Search Mode Pills */}
        <div className="flex items-center justify-between gap-2 flex-wrap border-b border-slate-100 dark:border-slate-800/80 pb-2.5">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400 font-semibold text-[11px] mr-1">Mode Pencarian:</span>
            <button
              type="button"
              onClick={() => setSearchMode('hybrid')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                searchMode === 'hybrid'
                  ? 'bg-violet-600 text-white shadow-sm shadow-violet-500/30'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
              <span>Pintar (Hybrid AI)</span>
            </button>
            <button
              type="button"
              onClick={() => setSearchMode('keyword')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all ${
                searchMode === 'keyword'
                  ? 'bg-slate-800 text-white dark:bg-white dark:text-slate-900 shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Search className="w-3.5 h-3.5 text-slate-400" />
              <span>Kata Kunci Eksak</span>
            </button>
            <button
              type="button"
              onClick={() => setSearchMode('semantic')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all ${
                searchMode === 'semantic'
                  ? 'bg-blue-600 text-white shadow-sm shadow-blue-500/30'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Brain className="w-3.5 h-3.5 text-cyan-300" />
              <span>Makna AI</span>
            </button>
          </div>

          {isSearchingServer && (
            <div
              className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-all ${
                searchMode === 'hybrid'
                  ? 'bg-violet-50 dark:bg-violet-950/50 border-violet-200 dark:border-violet-800/70 text-violet-700 dark:text-violet-300'
                  : searchMode === 'semantic'
                    ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-200 dark:border-blue-800/70 text-blue-700 dark:text-blue-300'
                    : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800/70 text-amber-700 dark:text-amber-300'
              }`}
              role="status"
              aria-live="polite"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>
                {searchMode === 'hybrid'
                  ? 'Mencari dengan Hybrid AI...'
                  : searchMode === 'semantic'
                    ? 'Menganalisis makna AI...'
                    : 'Mencari kata kunci...'}
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          {/* Search Input */}
          <div className="sm:col-span-4 relative">
            {isSearchingServer ? (
              <Loader2
                className={`w-4 h-4 absolute left-3.5 top-2.5 animate-spin ${
                  searchMode === 'hybrid'
                    ? 'text-violet-500'
                    : searchMode === 'semantic'
                      ? 'text-blue-500'
                      : 'text-amber-500'
                }`}
              />
            ) : (
              <Search className="w-4 h-4 absolute left-3.5 top-2.5 text-slate-400" />
            )}
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari keluhan, makna, merek, nama, atau SKU..."
              aria-busy={isSearchingServer}
              className={`w-full pl-9 pr-9 py-2 rounded-xl border bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none transition-all ${
                isSearchingServer
                  ? searchMode === 'hybrid'
                    ? 'border-violet-400 dark:border-violet-500 ring-2 ring-violet-500/20'
                    : searchMode === 'semantic'
                      ? 'border-blue-400 dark:border-blue-500 ring-2 ring-blue-500/20'
                      : 'border-amber-400 dark:border-amber-500 ring-2 ring-amber-500/20'
                  : 'border-slate-300 dark:border-slate-700 focus:ring-2 focus:ring-amber-500'
              }`}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-3 top-2.5 p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                title="Hapus kata kunci"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Category Filter */}
          <div className="sm:col-span-3">
            <SearchableSelect
              value={selectedCategory}
              onChange={(val) => setSelectedCategory(val)}
              options={categoryOptions}
              placeholder={categoryOptions.length > 0 ? `Semua Kategori (${categoryOptions.length})` : 'Semua Kategori'}
              searchPlaceholder="Cari kategori..."
              allowClear={true}
              clearLabel="Semua Kategori"
              size="sm"
              icon={Folder}
              className="w-full"
            />
          </div>

          {/* Brand Filter (Merek) */}
          <div className="sm:col-span-2">
            <SearchableSelect
              value={selectedBrand}
              onChange={(val) => setSelectedBrand(val)}
              options={brandOptions}
              placeholder={brandOptions.length > 0 ? `Semua Merek (${brandOptions.length})` : 'Semua Merek'}
              searchPlaceholder="Cari merek..."
              allowClear={true}
              clearLabel="Semua Merek"
              size="sm"
              icon={Tag}
              className="w-full"
            />
          </div>

          {/* Location Filter (Titik Lokasi) */}
          <div className="sm:col-span-3 relative">
            <MapPin className="w-3.5 h-3.5 text-amber-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              value={selectedSiteId}
              onChange={(e) => setSelectedSiteId(e.target.value)}
              aria-label="Filter Lokasi Penyimpanan"
              className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              <option value="">Semua Lokasi (Total)</option>
              {activeSortedSites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name} ({site.site_type === 'MAIN_STORE' ? 'Toko' : 'Gudang'})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Quick Example Chips for Semantic Search */}
        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
          <span className="text-[11px] text-slate-400 font-medium">Contoh kueri:</span>
          {EXAMPLE_SEARCH_QUERIES.map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => setSearch(q.label)}
              className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-slate-100 hover:bg-violet-100 hover:text-violet-700 dark:bg-slate-800 dark:hover:bg-violet-950/60 dark:hover:text-violet-300 text-slate-600 dark:text-slate-300 transition-colors border border-transparent hover:border-violet-300 dark:hover:border-violet-800"
            >
              <span>{q.emoji}</span>
              <span>{q.label}</span>
            </button>
          ))}
        </div>

        {/* Quick status pills for Sale Status & Stock */}
        <div className="space-y-2 pt-2.5 border-t border-slate-100 dark:border-slate-800 text-xs">
          {/* Sale Status (Tingkat Produk) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-400 font-semibold text-[11px] mr-1">Status Penjualan:</span>
              <button
                type="button"
                onClick={() => setSaleFilter('active')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors flex items-center gap-1 ${
                  saleFilter === 'active'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block animate-pulse"></span>
                <span>Masih Dijual ({products.filter((p) => p.is_active !== false).length})</span>
              </button>
              <button
                type="button"
                onClick={() => setSaleFilter('all')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                  saleFilter === 'all'
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                Semua Status ({products.length})
              </button>
              <button
                type="button"
                onClick={() => setSaleFilter('inactive')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors flex items-center gap-1 ${
                  saleFilter === 'inactive'
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-rose-500 inline-block"></span>
                <span>Sudah Tidak Dijual ({products.filter((p) => p.is_active === false).length})</span>
              </button>
            </div>

            {(search || selectedCategory || selectedBrand || selectedSiteId || stockFilter !== 'all' || saleFilter !== 'active') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setSelectedCategory('');
                  setSelectedBrand('');
                  setSelectedSiteId('');
                  setStockFilter('all');
                  setSaleFilter('active');
                  setServerSearchResults(null);
                  setCurrentPage(1);
                  try {
                    sessionStorage.removeItem(CATALOG_FILTER_STORAGE_KEY);
                  } catch {
                    // ignore
                  }
                }}
                className="text-[11px] text-amber-600 dark:text-amber-400 hover:underline font-semibold"
              >
                Reset Semua Filter
              </button>
            )}
          </div>

          {/* Stock Condition */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-dashed border-slate-100 dark:border-slate-800/60">
            <span className="text-slate-400 font-semibold text-[11px] mr-1">
              Kondisi Stok{selectedSiteId ? ` (${activeSortedSites.find((s) => s.id === selectedSiteId)?.name || 'Lokasi'})` : ''}:
            </span>
            <button
              type="button"
              onClick={() => setStockFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                stockFilter === 'all'
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              Semua ({stockConditionCounts.total})
            </button>
            <button
              type="button"
              onClick={() => setStockFilter('low')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors flex items-center gap-1 ${
                stockFilter === 'low'
                  ? 'bg-amber-500 text-white shadow-sm'
                  : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20'
              }`}
            >
              <AlertTriangle className="w-3 h-3" />
              <span>Stok Kritis ({stockConditionCounts.low})</span>
            </button>
            <button
              type="button"
              onClick={() => setStockFilter('out')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors flex items-center gap-1 ${
                stockFilter === 'out'
                  ? 'bg-rose-600 text-white shadow-sm'
                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500 inline-block"></span>
              <span>Stok Habis ({stockConditionCounts.out})</span>
            </button>
            <button
              type="button"
              onClick={() => setStockFilter('normal')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors flex items-center gap-1 ${
                stockFilter === 'normal'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20'
              }`}
            >
              <ShieldCheck className="w-3 h-3" />
              <span>Stok Aman ({stockConditionCounts.normal})</span>
            </button>
            <button
              type="button"
              onClick={() => setStockFilter('unverified')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors flex items-center gap-1 ${
                stockFilter === 'unverified'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20 hover:bg-amber-500/20'
              }`}
            >
              <AlertTriangle className="w-3 h-3" />
              <span>Belum Opname ({stockConditionCounts.unverified})</span>
            </button>
          </div>
        </div>
      </div>

      {/* Products Table / Cards */}
      {loading ? (
        <div className="py-16 text-center text-slate-400 text-sm">
          <div className="w-8 h-8 border-4 border-amber-500 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          Memuat daftar produk...
        </div>
      ) : isSearchingServer && filteredProducts.length === 0 ? (
        <div
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden"
          role="status"
          aria-live="polite"
        >
          {/* Indeterminate Sliding Progress Bar */}
          <div className="relative h-1 w-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`absolute inset-y-0 left-0 w-2/5 rounded-full animate-search-progress ${
                searchMode === 'hybrid'
                  ? 'bg-gradient-to-r from-violet-500 via-fuchsia-500 to-amber-400'
                  : searchMode === 'semantic'
                    ? 'bg-gradient-to-r from-blue-500 via-cyan-400 to-blue-600'
                    : 'bg-gradient-to-r from-amber-500 via-orange-400 to-amber-500'
              }`}
            />
          </div>

          {/* Banner Status Pencarian Aktif */}
          <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-center gap-3 bg-slate-50/70 dark:bg-slate-800/30">
            <div
              className={`p-2 rounded-xl ${
                searchMode === 'hybrid'
                  ? 'bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-400'
                  : searchMode === 'semantic'
                    ? 'bg-blue-100 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400'
                    : 'bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400'
              }`}
            >
              <Loader2 className="w-4 h-4 animate-spin" />
            </div>
            <div className="text-left">
              <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {searchMode === 'hybrid'
                  ? 'Sedang memproses pencarian Pintar (Hybrid AI)...'
                  : searchMode === 'semantic'
                    ? 'Sedang menganalisis makna kueri dengan AI...'
                    : 'Sedang mencari produk yang cocok...'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Meminta hasil paling relevan dari server untuk{' '}
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  &ldquo;{search.trim()}&rdquo;
                </span>
              </p>
            </div>
          </div>

          {/* Animated Skeleton Rows */}
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {[0, 1, 2, 3, 4].map((idx) => (
              <div
                key={idx}
                className="px-5 py-4 flex items-center justify-between gap-4 animate-pulse"
                style={{ animationDelay: `${idx * 90}ms` }}
              >
                <div className="space-y-2 flex-1 min-w-0">
                  <div className="h-3.5 bg-slate-200 dark:bg-slate-800 rounded-md w-2/5" />
                  <div className="flex items-center gap-2">
                    <div className="h-2.5 bg-slate-100 dark:bg-slate-800/80 rounded w-20" />
                    <div className="h-2.5 bg-slate-100 dark:bg-slate-800/80 rounded w-28" />
                  </div>
                </div>
                <div className="hidden sm:block space-y-1.5 w-32">
                  <div className="h-3 bg-slate-200 dark:bg-slate-800 rounded w-24" />
                  <div className="h-2.5 bg-slate-100 dark:bg-slate-800/80 rounded w-16" />
                </div>
                <div className="hidden md:block h-5 bg-slate-200 dark:bg-slate-800 rounded-full w-20" />
                <div className="h-4 bg-slate-200 dark:bg-slate-800 rounded w-24" />
              </div>
            ))}
          </div>
        </div>
      ) : filteredProducts.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-12 text-center space-y-3">
          <Package className="w-12 h-12 text-slate-300 dark:text-slate-600 mx-auto" />
          <h3 className="font-bold text-slate-800 dark:text-slate-200">
            Tidak ada produk yang cocok
          </h3>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            Coba ubah kata kunci pencarian, kategori, merek, atau filter stok.
          </p>
          <div className="flex items-center justify-center gap-2 pt-1">
            {(search || selectedCategory || selectedBrand || selectedSiteId || stockFilter !== 'all' || saleFilter !== 'active') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setSelectedCategory('');
                  setSelectedBrand('');
                  setSelectedSiteId('');
                  setStockFilter('all');
                  setSaleFilter('active');
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
              >
                Reset Filter
              </button>
            )}
            {canCreate && (
              <button
                onClick={onOpenCreate}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-amber-600 text-white hover:bg-amber-700"
              >
                <Plus className="w-4 h-4" /> Tambah Produk Baru
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden relative">
          {/* Top Indeterminate Progress Bar + Live Updating Strip saat pencarian sedang diproses */}
          {isSearchingServer && (
            <>
              <div className="relative h-1 w-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`absolute inset-y-0 left-0 w-2/5 rounded-full animate-search-progress ${
                    searchMode === 'hybrid'
                      ? 'bg-gradient-to-r from-violet-500 via-fuchsia-500 to-amber-400'
                      : searchMode === 'semantic'
                        ? 'bg-gradient-to-r from-blue-500 via-cyan-400 to-blue-600'
                        : 'bg-gradient-to-r from-amber-500 via-orange-400 to-amber-500'
                  }`}
                />
              </div>
              <div
                className={`px-4 py-2 border-b text-xs flex items-center justify-between gap-2 ${
                  searchMode === 'hybrid'
                    ? 'bg-violet-50/80 dark:bg-violet-950/30 border-violet-100 dark:border-violet-900/50 text-violet-700 dark:text-violet-300'
                    : searchMode === 'semantic'
                      ? 'bg-blue-50/80 dark:bg-blue-950/30 border-blue-100 dark:border-blue-900/50 text-blue-700 dark:text-blue-300'
                      : 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-100 dark:border-amber-900/50 text-amber-800 dark:text-amber-300'
                }`}
                role="status"
                aria-live="polite"
              >
                <div className="flex items-center gap-2 font-semibold">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>
                    {searchMode === 'hybrid'
                      ? `Memperbarui hasil pencarian Hybrid AI untuk "${search.trim()}"...`
                      : searchMode === 'semantic'
                        ? `Menganalisis makna AI untuk "${search.trim()}"...`
                        : `Memperbarui hasil pencarian untuk "${search.trim()}"...`}
                  </span>
                </div>
                <span className="text-[10px] opacity-75 hidden sm:inline">Memproses di server</span>
              </div>
            </>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
                <tr>
                  {canUpdate && onOpenBulkMerge && (
                    <th className="py-3 px-3 w-10 text-center">
                      <input
                        type="checkbox"
                        checked={
                          paginatedProducts.length > 0 &&
                          paginatedProducts.every((p) => selectedProductIds.includes(p.id))
                        }
                        onChange={() => {
                          const allPageSelected = paginatedProducts.every((p) =>
                            selectedProductIds.includes(p.id)
                          );
                          if (allPageSelected) {
                            const pageIds = new Set(paginatedProducts.map((p) => p.id));
                            setSelectedProductIds((prev) => prev.filter((id) => !pageIds.has(id)));
                          } else {
                            const newSet = new Set(selectedProductIds);
                            paginatedProducts.forEach((p) => newSet.add(p.id));
                            setSelectedProductIds(Array.from(newSet));
                          }
                        }}
                        className="rounded border-slate-300 dark:border-slate-700 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                        title="Pilih semua produk di halaman ini"
                      />
                    </th>
                  )}
                  <th className="py-3 px-4">Nama Produk & SKU</th>
                  <th className="py-3 px-4">Kategori & Brand</th>
                  <th className="py-3 px-4">Varian & Satuan</th>
                  <th className="py-3 px-4">
                    {selectedSiteId
                      ? `Stok (${activeSortedSites.find((s) => s.id === selectedSiteId)?.name || 'Lokasi'})`
                      : 'Total & Rincian Stok'}
                  </th>
                  <th className="py-3 px-4">Harga Acuan</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody
                className={`divide-y divide-slate-100 dark:divide-slate-800 transition-opacity duration-200 ${
                  isSearchingServer ? 'opacity-45 pointer-events-none select-none' : 'opacity-100'
                }`}
              >
                {paginatedProducts.map((product) => {
                  const firstVariant = product.variants?.[0];
                  const primaryUnit = firstVariant?.units?.find((u) => u.is_base_unit) || firstVariant?.units?.[0];
                  const siteMetrics = getProductStockMetricsForSite(
                    product,
                    selectedSiteId || undefined,
                    storageSites
                  );
                  const isLow = siteMetrics.isLow;
                  const isOut = siteMetrics.isOut;
                  const isUnverified = hasUnverifiedStock(product, selectedSiteId || undefined);
                  const reservedStock = siteMetrics.reserved;
                  const availableStock = siteMetrics.available;
                  const storeWarning = checkStoreLowWithWarehouseBackup(
                    siteMetrics.breakdown,
                    siteMetrics.minAlert
                  );

                  return (
                    <tr
                      key={product.id}
                      className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors ${
                        selectedProductIds.includes(product.id)
                          ? 'bg-indigo-50/50 dark:bg-indigo-950/20'
                          : product.is_active === false
                          ? 'bg-rose-500/[0.02] dark:bg-rose-950/[0.05]'
                          : ''
                      }`}
                    >
                      {canUpdate && onOpenBulkMerge && (
                        <td className="py-3.5 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={selectedProductIds.includes(product.id)}
                            onChange={() => {
                              setSelectedProductIds((prev) =>
                                prev.includes(product.id)
                                  ? prev.filter((id) => id !== product.id)
                                  : [...prev, product.id]
                              );
                            }}
                            className="rounded border-slate-300 dark:border-slate-700 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                          />
                        </td>
                      )}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2 flex-wrap mb-1">
                          <button
                            type="button"
                            onClick={() => onOpenDetail(product)}
                            className="font-bold text-slate-900 dark:text-white text-sm hover:text-amber-600 dark:hover:text-amber-400 transition-colors text-left flex items-center gap-1.5 group/name"
                            title="Klik untuk melihat detail & varian produk ini"
                          >
                            <span>{product.name}</span>
                            <ChevronRight className="w-3.5 h-3.5 opacity-0 group-hover/name:opacity-100 transition-opacity text-amber-500 shrink-0" />
                          </button>

                          {product.is_active === false ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-600 bg-rose-500/10 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/40 px-2 py-0.5 rounded-full">
                              <span className="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
                              Sudah Tidak Dijual
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 bg-emerald-500/10 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/40 px-2 py-0.5 rounded-full">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                              Masih Dijual
                            </span>
                          )}
                          {isUnverified && (
                            <span
                              className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-500/15 border border-amber-400/50 px-2 py-0.5 rounded-full"
                              title="Ada varian pada lokasi ini yang belum diverifikasi opname"
                            >
                              <AlertTriangle className="w-2.5 h-2.5" />
                              Belum Opname
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 mt-0.5">
                          <span className="font-mono text-[10px] text-slate-500 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                            {product.sku}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            UUID: {product.id.slice(0, 8)}...
                          </span>
                        </div>

                        {/* Match Badges & AI Score */}
                        {product.match_type && (
                          <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                            {product.match_type === 'exact' ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-100 dark:bg-emerald-950/70 dark:text-emerald-300 px-2 py-0.5 rounded-full border border-emerald-300 dark:border-emerald-800">
                                🎯 Cocok Eksak (SKU/Nama)
                              </span>
                            ) : product.match_type === 'hybrid' ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-purple-700 bg-purple-100 dark:bg-purple-950/70 dark:text-purple-300 px-2 py-0.5 rounded-full border border-purple-300 dark:border-purple-800">
                                <Sparkles className="w-3 h-3 text-purple-600 dark:text-purple-400" />
                                Cocok Pintar ({Math.round((product.similarity_score || 0.9) * 100)}%)
                              </span>
                            ) : product.match_type === 'semantic' ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300 px-2 py-0.5 rounded-full border border-blue-300 dark:border-blue-800">
                                <Brain className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                                Cocok Makna AI ({Math.round((product.similarity_score || 0.85) * 100)}%)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-700 bg-slate-100 dark:bg-slate-800 dark:text-slate-300 px-2 py-0.5 rounded-full border border-slate-300 dark:border-slate-700">
                                🔤 Kata Kunci
                              </span>
                            )}
                          </div>
                        )}

                        {/* Specs & Material Snippet Preview when searching */}
                        {Boolean(search.trim()) && (product.material || product.specifications || product.description) && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 line-clamp-1 italic max-w-md">
                            {product.material ? `Bahan: ${product.material}. ` : ''}
                            {product.specifications || product.description}
                          </p>
                        )}
                      </td>

                      <td className="py-3.5 px-4">
                        <span className="inline-block px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {product.category_name || 'Umum'}
                        </span>
                        {product.brand && (
                          <span className="block text-[11px] text-slate-400 mt-1">
                            Merk: {product.brand}
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1.5">
                          <Layers className="w-3.5 h-3.5 text-amber-500" />
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {product.variant_count || 1} Varian
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {primaryUnit?.unit_name ? `Satuan: ${primaryUnit.unit_name}` : ''}
                        </div>
                        {(() => {
                          const inactiveVars = product.variants?.filter((v) => v.is_active === false).length || 0;
                          if (inactiveVars > 0) {
                            return (
                              <div className="inline-flex items-center gap-1 mt-1 text-[10px] font-medium text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 px-1.5 py-0.5 rounded">
                                {inactiveVars} varian tidak dijual
                              </div>
                            );
                          }
                          return null;
                        })()}
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-extrabold text-slate-900 dark:text-white">
                            {formatStock(siteMetrics.current)}
                          </span>

                          {isOut ? (
                            <span className="text-[10px] font-bold text-rose-600 bg-rose-500/10 px-2 py-0.5 rounded-full">
                              Habis
                            </span>
                          ) : isLow ? (
                            <span className="text-[10px] font-bold text-amber-600 bg-amber-500/15 px-2 py-0.5 rounded-full flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3" /> Kritis
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold text-emerald-600 bg-emerald-500/10 px-2 py-0.5 rounded-full flex items-center gap-1">
                              <ShieldCheck className="w-3 h-3" /> Aman
                            </span>
                          )}
                        </div>
                        {siteMetrics.breakdown.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1 mt-1">
                            {siteMetrics.breakdown.map((entry) => (
                              <span
                                key={entry.site_id}
                                className={`inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                                  selectedSiteId === entry.site_id
                                    ? 'bg-amber-500/15 border-amber-400 text-amber-800 dark:text-amber-300 font-bold'
                                    : entry.site_type === 'MAIN_STORE'
                                      ? 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                                      : 'bg-indigo-50/70 dark:bg-indigo-950/30 border-indigo-200/70 dark:border-indigo-900/50 text-indigo-700 dark:text-indigo-300'
                                }`}
                              >
                                <span className="font-sans font-semibold">{entry.site_name}:</span>
                                <span className="font-bold">{formatStock(entry.current_stock)}</span>
                              </span>
                            ))}
                            {selectedSiteId && (
                              <span className="text-[10px] font-mono text-slate-400 ml-0.5">
                                (Total: {formatStock(product.total_stock)})
                              </span>
                            )}
                          </div>
                        )}
                        {storeWarning.hasStoreLowWarning && (
                          <div className="mt-1">
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-500/15 px-2 py-0.5 rounded-md border border-amber-300/70 dark:border-amber-800">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              Rak {storeWarning.mainStoreName} menipis • Cadangan Gudang: {formatStock(storeWarning.warehouseAvailable)}
                            </span>
                          </div>
                        )}
                        {reservedStock > 0 && (
                          <div className="mt-1">
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-100/80 dark:bg-amber-950/60 px-2 py-0.5 rounded-md border border-amber-300 dark:border-amber-800">
                              Diamankan: {formatStock(reservedStock)} | Siap Jual: {formatStock(availableStock)}
                            </span>
                          </div>
                        )}
                        <span className="text-[10px] text-slate-400 block mt-0.5">
                          Min alert: {formatStock(product.min_stock_alert)}
                        </span>
                      </td>

                      <td className="py-3.5 px-4">
                        {primaryUnit ? (
                          <div>
                            <span className="font-bold text-slate-900 dark:text-white">
                              {formatRupiah(primaryUnit.sell_price)}
                            </span>
                            <span className="text-[10px] text-slate-400 block">
                              /{primaryUnit.unit_name}
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-400">-</span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {canUpdate && onToggleProductStatus && (
                            <button
                              type="button"
                              onClick={() => onToggleProductStatus(product)}
                              className={`p-1.5 rounded-lg transition-colors ${
                                product.is_active !== false
                                  ? 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                                  : 'text-rose-500 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                              }`}
                              title={
                                product.is_active !== false
                                  ? 'Status: Masih Dijual (Klik untuk hentikan penjualan)'
                                  : 'Status: Sudah Tidak Dijual (Klik untuk aktifkan kembali)'
                              }
                            >
                              <Power className="w-4 h-4" />
                            </button>
                          )}

                          <button
                            onClick={() => onOpenDetail(product)}
                            className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                            title="Lihat Detail Produk & Varian"
                          >
                            <Eye className="w-4 h-4" />
                          </button>

                          {canUpdate && onEditProduct && (
                            <button
                              onClick={() => onEditProduct(product)}
                              className="p-1.5 rounded-lg text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                              title="Edit Produk"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                          )}

                          {canAdjust && (
                            <button
                              onClick={() => onOpenAdjust(firstVariant?.id || '')}
                              className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-500 text-white hover:bg-amber-600 shadow-sm"
                              title="Penyesuaian Stok Cepat"
                            >
                              <SlidersHorizontal className="w-3 h-3" />
                              <span>Adjust</span>
                            </button>
                          )}

                          {canDelete && (
                            <button
                              onClick={() => onDeleteProduct(product.id, product.name)}
                              className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                              title="Hapus Produk"
                            >
                              <Trash2 className="w-4 h-4" />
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

          {/* Pagination for Products List */}
          <Pagination
            currentPage={currentPage}
            totalItems={filteredProducts.length}
            pageSize={pageSize}
            onPageChange={(page) => setCurrentPage(page)}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setCurrentPage(1);
            }}
            pageSizeOptions={[5, 10, 20, 50]}
          />
        </div>
      )}

      {/* Floating Action Bar for Selected Products */}
      {selectedProductIds.length > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-slate-900/95 text-white px-5 py-3 rounded-2xl shadow-2xl border border-slate-700/80 backdrop-blur-md flex items-center gap-4 animate-in slide-in-from-bottom-5 duration-200">
          <div className="flex items-center gap-2 text-xs font-bold">
            <span className="w-6 h-6 rounded-lg bg-indigo-600 flex items-center justify-center text-white text-xs font-mono">
              {selectedProductIds.length}
            </span>
            <span>Produk Dipilih</span>
          </div>

          <div className="h-4 w-px bg-slate-700" />

          {filteredProducts.length > paginatedProducts.length && (
            <button
              type="button"
              onClick={() => {
                const allFilteredIds = filteredProducts.map((p) => p.id);
                setSelectedProductIds(allFilteredIds);
              }}
              className="text-xs text-indigo-300 hover:text-indigo-200 underline font-medium"
            >
              Pilih Seluruh {filteredProducts.length} Produk Hasil Filter
            </button>
          )}

          <div className="flex items-center gap-2">
            {canUpdate && onOpenBulkMerge && (
              <button
                type="button"
                onClick={() => {
                  const selected = products.filter((p) => selectedProductIds.includes(p.id));
                  onOpenBulkMerge(selected);
                }}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-md shadow-indigo-600/30 transition-all"
              >
                <GitMerge className="w-4 h-4" />
                <span>Gabung Jadi Varian</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSelectedProductIds([])}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              title="Batalkan Pilihan"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

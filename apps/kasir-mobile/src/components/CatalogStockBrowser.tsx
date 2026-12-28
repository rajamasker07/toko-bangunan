import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { roundQty } from '@sahabat/shared/decimal';
import { formatQty, formatRupiah } from '@sahabat/shared/format';
import { getBaseUnit } from '@sahabat/shared/unit-conversion';
import { useAuth } from '../context/AuthContext';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { kasirApi } from '../services/apiClient';
import type {
  CatalogProduct,
  CatalogVariant,
  CatalogVariantUnit,
  StorageSite,
} from '../types';
import { buildVariantSiteStockRows, sortStorageSites, summarizeTotalAvailableStock } from '../utils/siteStock';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import { UnitCalculatorModal } from './UnitCalculatorModal';
import { VariantPickerModal } from './VariantPickerModal';

type SearchMode = 'hybrid' | 'keyword';

interface CatalogStockBrowserProps {
  sites: StorageSite[];
  canAddToOrder?: boolean;
  onAddLine?: (params: {
    product: CatalogProduct;
    variant: CatalogVariant;
    unit?: CatalogVariantUnit;
    qtyUnit?: number;
    fulfillmentSiteId?: string;
  }) => void;
  showSiteFilterBar?: boolean;
  showPhysicalDetail?: boolean;
  addButtonLabelPrefix?: string;
}

export const CatalogStockBrowser: React.FC<CatalogStockBrowserProps> = ({
  sites,
  canAddToOrder = false,
  onAddLine,
  showSiteFilterBar = false,
  showPhysicalDetail = false,
  addButtonLabelPrefix = '+ Ambil di',
}) => {
  const { can } = useAuth();
  const [searchInput, setSearchInput] = useState('');
  const [searchMode, setSearchMode] = useState<SearchMode>('hybrid');
  const debouncedSearch = useDebouncedValue(searchInput, 300);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanStatusMsg, setScanStatusMsg] = useState('');
  const [siteFilterId, setSiteFilterId] = useState<string>('ALL');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [selectedVariantByProduct, setSelectedVariantByProduct] = useState<Record<string, string>>(
    {}
  );
  const [calculatorTarget, setCalculatorTarget] = useState<{
    product: CatalogProduct;
    variant: CatalogVariant;
  } | null>(null);
  const [variantPickerProduct, setVariantPickerProduct] = useState<CatalogProduct | null>(null);

  const sortedSites = useMemo(
    () => sortStorageSites(sites.filter((s) => s.is_active !== false)),
    [sites]
  );

  const {
    data: products = [],
    isLoading: loadingProducts,
    isFetching: fetchingProducts,
    refetch: refetchProducts,
  } = useQuery({
    queryKey: ['products', debouncedSearch, searchMode],
    queryFn: () =>
      kasirApi.getProducts({
        search: debouncedSearch.trim() || undefined,
        mode: searchMode,
        saleStatus: 'active',
        limit: 40,
      }),
    enabled: can('products:read'),
  });

  const filteredProducts = useMemo(() => {
    if (!onlyAvailable && siteFilterId === 'ALL') return products;
    return products.filter((p) => {
      const variants = p.variants || [];
      const activeVariant =
        variants.find((v) => v.id === selectedVariantByProduct[p.id]) || variants[0];
      if (!activeVariant) return false;
      const rows = buildVariantSiteStockRows(activeVariant, sortedSites);
      if (siteFilterId !== 'ALL') {
        const targetRow = rows.find((r) => r.site_id === siteFilterId);
        if (!targetRow) return false;
        return onlyAvailable
          ? !targetRow.is_stock_verified || targetRow.available_stock > 0
          : true;
      }
      return rows.some((r) => !r.is_stock_verified || r.available_stock > 0);
    });
  }, [products, onlyAvailable, siteFilterId, selectedVariantByProduct, sortedSites]);

  const handleBarcodeScanned = useCallback(async (code: string) => {
    setScannerOpen(false);
    setScanStatusMsg(`Mencari barcode "${code}"...`);
    try {
      const res = await kasirApi.getProductByBarcode(code);
      setSearchInput(res.product.name);
      if (res.matched_variant_id && res.matched_variant) {
        setSelectedVariantByProduct((prev) => ({
          ...prev,
          [res.product.id]: res.matched_variant_id!,
        }));
        setCalculatorTarget({ product: res.product, variant: res.matched_variant });
        setScanStatusMsg(
          `Ditemukan: ${res.product.name} — ${res.matched_variant.variant_name}`
        );
      } else {
        setScanStatusMsg(`Ditemukan produk: ${res.product.name}. Pilih varian yang sesuai.`);
      }
    } catch (err: any) {
      setSearchInput(code);
      setScanStatusMsg(
        err?.message || `Barcode "${code}" tidak ditemukan, dialihkan ke pencarian.`
      );
    }
  }, []);

  const renderProductCard = ({ item }: { item: CatalogProduct }) => {
    const variants = item.variants || [];
    const activeVariant =
      variants.find((v) => v.id === selectedVariantByProduct[item.id]) || variants[0];
    if (!activeVariant) return null;

    const units = activeVariant.units || [];
    const baseUnit = getBaseUnit(units) || units[0];
    const baseUnitName = baseUnit?.unit_name || 'Unit';
    const allSiteRows = buildVariantSiteStockRows(activeVariant, sortedSites);
    const { totalAvailable, hasUnverified: hasUnverifiedSite } =
      summarizeTotalAvailableStock(allSiteRows);
    const isTotalOut = !hasUnverifiedSite && totalAvailable <= 0;
    const siteRows =
      siteFilterId === 'ALL'
        ? allSiteRows
        : allSiteRows.filter((sr) => sr.site_id === siteFilterId);
    const hasMultiVariants = variants.length > 1 || item.has_variants;

    return (
      <View style={styles.productCard}>
        <View style={styles.productHeader}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Text style={styles.productTitle}>{item.name}</Text>
              {hasUnverifiedSite ? (
                <View style={styles.unverifiedBadge}>
                  <Text style={styles.unverifiedBadgeText}>⚠️ Belum Opname</Text>
                </View>
              ) : null}
            </View>
            <Text style={styles.productMeta}>
              {item.category_name || 'Umum'}
              {item.brand ? ` • ${item.brand}` : ''} • SKU: {activeVariant.sku || item.sku}
              {activeVariant.barcode || item.barcode
                ? ` • Barcode: ${activeVariant.barcode || item.barcode}`
                : ''}
            </Text>
          </View>
          <Pressable
            onPress={() => setCalculatorTarget({ product: item, variant: activeVariant })}
            style={styles.calcBtn}
          >
            <Ionicons name="calculator-outline" size={15} color="#0f172a" />
            <Text style={styles.calcBtnText}>Kalkulator Satuan</Text>
          </Pressable>
        </View>

        {hasMultiVariants ? (
          <Pressable
            onPress={() => setVariantPickerProduct(item)}
            style={styles.variantTriggerBtn}
          >
            <Ionicons name="color-filter-outline" size={16} color="#0f172a" />
            <Text style={styles.variantTriggerText} numberOfLines={1}>
              Varian ({variants.length}): {activeVariant.variant_name}
            </Text>
            <Ionicons name="chevron-down" size={16} color="#475569" />
          </Pressable>
        ) : null}

        {showPhysicalDetail ? (
          <View style={styles.siteStockGrid}>
            {siteRows.map((sr) => {
              const isMain = sr.site_type === 'MAIN_STORE';
              const isUnverified = !sr.is_stock_verified;
              const outOfStock = !isUnverified && sr.available_stock <= 0;
              const totalHeld = roundQty(sr.reserved_stock + sr.soft_hold_stock);

              return (
                <View
                  key={sr.site_id}
                  style={[
                    styles.siteStockCard,
                    isMain ? styles.siteStockStore : styles.siteStockWarehouse,
                    outOfStock && styles.siteStockEmpty,
                  ]}
                >
                  <View style={styles.siteStockHeader}>
                    <Text style={styles.siteStockName} numberOfLines={1}>
                      {sr.site_name}
                    </Text>
                    <View
                      style={[
                        styles.siteTypeBadge,
                        isMain ? styles.siteTypeStoreBadge : styles.siteTypeWarehouseBadge,
                      ]}
                    >
                      <Text style={styles.siteTypeText}>
                        {isMain ? 'Toko Utama' : 'Gudang'}
                      </Text>
                    </View>
                  </View>

                  {isUnverified ? (
                    <View style={styles.unverifiedBadge}>
                      <Text style={styles.unverifiedBadgeText}>Belum Opname</Text>
                    </View>
                  ) : null}

                  <Text
                    style={[
                      styles.siteStockValue,
                      outOfStock && styles.siteStockValueEmpty,
                      isUnverified && styles.siteStockValueUnverified,
                    ]}
                  >
                    Bebas Jual: {formatQty(sr.available_stock)} {baseUnitName}
                  </Text>

                  <Text style={styles.sitePhysicalCaption}>
                    Fisik: {formatQty(sr.current_stock)} • Titip TTP: {formatQty(sr.reserved_stock)} • Hold P: {formatQty(sr.soft_hold_stock)}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : (
          <View style={styles.freeStockRow}>
            <Ionicons
              name="cube-outline"
              size={15}
              color={isTotalOut ? '#b91c1c' : hasUnverifiedSite ? '#b45309' : '#047857'}
            />
            <Text
              style={[
                styles.freeStockText,
                isTotalOut && styles.siteStockValueEmpty,
                hasUnverifiedSite && styles.siteStockValueUnverified,
              ]}
            >
              Sisa Stok Bebas: {formatQty(totalAvailable)} {baseUnitName}
            </Text>
          </View>
        )}

        {/* Harga Jual & Grosir (Tanpa HPP) */}
        <View style={styles.priceStrip}>
          {units.map((u) => (
            <View key={u.id} style={styles.priceTag}>
              <Text style={styles.priceTagMain}>
                {formatRupiah(u.sell_price)} / {u.unit_name}
              </Text>
              {u.wholesale_price != null && Number(u.wholesale_price) > 0 ? (
                <Text style={styles.priceTagWholesale}>
                  Grosir: {formatRupiah(u.wholesale_price)}
                </Text>
              ) : null}
            </View>
          ))}
        </View>

        {onAddLine ? (
          <Pressable
            disabled={!canAddToOrder}
            onPress={() => {
              if (variants.length > 1) {
                setVariantPickerProduct(item);
                return;
              }
              onAddLine({
                product: item,
                variant: activeVariant,
                unit: baseUnit,
                qtyUnit: 1,
              });
            }}
            style={[
              styles.quickAddBtn,
              !canAddToOrder && styles.quickAddBtnDisabled,
            ]}
          >
            <Ionicons
              name={variants.length > 1 ? 'color-filter-outline' : 'add-circle-outline'}
              size={18}
              color={!canAddToOrder ? '#94a3b8' : '#ffffff'}
            />
            <Text
              style={[
                styles.quickAddText,
                !canAddToOrder && styles.quickAddTextDisabled,
              ]}
            >
              {variants.length > 1
                ? 'Pilih Varian & Tambah'
                : `${addButtonLabelPrefix} ke Nota (Otomatis)`}
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.searchHeader}>
        <View style={styles.searchBarRow}>
          <View style={styles.searchInputWrap}>
            <Ionicons name="search" size={18} color="#64748b" />
            <TextInput
              value={searchInput}
              onChangeText={(t) => {
                setSearchInput(t);
                setScanStatusMsg('');
              }}
              placeholder="Cari semen, pipa, keramik, cat, ukuran, atau SKU..."
              placeholderTextColor="#94a3b8"
              style={styles.searchInput}
            />
            {searchInput ? (
              <Pressable onPress={() => setSearchInput('')}>
                <Ionicons name="close-circle" size={18} color="#94a3b8" />
              </Pressable>
            ) : null}
          </View>

          <Pressable onPress={() => setScannerOpen(true)} style={styles.scanBtn}>
            <Ionicons name="barcode-outline" size={18} color="#ffffff" />
            <Text style={styles.scanBtnText}>Scan</Text>
          </Pressable>

          <Pressable onPress={() => refetchProducts()} style={styles.refreshBtn}>
            <Ionicons name="refresh" size={18} color="#0f172a" />
          </Pressable>
        </View>

        <View style={styles.searchMetaRow}>
          <View style={styles.modeToggleGroup}>
            <Pressable
              onPress={() => setSearchMode('hybrid')}
              style={[styles.modePill, searchMode === 'hybrid' && styles.modePillActive]}
            >
              <Ionicons
                name="sparkles-outline"
                size={13}
                color={searchMode === 'hybrid' ? '#ffffff' : '#475569'}
              />
              <Text
                style={[styles.modePillText, searchMode === 'hybrid' && styles.modePillTextActive]}
              >
                AI Hybrid
              </Text>
            </Pressable>

            <Pressable
              onPress={() => setSearchMode('keyword')}
              style={[styles.modePill, searchMode === 'keyword' && styles.modePillActive]}
            >
              <Text
                style={[styles.modePillText, searchMode === 'keyword' && styles.modePillTextActive]}
              >
                Kata Kunci
              </Text>
            </Pressable>
          </View>

          <Text style={styles.resultCountText}>
            {fetchingProducts ? 'Memuat stok...' : `${filteredProducts.length} produk`}
          </Text>
        </View>

        {showSiteFilterBar ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.siteFilterRow}
          >
            <Pressable
              onPress={() => setSiteFilterId('ALL')}
              style={[styles.siteFilterPill, siteFilterId === 'ALL' && styles.siteFilterPillActive]}
            >
              <Text
                style={[
                  styles.siteFilterText,
                  siteFilterId === 'ALL' && styles.siteFilterTextActive,
                ]}
              >
                Semua Lokasi
              </Text>
            </Pressable>

            {sortedSites.map((s) => {
              const active = siteFilterId === s.id;
              return (
                <Pressable
                  key={s.id}
                  onPress={() => setSiteFilterId(s.id)}
                  style={[styles.siteFilterPill, active && styles.siteFilterPillActive]}
                >
                  <Text style={[styles.siteFilterText, active && styles.siteFilterTextActive]}>
                    {s.name}
                  </Text>
                </Pressable>
              );
            })}

            <Pressable
              onPress={() => setOnlyAvailable((v) => !v)}
              style={[styles.siteFilterPill, onlyAvailable && styles.onlyAvailActive]}
            >
              <Text style={[styles.siteFilterText, onlyAvailable && { color: '#ffffff' }]}>
                Hanya Stok &gt; 0
              </Text>
            </Pressable>
          </ScrollView>
        ) : null}

        {scanStatusMsg ? (
          <View style={styles.scanBanner}>
            <Ionicons name="qr-code-outline" size={14} color="#1d4ed8" />
            <Text style={styles.scanBannerText}>{scanStatusMsg}</Text>
          </View>
        ) : null}
      </View>

      {loadingProducts ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color="#d97706" />
        </View>
      ) : (
        <FlatList
          data={filteredProducts}
          keyExtractor={(item) => item.id}
          renderItem={renderProductCard}
          contentContainerStyle={styles.productListContent}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="cube-outline" size={36} color="#94a3b8" />
              <Text style={styles.emptyTitle}>Produk tidak ditemukan</Text>
              <Text style={styles.emptySub}>
                Coba ubah kata kunci pencarian AI Hybrid atau pindai barcode kemasan.
              </Text>
            </View>
          }
        />
      )}

      <BarcodeScannerModal
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScanned={handleBarcodeScanned}
      />

      <UnitCalculatorModal
        visible={Boolean(calculatorTarget)}
        product={calculatorTarget?.product || null}
        variant={calculatorTarget?.variant || null}
        sites={sortedSites}
        onClose={() => setCalculatorTarget(null)}
        onAddToCart={canAddToOrder ? onAddLine : undefined}
      />

      <VariantPickerModal
        visible={Boolean(variantPickerProduct)}
        product={variantPickerProduct}
        sites={sortedSites}
        selectedVariantId={
          variantPickerProduct ? selectedVariantByProduct[variantPickerProduct.id] : undefined
        }
        canAddToOrder={canAddToOrder}
        onClose={() => setVariantPickerProduct(null)}
        onSelectVariant={(variant) => {
          if (!variantPickerProduct) return;
          setSelectedVariantByProduct((prev) => ({
            ...prev,
            [variantPickerProduct.id]: variant.id,
          }));
        }}
        onAddToCart={canAddToOrder && onAddLine ? onAddLine : undefined}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  searchHeader: {
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
    gap: 8,
  },
  searchBarRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 44,
  },
  searchInput: { flex: 1, fontSize: 14, color: '#0f172a' },
  scanBtn: {
    height: 44,
    paddingHorizontal: 13,
    borderRadius: 10,
    backgroundColor: '#0f172a',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  scanBtnText: { color: '#ffffff', fontWeight: '700', fontSize: 13 },
  refreshBtn: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modeToggleGroup: { flexDirection: 'row', gap: 6 },
  modePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#e2e8f0',
  },
  modePillActive: { backgroundColor: '#2563eb' },
  modePillText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  modePillTextActive: { color: '#ffffff' },
  resultCountText: { fontSize: 12, color: '#64748b', fontWeight: '600' },
  siteFilterRow: { flexDirection: 'row', gap: 6, paddingTop: 2 },
  siteFilterPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#e2e8f0',
  },
  siteFilterPillActive: { backgroundColor: '#0f172a' },
  onlyAvailActive: { backgroundColor: '#047857' },
  siteFilterText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  siteFilterTextActive: { color: '#ffffff' },
  scanBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#eff6ff',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  scanBannerText: { fontSize: 12, color: '#1d4ed8', fontWeight: '600', flex: 1 },
  productListContent: { padding: 12, gap: 10 },
  productCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 12,
    gap: 10,
  },
  productHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  productTitle: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  productMeta: { fontSize: 12, color: '#64748b', marginTop: 2 },
  calcBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#fef3c7',
    borderWidth: 1,
    borderColor: '#f59e0b',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  calcBtnText: { fontSize: 12, fontWeight: '700', color: '#92400e' },
  variantPillsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  variantPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  variantPillSelected: { backgroundColor: '#0f172a', borderColor: '#0f172a' },
  variantPillText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  variantPillTextSelected: { color: '#ffffff' },
  siteStockGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  siteStockCard: {
    flexGrow: 1,
    minWidth: 165,
    borderRadius: 10,
    borderWidth: 1,
    padding: 9,
    gap: 5,
  },
  siteStockStore: { backgroundColor: '#ecfdf5', borderColor: '#86efac' },
  siteStockWarehouse: { backgroundColor: '#fffbeb', borderColor: '#fde68a' },
  siteStockEmpty: { backgroundColor: '#f8fafc', borderColor: '#e2e8f0', opacity: 0.75 },
  siteStockHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  siteStockName: { fontSize: 13, fontWeight: '800', color: '#0f172a', flex: 1 },
  siteTypeBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  siteTypeStoreBadge: { backgroundColor: '#bbf7d0' },
  siteTypeWarehouseBadge: { backgroundColor: '#fef3c7' },
  siteTypeText: { fontSize: 10, fontWeight: '800', color: '#0f172a' },
  siteStockValue: { fontSize: 14, fontWeight: '800', color: '#047857' },
  siteStockValueEmpty: { color: '#b91c1c' },
  siteStockValueUnverified: { color: '#b45309' },
  unverifiedBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#fef3c7',
    borderColor: '#f59e0b',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginBottom: 2,
  },
  unverifiedBadgeText: { fontSize: 10, fontWeight: '800', color: '#92400e' },
  siteHeldCaption: { fontSize: 11, color: '#64748b' },
  sitePhysicalCaption: { fontSize: 11, color: '#475569', fontWeight: '600' },
  variantTriggerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    minHeight: 40,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  variantTriggerText: { flex: 1, fontSize: 13, fontWeight: '700', color: '#0f172a' },
  freeStockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  freeStockText: { fontSize: 13, fontWeight: '800', color: '#047857' },
  quickAddBtn: {
    marginTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#d97706',
    borderRadius: 10,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  quickAddBtnDisabled: { backgroundColor: '#e2e8f0' },
  quickAddText: { fontSize: 13, fontWeight: '800', color: '#ffffff' },
  quickAddTextDisabled: { color: '#94a3b8' },
  priceStrip: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  priceTag: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  priceTagMain: { fontSize: 12, fontWeight: '700', color: '#0f172a' },
  priceTagWholesale: { fontSize: 11, color: '#047857', fontWeight: '600' },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: '#334155', textAlign: 'center' },
  emptySub: { fontSize: 13, color: '#64748b', textAlign: 'center', lineHeight: 19 },
});

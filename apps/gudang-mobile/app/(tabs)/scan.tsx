import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { useDebouncedValue } from '../../src/hooks/useDebouncedValue';
import { isNetworkOfflineError, mobileApi } from '../../src/services/apiClient';
import { catalogRepository } from '../../src/offline/catalogRepository';
import { parseWarehouseDeepLink } from '../../src/utils/deepLink';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { flattenCategoryTree, type CatalogSegment } from '../../src/utils/unitConversion';
import { formatQty } from '../../src/utils/decimal';
import { WarehouseBarcodeScanner, type ScannedCodeResult } from '../../src/components/scanner/WarehouseBarcodeScanner';
import { CatalogFilterModal } from '../../src/components/catalog/CatalogFilterModal';
import { ProductSearchCard } from '../../src/components/catalog/ProductSearchCard';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type { BarcodeLookupPayload, ProductListFilters, ProductSearchMode } from '../../src/types';

const SEGMENT_TABS: Array<{
  key: CatalogSegment;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
}> = [
  { key: 'all', label: 'Semua', icon: 'apps-outline' },
  { key: 'bulk', label: 'Curah / Non-Barcode', icon: 'layers-outline' },
  { key: 'out', label: 'Varian Habis', icon: 'alert-circle-outline' },
  { key: 'low', label: 'Menipis', icon: 'trending-down-outline' },
];

export default function OmniSearchAndScanScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string; openScanner?: string }>();
  const { colors } = useAppTheme();
  const { activeSiteId, activeSite, openSitePicker } = useActiveSite();
  const { isOffline, mirrorStats } = useOfflineSync();
  const [usingLocalMirror, setUsingLocalMirror] = useState(false);

  useWarehouseKeepAwake('gudang-scan-screen', true);

  const [searchInput, setSearchInput] = useState('');
  const [searchMode, setSearchMode] = useState<ProductSearchMode>('hybrid');
  const [segment, setSegment] = useState<CatalogSegment>('all');
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [selectedBrand, setSelectedBrand] = useState('');

  const [scannerOpen, setScannerOpen] = useState(false);
  const [filterModalOpen, setFilterModalOpen] = useState(false);
  const [barcodeLoading, setBarcodeLoading] = useState(false);
  const [scanBanner, setScanBanner] = useState<{
    kind: 'error' | 'info';
    text: string;
    fallbackQuery?: string;
  } | null>(null);
  const [ambiguousResult, setAmbiguousResult] = useState<BarcodeLookupPayload | null>(null);

  const debouncedSearch = useDebouncedValue(searchInput, 350);

  // Sinkronisasi shortcut 1-tap dari Beranda (tab=bulk|out|low atau openScanner)
  useEffect(() => {
    const rawTab = typeof params.tab === 'string' ? params.tab : '';
    if (rawTab === 'all' || rawTab === 'bulk' || rawTab === 'out' || rawTab === 'low') {
      setSegment(rawTab);
      setScanBanner(null);
    }
  }, [params.tab]);

  useEffect(() => {
    if (params.openScanner) {
      setScannerOpen(true);
    }
  }, [params.openScanner]);

  // Master Kategori (Tree) & Merek (cache lama + fallback cermin lokal saat offline)
  const { data: categories = [] } = useQuery({
    queryKey: ['categories-tree'],
    queryFn: async () => {
      if (isOffline) return catalogRepository.getCachedCategories();
      try {
        return await mobileApi.getCategoriesTree();
      } catch (err) {
        if (isNetworkOfflineError(err)) {
          return catalogRepository.getCachedCategories();
        }
        throw err;
      }
    },
    staleTime: 5 * 60_000,
  });

  const { data: brands = [] } = useQuery({
    queryKey: ['brands-list'],
    queryFn: async () => {
      if (isOffline) return catalogRepository.getCachedBrands();
      try {
        return await mobileApi.getBrands();
      } catch (err) {
        if (isNetworkOfflineError(err)) {
          return catalogRepository.getCachedBrands();
        }
        throw err;
      }
    },
    staleTime: 5 * 60_000,
  });

  const flatCategories = useMemo(() => flattenCategoryTree(categories), [categories]);
  const selectedCategoryName = useMemo(
    () => flatCategories.find((c) => c.id === selectedCategoryId)?.name || '',
    [flatCategories, selectedCategoryId]
  );

  // Bangun filter query untuk GET /api/v1/products
  const queryFilters = useMemo<ProductListFilters>(() => {
    const filters: ProductListFilters = {
      saleStatus: 'active',
      limit: 60,
    };

    const q = debouncedSearch.trim();
    if (q) {
      filters.search = q;
      filters.mode = searchMode;
    }
    if (selectedCategoryId) {
      filters.categoryId = selectedCategoryId;
    }
    if (selectedBrand) {
      filters.brand = selectedBrand;
    }
    if (segment === 'bulk') {
      filters.hasBarcode = false;
    } else if (segment === 'out') {
      filters.stockStatus = 'out';
    } else if (segment === 'low') {
      filters.stockStatus = 'low';
    }

    return filters;
  }, [debouncedSearch, searchMode, selectedCategoryId, selectedBrand, segment]);

  const {
    data: products = [],
    isLoading,
    isFetching,
    error: productsError,
    refetch,
  } = useQuery({
    queryKey: ['catalog-products', queryFilters, isOffline ? 'offline' : 'online'],
    queryFn: async () => {
      if (isOffline) {
        setUsingLocalMirror(true);
        return catalogRepository.searchLocalProducts(queryFilters);
      }
      try {
        const res = await mobileApi.getProducts(queryFilters);
        setUsingLocalMirror(false);
        return res;
      } catch (err) {
        if (isNetworkOfflineError(err)) {
          setUsingLocalMirror(true);
          return catalogRepository.searchLocalProducts(queryFilters);
        }
        throw err;
      }
    },
  });

  const handleInstantCodeLookup = useCallback(
    async (rawCode: string) => {
      const trimmed = rawCode.trim();
      if (!trimmed) return;

      setScanBanner(null);
      setAmbiguousResult(null);

      // 1. Cek apakah tautan QR internal (`udsahabat://v/:id`, `bangunjaya://v/:id`, atau `TTP-...`)
      const parsedLink = parseWarehouseDeepLink(trimmed);
      if (parsedLink) {
        await triggerFieldFeedback('success');
        router.push(parsedLink.route as any);
        return;
      }

      // 2. Lookup barcode kemasan: online -> server API (fallback ke cermin lokal bila jaringan putus),
      //    offline -> langsung query indeks barcode/SKU cermin SQLite lokal!
      setBarcodeLoading(true);
      try {
        let res: BarcodeLookupPayload | null = null;
        if (isOffline) {
          res = await catalogRepository.lookupBarcodeLocal(trimmed);
          if (!res) {
            throw new Error(
              `Barcode "${trimmed}" tidak ditemukan di cermin lokal (${mirrorStats.variantCount} varian tersimpan).`
            );
          }
        } else {
          try {
            res = await mobileApi.getProductByBarcode(trimmed);
          } catch (netErr: any) {
            if (isNetworkOfflineError(netErr)) {
              res = await catalogRepository.lookupBarcodeLocal(trimmed);
              if (!res) {
                throw new Error(
                  `Server tidak terjangkau & barcode "${trimmed}" tidak ditemukan di cermin lokal.`
                );
              }
            } else {
              throw netErr;
            }
          }
        }

        await triggerFieldFeedback('success');

        if (!res.is_ambiguous && res.matched_variant_id) {
          router.push(`/v/${encodeURIComponent(res.matched_variant_id)}` as any);
          return;
        }
        setAmbiguousResult(res);
      } catch (err: any) {
        if (!isOffline && err?.status === 404 && /^[A-Za-z0-9][A-Za-z0-9_-]{1,59}$/.test(trimmed)) {
          try {
            const loc = await mobileApi.getWarehouseLocationById(trimmed.toUpperCase());
            if (loc?.id) {
              await triggerFieldFeedback('success');
              router.push(`/locations/${encodeURIComponent(loc.code)}` as any);
              return;
            }
          } catch {
            // lanjutkan ke pesan barcode tidak ditemukan
          }
        }
        await triggerFieldFeedback('error');
        setScanBanner({
          kind: 'error',
          text:
            err?.message ||
            `Barcode atau kode lokasi "${trimmed}" tidak ditemukan. Coba cari dengan Omni-Search.`,
          fallbackQuery: trimmed,
        });
      } finally {
        setBarcodeLoading(false);
      }
    },
    [router, isOffline, mirrorStats.variantCount]
  );

  const handleCameraScanned = useCallback(
    (result: ScannedCodeResult) => {
      setScannerOpen(false);
      handleInstantCodeLookup(result.data);
    },
    [handleInstantCodeLookup]
  );

  const handleSearchSubmit = useCallback(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) return;

    // Jika input adalah deep link QR, tiket TTP-..., atau barcode angka murni >= 8 digit -> lookup instan
    const parsedLink = parseWarehouseDeepLink(trimmed);
    if (parsedLink || /^\d{8,18}$/.test(trimmed)) {
      handleInstantCodeLookup(trimmed);
    }
  }, [searchInput, handleInstantCodeLookup]);

  const activeFilterCount = (selectedCategoryId ? 1 : 0) + (selectedBrand ? 1 : 0);

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      {/* Sticky Top Search & Scan Header */}
      <View
        style={[
          styles.stickyHeader,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
            borderBottomWidth: colors.borderWidth,
          },
        ]}
      >
        {/* Row 1: Omni-Search Input + 1-Tap Camera Scan Button */}
        <View style={styles.searchRow}>
          <View
            style={[
              styles.searchInputWrap,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="search" size={19} color={colors.textMuted} />
            <TextInput
              value={searchInput}
              onChangeText={(text) => {
                setSearchInput(text);
                if (scanBanner) setScanBanner(null);
              }}
              onSubmitEditing={handleSearchSubmit}
              returnKeyType="search"
              autoCorrect={false}
              placeholder='Cari "cat anti bocor", SKU, atau barcode...'
              placeholderTextColor={colors.textMuted}
              style={[styles.searchInput, { color: colors.text }]}
            />
            {searchInput ? (
              <Pressable
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setSearchInput('');
                  setScanBanner(null);
                }}
                hitSlop={10}
              >
                <Ionicons name="close-circle" size={19} color={colors.textMuted} />
              </Pressable>
            ) : null}
          </View>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setScannerOpen(true);
            }}
            style={({ pressed }) => [
              styles.cameraBtn,
              {
                backgroundColor: colors.primary,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
            accessibilityLabel="Buka kamera pemindai barcode dan QR"
          >
            <Ionicons name="scan-outline" size={24} color={colors.primaryText} />
          </Pressable>
        </View>

        {/* Row 2: Quick Segment Tabs (<= 2 tap untuk Curah & Varian Habis) */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.segmentsRow}
        >
          {SEGMENT_TABS.map((tab) => {
            const active = segment === tab.key;
            const activeBg =
              tab.key === 'out'
                ? colors.danger
                : tab.key === 'low'
                  ? colors.warning
                  : colors.primary;
            const activeTextColor =
              tab.key === 'out' || tab.key === 'low' ? '#ffffff' : colors.primaryText;

            return (
              <Pressable
                key={tab.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setSegment(tab.key);
                }}
                style={[
                  styles.segmentChip,
                  {
                    backgroundColor: active ? activeBg : colors.surfaceAlt,
                    borderColor: active ? activeBg : colors.borderStrong,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Ionicons
                  name={tab.icon}
                  size={15}
                  color={active ? activeTextColor : colors.textSecondary}
                />
                <Text
                  style={[
                    styles.segmentText,
                    { color: active ? activeTextColor : colors.text },
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Row 3: AI Hybrid Mode Switch + Filter Kategori/Merek Button */}
        <View style={styles.controlsRow}>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setSearchMode((prev) => (prev === 'hybrid' ? 'keyword' : 'hybrid'));
            }}
            style={[
              styles.miniControl,
              {
                backgroundColor: searchMode === 'hybrid' ? colors.infoSoft : colors.surfaceAlt,
                borderColor: searchMode === 'hybrid' ? colors.infoBorder : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons
              name={searchMode === 'hybrid' ? 'sparkles' : 'text-outline'}
              size={14}
              color={searchMode === 'hybrid' ? colors.info : colors.textSecondary}
            />
            <Text
              style={[
                styles.miniControlText,
                { color: searchMode === 'hybrid' ? colors.info : colors.text },
              ]}
            >
              {searchMode === 'hybrid' ? 'AI Hybrid Aktif' : 'Mode Kata Kunci'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setFilterModalOpen(true);
            }}
            style={[
              styles.miniControl,
              {
                backgroundColor: activeFilterCount > 0 ? colors.primarySoft : colors.surfaceAlt,
                borderColor: activeFilterCount > 0 ? colors.primaryBorder : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons
              name="options-outline"
              size={15}
              color={activeFilterCount > 0 ? colors.primary : colors.textSecondary}
            />
            <Text
              style={[
                styles.miniControlText,
                { color: activeFilterCount > 0 ? colors.primary : colors.text },
              ]}
            >
              Kategori & Merek{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </Text>
          </Pressable>
        </View>

        {/* Offline Local Mirror Indicator */}
        {usingLocalMirror || isOffline ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: RADII.md,
              backgroundColor: colors.infoSoft,
              borderColor: colors.infoBorder,
              borderWidth: colors.borderWidth,
            }}
          >
            <Ionicons name="server-outline" size={14} color={colors.info} />
            <Text style={{ fontSize: 12, fontWeight: '700', color: colors.info, flex: 1 }}>
              Menampilkan cermin katalog lokal ({mirrorStats.productCount} produk •{' '}
              {mirrorStats.variantCount} varian)
            </Text>
          </View>
        ) : null}

        {/* Active Removable Filter Chips */}
        {activeFilterCount > 0 ? (
          <View style={styles.activeChipsRow}>
            {selectedCategoryId ? (
              <Pressable
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setSelectedCategoryId('');
                }}
                style={[styles.activeChip, { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}
              >
                <Text style={[styles.activeChipText, { color: colors.primary }]} numberOfLines={1}>
                  Kategori: {selectedCategoryName || 'Terpilih'}
                </Text>
                <Ionicons name="close" size={14} color={colors.primary} />
              </Pressable>
            ) : null}

            {selectedBrand ? (
              <Pressable
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setSelectedBrand('');
                }}
                style={[styles.activeChip, { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}
              >
                <Text style={[styles.activeChipText, { color: colors.primary }]} numberOfLines={1}>
                  Merek: {selectedBrand}
                </Text>
                <Ionicons name="close" size={14} color={colors.primary} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      {/* Instant Barcode Lookup Progress / Error Banner */}
      {barcodeLoading ? (
        <View style={[styles.statusStrip, { backgroundColor: colors.infoSoft, borderBottomColor: colors.infoBorder }]}>
          <ActivityIndicator size="small" color={colors.info} />
          <Text style={[styles.statusStripText, { color: colors.info }]}>
            Mencocokkan barcode/QR ke server gudang...
          </Text>
        </View>
      ) : null}

      {scanBanner ? (
        <View
          style={[
            styles.bannerBox,
            {
              backgroundColor: colors.dangerSoft,
              borderColor: colors.dangerBorder,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.bannerTop}>
            <Ionicons name="alert-circle" size={18} color={colors.danger} />
            <Text style={[styles.bannerText, { color: colors.danger }]}>{scanBanner.text}</Text>
            <Pressable onPress={() => setScanBanner(null)} hitSlop={8}>
              <Ionicons name="close" size={18} color={colors.danger} />
            </Pressable>
          </View>
          {scanBanner.fallbackQuery ? (
            <FieldButton
              label={`Cari "${scanBanner.fallbackQuery}" di Omni-Search`}
              variant="secondary"
              compact
              onPress={() => {
                setSearchInput(scanBanner.fallbackQuery || '');
                setScanBanner(null);
              }}
            />
          ) : null}
        </View>
      ) : null}

      {/* Main Product / Variant Results List */}
      <FlatList
        data={products}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={12}
        windowSize={7}
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !isLoading}
            onRefresh={() => {
              void refetch();
            }}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          <View style={styles.resultMetaRow}>
            <Text style={[styles.resultMetaText, { color: colors.textMuted }]}>
              {isLoading
                ? 'Memuat katalog material...'
                : `${products.length} produk ditemukan${
                    segment === 'bulk'
                      ? ' (Curah / Tanpa Barcode)'
                      : segment === 'out'
                        ? ' (Memiliki Varian Habis)'
                        : segment === 'low'
                          ? ' (Stok Menipis)'
                          : ''
                  }`}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              {activeSite ? (
                <Pressable
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    openSitePicker();
                  }}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: RADII.pill,
                    backgroundColor: colors.primarySoft,
                    borderColor: colors.primaryBorder,
                    borderWidth: 1,
                  }}
                >
                  <Ionicons name="location-outline" size={12} color={colors.primary} />
                  <Text style={{ fontSize: 11, fontWeight: '800', color: colors.primary }}>
                    {activeSite.name}
                  </Text>
                </Pressable>
              ) : null}
              {isFetching && !isLoading ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : null}
            </View>
          </View>
        }
        renderItem={({ item }) => (
          <ProductSearchCard
            product={item}
            segment={segment}
            activeSiteId={activeSiteId}
            onSelectVariant={(variantId) =>
              router.push(`/v/${encodeURIComponent(variantId)}` as any)
            }
          />
        )}
        ListEmptyComponent={
          isLoading ? (
            <View style={styles.emptyState}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Menyiapkan hasil pencarian...
              </Text>
            </View>
          ) : productsError ? (
            <View style={styles.emptyState}>
              <Ionicons name="cloud-offline-outline" size={40} color={colors.danger} />
              <Text style={[styles.emptyTitle, { color: colors.danger }]}>
                Gagal memuat katalog
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                {(productsError as Error)?.message || 'Periksa koneksi LAN ke server backend.'}
              </Text>
              <FieldButton label="Muat Ulang" variant="secondary" compact onPress={() => refetch()} />
            </View>
          ) : (
            <View style={styles.emptyState}>
              <Ionicons name="cube-outline" size={42} color={colors.textMuted} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Material Tidak Ditemukan
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                Coba ubah kata kunci pencarian bahasa sehari-hari, reset filter kategori/merek, atau pindai barcode langsung.
              </Text>
              <View style={styles.emptyActions}>
                {(searchInput || activeFilterCount > 0 || segment !== 'all') ? (
                  <FieldButton
                    label="Reset Filter"
                    variant="outline"
                    compact
                    onPress={() => {
                      setSearchInput('');
                      setSelectedCategoryId('');
                      setSelectedBrand('');
                      setSegment('all');
                    }}
                  />
                ) : null}
                <FieldButton
                  label="Buka Kamera Scan"
                  compact
                  onPress={() => setScannerOpen(true)}
                  icon={<Ionicons name="scan-outline" size={18} color={colors.primaryText} />}
                />
              </View>
            </View>
          )
        }
      />

      {/* Fullscreen Abstracted Camera Scanner Modal */}
      <WarehouseBarcodeScanner
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScanned={handleCameraScanned}
      />

      {/* Category Tree & Brand Filter Modal */}
      <CatalogFilterModal
        visible={filterModalOpen}
        categories={categories}
        brands={brands}
        selectedCategoryId={selectedCategoryId}
        selectedBrand={selectedBrand}
        onClose={() => setFilterModalOpen(false)}
        onApply={({ categoryId, brand }) => {
          setSelectedCategoryId(categoryId);
          setSelectedBrand(brand);
        }}
      />

      {/* Ambiguous / Multi-Variant Barcode Picker Modal */}
      <Modal
        visible={Boolean(ambiguousResult)}
        transparent
        animationType="fade"
        onRequestClose={() => setAmbiguousResult(null)}
      >
        <View style={styles.pickerBackdrop}>
          <View
            style={[
              styles.pickerCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.pickerTitle, { color: colors.text }]}>
              Pilih Varian Produk
            </Text>
            <Text style={[styles.pickerSub, { color: colors.textSecondary }]}>
              Barcode cocok dengan produk{' '}
              <Text style={{ fontWeight: '800', color: colors.text }}>
                {ambiguousResult?.product.name}
              </Text>{' '}
              yang memiliki beberapa varian:
            </Text>
            <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 8 }}>
              {(ambiguousResult?.product.variants || []).map((v: any) => (
                <Pressable
                  key={v.id}
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setAmbiguousResult(null);
                    router.push(`/v/${encodeURIComponent(v.id)}` as any);
                  }}
                  style={[
                    styles.pickerRow,
                    {
                      backgroundColor: colors.surfaceAlt,
                      borderColor: colors.borderStrong,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.pickerVariantName, { color: colors.text }]}>
                      {v.variant_name}
                    </Text>
                    <Text style={[styles.pickerMeta, { color: colors.textMuted }]}>
                      SKU: {v.sku} • Bebas Jual: {formatQty(v.available_stock ?? v.current_stock)}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                </Pressable>
              ))}
            </ScrollView>
            <FieldButton
              label="Tutup"
              variant="outline"
              compact
              onPress={() => setAmbiguousResult(null)}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  stickyHeader: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    gap: 10,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInputWrap: {
    flex: 1,
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    paddingVertical: 10,
  },
  cameraBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentsRow: {
    gap: 8,
  },
  segmentChip: {
    minHeight: 40,
    paddingHorizontal: 12,
    borderRadius: RADII.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  segmentText: {
    fontSize: 12,
    fontWeight: '800',
  },
  controlsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  miniControl: {
    flex: 1,
    minHeight: 38,
    paddingHorizontal: 10,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  miniControlText: {
    fontSize: 12,
    fontWeight: '800',
  },
  activeChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  activeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  activeChipText: {
    fontSize: 12,
    fontWeight: '800',
    maxWidth: 200,
  },
  statusStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  statusStripText: {
    fontSize: 12,
    fontWeight: '700',
  },
  bannerBox: {
    marginHorizontal: 14,
    marginTop: 10,
    padding: 12,
    borderRadius: RADII.lg,
    gap: 10,
  },
  bannerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  bannerText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
  },
  listContent: {
    padding: 14,
    gap: 10,
    paddingBottom: 28,
  },
  resultMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
    paddingBottom: 2,
  },
  resultMetaText: {
    fontSize: 12,
    fontWeight: '700',
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 44,
    paddingHorizontal: 24,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
  },
  emptyDesc: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  emptyActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  pickerBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.72)',
    justifyContent: 'center',
    padding: 20,
  },
  pickerCard: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 12,
  },
  pickerTitle: {
    fontSize: 17,
    fontWeight: '800',
  },
  pickerSub: {
    fontSize: 13,
    lineHeight: 18,
  },
  pickerRow: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pickerVariantName: {
    fontSize: 14,
    fontWeight: '800',
  },
  pickerMeta: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
});

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useFeatureFlags } from '../../src/context/FeatureFlagContext';
import { FEATURE_FLAGS } from '@sahabat/shared/feature-flags';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import {
  isFeatureDisabledError,
  isNetworkOfflineError,
  mobileApi,
} from '../../src/services/apiClient';
import { catalogRepository } from '../../src/offline/catalogRepository';
import { formatQty, parseDecimal, roundQty } from '../../src/utils/decimal';
import { generateIdempotencyKey } from '../../src/utils/idempotency';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import {
  getSiteTypeLabel,
  getVariantSiteStock,
  sortStoreFirstSites,
} from '../../src/utils/siteStock';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { QuantityStepper } from '../../src/components/ui/QuantityStepper';
import {
  WarehouseBarcodeScanner,
  type ScannedCodeResult,
} from '../../src/components/scanner/WarehouseBarcodeScanner';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type {
  CatalogProductItem,
  CreateStockTransferRequest,
  VariantUnitItem,
} from '../../src/types';

interface TransferCartItem {
  key: string;
  productName: string;
  variantId: string;
  variantName: string;
  sku: string;
  availableAtSource: number;
  units: VariantUnitItem[];
  selectedUnitName: string;
  conversionFactor: number;
  baseUnitName: string;
  qtyInput: number;
}

export default function CreateStockTransferScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { sites, activeSiteId, activeSite, openSitePicker } = useActiveSite();
  const { isEnabled, getMessage, refresh: refreshFlags, markDisabled } = useFeatureFlags();
  const { colors } = useAppTheme();
  const { isOffline } = useOfflineSync();

  const isTransferEnabled = isEnabled(FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER);
  const transferDisabledMessage = getMessage(FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER);

  useWarehouseKeepAwake('stock-transfer-create-screen', true);

  const destinationSites = useMemo(
    () => sortStoreFirstSites(sites.filter((s) => s.id !== activeSiteId && s.is_active !== false)),
    [sites, activeSiteId]
  );

  const [toSiteId, setToSiteId] = useState<string>('');
  const [notes, setNotes] = useState('');
  const [cart, setCart] = useState<TransferCartItem[]>([]);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogResults, setCatalogResults] = useState<CatalogProductItem[]>([]);
  const [searchingCatalog, setSearchingCatalog] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const idemRef = useRef<string>(generateIdempotencyKey('adjust'));

  // Pilih tujuan default secara otomatis (prioritas Toko Utama)
  useEffect(() => {
    if (destinationSites.length === 0) {
      setToSiteId('');
      return;
    }
    const stillValid = destinationSites.some((s) => s.id === toSiteId);
    if (!stillValid) {
      setToSiteId(destinationSites[0].id);
    }
  }, [destinationSites, toSiteId]);

  const addVariantLine = (input: {
    productName: string;
    variantId: string;
    variantName: string;
    sku: string;
    availableAtSource: number;
    units: VariantUnitItem[];
  }) => {
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.variantId === input.variantId);
      if (idx !== -1) {
        return prev.map((c, i) =>
          i === idx ? { ...c, qtyInput: roundQty(c.qtyInput + 1) } : c
        );
      }
      const sorted = [...(input.units || [])].sort((a, b) => {
        if (a.is_base_unit !== b.is_base_unit) return a.is_base_unit ? -1 : 1;
        return parseDecimal(a.conversion_factor, 1) - parseDecimal(b.conversion_factor, 1);
      });
      const baseUnit = sorted.find((u) => u.is_base_unit) || sorted[0];
      const baseName = baseUnit?.unit_name || 'Unit';
      return [
        ...prev,
        {
          key: `${input.variantId}-${Date.now()}`,
          productName: input.productName,
          variantId: input.variantId,
          variantName: input.variantName,
          sku: input.sku,
          availableAtSource: input.availableAtSource,
          units: sorted,
          selectedUnitName: baseName,
          conversionFactor: parseDecimal(baseUnit?.conversion_factor, 1),
          baseUnitName: baseName,
          qtyInput: 1,
        },
      ];
    });
    setErrorMsg(null);
  };

  const handleBarcodeScanned = async (result: ScannedCodeResult) => {
    setScannerOpen(false);
    const code = result.data.trim();
    if (!code) return;

    try {
      let lookup = null;
      if (isOffline) {
        lookup = await catalogRepository.lookupBarcodeLocal(code);
      } else {
        try {
          lookup = await mobileApi.getProductByBarcode(code);
        } catch (err) {
          if (isNetworkOfflineError(err)) {
            lookup = await catalogRepository.lookupBarcodeLocal(code);
          } else {
            throw err;
          }
        }
      }

      const matched = lookup?.matched_variant || lookup?.product?.variants?.[0] || null;
      if (!lookup || !matched) {
        triggerFieldFeedback('warning');
        Alert.alert('Barcode Tidak Ditemukan', `Kode "${code}" tidak ditemukan di katalog.`);
        return;
      }

      const siteStock = getVariantSiteStock(matched, activeSiteId);
      addVariantLine({
        productName: lookup.product.name,
        variantId: matched.id,
        variantName: matched.variant_name || 'Default',
        sku: matched.sku || '',
        availableAtSource: siteStock.availableStock,
        units: matched.units || [],
      });
      triggerFieldFeedback('success');
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Scan Barcode', err?.message || `Tidak dapat mencari "${code}".`);
    }
  };

  const handleSearchCatalog = async () => {
    const q = catalogSearch.trim();
    setSearchingCatalog(true);
    try {
      let res: CatalogProductItem[] = [];
      if (isOffline) {
        res = await catalogRepository.searchLocalProducts({
          search: q || undefined,
          saleStatus: 'active',
          limit: 30,
        });
      } else {
        try {
          res = await mobileApi.getProducts({
            search: q || undefined,
            mode: q ? 'hybrid' : undefined,
            saleStatus: 'active',
            limit: 30,
          });
        } catch (err) {
          if (isNetworkOfflineError(err)) {
            res = await catalogRepository.searchLocalProducts({
              search: q || undefined,
              saleStatus: 'active',
              limit: 30,
            });
          } else {
            throw err;
          }
        }
      }
      setCatalogResults(res);
    } catch (err: any) {
      Alert.alert('Gagal Mencari Katalog', err?.message || 'Terjadi kesalahan.');
    } finally {
      setSearchingCatalog(false);
    }
  };

  const hasInvalidLine = useMemo(
    () =>
      cart.some((line) => {
        const qtyBase = roundQty(line.qtyInput * line.conversionFactor);
        return qtyBase <= 0 || qtyBase > line.availableAtSource;
      }),
    [cart]
  );

  const selectedDestination = useMemo(
    () => destinationSites.find((s) => s.id === toSiteId) ?? null,
    [destinationSites, toSiteId]
  );

  const handleSubmit = async () => {
    setErrorMsg(null);
    if (!isTransferEnabled) {
      setErrorMsg(transferDisabledMessage);
      await triggerFieldFeedback('warning');
      return;
    }
    if (isOffline) {
      setErrorMsg('Transfer stok membutuhkan koneksi ke server.');
      await triggerFieldFeedback('warning');
      return;
    }
    if (!activeSiteId) {
      setErrorMsg('Pilih lokasi gudang asal terlebih dahulu.');
      openSitePicker();
      return;
    }
    if (!toSiteId || toSiteId === activeSiteId) {
      setErrorMsg('Pilih lokasi tujuan yang berbeda dari gudang asal.');
      await triggerFieldFeedback('warning');
      return;
    }
    if (cart.length === 0) {
      setErrorMsg('Tambahkan minimal 1 barang yang akan ditransfer.');
      await triggerFieldFeedback('warning');
      return;
    }
    if (hasInvalidLine) {
      setErrorMsg('Ada item dengan jumlah <= 0 atau melebihi stok Bebas Jual di gudang asal.');
      await triggerFieldFeedback('error');
      return;
    }

    const payload: CreateStockTransferRequest = {
      from_site_id: activeSiteId,
      to_site_id: toSiteId,
      notes: notes.trim() || undefined,
      items: cart.map((line) => ({
        variant_id: line.variantId,
        unit_name: line.selectedUnitName,
        qty_unit: roundQty(line.qtyInput),
      })),
    };

    setSubmitting(true);
    try {
      const created = await mobileApi.createStockTransfer(payload, idemRef.current);
      await triggerFieldFeedback('success');

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['stock-transfers'] }),
        queryClient.invalidateQueries({ queryKey: ['catalog-products'] }),
        queryClient.invalidateQueries({ queryKey: ['variant-detail'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
      ]);

      Alert.alert(
        'Transfer Stok Berhasil',
        `Dokumen ${created.transfer_code} telah dikirim dari ${activeSite?.name || 'Gudang Asal'} ke ${selectedDestination?.name || 'Lokasi Tujuan'}.`,
        [{ text: 'OK', onPress: () => router.replace('/transfers' as any) }]
      );
    } catch (err: any) {
      await triggerFieldFeedback('error');
      if (isFeatureDisabledError(err)) {
        const msg = err?.message || transferDisabledMessage;
        markDisabled(FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER, msg);
        setErrorMsg(msg);
      } else {
        setErrorMsg(err?.message || 'Gagal memproses transfer stok.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.container, { backgroundColor: colors.bg }]}
    >
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {!isTransferEnabled ? (
          <View
            style={[
              styles.errorBanner,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warningBorder,
                borderWidth: colors.borderWidth,
                alignItems: 'center',
              },
            ]}
          >
            <Ionicons name="construct-outline" size={18} color={colors.warning} />
            <Text style={[styles.errorText, { color: colors.warning }]}>
              {transferDisabledMessage}
            </Text>
            <Pressable onPress={() => void refreshFlags()} hitSlop={8}>
              <Text style={[styles.errorText, { color: colors.warning, fontWeight: '800', flex: 0 }]}>
                Cek Ulang
              </Text>
            </Pressable>
          </View>
        ) : null}

        {errorMsg ? (
          <View
            style={[
              styles.errorBanner,
              {
                backgroundColor: colors.dangerSoft,
                borderColor: colors.dangerBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="alert-circle" size={18} color={colors.danger} />
            <Text style={[styles.errorText, { color: colors.danger }]}>{errorMsg}</Text>
          </View>
        ) : null}

        {/* 1. Lokasi Asal & Tujuan */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: colors.text }]}>1. Rute Transfer Stok</Text>

          <View
            style={[
              styles.sourceBox,
              {
                backgroundColor: colors.primarySoft,
                borderColor: colors.primaryBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.fieldLabel, { color: colors.textMuted }]}>Dari Lokasi Asal</Text>
              <Text style={[styles.sourceName, { color: colors.primary }]}>
                {activeSite
                  ? `${activeSite.name} (${activeSite.code})`
                  : 'Belum ada lokasi aktif dipilih'}
              </Text>
            </View>
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                openSitePicker();
              }}
              style={[styles.changeBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              <Text style={[styles.changeBtnText, { color: colors.text }]}>Ubah</Text>
            </Pressable>
          </View>

          <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Ke Lokasi Tujuan</Text>
          {destinationSites.length === 0 ? (
            <Text style={[styles.mutedText, { color: colors.textMuted }]}>
              Tidak ada lokasi tujuan lain yang aktif.
            </Text>
          ) : (
            <View style={styles.destGrid}>
              {destinationSites.map((site) => {
                const selected = site.id === toSiteId;
                const isStore = site.site_type === 'MAIN_STORE';
                return (
                  <Pressable
                    key={site.id}
                    onPress={() => {
                      triggerFieldFeedback('tap');
                      setToSiteId(site.id);
                    }}
                    style={[
                      styles.destChip,
                      {
                        backgroundColor: selected ? colors.primary : colors.surfaceAlt,
                        borderColor: selected ? colors.primary : colors.borderStrong,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  >
                    <Ionicons
                      name={isStore ? 'storefront-outline' : 'cube-outline'}
                      size={16}
                      color={selected ? colors.primaryText : colors.text}
                    />
                    <Text
                      style={[
                        styles.destChipText,
                        { color: selected ? colors.primaryText : colors.text },
                      ]}
                    >
                      {site.name} ({getSiteTypeLabel(site.site_type)})
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        {/* 2. Daftar Barang Dikirim */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            2. Barang yang Dikirim ({cart.length} item)
          </Text>

          <View style={styles.rowBtns}>
            <View style={{ flex: 1 }}>
              <FieldButton
                label="Scan Barcode"
                compact
                onPress={() => setScannerOpen(true)}
                icon={<Ionicons name="scan-outline" size={18} color={colors.primaryText} />}
              />
            </View>
            <View style={{ flex: 1 }}>
              <FieldButton
                label="Cari / Curah"
                variant="secondary"
                compact
                onPress={() => {
                  setPickerOpen(true);
                  void handleSearchCatalog();
                }}
                icon={<Ionicons name="search-outline" size={18} color={colors.text} />}
              />
            </View>
          </View>

          {cart.length === 0 ? (
            <Text style={[styles.mutedText, { color: colors.textMuted }]}>
              Pindai barcode kemasan atau ketuk &ldquo;Cari / Curah&rdquo; untuk menambah barang.
            </Text>
          ) : (
            cart.map((line) => {
              const qtyBase = roundQty(line.qtyInput * line.conversionFactor);
              const over = qtyBase > line.availableAtSource || qtyBase <= 0;
              return (
                <View
                  key={line.key}
                  style={[
                    styles.cartItem,
                    {
                      backgroundColor: over ? colors.dangerSoft : colors.surfaceAlt,
                      borderColor: over ? colors.dangerBorder : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={styles.cartHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.cartTitle, { color: colors.text }]}>
                        {line.productName} — {line.variantName}
                      </Text>
                      <Text style={[styles.cartSub, { color: colors.textSecondary }]}>
                        Bebas di {activeSite?.name || 'Asal'}: {formatQty(line.availableAtSource)}{' '}
                        {line.baseUnitName}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => setCart((prev) => prev.filter((x) => x.key !== line.key))}
                      style={styles.removeBtn}
                    >
                      <Ionicons name="trash-outline" size={18} color={colors.danger} />
                    </Pressable>
                  </View>

                  {line.units.length > 1 ? (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ gap: 6 }}
                    >
                      {line.units.map((u) => {
                        const active = line.selectedUnitName === u.unit_name;
                        return (
                          <Pressable
                            key={u.id}
                            onPress={() => {
                              setCart((prev) =>
                                prev.map((x) =>
                                  x.key === line.key
                                    ? {
                                        ...x,
                                        selectedUnitName: u.unit_name,
                                        conversionFactor: parseDecimal(u.conversion_factor, 1),
                                      }
                                    : x
                                )
                              );
                            }}
                            style={[
                              styles.unitChip,
                              {
                                backgroundColor: active ? colors.primary : colors.surface,
                                borderColor: active ? colors.primary : colors.borderStrong,
                                borderWidth: 1,
                              },
                            ]}
                          >
                            <Text
                              style={{
                                fontSize: 12,
                                fontWeight: '700',
                                color: active ? colors.primaryText : colors.text,
                              }}
                            >
                              {u.unit_name}
                              {parseDecimal(u.conversion_factor, 1) !== 1
                                ? ` (${u.conversion_factor})`
                                : ''}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  ) : null}

                  <QuantityStepper
                    value={line.qtyInput}
                    min={0.01}
                    unitLabel={line.selectedUnitName}
                    onChange={(nextVal) =>
                      setCart((prev) =>
                        prev.map((x) => (x.key === line.key ? { ...x, qtyInput: nextVal } : x))
                      )
                    }
                  />

                  <Text
                    style={[
                      styles.convertLine,
                      { color: over ? colors.danger : colors.textSecondary },
                    ]}
                  >
                    {over
                      ? `Melebihi stok Bebas di asal (${formatQty(qtyBase)} > ${formatQty(line.availableAtSource)} ${line.baseUnitName})`
                      : `Total transfer: ${formatQty(qtyBase)} ${line.baseUnitName}`}
                  </Text>
                </View>
              );
            })
          )}
        </View>

        {/* 3. Catatan Pengiriman */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            3. Catatan Pengiriman (Opsional)
          </Text>
          <TextInput
            value={notes}
            onChangeText={setNotes}
            placeholder="Contoh: Pengisian stok rak Toko Utama"
            placeholderTextColor={colors.textMuted}
            multiline
            style={[
              styles.input,
              {
                minHeight: 72,
                textAlignVertical: 'top',
                paddingTop: 10,
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
                color: colors.text,
              },
            ]}
          />
        </View>

        <FieldButton
          label={
            submitting
              ? 'Memproses Transfer...'
              : `Kirim ke ${selectedDestination?.name || 'Tujuan'} (${cart.length} Item)`
          }
          loading={submitting}
          disabled={
            isOffline ||
            !isTransferEnabled ||
            !activeSiteId ||
            !toSiteId ||
            cart.length === 0 ||
            hasInvalidLine
          }
          onPress={() => void handleSubmit()}
          icon={<Ionicons name="send" size={18} color={colors.primaryText} />}
        />
      </ScrollView>

      <WarehouseBarcodeScanner
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScanned={handleBarcodeScanned}
      />

      {/* Catalog Picker Modal */}
      <Modal
        visible={pickerOpen}
        animationType="slide"
        onRequestClose={() => setPickerOpen(false)}
      >
        <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
          <View
            style={[
              styles.modalHeader,
              {
                backgroundColor: colors.surface,
                borderBottomColor: colors.border,
                borderBottomWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.text, flex: 1 }]}>
              Pilih Barang dari {activeSite?.name || 'Gudang Asal'}
            </Text>
            <Pressable onPress={() => setPickerOpen(false)} style={styles.removeBtn}>
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>
          <View style={{ padding: 14, flexDirection: 'row', gap: 8 }}>
            <TextInput
              value={catalogSearch}
              onChangeText={setCatalogSearch}
              onSubmitEditing={() => void handleSearchCatalog()}
              placeholder="Cari nama produk, SKU, barcode..."
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                {
                  flex: 1,
                  backgroundColor: colors.surface,
                  borderColor: colors.borderStrong,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
            />
            <FieldButton
              label="Cari"
              compact
              loading={searchingCatalog}
              onPress={() => void handleSearchCatalog()}
            />
          </View>
          <ScrollView contentContainerStyle={{ padding: 14, paddingTop: 0, gap: 10 }}>
            {catalogResults.map((prod) =>
              (prod.variants || []).map((v) => {
                const siteStock = getVariantSiteStock(v, activeSiteId);
                return (
                  <Pressable
                    key={v.id}
                    onPress={() => {
                      addVariantLine({
                        productName: prod.name,
                        variantId: v.id,
                        variantName: v.variant_name,
                        sku: v.sku,
                        availableAtSource: siteStock.availableStock,
                        units: v.units || [],
                      });
                      triggerFieldFeedback('success');
                      setPickerOpen(false);
                    }}
                    style={[
                      styles.pickerRow,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.cartTitle, { color: colors.text }]}>
                        {prod.name} — {v.variant_name}
                      </Text>
                      <Text style={[styles.cartSub, { color: colors.textMuted }]}>SKU: {v.sku}</Text>
                    </View>
                    <Text
                      style={{
                        fontWeight: '800',
                        color: siteStock.availableStock <= 0 ? colors.danger : colors.success,
                      }}
                    >
                      Bebas: {formatQty(siteStock.availableStock)}
                    </Text>
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, gap: 12, paddingBottom: 36 },
  card: {
    borderRadius: RADII.xl,
    padding: 14,
    gap: 10,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  sourceBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: RADII.lg,
  },
  sourceName: {
    fontSize: 14,
    fontWeight: '800',
    marginTop: 2,
  },
  changeBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  changeBtnText: {
    fontSize: 12,
    fontWeight: '800',
  },
  destGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  destChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: RADII.lg,
    minHeight: MIN_TOUCH_SIZE,
  },
  destChipText: {
    fontSize: 13,
    fontWeight: '800',
  },
  rowBtns: {
    flexDirection: 'row',
    gap: 8,
  },
  mutedText: {
    fontSize: 13,
    lineHeight: 19,
  },
  cartItem: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 8,
  },
  cartHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  cartTitle: {
    fontSize: 14,
    fontWeight: '800',
  },
  cartSub: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  removeBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unitChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.pill,
  },
  convertLine: {
    fontSize: 12,
    fontWeight: '700',
  },
  input: {
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    minHeight: 44,
    fontSize: 14,
    fontWeight: '600',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.lg,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: RADII.lg,
  },
});

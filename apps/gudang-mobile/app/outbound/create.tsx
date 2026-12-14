import React, { useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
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
import { useAppTheme } from '../../src/context/ThemeContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { isNetworkOfflineError, mobileApi } from '../../src/services/apiClient';
import { catalogRepository } from '../../src/offline/catalogRepository';
import { formatQty, parseDecimal, roundQty } from '../../src/utils/decimal';
import { getVariantSiteStock } from '../../src/utils/siteStock';
import { generateIdempotencyKey } from '../../src/utils/idempotency';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import {
  formatBytesCompact,
  pickAndCompressPodPhotoFromGallery,
  type CompressedPodPhoto,
} from '../../src/utils/podImageCompressor';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { QuantityStepper } from '../../src/components/ui/QuantityStepper';
import {
  WarehouseBarcodeScanner,
  type ScannedCodeResult,
} from '../../src/components/scanner/WarehouseBarcodeScanner';
import { PodCameraModal } from '../../src/components/operations/PodCameraModal';
import {
  SignaturePadModal,
  type CapturedSignatureResult,
} from '../../src/components/operations/SignaturePadModal';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type {
  CatalogProductItem,
  CreateGoodsIssueRequest,
  GoodsIssueType,
  VariantUnitItem,
} from '../../src/types';

interface OutboundCartItem {
  key: string;
  productName: string;
  variantId: string;
  variantName: string;
  sku: string;
  availableStock: number;
  reservedStock: number;
  units: VariantUnitItem[];
  selectedUnitName: string;
  conversionFactor: number;
  baseUnitName: string;
  qtyInput: number;
}

const ISSUE_TYPES: Array<{ key: GoodsIssueType; label: string }> = [
  { key: 'SALE_MANUAL', label: 'Penjualan Manual' },
  { key: 'PROJECT_DELIVERY', label: 'Kirim Proyek' },
  { key: 'INTERNAL_USE', label: 'Internal' },
  { key: 'SAMPLE_PROMO', label: 'Sampel/Promo' },
];

export default function CreateGoodsIssueScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { activeSiteId } = useActiveSite();
  const { colors } = useAppTheme();
  const { isOffline, enqueueGoodsIssueCreate } = useOfflineSync();

  useWarehouseKeepAwake('goods-issue-create-screen', true);

  const [issueType, setIssueType] = useState<GoodsIssueType>('SALE_MANUAL');
  const [recipientName, setRecipientName] = useState('');
  const [manualInvoiceNo, setManualInvoiceNo] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [driverName, setDriverName] = useState('');
  const [notes, setNotes] = useState('');
  const [cart, setCart] = useState<OutboundCartItem[]>([]);

  // Search modal & Camera barcode scanner
  const [scannerOpen, setScannerOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogResults, setCatalogResults] = useState<CatalogProductItem[]>([]);
  const [searchingCatalog, setSearchingCatalog] = useState(false);

  // Opsional POD Foto & Tanda Tangan
  const [podPhoto, setPodPhoto] = useState<CompressedPodPhoto | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [podSignature, setPodSignature] = useState<CapturedSignatureResult | null>(null);
  const [sigOpen, setSigOpen] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitStage, setSubmitStage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const idemRef = useRef<string>(generateIdempotencyKey('outbound'));

  const addVariantLine = (input: {
    productName: string;
    variantId: string;
    variantName: string;
    sku: string;
    currentStock: number;
    reservedStock: number;
    units: VariantUnitItem[];
  }) => {
    const avail = roundQty(Math.max(0, input.currentStock - input.reservedStock));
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
          availableStock: avail,
          reservedStock: input.reservedStock,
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
        currentStock: siteStock.currentStock,
        reservedStock: siteStock.reservedStock,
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

  const handlePickGalleryPhoto = async () => {
    try {
      const picked = await pickAndCompressPodPhotoFromGallery();
      if (picked.status === 'ok' && picked.photo) {
        setPodPhoto(picked.photo);
        triggerFieldFeedback('success');
      } else if (picked.status === 'permission-denied' || picked.status === 'error') {
        Alert.alert('Gagal Memilih Foto', picked.message || 'Tidak dapat membuka galeri.');
      }
    } catch (err: any) {
      Alert.alert('Gagal Memilih Foto', err?.message || 'Tidak dapat membuka galeri.');
    }
  };

  const hasShortage = useMemo(
    () =>
      cart.some((c) => {
        const qtyBase = roundQty(c.qtyInput * c.conversionFactor);
        return qtyBase <= 0 || qtyBase > c.availableStock;
      }),
    [cart]
  );

  const handleSubmit = async () => {
    setErrorMsg(null);
    if (cart.length === 0) {
      setErrorMsg('Tambahkan minimal 1 barang yang keluar dari gudang.');
      await triggerFieldFeedback('warning');
      return;
    }
    if (hasShortage) {
      setErrorMsg('Ada item dengan jumlah <= 0 atau melebihi stok Bebas Jual.');
      await triggerFieldFeedback('error');
      return;
    }

    const basePayload: CreateGoodsIssueRequest = {
      issue_type: issueType,
      site_id: activeSiteId || undefined,
      recipient_name: recipientName.trim() || undefined,
      manual_invoice_no: manualInvoiceNo.trim() || undefined,
      vehicle_plate: vehiclePlate.trim().toUpperCase() || undefined,
      driver_name: driverName.trim() || undefined,
      notes: notes.trim() || undefined,
      items: cart.map((c) => ({
        variant_id: c.variantId,
        unit_name: c.selectedUnitName,
        conversion_factor: c.conversionFactor,
        qty_input: roundQty(c.qtyInput),
        qty_base: roundQty(c.qtyInput * c.conversionFactor),
      })),
    };

    const totalBase = roundQty(
      cart.reduce((sum, c) => sum + c.qtyInput * c.conversionFactor, 0)
    );
    const entityLabel =
      recipientName.trim() ||
      (cart.length === 1
        ? `${cart[0].productName} — ${cart[0].variantName}`
        : `${cart.length} Varian Material`);
    const summaryText = `Keluar ${cart.length} item (Total -${formatQty(totalBase)}) • ${issueType}`;

    const queueOffline = async () => {
      const queued = await enqueueGoodsIssueCreate({
        payload: basePayload,
        idempotencyKey: idemRef.current,
        entityLabel,
        summaryText,
        pendingMedia: {
          photo: podPhoto
            ? {
                purpose: 'GOODS_ISSUE_PHOTO',
                uri: podPhoto.uri,
                fileName: podPhoto.fileName,
                mimeType: podPhoto.mimeType,
                base64: podPhoto.base64,
              }
            : null,
          signature: podSignature
            ? {
                purpose: 'GOODS_ISSUE_SIGNATURE',
                uri: podSignature.uri,
                fileName: podSignature.fileName,
                mimeType: podSignature.mimeType,
              }
            : null,
        },
      });
      await triggerFieldFeedback('success');
      Alert.alert(
        'Tersimpan di Antrean Offline',
        `Dokumen barang keluar masuk antrean FIFO (#${queued.seq}) dan akan otomatis dikirim saat sinyal kembali.`,
        [{ text: 'OK', onPress: () => router.back() }]
      );
    };

    setSubmitting(true);
    try {
      if (isOffline) {
        await queueOffline();
        return;
      }

      let photoUrl: string | undefined;
      let signatureUrl: string | undefined;

      if (podPhoto) {
        setSubmitStage('Mengunggah foto muatan...');
        const up = await mobileApi.uploadPodMedia({
          uri: podPhoto.uri,
          base64: podPhoto.base64,
          fileName: podPhoto.fileName,
          mimeType: podPhoto.mimeType,
          purpose: 'GOODS_ISSUE_PHOTO',
        });
        photoUrl = up.url;
      }

      if (podSignature) {
        setSubmitStage('Mengunggah tanda tangan penerima...');
        const upSig = await mobileApi.uploadPodMedia({
          uri: podSignature.uri,
          fileName: podSignature.fileName,
          mimeType: podSignature.mimeType,
          purpose: 'GOODS_ISSUE_SIGNATURE',
        });
        signatureUrl = upSig.url;
      }

      setSubmitStage('Menyimpan barang keluar...');
      const created = await mobileApi.createGoodsIssue(
        {
          ...basePayload,
          photo_url: photoUrl,
          signature_url: signatureUrl,
        },
        idemRef.current
      );

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['goods-issues-list'] }),
        queryClient.invalidateQueries({ queryKey: ['goods-issues-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['catalog-products'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
      ]);

      await triggerFieldFeedback('success');
      Alert.alert(
        'Barang Keluar Tercatat',
        `Dokumen ${created.issue_code} berhasil disimpan (${created.item_count} item).`,
        [
          {
            text: 'Lihat Detail',
            onPress: () => router.replace(`/outbound/${encodeURIComponent(created.id)}` as any),
          },
        ]
      );
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        await queueOffline();
        return;
      }
      await triggerFieldFeedback('error');
      setErrorMsg(err?.message || 'Gagal menyimpan barang keluar.');
    } finally {
      setSubmitting(false);
      setSubmitStage(null);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.container, { backgroundColor: colors.bg }]}
    >
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {/* 1. Tujuan Keluar */}
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: colors.borderWidth }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>1. Tujuan Barang Keluar</Text>
          <View style={styles.chipWrap}>
            {ISSUE_TYPES.map((opt) => {
              const active = issueType === opt.key;
              return (
                <Pressable
                  key={opt.key}
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setIssueType(opt.key);
                  }}
                  style={[
                    styles.choiceChip,
                    {
                      backgroundColor: active ? colors.primary : colors.surfaceAlt,
                      borderColor: active ? colors.primary : colors.borderStrong,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Text style={[styles.choiceText, { color: active ? colors.primaryText : colors.text }]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* 2. Daftar Barang Keluar */}
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: colors.borderWidth }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            2. Daftar Barang Keluar ({cart.length} item)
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
              Belum ada barang. Pindai barcode kemasan atau ketuk &ldquo;Cari / Curah&rdquo;.
            </Text>
          ) : (
            cart.map((line) => {
              const qtyBase = roundQty(line.qtyInput * line.conversionFactor);
              const over = qtyBase > line.availableStock || qtyBase <= 0;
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
                        Bebas Jual: {formatQty(line.availableStock)} {line.baseUnitName}
                        {line.reservedStock > 0 ? ` • Ditahan: ${formatQty(line.reservedStock)}` : ''}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => setCart((prev) => prev.filter((x) => x.key !== line.key))}
                      style={styles.removeBtn}
                    >
                      <Ionicons name="trash-outline" size={18} color={colors.danger} />
                    </Pressable>
                  </View>

                  {/* Unit Selector */}
                  {line.units.length > 1 ? (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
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
                            <Text style={{ fontSize: 12, fontWeight: '700', color: active ? colors.primaryText : colors.text }}>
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

                  <Text style={[styles.convertLine, { color: over ? colors.danger : colors.textSecondary }]}>
                    {over
                      ? `Melebihi stok Bebas Jual (${formatQty(qtyBase)} > ${formatQty(line.availableStock)} ${line.baseUnitName})`
                      : `Total dikurangi: -${formatQty(qtyBase)} ${line.baseUnitName}`}
                  </Text>
                </View>
              );
            })
          )}
        </View>

        {/* 3. Informasi Pengambilan (Opsional) */}
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: colors.borderWidth }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            3. Info Pembeli / Pengambilan (Opsional)
          </Text>
          <TextInput
            value={recipientName}
            onChangeText={setRecipientName}
            placeholder="Nama Pembeli / Penerima / Proyek"
            placeholderTextColor={colors.textMuted}
            style={[styles.input, { backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong, borderWidth: colors.borderWidth, color: colors.text }]}
          />
          <TextInput
            value={manualInvoiceNo}
            onChangeText={setManualInvoiceNo}
            placeholder="Nomor Nota Manual / Referensi"
            placeholderTextColor={colors.textMuted}
            style={[styles.input, { backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong, borderWidth: colors.borderWidth, color: colors.text }]}
          />
          <View style={styles.rowBtns}>
            <TextInput
              value={vehiclePlate}
              onChangeText={setVehiclePlate}
              placeholder="Plat Kendaraan"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="characters"
              style={[styles.input, { flex: 1, backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong, borderWidth: colors.borderWidth, color: colors.text }]}
            />
            <TextInput
              value={driverName}
              onChangeText={setDriverName}
              placeholder="Nama Supir"
              placeholderTextColor={colors.textMuted}
              style={[styles.input, { flex: 1, backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong, borderWidth: colors.borderWidth, color: colors.text }]}
            />
          </View>
          <TextInput
            value={notes}
            onChangeText={setNotes}
            placeholder="Catatan tambahan..."
            placeholderTextColor={colors.textMuted}
            multiline
            style={[styles.input, { minHeight: 68, textAlignVertical: 'top', paddingTop: 10, backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong, borderWidth: colors.borderWidth, color: colors.text }]}
          />
        </View>

        {/* 4. Bukti POD Opsional */}
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: colors.borderWidth }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            4. Bukti Muatan & Tanda Tangan (Opsional)
          </Text>
          <View style={styles.rowBtns}>
            <View style={{ flex: 1 }}>
              <FieldButton
                label={podPhoto ? 'Ganti Foto' : 'Foto Kamera'}
                variant="outline"
                compact
                onPress={() => setCameraOpen(true)}
                icon={<Ionicons name="camera-outline" size={16} color={colors.text} />}
              />
            </View>
            <View style={{ flex: 1 }}>
              <FieldButton
                label="Galeri"
                variant="outline"
                compact
                onPress={() => void handlePickGalleryPhoto()}
                icon={<Ionicons name="images-outline" size={16} color={colors.text} />}
              />
            </View>
            <View style={{ flex: 1 }}>
              <FieldButton
                label={podSignature ? 'Ubah TTD' : 'Tanda Tangan'}
                variant="outline"
                compact
                onPress={() => setSigOpen(true)}
                icon={<Ionicons name="pencil-outline" size={16} color={colors.text} />}
              />
            </View>
          </View>

          {podPhoto ? (
            <View style={styles.podPreviewRow}>
              <Image source={{ uri: podPhoto.uri }} style={styles.podThumb} />
              <Text style={[styles.cartSub, { color: colors.textSecondary, flex: 1 }]}>
                Foto siap ({formatBytesCompact(podPhoto.sizeBytes)})
              </Text>
              <Pressable onPress={() => setPodPhoto(null)}>
                <Ionicons name="close-circle" size={20} color={colors.danger} />
              </Pressable>
            </View>
          ) : null}

          {podSignature ? (
            <View style={styles.podPreviewRow}>
              <Image source={{ uri: podSignature.uri }} style={[styles.podThumb, { backgroundColor: '#fff' }]} resizeMode="contain" />
              <Text style={[styles.cartSub, { color: colors.textSecondary, flex: 1 }]}>
                Tanda tangan siap dilampirkan
              </Text>
              <Pressable onPress={() => setPodSignature(null)}>
                <Ionicons name="close-circle" size={20} color={colors.danger} />
              </Pressable>
            </View>
          ) : null}
        </View>

        {errorMsg ? (
          <View style={[styles.errBox, { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder, borderWidth: colors.borderWidth }]}>
            <Ionicons name="alert-circle" size={18} color={colors.danger} />
            <Text style={[styles.errText, { color: colors.danger }]}>{errorMsg}</Text>
          </View>
        ) : null}

        <FieldButton
          label={
            submitStage
              ? submitStage
              : isOffline
                ? `Simpan ke Antrean Offline (${cart.length} Item)`
                : `Simpan Barang Keluar (${cart.length} Item)`
          }
          variant="danger"
          loading={submitting}
          disabled={cart.length === 0 || hasShortage}
          onPress={() => void handleSubmit()}
        />
      </ScrollView>

      {/* Scanner Modal */}
      <WarehouseBarcodeScanner
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScanned={handleBarcodeScanned}
      />

      {/* Catalog Picker Modal */}
      <Modal visible={pickerOpen} animationType="slide" onRequestClose={() => setPickerOpen(false)}>
        <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
          <View style={[styles.modalHeader, { backgroundColor: colors.surface, borderBottomColor: colors.border, borderBottomWidth: colors.borderWidth }]}>
            <Text style={[styles.sectionTitle, { color: colors.text, flex: 1 }]}>
              Pilih Material Keluar {isOffline ? '(Cermin Lokal)' : ''}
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
              style={[styles.input, { flex: 1, backgroundColor: colors.surface, borderColor: colors.borderStrong, borderWidth: colors.borderWidth, color: colors.text }]}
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
                const cur = siteStock.currentStock;
                const resv = siteStock.reservedStock;
                const avail = siteStock.availableStock;
                return (
                  <Pressable
                    key={v.id}
                    onPress={() => {
                      addVariantLine({
                        productName: prod.name,
                        variantId: v.id,
                        variantName: v.variant_name,
                        sku: v.sku,
                        currentStock: cur,
                        reservedStock: resv,
                        units: v.units || [],
                      });
                      triggerFieldFeedback('success');
                      setPickerOpen(false);
                    }}
                    style={[styles.pickerRow, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: colors.borderWidth }]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.cartTitle, { color: colors.text }]}>
                        {prod.name} — {v.variant_name}
                      </Text>
                      <Text style={[styles.cartSub, { color: colors.textMuted }]}>SKU: {v.sku}</Text>
                    </View>
                    <Text style={{ fontWeight: '800', color: avail <= 0 ? colors.danger : colors.success }}>
                      Bebas: {formatQty(avail)}
                    </Text>
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <PodCameraModal
        visible={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCaptured={(photo) => {
          setPodPhoto(photo);
          setCameraOpen(false);
        }}
      />

      <SignaturePadModal
        visible={sigOpen}
        receiverName={recipientName.trim() || undefined}
        onClose={() => setSigOpen(false)}
        onSave={(sig) => {
          setPodSignature(sig);
          setSigOpen(false);
        }}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, gap: 12, paddingBottom: 36 },
  card: { borderRadius: RADII.lg, padding: 14, gap: 10 },
  sectionTitle: { fontSize: 14, fontWeight: '800' },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choiceChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: RADII.pill },
  choiceText: { fontSize: 12, fontWeight: '800' },
  rowBtns: { flexDirection: 'row', gap: 8 },
  mutedText: { fontSize: 13 },
  cartItem: { borderRadius: RADII.md, padding: 12, gap: 8 },
  cartHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  cartTitle: { fontSize: 14, fontWeight: '800' },
  cartSub: { fontSize: 12, marginTop: 2 },
  removeBtn: {
    width: MIN_TOUCH_SIZE - 8,
    height: MIN_TOUCH_SIZE - 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unitChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: RADII.pill },
  convertLine: { fontSize: 12, fontWeight: '700' },
  input: {
    minHeight: MIN_TOUCH_SIZE - 4,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  podPreviewRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  podThumb: { width: 52, height: 52, borderRadius: 8 },
  errBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.md,
  },
  errText: { flex: 1, fontSize: 13, fontWeight: '700' },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: RADII.md,
    gap: 10,
  },
});

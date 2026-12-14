import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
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
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useDebouncedValue } from '../../src/hooks/useDebouncedValue';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { formatQty, parseDecimal, roundQty } from '../../src/utils/decimal';
import { generateIdempotencyKey } from '../../src/utils/idempotency';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { WarehouseBarcodeScanner } from '../../src/components/scanner/WarehouseBarcodeScanner';
import { QuantityStepper } from '../../src/components/ui/QuantityStepper';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type {
  CatalogProductItem,
  CatalogProductVariant,
  SupplierOptionItem,
  VariantUnitItem,
} from '../../src/types';

interface DraftReceiptLineItem {
  variant_id: string;
  product_name: string;
  variant_name: string;
  sku: string;
  barcode: string | null;
  units: VariantUnitItem[];
  base_unit_name: string;
  selected_unit_name: string;
  conversion_factor: number;
  qty_expected_unit: number;
  qty_received_unit: number;
  qty_rejected_base: number;
  rejection_reason: string;
  notes: string;
}

export default function CreateGoodsReceiptScreen() {
  const router = useRouter();
  const { activeSiteId } = useActiveSite();
  const { colors } = useAppTheme();
  const queryClient = useQueryClient();

  useWarehouseKeepAwake('create-goods-receipt-screen', true);

  // Header fields
  const [selectedSupplier, setSelectedSupplier] = useState<SupplierOptionItem | null>(null);
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [supplierSearch, setSupplierSearch] = useState('');

  const [deliveryNoteNo, setDeliveryNoteNo] = useState('');
  const [purchaseOrderNo, setPurchaseOrderNo] = useState('');
  const [driverName, setDriverName] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [headerNotes, setHeaderNotes] = useState('');
  const [receiveMode, setReceiveMode] = useState<'DRAFT' | 'DIRECT'>('DIRECT');

  // Line items
  const [lineItems, setLineItems] = useState<DraftReceiptLineItem[]>([]);

  // Product picker & scanner
  const [catalogModalOpen, setCatalogModalOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const debouncedCatalogSearch = useDebouncedValue(catalogSearch, 300);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey('gr-create'));
  const lastFingerprintRef = useRef<string>('');

  const { data: suppliers = [], isLoading: suppliersLoading } = useQuery({
    queryKey: ['suppliers-active'],
    queryFn: () => mobileApi.getSuppliers({ isActive: true }),
  });

  const filteredSuppliers = useMemo(() => {
    const q = supplierSearch.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.code && s.code.toLowerCase().includes(q)) ||
        (s.city && s.city.toLowerCase().includes(q))
    );
  }, [suppliers, supplierSearch]);

  const { data: catalogProducts = [], isLoading: catalogLoading } = useQuery({
    queryKey: ['gr-catalog-picker', debouncedCatalogSearch],
    queryFn: () =>
      mobileApi.getProducts({
        search: debouncedCatalogSearch.trim() || undefined,
        mode: 'hybrid',
        saleStatus: 'active',
        limit: 25,
      }),
    enabled: catalogModalOpen,
  });

  const addVariantToDraft = (
    product: { name: string; barcode?: string | null },
    variant: CatalogProductVariant
  ) => {
    setFormError(null);
    const units = Array.isArray(variant.units) && variant.units.length > 0 ? variant.units : [];
    const baseUnit = units.find((u) => u.is_base_unit) || units[0];
    const baseUnitName = baseUnit?.unit_name || 'Unit';
    const defaultUnit = baseUnit || {
      id: 'default',
      variant_id: variant.id,
      unit_name: baseUnitName,
      conversion_factor: 1,
      is_base_unit: true,
      buy_price: null,
      sell_price: 0,
      wholesale_price: null,
    };

    setLineItems((prev) => {
      const existingIdx = prev.findIndex((it) => it.variant_id === variant.id);
      if (existingIdx >= 0) {
        const next = [...prev];
        const cur = next[existingIdx];
        next[existingIdx] = {
          ...cur,
          qty_expected_unit: roundQty(cur.qty_expected_unit + 1),
          qty_received_unit: roundQty(cur.qty_received_unit + 1),
        };
        return next;
      }

      return [
        ...prev,
        {
          variant_id: variant.id,
          product_name: product.name,
          variant_name: variant.variant_name,
          sku: variant.sku,
          barcode: variant.barcode || product.barcode || null,
          units: units.length > 0 ? units : [defaultUnit],
          base_unit_name: baseUnitName,
          selected_unit_name: defaultUnit.unit_name,
          conversion_factor: parseDecimal(defaultUnit.conversion_factor, 1) || 1,
          qty_expected_unit: 10,
          qty_received_unit: 10,
          qty_rejected_base: 0,
          rejection_reason: '',
          notes: '',
        },
      ];
    });
  };

  const handleBarcodeScanned = async (rawCode: string) => {
    setScannerOpen(false);
    const clean = rawCode.trim();
    if (!clean) return;
    setFormError(null);

    try {
      const lookup = await mobileApi.getProductByBarcode(clean);
      const matchedVarId = lookup.matched_variant_id || lookup.matched_variant?.id;
      const productVariants = lookup.product?.variants || [];
      const targetVar =
        productVariants.find((v) => v.id === matchedVarId) || productVariants[0];

      if (targetVar && lookup.product) {
        await triggerFieldFeedback('success');
        addVariantToDraft(
          { name: lookup.product.name, barcode: lookup.product.barcode },
          {
            id: targetVar.id,
            variant_name: targetVar.variant_name,
            sku: targetVar.sku,
            barcode: targetVar.barcode,
            current_stock: targetVar.current_stock,
            reserved_stock: targetVar.reserved_stock,
            available_stock: targetVar.available_stock,
            min_stock: targetVar.min_stock,
            is_active: targetVar.is_active,
            units: targetVar.units || [],
          }
        );
      } else {
        await triggerFieldFeedback('warning');
        setFormError(`Barcode "${clean}" belum terdaftar. Cari material lewat tombol Cari Katalog.`);
      }
    } catch (err: any) {
      await triggerFieldFeedback('warning');
      setFormError(
        err?.message || `Barcode "${clean}" belum terdaftar. Cari material lewat tombol Cari Katalog.`
      );
    }
  };

  const updateLineItem = (
    variantId: string,
    updater: (prev: DraftReceiptLineItem) => DraftReceiptLineItem
  ) => {
    setLineItems((prev) =>
      prev.map((it) => (it.variant_id === variantId ? updater(it) : it))
    );
  };

  const removeLineItem = (variantId: string) => {
    triggerFieldFeedback('tap');
    setLineItems((prev) => prev.filter((it) => it.variant_id !== variantId));
  };

  const handleSubmit = async () => {
    setFormError(null);

    if (!selectedSupplier) {
      setFormError('Pilih supplier pemasok terlebih dahulu.');
      await triggerFieldFeedback('warning');
      return;
    }

    if (lineItems.length === 0) {
      setFormError('Tambahkan minimal 1 barang dari truk/surat jalan.');
      await triggerFieldFeedback('warning');
      return;
    }

    const payloadItems = [];
    for (const it of lineItems) {
      const factor = it.conversion_factor > 0 ? it.conversion_factor : 1;
      if (receiveMode === 'DRAFT') {
        const expBase = roundQty(it.qty_expected_unit * factor);
        if (expBase <= 0) {
          setFormError(`Jumlah surat jalan untuk "${it.product_name}" harus > 0.`);
          await triggerFieldFeedback('warning');
          return;
        }
        payloadItems.push({
          variant_id: it.variant_id,
          unit_name: it.selected_unit_name,
          conversion_factor: factor,
          qty_expected_unit: it.qty_expected_unit,
          qty_expected_base: expBase,
          qty_received_base: 0,
          qty_rejected_base: 0,
          notes: it.notes.trim() || undefined,
        });
      } else {
        const recBase = roundQty(it.qty_received_unit * factor);
        const rejBase = roundQty(it.qty_rejected_base);
        const totalBase = roundQty(recBase + rejBase);
        if (totalBase <= 0) {
          setFormError(
            `Jumlah diterima atau ditolak untuk "${it.product_name}" harus > 0.`
          );
          await triggerFieldFeedback('warning');
          return;
        }
        if (rejBase > 0 && !it.rejection_reason.trim()) {
          setFormError(
            `Isi alasan penolakan untuk barang rusak pada "${it.product_name} — ${it.variant_name}".`
          );
          await triggerFieldFeedback('warning');
          return;
        }
        const expUnit = roundQty(totalBase / factor);
        payloadItems.push({
          variant_id: it.variant_id,
          unit_name: it.selected_unit_name,
          conversion_factor: factor,
          qty_expected_unit: expUnit,
          qty_expected_base: totalBase,
          qty_received_base: recBase,
          qty_rejected_base: rejBase,
          rejection_reason: rejBase > 0 ? it.rejection_reason.trim() : undefined,
          notes: it.notes.trim() || undefined,
        });
      }
    }

    const payload = {
      supplier_id: selectedSupplier.id,
      site_id: activeSiteId || undefined,
      delivery_note_no: deliveryNoteNo.trim() || undefined,
      purchase_order_no: purchaseOrderNo.trim() || undefined,
      driver_name: driverName.trim() || undefined,
      vehicle_plate: vehiclePlate.trim().toUpperCase() || undefined,
      notes: headerNotes.trim() || undefined,
      items: payloadItems,
    };

    const fingerprint = JSON.stringify({ mode: receiveMode, ...payload });
    if (lastFingerprintRef.current && lastFingerprintRef.current !== fingerprint) {
      idempotencyKeyRef.current = generateIdempotencyKey('gr-create');
    }
    lastFingerprintRef.current = fingerprint;

    setSubmitting(true);
    try {
      const created = await mobileApi.createGoodsReceipt(payload, idempotencyKeyRef.current);
      await triggerFieldFeedback('success');

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['goods-receipts-list'] }),
        queryClient.invalidateQueries({ queryKey: ['goods-receipts-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
      ]);

      router.replace(`/receiving/${encodeURIComponent(created.id)}` as any);
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setFormError(err?.message || 'Gagal menyimpan dokumen penerimaan. Silakan coba lagi.');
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
        {/* 1. Mode Switcher */}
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
            Mode Penerimaan Truk Supplier
          </Text>
          <View style={styles.modeRow}>
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                setReceiveMode('DIRECT');
              }}
              style={[
                styles.modeTab,
                {
                  backgroundColor:
                    receiveMode === 'DIRECT' ? colors.primary : colors.surfaceAlt,
                  borderColor:
                    receiveMode === 'DIRECT' ? colors.primary : colors.borderStrong,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons
                name="flash-outline"
                size={18}
                color={receiveMode === 'DIRECT' ? colors.primaryText : colors.text}
              />
              <Text
                style={[
                  styles.modeTabText,
                  { color: receiveMode === 'DIRECT' ? colors.primaryText : colors.text },
                ]}
              >
                Bongkar Langsung
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                setReceiveMode('DRAFT');
              }}
              style={[
                styles.modeTab,
                {
                  backgroundColor:
                    receiveMode === 'DRAFT' ? colors.primary : colors.surfaceAlt,
                  borderColor:
                    receiveMode === 'DRAFT' ? colors.primary : colors.borderStrong,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons
                name="clipboard-outline"
                size={18}
                color={receiveMode === 'DRAFT' ? colors.primaryText : colors.text}
              />
              <Text
                style={[
                  styles.modeTabText,
                  { color: receiveMode === 'DRAFT' ? colors.primaryText : colors.text },
                ]}
              >
                Rencana / Bertahap
              </Text>
            </Pressable>
          </View>
          <Text style={[styles.modeHint, { color: colors.textSecondary }]}>
            {receiveMode === 'DIRECT'
              ? 'Langsung catat barang bagus masuk stok & barang rusak ditolak di truk dalam 1 langkah.'
              : 'Simpan daftar surat jalan berstatus MENUNGGU untuk dibongkar secara bertahap (parsial).'}
          </Text>
        </View>

        {/* 2. Supplier & Delivery Note Info */}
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
            Identitas Supplier & Surat Jalan
          </Text>

          <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
            Supplier / Distributor (Wajib)
          </Text>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setSupplierModalOpen(true);
            }}
            style={[
              styles.selectorBtn,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: selectedSupplier ? colors.primary : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons
              name="business-outline"
              size={20}
              color={selectedSupplier ? colors.primary : colors.textMuted}
            />
            <Text
              style={[
                styles.selectorText,
                { color: selectedSupplier ? colors.text : colors.textMuted },
              ]}
              numberOfLines={1}
            >
              {selectedSupplier
                ? `${selectedSupplier.name}${selectedSupplier.code ? ` (${selectedSupplier.code})` : ''}`
                : 'Ketuk untuk memilih supplier...'}
            </Text>
            <Ionicons name="chevron-down" size={18} color={colors.textMuted} />
          </Pressable>

          <View style={styles.twoCols}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                No. Surat Jalan / Nota
              </Text>
              <TextInput
                value={deliveryNoteNo}
                onChangeText={setDeliveryNoteNo}
                placeholder="Contoh: SJ-2026-089"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.borderStrong,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
              />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                No. PO (Opsional)
              </Text>
              <TextInput
                value={purchaseOrderNo}
                onChangeText={setPurchaseOrderNo}
                placeholder="Contoh: PO-102"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.borderStrong,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
              />
            </View>
          </View>

          <View style={styles.twoCols}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                Nama Supir Truk
              </Text>
              <TextInput
                value={driverName}
                onChangeText={setDriverName}
                placeholder="Contoh: Pak Hendra"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.borderStrong,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
              />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                Plat Kendaraan
              </Text>
              <TextInput
                value={vehiclePlate}
                onChangeText={setVehiclePlate}
                autoCapitalize="characters"
                placeholder="Contoh: L 8821 UX"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.borderStrong,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
              />
            </View>
          </View>

          <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
            Catatan Dokumen (Opsional)
          </Text>
          <TextInput
            value={headerNotes}
            onChangeText={setHeaderNotes}
            placeholder="Catatan pengiriman truk..."
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
                color: colors.text,
              },
            ]}
          />
        </View>

        {/* 3. Items List & Add Buttons */}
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
            Daftar Material Muatan ({lineItems.length} Item)
          </Text>

          <View style={styles.twoCols}>
            <FieldButton
              label="Scan Barcode"
              variant="primary"
              compact
              style={{ flex: 1 }}
              onPress={() => setScannerOpen(true)}
              icon={<Ionicons name="barcode-outline" size={18} color={colors.primaryText} />}
            />
            <FieldButton
              label="Cari Katalog"
              variant="secondary"
              compact
              style={{ flex: 1 }}
              onPress={() => setCatalogModalOpen(true)}
              icon={<Ionicons name="search-outline" size={18} color={colors.text} />}
            />
          </View>

          {lineItems.length === 0 ? (
            <View style={[styles.emptyItemsBox, { borderColor: colors.borderStrong }]}>
              <Ionicons name="cube-outline" size={28} color={colors.textMuted} />
              <Text style={[styles.emptyItemsText, { color: colors.textMuted }]}>
                Scan barcode kemasan atau cari dari katalog untuk menambahkan material yang
                dibawa truk.
              </Text>
            </View>
          ) : (
            lineItems.map((item) => {
              const activeBaseQty = roundQty(
                (receiveMode === 'DRAFT' ? item.qty_expected_unit : item.qty_received_unit) *
                  item.conversion_factor
              );

              return (
                <View
                  key={item.variant_id}
                  style={[
                    styles.itemCard,
                    {
                      backgroundColor: colors.surfaceAlt,
                      borderColor:
                        item.qty_rejected_base > 0 ? colors.dangerBorder : colors.borderStrong,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={styles.itemHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.itemTitle, { color: colors.text }]}>
                        {item.product_name} — {item.variant_name}
                      </Text>
                      <Text style={[styles.itemSub, { color: colors.textMuted }]}>
                        SKU: {item.sku} •{' '}
                        {item.barcode ? `Barcode: ${item.barcode}` : 'Non-Barcode'}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => removeLineItem(item.variant_id)}
                      style={styles.removeBtn}
                    >
                      <Ionicons name="trash-outline" size={20} color={colors.danger} />
                    </Pressable>
                  </View>

                  {/* Unit Selector Chips */}
                  {item.units.length > 1 ? (
                    <View style={styles.unitChipsWrap}>
                      <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                        Satuan Pengiriman:
                      </Text>
                      <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={styles.unitChipsRow}
                      >
                        {item.units.map((u) => {
                          const active = u.unit_name === item.selected_unit_name;
                          const cf = parseDecimal(u.conversion_factor, 1) || 1;
                          return (
                            <Pressable
                              key={u.id || u.unit_name}
                              onPress={() => {
                                triggerFieldFeedback('tap');
                                updateLineItem(item.variant_id, (prev) => ({
                                  ...prev,
                                  selected_unit_name: u.unit_name,
                                  conversion_factor: cf,
                                }));
                              }}
                              style={[
                                styles.unitChip,
                                {
                                  backgroundColor: active ? colors.primary : colors.surface,
                                  borderColor: active ? colors.primary : colors.borderStrong,
                                  borderWidth: colors.borderWidth,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.unitChipText,
                                  { color: active ? colors.primaryText : colors.text },
                                ]}
                              >
                                {u.unit_name}
                                {cf !== 1 ? ` (×${formatQty(cf)})` : ''}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </ScrollView>
                    </View>
                  ) : null}

                  <QuantityStepper
                    label={
                      receiveMode === 'DRAFT'
                        ? `Qty Surat Jalan (${item.selected_unit_name})`
                        : `Qty Bagus Diterima Masuk Rak (${item.selected_unit_name})`
                    }
                    unitLabel={item.selected_unit_name}
                    value={
                      receiveMode === 'DRAFT' ? item.qty_expected_unit : item.qty_received_unit
                    }
                    onChange={(val) =>
                      updateLineItem(item.variant_id, (prev) =>
                        receiveMode === 'DRAFT'
                          ? { ...prev, qty_expected_unit: val }
                          : { ...prev, qty_received_unit: val }
                      )
                    }
                    min={0}
                  />

                  {item.conversion_factor !== 1 ? (
                    <Text style={[styles.convNote, { color: colors.primary }]}>
                      Setara satuan dasar: {formatQty(activeBaseQty)} {item.base_unit_name}
                    </Text>
                  ) : null}

                  {receiveMode === 'DIRECT' ? (
                    <View style={[styles.rejectSection, { borderTopColor: colors.border }]}>
                      <QuantityStepper
                        label={`Qty Rusak / Ditolak di Truk (${item.base_unit_name})`}
                        unitLabel={item.base_unit_name}
                        value={item.qty_rejected_base}
                        onChange={(val) =>
                          updateLineItem(item.variant_id, (prev) => ({
                            ...prev,
                            qty_rejected_base: val,
                          }))
                        }
                        min={0}
                      />
                      {item.qty_rejected_base > 0 ? (
                        <View style={{ gap: 6 }}>
                          <Text style={[styles.rejectInfo, { color: colors.danger }]}>
                            Barang ditolak di truk tidak menambah maupun memotong stok rak yang
                            ada.
                          </Text>
                          <TextInput
                            value={item.rejection_reason}
                            onChangeText={(txt) =>
                              updateLineItem(item.variant_id, (prev) => ({
                                ...prev,
                                rejection_reason: txt,
                              }))
                            }
                            placeholder="Wajib isi alasan tolak (mis: 3 sak semen basah di truk)"
                            placeholderTextColor={colors.textMuted}
                            style={[
                              styles.input,
                              {
                                backgroundColor: colors.surface,
                                borderColor: colors.dangerBorder,
                                borderWidth: colors.borderWidth,
                                color: colors.text,
                              },
                            ]}
                          />
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              );
            })
          )}

          {formError ? (
            <View
              style={[
                styles.errorBox,
                {
                  backgroundColor: colors.dangerSoft,
                  borderColor: colors.dangerBorder,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons name="alert-circle" size={18} color={colors.danger} />
              <Text style={[styles.errorText, { color: colors.danger }]}>{formError}</Text>
            </View>
          ) : null}

          <FieldButton
            label={
              receiveMode === 'DIRECT'
                ? 'Simpan & Masukkan Barang Bagus ke Stok'
                : 'Simpan Rencana Penerimaan (Status Menunggu)'
            }
            variant={receiveMode === 'DIRECT' ? 'success' : 'primary'}
            loading={submitting}
            onPress={() => {
              void handleSubmit();
            }}
            icon={
              <Ionicons
                name={
                  receiveMode === 'DIRECT'
                    ? 'checkmark-done-circle-outline'
                    : 'save-outline'
                }
                size={20}
                color={receiveMode === 'DIRECT' ? '#ffffff' : colors.primaryText}
              />
            }
          />
        </View>
      </ScrollView>

      {/* Modal Pilih Supplier */}
      <Modal
        visible={supplierModalOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setSupplierModalOpen(false)}
      >
        <View style={[styles.modalOverlay, { backgroundColor: 'rgba(15, 23, 42, 0.65)' }]}>
          <View
            style={[
              styles.modalSheet,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                Pilih Supplier Pemasok
              </Text>
              <Pressable onPress={() => setSupplierModalOpen(false)}>
                <Ionicons name="close" size={24} color={colors.text} />
              </Pressable>
            </View>
            <TextInput
              value={supplierSearch}
              onChangeText={setSupplierSearch}
              placeholder="Cari nama, kode, atau kota supplier..."
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.borderStrong,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
            />
            {suppliersLoading ? (
              <ActivityIndicator size="large" color={colors.primary} />
            ) : (
              <FlatList
                data={filteredSuppliers}
                keyExtractor={(s) => s.id}
                contentContainerStyle={{ gap: 8, paddingVertical: 8 }}
                renderItem={({ item: s }) => {
                  const active = selectedSupplier?.id === s.id;
                  return (
                    <Pressable
                      onPress={() => {
                        triggerFieldFeedback('tap');
                        setSelectedSupplier(s);
                        setSupplierModalOpen(false);
                      }}
                      style={[
                        styles.supplierRow,
                        {
                          backgroundColor: active ? colors.primarySoft : colors.surfaceAlt,
                          borderColor: active ? colors.primary : colors.border,
                          borderWidth: colors.borderWidth,
                        },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.supplierRowName, { color: colors.text }]}>
                          {s.name}
                        </Text>
                        <Text style={[styles.supplierRowMeta, { color: colors.textMuted }]}>
                          {[s.code, s.city, s.contact_person].filter(Boolean).join(' • ')}
                        </Text>
                      </View>
                      {active ? (
                        <Ionicons name="checkmark-circle" size={22} color={colors.primary} />
                      ) : null}
                    </Pressable>
                  );
                }}
              />
            )}
          </View>
        </View>
      </Modal>

      {/* Modal Cari Katalog Material */}
      <Modal
        visible={catalogModalOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setCatalogModalOpen(false)}
      >
        <View style={[styles.modalOverlay, { backgroundColor: 'rgba(15, 23, 42, 0.65)' }]}>
          <View
            style={[
              styles.modalSheet,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                Tambah Material ke Dokumen
              </Text>
              <Pressable onPress={() => setCatalogModalOpen(false)}>
                <Ionicons name="close" size={24} color={colors.text} />
              </Pressable>
            </View>
            <TextInput
              value={catalogSearch}
              onChangeText={setCatalogSearch}
              placeholder="Ketik nama material, merek, atau ukuran..."
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.borderStrong,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
            />
            {catalogLoading ? (
              <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 16 }} />
            ) : (
              <FlatList
                data={catalogProducts}
                keyExtractor={(p: CatalogProductItem) => p.id}
                contentContainerStyle={{ gap: 10, paddingVertical: 8 }}
                renderItem={({ item: prod }) => {
                  const variants = Array.isArray(prod.variants) ? prod.variants : [];
                  return (
                    <View
                      style={[
                        styles.catalogProdCard,
                        {
                          backgroundColor: colors.surfaceAlt,
                          borderColor: colors.border,
                          borderWidth: colors.borderWidth,
                        },
                      ]}
                    >
                      <Text style={[styles.catalogProdName, { color: colors.text }]}>
                        {prod.name}
                      </Text>
                      {variants.map((v) => (
                        <Pressable
                          key={v.id}
                          onPress={() => {
                            triggerFieldFeedback('tap');
                            addVariantToDraft(
                              { name: prod.name, barcode: prod.barcode },
                              v
                            );
                            setCatalogModalOpen(false);
                          }}
                          style={[
                            styles.catalogVarRow,
                            { borderTopColor: colors.border },
                          ]}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.catalogVarName, { color: colors.text }]}>
                              {v.variant_name}
                            </Text>
                            <Text style={[styles.catalogVarMeta, { color: colors.textMuted }]}>
                              Stok: {formatQty(v.current_stock)} •{' '}
                              {v.barcode ? `Barcode: ${v.barcode}` : 'Non-Barcode'}
                            </Text>
                          </View>
                          <Ionicons name="add-circle" size={24} color={colors.primary} />
                        </Pressable>
                      ))}
                    </View>
                  );
                }}
              />
            )}
          </View>
        </View>
      </Modal>

      <WarehouseBarcodeScanner
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        title="Scan Barcode Material di Truk"
        subtitle="Arahkan kamera ke barcode kemasan untuk menambahkan ke daftar penerimaan"
        onScanned={(res) => {
          void handleBarcodeScanned(res.data);
        }}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, gap: 14, paddingBottom: 36 },
  card: {
    borderRadius: RADII.xl,
    padding: 15,
    gap: 10,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '900',
  },
  modeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  modeTab: {
    flex: 1,
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
  },
  modeTabText: {
    fontSize: 13,
    fontWeight: '800',
  },
  modeHint: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '800',
  },
  selectorBtn: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 8,
  },
  selectorText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
  },
  twoCols: {
    flexDirection: 'row',
    gap: 10,
  },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    fontSize: 14,
    fontWeight: '600',
  },
  emptyItemsBox: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: RADII.lg,
    padding: 20,
    alignItems: 'center',
    gap: 8,
  },
  emptyItemsText: {
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 18,
    fontWeight: '600',
  },
  itemCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 10,
  },
  itemHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  itemTitle: {
    fontSize: 14,
    fontWeight: '800',
  },
  itemSub: {
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
  },
  removeBtn: {
    padding: 6,
  },
  unitChipsWrap: {
    gap: 6,
  },
  unitChipsRow: {
    gap: 8,
  },
  unitChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: RADII.pill,
  },
  unitChipText: {
    fontSize: 12,
    fontWeight: '800',
  },
  convNote: {
    fontSize: 12,
    fontWeight: '800',
  },
  rejectSection: {
    borderTopWidth: 1,
    paddingTop: 10,
    gap: 8,
  },
  rejectInfo: {
    fontSize: 11,
    fontWeight: '700',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.lg,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalSheet: {
    height: '82%',
    borderTopLeftRadius: RADII.xl,
    borderTopRightRadius: RADII.xl,
    padding: 16,
    gap: 12,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '900',
  },
  supplierRow: {
    padding: 12,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  supplierRowName: {
    fontSize: 14,
    fontWeight: '800',
  },
  supplierRowMeta: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  catalogProdCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 8,
  },
  catalogProdName: {
    fontSize: 14,
    fontWeight: '900',
  },
  catalogVarRow: {
    borderTopWidth: 1,
    paddingTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  catalogVarName: {
    fontSize: 13,
    fontWeight: '800',
  },
  catalogVarMeta: {
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
  },
});

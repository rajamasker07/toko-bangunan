import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { formatQty, parseDecimal, roundQty } from '../../src/utils/decimal';
import { generateIdempotencyKey } from '../../src/utils/idempotency';
import {
  buildGoodsReceiptRejectionWaMessage,
  openWhatsApp,
  pickBestSalesPhone,
} from '../../src/utils/whatsapp';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { QuickBindBarcodeModal } from '../../src/components/operations/QuickBindBarcodeModal';
import { SupplierSalesSheet } from '../../src/components/operations/SupplierSalesSheet';
import { WarehouseBarcodeScanner } from '../../src/components/scanner/WarehouseBarcodeScanner';
import { QuantityStepper } from '../../src/components/ui/QuantityStepper';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type { GoodsReceiptItemRecord } from '../../src/types';

export default function GoodsReceiptDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { can } = useAuth();
  const { colors } = useAppTheme();
  const queryClient = useQueryClient();

  useWarehouseKeepAwake('goods-receipt-detail-screen', true);

  const receiptId = typeof id === 'string' ? id : '';

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['goods-receipt-detail', receiptId],
    queryFn: () => mobileApi.getGoodsReceiptById(receiptId),
    enabled: Boolean(receiptId),
  });

  // State checklist bongkar per item_id
  const [selectedMap, setSelectedMap] = useState<Record<string, boolean>>({});
  const [goodQtyBaseMap, setGoodQtyBaseMap] = useState<Record<string, number>>({});
  const [rejectedQtyBaseMap, setRejectedQtyBaseMap] = useState<Record<string, number>>({});
  const [rejectionReasonMap, setRejectionReasonMap] = useState<Record<string, string>>({});

  // Info sesi bongkar
  const [sessionDriverName, setSessionDriverName] = useState('');
  const [sessionVehiclePlate, setSessionVehiclePlate] = useState('');
  const [sessionDeliveryNote, setSessionDeliveryNote] = useState('');
  const [sessionNotes, setSessionNotes] = useState('');

  // Status & feedback
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);

  // Modals: Scanner di dok, Quick Bind Barcode (B2), Sales Sheet, Close Partial / Cancel
  const [dockScannerOpen, setDockScannerOpen] = useState(false);
  const [bindTarget, setBindTarget] = useState<GoodsReceiptItemRecord | null>(null);
  const [salesSheetOpen, setSalesSheetOpen] = useState(false);
  const [closePartialModalOpen, setClosePartialModalOpen] = useState(false);
  const [closePartialNotes, setClosePartialNotes] = useState('');
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [actionSubmitting, setActionSubmitting] = useState(false);

  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey('gr-receive'));
  const lastFingerprintRef = useRef<string>('');

  const items = useMemo(() => (Array.isArray(data?.items) ? data.items : []), [data?.items]);
  const events = useMemo(() => (Array.isArray(data?.events) ? data.events : []), [data?.events]);
  const activeSales = useMemo(
    () => (Array.isArray(data?.active_sales) ? data.active_sales : []),
    [data?.active_sales]
  );

  const receivableItems = useMemo(
    () => items.filter((it) => parseDecimal(it.remaining_base, 0) > 0),
    [items]
  );

  const rejectedItemsList = useMemo(
    () => items.filter((it) => parseDecimal(it.qty_rejected_base, 0) > 0),
    [items]
  );

  useEffect(() => {
    if (!data) return;
    setSessionDriverName((prev) => prev || data.driver_name || '');
    setSessionVehiclePlate((prev) => prev || data.vehicle_plate || '');
    setSessionDeliveryNote((prev) => prev || data.delivery_note_no || '');

    setSelectedMap((prev) => {
      const next: Record<string, boolean> = {};
      for (const it of receivableItems) {
        next[it.id] = prev[it.id] ?? false;
      }
      return next;
    });

    setGoodQtyBaseMap((prev) => {
      const next: Record<string, number> = {};
      for (const it of receivableItems) {
        const rem = parseDecimal(it.remaining_base, 0);
        const cur = prev[it.id];
        next[it.id] = cur !== undefined ? Math.min(cur, rem) : rem;
      }
      return next;
    });

    setRejectedQtyBaseMap((prev) => {
      const next: Record<string, number> = {};
      for (const it of receivableItems) {
        next[it.id] = prev[it.id] ?? 0;
      }
      return next;
    });
  }, [data, receivableItems]);

  const handleSelectAllGoodRemaining = () => {
    triggerFieldFeedback('tap');
    const nextSel: Record<string, boolean> = {};
    const nextGood: Record<string, number> = {};
    const nextRej: Record<string, number> = {};
    for (const it of receivableItems) {
      nextSel[it.id] = true;
      nextGood[it.id] = parseDecimal(it.remaining_base, 0);
      nextRej[it.id] = 0;
    }
    setSelectedMap(nextSel);
    setGoodQtyBaseMap(nextGood);
    setRejectedQtyBaseMap(nextRej);
    setFormError(null);
  };

  const handleDockScanBarcode = async (rawCode: string) => {
    setDockScannerOpen(false);
    const clean = rawCode.trim().toLowerCase();
    if (!clean) return;

    const matched = items.find(
      (it) =>
        (it.effective_barcode && it.effective_barcode.trim().toLowerCase() === clean) ||
        (it.barcode && it.barcode.trim().toLowerCase() === clean) ||
        (it.variant_sku && it.variant_sku.trim().toLowerCase() === clean)
    );

    if (matched) {
      await triggerFieldFeedback('success');
      const rem = parseDecimal(matched.remaining_base, 0);
      if (rem > 0) {
        setSelectedMap((prev) => ({ ...prev, [matched.id]: true }));
        setSuccessToast(
          `Cocok: ${matched.product_name} — ${matched.variant_name} dicentang siap bongkar.`
        );
      } else {
        setSuccessToast(
          `${matched.product_name} — ${matched.variant_name} sudah selesai dibongkar penuh.`
        );
      }
    } else {
      await triggerFieldFeedback('warning');
      setFormError(
        `Barcode "${rawCode}" tidak ditemukan di daftar surat jalan ini. Jika kemasan baru belum ber-barcode, gunakan tombol "Tautkan Barcode" pada item terkait.`
      );
    }
  };

  const selectedPayloadItems = useMemo(() => {
    return receivableItems
      .filter((it) => selectedMap[it.id])
      .map((it) => ({
        item_id: it.id,
        product_name: it.product_name,
        variant_name: it.variant_name,
        base_unit_name: it.base_unit_name,
        remaining_base: parseDecimal(it.remaining_base, 0),
        qty_received_base: roundQty(goodQtyBaseMap[it.id] ?? 0),
        qty_rejected_base: roundQty(rejectedQtyBaseMap[it.id] ?? 0),
        rejection_reason: (rejectionReasonMap[it.id] || '').trim(),
      }))
      .filter((it) => it.qty_received_base > 0 || it.qty_rejected_base > 0);
  }, [receivableItems, selectedMap, goodQtyBaseMap, rejectedQtyBaseMap, rejectionReasonMap]);

  const handleSubmitReceive = async () => {
    if (!data) return;
    setFormError(null);
    setSuccessToast(null);

    if (selectedPayloadItems.length === 0) {
      setFormError('Centang minimal 1 barang dengan jumlah diterima atau ditolak > 0.');
      await triggerFieldFeedback('warning');
      return;
    }

    for (const row of selectedPayloadItems) {
      const totalRow = roundQty(row.qty_received_base + row.qty_rejected_base);
      if (totalRow > row.remaining_base) {
        setFormError(
          `Total diterima + ditolak (${formatQty(totalRow)} ${row.base_unit_name}) pada "${row.product_name}" melebihi sisa surat jalan (${formatQty(row.remaining_base)} ${row.base_unit_name}).`
        );
        await triggerFieldFeedback('warning');
        return;
      }
      if (row.qty_rejected_base > 0 && !row.rejection_reason) {
        setFormError(
          `Wajib isi alasan penolakan untuk barang rusak pada "${row.product_name} — ${row.variant_name}".`
        );
        await triggerFieldFeedback('warning');
        return;
      }
    }

    const payload = {
      driver_name: sessionDriverName.trim() || undefined,
      vehicle_plate: sessionVehiclePlate.trim().toUpperCase() || undefined,
      delivery_note_no: sessionDeliveryNote.trim() || undefined,
      notes: sessionNotes.trim() || undefined,
      items: selectedPayloadItems.map((it) => ({
        item_id: it.item_id,
        qty_received_base: it.qty_received_base,
        qty_rejected_base: it.qty_rejected_base,
        rejection_reason: it.qty_rejected_base > 0 ? it.rejection_reason : undefined,
      })),
    };

    const fingerprint = JSON.stringify({ receiptId: data.id, ...payload });
    if (lastFingerprintRef.current && lastFingerprintRef.current !== fingerprint) {
      idempotencyKeyRef.current = generateIdempotencyKey('gr-receive');
    }
    lastFingerprintRef.current = fingerprint;

    setSubmitting(true);
    try {
      await mobileApi.receiveGoodsReceipt(data.id, payload, idempotencyKeyRef.current);
      await triggerFieldFeedback('success');

      idempotencyKeyRef.current = generateIdempotencyKey('gr-receive');
      lastFingerprintRef.current = '';
      setSelectedMap({});
      setSessionNotes('');
      setSuccessToast('Bongkar barang berhasil dicatat dan stok bagus telah ditambahkan ke rak.');

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['goods-receipt-detail', receiptId] }),
        queryClient.invalidateQueries({ queryKey: ['goods-receipts-list'] }),
        queryClient.invalidateQueries({ queryKey: ['goods-receipts-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
      ]);
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setFormError(err?.message || 'Gagal memproses bongkar barang. Silakan coba lagi.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendRejectionReportWa = async () => {
    if (!data || rejectedItemsList.length === 0) return;
    await triggerFieldFeedback('tap');

    const primarySales = activeSales[0] || null;
    const bestPhone = primarySales ? pickBestSalesPhone(primarySales)?.number : data.supplier_phone;

    const msg = buildGoodsReceiptRejectionWaMessage({
      salesName: primarySales?.name || data.supplier_contact_person || data.supplier_name,
      receiptCode: data.receipt_code,
      deliveryNoteNo: data.delivery_note_no,
      vehiclePlate: data.vehicle_plate,
      rejectedItems: rejectedItemsList.map((it) => ({
        productName: it.product_name,
        variantName: it.variant_name,
        qtyRejected: formatQty(it.qty_rejected_base),
        unitName: it.base_unit_name,
        reason: it.rejection_reason,
      })),
    });

    if (bestPhone) {
      const opened = await openWhatsApp(bestPhone, msg);
      if (opened) return;
    }

    setSalesSheetOpen(true);
  };

  const handleClosePartial = async () => {
    if (!data) return;
    const clean = closePartialNotes.trim();
    if (!clean) {
      setFormError('Isi catatan alasan penutupan parsial.');
      return;
    }
    setActionSubmitting(true);
    try {
      await mobileApi.closePartialGoodsReceipt(data.id, clean);
      await triggerFieldFeedback('success');
      setClosePartialModalOpen(false);
      setClosePartialNotes('');
      setSuccessToast('Dokumen penerimaan parsial berhasil ditutup.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['goods-receipt-detail', receiptId] }),
        queryClient.invalidateQueries({ queryKey: ['goods-receipts-list'] }),
        queryClient.invalidateQueries({ queryKey: ['goods-receipts-summary'] }),
      ]);
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setFormError(err?.message || 'Gagal menutup dokumen parsial.');
    } finally {
      setActionSubmitting(false);
    }
  };

  const handleCancelReceipt = async () => {
    if (!data) return;
    const clean = cancelReason.trim();
    if (!clean) {
      setFormError('Isi alasan pembatalan dokumen.');
      return;
    }
    setActionSubmitting(true);
    try {
      await mobileApi.cancelGoodsReceipt(data.id, clean);
      await triggerFieldFeedback('success');
      setCancelModalOpen(false);
      setCancelReason('');
      setSuccessToast('Dokumen penerimaan berhasil dibatalkan.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['goods-receipt-detail', receiptId] }),
        queryClient.invalidateQueries({ queryKey: ['goods-receipts-list'] }),
        queryClient.invalidateQueries({ queryKey: ['goods-receipts-summary'] }),
      ]);
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setFormError(err?.message || 'Gagal membatalkan dokumen.');
    } finally {
      setActionSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.muted, { color: colors.textMuted, marginTop: 12 }]}>
          Memuat dokumen penerimaan truk...
        </Text>
      </View>
    );
  }

  if (error || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <Ionicons name="alert-circle-outline" size={44} color={colors.danger} />
        <Text style={[styles.errorTitle, { color: colors.danger }]}>
          {(error as Error)?.message || 'Dokumen penerimaan tidak ditemukan.'}
        </Text>
        <FieldButton
          label="Muat Ulang"
          variant="secondary"
          compact
          onPress={() => {
            void refetch();
          }}
        />
      </View>
    );
  }

  const canAdjustStock = can('stock:adjust');
  const canUpdateProduct = can('products:update');
  const isActiveReceipt = data.status === 'PENDING' || data.status === 'PARTIAL';
  const canReceiveMore = canAdjustStock && isActiveReceipt && receivableItems.length > 0;
  const totalReceived = parseDecimal(data.total_received_base, 0);
  const totalRejected = parseDecimal(data.total_rejected_base, 0);
  const totalExpected = parseDecimal(data.total_expected_base, 0);
  const totalRemaining = parseDecimal(data.total_remaining_base, 0);

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.container, { backgroundColor: colors.bg }]}
    >
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !isLoading}
            onRefresh={() => {
              void refetch();
            }}
            tintColor={colors.primary}
          />
        }
      >
        {successToast ? (
          <View
            style={[
              styles.toastBox,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.successBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="checkmark-circle" size={20} color={colors.success} />
            <Text style={[styles.toastText, { color: colors.success }]}>{successToast}</Text>
          </View>
        ) : null}

        {/* 1. Receipt Header & Progress KPI */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: totalRejected > 0 ? colors.warningBorder : colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.headerRow}>
            <Text style={[styles.code, { color: colors.primary }]}>{data.receipt_code}</Text>
            <View
              style={[
                styles.statusPill,
                {
                  backgroundColor:
                    data.status === 'COMPLETED'
                      ? colors.successSoft
                      : data.status === 'CANCELLED'
                        ? colors.dangerSoft
                        : colors.primarySoft,
                  borderColor:
                    data.status === 'COMPLETED'
                      ? colors.successBorder
                      : data.status === 'CANCELLED'
                        ? colors.dangerBorder
                        : colors.primaryBorder,
                },
              ]}
            >
              <Text
                style={[
                  styles.statusText,
                  {
                    color:
                      data.status === 'COMPLETED'
                        ? colors.success
                        : data.status === 'CANCELLED'
                          ? colors.danger
                          : colors.primary,
                  },
                ]}
              >
                {data.status}
              </Text>
            </View>
          </View>

          <Text style={[styles.supplier, { color: colors.text }]}>{data.supplier_name}</Text>

          <Text style={[styles.muted, { color: colors.textSecondary }]}>
            Surat Jalan: {data.delivery_note_no || '-'}
            {data.purchase_order_no ? ` • PO: ${data.purchase_order_no}` : ''}
          </Text>
          <Text style={[styles.muted, { color: colors.textSecondary }]}>
            Supir: {data.driver_name || '-'} • Plat: {data.vehicle_plate || '-'}
          </Text>
          {data.notes ? (
            <Text style={[styles.muted, { color: colors.textMuted }]}>Catatan: {data.notes}</Text>
          ) : null}

          <View style={styles.kpiGrid}>
            <View style={[styles.kpiBox, { backgroundColor: colors.surfaceAlt }]}>
              <Text style={[styles.kpiVal, { color: colors.text }]}>{formatQty(totalExpected)}</Text>
              <Text style={[styles.kpiLbl, { color: colors.textMuted }]}>Surat Jalan</Text>
            </View>
            <View style={[styles.kpiBox, { backgroundColor: colors.successSoft }]}>
              <Text style={[styles.kpiVal, { color: colors.success }]}>
                +{formatQty(totalReceived)}
              </Text>
              <Text style={[styles.kpiLbl, { color: colors.success }]}>Bagus (Masuk)</Text>
            </View>
            <View style={[styles.kpiBox, { backgroundColor: colors.dangerSoft }]}>
              <Text style={[styles.kpiVal, { color: colors.danger }]}>
                {formatQty(totalRejected)}
              </Text>
              <Text style={[styles.kpiLbl, { color: colors.danger }]}>Ditolak Truk</Text>
            </View>
            <View style={[styles.kpiBox, { backgroundColor: colors.warningSoft }]}>
              <Text style={[styles.kpiVal, { color: colors.warning }]}>
                {formatQty(totalRemaining)}
              </Text>
              <Text style={[styles.kpiLbl, { color: colors.warning }]}>Sisa</Text>
            </View>
          </View>

          <View style={styles.headerActionsRow}>
            <FieldButton
              label="Kontak Sales WA"
              variant="outline"
              compact
              style={{ flex: 1 }}
              onPress={() => setSalesSheetOpen(true)}
              icon={<Ionicons name="call-outline" size={18} color={colors.text} />}
            />
            {rejectedItemsList.length > 0 ? (
              <FieldButton
                label="Klaim Tolakan WA"
                variant="danger"
                compact
                style={{ flex: 1 }}
                onPress={() => {
                  void handleSendRejectionReportWa();
                }}
                icon={<Ionicons name="logo-whatsapp" size={18} color="#ffffff" />}
              />
            ) : null}
          </View>
        </View>

        {/* 2. Checklist Bongkar Parsial / Penuh + Quick Bind Barcode (B2 & B3) */}
        {canReceiveMore ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surface,
                borderColor: colors.primaryBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              Checklist Bongkar di Dok ({receivableItems.length} item belum selesai)
            </Text>

            <View style={styles.headerActionsRow}>
              <FieldButton
                label="Scan Barang di Truk"
                variant="primary"
                compact
                style={{ flex: 1 }}
                onPress={() => setDockScannerOpen(true)}
                icon={<Ionicons name="scan-outline" size={18} color={colors.primaryText} />}
              />
              <FieldButton
                label="Terima Semua Sisa"
                variant="secondary"
                compact
                style={{ flex: 1 }}
                onPress={handleSelectAllGoodRemaining}
                icon={<Ionicons name="checkbox-outline" size={18} color={colors.text} />}
              />
            </View>

            {receivableItems.map((item) => {
              const checked = Boolean(selectedMap[item.id]);
              const remBase = parseDecimal(item.remaining_base, 0);
              const baseUnit = item.base_unit_name || item.unit_name || 'Unit';
              const goodVal = goodQtyBaseMap[item.id] ?? remBase;
              const rejVal = rejectedQtyBaseMap[item.id] ?? 0;

              return (
                <View
                  key={item.id}
                  style={[
                    styles.checkCard,
                    {
                      backgroundColor: checked ? colors.primarySoft : colors.surfaceAlt,
                      borderColor: checked ? colors.primaryBorder : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Pressable
                    onPress={() => {
                      triggerFieldFeedback('tap');
                      setSelectedMap((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
                    }}
                    style={styles.checkHeader}
                  >
                    <Ionicons
                      name={checked ? 'checkbox' : 'square-outline'}
                      size={26}
                      color={checked ? colors.primary : colors.textMuted}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.itemName, { color: colors.text }]}>
                        {item.product_name} — {item.variant_name}
                      </Text>
                      <Text style={[styles.muted, { color: colors.textSecondary }]}>
                        Sisa Surat Jalan: {formatQty(remBase)} {baseUnit} (Masuk:{' '}
                        {formatQty(item.qty_received_base)} • Ditolak:{' '}
                        {formatQty(item.qty_rejected_base)})
                      </Text>
                    </View>
                  </Pressable>

                  {/* Quick Bind Barcode Row (B2) */}
                  <View style={styles.barcodeRow}>
                    <View style={styles.barcodeTag}>
                      <Ionicons
                        name="barcode-outline"
                        size={15}
                        color={item.effective_barcode ? colors.textSecondary : colors.warning}
                      />
                      <Text
                        style={[
                          styles.barcodeText,
                          {
                            color: item.effective_barcode ? colors.textSecondary : colors.warning,
                          },
                        ]}
                      >
                        {item.effective_barcode || 'Belum Ada Barcode'}
                      </Text>
                    </View>
                    {canUpdateProduct ? (
                      <Pressable
                        onPress={() => {
                          triggerFieldFeedback('tap');
                          setBindTarget(item);
                        }}
                        style={[
                          styles.bindPill,
                          {
                            backgroundColor: colors.surface,
                            borderColor: colors.primaryBorder,
                            borderWidth: colors.borderWidth,
                          },
                        ]}
                      >
                        <Ionicons name="qr-code-outline" size={14} color={colors.primary} />
                        <Text style={[styles.bindPillText, { color: colors.primary }]}>
                          {item.effective_barcode ? 'Ubah Barcode' : 'Quick Bind Barcode'}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>

                  {checked ? (
                    <View style={styles.steppersWrap}>
                      <QuantityStepper
                        label={`Qty Bagus Masuk Rak (${baseUnit})`}
                        unitLabel={baseUnit}
                        value={goodVal}
                        onChange={(val) =>
                          setGoodQtyBaseMap((prev) => ({
                            ...prev,
                            [item.id]: Math.min(val, remBase),
                          }))
                        }
                        min={0}
                        max={remBase}
                      />

                      <QuantityStepper
                        label={`Qty Rusak Ditolak di Truk (${baseUnit})`}
                        unitLabel={baseUnit}
                        value={rejVal}
                        onChange={(val) =>
                          setRejectedQtyBaseMap((prev) => ({
                            ...prev,
                            [item.id]: Math.min(val, remBase),
                          }))
                        }
                        min={0}
                        max={remBase}
                      />

                      {rejVal > 0 ? (
                        <View style={{ gap: 6 }}>
                          <Text style={[styles.rejectNotice, { color: colors.danger }]}>
                            Penting: Qty rusak yang ditolak di truk tidak akan memotong stok bagus
                            yang sudah ada di rak.
                          </Text>
                          <TextInput
                            value={rejectionReasonMap[item.id] || ''}
                            onChangeText={(txt) =>
                              setRejectionReasonMap((prev) => ({ ...prev, [item.id]: txt }))
                            }
                            placeholder="Wajib isi alasan penolakan (mis: Kemasan pecah di truk)"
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
            })}

            {/* Session Metadata */}
            <View style={[styles.formDivider, { borderTopColor: colors.border }]}>
              <View style={styles.headerActionsRow}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                    Nama Supir
                  </Text>
                  <TextInput
                    value={sessionDriverName}
                    onChangeText={setSessionDriverName}
                    placeholder="Supir truk"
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
                    Plat Truk
                  </Text>
                  <TextInput
                    value={sessionVehiclePlate}
                    onChangeText={setSessionVehiclePlate}
                    autoCapitalize="characters"
                    placeholder="L 8821 UX"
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
                Catatan Sesi Bongkar (Opsional)
              </Text>
              <TextInput
                value={sessionNotes}
                onChangeText={setSessionNotes}
                placeholder="Contoh: Bongkar tahap 1 di dok timur"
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
              label={`Simpan Hasil Bongkar (${selectedPayloadItems.length} Item)`}
              variant="success"
              loading={submitting}
              onPress={() => {
                void handleSubmitReceive();
              }}
              icon={<Ionicons name="checkmark-done-outline" size={20} color="#ffffff" />}
            />
          </View>
        ) : null}

        {/* 3. Full Items Status List + Quick Bind Barcode Access */}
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
            Rincian Seluruh Item Dokumen ({items.length})
          </Text>
          {items.map((item) => {
            const rem = parseDecimal(item.remaining_base, 0);
            const rec = parseDecimal(item.qty_received_base, 0);
            const rej = parseDecimal(item.qty_rejected_base, 0);
            const exp = parseDecimal(item.qty_expected_base, 0);
            const unitName = item.base_unit_name || item.unit_name;

            return (
              <View key={item.id} style={[styles.itemRow, { borderTopColor: colors.border }]}>
                <View style={{ flex: 1, gap: 3 }}>
                  <Pressable
                    onPress={() =>
                      router.push(`/v/${encodeURIComponent(item.variant_id)}` as any)
                    }
                  >
                    <Text style={[styles.itemName, { color: colors.text }]}>
                      {item.product_name} — {item.variant_name}
                    </Text>
                  </Pressable>
                  <Text style={[styles.muted, { color: colors.textSecondary }]}>
                    Surat Jalan: {formatQty(exp)} {unitName} • Bagus:{' '}
                    <Text style={{ color: colors.success, fontWeight: '800' }}>
                      +{formatQty(rec)}
                    </Text>
                    {rej > 0 ? (
                      <Text style={{ color: colors.danger, fontWeight: '800' }}>
                        {' '}
                        • Ditolak: {formatQty(rej)}
                      </Text>
                    ) : null}
                  </Text>
                  {item.rejection_reason ? (
                    <Text style={[styles.rejectReasonLine, { color: colors.danger }]}>
                      Alasan Tolak: {item.rejection_reason}
                    </Text>
                  ) : null}
                  <View style={styles.barcodeRow}>
                    <Text style={[styles.muted, { color: colors.textMuted }]}>
                      Barcode: {item.effective_barcode || 'Belum Ada'}
                    </Text>
                    {canUpdateProduct ? (
                      <Pressable
                        onPress={() => {
                          triggerFieldFeedback('tap');
                          setBindTarget(item);
                        }}
                      >
                        <Text style={[styles.linkText, { color: colors.primary }]}>
                          {item.effective_barcode ? 'Ubah Barcode' : '+ Quick Bind Barcode'}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
                <Text
                  style={[
                    styles.remQty,
                    { color: rem <= 0 ? colors.success : colors.warning },
                  ]}
                >
                  {rem <= 0 ? 'Selesai' : `Sisa ${formatQty(rem)}`}
                </Text>
              </View>
            );
          })}
        </View>

        {/* 4. Close Partial / Cancel Document Actions */}
        {canAdjustStock && isActiveReceipt ? (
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
              Penyelesaian Dokumen Khusus
            </Text>
            {data.status === 'PARTIAL' ? (
              <FieldButton
                label="Tutup Parsial (Sisa Surat Jalan Tidak Dikirim)"
                variant="outline"
                compact
                onPress={() => setClosePartialModalOpen(true)}
                icon={<Ionicons name="lock-closed-outline" size={18} color={colors.text} />}
              />
            ) : null}
            {totalReceived <= 0 ? (
              <FieldButton
                label="Batalkan Dokumen Penerimaan"
                variant="danger"
                compact
                onPress={() => setCancelModalOpen(true)}
                icon={<Ionicons name="close-circle-outline" size={18} color="#ffffff" />}
              />
            ) : null}
          </View>
        ) : null}

        {/* 5. Receiving Events History */}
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
            Riwayat Sesi Bongkar ({events.length})
          </Text>
          {events.length === 0 ? (
            <Text style={[styles.muted, { color: colors.textMuted }]}>
              Belum ada sesi bongkar barang yang tercatat pada dokumen ini.
            </Text>
          ) : (
            events.map((ev) => {
              const evItems = Array.isArray(ev.items) ? ev.items : [];
              return (
                <View
                  key={ev.id}
                  style={[
                    styles.eventCard,
                    {
                      backgroundColor: colors.surfaceAlt,
                      borderColor: colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Text style={[styles.eventHeader, { color: colors.text }]}>
                    {new Date(ev.received_at).toLocaleString('id-ID')} • Petugas:{' '}
                    {ev.received_by}
                  </Text>
                  {ev.driver_name || ev.vehicle_plate ? (
                    <Text style={[styles.muted, { color: colors.textMuted }]}>
                      Supir: {ev.driver_name || '-'} • Plat: {ev.vehicle_plate || '-'}
                    </Text>
                  ) : null}
                  {evItems.map((ei, idx) => (
                    <Text
                      key={`${ev.id}-${idx}`}
                      style={[styles.eventItemLine, { color: colors.textSecondary }]}
                    >
                      • {ei.product_name} — {ei.variant_name}:{' '}
                      <Text style={{ color: colors.success, fontWeight: '800' }}>
                        +{formatQty(ei.qty_received_base)} {ei.base_unit_name} bagus
                      </Text>
                      {parseDecimal(ei.qty_rejected_base, 0) > 0 ? (
                        <Text style={{ color: colors.danger, fontWeight: '800' }}>
                          {' '}
                          (Ditolak: {formatQty(ei.qty_rejected_base)} — {ei.rejection_reason})
                        </Text>
                      ) : null}
                    </Text>
                  ))}
                  {ev.notes ? (
                    <Text style={[styles.muted, { color: colors.textMuted }]}>
                      Catatan: {ev.notes}
                    </Text>
                  ) : null}
                </View>
              );
            })
          )}
        </View>
      </ScrollView>

      {/* Quick Bind Barcode Modal (B2) */}
      {bindTarget ? (
        <QuickBindBarcodeModal
          visible={Boolean(bindTarget)}
          onClose={() => setBindTarget(null)}
          variantId={bindTarget.variant_id}
          productName={bindTarget.product_name}
          variantName={bindTarget.variant_name}
          currentBarcode={bindTarget.barcode || bindTarget.effective_barcode}
          onBoundSuccess={({ barcode, productBarcodeSynced }) => {
            setSuccessToast(
              barcode
                ? `Barcode "${barcode}" berhasil ditautkan ke ${bindTarget.product_name} — ${bindTarget.variant_name}${productBarcodeSynced ? ' (tersinkron ke produk induk)' : ''}.`
                : `Barcode varian ${bindTarget.variant_name} dikosongkan.`
            );
            void refetch();
            void queryClient.invalidateQueries({
              queryKey: ['variant-detail', bindTarget.variant_id],
            });
          }}
        />
      ) : null}

      {/* Supplier Sales Sheet */}
      <SupplierSalesSheet
        visible={salesSheetOpen}
        onClose={() => setSalesSheetOpen(false)}
        supplierId={data.supplier_id}
        supplierName={data.supplier_name}
        productName={`Dokumen ${data.receipt_code}`}
        variantName={data.delivery_note_no ? `SJ: ${data.delivery_note_no}` : 'Penerimaan Truk'}
        currentStockText={`Diterima: ${formatQty(totalReceived)}, Ditolak: ${formatQty(totalRejected)}`}
      />

      {/* Dock Barcode Scanner */}
      <WarehouseBarcodeScanner
        visible={dockScannerOpen}
        onClose={() => setDockScannerOpen(false)}
        title="Scan Barang di Dok Bongkar"
        subtitle="Arahkan kamera ke barcode kemasan untuk mencentang item di surat jalan"
        onScanned={(res) => {
          void handleDockScanBarcode(res.data);
        }}
      />

      {/* Close Partial Modal */}
      <Modal
        visible={closePartialModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setClosePartialModalOpen(false)}
      >
        <View style={[styles.modalOverlay, { backgroundColor: 'rgba(15, 23, 42, 0.65)' }]}>
          <View
            style={[
              styles.dialogBox,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              Tutup Penerimaan Parsial
            </Text>
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              Gunakan ini bila sisa barang di surat jalan tidak jadi dikirimkan oleh supplier.
              Stok yang sudah diterima tetap tersimpan.
            </Text>
            <TextInput
              value={closePartialNotes}
              onChangeText={setClosePartialNotes}
              placeholder="Wajib isi alasan penutupan parsial..."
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
            <View style={styles.headerActionsRow}>
              <FieldButton
                label="Batal"
                variant="outline"
                compact
                style={{ flex: 1 }}
                onPress={() => setClosePartialModalOpen(false)}
              />
              <FieldButton
                label="Tutup Parsial"
                variant="primary"
                compact
                style={{ flex: 1 }}
                loading={actionSubmitting}
                onPress={() => {
                  void handleClosePartial();
                }}
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* Cancel Receipt Modal */}
      <Modal
        visible={cancelModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setCancelModalOpen(false)}
      >
        <View style={[styles.modalOverlay, { backgroundColor: 'rgba(15, 23, 42, 0.65)' }]}>
          <View
            style={[
              styles.dialogBox,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.danger }]}>
              Batalkan Dokumen Penerimaan
            </Text>
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              Dokumen ini belum memiliki stok masuk dan akan ditandai DIBATALKAN.
            </Text>
            <TextInput
              value={cancelReason}
              onChangeText={setCancelReason}
              placeholder="Wajib isi alasan pembatalan..."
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
            <View style={styles.headerActionsRow}>
              <FieldButton
                label="Kembali"
                variant="outline"
                compact
                style={{ flex: 1 }}
                onPress={() => setCancelModalOpen(false)}
              />
              <FieldButton
                label="Ya, Batalkan"
                variant="danger"
                compact
                style={{ flex: 1 }}
                loading={actionSubmitting}
                onPress={() => {
                  void handleCancelReceipt();
                }}
              />
            </View>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, gap: 14, paddingBottom: 36 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
  },
  toastBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.lg,
  },
  toastText: { flex: 1, fontSize: 12, fontWeight: '800', lineHeight: 18 },
  card: {
    borderRadius: RADII.xl,
    padding: 15,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  code: { fontSize: 16, fontWeight: '900' },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  statusText: { fontSize: 11, fontWeight: '900' },
  supplier: { fontSize: 18, fontWeight: '800' },
  sectionTitle: { fontSize: 15, fontWeight: '900' },
  kpiGrid: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 4,
  },
  kpiBox: {
    flex: 1,
    borderRadius: RADII.lg,
    paddingVertical: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
  },
  kpiVal: { fontSize: 15, fontWeight: '900' },
  kpiLbl: { fontSize: 10, fontWeight: '800', marginTop: 2 },
  headerActionsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  checkCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 10,
  },
  checkHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: MIN_TOUCH_SIZE,
  },
  barcodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  barcodeTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  barcodeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  bindPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.pill,
  },
  bindPillText: {
    fontSize: 11,
    fontWeight: '800',
  },
  steppersWrap: {
    gap: 10,
    paddingTop: 4,
  },
  rejectNotice: {
    fontSize: 11,
    fontWeight: '700',
    lineHeight: 16,
  },
  formDivider: {
    borderTopWidth: 1,
    paddingTop: 10,
    gap: 8,
  },
  fieldLabel: { fontSize: 12, fontWeight: '800' },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    fontSize: 14,
    fontWeight: '600',
  },
  itemRow: {
    borderTopWidth: 1,
    paddingTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  itemName: { fontSize: 14, fontWeight: '800' },
  rejectReasonLine: { fontSize: 11, fontWeight: '700' },
  linkText: { fontSize: 12, fontWeight: '800' },
  remQty: { fontSize: 12, fontWeight: '900' },
  eventCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 6,
  },
  eventHeader: { fontSize: 13, fontWeight: '800' },
  eventItemLine: { fontSize: 12, lineHeight: 18 },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.lg,
  },
  errorText: { flex: 1, fontSize: 12, fontWeight: '700' },
  muted: { fontSize: 12, fontWeight: '600' },
  errorTitle: { fontSize: 15, fontWeight: '700', textAlign: 'center' },
  modalOverlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  dialogBox: {
    width: '100%',
    maxWidth: 400,
    borderRadius: RADII.xl,
    padding: 18,
    gap: 12,
  },
});

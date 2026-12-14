import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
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
import { useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { useActiveSite } from '../../context/ActiveSiteContext';
import { useOfflineSync } from '../../context/OfflineSyncContext';
import { useWarehouseKeepAwake } from '../../hooks/useWarehouseKeepAwake';
import { isNetworkOfflineError, mobileApi } from '../../services/apiClient';
import { extractConflictDetails } from '../../offline/syncEngine';
import { ConflictResolutionModal } from '../offline/ConflictResolutionModal';
import { QuantityStepper } from '../ui/QuantityStepper';
import { FieldButton } from '../ui/FieldButton';
import { formatQty, parseDecimal, roundQty } from '../../utils/decimal';
import { getVariantSiteStock } from '../../utils/siteStock';
import { convertFromUnit, sumMixedUnitQuantities } from '../../utils/unitConversion';
import { generateIdempotencyKey } from '../../utils/idempotency';
import { triggerFieldFeedback } from '../../utils/feedback';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import type {
  AdjustStockRequest,
  AdjustStockResponse,
  CreateGoodsIssueRequest,
  GoodsIssueDetailPayload,
  GoodsIssueType,
  ManualStockActionType,
  StockAdjustmentMode,
  SyncOutboxItem,
  VariantDetailPayload,
} from '../../types';

export type StockOperationTab = 'outbound' | 'inbound' | 'opname' | 'issue';

interface StockOperationModalProps {
  visible: boolean;
  initialTab?: StockOperationTab;
  variant: VariantDetailPayload;
  onClose: () => void;
  onSuccess?: (result: AdjustStockResponse) => void;
  onOutboundSuccess?: (issue: GoodsIssueDetailPayload) => void;
  onQueuedOffline?: (outboxItem: SyncOutboxItem) => void;
}

const OUTBOUND_TYPE_OPTIONS: Array<{ key: GoodsIssueType; label: string }> = [
  { key: 'SALE_MANUAL', label: 'Penjualan Manual' },
  { key: 'PROJECT_DELIVERY', label: 'Kirim Proyek' },
  { key: 'INTERNAL_USE', label: 'Internal' },
  { key: 'SAMPLE_PROMO', label: 'Sampel/Promo' },
];

type IssueSubAction = 'DAMAGED_EXPIRED' | 'RETURN_OUT' | 'RETURN_IN';

const ISSUE_ACTIONS: Array<{
  key: IssueSubAction;
  label: string;
  mode: StockAdjustmentMode;
  defaultNote: string;
}> = [
  {
    key: 'DAMAGED_EXPIRED',
    label: 'Rusak / Pecah',
    mode: 'SUBTRACT',
    defaultNote: 'Barang rusak / pecah di rak gudang',
  },
  {
    key: 'RETURN_OUT',
    label: 'Retur Supplier',
    mode: 'SUBTRACT',
    defaultNote: 'Retur barang cacat ke supplier',
  },
  {
    key: 'RETURN_IN',
    label: 'Retur Pelanggan',
    mode: 'ADD',
    defaultNote: 'Retur barang dari pelanggan (kondisi layak jual)',
  },
];

const QUICK_OPNAME_NOTES = [
  'Hasil stock opname lapangan',
  'Koreksi selisih hitung rak',
  'Verifikasi stok harian',
];

export const StockOperationModal: React.FC<StockOperationModalProps> = ({
  visible,
  initialTab = 'inbound',
  variant,
  onClose,
  onSuccess,
  onOutboundSuccess,
  onQueuedOffline,
}) => {
  const { colors } = useAppTheme();
  const { activeSiteId, activeSite } = useActiveSite();
  const { isOffline, enqueueStockAdjust, enqueueGoodsIssueCreate, resolveConflict } =
    useOfflineSync();
  const queryClient = useQueryClient();
  const [conflictOutboxItem, setConflictOutboxItem] = useState<SyncOutboxItem | null>(null);

  useWarehouseKeepAwake('stock-operation-modal', visible);

  const sortedUnits = useMemo(
    () =>
      [...(variant.units || [])].sort((a, b) => {
        if (a.is_base_unit !== b.is_base_unit) return a.is_base_unit ? -1 : 1;
        return parseDecimal(a.conversion_factor, 1) - parseDecimal(b.conversion_factor, 1);
      }),
    [variant.units]
  );

  const baseUnit = useMemo(
    () => sortedUnits.find((u) => u.is_base_unit) || sortedUnits[0] || null,
    [sortedUnits]
  );
  const baseUnitName = baseUnit?.unit_name || 'Unit';

  const resolvedSiteStock = useMemo(
    () => getVariantSiteStock(variant, activeSiteId),
    [variant, activeSiteId]
  );
  const currentStock = resolvedSiteStock.currentStock;
  const reservedStock = resolvedSiteStock.reservedStock;

  const [activeTab, setActiveTab] = useState<StockOperationTab>(initialTab);
  const [outboundType, setOutboundType] = useState<GoodsIssueType>('SALE_MANUAL');
  const [recipientName, setRecipientName] = useState('');
  const [inboundUseMixed, setInboundUseMixed] = useState(false);
  const [selectedUnitId, setSelectedUnitId] = useState<string>(baseUnit?.id || '');
  const [singleQty, setSingleQty] = useState<number>(1);
  const [mixedEntries, setMixedEntries] = useState<Record<string, number>>({});
  const [issueAction, setIssueAction] = useState<IssueSubAction>('DAMAGED_EXPIRED');
  const [referenceNo, setReferenceNo] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Kunci idempotency stabil per isi draf payload agar retry saat Wi-Fi putus tidak menggandakan mutasi
  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey('restock'));
  const lastFingerprintRef = useRef<string>('');

  useEffect(() => {
    if (visible) {
      setActiveTab(initialTab);
      setOutboundType('SALE_MANUAL');
      setRecipientName('');
      setInboundUseMixed(false);
      setSelectedUnitId(baseUnit?.id || '');
      setSingleQty(initialTab === 'opname' ? currentStock : 1);
      setMixedEntries(baseUnit ? { [baseUnit.id]: initialTab === 'opname' ? currentStock : 0 } : {});
      setIssueAction('DAMAGED_EXPIRED');
      setReferenceNo('');
      setErrorMsg(null);

      if (initialTab === 'outbound') {
        setNotes('Barang keluar gudang');
      } else if (initialTab === 'inbound') {
        setNotes('Penerimaan barang masuk dari supplier');
      } else if (initialTab === 'opname') {
        setNotes('Hasil stock opname lapangan');
      } else {
        setNotes(ISSUE_ACTIONS[0].defaultNote);
      }

      idempotencyKeyRef.current = generateIdempotencyKey(
        initialTab === 'outbound'
          ? 'outbound'
          : initialTab === 'inbound'
            ? 'restock'
            : initialTab === 'opname'
              ? 'opname'
              : 'adjust'
      );
      lastFingerprintRef.current = '';
    }
  }, [visible, initialTab, baseUnit, currentStock]);

  const handleTabSwitch = (nextTab: StockOperationTab) => {
    triggerFieldFeedback('tap');
    setActiveTab(nextTab);
    setErrorMsg(null);
    if (nextTab === 'outbound') {
      setInboundUseMixed(false);
      setSingleQty(1);
      setNotes('Barang keluar gudang');
    } else if (nextTab === 'inbound') {
      setInboundUseMixed(false);
      setSingleQty(1);
      setNotes('Penerimaan barang masuk dari supplier');
    } else if (nextTab === 'opname') {
      setMixedEntries(baseUnit ? { [baseUnit.id]: currentStock } : {});
      setNotes('Hasil stock opname lapangan');
    } else {
      setSingleQty(1);
      const selectedIssue = ISSUE_ACTIONS.find((a) => a.key === issueAction) || ISSUE_ACTIONS[0];
      setNotes(selectedIssue.defaultNote);
    }
  };

  // Hitung qty dasar sesuai tab & mode
  const computedSummary = useMemo(() => {
    if (activeTab === 'opname') {
      return sumMixedUnitQuantities(mixedEntries, sortedUnits);
    }
    if (activeTab === 'inbound' && inboundUseMixed) {
      return sumMixedUnitQuantities(mixedEntries, sortedUnits);
    }
    return convertFromUnit(singleQty, selectedUnitId || baseUnit?.id || null, sortedUnits);
  }, [activeTab, inboundUseMixed, mixedEntries, singleQty, selectedUnitId, baseUnit, sortedUnits]);

  const baseAmount = computedSummary.baseQty;

  // Tentukan mode & movement_type backend + proyeksi stok baru
  const { adjustmentMode, movementType, projectedStock, deltaStock } = useMemo<{
    adjustmentMode: StockAdjustmentMode;
    movementType: ManualStockActionType;
    projectedStock: number;
    deltaStock: number;
  }>(() => {
    if (activeTab === 'outbound') {
      const next = roundQty(currentStock - baseAmount);
      return {
        adjustmentMode: 'SUBTRACT',
        movementType: 'SALE_DEDUCT',
        projectedStock: next,
        deltaStock: roundQty(-baseAmount),
      };
    }
    if (activeTab === 'inbound') {
      const next = roundQty(currentStock + baseAmount);
      return {
        adjustmentMode: 'ADD',
        movementType: 'PURCHASE_RESTOCK',
        projectedStock: next,
        deltaStock: baseAmount,
      };
    }
    if (activeTab === 'opname') {
      const next = roundQty(baseAmount);
      return {
        adjustmentMode: 'SET',
        movementType: 'STOCK_OPNAME',
        projectedStock: next,
        deltaStock: roundQty(next - currentStock),
      };
    }
    const actionMeta = ISSUE_ACTIONS.find((a) => a.key === issueAction) || ISSUE_ACTIONS[0];
    if (actionMeta.mode === 'ADD') {
      const next = roundQty(currentStock + baseAmount);
      return {
        adjustmentMode: 'ADD',
        movementType: actionMeta.key,
        projectedStock: next,
        deltaStock: baseAmount,
      };
    }
    const next = roundQty(currentStock - baseAmount);
    return {
      adjustmentMode: 'SUBTRACT',
      movementType: actionMeta.key,
      projectedStock: next,
      deltaStock: roundQty(-baseAmount),
    };
  }, [activeTab, baseAmount, currentStock, issueAction]);

  const violatesReservedGuardrail = projectedStock < reservedStock;
  const violatesNegativeStock = projectedStock < 0;

  // Bangun keterangan satuan sumber agar jejak audit catatan makin informatif
  const buildFinalNotes = (): string => {
    const trimmed = notes.trim();
    if (!trimmed) return '';
    if (activeTab === 'inbound' && !inboundUseMixed && computedSummary.sourceUnit && !computedSummary.sourceUnit.is_base_unit) {
      const unitInfo = `(${formatQty(singleQty)} ${computedSummary.sourceUnit.unit_name} = ${formatQty(baseAmount)} ${baseUnitName})`;
      if (!trimmed.includes(computedSummary.sourceUnit.unit_name)) {
        return `${trimmed} ${unitInfo}`;
      }
    }
    return trimmed;
  };

  const handleSubmit = async () => {
    setErrorMsg(null);

    if (adjustmentMode !== 'SET' && baseAmount <= 0) {
      setErrorMsg('Jumlah barang harus lebih besar dari 0.');
      await triggerFieldFeedback('warning');
      return;
    }

    if (violatesNegativeStock) {
      setErrorMsg('Stok akhir tidak boleh bernilai negatif.');
      await triggerFieldFeedback('error');
      return;
    }

    if (violatesReservedGuardrail) {
      setErrorMsg(
        `Stok akhir (${formatQty(projectedStock)} ${baseUnitName}) tidak boleh kurang dari stok Ditahan/Titipan (${formatQty(reservedStock)} ${baseUnitName}).`
      );
      await triggerFieldFeedback('error');
      return;
    }

    const finalNotes = buildFinalNotes();
    if (!finalNotes && activeTab !== 'outbound') {
      setErrorMsg('Catatan alasan penyesuaian stok wajib diisi.');
      await triggerFieldFeedback('warning');
      return;
    }

    // Issue #22: Alur Barang Keluar Cepat (membuat dokumen resmi OUT-... + dukung antrean offline FIFO)
    if (activeTab === 'outbound') {
      const chosenUnit =
        sortedUnits.find((u) => u.id === selectedUnitId) || baseUnit;
      const unitName = chosenUnit?.unit_name || baseUnitName;
      const convFactor = parseDecimal(chosenUnit?.conversion_factor, 1);
      const outPayload: CreateGoodsIssueRequest = {
        issue_type: outboundType,
        site_id: activeSiteId || undefined,
        recipient_name: recipientName.trim() || undefined,
        manual_invoice_no: referenceNo.trim() || undefined,
        notes: finalNotes || undefined,
        items: [
          {
            variant_id: variant.id,
            unit_name: unitName,
            conversion_factor: convFactor,
            qty_input: roundQty(singleQty),
            qty_base: roundQty(baseAmount),
          },
        ],
      };

      const fp = JSON.stringify(outPayload);
      if (lastFingerprintRef.current && lastFingerprintRef.current !== fp) {
        idempotencyKeyRef.current = generateIdempotencyKey('outbound');
      }
      lastFingerprintRef.current = fp;

      const entityLabel = `${variant.product.name} — ${variant.variant_name}`;
      const summaryText = `Keluar -${formatQty(singleQty)} ${unitName} (${formatQty(baseAmount)} ${baseUnitName})`;

      const queueOutboundOffline = async () => {
        const queued = await enqueueGoodsIssueCreate({
          payload: outPayload,
          idempotencyKey: idempotencyKeyRef.current,
          entityLabel,
          summaryText,
        });
        await triggerFieldFeedback('success');
        idempotencyKeyRef.current = generateIdempotencyKey('outbound');
        lastFingerprintRef.current = '';
        onQueuedOffline?.(queued);
        onClose();
      };

      setSubmitting(true);
      try {
        if (isOffline) {
          await queueOutboundOffline();
          return;
        }
        const createdIssue = await mobileApi.createGoodsIssue(outPayload, idempotencyKeyRef.current);
        await triggerFieldFeedback('success');
        idempotencyKeyRef.current = generateIdempotencyKey('outbound');
        lastFingerprintRef.current = '';

        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['variant-detail', variant.id] }),
          queryClient.invalidateQueries({ queryKey: ['variant-movements', variant.id] }),
          queryClient.invalidateQueries({ queryKey: ['catalog-products'] }),
          queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
          queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
          queryClient.invalidateQueries({ queryKey: ['goods-issues-list'] }),
          queryClient.invalidateQueries({ queryKey: ['goods-issues-summary'] }),
        ]);

        onOutboundSuccess?.(createdIssue);
        onClose();
      } catch (err: any) {
        if (isNetworkOfflineError(err)) {
          await queueOutboundOffline();
          return;
        }
        await triggerFieldFeedback('error');
        setErrorMsg(err?.message || 'Gagal mencatat barang keluar. Silakan coba lagi.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const payload: AdjustStockRequest = {
      variant_id: variant.id,
      site_id: activeSiteId || undefined,
      adjustment_mode: adjustmentMode,
      amount: baseAmount,
      movement_type: movementType,
      reference_no: referenceNo.trim() || undefined,
      notes: finalNotes,
      // Issue #20: sertakan expected_previous_stock pada mode opname (SET) agar
      // tidak menimpa transaksi kasir secara diam-diam jika stok server berubah
      ...(adjustmentMode === 'SET' ? { expected_previous_stock: currentStock } : {}),
    };

    const entityLabel = `${variant.product.name} — ${variant.variant_name}`;
    const summaryText =
      adjustmentMode === 'SET'
        ? `Opname: ${formatQty(currentStock)} → ${formatQty(baseAmount)} ${baseUnitName}`
        : adjustmentMode === 'ADD'
          ? `+${formatQty(baseAmount)} ${baseUnitName} (${movementType})`
          : `-${formatQty(baseAmount)} ${baseUnitName} (${movementType})`;

    const localSnapshot = {
      current_stock: currentStock,
      reserved_stock: reservedStock,
      base_unit_name: baseUnitName,
      product_name: variant.product.name,
      variant_name: variant.variant_name,
      sku: variant.sku,
    };

    // Jika payload berubah dibanding percobaan sebelumnya, rotasi Idempotency-Key baru;
    // jika payload identik (retry setelah sinyal putus), gunakan kunci yang SAMA persis!
    const fingerprint = JSON.stringify(payload);
    if (lastFingerprintRef.current && lastFingerprintRef.current !== fingerprint) {
      idempotencyKeyRef.current = generateIdempotencyKey(
        activeTab === 'inbound' ? 'restock' : activeTab === 'opname' ? 'opname' : 'adjust'
      );
    }
    lastFingerprintRef.current = fingerprint;

    const queueToOutbox = async () => {
      const queued = await enqueueStockAdjust({
        payload,
        idempotencyKey: idempotencyKeyRef.current,
        entityLabel,
        summaryText,
        localSnapshot,
      });
      await triggerFieldFeedback('success');
      idempotencyKeyRef.current = generateIdempotencyKey(
        activeTab === 'inbound' ? 'restock' : activeTab === 'opname' ? 'opname' : 'adjust'
      );
      lastFingerprintRef.current = '';
      onQueuedOffline?.(queued);
      onClose();
    };

    setSubmitting(true);
    try {
      if (isOffline) {
        await queueToOutbox();
        return;
      }

      const res = await mobileApi.adjustStock(payload, idempotencyKeyRef.current);
      await triggerFieldFeedback('success');

      // Rotasi key untuk aksi berikutnya
      idempotencyKeyRef.current = generateIdempotencyKey(
        activeTab === 'inbound' ? 'restock' : activeTab === 'opname' ? 'opname' : 'adjust'
      );
      lastFingerprintRef.current = '';

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['variant-detail', variant.id] }),
        queryClient.invalidateQueries({ queryKey: ['variant-movements', variant.id] }),
        queryClient.invalidateQueries({ queryKey: ['catalog-products'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
      ]);

      onSuccess?.(res);
      onClose();
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        await queueToOutbox();
        return;
      }

      const conflictDetails = extractConflictDetails(err);
      if (conflictDetails) {
        const conflictItem = await enqueueStockAdjust({
          payload,
          idempotencyKey: idempotencyKeyRef.current,
          entityLabel,
          summaryText,
          localSnapshot,
          conflict: conflictDetails,
          lastError: err?.message || 'Konflik stok opname terdeteksi.',
          lastErrorCode: 'STOCK_OPNAME_CONFLICT',
        });
        await triggerFieldFeedback('warning');
        setConflictOutboxItem(conflictItem);
        return;
      }

      await triggerFieldFeedback('error');
      setErrorMsg(err?.message || 'Gagal menyimpan penyesuaian stok. Anda dapat mencoba kirim ulang.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={[styles.root, { backgroundColor: colors.bg }]}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={{ flex: 1 }}
        >
          {/* Header */}
          <View
            style={[
              styles.header,
              {
                backgroundColor: colors.surface,
                borderBottomColor: colors.border,
                borderBottomWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.headerTitle, { color: colors.text }]} numberOfLines={1}>
                {variant.product.name} — {variant.variant_name}
              </Text>
              <Text style={[styles.headerSub, { color: colors.textMuted }]}>
                {activeSite ? `${activeSite.name} • ` : ''}Fisik: {formatQty(currentStock)} • Ditahan: {formatQty(reservedStock)} {baseUnitName}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              style={[
                styles.closeBtn,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.borderStrong,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>

          {/* Operation Tab Switcher */}
          <View
            style={[
              styles.tabRow,
              {
                backgroundColor: colors.surface,
                borderBottomColor: colors.border,
                borderBottomWidth: colors.borderWidth,
              },
            ]}
          >
            {(
              [
                { key: 'outbound', label: 'Keluar', icon: 'exit-outline' },
                { key: 'inbound', label: 'Masuk', icon: 'arrow-down-circle-outline' },
                { key: 'opname', label: 'Opname', icon: 'clipboard-outline' },
                { key: 'issue', label: 'Rusak/Retur', icon: 'warning-outline' },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.key;
              return (
                <Pressable
                  key={tab.key}
                  onPress={() => handleTabSwitch(tab.key)}
                  style={[
                    styles.tabBtn,
                    {
                      backgroundColor: active ? colors.primary : colors.surfaceAlt,
                      borderColor: active ? colors.primary : colors.borderStrong,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Ionicons
                    name={tab.icon}
                    size={16}
                    color={active ? colors.primaryText : colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.tabText,
                      { color: active ? colors.primaryText : colors.text },
                    ]}
                    numberOfLines={1}
                  >
                    {tab.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {/* Outbound Type & Recipient Selector (Issue #22) */}
            {activeTab === 'outbound' ? (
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
                <Text style={[styles.sectionLabel, { color: colors.text }]}>
                  Tujuan Barang Keluar
                </Text>
                <View style={styles.chipWrap}>
                  {OUTBOUND_TYPE_OPTIONS.map((opt) => {
                    const active = outboundType === opt.key;
                    return (
                      <Pressable
                        key={opt.key}
                        onPress={() => {
                          triggerFieldFeedback('tap');
                          setOutboundType(opt.key);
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
                        <Text
                          style={[
                            styles.choiceChipText,
                            { color: active ? colors.primaryText : colors.text },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={[styles.sectionLabel, { color: colors.text, marginTop: 8 }]}>
                  Pembeli / Penerima / Proyek (Opsional)
                </Text>
                <TextInput
                  value={recipientName}
                  onChangeText={setRecipientName}
                  placeholder="Contoh: Bpk. Budi / Proyek Jalan Raya"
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
            ) : null}

            {/* Issue Sub-Action Selector */}
            {activeTab === 'issue' ? (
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
                <Text style={[styles.sectionLabel, { color: colors.text }]}>
                  Jenis Laporan Lapangan
                </Text>
                <View style={styles.chipWrap}>
                  {ISSUE_ACTIONS.map((item) => {
                    const active = issueAction === item.key;
                    const activeBg =
                      item.key === 'DAMAGED_EXPIRED'
                        ? colors.danger
                        : item.key === 'RETURN_OUT'
                          ? colors.warning
                          : colors.success;
                    return (
                      <Pressable
                        key={item.key}
                        onPress={() => {
                          triggerFieldFeedback('tap');
                          setIssueAction(item.key);
                          setNotes(item.defaultNote);
                        }}
                        style={[
                          styles.choiceChip,
                          {
                            backgroundColor: active ? activeBg : colors.surfaceAlt,
                            borderColor: active ? activeBg : colors.borderStrong,
                            borderWidth: colors.borderWidth,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.choiceChipText,
                            { color: active ? '#ffffff' : colors.text },
                          ]}
                        >
                          {item.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {/* Quantity Input Card */}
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
              <View style={styles.cardHeaderRow}>
                <Text style={[styles.sectionLabel, { color: colors.text }]}>
                  {activeTab === 'inbound'
                    ? 'Jumlah Barang Datang (Multi-Satuan)'
                    : activeTab === 'opname'
                      ? 'Hitung Fisik Aktual di Rak (Campuran)'
                      : 'Jumlah Barang Rusak / Retur'}
                </Text>
                {activeTab === 'inbound' && sortedUnits.length > 1 ? (
                  <Pressable
                    onPress={() => {
                      triggerFieldFeedback('tap');
                      setInboundUseMixed((prev) => !prev);
                    }}
                    style={[
                      styles.smallToggle,
                      {
                        backgroundColor: inboundUseMixed ? colors.primarySoft : colors.surfaceAlt,
                        borderColor: inboundUseMixed ? colors.primaryBorder : colors.borderStrong,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.smallToggleText,
                        { color: inboundUseMixed ? colors.primary : colors.textSecondary },
                      ]}
                    >
                      {inboundUseMixed ? 'Mode 1 Satuan' : 'Hitung Campuran'}
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              {activeTab === 'opname' || (activeTab === 'inbound' && inboundUseMixed) ? (
                <View style={{ gap: 12 }}>
                  <Text style={[styles.helperText, { color: colors.textMuted }]}>
                    {activeTab === 'opname'
                      ? 'Masukkan jumlah hasil hitung tiap satuan (mis. 3 Ikat + 4 Batang) untuk dijumlahkan otomatis:'
                      : 'Masukkan kombinasi satuan pengiriman dari truk supplier:'}
                  </Text>
                  {sortedUnits.map((u) => (
                    <QuantityStepper
                      key={u.id}
                      label={`${u.unit_name}${
                        !u.is_base_unit
                          ? ` (1 ${u.unit_name} = ${formatQty(u.conversion_factor)} ${baseUnitName})`
                          : ' (Satuan Dasar)'
                      }`}
                      unitLabel={u.unit_name}
                      value={mixedEntries[u.id] ?? 0}
                      onChange={(val) =>
                        setMixedEntries((prev) => ({
                          ...prev,
                          [u.id]: val,
                        }))
                      }
                      min={0}
                    />
                  ))}
                </View>
              ) : (
                <View style={{ gap: 10 }}>
                  {sortedUnits.length > 1 ? (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.unitChipsRow}
                    >
                      {sortedUnits.map((u) => {
                        const active = u.id === (selectedUnitId || baseUnit?.id);
                        return (
                          <Pressable
                            key={u.id}
                            onPress={() => {
                              triggerFieldFeedback('tap');
                              setSelectedUnitId(u.id);
                            }}
                            style={[
                              styles.unitChip,
                              {
                                backgroundColor: active ? colors.primarySoft : colors.surfaceAlt,
                                borderColor: active ? colors.primary : colors.borderStrong,
                                borderWidth: colors.borderWidth,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.unitChipText,
                                { color: active ? colors.primary : colors.text },
                              ]}
                            >
                              {u.unit_name}
                              {!u.is_base_unit ? ` (×${formatQty(u.conversion_factor)})` : ''}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  ) : null}

                  <QuantityStepper
                    label={`Jumlah dalam ${computedSummary.sourceUnit?.unit_name || baseUnitName}`}
                    unitLabel={computedSummary.sourceUnit?.unit_name || baseUnitName}
                    value={singleQty}
                    onChange={setSingleQty}
                    min={0}
                  />
                </View>
              )}

              {/* Live Projected Stock Banner */}
              <View
                style={[
                  styles.previewBox,
                  {
                    backgroundColor:
                      violatesReservedGuardrail || violatesNegativeStock
                        ? colors.dangerSoft
                        : deltaStock >= 0
                          ? colors.successSoft
                          : colors.warningSoft,
                    borderColor:
                      violatesReservedGuardrail || violatesNegativeStock
                        ? colors.dangerBorder
                        : deltaStock >= 0
                          ? colors.successBorder
                          : colors.warningBorder,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <View style={styles.previewRow}>
                  <Text style={[styles.previewLabel, { color: colors.textSecondary }]}>
                    Setara Satuan Dasar
                  </Text>
                  <Text style={[styles.previewVal, { color: colors.text }]}>
                    {formatQty(baseAmount)} {baseUnitName}
                  </Text>
                </View>
                <View style={styles.previewRow}>
                  <Text style={[styles.previewLabel, { color: colors.textSecondary }]}>
                    Proyeksi Stok Fisik
                  </Text>
                  <Text
                    style={[
                      styles.previewVal,
                      {
                        color:
                          violatesReservedGuardrail || violatesNegativeStock
                            ? colors.danger
                            : colors.text,
                      },
                    ]}
                  >
                    {formatQty(currentStock)} → {formatQty(projectedStock)} {baseUnitName} (
                    {deltaStock > 0
                      ? `+${formatQty(deltaStock)}`
                      : deltaStock < 0
                        ? `-${formatQty(Math.abs(deltaStock))}`
                        : '0'}
                    )
                  </Text>
                </View>
                {violatesReservedGuardrail ? (
                  <Text style={[styles.guardrailText, { color: colors.danger }]}>
                    Ditolak Guardrail: Stok akhir ({formatQty(projectedStock)}) lebih kecil dari
                    stok Ditahan Titipan ({formatQty(reservedStock)} {baseUnitName}).
                  </Text>
                ) : null}
              </View>
            </View>

            {/* Reference & Notes Card */}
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
              <Text style={[styles.sectionLabel, { color: colors.text }]}>
                Referensi & Catatan Audit
              </Text>

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                Nomor Surat Jalan / Nota / Referensi (Opsional)
              </Text>
              <TextInput
                value={referenceNo}
                onChangeText={setReferenceNo}
                placeholder={
                  activeTab === 'inbound'
                    ? 'Contoh: SJ-SUP-2026-019'
                    : activeTab === 'opname'
                      ? 'Contoh: OPNAME-RAK-A'
                      : 'Contoh: BUKTI-RUSAK-01'
                }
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

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                Catatan Alasan (Wajib)
              </Text>
              {activeTab === 'opname' ? (
                <View style={styles.chipWrap}>
                  {QUICK_OPNAME_NOTES.map((preset) => (
                    <Pressable
                      key={preset}
                      onPress={() => {
                        triggerFieldFeedback('tap');
                        setNotes(preset);
                      }}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: colors.surfaceAlt,
                          borderColor: colors.borderStrong,
                          borderWidth: colors.borderWidth,
                        },
                      ]}
                    >
                      <Text style={[styles.presetChipText, { color: colors.textSecondary }]}>
                        {preset}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}

              <TextInput
                value={notes}
                onChangeText={setNotes}
                multiline
                numberOfLines={3}
                placeholder="Tulis keterangan singkat untuk catatan audit..."
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.textArea,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.borderStrong,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
              />
            </View>

            {errorMsg ? (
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
                <Text style={[styles.errorText, { color: colors.danger }]}>{errorMsg}</Text>
              </View>
            ) : null}
          </ScrollView>

          {/* Footer Submit */}
          <View
            style={[
              styles.footer,
              {
                backgroundColor: colors.surface,
                borderTopColor: colors.border,
                borderTopWidth: colors.borderWidth,
              },
            ]}
          >
            <FieldButton
              label={
                activeTab === 'outbound'
                  ? `Simpan Barang Keluar (-${formatQty(baseAmount)} ${baseUnitName})`
                  : activeTab === 'inbound'
                    ? `Simpan Terima Barang (+${formatQty(baseAmount)} ${baseUnitName})`
                    : activeTab === 'opname'
                      ? `Simpan Opname (${formatQty(projectedStock)} ${baseUnitName})`
                      : `Simpan Laporan (${formatQty(baseAmount)} ${baseUnitName})`
              }
              variant={
                activeTab === 'inbound'
                  ? 'success'
                  : activeTab === 'outbound' || (activeTab === 'issue' && adjustmentMode === 'SUBTRACT')
                    ? 'danger'
                    : 'primary'
              }
              loading={submitting}
              disabled={violatesReservedGuardrail || violatesNegativeStock}
              onPress={handleSubmit}
              icon={<Ionicons name="checkmark-circle-outline" size={20} color="#ffffff" />}
            />
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>

      <ConflictResolutionModal
        visible={Boolean(conflictOutboxItem)}
        item={conflictOutboxItem}
        onClose={() => {
          setConflictOutboxItem(null);
          onClose();
        }}
        onResolve={async (outboxId, strategy, opts) => {
          await resolveConflict(outboxId, strategy, opts);
          setConflictOutboxItem(null);
          onClose();
        }}
      />
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  headerTitle: { fontSize: 16, fontWeight: '800' },
  headerSub: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabRow: {
    flexDirection: 'row',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  tabBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 6,
  },
  tabText: { fontSize: 12, fontWeight: '800' },
  scrollContent: {
    padding: 16,
    gap: 14,
    paddingBottom: 24,
  },
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 10,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionLabel: {
    fontSize: 14,
    fontWeight: '800',
    flexShrink: 1,
  },
  helperText: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
  smallToggle: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.pill,
  },
  smallToggleText: {
    fontSize: 11,
    fontWeight: '800',
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  choiceChip: {
    minHeight: 42,
    paddingHorizontal: 14,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceChipText: {
    fontSize: 12,
    fontWeight: '800',
  },
  unitChipsRow: {
    gap: 8,
    paddingVertical: 2,
  },
  unitChip: {
    minHeight: 42,
    paddingHorizontal: 14,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unitChipText: {
    fontSize: 13,
    fontWeight: '800',
  },
  previewBox: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 6,
    marginTop: 4,
  },
  previewRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  previewLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  previewVal: {
    fontSize: 13,
    fontWeight: '900',
  },
  guardrailText: {
    fontSize: 12,
    fontWeight: '800',
    marginTop: 4,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '700',
    marginTop: 4,
  },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 14,
    fontSize: 14,
    fontWeight: '600',
  },
  textArea: {
    minHeight: 84,
    borderRadius: RADII.lg,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
    fontWeight: '600',
    textAlignVertical: 'top',
  },
  presetChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.pill,
  },
  presetChipText: {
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
  footer: {
    padding: 16,
  },
});

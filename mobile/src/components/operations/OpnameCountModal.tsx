import React, { useEffect, useMemo, useState } from 'react';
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
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { useOfflineSync } from '../../context/OfflineSyncContext';
import { isNetworkOfflineError, mobileApi } from '../../services/apiClient';
import { extractConflictDetails } from '../../offline/syncEngine';
import { QuantityStepper } from '../ui/QuantityStepper';
import { FieldButton } from '../ui/FieldButton';
import { formatQty, parseDecimal, roundQty } from '../../utils/decimal';
import { triggerFieldFeedback } from '../../utils/feedback';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import type {
  RecordOpnameItemCountRequest,
  StockOpnameCountBreakdownItem,
  StockOpnameItem,
  StockOpnameSessionDetail,
} from '../../types';

interface OpnameCountModalProps {
  visible: boolean;
  sessionId: string;
  sessionCode?: string;
  item: StockOpnameItem | null;
  isBlindMasked: boolean;
  onClose: () => void;
  onSaved: (updated: StockOpnameSessionDetail) => void;
  onQueuedOffline?: (variantId: string, countedQtyBase: number, breakdown: StockOpnameCountBreakdownItem[], locationNote: string | null, notes: string | null) => void;
}

const QUICK_COUNT_NOTES = [
  'Sesuai rak utama',
  'Sebagian di palet belakang',
  'Kemasan rusak / pecah sebagian',
  'Perlu cek ulang nota kasir',
];

export const OpnameCountModal: React.FC<OpnameCountModalProps> = ({
  visible,
  sessionId,
  sessionCode,
  item,
  isBlindMasked,
  onClose,
  onSaved,
  onQueuedOffline,
}) => {
  const { colors } = useAppTheme();
  const { isOffline, enqueueOpnameRecordItem } = useOfflineSync();

  const sortedUnits = useMemo(
    () =>
      [...(item?.units || [])].sort((a, b) => {
        if (a.is_base_unit !== b.is_base_unit) return a.is_base_unit ? -1 : 1;
        return parseDecimal(a.conversion_factor, 1) - parseDecimal(b.conversion_factor, 1);
      }),
    [item?.units]
  );

  const hasMultipleUnits = sortedUnits.length > 1;
  const baseUnitName = item?.base_unit || sortedUnits[0]?.unit_name || 'Pcs';

  const [useMixedMode, setUseMixedMode] = useState(false);
  const [directQty, setDirectQty] = useState<number>(0);
  const [mixedValues, setMixedValues] = useState<Record<string, number>>({});
  const [locationNote, setLocationNote] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || !item) return;

    const existingBreakdown = Array.isArray(item.count_breakdown) ? item.count_breakdown : [];
    const shouldStartMixed = hasMultipleUnits && existingBreakdown.length > 0;
    setUseMixedMode(shouldStartMixed);

    const initialMixed: Record<string, number> = {};
    for (const u of sortedUnits) {
      const matched = existingBreakdown.find(
        (b) =>
          b.unit_name.toLowerCase() === u.unit_name.toLowerCase() &&
          Math.abs(parseDecimal(b.conversion_factor, 1) - parseDecimal(u.conversion_factor, 1)) < 0.01
      );
      initialMixed[u.id] = matched ? parseDecimal(matched.qty_unit, 0) : 0;
    }
    setMixedValues(initialMixed);
    setDirectQty(item.counted_qty_base !== null ? parseDecimal(item.counted_qty_base, 0) : 0);
    setLocationNote(item.location_note || '');
    setNotes(item.notes || '');
    setErrorMsg(null);
  }, [visible, item, hasMultipleUnits, sortedUnits]);

  const mixedBreakdown = useMemo<StockOpnameCountBreakdownItem[]>(() => {
    const list: StockOpnameCountBreakdownItem[] = [];
    for (const u of sortedUnits) {
      const qtyUnit = roundQty(mixedValues[u.id] || 0);
      if (qtyUnit > 0) {
        list.push({
          unit_name: u.unit_name,
          conversion_factor: parseDecimal(u.conversion_factor, 1),
          qty_unit: qtyUnit,
        });
      }
    }
    return list;
  }, [sortedUnits, mixedValues]);

  const computedTotalBase = useMemo(() => {
    if (!useMixedMode) {
      return roundQty(directQty);
    }
    return roundQty(
      sortedUnits.reduce((sum, u) => {
        const qtyUnit = mixedValues[u.id] || 0;
        const conv = parseDecimal(u.conversion_factor, 1);
        return sum + qtyUnit * conv;
      }, 0)
    );
  }, [useMixedMode, directQty, sortedUnits, mixedValues]);

  const liveVariancePreview = useMemo(() => {
    if (!item || isBlindMasked || item.system_stock_snapshot === null) return null;
    const sys = parseDecimal(item.system_stock_snapshot, 0);
    return roundQty(computedTotalBase - sys);
  }, [item, isBlindMasked, computedTotalBase]);

  const handleSave = async () => {
    if (!item || submitting) return;
    if (computedTotalBase < 0) {
      setErrorMsg('Jumlah fisik tidak boleh kurang dari 0.');
      return;
    }

    const expectedBaseStock =
      item.live_current_stock !== null && item.live_current_stock !== undefined
        ? parseDecimal(item.live_current_stock, 0)
        : item.system_stock_snapshot !== null && item.system_stock_snapshot !== undefined
          ? parseDecimal(item.system_stock_snapshot, 0)
          : undefined;

    const breakdownPayload = useMixedMode ? mixedBreakdown : [];
    const locVal = locationNote.trim() ? locationNote.trim() : null;
    const noteVal = notes.trim() ? notes.trim() : null;

    const reqPayload: RecordOpnameItemCountRequest = {
      counted_qty_base: computedTotalBase,
      count_breakdown: breakdownPayload,
      location_note: locVal,
      notes: noteVal,
      ...(expectedBaseStock !== undefined ? { expected_previous_stock: expectedBaseStock } : {}),
    };

    const queueOfflineCount = async (conflict?: ReturnType<typeof extractConflictDetails>, errMsg?: string) => {
      await enqueueOpnameRecordItem({
        sessionId,
        sessionCode: sessionCode || sessionId,
        variantId: item.variant_id,
        payload: reqPayload,
        entityLabel: `${item.product_name} — ${item.variant_name}`,
        summaryText: `Hitung Sesi ${sessionCode || ''}: ${formatQty(computedTotalBase)} ${baseUnitName}`.trim(),
        localSnapshot: {
          current_stock: expectedBaseStock,
          base_unit_name: baseUnitName,
          product_name: item.product_name,
          variant_name: item.variant_name,
          sku: item.variant_sku,
          session_id: sessionId,
          session_code: sessionCode || sessionId,
        },
        conflict: conflict ?? null,
        lastError: errMsg ?? null,
        lastErrorCode: conflict ? 'STOCK_OPNAME_CONFLICT' : null,
      });
      onQueuedOffline?.(item.variant_id, computedTotalBase, breakdownPayload, locVal, noteVal);
      triggerFieldFeedback(conflict ? 'warning' : 'success');
      onClose();
    };

    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (isOffline) {
        await queueOfflineCount();
        return;
      }
      const updated = await mobileApi.recordOpnameItemCount(sessionId, item.variant_id, reqPayload);
      triggerFieldFeedback('success');
      onSaved(updated);
      onClose();
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        await queueOfflineCount();
        return;
      }
      const conflictDetails = extractConflictDetails(err);
      if (conflictDetails) {
        await queueOfflineCount(conflictDetails, err?.message);
        return;
      }
      triggerFieldFeedback('error');
      setErrorMsg(err?.message || 'Gagal menyimpan hasil hitung fisik.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClearCount = async () => {
    if (!item || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const updated = await mobileApi.recordOpnameItemCount(sessionId, item.variant_id, {
        clear_count: true,
      });
      triggerFieldFeedback('tap');
      onSaved(updated);
      onClose();
    } catch (err: any) {
      triggerFieldFeedback('error');
      setErrorMsg(err?.message || 'Gagal mereset hasil hitung.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!item) return null;

  const isAlreadyCounted = item.counted_qty_base !== null;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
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
            <View style={styles.headerTextWrap}>
              <Text style={[styles.headerTitle, { color: colors.text }]} numberOfLines={1}>
                Hitung Fisik Varian
              </Text>
              <Text style={[styles.headerSub, { color: colors.textSecondary }]} numberOfLines={1}>
                {item.product_name} • {item.variant_name}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              style={[
                styles.closeBtn,
                { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
              ]}
              accessibilityLabel="Tutup modal hitung"
            >
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
            {/* Identitas Varian */}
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
              <Text style={[styles.productTitle, { color: colors.text }]}>{item.product_name}</Text>
              <Text style={[styles.variantMeta, { color: colors.textSecondary }]}>
                Varian: {item.variant_name} • SKU: {item.variant_sku}
              </Text>
              {item.variant_barcode ? (
                <Text style={[styles.variantMeta, { color: colors.textMuted }]}>
                  Barcode: {item.variant_barcode}
                </Text>
              ) : null}

              {isBlindMasked ? (
                <View
                  style={[
                    styles.blindBanner,
                    { backgroundColor: colors.infoSoft, borderColor: colors.info },
                  ]}
                >
                  <Ionicons name="eye-off-outline" size={18} color={colors.info} />
                  <Text style={[styles.blindText, { color: colors.info }]}>
                    Mode Blind Count aktif — angka stok sistem disembunyikan selama penghitungan.
                  </Text>
                </View>
              ) : item.system_stock_snapshot !== null ? (
                <View
                  style={[
                    styles.systemRow,
                    { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                  ]}
                >
                  <View style={styles.systemCell}>
                    <Text style={[styles.systemLabel, { color: colors.textMuted }]}>Snapshot Sistem</Text>
                    <Text style={[styles.systemVal, { color: colors.text }]}>
                      {formatQty(item.system_stock_snapshot)} {baseUnitName}
                    </Text>
                  </View>
                  <View style={styles.systemCell}>
                    <Text style={[styles.systemLabel, { color: colors.textMuted }]}>Ditahan (Titipan)</Text>
                    <Text style={[styles.systemVal, { color: colors.warning }]}>
                      {formatQty(item.live_reserved_stock ?? item.reserved_stock_snapshot ?? 0)} {baseUnitName}
                    </Text>
                  </View>
                </View>
              ) : null}
            </View>

            {/* Pilihan Mode Hitung (Langsung vs Campuran Multi-Satuan) */}
            {hasMultipleUnits ? (
              <View style={styles.modeRow}>
                <Pressable
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setUseMixedMode(false);
                  }}
                  style={[
                    styles.modeChip,
                    {
                      backgroundColor: !useMixedMode ? colors.primary : colors.surface,
                      borderColor: !useMixedMode ? colors.primary : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.modeChipText,
                      { color: !useMixedMode ? colors.primaryText : colors.text },
                    ]}
                  >
                    Hitung Langsung ({baseUnitName})
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setUseMixedMode(true);
                  }}
                  style={[
                    styles.modeChip,
                    {
                      backgroundColor: useMixedMode ? colors.primary : colors.surface,
                      borderColor: useMixedMode ? colors.primary : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.modeChipText,
                      { color: useMixedMode ? colors.primaryText : colors.text },
                    ]}
                  >
                    Campuran Multi-Satuan
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {/* Input Qty */}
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
              {!useMixedMode ? (
                <QuantityStepper
                  label="Jumlah Fisik Terhitung"
                  unitLabel={baseUnitName}
                  value={directQty}
                  onChange={setDirectQty}
                  min={0}
                />
              ) : (
                <View style={styles.mixedList}>
                  <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
                    Masukkan hasil hitung per satuan (contoh: 3 Ikat + 4 Batang)
                  </Text>
                  {sortedUnits.map((u) => {
                    const conv = parseDecimal(u.conversion_factor, 1);
                    const subQty = roundQty((mixedValues[u.id] || 0) * conv);
                    return (
                      <View
                        key={u.id}
                        style={[
                          styles.mixedItemBox,
                          { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                        ]}
                      >
                        <View style={styles.mixedHeader}>
                          <Text style={[styles.mixedUnitName, { color: colors.text }]}>
                            {u.unit_name}
                          </Text>
                          <Text style={[styles.mixedConv, { color: colors.textMuted }]}>
                            1 {u.unit_name} = {formatQty(conv)} {baseUnitName}
                          </Text>
                        </View>
                        <QuantityStepper
                          value={mixedValues[u.id] || 0}
                          onChange={(next) =>
                            setMixedValues((prev) => ({
                              ...prev,
                              [u.id]: next,
                            }))
                          }
                          min={0}
                        />
                        {subQty > 0 ? (
                          <Text style={[styles.mixedSubtotal, { color: colors.primary }]}>
                            Subtotal: {formatQty(subQty)} {baseUnitName}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              )}

              {/* Ringkasan Total Fisik */}
              <View
                style={[
                  styles.totalBox,
                  {
                    backgroundColor: colors.primarySoft,
                    borderColor: colors.primaryBorder,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text style={[styles.totalLabel, { color: colors.textSecondary }]}>
                  Total Fisik Tersimpan
                </Text>
                <Text style={[styles.totalValue, { color: colors.primary }]}>
                  {formatQty(computedTotalBase)} {baseUnitName}
                </Text>
                {liveVariancePreview !== null ? (
                  <Text
                    style={[
                      styles.varianceHint,
                      {
                        color:
                          liveVariancePreview === 0
                            ? colors.success
                            : liveVariancePreview > 0
                              ? colors.info
                              : colors.danger,
                      },
                    ]}
                  >
                    Selisih vs Snapshot:{' '}
                    {liveVariancePreview > 0 ? '+' : ''}
                    {formatQty(liveVariancePreview)} {baseUnitName}
                  </Text>
                ) : null}
              </View>
            </View>

            {/* Lokasi Rak & Catatan */}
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
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                Catatan Lokasi Rak / Tumpukan (Opsional)
              </Text>
              <TextInput
                value={locationNote}
                onChangeText={setLocationNote}
                placeholder="Mis. Rak Pipa B1, Palet Bawah Belakang"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
                maxLength={120}
              />

              <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 12 }]}>
                Catatan Hitung (Opsional)
              </Text>
              <TextInput
                value={notes}
                onChangeText={setNotes}
                placeholder="Tambahkan keterangan kondisi fisik jika perlu..."
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  styles.multilineInput,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
                multiline
                maxLength={500}
              />

              <View style={styles.quickNotesWrap}>
                {QUICK_COUNT_NOTES.map((noteText) => (
                  <Pressable
                    key={noteText}
                    onPress={() => {
                      triggerFieldFeedback('tap');
                      setNotes(noteText);
                    }}
                    style={[
                      styles.quickNoteChip,
                      {
                        backgroundColor: colors.surfaceAlt,
                        borderColor: colors.border,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  >
                    <Text style={[styles.quickNoteText, { color: colors.textSecondary }]}>
                      {noteText}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            {errorMsg ? (
              <View
                style={[
                  styles.errorBox,
                  { backgroundColor: colors.dangerSoft, borderColor: colors.danger },
                ]}
              >
                <Ionicons name="alert-circle" size={18} color={colors.danger} />
                <Text style={[styles.errorText, { color: colors.danger }]}>{errorMsg}</Text>
              </View>
            ) : null}

            <View style={styles.actions}>
              <FieldButton
                label="Simpan Hasil Hitung"
                icon={<Ionicons name="checkmark-circle-outline" size={20} color={colors.primaryText} />}
                loading={submitting}
                onPress={handleSave}
              />
              {isAlreadyCounted ? (
                <FieldButton
                  label="Reset ke Belum Dihitung"
                  variant="outline"
                  icon={<Ionicons name="refresh-outline" size={20} color={colors.text} />}
                  disabled={submitting}
                  onPress={handleClearCount}
                />
              ) : null}
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  headerTextWrap: { flex: 1 },
  headerTitle: { fontSize: 17, fontWeight: '800' },
  headerSub: { fontSize: 13, marginTop: 2 },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    padding: 16,
    gap: 12,
    paddingBottom: 32,
  },
  card: {
    borderRadius: RADII.lg,
    padding: 14,
  },
  productTitle: { fontSize: 16, fontWeight: '800' },
  variantMeta: { fontSize: 13, marginTop: 3 },
  blindBanner: {
    marginTop: 10,
    borderRadius: RADII.md,
    borderWidth: 1,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  blindText: { flex: 1, fontSize: 12, fontWeight: '700', lineHeight: 17 },
  systemRow: {
    marginTop: 10,
    borderRadius: RADII.md,
    borderWidth: 1,
    padding: 10,
    flexDirection: 'row',
    gap: 12,
  },
  systemCell: { flex: 1 },
  systemLabel: { fontSize: 11, fontWeight: '600' },
  systemVal: { fontSize: 15, fontWeight: '800', marginTop: 2 },
  modeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  modeChip: {
    flex: 1,
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeChipText: { fontSize: 12, fontWeight: '800', textAlign: 'center' },
  sectionLabel: { fontSize: 12, fontWeight: '700', marginBottom: 8 },
  mixedList: { gap: 10 },
  mixedItemBox: {
    borderRadius: RADII.md,
    borderWidth: 1,
    padding: 10,
    gap: 8,
  },
  mixedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  mixedUnitName: { fontSize: 14, fontWeight: '800' },
  mixedConv: { fontSize: 12, fontWeight: '600' },
  mixedSubtotal: { fontSize: 12, fontWeight: '700' },
  totalBox: {
    marginTop: 14,
    borderRadius: RADII.md,
    padding: 12,
    alignItems: 'center',
    gap: 4,
  },
  totalLabel: { fontSize: 12, fontWeight: '700' },
  totalValue: { fontSize: 22, fontWeight: '900' },
  varianceHint: { fontSize: 13, fontWeight: '800', marginTop: 2 },
  fieldLabel: { fontSize: 12, fontWeight: '700', marginBottom: 6 },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  multilineInput: {
    minHeight: 74,
    textAlignVertical: 'top',
  },
  quickNotesWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 10,
  },
  quickNoteChip: {
    borderRadius: RADII.pill,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  quickNoteText: { fontSize: 12, fontWeight: '600' },
  errorBox: {
    borderRadius: RADII.md,
    borderWidth: 1,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  errorText: { flex: 1, fontSize: 13, fontWeight: '700' },
  actions: { gap: 10, marginTop: 4 },
});

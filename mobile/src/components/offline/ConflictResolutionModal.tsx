import React, { useEffect, useState } from 'react';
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
import { FieldButton } from '../ui/FieldButton';
import { formatQty, parseDecimal, roundQty } from '../../utils/decimal';
import { getMovementMeta } from '../../utils/movementLabels';
import { triggerFieldFeedback } from '../../utils/feedback';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import type { ConflictResolutionStrategy, SyncOutboxItem } from '../../types';

interface ConflictResolutionModalProps {
  visible: boolean;
  item: SyncOutboxItem | null;
  onClose: () => void;
  onResolve: (
    outboxId: string,
    strategy: ConflictResolutionStrategy,
    options?: { customAmount?: number }
  ) => Promise<void>;
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const ConflictResolutionModal: React.FC<ConflictResolutionModalProps> = ({
  visible,
  item,
  onClose,
  onResolve,
}) => {
  const { colors } = useAppTheme();
  const [submittingStrategy, setSubmittingStrategy] =
    useState<ConflictResolutionStrategy | null>(null);
  const [customMode, setCustomMode] = useState(false);
  const [customValueText, setCustomValueText] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const conflict = item?.conflict ?? null;

  useEffect(() => {
    if (visible && conflict) {
      setSubmittingStrategy(null);
      setCustomMode(false);
      setCustomValueText(String(conflict.server_current_stock));
      setErrorMsg(null);
    }
  }, [visible, conflict]);

  if (!item || !conflict) return null;

  const baseUnit = item.local_snapshot?.base_unit_name || 'Unit';
  const expectedStock = roundQty(conflict.expected_previous_stock);
  const serverStock = roundQty(conflict.server_current_stock);
  const serverReserved = roundQty(conflict.server_reserved_stock);
  const submittedAmount = roundQty(conflict.submitted_amount);
  const offlineDelta = roundQty(conflict.offline_delta);
  const rebasedStock =
    conflict.suggested_delta_rebased_stock !== null
      ? roundQty(conflict.suggested_delta_rebased_stock)
      : roundQty(serverStock + offlineDelta);

  const canRebase = rebasedStock >= 0 && rebasedStock >= serverReserved;
  const canUsePhysical = submittedAmount >= 0 && submittedAmount >= serverReserved;
  const serverDelta = roundQty(serverStock - expectedStock);
  const recentMovements = Array.isArray(conflict.recent_movements)
    ? conflict.recent_movements
    : [];

  const handleChoose = async (strategy: ConflictResolutionStrategy) => {
    if (submittingStrategy) return;
    setErrorMsg(null);

    let customAmount: number | undefined;
    if (strategy === 'CUSTOM_VALUE') {
      const normalized = customValueText.trim().replace(',', '.');
      const parsed = Number(normalized);
      if (!normalized || !Number.isFinite(parsed) || parsed < 0) {
        setErrorMsg('Masukkan angka stok fisik hasil cek ulang yang valid (>= 0).');
        await triggerFieldFeedback('warning');
        return;
      }
      customAmount = roundQty(parsed);
      if (customAmount < serverReserved) {
        setErrorMsg(
          `Stok akhir (${formatQty(customAmount)} ${baseUnit}) tidak boleh kurang dari stok Ditahan/Titipan di server (${formatQty(serverReserved)} ${baseUnit}).`
        );
        await triggerFieldFeedback('error');
        return;
      }
    }

    setSubmittingStrategy(strategy);
    try {
      await onResolve(item.id, strategy, { customAmount });
      await triggerFieldFeedback('success');
      onClose();
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setErrorMsg(err?.message || 'Gagal menerapkan resolusi konflik.');
    } finally {
      setSubmittingStrategy(null);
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
              <View style={styles.titleRow}>
                <Ionicons name="warning" size={20} color={colors.danger} />
                <Text style={[styles.headerTitle, { color: colors.text }]}>
                  Resolusi Konflik Stok Opname
                </Text>
              </View>
              <Text style={[styles.headerSub, { color: colors.textSecondary }]} numberOfLines={2}>
                {conflict.product_name} — {conflict.variant_name} ({conflict.sku})
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              style={[styles.closeBtn, { borderColor: colors.border }]}
              accessibilityLabel="Tutup modal resolusi konflik"
            >
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {/* Penjelasan Situasi */}
            <View
              style={[
                styles.alertCard,
                {
                  backgroundColor: colors.dangerSoft,
                  borderColor: colors.dangerBorder,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Text style={[styles.alertTitle, { color: colors.danger }]}>
                Stok di Server Berubah Saat Perangkat Offline
              </Text>
              <Text style={[styles.alertDesc, { color: colors.text }]}>
                Saat Anda menghitung secara offline, catatan stok awal di HP adalah{' '}
                <Text style={styles.bold}>
                  {formatQty(expectedStock)} {baseUnit}
                </Text>
                . Sebelum data dikirim, stok di server telah berubah{' '}
                <Text style={styles.bold}>
                  ({serverDelta >= 0 ? `+${formatQty(serverDelta)}` : formatQty(serverDelta)}{' '}
                  {baseUnit})
                </Text>{' '}
                menjadi{' '}
                <Text style={styles.bold}>
                  {formatQty(serverStock)} {baseUnit}
                </Text>
                . Sistem menahan sinkronisasi otomatis agar transaksi kasir tidak tertimpa secara
                diam-diam.
              </Text>
              {conflict.conflict_count && conflict.conflict_count > 1 ? (
                <Text style={[styles.alertDesc, { color: colors.danger, marginTop: 6 }]}>
                  Catatan: Sesi opname ini memiliki {conflict.conflict_count} varian berkonflik.
                  Menampilkan varian pertama ({conflict.variant_name}).
                </Text>
              ) : null}
            </View>

            {/* Perbandingan 3 Angka Utama */}
            <View style={styles.compareGrid}>
              <View
                style={[
                  styles.compareBox,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text style={[styles.compareLabel, { color: colors.textMuted }]}>
                  Snapshot HP
                </Text>
                <Text style={[styles.compareVal, { color: colors.text }]}>
                  {formatQty(expectedStock)}
                </Text>
                <Text style={[styles.compareUnit, { color: colors.textMuted }]}>{baseUnit}</Text>
              </View>

              <View
                style={[
                  styles.compareBox,
                  {
                    backgroundColor: colors.warningSoft,
                    borderColor: colors.warningBorder,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text style={[styles.compareLabel, { color: colors.warning }]}>
                  Hitung Anda
                </Text>
                <Text style={[styles.compareVal, { color: colors.warning }]}>
                  {formatQty(submittedAmount)}
                </Text>
                <Text style={[styles.compareUnit, { color: colors.textSecondary }]}>
                  Selisih {offlineDelta >= 0 ? `+${formatQty(offlineDelta)}` : formatQty(offlineDelta)}
                </Text>
              </View>

              <View
                style={[
                  styles.compareBox,
                  {
                    backgroundColor: colors.infoSoft,
                    borderColor: colors.infoBorder,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text style={[styles.compareLabel, { color: colors.info }]}>
                  Server Live
                </Text>
                <Text style={[styles.compareVal, { color: colors.info }]}>
                  {formatQty(serverStock)}
                </Text>
                <Text style={[styles.compareUnit, { color: colors.textSecondary }]}>
                  Ditahan: {formatQty(serverReserved)}
                </Text>
              </View>
            </View>

            {/* Riwayat Mutasi Terbaru di Server */}
            <View
              style={[
                styles.sectionCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Text style={[styles.sectionTitle, { color: colors.text }]}>
                Penyebab Perubahan di Server (Mutasi Terbaru)
              </Text>
              {recentMovements.length === 0 ? (
                <Text style={[styles.mutedText, { color: colors.textMuted }]}>
                  Tidak ada catatan mutasi terbaru ditemukan.
                </Text>
              ) : (
                recentMovements.map((m) => {
                  const meta = getMovementMeta(m.movement_type);
                  const qtyDelta = parseDecimal(m.quantity_change, 0);
                  const deltaColor =
                    qtyDelta > 0
                      ? colors.success
                      : qtyDelta < 0
                        ? colors.danger
                        : colors.textSecondary;
                  return (
                    <View
                      key={m.id}
                      style={[
                        styles.movementRow,
                        { borderBottomColor: colors.border },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.movementTitle, { color: colors.text }]}>
                          {meta.label} • {m.created_by}
                        </Text>
                        <Text style={[styles.movementSub, { color: colors.textSecondary }]}>
                          {formatShortTime(m.created_at)}
                          {m.reference_no ? ` • Ref ${m.reference_no}` : ''}
                        </Text>
                        {m.notes ? (
                          <Text
                            style={[styles.movementNote, { color: colors.textMuted }]}
                            numberOfLines={2}
                          >
                            {m.notes}
                          </Text>
                        ) : null}
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={[styles.movementDelta, { color: deltaColor }]}>
                          {qtyDelta > 0 ? `+${formatQty(qtyDelta)}` : formatQty(qtyDelta)}
                        </Text>
                        <Text style={[styles.movementSub, { color: colors.textMuted }]}>
                          {formatQty(m.previous_stock)} → {formatQty(m.current_stock)}
                        </Text>
                      </View>
                    </View>
                  );
                })
              )}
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

            {/* Pilihan Keputusan Operator */}
            <Text style={[styles.decisionHeading, { color: colors.text }]}>
              Pilih Tindakan Penyelesaian
            </Text>

            {/* Opsi 1: Rebase Selisih Relatif */}
            <View
              style={[
                styles.optionCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: canRebase ? colors.primary : colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <View style={styles.optionHeader}>
                <Text style={[styles.optionBadge, { backgroundColor: colors.primarySoft, color: colors.primary }]}>
                  DISARANKAN JIKA ADA PENJUALAN KASIR
                </Text>
              </View>
              <Text style={[styles.optionTitle, { color: colors.text }]}>
                1. Terapkan Selisih Relatif ke Stok Server → {formatQty(rebasedStock)} {baseUnit}
              </Text>
              <Text style={[styles.optionDesc, { color: colors.textSecondary }]}>
                Menggabungkan selisih opname Anda (
                {offlineDelta >= 0 ? `+${formatQty(offlineDelta)}` : formatQty(offlineDelta)}) ke
                stok server terbaru ({formatQty(serverStock)}), sehingga transaksi kasir di sela
                opname tetap terjaga.
              </Text>
              {!canRebase ? (
                <Text style={[styles.guardWarn, { color: colors.danger }]}>
                  Tidak dapat diterapkan: hasil ({formatQty(rebasedStock)}) kurang dari stok
                  ditahan ({formatQty(serverReserved)}) atau negatif.
                </Text>
              ) : null}
              <FieldButton
                label={`Simpan ${formatQty(rebasedStock)} ${baseUnit} (Rebase Selisih)`}
                disabled={!canRebase || submittingStrategy !== null}
                loading={submittingStrategy === 'REBASE_DELTA'}
                onPress={() => void handleChoose('REBASE_DELTA')}
              />
            </View>

            {/* Opsi 2: Pakai Hasil Hitung Fisik */}
            <View
              style={[
                styles.optionCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Text style={[styles.optionTitle, { color: colors.text }]}>
                2. Pakai Hasil Hitung Fisik Saya → {formatQty(submittedAmount)} {baseUnit}
              </Text>
              <Text style={[styles.optionDesc, { color: colors.textSecondary }]}>
                Pilih ini jika Anda yakin barang fisik di rak memang tepat{' '}
                {formatQty(submittedAmount)} {baseUnit} SETELAH transaksi di server diambil/terjadi.
              </Text>
              {!canUsePhysical ? (
                <Text style={[styles.guardWarn, { color: colors.danger }]}>
                  Tidak dapat diterapkan: angka hitung ({formatQty(submittedAmount)}) kurang dari
                  stok Ditahan/Titipan di server ({formatQty(serverReserved)}).
                </Text>
              ) : null}
              <FieldButton
                label={`Timpa ke ${formatQty(submittedAmount)} ${baseUnit}`}
                variant="secondary"
                disabled={!canUsePhysical || submittingStrategy !== null}
                loading={submittingStrategy === 'USE_PHYSICAL_COUNT'}
                onPress={() => void handleChoose('USE_PHYSICAL_COUNT')}
              />
            </View>

            {/* Opsi 3: Input Cek Ulang Manual */}
            <View
              style={[
                styles.optionCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Pressable
                onPress={() => setCustomMode((prev) => !prev)}
                style={styles.customToggleRow}
              >
                <Text style={[styles.optionTitle, { color: colors.text, flex: 1 }]}>
                  3. Hitung Ulang Manual (Masukkan Angka Baru)
                </Text>
                <Ionicons
                  name={customMode ? 'chevron-up' : 'chevron-down'}
                  size={20}
                  color={colors.textSecondary}
                />
              </Pressable>
              {customMode ? (
                <View style={{ gap: 10, marginTop: 8 }}>
                  <TextInput
                    value={customValueText}
                    onChangeText={setCustomValueText}
                    keyboardType="decimal-pad"
                    placeholder={`Masukkan jumlah dalam ${baseUnit}`}
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.bg,
                        color: colors.text,
                        borderColor: colors.borderStrong,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  />
                  <FieldButton
                    label={`Kirim Koreksi Manual (${customValueText || '0'} ${baseUnit})`}
                    variant="outline"
                    disabled={submittingStrategy !== null}
                    loading={submittingStrategy === 'CUSTOM_VALUE'}
                    onPress={() => void handleChoose('CUSTOM_VALUE')}
                  />
                </View>
              ) : null}
            </View>

            {/* Opsi 4: Pertahankan Server */}
            <View
              style={[
                styles.optionCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Text style={[styles.optionTitle, { color: colors.text }]}>
                4. Pertahankan Stok Server ({formatQty(serverStock)} {baseUnit})
              </Text>
              <Text style={[styles.optionDesc, { color: colors.textSecondary }]}>
                Batalkan antrean opname offline ini dan samakan cermin lokal di HP dengan angka
                server saat ini.
              </Text>
              <FieldButton
                label="Batalkan Entri Offline & Ikuti Server"
                variant="danger"
                disabled={submittingStrategy !== null}
                loading={submittingStrategy === 'KEEP_SERVER'}
                onPress={() => void handleChoose('KEEP_SERVER')}
              />
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  headerTitle: { fontSize: 17, fontWeight: '800' },
  headerSub: { fontSize: 13, marginTop: 3 },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { padding: 16, gap: 14, paddingBottom: 40 },
  alertCard: { borderRadius: RADII.md, padding: 14 },
  alertTitle: { fontSize: 14, fontWeight: '800', marginBottom: 4 },
  alertDesc: { fontSize: 13, lineHeight: 19 },
  bold: { fontWeight: '800' },
  compareGrid: { flexDirection: 'row', gap: 8 },
  compareBox: {
    flex: 1,
    borderRadius: RADII.md,
    padding: 12,
    alignItems: 'center',
  },
  compareLabel: { fontSize: 11, fontWeight: '700', textTransform: 'uppercase' },
  compareVal: { fontSize: 22, fontWeight: '900', marginTop: 4 },
  compareUnit: { fontSize: 11, marginTop: 2, textAlign: 'center' },
  sectionCard: { borderRadius: RADII.md, padding: 14, gap: 8 },
  sectionTitle: { fontSize: 14, fontWeight: '800' },
  mutedText: { fontSize: 13 },
  movementRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  movementTitle: { fontSize: 13, fontWeight: '700' },
  movementSub: { fontSize: 12, marginTop: 2 },
  movementNote: { fontSize: 12, marginTop: 2, fontStyle: 'italic' },
  movementDelta: { fontSize: 15, fontWeight: '800' },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: RADII.md,
    padding: 12,
  },
  errorText: { flex: 1, fontSize: 13, fontWeight: '600' },
  decisionHeading: { fontSize: 15, fontWeight: '800', marginTop: 4 },
  optionCard: { borderRadius: RADII.md, padding: 14, gap: 8 },
  optionHeader: { flexDirection: 'row' },
  optionBadge: {
    fontSize: 10,
    fontWeight: '800',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 99,
    overflow: 'hidden',
  },
  optionTitle: { fontSize: 14, fontWeight: '800' },
  optionDesc: { fontSize: 13, lineHeight: 18 },
  guardWarn: { fontSize: 12, fontWeight: '700' },
  customToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 32,
  },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 14,
    fontSize: 16,
    fontWeight: '700',
  },
});

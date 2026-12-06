import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { QuantityStepper } from '../ui/QuantityStepper';
import { formatQty, formatRupiah, parseDecimal } from '../../utils/decimal';
import {
  convertFromUnit,
  sumMixedUnitQuantities,
} from '../../utils/unitConversion';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { triggerFieldFeedback } from '../../utils/feedback';
import type { VariantUnitItem } from '../../types';

interface MultiUnitCalculatorProps {
  units: VariantUnitItem[];
  currentStock: number;
  availableStock: number;
  /** True hanya jika role user memiliki izin `products:view_buy_price` (RBAC). */
  canViewBuyPrice: boolean;
  /** Dipanggil setiap total qty dalam satuan dasar berubah agar kartu logistik ikut reaktif. */
  onBaseQtyChange?: (baseQty: number) => void;
}

export const MultiUnitCalculator: React.FC<MultiUnitCalculatorProps> = ({
  units,
  currentStock,
  availableStock,
  canViewBuyPrice,
  onBaseQtyChange,
}) => {
  const { colors } = useAppTheme();

  const sortedUnits = useMemo(
    () =>
      [...units].sort((a, b) => {
        if (a.is_base_unit !== b.is_base_unit) return a.is_base_unit ? -1 : 1;
        return parseDecimal(a.conversion_factor, 1) - parseDecimal(b.conversion_factor, 1);
      }),
    [units]
  );

  const baseUnit = useMemo(
    () => sortedUnits.find((u) => u.is_base_unit) || sortedUnits[0] || null,
    [sortedUnits]
  );

  const [calcMode, setCalcMode] = useState<'single' | 'mixed'>('single');
  const [sourceUnitId, setSourceUnitId] = useState<string>(baseUnit?.id || '');
  const [singleQty, setSingleQty] = useState<number>(1);
  const [mixedEntries, setMixedEntries] = useState<Record<string, number>>({});
  // Privasi layar HP gudang: meskipun berizin `products:view_buy_price`, harga modal tersembunyi default
  const [showSensitiveBuyPrice, setShowSensitiveBuyPrice] = useState<boolean>(false);

  useEffect(() => {
    if (baseUnit && !sortedUnits.some((u) => u.id === sourceUnitId)) {
      setSourceUnitId(baseUnit.id);
    }
  }, [baseUnit, sortedUnits, sourceUnitId]);

  const summary = useMemo(() => {
    if (calcMode === 'mixed') {
      return sumMixedUnitQuantities(mixedEntries, sortedUnits);
    }
    return convertFromUnit(singleQty, sourceUnitId || baseUnit?.id || null, sortedUnits);
  }, [calcMode, mixedEntries, singleQty, sourceUnitId, baseUnit, sortedUnits]);

  useEffect(() => {
    onBaseQtyChange?.(summary.baseQty);
  }, [summary.baseQty, onBaseQtyChange]);

  const hasAnyServerBuyPrice = useMemo(
    () => sortedUnits.some((u) => u.buy_price !== null && u.buy_price !== undefined),
    [sortedUnits]
  );
  const showEyeControl = canViewBuyPrice && hasAnyServerBuyPrice;

  const isExceedingAvailable = summary.baseQty > availableStock;
  const shortageBase = Math.max(0, summary.baseQty - availableStock);

  const handleQuickFillBase = (targetBaseQty: number) => {
    triggerFieldFeedback('tap');
    if (calcMode === 'mixed' && baseUnit) {
      setMixedEntries({ [baseUnit.id]: targetBaseQty });
      return;
    }
    const activeUnit = sortedUnits.find((u) => u.id === sourceUnitId) || baseUnit;
    const factor = activeUnit ? Math.max(0.0001, parseDecimal(activeUnit.conversion_factor, 1)) : 1;
    setSingleQty(parseDecimal(targetBaseQty / factor, 0));
  };

  return (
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
      {/* Header + Eye Toggle for Sensitive Buy Price (RBAC-gated) */}
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            Kalkulator Multi-Satuan ({sortedUnits.length})
          </Text>
          <Text style={[styles.sectionSub, { color: colors.textMuted }]}>
            Konversi otomatis ke seluruh satuan & cek kecukupan stok
          </Text>
        </View>

        {showEyeControl ? (
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setShowSensitiveBuyPrice((prev) => !prev);
            }}
            style={[
              styles.eyeBtn,
              {
                backgroundColor: showSensitiveBuyPrice ? colors.warningSoft : colors.surfaceAlt,
                borderColor: showSensitiveBuyPrice ? colors.warningBorder : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
            accessibilityLabel={
              showSensitiveBuyPrice ? 'Sembunyikan harga modal' : 'Tampilkan harga modal'
            }
          >
            <Ionicons
              name={showSensitiveBuyPrice ? 'eye-off-outline' : 'eye-outline'}
              size={20}
              color={showSensitiveBuyPrice ? colors.warning : colors.text}
            />
            <Text
              style={[
                styles.eyeBtnText,
                { color: showSensitiveBuyPrice ? colors.warning : colors.text },
              ]}
            >
              {showSensitiveBuyPrice ? 'Tutup' : 'Modal'}
            </Text>
          </Pressable>
        ) : null}
      </View>

      {/* Mode Switcher: Konversi Cepat vs Hitung Campuran */}
      {sortedUnits.length > 1 ? (
        <View style={styles.modeRow}>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setCalcMode('single');
            }}
            style={[
              styles.modePill,
              {
                backgroundColor: calcMode === 'single' ? colors.primary : colors.surfaceAlt,
                borderColor: calcMode === 'single' ? colors.primary : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text
              style={[
                styles.modePillText,
                { color: calcMode === 'single' ? colors.primaryText : colors.text },
              ]}
            >
              Konversi Satuan
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setCalcMode('mixed');
            }}
            style={[
              styles.modePill,
              {
                backgroundColor: calcMode === 'mixed' ? colors.primary : colors.surfaceAlt,
                borderColor: calcMode === 'mixed' ? colors.primary : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text
              style={[
                styles.modePillText,
                { color: calcMode === 'mixed' ? colors.primaryText : colors.text },
              ]}
            >
              Hitung Campuran
            </Text>
          </Pressable>
        </View>
      ) : null}

      {calcMode === 'single' ? (
        <View style={styles.inputArea}>
          {/* Source Unit Pills */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.unitChipsRow}
          >
            {sortedUnits.map((u) => {
              const active = u.id === (sourceUnitId || baseUnit?.id);
              return (
                <Pressable
                  key={u.id}
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setSourceUnitId(u.id);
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

          <QuantityStepper
            label={`Jumlah dalam ${summary.sourceUnit?.unit_name || summary.baseUnitName}`}
            unitLabel={summary.sourceUnit?.unit_name || summary.baseUnitName}
            value={singleQty}
            onChange={setSingleQty}
            min={0}
          />

          {/* Quick-Fill Shortcuts */}
          <View style={styles.quickFillRow}>
            <Pressable
              onPress={() => handleQuickFillBase(availableStock)}
              style={[
                styles.quickChip,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.borderStrong,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Text style={[styles.quickChipText, { color: colors.text }]}>
                = Bebas Jual ({formatQty(availableStock)})
              </Text>
            </Pressable>
            <Pressable
              onPress={() => handleQuickFillBase(currentStock)}
              style={[
                styles.quickChip,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.borderStrong,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Text style={[styles.quickChipText, { color: colors.text }]}>
                = Stok Fisik ({formatQty(currentStock)})
              </Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={styles.mixedArea}>
          <Text style={[styles.sectionSub, { color: colors.textSecondary }]}>
            Masukkan jumlah per satuan (mis. 3 Ikat + 4 Batang) untuk dijumlahkan otomatis:
          </Text>
          {sortedUnits.map((u) => (
            <QuantityStepper
              key={u.id}
              label={`${u.unit_name}${!u.is_base_unit ? ` (1 ${u.unit_name} = ${formatQty(u.conversion_factor)} ${summary.baseUnitName})` : ' (Satuan Dasar)'}`}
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
      )}

      {/* Total Base Qty & Stock Sufficiency Indicator */}
      <View
        style={[
          styles.summaryBanner,
          {
            backgroundColor: isExceedingAvailable ? colors.dangerSoft : colors.successSoft,
            borderColor: isExceedingAvailable ? colors.dangerBorder : colors.successBorder,
            borderWidth: colors.borderWidth,
          },
        ]}
      >
        <View style={{ flex: 1 }}>
          <Text
            style={[
              styles.summaryLabel,
              { color: isExceedingAvailable ? colors.danger : colors.success },
            ]}
          >
            Total Setara Satuan Dasar
          </Text>
          <Text
            style={[
              styles.summaryValue,
              { color: isExceedingAvailable ? colors.danger : colors.success },
            ]}
          >
            {formatQty(summary.baseQty)} {summary.baseUnitName}
          </Text>
          <Text
            style={[
              styles.summaryNote,
              { color: isExceedingAvailable ? colors.danger : colors.success },
            ]}
          >
            {summary.baseQty <= 0
              ? 'Masukkan jumlah di atas 0 untuk simulasi'
              : isExceedingAvailable
                ? `Melebihi stok Bebas Jual — kurang ${formatQty(shortageBase)} ${summary.baseUnitName}`
                : 'Stok Bebas Jual mencukupi untuk jumlah ini'}
          </Text>
        </View>
        <Ionicons
          name={isExceedingAvailable ? 'alert-circle' : 'checkmark-circle'}
          size={28}
          color={isExceedingAvailable ? colors.danger : colors.success}
        />
      </View>

      {/* Conversion Table across all variant_units */}
      <View style={styles.tableWrap}>
        <Text style={[styles.tableHeader, { color: colors.textSecondary }]}>
          Hasil Konversi ke Seluruh Satuan Varian
        </Text>
        {summary.rows.map((row) => (
          <View
            key={row.unit.id}
            style={[styles.unitRow, { borderTopColor: colors.border }]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.unitName, { color: colors.text }]}>
                {row.unit.unit_name}{' '}
                <Text style={{ color: colors.textMuted, fontWeight: '600', fontSize: 12 }}>
                  {row.unit.is_base_unit
                    ? '(Dasar)'
                    : `(×${formatQty(row.conversionFactor)} ${summary.baseUnitName})`}
                </Text>
              </Text>
              <Text style={[styles.priceLine, { color: colors.textMuted }]}>
                Jual: {formatRupiah(row.unit.sell_price)}
                {row.unit.wholesale_price !== null && row.unit.wholesale_price !== undefined
                  ? ` • Grosir: ${formatRupiah(row.unit.wholesale_price)}`
                  : ''}
              </Text>
              {showEyeControl ? (
                <Text
                  style={[
                    styles.buyPriceLine,
                    { color: showSensitiveBuyPrice ? colors.warning : colors.textMuted },
                  ]}
                >
                  Modal:{' '}
                  {showSensitiveBuyPrice && row.unit.buy_price !== null
                    ? `${formatRupiah(row.unit.buy_price)}${
                        row.estimatedBuyTotal !== null && summary.baseQty > 0
                          ? ` (Est. ${formatRupiah(row.estimatedBuyTotal)})`
                          : ''
                      }`
                    : '•••••• (tekan ikon mata)'}
                </Text>
              ) : null}
            </View>

            <View style={styles.convRight}>
              <Text style={[styles.convVal, { color: colors.primary }]}>
                {formatQty(row.equivalentQty)} {row.unit.unit_name}
              </Text>
              {row.breakdownLabel !== `${formatQty(row.equivalentQty)} ${row.unit.unit_name}` ? (
                <Text style={[styles.breakdownText, { color: colors.textSecondary }]}>
                  {row.breakdownLabel}
                </Text>
              ) : null}
              {summary.baseQty > 0 ? (
                <Text style={[styles.estSellText, { color: colors.textMuted }]}>
                  Est. {formatRupiah(row.estimatedSellTotal)}
                </Text>
              ) : null}
            </View>
          </View>
        ))}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  sectionSub: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  eyeBtn: {
    minHeight: 40,
    paddingHorizontal: 12,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  eyeBtnText: {
    fontSize: 12,
    fontWeight: '800',
  },
  modeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  modePill: {
    flex: 1,
    minHeight: 44,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  modePillText: {
    fontSize: 13,
    fontWeight: '800',
  },
  inputArea: {
    gap: 10,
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
  quickFillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  quickChip: {
    minHeight: 38,
    paddingHorizontal: 12,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickChipText: {
    fontSize: 12,
    fontWeight: '700',
  },
  mixedArea: {
    gap: 12,
  },
  summaryBanner: {
    borderRadius: RADII.lg,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  summaryLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  summaryValue: {
    fontSize: 20,
    fontWeight: '900',
    marginTop: 1,
  },
  summaryNote: {
    fontSize: 12,
    fontWeight: '700',
    marginTop: 2,
  },
  tableWrap: {
    gap: 4,
  },
  tableHeader: {
    fontSize: 12,
    fontWeight: '800',
    marginBottom: 4,
  },
  unitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    paddingBottom: 6,
    borderTopWidth: 1,
    gap: 8,
    minHeight: MIN_TOUCH_SIZE,
  },
  unitName: {
    fontSize: 14,
    fontWeight: '800',
  },
  priceLine: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  buyPriceLine: {
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
  },
  convRight: {
    alignItems: 'flex-end',
    maxWidth: '46%',
  },
  convVal: {
    fontSize: 15,
    fontWeight: '900',
    textAlign: 'right',
  },
  breakdownText: {
    fontSize: 11,
    fontWeight: '700',
    textAlign: 'right',
    marginTop: 1,
  },
  estSellText: {
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'right',
    marginTop: 1,
  },
});

import React, { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { formatQty, formatRupiah } from '../../src/utils/decimal';
import { QuantityStepper } from '../../src/components/ui/QuantityStepper';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { RADII } from '../../src/theme/tokens';

/**
 * Target Deep Link QR: `udsahabat://v/:id` (dan alias `bangunjaya://v/:id`).
 * Mengambil detail varian langsung dari `GET /api/v1/variants/:id` (Issue #11).
 */
export default function VariantDeepLinkScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useAppTheme();
  const [calcQty, setCalcQty] = useState(1);

  useWarehouseKeepAwake('variant-detail-screen', true);

  const variantId = typeof id === 'string' ? id : '';

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['variant-detail', variantId],
    queryFn: () => mobileApi.getVariantById(variantId),
    enabled: Boolean(variantId),
  });

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.muted, { color: colors.textMuted, marginTop: 12 }]}>
          Memuat detail varian...
        </Text>
      </View>
    );
  }

  if (error || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <Text style={[styles.errorTitle, { color: colors.danger }]}>
          {(error as Error)?.message || 'Varian tidak ditemukan.'}
        </Text>
        <FieldButton label="Muat Ulang" variant="secondary" compact onPress={() => refetch()} />
      </View>
    );
  }

  const baseUnit = data.units.find((u) => u.is_base_unit) || data.units[0];

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
    >
      {/* Header Product & Variant */}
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
        <Text style={[styles.productName, { color: colors.textMuted }]}>
          {data.product.name}
        </Text>
        <Text style={[styles.variantName, { color: colors.text }]}>{data.variant_name}</Text>
        <Text style={[styles.metaLine, { color: colors.textSecondary }]}>
          SKU: {data.sku} {data.barcode ? `• Barcode: ${data.barcode}` : '• Tanpa Barcode'}
        </Text>
      </View>

      {/* Stock 3 KPI Cards: Fisik / Ditahan / Bebas Jual */}
      <View style={styles.kpiRow}>
        <View
          style={[
            styles.kpiCard,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>Fisik</Text>
          <Text style={[styles.kpiValue, { color: colors.text }]}>
            {formatQty(data.current_stock)}
          </Text>
          <Text style={[styles.kpiUnit, { color: colors.textMuted }]}>
            {baseUnit?.unit_name || 'Unit'}
          </Text>
        </View>

        <View
          style={[
            styles.kpiCard,
            {
              backgroundColor: colors.warningSoft,
              borderColor: colors.warningBorder,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Text style={[styles.kpiLabel, { color: colors.warning }]}>Ditahan</Text>
          <Text style={[styles.kpiValue, { color: colors.warning }]}>
            {formatQty(data.reserved_stock)}
          </Text>
          <Text style={[styles.kpiUnit, { color: colors.warning }]}>Titipan</Text>
        </View>

        <View
          style={[
            styles.kpiCard,
            {
              backgroundColor: data.is_out_of_stock ? colors.dangerSoft : colors.successSoft,
              borderColor: data.is_out_of_stock ? colors.dangerBorder : colors.successBorder,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Text
            style={[
              styles.kpiLabel,
              { color: data.is_out_of_stock ? colors.danger : colors.success },
            ]}
          >
            Bebas Jual
          </Text>
          <Text
            style={[
              styles.kpiValue,
              { color: data.is_out_of_stock ? colors.danger : colors.success },
            ]}
          >
            {formatQty(data.available_stock)}
          </Text>
          <Text
            style={[
              styles.kpiUnit,
              { color: data.is_out_of_stock ? colors.danger : colors.success },
            ]}
          >
            {baseUnit?.unit_name || 'Unit'}
          </Text>
        </View>
      </View>

      {/* Multi-Unit Conversion Preview */}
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
          Satuan & Harga ({data.units.length})
        </Text>
        <QuantityStepper
          label="Simulasi Hitung"
          unitLabel={baseUnit?.unit_name || 'Unit'}
          value={calcQty}
          onChange={setCalcQty}
          min={1}
        />
        {data.units.map((u) => (
          <View
            key={u.id}
            style={[styles.unitRow, { borderTopColor: colors.border }]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.unitName, { color: colors.text }]}>
                {u.unit_name} {u.is_base_unit ? '(Dasar)' : `(×${formatQty(u.conversion_factor)})`}
              </Text>
              <Text style={[styles.muted, { color: colors.textMuted }]}>
                Jual: {formatRupiah(u.sell_price)}
                {u.buy_price !== null ? ` • Modal: ${formatRupiah(u.buy_price)}` : ''}
              </Text>
            </View>
            <Text style={[styles.unitConvVal, { color: colors.primary }]}>
              {formatQty(calcQty * u.conversion_factor)} {baseUnit?.unit_name || ''}
            </Text>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
  },
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 10,
  },
  productName: { fontSize: 13, fontWeight: '700' },
  variantName: { fontSize: 20, fontWeight: '900' },
  metaLine: { fontSize: 12, fontWeight: '600' },
  kpiRow: { flexDirection: 'row', gap: 10 },
  kpiCard: {
    flex: 1,
    borderRadius: RADII.xl,
    padding: 12,
    alignItems: 'center',
    gap: 2,
  },
  kpiLabel: { fontSize: 11, fontWeight: '700' },
  kpiValue: { fontSize: 22, fontWeight: '900' },
  kpiUnit: { fontSize: 11, fontWeight: '600' },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  unitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: 1,
    gap: 8,
  },
  unitName: { fontSize: 14, fontWeight: '800' },
  unitConvVal: { fontSize: 14, fontWeight: '800' },
  muted: { fontSize: 12 },
  errorTitle: { fontSize: 15, fontWeight: '700', textAlign: 'center' },
});

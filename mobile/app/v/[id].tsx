import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { formatQty, parseDecimal } from '../../src/utils/decimal';
import { convertFromUnit } from '../../src/utils/unitConversion';
import { MultiUnitCalculator } from '../../src/components/variant/MultiUnitCalculator';
import { LogisticsEstimateCard } from '../../src/components/variant/LogisticsEstimateCard';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { RADII } from '../../src/theme/tokens';

/**
 * Layar Detail Varian, Kalkulator Multi-Satuan & Estimasi Muatan (A2)
 * sekaligus target Deep Link QR `udsahabat://v/:id` (`bangunjaya://v/:id`).
 */
export default function VariantDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { can } = useAuth();
  const { colors } = useAppTheme();

  const [calcBaseQty, setCalcBaseQty] = useState<number>(1);

  useWarehouseKeepAwake('variant-detail-screen', true);

  const variantId = typeof id === 'string' ? id : '';

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['variant-detail', variantId],
    queryFn: () => mobileApi.getVariantById(variantId),
    enabled: Boolean(variantId),
  });

  const baseUnit = useMemo(() => {
    if (!data?.units?.length) return null;
    return data.units.find((u) => u.is_base_unit) || data.units[0];
  }, [data?.units]);

  const currentStock = parseDecimal(data?.current_stock, 0);
  const reservedStock = parseDecimal(data?.reserved_stock, 0);
  const availableStock = parseDecimal(data?.available_stock, 0);

  const stockLargestHighlight = useMemo(() => {
    if (!data?.units?.length || !baseUnit) return null;
    return convertFromUnit(availableStock, baseUnit.id, data.units).largestUnitHighlight;
  }, [data?.units, baseUnit, availableStock]);

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.muted, { color: colors.textMuted, marginTop: 12 }]}>
          Memuat detail varian & satuan...
        </Text>
      </View>
    );
  }

  if (error || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <Ionicons name="alert-circle-outline" size={44} color={colors.danger} />
        <Text style={[styles.errorTitle, { color: colors.danger }]}>
          {(error as Error)?.message || 'Varian tidak ditemukan.'}
        </Text>
        <FieldButton label="Muat Ulang" variant="secondary" compact onPress={() => refetch()} />
      </View>
    );
  }

  const baseUnitName = baseUnit?.unit_name || 'Unit';
  const attributeEntries = Object.entries(data.attributes || {}).filter(
    ([, val]) => val !== null && val !== undefined && String(val).trim() !== ''
  );
  const isUnbarcoded = !data.barcode && !data.product.barcode;
  const stockBadgeColor = data.is_out_of_stock
    ? colors.danger
    : data.is_low_stock
      ? colors.warning
      : colors.success;
  const stockBadgeBg = data.is_out_of_stock
    ? colors.dangerSoft
    : data.is_low_stock
      ? colors.warningSoft
      : colors.successSoft;
  const stockBadgeBorder = data.is_out_of_stock
    ? colors.dangerBorder
    : data.is_low_stock
      ? colors.warningBorder
      : colors.successBorder;

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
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
      {/* 1. Product & Variant Identity Card */}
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
        <View style={styles.badgesRow}>
          <View
            style={[
              styles.badge,
              { backgroundColor: stockBadgeBg, borderColor: stockBadgeBorder },
            ]}
          >
            <Text style={[styles.badgeText, { color: stockBadgeColor }]}>
              {data.is_out_of_stock
                ? 'Stok Habis'
                : data.is_low_stock
                  ? 'Stok Menipis'
                  : 'Stok Aman'}
            </Text>
          </View>
          {isUnbarcoded ? (
            <View
              style={[
                styles.badge,
                { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
              ]}
            >
              <Ionicons name="layers-outline" size={12} color={colors.primary} />
              <Text style={[styles.badgeText, { color: colors.primary }]}>
                Material Curah / Non-Barcode
              </Text>
            </View>
          ) : null}
          {data.product.category_name ? (
            <View
              style={[
                styles.badge,
                { backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong },
              ]}
            >
              <Text style={[styles.badgeText, { color: colors.textSecondary }]}>
                {data.product.category_name}
              </Text>
            </View>
          ) : null}
          {data.product.brand ? (
            <View
              style={[
                styles.badge,
                { backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong },
              ]}
            >
              <Text style={[styles.badgeText, { color: colors.textSecondary }]}>
                {data.product.brand}
              </Text>
            </View>
          ) : null}
        </View>

        <Text style={[styles.productName, { color: colors.textMuted }]}>
          {data.product.name}
        </Text>
        <Text style={[styles.variantName, { color: colors.text }]}>{data.variant_name}</Text>
        <Text style={[styles.metaLine, { color: colors.textSecondary }]}>
          SKU: {data.sku}
          {data.barcode ? ` • Barcode: ${data.barcode}` : ''}
        </Text>

        {attributeEntries.length > 0 ? (
          <View style={styles.attrRow}>
            {attributeEntries.map(([k, v]) => (
              <View
                key={k}
                style={[
                  styles.attrPill,
                  { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                ]}
              >
                <Text style={[styles.attrText, { color: colors.textSecondary }]}>
                  {k}: <Text style={{ color: colors.text, fontWeight: '800' }}>{String(v)}</Text>
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {/* 2. Stock 3 KPI Cards: Fisik / Ditahan / Bebas Jual */}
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
          <Text style={[styles.kpiValue, { color: colors.text }]}>{formatQty(currentStock)}</Text>
          <Text style={[styles.kpiUnit, { color: colors.textMuted }]}>{baseUnitName}</Text>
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
            {formatQty(reservedStock)}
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
            {formatQty(availableStock)}
          </Text>
          <Text
            style={[
              styles.kpiUnit,
              { color: data.is_out_of_stock ? colors.danger : colors.success },
            ]}
          >
            {baseUnitName}
          </Text>
        </View>
      </View>

      {stockLargestHighlight ? (
        <View
          style={[
            styles.highlightStrip,
            {
              backgroundColor: colors.primarySoft,
              borderColor: colors.primaryBorder,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Ionicons name="cube-outline" size={16} color={colors.primary} />
          <Text style={[styles.highlightText, { color: colors.primary }]}>
            Stok Bebas Jual setara {stockLargestHighlight} (Batas minimum: {formatQty(data.min_stock)} {baseUnitName})
          </Text>
        </View>
      ) : null}

      {/* 3. Interactive Multi-Unit Calculator (RBAC + Eye Toggle for buy_price) */}
      <MultiUnitCalculator
        units={data.units}
        currentStock={currentStock}
        availableStock={availableStock}
        canViewBuyPrice={can('products:view_buy_price')}
        onBaseQtyChange={setCalcBaseQty}
      />

      {/* 4. Reactive Logistics & Truck Load Estimate Card */}
      <LogisticsEstimateCard
        baseQty={calcBaseQty}
        baseUnitName={baseUnitName}
        product={data.product}
      />

      {/* 5. Quick Field Action: Scan Next Item */}
      <FieldButton
        label="Pindai Barcode / QR Barang Lain"
        variant="secondary"
        onPress={() =>
          router.replace({
            pathname: '/(tabs)/scan',
            params: { openScanner: String(Date.now()) },
          } as any)
        }
        icon={<Ionicons name="scan-outline" size={20} color={colors.text} />}
      />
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
    gap: 8,
  },
  badgesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 2,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  productName: { fontSize: 13, fontWeight: '700' },
  variantName: { fontSize: 21, fontWeight: '900' },
  metaLine: { fontSize: 12, fontWeight: '600' },
  attrRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  attrPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: RADII.md,
    borderWidth: 1,
  },
  attrText: {
    fontSize: 12,
    fontWeight: '600',
  },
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
  highlightStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: RADII.lg,
  },
  highlightText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '800',
  },
  muted: { fontSize: 13, fontWeight: '600' },
  errorTitle: { fontSize: 15, fontWeight: '700', textAlign: 'center' },
});

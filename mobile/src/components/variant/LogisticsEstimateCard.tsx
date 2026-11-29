import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { formatQty } from '../../utils/decimal';
import { calculateLogisticsEstimate } from '../../utils/unitConversion';
import { RADII } from '../../theme/tokens';
import type { VariantProductSummary } from '../../types';

interface LogisticsEstimateCardProps {
  baseQty: number;
  baseUnitName: string;
  product: VariantProductSummary;
}

export const LogisticsEstimateCard: React.FC<LogisticsEstimateCardProps> = ({
  baseQty,
  baseUnitName,
  product,
}) => {
  const { colors } = useAppTheme();

  const estimate = useMemo(
    () => calculateLogisticsEstimate(baseQty, product),
    [baseQty, product]
  );

  const hasSpecs = Boolean(
    product.material || product.specifications || product.supplier_name
  );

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
      <View style={styles.headerRow}>
        <Ionicons name="bus-outline" size={20} color={colors.primary} />
        <Text style={[styles.title, { color: colors.text }]}>
          Estimasi Muatan & Info Logistik
        </Text>
      </View>

      <Text style={[styles.sub, { color: colors.textMuted }]}>
        Dihitung otomatis untuk {formatQty(baseQty)} {baseUnitName} dari kalkulator di atas
      </Text>

      {/* Weight & Volume KPIs */}
      {estimate.unitWeightKg !== null || estimate.hasDimensions ? (
        <View style={styles.metricsRow}>
          <View
            style={[
              styles.metricBox,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.metricLabel, { color: colors.textMuted }]}>
              Estimasi Total Berat
            </Text>
            <Text style={[styles.metricValue, { color: colors.text }]}>
              {estimate.formattedWeight || '—'}
            </Text>
            <Text style={[styles.metricHint, { color: colors.textSecondary }]}>
              {estimate.unitWeightKg !== null
                ? `${formatQty(estimate.unitWeightKg)} kg / ${baseUnitName}`
                : 'Berat satuan belum diatur'}
            </Text>
          </View>

          <View
            style={[
              styles.metricBox,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.metricLabel, { color: colors.textMuted }]}>
              Dimensi & Volume
            </Text>
            <Text style={[styles.metricValue, { color: colors.text }]}>
              {estimate.formattedVolume || '—'}
            </Text>
            <Text style={[styles.metricHint, { color: colors.textSecondary }]}>
              {estimate.formattedDimensions || 'Dimensi P×L×T belum diatur'}
            </Text>
          </View>
        </View>
      ) : (
        <View
          style={[
            styles.emptyLogistics,
            {
              backgroundColor: colors.surfaceAlt,
              borderColor: colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Ionicons name="information-circle-outline" size={18} color={colors.textMuted} />
          <Text style={[styles.emptyLogisticsText, { color: colors.textMuted }]}>
            Berat dan dimensi satuan belum diatur di master produk.
          </Text>
        </View>
      )}

      {/* Vehicle Class Recommendation */}
      {estimate.vehicle ? (
        <View
          style={[
            styles.vehicleBanner,
            {
              backgroundColor: colors.infoSoft,
              borderColor: colors.infoBorder,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Ionicons name="car-outline" size={22} color={colors.info} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.vehicleLabel, { color: colors.info }]}>
              Rekomendasi Armada Minimal
            </Text>
            <Text style={[styles.vehicleValue, { color: colors.info }]}>
              {estimate.vehicle.label} ({estimate.vehicle.capacityLabel})
            </Text>
          </View>
        </View>
      ) : null}

      {/* Specs, Material & Supplier */}
      {hasSpecs ? (
        <View style={[styles.specSection, { borderTopColor: colors.border }]}>
          {product.supplier_name ? (
            <View style={styles.specRow}>
              <Text style={[styles.specKey, { color: colors.textMuted }]}>Supplier</Text>
              <Text style={[styles.specVal, { color: colors.text }]}>
                {product.supplier_name}
                {product.supplier_code ? ` (${product.supplier_code})` : ''}
              </Text>
            </View>
          ) : null}
          {product.material ? (
            <View style={styles.specRow}>
              <Text style={[styles.specKey, { color: colors.textMuted }]}>Bahan</Text>
              <Text style={[styles.specVal, { color: colors.text }]}>{product.material}</Text>
            </View>
          ) : null}
          {product.specifications ? (
            <View style={styles.specRow}>
              <Text style={[styles.specKey, { color: colors.textMuted }]}>Spesifikasi</Text>
              <Text style={[styles.specVal, { color: colors.text }]}>{product.specifications}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontSize: 15,
    fontWeight: '800',
  },
  sub: {
    fontSize: 12,
    fontWeight: '600',
  },
  metricsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  metricBox: {
    flex: 1,
    borderRadius: RADII.lg,
    padding: 12,
    gap: 3,
  },
  metricLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  metricValue: {
    fontSize: 16,
    fontWeight: '900',
  },
  metricHint: {
    fontSize: 11,
    fontWeight: '600',
  },
  emptyLogistics: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.lg,
  },
  emptyLogisticsText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
  },
  vehicleBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: RADII.lg,
  },
  vehicleLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  vehicleValue: {
    fontSize: 14,
    fontWeight: '900',
  },
  specSection: {
    borderTopWidth: 1,
    paddingTop: 10,
    gap: 6,
  },
  specRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  specKey: {
    fontSize: 12,
    fontWeight: '700',
    minWidth: 80,
  },
  specVal: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'right',
  },
});

import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { useOfflineSync } from '../../context/OfflineSyncContext';
import { mobileApi } from '../../services/apiClient';
import type { MovementClass } from '../../types';
import { formatQty } from '../../utils/decimal';

interface VariantVelocityCardProps {
  variantId: string;
}

const MOVEMENT_LABEL: Record<MovementClass, string> = {
  FAST_MOVING: 'Fast Moving',
  MEDIUM_MOVING: 'Medium',
  SLOW_MOVING: 'Slow Moving',
  DEAD_STOCK: 'Dead Stock',
  NO_STOCK_NO_HISTORY: 'Belum Ada Riwayat',
};

export const VariantVelocityCard: React.FC<VariantVelocityCardProps> = ({ variantId }) => {
  const { colors } = useAppTheme();
  const { isOffline } = useOfflineSync();

  const { data, isLoading, isError } = useQuery({
    queryKey: ['variant-velocity', variantId],
    queryFn: () => mobileApi.getVariantVelocityDetail(variantId, { days: 30, targetCoverDays: 14 }),
    enabled: Boolean(variantId) && !isOffline,
    staleTime: 60_000,
    retry: 0,
  });

  if (isOffline && !data) {
    return null;
  }

  if (isLoading) {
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
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={[styles.loadingText, { color: colors.textSecondary }]}>
            Menghitung kecepatan habis (30 hari)...
          </Text>
        </View>
      </View>
    );
  }

  if (isError || !data) {
    return null;
  }

  const v = data.variant;
  const badgeBg =
    v.movement_class === 'FAST_MOVING'
      ? colors.successSoft
      : v.movement_class === 'DEAD_STOCK'
        ? colors.dangerSoft
        : v.movement_class === 'SLOW_MOVING'
          ? colors.warningSoft
          : colors.surfaceAlt;
  const badgeBorder =
    v.movement_class === 'FAST_MOVING'
      ? colors.successBorder
      : v.movement_class === 'DEAD_STOCK'
        ? colors.dangerBorder
        : v.movement_class === 'SLOW_MOVING'
          ? colors.warningBorder
          : colors.border;
  const badgeText =
    v.movement_class === 'FAST_MOVING'
      ? colors.success
      : v.movement_class === 'DEAD_STOCK'
        ? colors.danger
        : v.movement_class === 'SLOW_MOVING'
          ? colors.warning
          : colors.textSecondary;

  const isDosCritical = v.days_of_supply !== null && v.days_of_supply <= 7;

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
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ionicons name="speedometer-outline" size={18} color={colors.primary} />
          <Text style={[styles.title, { color: colors.text }]}>
            Kecepatan Habis (30 Hr)
          </Text>
        </View>
        <View style={[styles.badge, { backgroundColor: badgeBg, borderColor: badgeBorder }]}>
          <Text style={[styles.badgeText, { color: badgeText }]}>
            {MOVEMENT_LABEL[v.movement_class]}
          </Text>
        </View>
      </View>

      <View style={styles.metricsGrid}>
        <View style={[styles.metricBox, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
          <Text style={[styles.metricLabel, { color: colors.textMuted }]}>Laju Keluar</Text>
          <Text style={[styles.metricValue, { color: colors.text }]}>
            {v.adjusted_daily_outflow}{' '}
            <Text style={[styles.metricUnit, { color: colors.textMuted }]}>
              {v.base_unit}/hr
            </Text>
          </Text>
        </View>

        <View
          style={[
            styles.metricBox,
            {
              backgroundColor:
                v.current_stock <= 0 || isDosCritical ? colors.dangerSoft : colors.surfaceAlt,
              borderColor:
                v.current_stock <= 0 || isDosCritical ? colors.dangerBorder : colors.border,
            },
          ]}
        >
          <Text
            style={[
              styles.metricLabel,
              { color: v.current_stock <= 0 || isDosCritical ? colors.danger : colors.textMuted },
            ]}
          >
            {v.current_stock <= 0 ? 'Sudah Kosong' : 'Est. Sisa Hari'}
          </Text>
          <Text
            style={[
              styles.metricValue,
              { color: v.current_stock <= 0 || isDosCritical ? colors.danger : colors.text },
            ]}
          >
            {v.current_stock <= 0
              ? `${v.days_out_of_stock ?? 0} hr`
              : v.days_of_supply !== null
                ? `${v.days_of_supply} hr`
                : 'Stabil'}
          </Text>
        </View>

        <View style={[styles.metricBox, { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}>
          <Text style={[styles.metricLabel, { color: colors.primary }]}>Saran Order</Text>
          <Text style={[styles.metricValue, { color: colors.primary }]}>
            {v.suggested_reorder_qty > 0
              ? `${formatQty(v.suggested_reorder_qty)} ${v.base_unit}`
              : 'Aman'}
          </Text>
        </View>
      </View>

      <Text style={[styles.footerHint, { color: colors.textSecondary }]}>
        Keluar 30 hr: {formatQty(v.net_demand_qty)} {v.base_unit} ({v.outbound_tx_count}x)
        {v.days_since_last_outbound !== null
          ? ` • Terakhir keluar ${v.days_since_last_outbound === 0 ? 'hari ini' : `${v.days_since_last_outbound} hr lalu`}`
          : ' • Belum ada penjualan'}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    padding: 14,
    gap: 10,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 12,
    fontWeight: '600',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    fontSize: 14,
    fontWeight: '800',
  },
  badge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  metricsGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  metricBox: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  metricLabel: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  metricValue: {
    fontSize: 15,
    fontWeight: '900',
    marginTop: 2,
  },
  metricUnit: {
    fontSize: 11,
    fontWeight: '600',
  },
  footerHint: {
    fontSize: 11,
    fontWeight: '500',
  },
});

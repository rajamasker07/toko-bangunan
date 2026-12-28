import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { formatQty } from '@sahabat/shared/format';
import type { WarehouseAllocationItem } from '../types';

interface AllocationBadgesProps {
  allocations?: WarehouseAllocationItem[];
  baseUnitName: string;
  loading?: boolean;
  expired?: boolean;
  errorText?: string | null;
  fallbackSiteName?: string | null;
}

export const AllocationBadges: React.FC<AllocationBadgesProps> = ({
  allocations,
  baseUnitName,
  loading = false,
  expired = false,
  errorText = null,
  fallbackSiteName = null,
}) => {
  const hasAllocations = Boolean(allocations && allocations.length > 0);
  const isSplit = Boolean(allocations && allocations.length > 1);

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.label}>Alokasi Gudang (Otomatis):</Text>
        {loading ? (
          <View style={styles.statusInline}>
            <ActivityIndicator size="small" color="#d97706" />
            <Text style={styles.statusText}>Mengalokasikan...</Text>
          </View>
        ) : expired ? (
          <Text style={styles.expiredText}>Hold kedaluwarsa</Text>
        ) : isSplit ? (
          <Text style={styles.splitText}>Split {allocations!.length} lokasi</Text>
        ) : null}
      </View>

      {errorText ? (
        <View style={styles.errorBadge}>
          <Text style={styles.errorBadgeText}>{errorText}</Text>
        </View>
      ) : hasAllocations ? (
        <View style={styles.badgeWrap}>
          {allocations!.map((slice) => {
            const isMain = slice.site_type === 'MAIN_STORE';
            return (
              <View
                key={`${slice.site_id}-${slice.qty_base}`}
                style={[
                  styles.badge,
                  isMain ? styles.badgeMain : styles.badgeWarehouse,
                  expired && styles.badgeExpired,
                ]}
              >
                <View
                  style={[
                    styles.dot,
                    isMain ? styles.dotMain : styles.dotWarehouse,
                  ]}
                />
                <Text style={styles.badgeText}>
                  {slice.site_name}: {formatQty(slice.qty_base)} {baseUnitName}
                </Text>
              </View>
            );
          })}
        </View>
      ) : fallbackSiteName ? (
        <View style={styles.badgeWrap}>
          <View style={[styles.badge, styles.badgeNeutral]}>
            <Text style={styles.badgeText}>{fallbackSiteName}</Text>
          </View>
        </View>
      ) : (
        <Text style={styles.emptyText}>Menunggu alokasi server...</Text>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    gap: 5,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  label: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748b',
  },
  statusInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#b45309',
  },
  expiredText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#d97706',
  },
  splitText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0369a1',
  },
  badgeWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  badgeMain: {
    backgroundColor: '#f0fdf4',
    borderColor: '#bbf7d0',
  },
  badgeWarehouse: {
    backgroundColor: '#eff6ff',
    borderColor: '#bfdbfe',
  },
  badgeNeutral: {
    backgroundColor: '#f8fafc',
    borderColor: '#cbd5e1',
  },
  badgeExpired: {
    opacity: 0.65,
    borderColor: '#f59e0b',
    backgroundColor: '#fffbeb',
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 999,
  },
  dotMain: {
    backgroundColor: '#16a34a',
  },
  dotWarehouse: {
    backgroundColor: '#2563eb',
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0f172a',
  },
  errorBadge: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
  },
  errorBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#b91c1c',
  },
  emptyText: {
    fontSize: 11,
    color: '#94a3b8',
    fontStyle: 'italic',
  },
});

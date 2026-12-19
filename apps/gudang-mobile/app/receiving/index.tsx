import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useDebouncedValue } from '../../src/hooks/useDebouncedValue';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { formatQty, parseDecimal } from '../../src/utils/decimal';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type { GoodsReceiptDetailPayload, GoodsReceiptListFilters } from '../../src/types';

type FilterChipKey = 'active' | 'pending' | 'partial' | 'completed' | 'rejected' | 'all';

const FILTER_CHIPS: Array<{ key: FilterChipKey; label: string }> = [
  { key: 'active', label: 'Aktif (Bongkar)' },
  { key: 'pending', label: 'Menunggu' },
  { key: 'partial', label: 'Parsial' },
  { key: 'rejected', label: 'Ada Tolakan' },
  { key: 'completed', label: 'Selesai' },
  { key: 'all', label: 'Semua' },
];

export default function GoodsReceiptsListScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ filter?: string }>();
  const { can } = useAuth();
  const { activeSiteId } = useActiveSite();
  const { colors } = useAppTheme();

  useWarehouseKeepAwake('goods-receipts-list-screen', true);

  const initialChip: FilterChipKey =
    params.filter === 'pending' ||
    params.filter === 'partial' ||
    params.filter === 'completed' ||
    params.filter === 'rejected' ||
    params.filter === 'all'
      ? params.filter
      : 'active';

  const [selectedChip, setSelectedChip] = useState<FilterChipKey>(initialChip);
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 300);
  const [fabExpanded, setFabExpanded] = useState(true);
  const lastScrollY = useRef(0);

  const canCreateReceipt = can('stock:adjust');

  const handleListScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = e.nativeEvent.contentOffset.y;
    const prev = lastScrollY.current;
    if (y > prev + 10 && y > 32 && fabExpanded) {
      setFabExpanded(false);
    } else if ((y < prev - 8 || y <= 10) && !fabExpanded) {
      setFabExpanded(true);
    }
    lastScrollY.current = y;
  };

  const queryFilters = useMemo<GoodsReceiptListFilters>(() => {
    const f: GoodsReceiptListFilters = {
      siteId: activeSiteId || undefined,
      search: debouncedSearch.trim() || undefined,
      limit: 40,
      offset: 0,
    };

    if (selectedChip === 'active') {
      f.status = 'ACTIVE';
    } else if (selectedChip === 'pending') {
      f.status = 'PENDING';
    } else if (selectedChip === 'partial') {
      f.status = 'PARTIAL';
    } else if (selectedChip === 'completed') {
      f.status = 'COMPLETED';
    } else if (selectedChip === 'rejected') {
      f.status = 'ALL';
      f.hasRejection = true;
    } else {
      f.status = 'ALL';
    }

    return f;
  }, [selectedChip, debouncedSearch, activeSiteId]);

  const {
    data: summary,
    refetch: refetchSummary,
    isFetching: summaryFetching,
  } = useQuery({
    queryKey: ['goods-receipts-summary'],
    queryFn: () => mobileApi.getGoodsReceiptSummary(),
  });

  const {
    data: listRes,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: ['goods-receipts-list', queryFilters],
    queryFn: () => mobileApi.getGoodsReceipts(queryFilters),
  });

  const items = listRes?.items || [];

  const getStatusMeta = (status: string) => {
    switch (status) {
      case 'PENDING':
        return {
          label: 'MENUNGGU BONGKAR',
          color: colors.warning,
          bg: colors.warningSoft,
          border: colors.warningBorder,
        };
      case 'PARTIAL':
        return {
          label: 'TERIMA PARSIAL',
          color: colors.primary,
          bg: colors.primarySoft,
          border: colors.primaryBorder,
        };
      case 'COMPLETED':
        return {
          label: 'SELESAI PENUH',
          color: colors.success,
          bg: colors.successSoft,
          border: colors.successBorder,
        };
      case 'CLOSED_PARTIAL':
        return {
          label: 'DITUTUP PARSIAL',
          color: colors.info,
          bg: colors.infoSoft,
          border: colors.infoBorder,
        };
      case 'CANCELLED':
        return {
          label: 'DIBATALKAN',
          color: colors.danger,
          bg: colors.dangerSoft,
          border: colors.dangerBorder,
        };
      default:
        return {
          label: status,
          color: colors.textSecondary,
          bg: colors.surfaceAlt,
          border: colors.borderStrong,
        };
    }
  };

  const renderReceiptCard = ({ item }: { item: GoodsReceiptDetailPayload }) => {
    const meta = getStatusMeta(item.status);
    const totalExpected = parseDecimal(item.total_expected_base, 0);
    const totalReceived = parseDecimal(item.total_received_base, 0);
    const totalRejected = parseDecimal(item.total_rejected_base, 0);
    const totalRemaining = parseDecimal(item.total_remaining_base, 0);
    const progressPct =
      totalExpected > 0
        ? Math.min(100, Math.round(((totalReceived + totalRejected) / totalExpected) * 100))
        : 0;
    const previewItems = Array.isArray(item.items) ? item.items.slice(0, 3) : [];

    return (
      <Pressable
        onPress={() => {
          triggerFieldFeedback('tap');
          router.push(`/receiving/${encodeURIComponent(item.id)}` as any);
        }}
        style={({ pressed }) => [
          styles.card,
          {
            backgroundColor: colors.surface,
            borderColor: totalRejected > 0 ? colors.warningBorder : colors.border,
            borderWidth: colors.borderWidth,
            opacity: pressed ? 0.88 : 1,
          },
        ]}
      >
        <View style={styles.cardTopRow}>
          <Text style={[styles.receiptCode, { color: colors.primary }]}>{item.receipt_code}</Text>
          <View
            style={[
              styles.statusPill,
              { backgroundColor: meta.bg, borderColor: meta.border },
            ]}
          >
            <Text style={[styles.statusText, { color: meta.color }]}>{meta.label}</Text>
          </View>
        </View>

        <Text style={[styles.supplierName, { color: colors.text }]}>{item.supplier_name}</Text>

        <View style={styles.metaBadgesRow}>
          {item.delivery_note_no ? (
            <View style={[styles.metaChip, { backgroundColor: colors.surfaceAlt }]}>
              <Ionicons name="document-text-outline" size={13} color={colors.textSecondary} />
              <Text style={[styles.metaChipText, { color: colors.textSecondary }]}>
                SJ: {item.delivery_note_no}
              </Text>
            </View>
          ) : null}
          {item.vehicle_plate ? (
            <View style={[styles.metaChip, { backgroundColor: colors.surfaceAlt }]}>
              <Ionicons name="car-outline" size={13} color={colors.textSecondary} />
              <Text style={[styles.metaChipText, { color: colors.textSecondary }]}>
                {item.vehicle_plate}
              </Text>
            </View>
          ) : null}
          {item.driver_name ? (
            <View style={[styles.metaChip, { backgroundColor: colors.surfaceAlt }]}>
              <Ionicons name="person-outline" size={13} color={colors.textSecondary} />
              <Text style={[styles.metaChipText, { color: colors.textSecondary }]}>
                {item.driver_name}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Progress Bar & Summary */}
        <View style={styles.progressSection}>
          <View style={styles.progressLabelsRow}>
            <Text style={[styles.progressLabel, { color: colors.success }]}>
              Bagus: {formatQty(totalReceived)}
            </Text>
            {totalRejected > 0 ? (
              <Text style={[styles.progressLabel, { color: colors.danger }]}>
                Ditolak Truk: {formatQty(totalRejected)}
              </Text>
            ) : null}
            <Text style={[styles.progressLabel, { color: colors.textMuted }]}>
              Sisa: {formatQty(totalRemaining)} ({progressPct}%)
            </Text>
          </View>
          <View style={[styles.progressTrack, { backgroundColor: colors.surfaceAlt }]}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${progressPct}%`,
                  backgroundColor:
                    item.status === 'COMPLETED' ? colors.success : colors.primary,
                },
              ]}
            />
          </View>
        </View>

        {/* Preview Items */}
        {previewItems.map((pi) => (
          <Text
            key={pi.id}
            style={[styles.previewItemText, { color: colors.textSecondary }]}
            numberOfLines={1}
          >
            • {pi.product_name} — {pi.variant_name}:{' '}
            <Text style={{ fontWeight: '800', color: colors.text }}>
              {formatQty(pi.qty_received_base)}/{formatQty(pi.qty_expected_base)}{' '}
              {pi.base_unit_name}
            </Text>
            {parseDecimal(pi.qty_rejected_base, 0) > 0
              ? ` (Ditolak: ${formatQty(pi.qty_rejected_base)})`
              : ''}
          </Text>
        ))}

        <View style={[styles.cardFooter, { borderTopColor: colors.border }]}>
          <Text style={[styles.footerTime, { color: colors.textMuted }]}>
            {new Date(item.created_at).toLocaleString('id-ID', {
              day: '2-digit',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            • Oleh {item.created_by}
          </Text>
          <View style={styles.openHint}>
            <Text style={[styles.openHintText, { color: colors.primary }]}>
              {item.status === 'PENDING' || item.status === 'PARTIAL' ? 'Bongkar' : 'Detail'}
            </Text>
            <Ionicons name="chevron-forward" size={16} color={colors.primary} />
          </View>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      {/* Top Action & KPI Strip */}
      <View
        style={[
          styles.topPanel,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
            borderBottomWidth: colors.borderWidth,
          },
        ]}
      >
        <View style={styles.kpiRow}>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setSelectedChip('active');
            }}
            style={[
              styles.kpiPill,
              {
                backgroundColor: colors.primarySoft,
                borderColor: colors.primaryBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiVal, { color: colors.primary }]}>
              {summary?.active_count ?? 0}
            </Text>
            <Text style={[styles.kpiLbl, { color: colors.primary }]}>Aktif</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setSelectedChip('partial');
            }}
            style={[
              styles.kpiPill,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warningBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiVal, { color: colors.warning }]}>
              {summary?.partial_count ?? 0}
            </Text>
            <Text style={[styles.kpiLbl, { color: colors.warning }]}>Parsial</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setSelectedChip('rejected');
            }}
            style={[
              styles.kpiPill,
              {
                backgroundColor: colors.dangerSoft,
                borderColor: colors.dangerBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiVal, { color: colors.danger }]}>
              {summary?.with_rejection_count ?? 0}
            </Text>
            <Text style={[styles.kpiLbl, { color: colors.danger }]}>Ada Tolakan</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setSelectedChip('completed');
            }}
            style={[
              styles.kpiPill,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.successBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiVal, { color: colors.success }]}>
              {summary?.completed_today_count ?? 0}
            </Text>
            <Text style={[styles.kpiLbl, { color: colors.success }]}>Hari Ini</Text>
          </Pressable>
        </View>

        {/* Search Input */}
        <View
          style={[
            styles.searchBox,
            {
              backgroundColor: colors.surfaceAlt,
              borderColor: colors.borderStrong,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Ionicons name="search" size={18} color={colors.textMuted} />
          <TextInput
            value={searchInput}
            onChangeText={setSearchInput}
            placeholder="Cari kode GR, surat jalan, plat truk, supplier, material..."
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.text }]}
          />
          {searchInput ? (
            <Pressable onPress={() => setSearchInput('')} hitSlop={10}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        {/* Filter Chips */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsRow}
        >
          {FILTER_CHIPS.map((chip) => {
            const active = selectedChip === chip.key;
            return (
              <Pressable
                key={chip.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setSelectedChip(chip.key);
                }}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: active ? colors.primary : colors.surfaceAlt,
                    borderColor: active ? colors.primary : colors.borderStrong,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterChipText,
                    { color: active ? colors.primaryText : colors.text },
                  ]}
                >
                  {chip.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* List */}
      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        renderItem={renderReceiptCard}
        onScroll={handleListScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={(isFetching || summaryFetching) && !isLoading}
            onRefresh={() => {
              void refetch();
              void refetchSummary();
            }}
            tintColor={colors.primary}
          />
        }
        ListEmptyComponent={
          isLoading ? (
            <View style={styles.emptyBox}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Memuat daftar penerimaan truk...
              </Text>
            </View>
          ) : error ? (
            <View style={styles.emptyBox}>
              <Ionicons name="cloud-offline-outline" size={38} color={colors.danger} />
              <Text style={[styles.emptyTitle, { color: colors.danger }]}>
                Gagal memuat dokumen penerimaan
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                {(error as Error)?.message}
              </Text>
              <FieldButton
                label="Coba Lagi"
                variant="secondary"
                compact
                onPress={() => {
                  void refetch();
                }}
              />
            </View>
          ) : (
            <View style={styles.emptyBox}>
              <Ionicons name="cube-outline" size={42} color={colors.textMuted} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Belum ada dokumen penerimaan truk
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                Ketuk tombol &ldquo;+ Nota Baru&rdquo; di kanan bawah saat truk pemasok tiba di dok
                gudang.
              </Text>
            </View>
          )
        }
      />

      {canCreateReceipt ? (
        <Pressable
          onPress={() => {
            triggerFieldFeedback('tap');
            router.push('/receiving/create' as any);
          }}
          accessibilityLabel="Terima truk atau nota supplier baru"
          style={({ pressed }) => [
            styles.fab,
            fabExpanded ? styles.fabExpanded : styles.fabShrunk,
            {
              backgroundColor: colors.primary,
              opacity: pressed ? 0.9 : 1,
              transform: [{ scale: pressed ? 0.96 : 1 }],
            },
          ]}
        >
          <Ionicons name="add" size={24} color={colors.primaryText} />
          {fabExpanded ? (
            <Text style={[styles.fabLabel, { color: colors.primaryText }]}>Nota Baru</Text>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topPanel: {
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 10,
    gap: 10,
  },
  kpiRow: {
    flexDirection: 'row',
    gap: 8,
  },
  kpiPill: {
    flex: 1,
    borderRadius: RADII.lg,
    paddingVertical: 8,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  kpiVal: {
    fontSize: 18,
    fontWeight: '900',
  },
  kpiLbl: {
    fontSize: 11,
    fontWeight: '800',
    marginTop: 2,
  },
  searchBox: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
  },
  chipsRow: {
    gap: 8,
    paddingVertical: 2,
  },
  filterChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: RADII.pill,
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '800',
  },
  listContent: {
    padding: 14,
    gap: 12,
    paddingBottom: 96,
  },
  fab: {
    position: 'absolute',
    right: 18,
    bottom: 22,
    height: 54,
    borderRadius: 27,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 7,
  },
  fabExpanded: {
    paddingHorizontal: 18,
    gap: 6,
  },
  fabShrunk: {
    width: 54,
    paddingHorizontal: 0,
  },
  fabLabel: {
    fontSize: 14,
    fontWeight: '800',
  },
  card: {
    borderRadius: RADII.xl,
    padding: 15,
    gap: 8,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  receiptCode: {
    fontSize: 15,
    fontWeight: '900',
  },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  statusText: {
    fontSize: 10,
    fontWeight: '900',
  },
  supplierName: {
    fontSize: 16,
    fontWeight: '800',
  },
  metaBadgesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: RADII.md,
  },
  metaChipText: {
    fontSize: 12,
    fontWeight: '700',
  },
  progressSection: {
    gap: 5,
    marginTop: 2,
  },
  progressLabelsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  progressLabel: {
    fontSize: 12,
    fontWeight: '800',
  },
  progressTrack: {
    height: 8,
    borderRadius: RADII.pill,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: RADII.pill,
  },
  previewItemText: {
    fontSize: 12,
    lineHeight: 17,
  },
  cardFooter: {
    borderTopWidth: 1,
    paddingTop: 8,
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  footerTime: {
    fontSize: 11,
    fontWeight: '600',
  },
  openHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  openHintText: {
    fontSize: 12,
    fontWeight: '800',
  },
  emptyBox: {
    padding: 32,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
  },
  emptyDesc: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
});

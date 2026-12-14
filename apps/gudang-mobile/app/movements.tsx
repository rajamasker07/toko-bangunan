import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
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
import { useAppTheme } from '../src/context/ThemeContext';
import { useActiveSite } from '../src/context/ActiveSiteContext';
import { useDebouncedValue } from '../src/hooks/useDebouncedValue';
import { mobileApi } from '../src/services/apiClient';
import { MovementAuditCard } from '../src/components/audit/MovementAuditCard';
import { FieldButton } from '../src/components/ui/FieldButton';
import { triggerFieldFeedback } from '../src/utils/feedback';
import { MIN_TOUCH_SIZE, RADII } from '../src/theme/tokens';
import type { StockActionType, StockMovementItem } from '../src/types';

type MovementTypeFilter = StockActionType | 'ALL';

const TYPE_FILTERS: Array<{ key: MovementTypeFilter; label: string }> = [
  { key: 'ALL', label: 'Semua' },
  { key: 'PURCHASE_RESTOCK', label: 'Restock' },
  { key: 'STOCK_OPNAME', label: 'Opname' },
  { key: 'DAMAGED_EXPIRED', label: 'Rusak' },
  { key: 'RETURN_IN', label: 'Retur Masuk' },
  { key: 'RETURN_OUT', label: 'Retur Supplier' },
  { key: 'RESERVATION_PICKUP', label: 'Pickup Titipan' },
  { key: 'SALE_DEDUCT', label: 'Penjualan' },
];

const PAGE_SIZE = 30;

/**
 * Layar Audit Riwayat Mutasi Stok Lengkap (E1) via `GET /api/v1/stock/movements`.
 */
export default function StockMovementsAuditScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ variantId?: string }>();
  const { activeSiteId } = useActiveSite();
  const { colors } = useAppTheme();

  const [variantIdFilter, setVariantIdFilter] = useState<string>(
    typeof params.variantId === 'string' ? params.variantId : ''
  );
  const [typeFilter, setTypeFilter] = useState<MovementTypeFilter>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);

  const debouncedSearch = useDebouncedValue(searchInput, 350);

  useEffect(() => {
    setLimit(PAGE_SIZE);
  }, [typeFilter, debouncedSearch, variantIdFilter]);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['stock-movements', variantIdFilter, typeFilter, debouncedSearch, limit, activeSiteId],
    queryFn: () =>
      mobileApi.getStockMovements({
        variantId: variantIdFilter || undefined,
        siteId: activeSiteId || undefined,
        type: typeFilter,
        search: debouncedSearch.trim() || undefined,
        limit,
        offset: 0,
      }),
  });

  const items: StockMovementItem[] = data?.items || [];
  const total = data?.total ?? 0;
  const hasMore = items.length < total;

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      {/* Sticky Filter Header */}
      <View
        style={[
          styles.stickyHeader,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
            borderBottomWidth: colors.borderWidth,
          },
        ]}
      >
        <View
          style={[
            styles.searchWrap,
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
            placeholder="Cari produk, no. surat jalan, atau catatan..."
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.text }]}
          />
          {searchInput ? (
            <Pressable onPress={() => setSearchInput('')} hitSlop={8}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsRow}
        >
          {TYPE_FILTERS.map((f) => {
            const active = typeFilter === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setTypeFilter(f.key);
                }}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? colors.primary : colors.surfaceAlt,
                    borderColor: active ? colors.primary : colors.borderStrong,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: active ? colors.primaryText : colors.text },
                  ]}
                >
                  {f.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {variantIdFilter ? (
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setVariantIdFilter('');
            }}
            style={[
              styles.activeChip,
              { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
            ]}
          >
            <Text style={[styles.activeChipText, { color: colors.primary }]}>
              Filter Varian Tertentu Aktif (Ketuk untuk tampilkan semua)
            </Text>
            <Ionicons name="close" size={15} color={colors.primary} />
          </Pressable>
        ) : null}
      </View>

      {/* Movements FlatList */}
      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !isLoading}
            onRefresh={() => {
              void refetch();
            }}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          <Text style={[styles.metaCount, { color: colors.textMuted }]}>
            {isLoading
              ? 'Memuat catatan audit...'
              : `Menampilkan ${items.length} dari ${total} catatan mutasi`}
          </Text>
        }
        renderItem={({ item }) => (
          <MovementAuditCard
            movement={item}
            onPress={() => {
              triggerFieldFeedback('tap');
              router.push(`/v/${encodeURIComponent(item.variant_id)}` as any);
            }}
          />
        )}
        ListFooterComponent={
          hasMore ? (
            <View style={{ marginTop: 6 }}>
              <FieldButton
                label={`Muat Lebih Banyak (${total - items.length} tersisa)`}
                variant="outline"
                compact
                loading={isFetching}
                onPress={() => setLimit((prev) => prev + PAGE_SIZE)}
              />
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          isLoading ? (
            <View style={styles.emptyBox}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Mengambil riwayat mutasi...
              </Text>
            </View>
          ) : error ? (
            <View style={styles.emptyBox}>
              <Ionicons name="cloud-offline-outline" size={38} color={colors.danger} />
              <Text style={[styles.emptyTitle, { color: colors.danger }]}>
                Gagal memuat riwayat mutasi
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                {(error as Error)?.message}
              </Text>
              <FieldButton
                label="Muat Ulang"
                variant="secondary"
                compact
                onPress={() => {
                  void refetch();
                }}
              />
            </View>
          ) : (
            <View style={styles.emptyBox}>
              <Ionicons name="receipt-outline" size={42} color={colors.textMuted} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Belum Ada Catatan Mutasi
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                Tidak ada mutasi stok yang cocok dengan filter pencarian saat ini.
              </Text>
            </View>
          )
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  stickyHeader: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
  },
  searchWrap: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    paddingVertical: 10,
  },
  chipsRow: { gap: 8 },
  chip: {
    minHeight: 38,
    paddingHorizontal: 12,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { fontSize: 12, fontWeight: '800' },
  activeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  activeChipText: {
    fontSize: 12,
    fontWeight: '800',
    flex: 1,
  },
  listContent: {
    padding: 14,
    gap: 10,
    paddingBottom: 28,
  },
  metaCount: {
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 2,
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    paddingHorizontal: 24,
    gap: 10,
  },
  emptyTitle: { fontSize: 16, fontWeight: '800', textAlign: 'center' },
  emptyDesc: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
});

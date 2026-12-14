import React, { useMemo, useState } from 'react';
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
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useDebouncedValue } from '../../src/hooks/useDebouncedValue';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { formatQty } from '../../src/utils/decimal';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type { GoodsIssueDetailPayload, GoodsIssueListFilters, GoodsIssueType } from '../../src/types';

type FilterChip = 'all' | 'sale' | 'project' | 'internal' | 'voided';

const CHIPS: Array<{ key: FilterChip; label: string }> = [
  { key: 'all', label: 'Semua' },
  { key: 'sale', label: 'Penjualan' },
  { key: 'project', label: 'Proyek' },
  { key: 'internal', label: 'Internal/Sampel' },
  { key: 'voided', label: 'Dibatalkan' },
];

const TYPE_LABEL: Record<GoodsIssueType, string> = {
  SALE_MANUAL: 'Penjualan Manual',
  PROJECT_DELIVERY: 'Kirim Proyek',
  INTERNAL_USE: 'Internal',
  SAMPLE_PROMO: 'Sampel/Promo',
};

function formatShortDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export default function GoodsIssuesListScreen() {
  const router = useRouter();
  const { can } = useAuth();
  const { activeSiteId } = useActiveSite();
  const { colors } = useAppTheme();
  const { isOffline, outboxItems } = useOfflineSync();

  useWarehouseKeepAwake('goods-issues-list-screen', true);

  const [chip, setChip] = useState<FilterChip>('all');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 300);

  const canCreate = can('stock:adjust');

  const pendingOfflineOutbound = useMemo(
    () =>
      outboxItems.filter(
        (it) =>
          it.operation_type === 'GOODS_ISSUE_CREATE' &&
          (it.status === 'PENDING' || it.status === 'SYNCING' || it.status === 'FAILED')
      ),
    [outboxItems]
  );

  const filters = useMemo<GoodsIssueListFilters>(() => {
    const f: GoodsIssueListFilters = {
      siteId: activeSiteId || undefined,
      search: debouncedSearch.trim() || undefined,
      limit: 40,
      offset: 0,
    };
    if (chip === 'sale') f.issueType = 'SALE_MANUAL';
    else if (chip === 'project') f.issueType = 'PROJECT_DELIVERY';
    else if (chip === 'internal') f.issueType = 'INTERNAL_USE';
    else if (chip === 'voided') f.status = 'VOIDED';
    return f;
  }, [chip, debouncedSearch, activeSiteId]);

  const { data: summary, refetch: refetchSummary } = useQuery({
    queryKey: ['goods-issues-summary'],
    queryFn: () => mobileApi.getGoodsIssueSummary(),
    enabled: !isOffline,
  });

  const {
    data: listRes,
    isLoading,
    isFetching,
    refetch: refetchList,
  } = useQuery({
    queryKey: ['goods-issues-list', filters],
    queryFn: () => mobileApi.getGoodsIssues(filters),
    enabled: !isOffline,
  });

  const items = listRes?.items || [];

  const renderItem = ({ item }: { item: GoodsIssueDetailPayload }) => {
    const isVoided = item.status === 'VOIDED';
    return (
      <Pressable
        onPress={() => {
          triggerFieldFeedback('tap');
          router.push(`/outbound/${encodeURIComponent(item.id)}` as any);
        }}
        style={[
          styles.card,
          {
            backgroundColor: colors.surface,
            borderColor: isVoided ? colors.dangerBorder : colors.border,
            borderWidth: colors.borderWidth,
          },
        ]}
      >
        <View style={styles.cardTop}>
          <Text style={[styles.code, { color: colors.text }]}>{item.issue_code}</Text>
          <View
            style={[
              styles.badge,
              {
                backgroundColor: isVoided ? colors.dangerSoft : colors.successSoft,
              },
            ]}
          >
            <Text
              style={[
                styles.badgeText,
                { color: isVoided ? colors.danger : colors.success },
              ]}
            >
              {isVoided ? 'VOID' : TYPE_LABEL[item.issue_type] || item.issue_type}
            </Text>
          </View>
        </View>

        <Text style={[styles.metaTitle, { color: colors.text }]}>
          {item.recipient_name || 'Penerima umum'}
          {item.manual_invoice_no ? ` • Nota ${item.manual_invoice_no}` : ''}
        </Text>
        <Text style={[styles.metaSub, { color: colors.textSecondary }]}>
          {item.item_count} item (Total -{formatQty(item.total_qty_base)}) •{' '}
          {formatShortDate(item.issued_at)} • {item.issued_by_name}
        </Text>
        {item.items?.length > 0 ? (
          <Text style={[styles.previewLine, { color: colors.textMuted }]} numberOfLines={1}>
            {item.items
              .slice(0, 2)
              .map((it) => `${it.product_name} (${formatQty(it.qty_input)} ${it.unit_name})`)
              .join(', ')}
            {item.item_count > 2 ? ` +${item.item_count - 2} lainnya` : ''}
          </Text>
        ) : null}
      </Pressable>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <View style={styles.topSection}>
        {canCreate ? (
          <FieldButton
            label="Catat Barang Keluar Baru (Multi-Item)"
            variant="danger"
            onPress={() => {
              triggerFieldFeedback('tap');
              router.push('/outbound/create' as any);
            }}
            icon={<Ionicons name="add-circle-outline" size={20} color="#ffffff" />}
          />
        ) : null}

        {pendingOfflineOutbound.length > 0 ? (
          <Pressable
            onPress={() => router.push('/sync-queue' as any)}
            style={[
              styles.offlineBanner,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warningBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="sync-circle-outline" size={18} color={colors.warning} />
            <Text style={[styles.offlineBannerText, { color: colors.warning }]}>
              {pendingOfflineOutbound.length} dokumen barang keluar menunggu sinkronisasi offline —
              Ketuk untuk lihat antrean
            </Text>
          </Pressable>
        ) : null}

        {/* KPI Bar */}
        <View style={styles.kpiRow}>
          <View style={[styles.kpiBox, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: colors.borderWidth }]}>
            <Text style={[styles.kpiVal, { color: colors.text }]}>{summary?.today_count ?? 0}</Text>
            <Text style={[styles.kpiLbl, { color: colors.textMuted }]}>Hari Ini</Text>
          </View>
          <View style={[styles.kpiBox, { backgroundColor: colors.infoSoft, borderColor: colors.infoBorder, borderWidth: colors.borderWidth }]}>
            <Text style={[styles.kpiVal, { color: colors.info }]}>{summary?.today_sale_count ?? 0}</Text>
            <Text style={[styles.kpiLbl, { color: colors.info }]}>Penjualan/Proyek</Text>
          </View>
          <View style={[styles.kpiBox, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: colors.borderWidth }]}>
            <Text style={[styles.kpiVal, { color: colors.text }]}>{summary?.week_count ?? 0}</Text>
            <Text style={[styles.kpiLbl, { color: colors.textMuted }]}>7 Hari</Text>
          </View>
        </View>

        {/* Search */}
        <View
          style={[
            styles.searchBox,
            {
              backgroundColor: colors.surface,
              borderColor: colors.borderStrong,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Ionicons name="search-outline" size={18} color={colors.textMuted} />
          <TextInput
            value={searchInput}
            onChangeText={setSearchInput}
            placeholder="Cari OUT-..., nota manual, pembeli, produk..."
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.text }]}
          />
          {searchInput.length > 0 ? (
            <Pressable onPress={() => setSearchInput('')}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        {/* Filter Chips */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
          {CHIPS.map((c) => {
            const active = chip === c.key;
            return (
              <Pressable
                key={c.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setChip(c.key);
                }}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? colors.primary : colors.surface,
                    borderColor: active ? colors.primary : colors.borderStrong,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: active ? colors.primaryText : colors.text }]}>
                  {c.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {isOffline ? (
        <View style={styles.center}>
          <Ionicons name="cloud-offline-outline" size={40} color={colors.warning} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>Mode Offline Aktif</Text>
          <Text style={[styles.emptySub, { color: colors.textMuted }]}>
            Anda tetap dapat menekan &ldquo;Catat Barang Keluar Baru&rdquo; di atas — data akan
            tersimpan di antrean FIFO dan dikirim otomatis saat sinyal kembali.
          </Text>
        </View>
      ) : isLoading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(it) => it.id}
          renderItem={renderItem}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={isFetching && !isLoading}
              onRefresh={() => {
                void refetchSummary();
                void refetchList();
              }}
              tintColor={colors.primary}
            />
          }
          ListEmptyComponent={
            <View style={styles.center}>
              <Ionicons name="exit-outline" size={38} color={colors.textMuted} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Belum Ada Dokumen Barang Keluar
              </Text>
              <Text style={[styles.emptySub, { color: colors.textMuted }]}>
                Catat setiap barang keluar agar stok gudang akurat dan siap untuk analisa cepat habis.
              </Text>
            </View>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topSection: { padding: 14, gap: 10, paddingBottom: 6 },
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: RADII.md,
  },
  offlineBannerText: { flex: 1, fontSize: 12, fontWeight: '700' },
  kpiRow: { flexDirection: 'row', gap: 8 },
  kpiBox: { flex: 1, borderRadius: RADII.md, padding: 10, alignItems: 'center' },
  kpiVal: { fontSize: 18, fontWeight: '900' },
  kpiLbl: { fontSize: 11, fontWeight: '700', marginTop: 2 },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    minHeight: MIN_TOUCH_SIZE - 4,
  },
  searchInput: { flex: 1, fontSize: 14 },
  chipsRow: { gap: 8, paddingVertical: 2 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: RADII.pill,
  },
  chipText: { fontSize: 12, fontWeight: '800' },
  listContent: { padding: 14, paddingTop: 6, gap: 10, paddingBottom: 32 },
  card: { borderRadius: RADII.lg, padding: 14, gap: 4 },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  code: { fontSize: 15, fontWeight: '900' },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 99 },
  badgeText: { fontSize: 11, fontWeight: '800' },
  metaTitle: { fontSize: 13, fontWeight: '700', marginTop: 2 },
  metaSub: { fontSize: 12 },
  previewLine: { fontSize: 12, marginTop: 2 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '800', textAlign: 'center' },
  emptySub: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
});

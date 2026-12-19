import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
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
type DatePreset = 'all' | 'today' | '7d' | '30d' | 'month' | 'custom';

const CHIPS: Array<{ key: FilterChip; label: string }> = [
  { key: 'all', label: 'Semua' },
  { key: 'sale', label: 'Penjualan' },
  { key: 'project', label: 'Proyek' },
  { key: 'internal', label: 'Internal/Sampel' },
  { key: 'voided', label: 'Dibatalkan' },
];

const DATE_PRESETS: Array<{ key: Exclude<DatePreset, 'all' | 'custom'>; label: string }> = [
  { key: 'today', label: 'Hari Ini' },
  { key: '7d', label: '7 Hari Terakhir' },
  { key: '30d', label: '30 Hari Terakhir' },
  { key: 'month', label: 'Bulan Ini' },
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

function toLocalYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseYmdBoundary(ymd: string, endOfDay: boolean): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const dt = endOfDay
    ? new Date(year, month, day, 23, 59, 59, 999)
    : new Date(year, month, day, 0, 0, 0, 0);
  if (Number.isNaN(dt.getTime())) return undefined;
  return dt.toISOString();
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

  // Filter rentang waktu
  const [dateSheetOpen, setDateSheetOpen] = useState(false);
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [customFrom, setCustomFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return toLocalYmd(d);
  });
  const [customTo, setCustomTo] = useState(() => toLocalYmd(new Date()));
  const [appliedFrom, setAppliedFrom] = useState<string | undefined>(undefined);
  const [appliedTo, setAppliedTo] = useState<string | undefined>(undefined);

  // Extended FAB auto-shrink state
  const [fabExpanded, setFabExpanded] = useState(true);
  const lastScrollY = useRef(0);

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
      dateFrom: appliedFrom,
      dateTo: appliedTo,
      limit: 40,
      offset: 0,
    };
    if (chip === 'sale') f.issueType = 'SALE_MANUAL';
    else if (chip === 'project') f.issueType = 'PROJECT_DELIVERY';
    else if (chip === 'internal') f.issueType = 'INTERNAL_USE';
    else if (chip === 'voided') f.status = 'VOIDED';
    return f;
  }, [chip, debouncedSearch, activeSiteId, appliedFrom, appliedTo]);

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

  const dateFilterLabel = useMemo(() => {
    if (datePreset === 'today') return 'Hari Ini';
    if (datePreset === '7d') return '7 Hari Terakhir';
    if (datePreset === '30d') return '30 Hari Terakhir';
    if (datePreset === 'month') return 'Bulan Ini';
    if (datePreset === 'custom') return `${customFrom} s/d ${customTo}`;
    return '';
  }, [datePreset, customFrom, customTo]);

  const applyPreset = (preset: DatePreset) => {
    triggerFieldFeedback('tap');
    const now = new Date();
    if (preset === 'all') {
      setDatePreset('all');
      setAppliedFrom(undefined);
      setAppliedTo(undefined);
      setDateSheetOpen(false);
      return;
    }

    let start = new Date(now);
    if (preset === 'today') {
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    } else if (preset === '7d') {
      start.setDate(now.getDate() - 7);
      start.setHours(0, 0, 0, 0);
    } else if (preset === '30d') {
      start.setDate(now.getDate() - 30);
      start.setHours(0, 0, 0, 0);
    } else if (preset === 'month') {
      start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    }
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    setDatePreset(preset);
    setAppliedFrom(start.toISOString());
    setAppliedTo(end.toISOString());
    setDateSheetOpen(false);
  };

  const applyCustomRange = () => {
    const fromIso = parseYmdBoundary(customFrom, false);
    const toIso = parseYmdBoundary(customTo, true);
    if (!fromIso || !toIso) {
      Alert.alert('Format Tanggal Salah', 'Gunakan format YYYY-MM-DD (contoh: 2026-12-19).');
      return;
    }
    if (new Date(fromIso).getTime() > new Date(toIso).getTime()) {
      Alert.alert('Rentang Tidak Valid', 'Tanggal mulai tidak boleh lebih besar dari tanggal akhir.');
      return;
    }
    triggerFieldFeedback('tap');
    setDatePreset('custom');
    setAppliedFrom(fromIso);
    setAppliedTo(toIso);
    setDateSheetOpen(false);
  };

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

        {/* Search + Date Range Button */}
        <View style={styles.searchRow}>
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

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setDateSheetOpen(true);
            }}
            accessibilityLabel="Filter rentang waktu barang keluar"
            style={[
              styles.dateBtn,
              {
                backgroundColor: datePreset !== 'all' ? colors.primarySoft : colors.surface,
                borderColor: datePreset !== 'all' ? colors.primary : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons
              name="calendar-outline"
              size={18}
              color={datePreset !== 'all' ? colors.primary : colors.text}
            />
            <Text
              style={[
                styles.dateBtnText,
                { color: datePreset !== 'all' ? colors.primary : colors.text },
              ]}
            >
              Tanggal
            </Text>
          </Pressable>
        </View>

        {/* Active Date Range Removable Chip */}
        {datePreset !== 'all' ? (
          <View
            style={[
              styles.activeDateChip,
              {
                backgroundColor: colors.primarySoft,
                borderColor: colors.primaryBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="calendar" size={14} color={colors.primary} />
            <Text style={[styles.activeDateText, { color: colors.primary }]}>
              Rentang: {dateFilterLabel}
            </Text>
            <Pressable onPress={() => applyPreset('all')} hitSlop={8}>
              <Ionicons name="close-circle" size={16} color={colors.primary} />
            </Pressable>
          </View>
        ) : null}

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
            Anda tetap dapat menekan tombol &ldquo;+ Catat Keluar&rdquo; di kanan bawah — data akan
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
          onScroll={handleListScroll}
          scrollEventThrottle={16}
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
                {datePreset !== 'all'
                  ? 'Tidak ada catatan pada rentang tanggal ini. Coba ubah atau reset filter.'
                  : 'Catat setiap barang keluar agar stok gudang akurat dan siap untuk analisa cepat habis.'}
              </Text>
            </View>
          }
        />
      )}

      {/* Extended FAB kanan bawah (menyusut jadi ikon "+" saat di-scroll) */}
      {canCreate ? (
        <Pressable
          onPress={() => {
            triggerFieldFeedback('tap');
            router.push('/outbound/create' as any);
          }}
          accessibilityLabel="Catat barang keluar baru"
          style={({ pressed }) => [
            styles.fab,
            fabExpanded ? styles.fabExpanded : styles.fabShrunk,
            {
              backgroundColor: colors.danger,
              opacity: pressed ? 0.9 : 1,
              transform: [{ scale: pressed ? 0.96 : 1 }],
            },
          ]}
        >
          <Ionicons name="add" size={24} color="#ffffff" />
          {fabExpanded ? <Text style={styles.fabLabel}>Catat Keluar</Text> : null}
        </Pressable>
      ) : null}

      {/* Bottom Sheet Modal: Filter Rentang Waktu */}
      <Modal
        visible={dateSheetOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setDateSheetOpen(false)}
      >
        <View style={styles.sheetRoot}>
          <Pressable style={styles.sheetBackdrop} onPress={() => setDateSheetOpen(false)} />
          <View
            style={[
              styles.sheetPanel,
              {
                backgroundColor: colors.surface,
                borderTopColor: colors.border,
                borderTopWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={[styles.sheetHandle, { backgroundColor: colors.borderStrong }]} />
            <View style={styles.sheetHeader}>
              <Text style={[styles.sheetTitle, { color: colors.text }]}>Filter Rentang Waktu</Text>
              <Pressable onPress={() => setDateSheetOpen(false)} hitSlop={8}>
                <Text style={[styles.sheetClose, { color: colors.textMuted }]}>Tutup</Text>
              </Pressable>
            </View>

            <View style={styles.presetGrid}>
              {DATE_PRESETS.map((p) => {
                const active = datePreset === p.key;
                return (
                  <Pressable
                    key={p.key}
                    onPress={() => applyPreset(p.key)}
                    style={[
                      styles.presetBtn,
                      {
                        backgroundColor: active ? colors.primarySoft : colors.surfaceAlt,
                        borderColor: active ? colors.primary : colors.border,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.presetText,
                        { color: active ? colors.primary : colors.text },
                      ]}
                    >
                      {p.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={[styles.customBlock, { borderTopColor: colors.border }]}>
              <Text style={[styles.customTitle, { color: colors.textSecondary }]}>
                Rentang Kustom (YYYY-MM-DD)
              </Text>
              <View style={styles.customRow}>
                <View style={styles.customField}>
                  <Text style={[styles.fieldLabel, { color: colors.textMuted }]}>Dari Tanggal</Text>
                  <TextInput
                    value={customFrom}
                    onChangeText={setCustomFrom}
                    placeholder="2026-12-01"
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.dateInput,
                      {
                        color: colors.text,
                        backgroundColor: colors.surfaceAlt,
                        borderColor: colors.borderStrong,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  />
                </View>
                <View style={styles.customField}>
                  <Text style={[styles.fieldLabel, { color: colors.textMuted }]}>Sampai</Text>
                  <TextInput
                    value={customTo}
                    onChangeText={setCustomTo}
                    placeholder="2026-12-19"
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.dateInput,
                      {
                        color: colors.text,
                        backgroundColor: colors.surfaceAlt,
                        borderColor: colors.borderStrong,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  />
                </View>
              </View>

              <View style={styles.sheetActions}>
                <FieldButton
                  label="Reset"
                  variant="outline"
                  compact
                  style={styles.flex}
                  onPress={() => applyPreset('all')}
                />
                <FieldButton
                  label="Terapkan"
                  variant="primary"
                  compact
                  style={styles.flex}
                  onPress={applyCustomRange}
                />
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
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
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    minHeight: MIN_TOUCH_SIZE - 4,
  },
  searchInput: { flex: 1, fontSize: 14 },
  dateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    minHeight: MIN_TOUCH_SIZE - 4,
    borderRadius: RADII.md,
  },
  dateBtnText: { fontSize: 12, fontWeight: '800' },
  activeDateChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: RADII.md,
  },
  activeDateText: { flex: 1, fontSize: 12, fontWeight: '800' },
  chipsRow: { gap: 8, paddingVertical: 2 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: RADII.pill,
  },
  chipText: { fontSize: 12, fontWeight: '800' },
  listContent: { padding: 14, paddingTop: 6, gap: 10, paddingBottom: 96 },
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
    shadowOpacity: 0.28,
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
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
  },
  sheetRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  sheetPanel: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 16,
    gap: 12,
  },
  sheetHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sheetTitle: { fontSize: 16, fontWeight: '800' },
  sheetClose: { fontSize: 13, fontWeight: '700' },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetBtn: {
    width: '48.5%',
    flexGrow: 1,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: RADII.md,
  },
  presetText: { fontSize: 13, fontWeight: '800' },
  customBlock: {
    borderTopWidth: 1,
    paddingTop: 12,
    gap: 10,
  },
  customTitle: { fontSize: 12, fontWeight: '800' },
  customRow: { flexDirection: 'row', gap: 10 },
  customField: { flex: 1, gap: 4 },
  fieldLabel: { fontSize: 11, fontWeight: '700' },
  dateInput: {
    borderRadius: RADII.md,
    paddingHorizontal: 10,
    paddingVertical: 9,
    fontSize: 13,
    fontWeight: '700',
  },
  sheetActions: { flexDirection: 'row', gap: 10, marginTop: 4 },
});

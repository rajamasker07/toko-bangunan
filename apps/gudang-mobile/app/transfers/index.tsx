import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useFeatureFlags } from '../../src/context/FeatureFlagContext';
import { FEATURE_FLAGS } from '@sahabat/shared/feature-flags';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useDebouncedValue } from '../../src/hooks/useDebouncedValue';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { formatQty } from '../../src/utils/decimal';
import { getSiteTypeLabel } from '../../src/utils/siteStock';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type { StockTransfer, StockTransferListFilters, StockTransferStatus } from '../../src/types';

type TransferTab = 'outgoing' | 'incoming';

function formatShortDate(iso?: string | null): string {
  if (!iso) return '-';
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

function getTransferStatusMeta(status: StockTransferStatus) {
  switch (status) {
    case 'COMPLETED':
      return { label: 'SELESAI', tone: 'success' as const };
    case 'IN_TRANSIT':
      return { label: 'DALAM PERJALANAN', tone: 'warning' as const };
    case 'CANCELLED':
      return { label: 'DIBATALKAN', tone: 'danger' as const };
    default:
      return { label: status, tone: 'info' as const };
  }
}

export default function StockTransfersListScreen() {
  const router = useRouter();
  const { can } = useAuth();
  const { isEnabled, getMessage, refresh: refreshFlags } = useFeatureFlags();
  const { activeSiteId, activeSite, openSitePicker } = useActiveSite();
  const { colors } = useAppTheme();
  const { isOffline } = useOfflineSync();

  useWarehouseKeepAwake('stock-transfers-list-screen', true);

  const isTransferEnabled = isEnabled(FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER);
  const transferDisabledMessage = getMessage(FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER);
  const canCreateTransfer = can('transfers:create');

  const [tab, setTab] = useState<TransferTab>('outgoing');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 300);

  const [selectedTransferId, setSelectedTransferId] = useState<string | null>(null);

  const filters = useMemo<StockTransferListFilters>(() => {
    const f: StockTransferListFilters = {
      status: 'ALL',
      search: debouncedSearch.trim() || undefined,
      page: 1,
      limit: 40,
    };
    if (activeSiteId) {
      if (tab === 'outgoing') {
        f.fromSiteId = activeSiteId;
      } else {
        f.toSiteId = activeSiteId;
      }
    }
    return f;
  }, [tab, activeSiteId, debouncedSearch]);

  const {
    data: listRes,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: ['stock-transfers', filters],
    queryFn: () => mobileApi.getStockTransfers(filters),
    enabled: !isOffline,
  });

  const { data: detailData, isLoading: detailLoading } = useQuery({
    queryKey: ['stock-transfer-detail', selectedTransferId],
    queryFn: () => mobileApi.getStockTransferById(selectedTransferId!),
    enabled: Boolean(selectedTransferId) && !isOffline,
  });

  const transfers = listRes?.data || [];
  const summary = listRes?.summary;

  const renderTransferCard = ({ item }: { item: StockTransfer }) => {
    const meta = getTransferStatusMeta(item.status);
    const badgeColors =
      meta.tone === 'success'
        ? { bg: colors.successSoft, text: colors.success, border: colors.successBorder }
        : meta.tone === 'warning'
          ? { bg: colors.warningSoft, text: colors.warning, border: colors.warningBorder }
          : meta.tone === 'danger'
            ? { bg: colors.dangerSoft, text: colors.danger, border: colors.dangerBorder }
            : { bg: colors.infoSoft, text: colors.info, border: colors.infoBorder };

    return (
      <Pressable
        onPress={() => {
          triggerFieldFeedback('tap');
          setSelectedTransferId(item.id);
        }}
        style={[
          styles.card,
          {
            backgroundColor: colors.surface,
            borderColor: colors.border,
            borderWidth: colors.borderWidth,
          },
        ]}
      >
        <View style={styles.cardTop}>
          <Text style={[styles.codeText, { color: colors.text }]}>{item.transfer_code}</Text>
          <View
            style={[
              styles.statusBadge,
              { backgroundColor: badgeColors.bg, borderColor: badgeColors.border },
            ]}
          >
            <Text style={[styles.statusBadgeText, { color: badgeColors.text }]}>{meta.label}</Text>
          </View>
        </View>

        <View
          style={[
            styles.routeStrip,
            { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
          ]}
        >
          <Text style={[styles.routeSite, { color: colors.text }]} numberOfLines={1}>
            {item.from_site_name || item.from_site_code || 'Asal'}
          </Text>
          <Ionicons name="arrow-forward" size={16} color={colors.primary} />
          <Text style={[styles.routeSite, { color: colors.primary }]} numberOfLines={1}>
            {item.to_site_name || item.to_site_code || 'Tujuan'}
          </Text>
        </View>

        <View style={styles.metaRow}>
          <Text style={[styles.metaText, { color: colors.textSecondary }]}>
            {item.item_count ?? item.items?.length ?? 0} item
            {item.total_qty_base !== undefined ? ` • ${formatQty(item.total_qty_base)} unit` : ''}
          </Text>
          <Text style={[styles.metaText, { color: colors.textMuted }]}>
            {formatShortDate(item.sent_at)}
          </Text>
        </View>

        {item.sent_by_name || item.notes ? (
          <Text style={[styles.noteLine, { color: colors.textMuted }]} numberOfLines={1}>
            {item.sent_by_name ? `Oleh ${item.sent_by_name}` : ''}
            {item.sent_by_name && item.notes ? ' • ' : ''}
            {item.notes || ''}
          </Text>
        ) : null}
      </Pressable>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <View
        style={[
          styles.headerPanel,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
            borderBottomWidth: colors.borderWidth,
          },
        ]}
      >
        {/* Active Site Bar + Create Transfer Button */}
        <View style={styles.topRow}>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              openSitePicker();
            }}
            style={[
              styles.sitePill,
              {
                backgroundColor: colors.primarySoft,
                borderColor: colors.primaryBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="location" size={16} color={colors.primary} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.sitePillLabel, { color: colors.textMuted }]}>Lokasi Aktif</Text>
              <Text style={[styles.sitePillName, { color: colors.primary }]} numberOfLines={1}>
                {activeSite
                  ? `${activeSite.name} (${getSiteTypeLabel(activeSite.site_type)})`
                  : 'Semua Lokasi'}
              </Text>
            </View>
            <Ionicons name="chevron-down" size={16} color={colors.primary} />
          </Pressable>

          {canCreateTransfer ? (
            <FieldButton
              label="Kirim Stok"
              compact
              disabled={isOffline || !isTransferEnabled}
              onPress={() => router.push('/transfers/create' as any)}
              icon={<Ionicons name="send-outline" size={16} color={colors.primaryText} />}
            />
          ) : null}
        </View>

        {!isTransferEnabled ? (
          <View
            style={[
              styles.routeStrip,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warningBorder,
                alignItems: 'center',
              },
            ]}
          >
            <Ionicons name="construct-outline" size={18} color={colors.warning} />
            <Text style={[styles.metaText, { color: colors.warning, flex: 1 }]}>
              {transferDisabledMessage}
            </Text>
            <Pressable onPress={() => void refreshFlags()} hitSlop={8}>
              <Text style={[styles.metaText, { color: colors.warning, fontWeight: '800' }]}>
                Cek Ulang
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* Summary KPI Strip */}
        {summary ? (
          <View style={styles.summaryRow}>
            <View style={[styles.summaryChip, { backgroundColor: colors.successSoft }]}>
              <Text style={[styles.summaryText, { color: colors.success }]}>
                Selesai Hari Ini: {summary.completed_today_count}
              </Text>
            </View>
            <View style={[styles.summaryChip, { backgroundColor: colors.surfaceAlt }]}>
              <Text style={[styles.summaryText, { color: colors.textSecondary }]}>
                Total Selesai: {summary.completed_count}
              </Text>
            </View>
          </View>
        ) : null}

        {/* 2 Tabs: Kiriman Keluar vs Kiriman Masuk ke Gudang Ini */}
        <View style={styles.tabsRow}>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setTab('outgoing');
            }}
            style={[
              styles.tabBtn,
              {
                backgroundColor: tab === 'outgoing' ? colors.primary : colors.surfaceAlt,
                borderColor: tab === 'outgoing' ? colors.primary : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons
              name="arrow-up-circle-outline"
              size={16}
              color={tab === 'outgoing' ? colors.primaryText : colors.text}
            />
            <Text
              style={[
                styles.tabBtnText,
                { color: tab === 'outgoing' ? colors.primaryText : colors.text },
              ]}
              numberOfLines={1}
            >
              Kiriman Keluar
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setTab('incoming');
            }}
            style={[
              styles.tabBtn,
              {
                backgroundColor: tab === 'incoming' ? colors.primary : colors.surfaceAlt,
                borderColor: tab === 'incoming' ? colors.primary : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons
              name="arrow-down-circle-outline"
              size={16}
              color={tab === 'incoming' ? colors.primaryText : colors.text}
            />
            <Text
              style={[
                styles.tabBtnText,
                { color: tab === 'incoming' ? colors.primaryText : colors.text },
              ]}
              numberOfLines={1}
            >
              Kiriman Masuk ke Gudang Ini
            </Text>
          </Pressable>
        </View>

        {/* Search */}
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
            placeholder="Cari kode TRF-... atau catatan..."
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.text }]}
          />
          {searchInput ? (
            <Pressable onPress={() => setSearchInput('')} hitSlop={8}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {isOffline ? (
        <View style={styles.centerBox}>
          <Ionicons name="cloud-offline-outline" size={42} color={colors.warning} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>
            Perangkat Sedang Offline
          </Text>
          <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
            Transfer stok antar-lokasi membutuhkan koneksi server agar saldo kedua lokasi terbarui secara atomik.
          </Text>
        </View>
      ) : (
        <FlatList
          data={transfers}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          renderItem={renderTransferCard}
          refreshControl={
            <RefreshControl
              refreshing={isFetching && !isLoading}
              onRefresh={() => void refetch()}
              tintColor={colors.primary}
            />
          }
          ListEmptyComponent={
            isLoading ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="large" color={colors.primary} />
                <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                  Memuat riwayat transfer stok...
                </Text>
              </View>
            ) : error ? (
              <View style={styles.centerBox}>
                <Ionicons name="alert-circle-outline" size={40} color={colors.danger} />
                <Text style={[styles.emptyTitle, { color: colors.danger }]}>
                  Gagal Memuat Transfer
                </Text>
                <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                  {(error as Error)?.message || 'Periksa koneksi ke server.'}
                </Text>
                <FieldButton label="Coba Lagi" variant="secondary" compact onPress={() => refetch()} />
              </View>
            ) : (
              <View style={styles.centerBox}>
                <Ionicons name="swap-horizontal-outline" size={42} color={colors.textMuted} />
                <Text style={[styles.emptyTitle, { color: colors.text }]}>
                  {tab === 'outgoing' ? 'Belum Ada Kiriman Keluar' : 'Belum Ada Kiriman Masuk'}
                </Text>
                <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                  {tab === 'outgoing'
                    ? 'Ketuk "Kirim Stok" untuk memindahkan stok ke Toko Utama atau gudang lain.'
                    : 'Belum ada pengiriman barang yang ditujukan ke lokasi aktif ini.'}
                </Text>
              </View>
            )
          }
        />
      )}

      {/* Detail Modal */}
      <Modal
        visible={Boolean(selectedTransferId)}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setSelectedTransferId(null)}
      >
        <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
          <View
            style={[
              styles.modalHeader,
              {
                backgroundColor: colors.surface,
                borderBottomColor: colors.border,
                borderBottomWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                {detailData?.transfer_code || 'Detail Transfer Stok'}
              </Text>
              <Text style={[styles.metaText, { color: colors.textMuted }]}>
                {detailData
                  ? `${detailData.from_site_name || detailData.from_site_code} → ${detailData.to_site_name || detailData.to_site_code}`
                  : 'Memuat rincian dokumen...'}
              </Text>
            </View>
            <Pressable
              onPress={() => setSelectedTransferId(null)}
              style={[
                styles.closeBtn,
                { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
              ]}
            >
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>

          {detailLoading || !detailData ? (
            <View style={styles.centerBox}>
              <ActivityIndicator size="large" color={colors.primary} />
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.listContent}>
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
                <Text style={[styles.detailLabel, { color: colors.textMuted }]}>
                  Status: <Text style={{ color: colors.text }}>{getTransferStatusMeta(detailData.status).label}</Text>
                </Text>
                <Text style={[styles.detailLabel, { color: colors.textMuted }]}>
                  Dikirim Oleh: <Text style={{ color: colors.text }}>{detailData.sent_by_name || '-'}</Text> ({formatShortDate(detailData.sent_at)})
                </Text>
                {detailData.received_at ? (
                  <Text style={[styles.detailLabel, { color: colors.textMuted }]}>
                    Diterima Oleh: <Text style={{ color: colors.text }}>{detailData.received_by_name || detailData.sent_by_name || '-'}</Text> ({formatShortDate(detailData.received_at)})
                  </Text>
                ) : null}
                {detailData.notes ? (
                  <Text style={[styles.detailLabel, { color: colors.textMuted }]}>
                    Catatan: <Text style={{ color: colors.text }}>{detailData.notes}</Text>
                  </Text>
                ) : null}
              </View>

              <Text style={[styles.sectionHeaderText, { color: colors.text }]}>
                Daftar Barang ({detailData.items?.length || 0} item)
              </Text>

              {(detailData.items || []).map((line) => (
                <View
                  key={line.id}
                  style={[
                    styles.card,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Text style={[styles.codeText, { color: colors.text }]}>
                    {line.product_name || 'Produk'} — {line.variant_name || 'Varian'}
                  </Text>
                  <View style={styles.metaRow}>
                    <Text style={[styles.metaText, { color: colors.textMuted }]}>
                      SKU: {line.sku || '-'}
                    </Text>
                    <Text style={[styles.qtyHighlight, { color: colors.primary }]}>
                      {formatQty(line.qty_unit)} {line.unit_name} ({formatQty(line.qty_base)}{' '}
                      {line.base_unit || 'unit'})
                    </Text>
                  </View>
                </View>
              ))}
            </ScrollView>
          )}
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerPanel: {
    padding: 14,
    gap: 10,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  sitePill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: RADII.lg,
    minHeight: MIN_TOUCH_SIZE,
  },
  sitePillLabel: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  sitePillName: {
    fontSize: 13,
    fontWeight: '800',
  },
  summaryRow: {
    flexDirection: 'row',
    gap: 8,
  },
  summaryChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADII.pill,
  },
  summaryText: {
    fontSize: 11,
    fontWeight: '800',
  },
  tabsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  tabBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: RADII.lg,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  tabBtnText: {
    fontSize: 12,
    fontWeight: '800',
    flexShrink: 1,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    borderRadius: RADII.lg,
    minHeight: 44,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
  },
  listContent: {
    padding: 14,
    gap: 10,
    paddingBottom: 32,
  },
  card: {
    borderRadius: RADII.lg,
    padding: 14,
    gap: 8,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  codeText: {
    fontSize: 14,
    fontWeight: '900',
    flex: 1,
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  statusBadgeText: {
    fontSize: 10,
    fontWeight: '800',
  },
  routeStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: RADII.md,
    borderWidth: 1,
  },
  routeSite: {
    flex: 1,
    fontSize: 13,
    fontWeight: '800',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  metaText: {
    fontSize: 12,
    fontWeight: '600',
  },
  noteLine: {
    fontSize: 12,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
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
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '900',
  },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailLabel: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 19,
  },
  sectionHeaderText: {
    fontSize: 14,
    fontWeight: '800',
    marginTop: 4,
  },
  qtyHighlight: {
    fontSize: 13,
    fontWeight: '900',
  },
});

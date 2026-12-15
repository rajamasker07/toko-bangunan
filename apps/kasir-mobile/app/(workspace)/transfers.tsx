import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { formatQty } from '@sahabat/shared/format';
import { useAuth } from '../../src/context/AuthContext';
import { useDebouncedValue } from '../../src/hooks/useDebouncedValue';
import { kasirApi } from '../../src/services/apiClient';
import type { StockTransfer, StockTransferStatus } from '../../src/types';
import { resolveMainStoreSite } from '../../src/utils/siteStock';

type StatusFilter = 'ALL' | 'COMPLETED' | 'IN_TRANSIT';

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

function getTransferBadgeMeta(status: StockTransferStatus) {
  switch (status) {
    case 'COMPLETED':
      return { label: 'SELESAI DITERIMA', bg: '#dcfce7', text: '#166534' };
    case 'IN_TRANSIT':
      return { label: 'DALAM PERJALANAN', bg: '#fef3c7', text: '#92400e' };
    case 'CANCELLED':
      return { label: 'DIBATALKAN', bg: '#fee2e2', text: '#b91c1c' };
    default:
      return { label: status, bg: '#e2e8f0', text: '#334155' };
  }
}

export default function IncomingTransfersScreen() {
  const { width } = useWindowDimensions();
  const isTwoCol = width >= 768;
  const { can } = useAuth();
  const canReadStock = can('stock:read');

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 300);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data: sites = [] } = useQuery({
    queryKey: ['sites'],
    queryFn: () => kasirApi.getSites(),
  });

  const mainStore = useMemo(() => resolveMainStoreSite(sites), [sites]);

  const {
    data: listRes,
    isLoading,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['stock-transfers-main-store', mainStore?.id, statusFilter, debouncedSearch],
    queryFn: () =>
      kasirApi.listStockTransfers({
        toSiteId: mainStore!.id,
        status: statusFilter,
        search: debouncedSearch.trim() || undefined,
        page: 1,
        limit: 40,
      }),
    enabled: Boolean(mainStore?.id) && canReadStock,
  });

  const transfers = useMemo(() => listRes?.data || [], [listRes?.data]);
  const summary = listRes?.summary;

  useEffect(() => {
    if (transfers.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !transfers.some((t) => t.id === selectedId)) {
      setSelectedId(transfers[0].id);
    }
  }, [transfers, selectedId]);

  const { data: detailData, isLoading: loadingDetail } = useQuery({
    queryKey: ['stock-transfer-detail', selectedId],
    queryFn: () => kasirApi.getStockTransferById(selectedId!),
    enabled: Boolean(selectedId) && canReadStock,
  });

  const renderTransferCard = ({ item }: { item: StockTransfer }) => {
    const selected = item.id === selectedId;
    const badge = getTransferBadgeMeta(item.status);

    return (
      <Pressable
        onPress={() => setSelectedId(item.id)}
        style={[styles.card, selected && styles.cardSelected]}
      >
        <View style={styles.cardTopRow}>
          <Text style={styles.codeText}>{item.transfer_code}</Text>
          <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
            <Text style={[styles.statusText, { color: badge.text }]}>{badge.label}</Text>
          </View>
        </View>

        <View style={styles.routeStrip}>
          <Text style={styles.siteLabel} numberOfLines={1}>
            {item.from_site_name || item.from_site_code || 'Gudang'}
          </Text>
          <Ionicons name="arrow-forward" size={14} color="#d97706" />
          <Text style={[styles.siteLabel, { color: '#047857' }]} numberOfLines={1}>
            {item.to_site_name || item.to_site_code || 'Toko Utama'}
          </Text>
        </View>

        <View style={styles.metaRow}>
          <Text style={styles.metaText}>
            {item.item_count ?? 0} item • {formatQty(item.total_qty_base ?? 0)} unit
          </Text>
          <Text style={styles.metaText}>{formatShortDate(item.sent_at)}</Text>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={[styles.container, !isTwoCol && { flexDirection: 'column' }]}>
      {/* Panel Kiri: Daftar Transfer Masuk ke Toko Utama */}
      <View style={styles.leftPane}>
        <View style={styles.headerPanel}>
          <View style={styles.titleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.panelTitle}>
                Transfer Masuk: {mainStore?.name || 'Toko Utama'}
              </Text>
              <Text style={styles.panelSub}>
                Pantau kiriman stok pengisian rak dari Gudang ke Toko Utama
              </Text>
            </View>
            <Pressable onPress={() => refetch()} style={styles.refreshBtn}>
              <Ionicons name="refresh" size={18} color="#0f172a" />
            </Pressable>
          </View>

          {summary ? (
            <View style={styles.summaryRow}>
              <View style={[styles.summaryChip, { backgroundColor: '#dcfce7' }]}>
                <Text style={[styles.summaryText, { color: '#166534' }]}>
                  Selesai Hari Ini: {summary.completed_today_count}
                </Text>
              </View>
              <View style={[styles.summaryChip, { backgroundColor: '#f1f5f9' }]}>
                <Text style={[styles.summaryText, { color: '#334155' }]}>
                  Total Selesai: {summary.completed_count}
                </Text>
              </View>
              {summary.in_transit_count > 0 ? (
                <View style={[styles.summaryChip, { backgroundColor: '#fef3c7' }]}>
                  <Text style={[styles.summaryText, { color: '#92400e' }]}>
                    Dalam Perjalanan: {summary.in_transit_count}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}

          <View style={styles.searchWrap}>
            <Ionicons name="search" size={16} color="#64748b" />
            <TextInput
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder="Cari kode TRF-..., gudang asal, atau nama barang..."
              placeholderTextColor="#94a3b8"
              style={styles.searchInput}
            />
            {searchInput ? (
              <Pressable onPress={() => setSearchInput('')}>
                <Ionicons name="close-circle" size={16} color="#94a3b8" />
              </Pressable>
            ) : null}
          </View>

          <View style={styles.filterRow}>
            {(
              [
                { key: 'ALL', label: 'Semua' },
                { key: 'COMPLETED', label: 'Selesai' },
                { key: 'IN_TRANSIT', label: 'Dalam Perjalanan' },
              ] as const
            ).map((opt) => {
              const active = statusFilter === opt.key;
              return (
                <Pressable
                  key={opt.key}
                  onPress={() => setStatusFilter(opt.key)}
                  style={[styles.filterPill, active && styles.filterPillActive]}
                >
                  <Text style={[styles.filterPillText, active && styles.filterPillTextActive]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
            <Text style={styles.countLabel}>
              {isFetching ? 'Memuat...' : `${transfers.length} dokumen`}
            </Text>
          </View>
        </View>

        {isLoading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color="#d97706" />
          </View>
        ) : (
          <FlatList
            data={transfers}
            keyExtractor={(it) => it.id}
            renderItem={renderTransferCard}
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Ionicons name="swap-horizontal-outline" size={38} color="#94a3b8" />
                <Text style={styles.emptyTitle}>Belum Ada Transfer Masuk</Text>
                <Text style={styles.emptySub}>
                  Pengiriman stok dari Gudang ke Toko Utama akan muncul otomatis di sini.
                </Text>
              </View>
            }
          />
        )}
      </View>

      {/* Panel Kanan: Detail Item Transfer */}
      <View style={styles.rightPane}>
        {!selectedId ? (
          <View style={styles.emptyBox}>
            <Ionicons name="document-text-outline" size={40} color="#cbd5e1" />
            <Text style={styles.emptyTitle}>Pilih Dokumen Transfer</Text>
            <Text style={styles.emptySub}>
              Ketuk salah satu kiriman di sebelah kiri untuk melihat rincian barang masuk.
            </Text>
          </View>
        ) : loadingDetail || !detailData ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color="#d97706" />
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.detailScroll}>
            <View style={styles.detailHeaderCard}>
              <View style={styles.cardTopRow}>
                <Text style={styles.detailCode}>{detailData.transfer_code}</Text>
                <View
                  style={[
                    styles.statusBadge,
                    { backgroundColor: getTransferBadgeMeta(detailData.status).bg },
                  ]}
                >
                  <Text
                    style={[
                      styles.statusText,
                      { color: getTransferBadgeMeta(detailData.status).text },
                    ]}
                  >
                    {getTransferBadgeMeta(detailData.status).label}
                  </Text>
                </View>
              </View>

              <Text style={styles.detailRoute}>
                {detailData.from_site_name || detailData.from_site_code} →{' '}
                {detailData.to_site_name || detailData.to_site_code}
              </Text>

              <Text style={styles.detailMeta}>
                Dikirim oleh {detailData.sent_by_name || '-'} pada {formatShortDate(detailData.sent_at)}
              </Text>
              {detailData.received_at ? (
                <Text style={styles.detailMeta}>
                  Masuk stok Toko Utama: {formatShortDate(detailData.received_at)}
                </Text>
              ) : null}
              {detailData.notes ? (
                <Text style={styles.detailNotes}>Catatan: {detailData.notes}</Text>
              ) : null}
            </View>

            <Text style={styles.sectionTitle}>
              Rincian Barang ({detailData.items?.length || 0} item)
            </Text>

            {(detailData.items || []).map((line) => (
              <View key={line.id} style={styles.lineCard}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.lineTitle}>
                    {line.product_name || 'Produk'} — {line.variant_name || 'Varian'}
                  </Text>
                  <Text style={styles.lineSku}>SKU: {line.sku || '-'}</Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={styles.lineQtyMain}>
                    {formatQty(line.qty_unit)} {line.unit_name}
                  </Text>
                  <Text style={styles.lineQtyBase}>
                    ({formatQty(line.qty_base)} {line.base_unit || 'unit'})
                  </Text>
                </View>
              </View>
            ))}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: 'row', gap: 12, padding: 12 },
  leftPane: {
    flex: 1.05,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    overflow: 'hidden',
  },
  rightPane: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    overflow: 'hidden',
  },
  headerPanel: {
    padding: 12,
    backgroundColor: '#f8fafc',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    gap: 9,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  panelTitle: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  panelSub: { fontSize: 12, color: '#64748b', marginTop: 1 },
  refreshBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  summaryChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  summaryText: { fontSize: 12, fontWeight: '700' },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 40,
  },
  searchInput: { flex: 1, fontSize: 13, color: '#0f172a' },
  filterRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  filterPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#e2e8f0',
  },
  filterPillActive: { backgroundColor: '#0f172a' },
  filterPillText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  filterPillTextActive: { color: '#ffffff' },
  countLabel: { marginLeft: 'auto', fontSize: 12, color: '#64748b', fontWeight: '600' },
  listContent: { padding: 12, gap: 8 },
  card: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    padding: 11,
    gap: 7,
  },
  cardSelected: { borderColor: '#d97706', borderWidth: 2, backgroundColor: '#fffbeb' },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  codeText: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  statusText: { fontSize: 10, fontWeight: '800' },
  routeStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#f8fafc',
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
  },
  siteLabel: { fontSize: 12, fontWeight: '700', color: '#0f172a', flexShrink: 1 },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between' },
  metaText: { fontSize: 11, color: '#64748b', fontWeight: '600' },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: '#334155', textAlign: 'center' },
  emptySub: { fontSize: 13, color: '#64748b', textAlign: 'center', lineHeight: 19 },
  detailScroll: { padding: 14, gap: 10 },
  detailHeaderCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 13,
    gap: 6,
  },
  detailCode: { fontSize: 18, fontWeight: '900', color: '#0f172a' },
  detailRoute: { fontSize: 14, fontWeight: '800', color: '#047857' },
  detailMeta: { fontSize: 12, color: '#475569' },
  detailNotes: { fontSize: 12, color: '#0f172a', fontWeight: '600', marginTop: 2 },
  sectionTitle: { fontSize: 13, fontWeight: '800', color: '#0f172a', marginTop: 4 },
  lineCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 11,
  },
  lineTitle: { fontSize: 14, fontWeight: '700', color: '#0f172a' },
  lineSku: { fontSize: 12, color: '#64748b', marginTop: 2 },
  lineQtyMain: { fontSize: 14, fontWeight: '800', color: '#d97706' },
  lineQtyBase: { fontSize: 11, color: '#475569' },
});

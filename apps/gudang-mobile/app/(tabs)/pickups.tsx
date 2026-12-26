import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import { useAppTheme } from '../../src/context/ThemeContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { useDebouncedValue } from '../../src/hooks/useDebouncedValue';
import { mobileApi } from '../../src/services/apiClient';
import { parseWarehouseDeepLink } from '../../src/utils/deepLink';
import { formatQty, parseDecimal } from '../../src/utils/decimal';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import {
  WarehouseBarcodeScanner,
  type ScannedCodeResult,
} from '../../src/components/scanner/WarehouseBarcodeScanner';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type { PickupTicketListFilters, WarehousePickupTicket } from '../../src/types';

type PickupFilterTab =
  | 'PENDING_PICKUP,PARTIAL_PICKUP'
  | 'PARTIAL_PICKUP'
  | 'COMPLETED'
  | 'ALL';

const FILTER_TABS: Array<{ key: PickupFilterTab; label: string }> = [
  { key: 'PENDING_PICKUP,PARTIAL_PICKUP', label: 'Aktif' },
  { key: 'PARTIAL_PICKUP', label: 'Diambil Sebagian' },
  { key: 'COMPLETED', label: 'Selesai Muat' },
  { key: 'ALL', label: 'Semua' },
];

/**
 * Antrean Tiket Ambil Kasir (PKP-...) terfilter otomatis untuk gudang aktif staf (Issue #39).
 */
export default function PickupTicketsQueueScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ status?: string }>();
  const { activeSiteId, activeSite, openSitePicker } = useActiveSite();
  const { colors } = useAppTheme();

  useWarehouseKeepAwake('pickup-tickets-queue-screen', true);

  const [statusFilter, setStatusFilter] = useState<PickupFilterTab>('PENDING_PICKUP,PARTIAL_PICKUP');
  const [searchInput, setSearchInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);

  const debouncedSearch = useDebouncedValue(searchInput, 300);

  useEffect(() => {
    const raw = typeof params.status === 'string' ? params.status.toUpperCase() : '';
    if (
      raw === 'PENDING_PICKUP,PARTIAL_PICKUP' ||
      raw === 'PARTIAL_PICKUP' ||
      raw === 'COMPLETED' ||
      raw === 'ALL'
    ) {
      setStatusFilter(raw);
    } else if (raw === 'PENDING_PICKUP') {
      setStatusFilter('PENDING_PICKUP,PARTIAL_PICKUP');
    }
  }, [params.status]);

  const queryFilters = useMemo<PickupTicketListFilters>(() => {
    const f: PickupTicketListFilters = {
      status: statusFilter,
      siteId: activeSiteId || undefined,
      limit: 60,
      page: 1,
    };
    if (debouncedSearch.trim()) {
      f.search = debouncedSearch.trim();
    }
    return f;
  }, [statusFilter, activeSiteId, debouncedSearch]);

  const { data: listRes, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['pickup-tickets-list', queryFilters],
    queryFn: () => mobileApi.getPickupTickets(queryFilters),
    refetchInterval: 30_000,
  });

  const tickets = listRes?.data || [];

  const handleOpenScanned = useCallback(
    (result: ScannedCodeResult) => {
      setScannerOpen(false);
      const raw = result.data.trim();
      const parsed = parseWarehouseDeepLink(raw);
      if (parsed) {
        triggerFieldFeedback('success');
        router.push(parsed.route as any);
        return;
      }
      if (/^PKP-/i.test(raw)) {
        triggerFieldFeedback('success');
        router.push(`/p/${encodeURIComponent(raw.toUpperCase())}` as any);
        return;
      }
      setSearchInput(raw);
    },
    [router]
  );

  const handleSearchSubmit = () => {
    const clean = searchInput.trim();
    if (!clean) return;
    const parsed = parseWarehouseDeepLink(clean);
    if (parsed) {
      triggerFieldFeedback('success');
      router.push(parsed.route as any);
      return;
    }
    if (/^PKP-[A-Z0-9-]+$/i.test(clean)) {
      triggerFieldFeedback('tap');
      router.push(`/p/${encodeURIComponent(clean.toUpperCase())}` as any);
    }
  };

  const renderTicketCard = ({ item }: { item: WarehousePickupTicket }) => {
    const isPending = item.status === 'PENDING_PICKUP';
    const isPartial = item.status === 'PARTIAL_PICKUP';
    const isActionable = isPending || isPartial;
    const isCompleted = item.status === 'COMPLETED';
    const isConverted = Boolean(item.converted_reservation_code);
    const tripCount = item.trip_count ?? (Array.isArray(item.handovers) ? item.handovers.length : 0);

    const statusColor = isPartial
      ? colors.info
      : isPending
        ? colors.warning
        : isCompleted
          ? colors.success
          : colors.textMuted;
    const statusBg = isPartial
      ? colors.infoSoft
      : isPending
        ? colors.warningSoft
        : isCompleted
          ? colors.successSoft
          : colors.surfaceAlt;
    const statusBorder = isPartial
      ? colors.infoBorder
      : isPending
        ? colors.warningBorder
        : isCompleted
          ? colors.successBorder
          : colors.border;
    const statusLabel = isPartial
      ? `SEBAGIAN${tripCount > 0 ? ` • TRIP ${tripCount}` : ''}`
      : isPending
        ? 'MENUNGGU AMBIL'
        : isCompleted
          ? isConverted
            ? 'DIKONVERSI TTP'
            : 'SELESAI MUAT'
          : 'DIBATALKAN';

    const previewItems = (item.items || []).slice(0, 2);
    const remainingItemsCount = Math.max(0, (item.items || []).length - previewItems.length);

    return (
      <Pressable
        onPress={() => {
          triggerFieldFeedback('tap');
          router.push(`/p/${encodeURIComponent(item.ticket_code)}` as any);
        }}
        style={({ pressed }) => [
          styles.card,
          {
            backgroundColor: colors.surface,
            borderColor: isPartial
              ? colors.infoBorder
              : isPending
                ? colors.warningBorder
                : colors.border,
            borderWidth: colors.borderWidth,
            opacity: pressed ? 0.88 : 1,
          },
        ]}
      >
        <View style={styles.cardTop}>
          <Text style={[styles.ticketCode, { color: colors.primary }]}>{item.ticket_code}</Text>
          <View style={[styles.statusPill, { backgroundColor: statusBg, borderColor: statusBorder }]}>
            <Text style={[styles.statusText, { color: statusColor }]}>{statusLabel}</Text>
          </View>
        </View>

        <Text style={[styles.customerName, { color: colors.text }]} numberOfLines={1}>
          {item.customer_name || 'Pelanggan Umum'}
        </Text>

        <View style={styles.metaRow}>
          <Ionicons name="receipt-outline" size={14} color={colors.textMuted} />
          <Text style={[styles.metaText, { color: colors.textSecondary }]} numberOfLines={1}>
            Nota {item.queue_code || '-'} • {item.site_name || item.site_code || 'Gudang'}
          </Text>
        </View>

        {previewItems.length > 0 ? (
          <View style={[styles.itemsPreviewBox, { backgroundColor: colors.surfaceAlt }]}>
            {previewItems.map((it, idx) => {
              const totalQty = parseDecimal(it.qty_unit, 0);
              const pickedQty = parseDecimal(it.qty_picked ?? 0, 0);
              const remainingQty =
                it.qty_remaining !== undefined && it.qty_remaining !== null
                  ? parseDecimal(it.qty_remaining, 0)
                  : Math.max(0, totalQty - pickedQty);
              const showProgress = isPartial || (pickedQty > 0 && remainingQty > 0);
              return (
                <Text
                  key={`${it.order_item_id}-${idx}`}
                  style={[styles.itemPreviewLine, { color: colors.text }]}
                  numberOfLines={1}
                >
                  • {it.product_name || 'Produk'} ({it.variant_name || '-'}) —{' '}
                  {showProgress ? (
                    <Text style={{ fontWeight: '800', color: colors.info }}>
                      {formatQty(pickedQty)}/{formatQty(totalQty)} {it.unit_name} (sisa{' '}
                      {formatQty(remainingQty)})
                    </Text>
                  ) : (
                    <Text style={{ fontWeight: '800' }}>
                      {formatQty(totalQty)} {it.unit_name}
                    </Text>
                  )}
                </Text>
              );
            })}
            {remainingItemsCount > 0 ? (
              <Text style={[styles.moreItemsText, { color: colors.textMuted }]}>
                +{remainingItemsCount} item lainnya...
              </Text>
            ) : null}
          </View>
        ) : null}

        <View style={styles.cardFooter}>
          <Text style={[styles.timeText, { color: colors.textMuted }]}>
            {isCompleted && item.picked_up_at
              ? `Dimuat: ${new Date(item.picked_up_at).toLocaleString('id-ID')}`
              : isPartial && tripCount > 0
                ? `${tripCount} trip selesai • Lanjut muat sisa`
                : `Terbit: ${new Date(item.created_at).toLocaleString('id-ID')}`}
          </Text>
          <View style={styles.openHint}>
            <Text style={[styles.openHintText, { color: colors.primary }]}>
              {isPartial ? 'Lanjut Muat' : isActionable ? 'Proses Muat' : 'Lihat Detail'}
            </Text>
            <Ionicons name="chevron-forward" size={16} color={colors.primary} />
          </View>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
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
        {/* Active Warehouse Filter Indicator */}
        <Pressable
          onPress={() => {
            triggerFieldFeedback('tap');
            openSitePicker();
          }}
          style={[
            styles.siteBanner,
            {
              backgroundColor: activeSite ? colors.primarySoft : colors.warningSoft,
              borderColor: activeSite ? colors.primaryBorder : colors.warningBorder,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Ionicons
            name="location"
            size={16}
            color={activeSite ? colors.primary : colors.warning}
          />
          <Text
            style={[
              styles.siteBannerText,
              { color: activeSite ? colors.primary : colors.warning },
            ]}
            numberOfLines={1}
          >
            {activeSite
              ? `Filter Gudang: ${activeSite.name} (${activeSite.code})`
              : 'Semua Gudang — Ketuk untuk pilih gudang tugas'}
          </Text>
          <Text style={[styles.siteSwitchLabel, { color: colors.text }]}>Ganti</Text>
        </Pressable>

        {/* Search + 1-Tap QR Scan */}
        <View style={styles.searchRow}>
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
              onSubmitEditing={handleSearchSubmit}
              returnKeyType="search"
              placeholder="Cari PKP-..., nota P-..., atau pelanggan..."
              placeholderTextColor={colors.textMuted}
              style={[styles.searchInput, { color: colors.text }]}
            />
            {searchInput ? (
              <Pressable onPress={() => setSearchInput('')} hitSlop={8}>
                <Ionicons name="close-circle" size={18} color={colors.textMuted} />
              </Pressable>
            ) : null}
          </View>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setScannerOpen(true);
            }}
            style={({ pressed }) => [
              styles.scanBtn,
              { backgroundColor: colors.primary, opacity: pressed ? 0.85 : 1 },
            ]}
            accessibilityLabel="Pindai QR struk ambil kasir PKP"
          >
            <Ionicons name="qr-code-outline" size={24} color={colors.primaryText} />
          </Pressable>
        </View>

        {/* Status Filter Chips */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsRow}
        >
          {FILTER_TABS.map((tab) => {
            const active = statusFilter === tab.key;
            const activeBg =
              tab.key === 'PENDING_PICKUP,PARTIAL_PICKUP'
                ? colors.warning
                : tab.key === 'PARTIAL_PICKUP'
                  ? colors.info
                  : colors.primary;
            const activeText =
              tab.key === 'PENDING_PICKUP,PARTIAL_PICKUP' || tab.key === 'PARTIAL_PICKUP'
                ? '#ffffff'
                : colors.primaryText;
            return (
              <Pressable
                key={tab.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setStatusFilter(tab.key);
                }}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? activeBg : colors.surfaceAlt,
                    borderColor: active ? activeBg : colors.borderStrong,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: active ? activeText : colors.text }]}>
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <FlatList
        data={tickets}
        keyExtractor={(item) => item.id}
        renderItem={renderTicketCard}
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
        ListEmptyComponent={
          isLoading ? (
            <View style={styles.emptyBox}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Memuat antrean tiket ambil kasir...
              </Text>
            </View>
          ) : error ? (
            <View style={styles.emptyBox}>
              <Ionicons name="cloud-offline-outline" size={38} color={colors.danger} />
              <Text style={[styles.emptyTitle, { color: colors.danger }]}>
                Gagal memuat tiket ambil kasir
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
              <Ionicons name="checkmark-done-circle-outline" size={44} color={colors.textMuted} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Tidak Ada Tiket Ambil Kasir
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                {statusFilter === 'PENDING_PICKUP,PARTIAL_PICKUP'
                  ? `Belum ada struk kasir (PKP-...) yang menunggu diambil di ${activeSite ? activeSite.name : 'gudang ini'}.`
                  : statusFilter === 'PARTIAL_PICKUP'
                    ? 'Belum ada tiket yang sedang diambil sebagian.'
                    : 'Belum ada riwayat tiket pada filter ini.'}
              </Text>
              <FieldButton
                label="Scan QR Struk PKP-..."
                compact
                onPress={() => setScannerOpen(true)}
                icon={<Ionicons name="qr-code-outline" size={18} color={colors.primaryText} />}
              />
            </View>
          )
        }
      />

      <WarehouseBarcodeScanner
        visible={scannerOpen}
        title="Scan QR Struk Ambil Kasir"
        subtitle="Arahkan kamera ke QR tiket PKP-... pada struk pelanggan"
        onClose={() => setScannerOpen(false)}
        onScanned={handleOpenScanned}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  stickyHeader: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    gap: 10,
  },
  siteBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: RADII.lg,
  },
  siteBannerText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '800',
  },
  siteSwitchLabel: {
    fontSize: 11,
    fontWeight: '800',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchWrap: {
    flex: 1,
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
  scanBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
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
  listContent: {
    padding: 14,
    gap: 10,
    paddingBottom: 28,
  },
  card: {
    borderRadius: RADII.xl,
    padding: 14,
    gap: 8,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  ticketCode: { fontSize: 15, fontWeight: '900' },
  statusPill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  statusText: { fontSize: 11, fontWeight: '800' },
  customerName: { fontSize: 16, fontWeight: '800' },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  metaText: { fontSize: 12, fontWeight: '600', flex: 1 },
  itemsPreviewBox: {
    borderRadius: RADII.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 3,
  },
  itemPreviewLine: {
    fontSize: 12,
    fontWeight: '600',
  },
  moreItemsText: {
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
  },
  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  timeText: { fontSize: 11, fontWeight: '600' },
  openHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  openHintText: { fontSize: 12, fontWeight: '800' },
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

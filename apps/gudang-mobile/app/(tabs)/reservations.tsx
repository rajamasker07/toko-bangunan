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
import type { ReservationDetailPayload, ReservationListFilters } from '../../src/types';

type ReservationQueueFilter = 'active' | 'overdue' | 'due_soon' | 'completed' | 'all';

const FILTER_TABS: Array<{ key: ReservationQueueFilter; label: string }> = [
  { key: 'active', label: 'Aktif' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'due_soon', label: 'Segera (≤2H)' },
  { key: 'completed', label: 'Selesai' },
  { key: 'all', label: 'Semua' },
];

/**
 * Antrean Titip Barang (C1) + 1-Tap Scan QR Tiket `TTP-...` (C2).
 */
export default function ReservationsQueueScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ filter?: string }>();
  const { activeSiteId } = useActiveSite();
  const { colors } = useAppTheme();

  useWarehouseKeepAwake('reservations-queue-screen', true);

  const [filter, setFilter] = useState<ReservationQueueFilter>('active');
  const [searchInput, setSearchInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);

  const debouncedSearch = useDebouncedValue(searchInput, 300);

  useEffect(() => {
    const raw = typeof params.filter === 'string' ? params.filter : '';
    if (
      raw === 'active' ||
      raw === 'overdue' ||
      raw === 'due_soon' ||
      raw === 'completed' ||
      raw === 'all'
    ) {
      setFilter(raw);
    }
  }, [params.filter]);

  const queryFilters = useMemo<ReservationListFilters>(() => {
    const f: ReservationListFilters = {
      siteId: activeSiteId || undefined,
      limit: 60,
      offset: 0,
    };
    if (debouncedSearch.trim()) {
      f.search = debouncedSearch.trim();
    }
    if (filter === 'active') {
      f.status = 'ACTIVE';
    } else if (filter === 'overdue') {
      f.deadlineStatus = 'overdue';
    } else if (filter === 'due_soon') {
      f.deadlineStatus = 'due_soon';
    } else if (filter === 'completed') {
      f.status = 'COMPLETED';
    }
    return f;
  }, [debouncedSearch, filter, activeSiteId]);

  const { data: alerts, refetch: refetchAlerts } = useQuery({
    queryKey: ['reservation-alerts'],
    queryFn: () => mobileApi.getReservationAlerts(),
  });

  const {
    data: listRes,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: ['reservations-list', queryFilters],
    queryFn: () => mobileApi.getReservations(queryFilters),
  });

  const reservations = listRes?.items || [];

  const handleOpenScannedTicket = useCallback(
    (result: ScannedCodeResult) => {
      setScannerOpen(false);
      const raw = result.data.trim();
      const parsed = parseWarehouseDeepLink(raw);
      if (parsed) {
        triggerFieldFeedback('success');
        router.push(parsed.route as any);
        return;
      }
      // Jika langsung teks kode TTP-... atau nomor nota, coba buka atau cari
      if (/^TTP-/i.test(raw)) {
        triggerFieldFeedback('success');
        router.push(`/r/${encodeURIComponent(raw.toUpperCase())}` as any);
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
    if (/^TTP-[A-Z0-9-]+$/i.test(clean)) {
      triggerFieldFeedback('tap');
      router.push(`/r/${encodeURIComponent(clean.toUpperCase())}` as any);
    }
  };

  const renderCard = ({ item }: { item: ReservationDetailPayload }) => {
    const reservedBase = parseDecimal(item.total_reserved_base, 0);
    const pickedBase = parseDecimal(item.total_picked_up_base, 0);
    const progressPct =
      reservedBase > 0 ? Math.min(100, Math.round((pickedBase / reservedBase) * 100)) : 0;

    const statusColor = item.is_overdue
      ? colors.danger
      : item.is_due_soon
        ? colors.warning
        : item.status === 'COMPLETED'
          ? colors.success
          : item.status === 'CANCELLED'
            ? colors.textMuted
            : colors.info;

    const statusBg = item.is_overdue
      ? colors.dangerSoft
      : item.is_due_soon
        ? colors.warningSoft
        : item.status === 'COMPLETED'
          ? colors.successSoft
          : colors.infoSoft;

    const statusBorder = item.is_overdue
      ? colors.dangerBorder
      : item.is_due_soon
        ? colors.warningBorder
        : item.status === 'COMPLETED'
          ? colors.successBorder
          : colors.infoBorder;

    const statusLabel = item.is_overdue
      ? `OVERDUE ${item.days_overdue}H`
      : item.is_due_soon
        ? `SEGERA (${item.days_remaining}H)`
        : item.status === 'PARTIAL'
          ? 'PARSIAL'
          : item.status === 'PENDING'
            ? 'MENUNGGU'
            : item.status === 'COMPLETED'
              ? 'SELESAI'
              : item.status;

    return (
      <Pressable
        onPress={() => {
          triggerFieldFeedback('tap');
          router.push(`/r/${encodeURIComponent(item.reservation_code)}` as any);
        }}
        style={({ pressed }) => [
          styles.card,
          {
            backgroundColor: colors.surface,
            borderColor: item.is_overdue ? colors.dangerBorder : colors.border,
            borderWidth: colors.borderWidth,
            opacity: pressed ? 0.88 : 1,
          },
        ]}
      >
        <View style={styles.cardTop}>
          <Text style={[styles.ticketCode, { color: colors.primary }]}>
            {item.reservation_code}
          </Text>
          <View
            style={[
              styles.statusPill,
              { backgroundColor: statusBg, borderColor: statusBorder },
            ]}
          >
            <Text style={[styles.statusText, { color: statusColor }]}>{statusLabel}</Text>
          </View>
        </View>

        <Text style={[styles.customerName, { color: colors.text }]} numberOfLines={1}>
          {item.customer_name}
        </Text>

        <View style={styles.metaRow}>
          <Ionicons name="calendar-outline" size={14} color={colors.textMuted} />
          <Text style={[styles.metaText, { color: colors.textSecondary }]}>
            Batas: {new Date(item.pickup_deadline).toLocaleDateString('id-ID')}
            {item.invoice_no ? ` • Nota: ${item.invoice_no}` : ''}
          </Text>
        </View>

        {/* Progress Strip */}
        <View style={styles.progressWrap}>
          <View style={styles.progressHeader}>
            <Text style={[styles.progressLabel, { color: colors.textMuted }]}>
              Diambil: {formatQty(pickedBase)} / {formatQty(reservedBase)} unit dasar (
              {item.total_items_count ?? (item.items?.length || 0)} item)
            </Text>
            <Text style={[styles.progressPct, { color: colors.text }]}>{progressPct}%</Text>
          </View>
          <View style={[styles.progressTrack, { backgroundColor: colors.surfaceAlt }]}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${progressPct}%`,
                  backgroundColor:
                    item.status === 'COMPLETED'
                      ? colors.success
                      : item.is_overdue
                        ? colors.danger
                        : colors.primary,
                },
              ]}
            />
          </View>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      {/* Sticky Header: Alert KPIs + Search + QR Scan + Filter Tabs */}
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
        {/* 3 Alert KPI Cards (tappable) */}
        <View style={styles.alertRow}>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setFilter('active');
            }}
            style={[
              styles.alertCard,
              {
                backgroundColor: colors.infoSoft,
                borderColor: filter === 'active' ? colors.info : colors.infoBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.alertNum, { color: colors.info }]}>
              {alerts?.total_active ?? 0}
            </Text>
            <Text style={[styles.alertLbl, { color: colors.info }]}>Aktif</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setFilter('overdue');
            }}
            style={[
              styles.alertCard,
              {
                backgroundColor: colors.dangerSoft,
                borderColor: filter === 'overdue' ? colors.danger : colors.dangerBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.alertNum, { color: colors.danger }]}>
              {alerts?.overdue_count ?? 0}
            </Text>
            <Text style={[styles.alertLbl, { color: colors.danger }]}>Overdue</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setFilter('due_soon');
            }}
            style={[
              styles.alertCard,
              {
                backgroundColor: colors.warningSoft,
                borderColor: filter === 'due_soon' ? colors.warning : colors.warningBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.alertNum, { color: colors.warning }]}>
              {alerts?.due_soon_count ?? 0}
            </Text>
            <Text style={[styles.alertLbl, { color: colors.warning }]}>≤ 2 Hari</Text>
          </Pressable>
        </View>

        {/* Search + 1-Tap QR Scan Button */}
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
              placeholder="Cari TTP-..., nama pelanggan, atau nota..."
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
            accessibilityLabel="Pindai QR tiket titipan"
          >
            <Ionicons name="qr-code-outline" size={24} color={colors.primaryText} />
          </Pressable>
        </View>

        {/* Filter Chips */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsRow}
        >
          {FILTER_TABS.map((tab) => {
            const active = filter === tab.key;
            const activeBg =
              tab.key === 'overdue'
                ? colors.danger
                : tab.key === 'due_soon'
                  ? colors.warning
                  : colors.primary;
            const activeText =
              tab.key === 'overdue' || tab.key === 'due_soon' ? '#ffffff' : colors.primaryText;

            return (
              <Pressable
                key={tab.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setFilter(tab.key);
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

      {/* Queue List */}
      <FlatList
        data={reservations}
        keyExtractor={(item) => item.id}
        renderItem={renderCard}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !isLoading}
            onRefresh={() => {
              void refetch();
              void refetchAlerts();
            }}
            tintColor={colors.primary}
          />
        }
        ListEmptyComponent={
          isLoading ? (
            <View style={styles.emptyBox}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Memuat antrean titip barang...
              </Text>
            </View>
          ) : error ? (
            <View style={styles.emptyBox}>
              <Ionicons name="cloud-offline-outline" size={38} color={colors.danger} />
              <Text style={[styles.emptyTitle, { color: colors.danger }]}>
                Gagal memuat daftar titipan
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
              <Ionicons name="bag-check-outline" size={42} color={colors.textMuted} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Tidak Ada Tiket Titipan
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                Tidak ada tiket pada filter ini. Pindai QR tiket TTP-... dari kasir atau ubah filter
                untuk melihat riwayat.
              </Text>
              <FieldButton
                label="Pindai QR Tiket"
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
        title="Pindai QR Tiket Titipan"
        subtitle="Arahkan ke QR tiket TTP-... pada struk titip barang pelanggan"
        onClose={() => setScannerOpen(false)}
        onScanned={handleOpenScannedTicket}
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
  alertRow: {
    flexDirection: 'row',
    gap: 8,
  },
  alertCard: {
    flex: 1,
    borderRadius: RADII.lg,
    paddingVertical: 8,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  alertNum: { fontSize: 18, fontWeight: '900' },
  alertLbl: { fontSize: 11, fontWeight: '800' },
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
  metaText: { fontSize: 12, fontWeight: '600' },
  progressWrap: { gap: 5, marginTop: 2 },
  progressHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  progressLabel: { fontSize: 11, fontWeight: '700' },
  progressPct: { fontSize: 11, fontWeight: '900' },
  progressTrack: {
    height: 7,
    borderRadius: RADII.pill,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: RADII.pill,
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

import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { formatQty, parseDecimal } from '../../src/utils/decimal';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MovementAuditCard } from '../../src/components/audit/MovementAuditCard';
import { SwitchOperatorModal } from '../../src/components/operations/SwitchOperatorModal';
import { MIN_TOUCH_SIZE, RADII, THEME_LABELS } from '../../src/theme/tokens';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { getRoleDisplayLabel } from '../../src/utils/rbac';
import { getSiteTypeLabel } from '../../src/utils/siteStock';
import type { ThemeMode } from '../../src/storage/preferences';

/**
 * Dashboard Tugas Harian & Ringkasan Audit Mutasi (E1)
 * + Akses Cepat 1-Tap ke Kamera Scan, Material Curah, Varian Habis, dan Titipan.
 */
export default function HomeDashboardScreen() {
  const router = useRouter();
  const { user, pinEnabled, biometricEnabled, lockSession, can } = useAuth();
  const { activeSite, activeSiteId, openSitePicker } = useActiveSite();
  const { colors, mode, setThemeMode } = useAppTheme();
  const { isOffline, mirrorStats, pendingCount, conflictCount, failedCount } = useOfflineSync();
  const [switchModalOpen, setSwitchModalOpen] = useState(false);

  useWarehouseKeepAwake('gudang-home-screen', true);

  const canReadDashboard = can('dashboard:read');
  const canReadReservations = can('reservations:read');
  const canReadMovements = can('stock:read');

  const {
    data: summary,
    isLoading: summaryLoading,
    isFetching: summaryFetching,
    refetch: refetchSummary,
  } = useQuery({
    queryKey: ['dashboard-summary'],
    queryFn: () => mobileApi.getDashboardSummary(),
    enabled: canReadDashboard,
  });

  const {
    data: reservationAlerts,
    isFetching: alertsFetching,
    refetch: refetchAlerts,
  } = useQuery({
    queryKey: ['reservation-alerts'],
    queryFn: () => mobileApi.getReservationAlerts(),
    enabled: canReadReservations,
  });

  const {
    data: grSummary,
    isFetching: grFetching,
    refetch: refetchGrSummary,
  } = useQuery({
    queryKey: ['goods-receipts-summary'],
    queryFn: () => mobileApi.getGoodsReceiptSummary(),
    enabled: canReadMovements,
  });

  const {
    data: giSummary,
    refetch: refetchGiSummary,
  } = useQuery({
    queryKey: ['goods-issues-summary'],
    queryFn: () => mobileApi.getGoodsIssueSummary(),
    enabled: canReadMovements,
  });

  const {
    data: opnameSummary,
    isFetching: opnameFetching,
    refetch: refetchOpnameSummary,
  } = useQuery({
    queryKey: ['stock-opnames-summary'],
    queryFn: () => mobileApi.getOpnameSummary(),
    enabled: canReadMovements,
  });

  const {
    data: locationSummary,
    isFetching: locationFetching,
    refetch: refetchLocationSummary,
  } = useQuery({
    queryKey: ['warehouse-locations-summary'],
    queryFn: () => mobileApi.getWarehouseLocationsSummary(),
    enabled: canReadMovements,
  });

  const {
    data: notifUnread,
    refetch: refetchNotifUnread,
  } = useQuery({
    queryKey: ['notifications-unread-count'],
    queryFn: () => mobileApi.getNotificationUnreadCount(),
    refetchInterval: 60_000,
  });

  const {
    data: pendingPickupsRes,
    refetch: refetchPendingPickups,
  } = useQuery({
    queryKey: ['pickup-tickets-pending-count', activeSiteId || 'all'],
    queryFn: () =>
      mobileApi.getPickupTickets({
        status: 'PENDING_PICKUP',
        siteId: activeSiteId || undefined,
        limit: 5,
      }),
    refetchInterval: 45_000,
  });
  const pendingPickupsCount = pendingPickupsRes?.total ?? 0;

  const {
    data: pendingCouponsRes,
    refetch: refetchPendingCoupons,
  } = useQuery({
    queryKey: ['reservation-coupons-pending-count', activeSiteId || 'all'],
    queryFn: () =>
      mobileApi.getReservationCoupons({
        status: 'PENDING_PICKUP',
        siteId: activeSiteId || undefined,
        limit: 5,
      }),
    enabled: canReadReservations,
    refetchInterval: 45_000,
  });
  const pendingCouponsCount = pendingCouponsRes?.total ?? 0;

  const themeOptions: ThemeMode[] = ['light', 'dark', 'outdoor'];
  const lowStockItems = summary?.low_stock_items || [];
  const recentMovements = (summary?.recent_movements || []).slice(0, 5);

  const handleRefresh = () => {
    if (canReadDashboard) void refetchSummary();
    if (canReadReservations) void refetchAlerts();
    if (canReadMovements) {
      void refetchGrSummary();
      void refetchGiSummary();
      void refetchOpnameSummary();
      void refetchLocationSummary();
    }
    void refetchNotifUnread();
    void refetchPendingPickups();
    if (canReadReservations) void refetchPendingCoupons();
  };

  const opnameBadgeLabel = (() => {
    const pending = opnameSummary?.pending_approval_count ?? 0;
    const active = opnameSummary?.in_progress_count ?? 0;
    if (pending > 0 && active > 0) {
      return `Stock Opname (${active} Aktif • ${pending} Approval)`;
    }
    if (pending > 0) {
      return `Stock Opname (${pending} Menunggu Approval)`;
    }
    if (active > 0) {
      return `Stock Opname (${active} Berlangsung)`;
    }
    return 'Stock Opname Terstruktur (Cycle Count)';
  })();

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={
            (summaryFetching ||
              alertsFetching ||
              grFetching ||
              opnameFetching ||
              locationFetching) &&
            !summaryLoading
          }
          onRefresh={handleRefresh}
          tintColor={colors.primary}
        />
      }
    >
      {/* 1. Operator Header Card + Shift Lock */}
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
        <View style={styles.operatorRow}>
          <View
            style={[
              styles.avatar,
              { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
            ]}
          >
            <Ionicons name="person" size={24} color={colors.primary} />
          </View>
          <View style={styles.operatorMeta}>
            <Text style={[styles.operatorName, { color: colors.text }]}>
              {user?.full_name || 'Operator Gudang'}
            </Text>
            <Text style={[styles.operatorRole, { color: colors.textMuted }]}>
              @{user?.username} • {getRoleDisplayLabel(user?.role)}
            </Text>
          </View>
          <View style={styles.headerQuickPills}>
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                router.push('/notifications' as any);
              }}
              accessibilityLabel="Kotak masuk notifikasi"
              style={[
                styles.iconPill,
                {
                  backgroundColor:
                    (notifUnread?.unread_count ?? 0) > 0
                      ? colors.dangerSoft
                      : colors.surfaceAlt,
                  borderColor:
                    (notifUnread?.unread_count ?? 0) > 0
                      ? colors.dangerBorder
                      : colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons
                name={
                  (notifUnread?.unread_count ?? 0) > 0
                    ? 'notifications'
                    : 'notifications-outline'
                }
                size={18}
                color={
                  (notifUnread?.unread_count ?? 0) > 0 ? colors.danger : colors.text
                }
              />
              {(notifUnread?.unread_count ?? 0) > 0 ? (
                <Text style={[styles.badgeCountText, { color: colors.danger }]}>
                  {notifUnread!.unread_count > 99 ? '99+' : notifUnread!.unread_count}
                </Text>
              ) : null}
            </Pressable>

            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                setSwitchModalOpen(true);
              }}
              accessibilityLabel="Ganti operator shift"
              style={[
                styles.iconPill,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons name="people-outline" size={18} color={colors.text} />
            </Pressable>

            {pinEnabled || biometricEnabled ? (
              <Pressable
                onPress={() => {
                  triggerFieldFeedback('tap');
                  lockSession();
                }}
                style={[
                  styles.lockPill,
                  {
                    backgroundColor: colors.primarySoft,
                    borderColor: colors.primaryBorder,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Ionicons name="lock-closed" size={16} color={colors.primary} />
                <Text style={[styles.lockPillText, { color: colors.primary }]}>Kunci</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Active Storage Site Selector Chip (Issue #32) */}
        <Pressable
          onPress={() => {
            triggerFieldFeedback('tap');
            openSitePicker();
          }}
          accessibilityLabel="Pilih lokasi gudang aktif"
          style={[
            styles.siteChipBar,
            {
              backgroundColor: activeSite ? colors.primarySoft : colors.warningSoft,
              borderColor: activeSite ? colors.primaryBorder : colors.warningBorder,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Ionicons
            name={activeSite?.site_type === 'MAIN_STORE' ? 'storefront-outline' : 'location'}
            size={18}
            color={activeSite ? colors.primary : colors.warning}
          />
          <View style={{ flex: 1 }}>
            <Text style={[styles.siteChipLabel, { color: colors.textMuted }]}>
              Lokasi Tugas Aktif
            </Text>
            <Text
              style={[
                styles.siteChipValue,
                { color: activeSite ? colors.primary : colors.warning },
              ]}
              numberOfLines={1}
            >
              {activeSite
                ? `${activeSite.name} (${activeSite.code} • ${getSiteTypeLabel(activeSite.site_type)})`
                : 'Belum Dipilih — Ketuk untuk memilih gudang'}
            </Text>
          </View>
          <View
            style={[
              styles.siteSwitchBadge,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.siteSwitchText, { color: colors.text }]}>Ganti</Text>
            <Ionicons name="chevron-down" size={14} color={colors.text} />
          </View>
        </Pressable>

        {/* Compact Theme Switcher */}
        <View style={styles.themeRow}>
          {themeOptions.map((opt) => {
            const active = mode === opt;
            return (
              <Pressable
                key={opt}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setThemeMode(opt);
                }}
                style={[
                  styles.themeChip,
                  {
                    backgroundColor: active ? colors.primary : colors.surfaceAlt,
                    borderColor: active ? colors.primary : colors.borderStrong,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.themeChipText,
                    { color: active ? colors.primaryText : colors.text },
                  ]}
                  numberOfLines={1}
                >
                  {THEME_LABELS[opt]}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* 1b. Status Mode Offline, Cermin Lokal & Antrean Sync (Issue #20) */}
      <Pressable
        onPress={() => {
          triggerFieldFeedback('tap');
          router.push('/sync-queue' as any);
        }}
        style={[
          styles.card,
          {
            backgroundColor:
              conflictCount > 0
                ? colors.dangerSoft
                : isOffline || pendingCount > 0 || failedCount > 0
                  ? colors.warningSoft
                  : colors.surface,
            borderColor:
              conflictCount > 0
                ? colors.dangerBorder
                : isOffline || pendingCount > 0 || failedCount > 0
                  ? colors.warningBorder
                  : colors.border,
            borderWidth: colors.borderWidth,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
          },
        ]}
      >
        <Ionicons
          name={
            conflictCount > 0
              ? 'warning'
              : isOffline
                ? 'cloud-offline-outline'
                : 'cloud-done-outline'
          }
          size={22}
          color={
            conflictCount > 0
              ? colors.danger
              : isOffline || pendingCount > 0
                ? colors.warning
                : colors.success
          }
        />
        <View style={{ flex: 1 }}>
          <Text
            style={{
              fontSize: 13,
              fontWeight: '800',
              color: conflictCount > 0 ? colors.danger : colors.text,
            }}
          >
            {conflictCount > 0
              ? `${conflictCount} Konflik Opname Perlu Diselesaikan`
              : isOffline
                ? `Mode Offline • ${pendingCount} Antrean Menunggu`
                : pendingCount + failedCount > 0
                  ? `Antrean Sync: ${pendingCount} menunggu, ${failedCount} gagal`
                  : `Mode Offline Siap (${mirrorStats.productCount} Produk Lokal)`}
          </Text>
          <Text style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
            {mirrorStats.variantCount} varian tersimpan • Ketuk untuk kelola antrean & delta sync
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      </Pressable>

      {/* 2. Daily Warehouse Tasks KPI Grid (Live Summary + Reservation Alerts) */}
      <View style={styles.kpiSection}>
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            Ringkasan Tugas Harian
          </Text>
          {summaryLoading ? <ActivityIndicator size="small" color={colors.primary} /> : null}
        </View>

        <View style={styles.kpiGrid}>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              router.push({ pathname: '/restock', params: { severity: 'OUT_OF_STOCK' } } as any);
            }}
            style={({ pressed }) => [
              styles.kpiTile,
              {
                backgroundColor: colors.dangerSoft,
                borderColor: colors.dangerBorder,
                borderWidth: colors.borderWidth,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <View style={styles.kpiTileTop}>
              <Ionicons name="alert-circle" size={18} color={colors.danger} />
              <Ionicons name="chevron-forward" size={16} color={colors.danger} />
            </View>
            <Text style={[styles.kpiVal, { color: colors.danger }]}>
              {summary?.out_of_stock_count ?? 0}
            </Text>
            <Text style={[styles.kpiLbl, { color: colors.danger }]}>Varian Habis</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              router.push({ pathname: '/restock', params: { severity: 'LOW_STOCK' } } as any);
            }}
            style={({ pressed }) => [
              styles.kpiTile,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warningBorder,
                borderWidth: colors.borderWidth,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <View style={styles.kpiTileTop}>
              <Ionicons name="trending-down" size={18} color={colors.warning} />
              <Ionicons name="chevron-forward" size={16} color={colors.warning} />
            </View>
            <Text style={[styles.kpiVal, { color: colors.warning }]}>
              {summary?.low_stock_count ?? 0}
            </Text>
            <Text style={[styles.kpiLbl, { color: colors.warning }]}>Stok Menipis</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              router.push({
                pathname: '/(tabs)/reservations',
                params: { filter: 'overdue' },
              } as any);
            }}
            style={({ pressed }) => [
              styles.kpiTile,
              {
                backgroundColor:
                  (reservationAlerts?.overdue_count ?? 0) > 0
                    ? colors.dangerSoft
                    : colors.surface,
                borderColor:
                  (reservationAlerts?.overdue_count ?? 0) > 0
                    ? colors.dangerBorder
                    : colors.border,
                borderWidth: colors.borderWidth,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <View style={styles.kpiTileTop}>
              <Ionicons
                name="time-outline"
                size={18}
                color={
                  (reservationAlerts?.overdue_count ?? 0) > 0
                    ? colors.danger
                    : colors.textMuted
                }
              />
              <Ionicons
                name="chevron-forward"
                size={16}
                color={
                  (reservationAlerts?.overdue_count ?? 0) > 0
                    ? colors.danger
                    : colors.textMuted
                }
              />
            </View>
            <Text
              style={[
                styles.kpiVal,
                {
                  color:
                    (reservationAlerts?.overdue_count ?? 0) > 0
                      ? colors.danger
                      : colors.text,
                },
              ]}
            >
              {reservationAlerts?.overdue_count ?? 0}
            </Text>
            <Text
              style={[
                styles.kpiLbl,
                {
                  color:
                    (reservationAlerts?.overdue_count ?? 0) > 0
                      ? colors.danger
                      : colors.textSecondary,
                },
              ]}
            >
              Titipan Overdue
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              router.push({
                pathname: '/(tabs)/reservations',
                params: { filter: 'active' },
              } as any);
            }}
            style={({ pressed }) => [
              styles.kpiTile,
              {
                backgroundColor: colors.infoSoft,
                borderColor: colors.infoBorder,
                borderWidth: colors.borderWidth,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <View style={styles.kpiTileTop}>
              <Ionicons name="bag-handle-outline" size={18} color={colors.info} />
              <Ionicons name="chevron-forward" size={16} color={colors.info} />
            </View>
            <Text style={[styles.kpiVal, { color: colors.info }]}>
              {reservationAlerts?.total_active ?? 0}
            </Text>
            <Text style={[styles.kpiLbl, { color: colors.info }]}>
              Titipan Aktif ({reservationAlerts?.due_soon_count ?? 0} segera)
            </Text>
          </Pressable>
        </View>
      </View>

      {/* 3. Operational 1-Tap Field Shortcuts */}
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
        <Text style={[styles.cardTitle, { color: colors.text }]}>Akses Cepat Gudang</Text>
        <View style={styles.actionsStack}>
          <FieldButton
            label="Scan Kamera Barcode / QR"
            onPress={() =>
              router.push({
                pathname: '/(tabs)/scan',
                params: { openScanner: String(Date.now()) },
              } as any)
            }
            icon={<Ionicons name="scan-outline" size={22} color={colors.primaryText} />}
          />
          <View style={styles.feedbackRow}>
            <FieldButton
              label="Material Curah"
              variant="secondary"
              compact
              style={styles.flexBtn}
              onPress={() =>
                router.push({ pathname: '/(tabs)/scan', params: { tab: 'bulk' } } as any)
              }
              icon={<Ionicons name="layers-outline" size={18} color={colors.text} />}
            />
            <FieldButton
              label="Antrean Titipan"
              variant="secondary"
              compact
              style={styles.flexBtn}
              onPress={() => router.push('/(tabs)/reservations')}
              icon={<Ionicons name="bag-handle-outline" size={18} color={colors.text} />}
            />
          </View>
          <FieldButton
            label={
              pendingPickupsCount > 0
                ? `Antrean Tiket Ambil Kasir (${pendingPickupsCount} Menunggu)`
                : 'Antrean Tiket Ambil Kasir (PKP-...)'
            }
            variant={pendingPickupsCount > 0 ? 'primary' : 'secondary'}
            compact
            onPress={() => router.push('/(tabs)/pickups' as any)}
            icon={
              <Ionicons
                name="receipt-outline"
                size={18}
                color={pendingPickupsCount > 0 ? colors.primaryText : colors.text}
              />
            }
          />
          {canReadReservations ? (
            <FieldButton
              label={
                pendingCouponsCount > 0
                  ? `Antrean Kupon Titipan (${pendingCouponsCount} Menunggu)`
                  : 'Antrean Kupon Titipan (KPT-...)'
              }
              variant={pendingCouponsCount > 0 ? 'primary' : 'secondary'}
              compact
              onPress={() =>
                router.push({
                  pathname: '/(tabs)/reservations',
                  params: { mode: 'coupons' },
                } as any)
              }
              icon={
                <Ionicons
                  name="qr-code-outline"
                  size={18}
                  color={pendingCouponsCount > 0 ? colors.primaryText : colors.text}
                />
              }
            />
          ) : null}
          {canReadMovements ? (
            <FieldButton
              label="Transfer Stok Antar-Lokasi"
              variant="primary"
              compact
              onPress={() => router.push('/transfers' as any)}
              icon={<Ionicons name="swap-horizontal-outline" size={18} color={colors.primaryText} />}
            />
          ) : null}
          {canReadMovements ? (
            <FieldButton
              label={
                (giSummary?.today_count ?? 0) > 0
                  ? `Barang Keluar / Outbound (${giSummary?.today_count} Hari Ini)`
                  : 'Catat Barang Keluar (Multi-Item)'
              }
              variant="danger"
              compact
              onPress={() => router.push('/outbound' as any)}
              icon={<Ionicons name="exit-outline" size={18} color="#ffffff" />}
            />
          ) : null}
          {canReadMovements ? (
            <FieldButton
              label={
                (grSummary?.active_count ?? 0) > 0
                  ? `Penerimaan Truk / Nota (${grSummary?.active_count} Aktif)`
                  : 'Penerimaan Truk / Nota Supplier'
              }
              variant="success"
              compact
              onPress={() => router.push('/receiving' as any)}
              icon={<Ionicons name="cube-outline" size={18} color="#ffffff" />}
            />
          ) : null}
          {canReadMovements ? (
            <FieldButton
              label={opnameBadgeLabel}
              variant={(opnameSummary?.pending_approval_count ?? 0) > 0 ? 'primary' : 'secondary'}
              compact
              onPress={() => router.push('/opname' as any)}
              icon={
                <Ionicons
                  name="clipboard-outline"
                  size={18}
                  color={
                    (opnameSummary?.pending_approval_count ?? 0) > 0
                      ? colors.primaryText
                      : colors.text
                  }
                />
              }
            />
          ) : null}
          {canReadMovements ? (
            <FieldButton
              label={
                (locationSummary?.active_locations_count ?? 0) > 0
                  ? `Lokasi Rak / Zona (${locationSummary?.active_locations_count} Aktif)`
                  : 'Lokasi Rak / Zona Gudang'
              }
              variant="secondary"
              compact
              onPress={() => router.push('/locations' as any)}
              icon={<Ionicons name="location-outline" size={18} color={colors.text} />}
            />
          ) : null}
          {canReadMovements ? (
            <FieldButton
              label="Riwayat Audit Mutasi Stok"
              variant="outline"
              compact
              onPress={() => router.push('/movements' as any)}
              icon={<Ionicons name="receipt-outline" size={18} color={colors.text} />}
            />
          ) : null}
        </View>
      </View>

      {/* 4. Critical / Low Stock Quick List */}
      {lowStockItems.length > 0 ? (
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
          <View style={styles.sectionHeader}>
            <Text style={[styles.cardTitle, { color: colors.text }]}>
              Perlu Restock / Stok Kritis
            </Text>
            <Pressable
              onPress={() =>
                router.push({ pathname: '/(tabs)/scan', params: { tab: 'low' } } as any)
              }
            >
              <Text style={[styles.linkText, { color: colors.primary }]}>Semua</Text>
            </Pressable>
          </View>

          {lowStockItems.map((item) => {
            const stockNum = parseDecimal(item.current_stock, 0);
            const isOut = stockNum <= 0;
            return (
              <Pressable
                key={item.variant_id}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  router.push(`/v/${encodeURIComponent(item.variant_id)}` as any);
                }}
                style={({ pressed }) => [
                  styles.lowStockRow,
                  {
                    backgroundColor: isOut ? colors.dangerSoft : colors.warningSoft,
                    borderColor: isOut ? colors.dangerBorder : colors.warningBorder,
                    borderWidth: colors.borderWidth,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={[styles.lowName, { color: colors.text }]} numberOfLines={1}>
                    {item.product_name}
                  </Text>
                  <Text style={[styles.lowMeta, { color: colors.textSecondary }]} numberOfLines={1}>
                    {item.variant_name} • {item.sku}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text
                    style={[
                      styles.lowStockNum,
                      { color: isOut ? colors.danger : colors.warning },
                    ]}
                  >
                    {isOut ? 'HABIS (0)' : formatQty(stockNum)}
                  </Text>
                  <Text style={[styles.lowMeta, { color: colors.textMuted }]}>
                    Min: {formatQty(item.min_stock)}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* 5. Recent Stock Audit Movements Preview */}
      {canReadMovements ? (
        <View style={styles.kpiSection}>
          <View style={styles.sectionHeader}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              Audit Mutasi Terbaru
            </Text>
            <Pressable onPress={() => router.push('/movements' as any)}>
              <Text style={[styles.linkText, { color: colors.primary }]}>Lihat Semua</Text>
            </Pressable>
          </View>

          {recentMovements.length === 0 ? (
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
              <Text style={[styles.emptyAudit, { color: colors.textMuted }]}>
                Belum ada catatan mutasi stok.
              </Text>
            </View>
          ) : (
            recentMovements.map((mov) => (
              <MovementAuditCard
                key={mov.id}
                movement={mov}
                compact
                onPress={() => {
                  triggerFieldFeedback('tap');
                  router.push(`/v/${encodeURIComponent(mov.variant_id)}` as any);
                }}
              />
            ))
          )}
        </View>
      ) : null}
      <SwitchOperatorModal
        visible={switchModalOpen}
        onClose={() => setSwitchModalOpen(false)}
        onSwitched={(name) => {
          Alert.alert('Operator Shift Berganti', `Sekarang Anda bertugas sebagai ${name}.`);
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 12,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  linkText: {
    fontSize: 13,
    fontWeight: '800',
  },
  operatorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  operatorMeta: { flex: 1 },
  operatorName: {
    fontSize: 17,
    fontWeight: '800',
  },
  operatorRole: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  lockPill: {
    minHeight: MIN_TOUCH_SIZE,
    paddingHorizontal: 14,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerQuickPills: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  iconPill: {
    minWidth: 42,
    minHeight: 42,
    paddingHorizontal: 9,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  badgeCountText: {
    fontSize: 11,
    fontWeight: '900',
  },
  lockPillText: {
    fontSize: 13,
    fontWeight: '800',
  },
  siteChipBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: RADII.lg,
    minHeight: MIN_TOUCH_SIZE,
  },
  siteChipLabel: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  siteChipValue: {
    fontSize: 13,
    fontWeight: '800',
    marginTop: 1,
  },
  siteSwitchBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  siteSwitchText: {
    fontSize: 11,
    fontWeight: '800',
  },
  themeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  themeChip: {
    flex: 1,
    minHeight: 40,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  themeChipText: {
    fontSize: 12,
    fontWeight: '800',
  },
  kpiSection: {
    gap: 10,
  },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  kpiTile: {
    width: '48%',
    flexGrow: 1,
    borderRadius: RADII.xl,
    padding: 14,
    gap: 4,
  },
  kpiTileTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  kpiVal: {
    fontSize: 24,
    fontWeight: '900',
    marginTop: 2,
  },
  kpiLbl: {
    fontSize: 12,
    fontWeight: '800',
  },
  actionsStack: {
    gap: 10,
  },
  feedbackRow: {
    flexDirection: 'row',
    gap: 10,
  },
  flexBtn: {
    flex: 1,
  },
  lowStockRow: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  lowName: {
    fontSize: 13,
    fontWeight: '800',
  },
  lowMeta: {
    fontSize: 11,
    fontWeight: '600',
  },
  lowStockNum: {
    fontSize: 13,
    fontWeight: '900',
  },
  emptyAudit: {
    fontSize: 13,
    textAlign: 'center',
    paddingVertical: 8,
  },
});

import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Slot, usePathname, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { getRoleDisplayLabel } from '@sahabat/shared/rbac';
import { useAuth } from '../../src/context/AuthContext';
import { usePrinter } from '../../src/context/PrinterContext';
import { kasirApi } from '../../src/services/apiClient';
import { resolveMainStoreSite } from '../../src/utils/siteStock';
import {
  isWorkspaceRouteAllowed,
  resolveDefaultWorkspaceRoute,
} from '../../src/utils/workspaceRoute';
import { PinSwitchModal } from '../../src/components/PinSwitchModal';
import { PrinterSettingsModal } from '../../src/components/PrinterSettingsModal';

export default function WorkspaceLayout() {
  const router = useRouter();
  const pathname = usePathname();
  const { user, permissions, logout, can } = useAuth();
  const { preferences, hardwareStatus, settingsModalOpen, setSettingsModalOpen } = usePrinter();
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [switchBanner, setSwitchBanner] = useState('');

  const isPrinterReady =
    Boolean(preferences.printerAddress) && hardwareStatus.supported && hardwareStatus.enabled;

  const canConfirmOrders = can('orders:confirm');
  const canCreateOrders = can('orders:create');
  const canReadOrders = can('orders:read');
  const canReadStock = can('stock:read');
  const canReadReservations = can('reservations:read');

  const isKasirTab = pathname.includes('/kasir');
  const isPelayananTab = pathname.includes('/pelayanan');
  const isStockTab = pathname.includes('/stock');
  const isReservationsTab = pathname.includes('/reservations');
  const isTransfersTab = pathname.includes('/transfers');
  const isSettingsTab = pathname.includes('/settings');

  // Auto-guard: jika operator berganti PIN atau akses rute di luar izin, arahkan ke default role-nya
  useEffect(() => {
    if (!user) return;
    if (!isWorkspaceRouteAllowed(pathname, user.role, permissions)) {
      router.replace(resolveDefaultWorkspaceRoute(user.role, permissions));
    }
  }, [pathname, user, permissions, router]);

  const { data: sites = [] } = useQuery({
    queryKey: ['sites'],
    queryFn: () => kasirApi.getSites(),
  });

  const mainStore = useMemo(() => resolveMainStoreSite(sites), [sites]);

  const { data: waitingQueueSummary } = useQuery({
    queryKey: ['service-orders-badge'],
    queryFn: () =>
      kasirApi.listServiceOrders({
        status: 'WAITING_CASHIER',
        page: 1,
        limit: 1,
      }),
    enabled: canConfirmOrders && canReadOrders,
    refetchInterval: 10_000,
  });

  const waitingOrdersCount =
    waitingQueueSummary?.summary?.waiting_cashier_count ?? waitingQueueSummary?.total ?? 0;

  const { data: reservationAlerts } = useQuery({
    queryKey: ['reservation-alerts-badge'],
    queryFn: () => kasirApi.getReservationAlerts(),
    enabled: canReadReservations,
    refetchInterval: 30_000,
  });

  const activeReservationCount = reservationAlerts?.total_active ?? 0;
  const urgentReservationCount =
    (reservationAlerts?.overdue_count ?? 0) + (reservationAlerts?.due_soon_count ?? 0);

  const { data: transferSummaryRes } = useQuery({
    queryKey: ['stock-transfers-badge', mainStore?.id],
    queryFn: () =>
      kasirApi.listStockTransfers({
        toSiteId: mainStore!.id,
        page: 1,
        limit: 1,
      }),
    enabled: Boolean(mainStore?.id) && canReadStock,
    refetchInterval: 30_000,
  });

  const incomingTodayCount =
    transferSummaryRes?.summary?.completed_today_count ??
    transferSummaryRes?.total ??
    0;

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      {/* Top Navigation Bar (Compact ~54px untuk Tablet Landscape) */}
      <View style={styles.topBar}>
        <View style={styles.leftSection}>
          <View style={styles.brandChip}>
            <Ionicons name="storefront" size={16} color="#f59e0b" />
            <Text style={styles.brandText}>UD Sahabat</Text>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.navTabs}
          >
            {canConfirmOrders ? (
              <Pressable
                onPress={() => router.replace('/(workspace)/kasir')}
                style={[styles.navTab, isKasirTab && styles.navTabActive]}
              >
                <Ionicons
                  name="cash-outline"
                  size={15}
                  color={isKasirTab ? '#0f172a' : '#cbd5e1'}
                />
                <Text style={[styles.navTabText, isKasirTab && styles.navTabTextActive]}>
                  Mode Kasir
                </Text>
                {waitingOrdersCount > 0 ? (
                  <View style={[styles.badge, isKasirTab ? styles.badgeDark : styles.badgeAmber]}>
                    <Text
                      style={[
                        styles.badgeText,
                        !isKasirTab && { color: '#0f172a' },
                      ]}
                    >
                      {waitingOrdersCount}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            ) : null}

            {canCreateOrders ? (
              <Pressable
                onPress={() => router.replace('/(workspace)/pelayanan')}
                style={[styles.navTab, isPelayananTab && styles.navTabActive]}
              >
                <Ionicons
                  name="receipt-outline"
                  size={15}
                  color={isPelayananTab ? '#0f172a' : '#cbd5e1'}
                />
                <Text style={[styles.navTabText, isPelayananTab && styles.navTabTextActive]}>
                  Pelayanan
                </Text>
              </Pressable>
            ) : null}

            {canReadStock ? (
              <Pressable
                onPress={() => router.replace('/(workspace)/stock')}
                style={[styles.navTab, isStockTab && styles.navTabActive]}
              >
                <Ionicons
                  name="layers-outline"
                  size={15}
                  color={isStockTab ? '#0f172a' : '#cbd5e1'}
                />
                <Text style={[styles.navTabText, isStockTab && styles.navTabTextActive]}>
                  Cek Stok
                </Text>
              </Pressable>
            ) : null}

            {canReadReservations ? (
              <Pressable
                onPress={() => router.replace('/(workspace)/reservations')}
                style={[styles.navTab, isReservationsTab && styles.navTabActive]}
              >
                <Ionicons
                  name="bookmark-outline"
                  size={15}
                  color={isReservationsTab ? '#0f172a' : '#cbd5e1'}
                />
                <Text style={[styles.navTabText, isReservationsTab && styles.navTabTextActive]}>
                  Reservasi (TTP)
                </Text>
                {activeReservationCount > 0 ? (
                  <View
                    style={[
                      styles.badge,
                      urgentReservationCount > 0 ? styles.badgeAlert : styles.badgeDark,
                    ]}
                  >
                    <Text style={styles.badgeText}>{activeReservationCount}</Text>
                  </View>
                ) : null}
              </Pressable>
            ) : null}

            {canReadStock ? (
              <Pressable
                onPress={() => router.replace('/(workspace)/transfers')}
                style={[styles.navTab, isTransfersTab && styles.navTabActive]}
              >
                <Ionicons
                  name="swap-horizontal-outline"
                  size={15}
                  color={isTransfersTab ? '#0f172a' : '#cbd5e1'}
                />
                <Text style={[styles.navTabText, isTransfersTab && styles.navTabTextActive]}>
                  Terima Transfer
                </Text>
                {incomingTodayCount > 0 ? (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>{incomingTodayCount}</Text>
                  </View>
                ) : null}
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => router.replace('/(workspace)/settings')}
              style={[styles.navTab, isSettingsTab && styles.navTabActive]}
            >
              <Ionicons
                name="settings-outline"
                size={15}
                color={isSettingsTab ? '#0f172a' : '#cbd5e1'}
              />
              <Text style={[styles.navTabText, isSettingsTab && styles.navTabTextActive]}>
                Konfigurasi
              </Text>
              <View
                style={[
                  styles.printerDot,
                  { backgroundColor: isPrinterReady ? '#22c55e' : '#f59e0b' },
                ]}
              />
            </Pressable>
          </ScrollView>
        </View>

        <View style={styles.rightSection}>
          {user ? (
            <View style={styles.userPill}>
              <View style={styles.userDot} />
              <Text style={styles.userText} numberOfLines={1}>
                {user.full_name} • {getRoleDisplayLabel(user.role)}
              </Text>
            </View>
          ) : null}

          <Pressable onPress={() => setPinModalOpen(true)} style={styles.pinBtn}>
            <Ionicons name="keypad-outline" size={15} color="#ffffff" />
            <Text style={styles.pinBtnText}>Ganti Staf (PIN)</Text>
          </Pressable>

          <Pressable onPress={logout} style={styles.logoutBtn}>
            <Ionicons name="log-out-outline" size={16} color="#fecaca" />
          </Pressable>
        </View>
      </View>

      {switchBanner ? (
        <View style={styles.toastBanner}>
          <Ionicons name="checkmark-circle" size={16} color="#15803d" />
          <Text style={styles.toastBannerText}>{switchBanner}</Text>
          <Pressable onPress={() => setSwitchBanner('')}>
            <Ionicons name="close" size={16} color="#15803d" />
          </Pressable>
        </View>
      ) : null}

      <View style={styles.contentArea}>
        <Slot />
      </View>

      <PinSwitchModal
        visible={pinModalOpen}
        onClose={() => setPinModalOpen(false)}
        onSwitched={(msg) => setSwitchBanner(msg)}
      />

      <PrinterSettingsModal
        visible={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#0f172a' },
  topBar: {
    minHeight: 54,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: '#0f172a',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  leftSection: { flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 },
  brandChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingRight: 10,
    borderRightWidth: 1,
    borderRightColor: '#334155',
  },
  brandText: { color: '#ffffff', fontWeight: '800', fontSize: 15 },
  navTabs: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  navTab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: '#1e293b',
  },
  navTabActive: { backgroundColor: '#f59e0b' },
  navTabText: { color: '#e2e8f0', fontSize: 13, fontWeight: '700' },
  navTabTextActive: { color: '#0f172a' },
  badge: {
    backgroundColor: '#0f172a',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
  },
  badgeDark: { backgroundColor: '#0f172a' },
  badgeAmber: { backgroundColor: '#f59e0b' },
  badgeAlert: { backgroundColor: '#dc2626' },
  badgeText: { color: '#f8fafc', fontSize: 11, fontWeight: '800' },
  rightSection: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  printerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    maxWidth: 190,
  },
  printerDot: { width: 7, height: 7, borderRadius: 4 },
  printerChipText: { color: '#e2e8f0', fontSize: 11, fontWeight: '700' },
  userPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#1e293b',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    maxWidth: 240,
  },
  userDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#22c55e' },
  userText: { color: '#f8fafc', fontSize: 12, fontWeight: '600' },
  pinBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#2563eb',
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 10,
  },
  pinBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  logoutBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#450a0a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#dcfce7',
    paddingHorizontal: 16,
    paddingVertical: 7,
  },
  toastBannerText: { flex: 1, color: '#166534', fontSize: 13, fontWeight: '700' },
  contentArea: { flex: 1, backgroundColor: '#f1f5f9' },
});

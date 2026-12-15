import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Slot, usePathname, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { getRoleDisplayLabel } from '@sahabat/shared/rbac';
import { useAuth } from '../../src/context/AuthContext';
import { kasirApi } from '../../src/services/apiClient';
import { resolveMainStoreSite } from '../../src/utils/siteStock';
import { PinSwitchModal } from '../../src/components/PinSwitchModal';

export default function WorkspaceLayout() {
  const router = useRouter();
  const pathname = usePathname();
  const { user, logout, can } = useAuth();
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [switchBanner, setSwitchBanner] = useState('');

  const isTransfersTab = pathname.includes('/transfers');

  const { data: sites = [] } = useQuery({
    queryKey: ['sites'],
    queryFn: () => kasirApi.getSites(),
  });

  const mainStore = useMemo(() => resolveMainStoreSite(sites), [sites]);

  const { data: transferSummaryRes } = useQuery({
    queryKey: ['stock-transfers-badge', mainStore?.id],
    queryFn: () =>
      kasirApi.listStockTransfers({
        toSiteId: mainStore!.id,
        page: 1,
        limit: 1,
      }),
    enabled: Boolean(mainStore?.id) && can('stock:read'),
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
            <Text style={styles.brandText}>UD Sahabat Kasir</Text>
          </View>

          <View style={styles.navTabs}>
            <Pressable
              onPress={() => router.replace('/(workspace)/pelayanan')}
              style={[styles.navTab, !isTransfersTab && styles.navTabActive]}
            >
              <Ionicons
                name="receipt-outline"
                size={16}
                color={!isTransfersTab ? '#0f172a' : '#cbd5e1'}
              />
              <Text style={[styles.navTabText, !isTransfersTab && styles.navTabTextActive]}>
                Mode Pelayanan (P-...)
              </Text>
            </Pressable>

            <Pressable
              onPress={() => router.replace('/(workspace)/transfers')}
              style={[styles.navTab, isTransfersTab && styles.navTabActive]}
            >
              <Ionicons
                name="swap-horizontal-outline"
                size={16}
                color={isTransfersTab ? '#0f172a' : '#cbd5e1'}
              />
              <Text style={[styles.navTabText, isTransfersTab && styles.navTabTextActive]}>
                Transfer Masuk Toko Utama
              </Text>
              {incomingTodayCount > 0 ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{incomingTodayCount}</Text>
                </View>
              ) : null}
            </Pressable>
          </View>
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
    paddingHorizontal: 12,
    paddingVertical: 7,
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
  badgeText: { color: '#f8fafc', fontSize: 11, fontWeight: '800' },
  rightSection: { flexDirection: 'row', alignItems: 'center', gap: 8 },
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
    gap: 5,
    backgroundColor: '#2563eb',
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
  },
  pinBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  logoutBtn: {
    width: 34,
    height: 34,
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

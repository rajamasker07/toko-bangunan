import React, { useMemo, useState } from 'react';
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
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../src/context/AuthContext';
import { useAppTheme } from '../src/context/ThemeContext';
import { mobileApi } from '../src/services/apiClient';
import { FieldButton } from '../src/components/ui/FieldButton';
import { RADII } from '../src/theme/tokens';
import { triggerFieldFeedback } from '../src/utils/feedback';
import { resolveNotificationRoute } from '../src/utils/pushNotifications';
import { canApproveOpname } from '../src/utils/rbac';
import type { NotificationCategory, NotificationLogItem } from '../src/types';

type CategoryTab = 'ALL' | 'UNREAD' | 'STOCK' | 'RESERVATION' | 'OPNAME_PENDING_APPROVAL';

const CATEGORY_TABS: Array<{ key: CategoryTab; label: string }> = [
  { key: 'ALL', label: 'Semua' },
  { key: 'UNREAD', label: 'Belum Dibaca' },
  { key: 'STOCK', label: 'Stok Kritis' },
  { key: 'RESERVATION', label: 'Titipan' },
  { key: 'OPNAME_PENDING_APPROVAL', label: 'Approval' },
];

function getCategoryMeta(cat: NotificationCategory) {
  switch (cat) {
    case 'STOCK_OUT':
      return { label: 'Stok Habis', icon: 'alert-circle' as const, tone: 'danger' as const };
    case 'STOCK_LOW':
      return { label: 'Stok Menipis', icon: 'trending-down' as const, tone: 'warning' as const };
    case 'RESERVATION_OVERDUE':
      return { label: 'Titipan Overdue', icon: 'time' as const, tone: 'danger' as const };
    case 'RESERVATION_DUE_SOON':
      return { label: 'Jatuh Tempo <24j', icon: 'calendar' as const, tone: 'warning' as const };
    case 'OPNAME_PENDING_APPROVAL':
      return {
        label: 'Approval Opname',
        icon: 'shield-checkmark' as const,
        tone: 'info' as const,
      };
    default:
      return { label: 'Sistem', icon: 'notifications' as const, tone: 'info' as const };
  }
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function NotificationsInboxScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user, permissions } = useAuth();
  const { colors } = useAppTheme();

  const isApprover = canApproveOpname(permissions, user?.role);

  const [activeTab, setActiveTab] = useState<CategoryTab>('ALL');
  const [markingAll, setMarkingAll] = useState(false);
  const [runningCheck, setRunningCheck] = useState(false);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['notifications-inbox', activeTab],
    queryFn: () =>
      mobileApi.getNotifications({
        category: activeTab === 'ALL' || activeTab === 'UNREAD' ? undefined : activeTab,
        unreadOnly: activeTab === 'UNREAD',
        limit: 50,
      }),
  });

  const items = useMemo(() => data?.items || [], [data?.items]);
  const unreadCount = data?.unread_count ?? 0;

  const invalidateInbox = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['notifications-inbox'] }),
      queryClient.invalidateQueries({ queryKey: ['notifications-unread-count'] }),
    ]);
  };

  const handleOpenNotification = async (item: NotificationLogItem) => {
    triggerFieldFeedback('tap');
    if (!item.is_read) {
      mobileApi
        .markNotificationAsRead(item.id)
        .then(() => invalidateInbox())
        .catch(() => {});
    }

    const route = resolveNotificationRoute(item.deep_link, item.payload);
    if (route && route !== '/notifications') {
      router.push(route as any);
    }
  };

  const handleMarkAllRead = async () => {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      await mobileApi.markAllNotificationsAsRead();
      await invalidateInbox();
      triggerFieldFeedback('success');
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal', err?.message || 'Tidak dapat menandai semua notifikasi.');
    } finally {
      setMarkingAll(false);
    }
  };

  const handleManualScan = async () => {
    if (runningCheck) return;
    setRunningCheck(true);
    try {
      const res = await mobileApi.runNotificationAlertCheck({
        ignore_quiet_hours: true,
        force_cooldown: false,
      });
      await invalidateInbox();
      triggerFieldFeedback('success');
      Alert.alert(
        'Pemindaian Alert Selesai',
        `Terdeteksi ${res.candidates_found} kondisi kritis/jatuh tempo, ${res.logs_created} notifikasi baru dibuat (${res.push_messages_sent} push terkirim).`
      );
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Memindai', err?.message || 'Tidak dapat memicu cek alert.');
    } finally {
      setRunningCheck(false);
    }
  };

  const getTone = (tone: 'danger' | 'warning' | 'info') => {
    if (tone === 'danger') {
      return { bg: colors.dangerSoft, border: colors.dangerBorder, fg: colors.danger };
    }
    if (tone === 'warning') {
      return { bg: colors.warningSoft, border: colors.warningBorder, fg: colors.warning };
    }
    return { bg: colors.infoSoft, border: colors.infoBorder, fg: colors.info };
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !isLoading}
            onRefresh={() => void refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {/* Top Action Bar */}
        <View style={styles.actionsRow}>
          <FieldButton
            label={unreadCount > 0 ? `Tandai Dibaca (${unreadCount})` : 'Semua Sudah Dibaca'}
            variant="secondary"
            compact
            style={styles.flex}
            disabled={unreadCount === 0}
            loading={markingAll}
            onPress={() => void handleMarkAllRead()}
          />
          {isApprover ? (
            <FieldButton
              label="Cek Alert Sekarang"
              compact
              style={styles.flex}
              loading={runningCheck}
              icon={<Ionicons name="refresh-outline" size={16} color={colors.primaryText} />}
              onPress={() => void handleManualScan()}
            />
          ) : null}
        </View>

        {/* Category Filter Tabs */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {CATEGORY_TABS.map((tab) => {
            const active = activeTab === tab.key;
            return (
              <Pressable
                key={tab.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setActiveTab(tab.key);
                }}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: active ? colors.primary : colors.surface,
                    borderColor: active ? colors.primary : colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterChipText,
                    { color: active ? colors.primaryText : colors.text },
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Inbox List */}
        {isLoading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={[styles.muted, { color: colors.textMuted }]}>
              Memuat kotak masuk notifikasi...
            </Text>
          </View>
        ) : items.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="notifications-off-outline" size={34} color={colors.textMuted} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              Belum Ada Notifikasi
            </Text>
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              Peringatan stok kritis/habis, titipan overdue, dan approval opname akan muncul di
              sini secara otomatis.
            </Text>
          </View>
        ) : (
          <View style={styles.listStack}>
            {items.map((it) => {
              const meta = getCategoryMeta(it.category);
              const tone = getTone(meta.tone);
              const targetRoute = resolveNotificationRoute(it.deep_link, it.payload);

              return (
                <Pressable
                  key={it.id}
                  onPress={() => void handleOpenNotification(it)}
                  style={({ pressed }) => [
                    styles.itemCard,
                    {
                      backgroundColor: it.is_read ? colors.surface : colors.primarySoft,
                      borderColor: it.is_read ? colors.border : colors.primaryBorder,
                      borderWidth: colors.borderWidth,
                      opacity: pressed ? 0.88 : 1,
                    },
                  ]}
                >
                  <View style={styles.rowBetween}>
                    <View
                      style={[
                        styles.catBadge,
                        { backgroundColor: tone.bg, borderColor: tone.border },
                      ]}
                    >
                      <Ionicons name={meta.icon} size={12} color={tone.fg} />
                      <Text style={[styles.catBadgeText, { color: tone.fg }]}>{meta.label}</Text>
                    </View>
                    <View style={styles.timeWrap}>
                      {!it.is_read ? (
                        <View style={[styles.unreadDot, { backgroundColor: colors.primary }]} />
                      ) : null}
                      <Text style={[styles.timeText, { color: colors.textMuted }]}>
                        {formatShortDate(it.created_at)}
                      </Text>
                    </View>
                  </View>

                  <Text style={[styles.itemTitle, { color: colors.text }]}>{it.title}</Text>
                  <Text style={[styles.itemBody, { color: colors.textSecondary }]}>{it.body}</Text>

                  {targetRoute && targetRoute !== '/notifications' ? (
                    <View style={styles.linkRow}>
                      <Text style={[styles.linkLabel, { color: colors.primary }]}>
                        Buka Detail Terkait
                      </Text>
                      <Ionicons name="chevron-forward" size={14} color={colors.primary} />
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1 },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  actionsRow: { flexDirection: 'row', gap: 8 },
  filterRow: { gap: 8, paddingVertical: 2 },
  filterChip: {
    minHeight: 36,
    borderRadius: RADII.pill,
    paddingHorizontal: 13,
    justifyContent: 'center',
  },
  filterChipText: { fontSize: 12, fontWeight: '700' },
  centerBox: { paddingVertical: 40, alignItems: 'center', gap: 10 },
  emptyCard: { borderRadius: RADII.lg, padding: 24, alignItems: 'center', gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: '800' },
  muted: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
  listStack: { gap: 10 },
  itemCard: { borderRadius: RADII.lg, padding: 14, gap: 6 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  catBadge: {
    borderRadius: RADII.pill,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 3,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  catBadgeText: { fontSize: 11, fontWeight: '800' },
  timeWrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  unreadDot: { width: 8, height: 8, borderRadius: 4 },
  timeText: { fontSize: 11, fontWeight: '600' },
  itemTitle: { fontSize: 15, fontWeight: '800' },
  itemBody: { fontSize: 13, lineHeight: 18 },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  linkLabel: { fontSize: 12, fontWeight: '800' },
});

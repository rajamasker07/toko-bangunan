import React, { useMemo, useState } from 'react';
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../src/context/ThemeContext';
import { useOfflineSync } from '../src/context/OfflineSyncContext';
import { FieldButton } from '../src/components/ui/FieldButton';
import { ConflictResolutionModal } from '../src/components/offline/ConflictResolutionModal';
import { MIN_TOUCH_SIZE, RADII } from '../src/theme/tokens';
import { triggerFieldFeedback } from '../src/utils/feedback';
import type { OutboxOperationType, SyncOutboxItem } from '../src/types';

type QueueFilterTab = 'attention' | 'pending' | 'synced';

function getOpBadge(op: OutboxOperationType): { label: string; icon: keyof typeof Ionicons.glyphMap } {
  switch (op) {
    case 'STOCK_ADJUST':
      return { label: 'Mutasi Stok', icon: 'swap-vertical-outline' };
    case 'OPNAME_RECORD_ITEM':
      return { label: 'Hitung Opname', icon: 'clipboard-outline' };
    case 'OPNAME_SUBMIT':
      return { label: 'Submit Opname', icon: 'checkmark-done-outline' };
    case 'RESERVATION_PICKUP':
      return { label: 'Pickup Titipan', icon: 'cube-outline' };
    case 'GOODS_ISSUE_CREATE':
      return { label: 'Barang Keluar', icon: 'exit-outline' };
    default:
      return { label: op, icon: 'sync-outline' };
  }
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Belum pernah';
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

function getEngineLabel(engine: string): string {
  if (engine === 'sqlite') return 'SQLite Native (WAL)';
  if (engine === 'mmkv') return 'MMKV Fallback (Rebuild APK untuk SQLite native)';
  if (engine === 'localStorage') return 'Web LocalStorage Fallback';
  return 'Memory Fallback';
}

export default function SyncQueueAndConflictScreen() {
  const { colors } = useAppTheme();
  const {
    isOffline,
    isSyncing,
    isCatalogSyncing,
    outboxItems,
    pendingCount,
    conflictCount,
    failedCount,
    syncedCount,
    mirrorStats,
    lastCatalogError,
    refreshLocalState,
    syncNow,
    syncCatalog,
    resolveConflict,
    retryFailedItem,
    discardOutboxItem,
  } = useOfflineSync();

  const [activeTab, setActiveTab] = useState<QueueFilterTab>(
    conflictCount + failedCount > 0 ? 'attention' : 'pending'
  );
  const [selectedConflictItem, setSelectedConflictItem] = useState<SyncOutboxItem | null>(null);

  const filteredItems = useMemo(() => {
    if (activeTab === 'attention') {
      return outboxItems.filter((it) => it.status === 'CONFLICT' || it.status === 'FAILED');
    }
    if (activeTab === 'pending') {
      return outboxItems.filter((it) => it.status === 'PENDING' || it.status === 'SYNCING');
    }
    return outboxItems.filter((it) => it.status === 'SYNCED').reverse();
  }, [outboxItems, activeTab]);

  const handleManualSyncAll = async () => {
    if (isOffline) {
      triggerFieldFeedback('warning');
      Alert.alert(
        'Perangkat Masih Offline',
        'Hubungkan kembali ke Wi-Fi / LAN gudang agar antrean dapat dikirim ke server.'
      );
      return;
    }
    triggerFieldFeedback('tap');
    const res = await syncNow();
    if (res.flush && res.flush.conflicts > 0) {
      setActiveTab('attention');
      triggerFieldFeedback('warning');
    } else if (res.flush && res.flush.synced > 0) {
      triggerFieldFeedback('success');
    }
  };

  const handleConfirmDiscard = (item: SyncOutboxItem) => {
    Alert.alert(
      'Batalkan Antrean Offline?',
      `Transaksi #${item.seq} (${item.entity_label} — ${item.summary_text}) akan dihapus dari antrean lokal dan tidak dikirim ke server.`,
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Hapus Antrean',
          style: 'destructive',
          onPress: () => {
            void discardOutboxItem(item.id);
          },
        },
      ]
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={isSyncing || isCatalogSyncing}
            onRefresh={() => {
              if (!isOffline) void syncNow();
              else void refreshLocalState();
            }}
            tintColor={colors.primary}
          />
        }
      >
        {/* Kartu Status Koneksi & Cermin Katalog */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: isOffline ? colors.dangerBorder : colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.statusHeader}>
            <View
              style={[
                styles.statusDot,
                { backgroundColor: isOffline ? colors.danger : colors.success },
              ]}
            />
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: colors.text }]}>
                {isOffline ? 'Mode Offline (Cermin Lokal Aktif)' : 'Terhubung ke Server Gudang'}
              </Text>
              <Text style={[styles.cardSub, { color: colors.textSecondary }]}>
                Penyimpanan: {getEngineLabel(mirrorStats.storageEngine)}
              </Text>
            </View>
          </View>

          <View style={styles.statsRow}>
            <View style={[styles.statBox, { backgroundColor: colors.surfaceAlt }]}>
              <Text style={[styles.statVal, { color: colors.text }]}>
                {mirrorStats.productCount}
              </Text>
              <Text style={[styles.statLabel, { color: colors.textMuted }]}>Produk Lokal</Text>
            </View>
            <View style={[styles.statBox, { backgroundColor: colors.surfaceAlt }]}>
              <Text style={[styles.statVal, { color: colors.text }]}>
                {mirrorStats.variantCount}
              </Text>
              <Text style={[styles.statLabel, { color: colors.textMuted }]}>Varian Lokal</Text>
            </View>
            <View
              style={[
                styles.statBox,
                {
                  backgroundColor:
                    conflictCount > 0 ? colors.dangerSoft : colors.surfaceAlt,
                },
              ]}
            >
              <Text
                style={[
                  styles.statVal,
                  { color: conflictCount > 0 ? colors.danger : colors.text },
                ]}
              >
                {conflictCount}
              </Text>
              <Text style={[styles.statLabel, { color: colors.textMuted }]}>Konflik</Text>
            </View>
          </View>

          <Text style={[styles.metaLine, { color: colors.textSecondary }]}>
            Delta Sync Terakhir: {formatDateTime(mirrorStats.lastSyncAt)}
          </Text>
          {lastCatalogError ? (
            <Text style={[styles.errorHint, { color: colors.danger }]}>
              Catatan Sync: {lastCatalogError}
            </Text>
          ) : null}

          <View style={styles.actionRow}>
            <View style={{ flex: 1 }}>
              <FieldButton
                label="Kirim Antrean & Sync"
                compact
                disabled={isOffline || isSyncing}
                loading={isSyncing}
                onPress={() => void handleManualSyncAll()}
              />
            </View>
            <View style={{ flex: 1 }}>
              <FieldButton
                label="Sync Delta Katalog"
                variant="outline"
                compact
                disabled={isOffline || isCatalogSyncing}
                loading={isCatalogSyncing}
                onPress={() => void syncCatalog(false)}
              />
            </View>
          </View>
        </View>

        {/* Tab Filter Antrean */}
        <View style={styles.tabRow}>
          {(
            [
              {
                key: 'attention' as QueueFilterTab,
                label: `Konflik/Gagal (${conflictCount + failedCount})`,
                danger: conflictCount + failedCount > 0,
              },
              {
                key: 'pending' as QueueFilterTab,
                label: `Antrean (${pendingCount})`,
                danger: false,
              },
              {
                key: 'synced' as QueueFilterTab,
                label: `Tersinkron (${syncedCount})`,
                danger: false,
              },
            ] as const
          ).map((t) => {
            const active = activeTab === t.key;
            return (
              <Pressable
                key={t.key}
                onPress={() => setActiveTab(t.key)}
                style={[
                  styles.tabPill,
                  {
                    backgroundColor: active
                      ? t.danger
                        ? colors.danger
                        : colors.primary
                      : colors.surface,
                    borderColor: active
                      ? t.danger
                        ? colors.danger
                        : colors.primary
                      : colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.tabLabel,
                    { color: active ? '#ffffff' : t.danger ? colors.danger : colors.text },
                  ]}
                >
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Daftar Item FIFO */}
        {filteredItems.length === 0 ? (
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
            <Ionicons
              name={activeTab === 'attention' ? 'checkmark-circle-outline' : 'cloud-done-outline'}
              size={36}
              color={colors.success}
            />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              {activeTab === 'attention'
                ? 'Tidak Ada Konflik atau Gagal'
                : activeTab === 'pending'
                  ? 'Semua Antrean Sudah Terkirim'
                  : 'Belum Ada Riwayat Sync 24 Jam Terakhir'}
            </Text>
            <Text style={[styles.emptySub, { color: colors.textMuted }]}>
              Transaksi yang Anda catat saat sinyal putus akan muncul berurutan (FIFO) di halaman
              ini.
            </Text>
          </View>
        ) : (
          filteredItems.map((item) => {
            const op = getOpBadge(item.operation_type);
            const isConflict = item.status === 'CONFLICT';
            const isFailed = item.status === 'FAILED';
            const isSynced = item.status === 'SYNCED';

            const badgeBg = isConflict
              ? colors.dangerSoft
              : isFailed
                ? colors.warningSoft
                : isSynced
                  ? colors.successSoft
                  : colors.infoSoft;
            const badgeColor = isConflict
              ? colors.danger
              : isFailed
                ? colors.warning
                : isSynced
                  ? colors.success
                  : colors.info;

            return (
              <View
                key={item.id}
                style={[
                  styles.itemCard,
                  {
                    backgroundColor: colors.surface,
                    borderColor: isConflict ? colors.dangerBorder : colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <View style={styles.itemTopRow}>
                  <View style={styles.opRow}>
                    <Text style={[styles.seqBadge, { backgroundColor: colors.surfaceAlt, color: colors.text }]}>
                      #{item.seq}
                    </Text>
                    <Ionicons name={op.icon} size={15} color={colors.textSecondary} />
                    <Text style={[styles.opLabel, { color: colors.textSecondary }]}>{op.label}</Text>
                  </View>
                  <View style={[styles.statusChip, { backgroundColor: badgeBg }]}>
                    <Text style={[styles.statusChipText, { color: badgeColor }]}>
                      {item.status}
                    </Text>
                  </View>
                </View>

                <Text style={[styles.itemTitle, { color: colors.text }]}>{item.entity_label}</Text>
                <Text style={[styles.itemSummary, { color: colors.textSecondary }]}>
                  {item.summary_text}
                </Text>
                <Text style={[styles.itemMeta, { color: colors.textMuted }]}>
                  Dicatat: {formatDateTime(item.created_at)}
                  {item.synced_at ? ` • Tersinkron: ${formatDateTime(item.synced_at)}` : ''}
                  {item.retry_count > 0 ? ` • Percobaan: ${item.retry_count}x` : ''}
                </Text>

                {item.last_error ? (
                  <View
                    style={[
                      styles.itemErrBox,
                      {
                        backgroundColor: isConflict ? colors.dangerSoft : colors.warningSoft,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.itemErrText,
                        { color: isConflict ? colors.danger : colors.warning },
                      ]}
                    >
                      {item.last_error}
                    </Text>
                  </View>
                ) : null}

                {isConflict && item.conflict ? (
                  <View style={styles.itemActions}>
                    <View style={{ flex: 1 }}>
                      <FieldButton
                        label="Selesaikan Konflik Sekarang"
                        variant="danger"
                        compact
                        onPress={() => setSelectedConflictItem(item)}
                      />
                    </View>
                  </View>
                ) : null}

                {isFailed ? (
                  <View style={styles.itemActions}>
                    <View style={{ flex: 1 }}>
                      <FieldButton
                        label="Coba Kirim Ulang"
                        variant="secondary"
                        compact
                        disabled={isOffline}
                        onPress={() => void retryFailedItem(item.id)}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <FieldButton
                        label="Batalkan"
                        variant="outline"
                        compact
                        onPress={() => handleConfirmDiscard(item)}
                      />
                    </View>
                  </View>
                ) : null}

                {item.status === 'PENDING' ? (
                  <View style={styles.itemActions}>
                    <Pressable onPress={() => handleConfirmDiscard(item)} style={styles.textDangerBtn}>
                      <Ionicons name="trash-outline" size={16} color={colors.danger} />
                      <Text style={[styles.textDangerLabel, { color: colors.danger }]}>
                        Batalkan Antrean
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </ScrollView>

      <ConflictResolutionModal
        visible={Boolean(selectedConflictItem)}
        item={selectedConflictItem}
        onClose={() => setSelectedConflictItem(null)}
        onResolve={async (outboxId, strategy, opts) => {
          await resolveConflict(outboxId, strategy, opts);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, gap: 12, paddingBottom: 32 },
  card: { borderRadius: RADII.lg, padding: 14, gap: 12 },
  statusHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  statusDot: { width: 12, height: 12, borderRadius: 6 },
  cardTitle: { fontSize: 15, fontWeight: '800' },
  cardSub: { fontSize: 12, marginTop: 2 },
  statsRow: { flexDirection: 'row', gap: 8 },
  statBox: { flex: 1, borderRadius: RADII.md, padding: 10, alignItems: 'center' },
  statVal: { fontSize: 18, fontWeight: '900' },
  statLabel: { fontSize: 11, fontWeight: '600', marginTop: 2 },
  metaLine: { fontSize: 12, fontWeight: '600' },
  errorHint: { fontSize: 12, fontWeight: '700' },
  actionRow: { flexDirection: 'row', gap: 8 },
  tabRow: { flexDirection: 'row', gap: 8 },
  tabPill: {
    flex: 1,
    minHeight: MIN_TOUCH_SIZE - 6,
    borderRadius: RADII.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  tabLabel: { fontSize: 12, fontWeight: '800', textAlign: 'center' },
  emptyCard: {
    borderRadius: RADII.lg,
    padding: 24,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { fontSize: 15, fontWeight: '800', textAlign: 'center' },
  emptySub: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
  itemCard: { borderRadius: RADII.md, padding: 14, gap: 6 },
  itemTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  opRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  seqBadge: {
    fontSize: 11,
    fontWeight: '800',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  opLabel: { fontSize: 12, fontWeight: '700' },
  statusChip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 99 },
  statusChipText: { fontSize: 11, fontWeight: '800' },
  itemTitle: { fontSize: 14, fontWeight: '800', marginTop: 2 },
  itemSummary: { fontSize: 13, fontWeight: '600' },
  itemMeta: { fontSize: 11 },
  itemErrBox: { borderRadius: RADII.md, padding: 8, marginTop: 4 },
  itemErrText: { fontSize: 12, fontWeight: '600', lineHeight: 17 },
  itemActions: { flexDirection: 'row', gap: 8, marginTop: 8 },
  textDangerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
  },
  textDangerLabel: { fontSize: 12, fontWeight: '700' },
});

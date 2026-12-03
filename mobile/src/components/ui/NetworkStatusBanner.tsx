import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { useOfflineSync } from '../../context/OfflineSyncContext';

/**
 * Banner global status jaringan, antrean FIFO `sync_outbox`, & konflik opname (Issue #20).
 * Dapat diketuk kapan saja untuk membuka layar `/sync-queue`.
 */
export const NetworkStatusBanner: React.FC = () => {
  const { colors } = useAppTheme();
  const router = useRouter();
  const {
    isOffline,
    isSyncing,
    isCatalogSyncing,
    pendingCount,
    conflictCount,
    failedCount,
  } = useOfflineSync();

  const handleOpenSyncQueue = () => {
    router.push('/sync-queue' as any);
  };

  // Prioritas 1: Konflik stok opname (selalu tampil meski sedang online!)
  if (conflictCount > 0) {
    return (
      <Pressable
        onPress={handleOpenSyncQueue}
        style={[styles.banner, { backgroundColor: colors.danger }]}
      >
        <Ionicons name="warning" size={16} color="#ffffff" />
        <Text style={styles.text} numberOfLines={2}>
          {conflictCount} konflik stok opname perlu diselesaikan — Ketuk untuk tinjau
        </Text>
        <Ionicons name="chevron-forward" size={16} color="#ffffff" />
      </Pressable>
    );
  }

  // Prioritas 2: Mode Offline (blank-spot sinyal)
  if (isOffline) {
    const queueSuffix =
      pendingCount > 0 ? ` • ${pendingCount} antrean menunggu` : ' • Cermin lokal aktif';
    return (
      <Pressable
        onPress={handleOpenSyncQueue}
        style={[styles.banner, { backgroundColor: colors.danger }]}
      >
        <Ionicons name="cloud-offline-outline" size={16} color="#ffffff" />
        <Text style={styles.text} numberOfLines={2}>
          Mode Offline{queueSuffix}
        </Text>
        <Ionicons name="chevron-forward" size={16} color="#ffffff" />
      </Pressable>
    );
  }

  // Prioritas 3: Sedang menyinkronkan antrean / delta katalog
  if (isSyncing || (isCatalogSyncing && pendingCount > 0)) {
    return (
      <Pressable
        onPress={handleOpenSyncQueue}
        style={[styles.banner, { backgroundColor: colors.info }]}
      >
        <ActivityIndicator size="small" color="#ffffff" />
        <Text style={styles.text} numberOfLines={1}>
          Menyinkronkan {pendingCount > 0 ? `${pendingCount} antrean & ` : ''}katalog...
        </Text>
      </Pressable>
    );
  }

  // Prioritas 4: Online namun masih ada antrean pending / failed
  if (pendingCount > 0 || failedCount > 0) {
    const parts: string[] = [];
    if (pendingCount > 0) parts.push(`${pendingCount} menunggu`);
    if (failedCount > 0) parts.push(`${failedCount} gagal`);
    return (
      <Pressable
        onPress={handleOpenSyncQueue}
        style={[styles.banner, { backgroundColor: colors.warning }]}
      >
        <Ionicons name="sync-circle-outline" size={16} color="#ffffff" />
        <Text style={styles.text} numberOfLines={1}>
          Antrean offline: {parts.join(', ')} — Ketuk untuk sinkronisasi
        </Text>
        <Ionicons name="chevron-forward" size={16} color="#ffffff" />
      </Pressable>
    );
  }

  return null;
};

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  text: {
    flexShrink: 1,
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '800',
    textAlign: 'center',
  },
});

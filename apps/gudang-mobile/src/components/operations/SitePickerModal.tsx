import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useActiveSite } from '../../context/ActiveSiteContext';
import { useAppTheme } from '../../context/ThemeContext';
import { getSiteTypeLabel } from '../../utils/siteStock';
import { triggerFieldFeedback } from '../../utils/feedback';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';

export const SitePickerModal: React.FC = () => {
  const {
    sites,
    activeSiteId,
    loadingSites,
    pickerVisible,
    pickerRequired,
    closeSitePicker,
    selectActiveSite,
    refreshSites,
  } = useActiveSite();
  const { colors } = useAppTheme();

  return (
    <Modal
      visible={pickerVisible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={closeSitePicker}
    >
      <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
        <View
          style={[
            styles.header,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.border,
              borderBottomWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.flex}>
            <Text style={[styles.headerTitle, { color: colors.text }]}>
              Pilih Lokasi Gudang Tugas
            </Text>
            <Text style={[styles.headerSub, { color: colors.textSecondary }]}>
              {pickerRequired
                ? 'Pilih lokasi Anda bertugas agar stok dan mutasi tercatat akurat.'
                : 'Semua mutasi masuk, keluar, opname & stok lokal mengikuti lokasi aktif.'}
            </Text>
          </View>
          {!pickerRequired ? (
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                closeSitePicker();
              }}
              style={[
                styles.closeBtn,
                { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
              ]}
            >
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.topActionRow}>
            <Text style={[styles.sectionLabel, { color: colors.textMuted }]}>
              LOKASI PENYIMPANAN AKTIF ({sites.length})
            </Text>
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                void refreshSites();
              }}
              style={[
                styles.refreshChip,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              {loadingSites ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Ionicons name="refresh" size={14} color={colors.primary} />
              )}
              <Text style={[styles.refreshChipText, { color: colors.primary }]}>Muat Ulang</Text>
            </Pressable>
          </View>

          {loadingSites && sites.length === 0 ? (
            <View style={styles.emptyBox}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                Memuat daftar gudang & toko...
              </Text>
            </View>
          ) : sites.length === 0 ? (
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
              <Ionicons name="location-outline" size={32} color={colors.textMuted} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Daftar Lokasi Belum Tersedia
              </Text>
              <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                Pastikan perangkat terhubung ke server lalu tekan Muat Ulang.
              </Text>
            </View>
          ) : (
            sites.map((site) => {
              const isSelected = site.id === activeSiteId;
              const isStore = site.site_type === 'MAIN_STORE';
              return (
                <Pressable
                  key={site.id}
                  onPress={() => {
                    triggerFieldFeedback('success');
                    selectActiveSite(site.id);
                  }}
                  style={[
                    styles.siteCard,
                    {
                      backgroundColor: isSelected ? colors.primarySoft : colors.surface,
                      borderColor: isSelected ? colors.primary : colors.borderStrong,
                      borderWidth: isSelected ? 2 : colors.borderWidth,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.iconCircle,
                      {
                        backgroundColor: isSelected
                          ? colors.primary
                          : isStore
                            ? colors.infoSoft
                            : colors.surfaceAlt,
                      },
                    ]}
                  >
                    <Ionicons
                      name={isStore ? 'storefront-outline' : 'cube-outline'}
                      size={22}
                      color={
                        isSelected
                          ? colors.primaryText
                          : isStore
                            ? colors.info
                            : colors.primary
                      }
                    />
                  </View>

                  <View style={styles.flex}>
                    <View style={styles.titleRow}>
                      <Text style={[styles.siteName, { color: colors.text }]} numberOfLines={1}>
                        {site.name}
                      </Text>
                      {site.is_default ? (
                        <View
                          style={[
                            styles.badge,
                            {
                              backgroundColor: colors.surfaceAlt,
                              borderColor: colors.border,
                            },
                          ]}
                        >
                          <Text style={[styles.badgeText, { color: colors.textSecondary }]}>
                            Default
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={[styles.siteMeta, { color: colors.textSecondary }]}>
                      {site.code} • {getSiteTypeLabel(site.site_type)}
                    </Text>
                    {site.address ? (
                      <Text
                        style={[styles.siteAddress, { color: colors.textMuted }]}
                        numberOfLines={2}
                      >
                        {site.address}
                      </Text>
                    ) : null}
                  </View>

                  {isSelected ? (
                    <Ionicons name="checkmark-circle" size={24} color={colors.primary} />
                  ) : (
                    <Ionicons name="chevron-forward" size={20} color={colors.textMuted} />
                  )}
                </Pressable>
              );
            })
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '800',
  },
  headerSub: {
    fontSize: 12,
    marginTop: 3,
    lineHeight: 17,
  },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    padding: 16,
    gap: 10,
    paddingBottom: 32,
  },
  topActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  refreshChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.pill,
  },
  refreshChipText: {
    fontSize: 12,
    fontWeight: '700',
  },
  siteCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: RADII.lg,
    minHeight: 72,
  },
  iconCircle: {
    width: 44,
    height: 44,
    borderRadius: RADII.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  siteName: {
    fontSize: 15,
    fontWeight: '800',
    flexShrink: 1,
  },
  badge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  siteMeta: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  siteAddress: {
    fontSize: 12,
    marginTop: 3,
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 40,
    gap: 10,
  },
  emptyCard: {
    alignItems: 'center',
    padding: 24,
    borderRadius: RADII.lg,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  emptyText: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
});

import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Tabs, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useAppUpdate } from '../../src/context/AppUpdateContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { isNetworkOfflineError, mobileApi } from '../../src/services/apiClient';
import { catalogRepository } from '../../src/offline/catalogRepository';
import { parseWarehouseDeepLink } from '../../src/utils/deepLink';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import {
  WarehouseBarcodeScanner,
  type ScannedCodeResult,
} from '../../src/components/scanner/WarehouseBarcodeScanner';
import type { BarcodeLookupPayload } from '../../src/types';

export default function TabsLayout() {
  const router = useRouter();
  const { colors } = useAppTheme();
  const { availableUpdate } = useAppUpdate();
  const { activeSiteId } = useActiveSite();
  const { isOffline, mirrorStats } = useOfflineSync();

  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanLookupLoading, setScanLookupLoading] = useState(false);

  const { data: pendingPickups } = useQuery({
    queryKey: ['pickup-tickets-pending-count', activeSiteId || 'all'],
    queryFn: () =>
      mobileApi.getPickupTickets({
        status: 'PENDING_PICKUP,PARTIAL_PICKUP',
        siteId: activeSiteId || undefined,
        limit: 1,
      }),
    refetchInterval: 45_000,
  });
  const pendingPickupCount = pendingPickups?.total ?? 0;

  const { data: pendingCoupons } = useQuery({
    queryKey: ['reservation-coupons-pending-count', activeSiteId || 'all'],
    queryFn: () =>
      mobileApi.getReservationCoupons({
        status: 'PENDING_PICKUP',
        siteId: activeSiteId || undefined,
        limit: 1,
      }),
    refetchInterval: 45_000,
  });
  const pendingCouponCount = pendingCoupons?.total ?? 0;
  const totalQueueCount = pendingPickupCount + pendingCouponCount;

  const handleGlobalScan = useCallback(
    async (result: ScannedCodeResult) => {
      setScannerOpen(false);
      const trimmed = result.data.trim();
      if (!trimmed) return;

      // 1. Deep link / tiket PKP, KPT, TTP, lokasi rak QR
      const parsedLink = parseWarehouseDeepLink(trimmed);
      if (parsedLink) {
        await triggerFieldFeedback('success');
        router.push(parsedLink.route as any);
        return;
      }

      // 2. Lookup barcode kemasan (server API + fallback cermin lokal SQLite)
      setScanLookupLoading(true);
      try {
        let res: BarcodeLookupPayload | null = null;
        if (isOffline) {
          res = await catalogRepository.lookupBarcodeLocal(trimmed);
          if (!res) {
            throw new Error(
              `Barcode "${trimmed}" tidak ditemukan di cermin lokal (${mirrorStats.variantCount} varian).`
            );
          }
        } else {
          try {
            res = await mobileApi.getProductByBarcode(trimmed);
          } catch (netErr: any) {
            if (isNetworkOfflineError(netErr)) {
              res = await catalogRepository.lookupBarcodeLocal(trimmed);
              if (!res) {
                throw new Error(
                  `Server tidak terjangkau & barcode "${trimmed}" tidak ada di cermin lokal.`
                );
              }
            } else {
              throw netErr;
            }
          }
        }

        await triggerFieldFeedback('success');
        if (!res.is_ambiguous && res.matched_variant_id) {
          router.push(`/v/${encodeURIComponent(res.matched_variant_id)}` as any);
          return;
        }
        // Ambiguous -> arahkan ke Katalog dengan info varian
        router.push('/(tabs)/scan' as any);
      } catch (err: any) {
        // 3. Fallback: coba cocokkan kode lokasi rak mentah
        if (!isOffline && err?.status === 404 && /^[A-Za-z0-9][A-Za-z0-9_-]{1,59}$/.test(trimmed)) {
          try {
            const loc = await mobileApi.getWarehouseLocationById(trimmed.toUpperCase());
            if (loc?.id) {
              await triggerFieldFeedback('success');
              router.push(`/locations/${encodeURIComponent(loc.code)}` as any);
              return;
            }
          } catch {
            // lanjut ke alert tidak ditemukan
          }
        }
        await triggerFieldFeedback('error');
        Alert.alert(
          'Kode Tidak Dikenali',
          err?.message || `Barcode atau kode "${trimmed}" tidak ditemukan.`
        );
      } finally {
        setScanLookupLoading(false);
      }
    },
    [router, isOffline, mirrorStats.variantCount]
  );

  return (
    <View style={styles.root}>
      <Tabs
        screenOptions={{
          headerStyle: {
            backgroundColor: colors.surface,
          },
          headerTitleStyle: {
            color: colors.text,
            fontWeight: '800',
            fontSize: 17,
          },
          headerShadowVisible: false,
        }}
        tabBar={({ state, navigation }) => {
          const activeRouteName = state?.routes?.[state.index]?.name;

          const TAB_PATHS: Record<string, string> = {
            index: '/(tabs)',
            scan: '/(tabs)/scan',
            queue: '/(tabs)/queue',
            settings: '/(tabs)/settings',
          };

          const goTab = (routeName: string) => {
            triggerFieldFeedback('tap');
            if (typeof navigation?.navigate === 'function') {
              navigation.navigate(routeName);
              return;
            }
            router.navigate((TAB_PATHS[routeName] || `/(tabs)/${routeName}`) as any);
          };

          const renderTab = (
            routeName: string,
            label: string,
            icon: keyof typeof Ionicons.glyphMap,
            activeIcon: keyof typeof Ionicons.glyphMap,
            badge?: string | number,
            badgeColor?: string
          ) => {
            const isActive =
              activeRouteName === routeName ||
              (routeName === 'queue' &&
                (activeRouteName === 'pickups' || activeRouteName === 'reservations'));
            const tint = isActive ? colors.tabBarActive : colors.tabBarInactive;

            return (
              <Pressable
                key={routeName}
                onPress={() => goTab(routeName)}
                style={styles.tabItem}
                accessibilityRole="tab"
                accessibilityState={{ selected: isActive }}
              >
                <View style={styles.iconWrap}>
                  <Ionicons name={isActive ? activeIcon : icon} size={22} color={tint} />
                  {badge !== undefined ? (
                    <View
                      style={[
                        styles.badge,
                        { backgroundColor: badgeColor || colors.warning },
                      ]}
                    >
                      <Text style={styles.badgeText}>{badge}</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={[styles.tabLabel, { color: tint }]} numberOfLines={1}>
                  {label}
                </Text>
              </Pressable>
            );
          };

          return (
            <View
              style={[
                styles.tabBar,
                {
                  backgroundColor: colors.tabBarBg,
                  borderTopColor: colors.border,
                  borderTopWidth: colors.borderWidth,
                },
              ]}
            >
              {renderTab('index', 'Beranda', 'grid-outline', 'grid')}
              {renderTab('scan', 'Katalog', 'search-outline', 'search')}

              <View style={styles.centerSlot}>
                <Pressable
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setScannerOpen(true);
                  }}
                  style={({ pressed }) => [
                    styles.scanFab,
                    {
                      backgroundColor: colors.primary,
                      borderColor: colors.tabBarBg,
                      opacity: pressed ? 0.9 : 1,
                      transform: [{ scale: pressed ? 0.95 : 1 }],
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Scan QR atau Barcode"
                >
                  <Ionicons name="scan-outline" size={28} color={colors.primaryText} />
                </Pressable>
                <Text style={[styles.centerLabel, { color: colors.primary }]}>Scan QR</Text>
              </View>

              {renderTab(
                'queue',
                'Antrean',
                'receipt-outline',
                'receipt',
                totalQueueCount > 0 ? (totalQueueCount > 99 ? '99+' : totalQueueCount) : undefined,
                pendingPickupCount > 0 ? colors.warning : colors.primary
              )}
              {renderTab(
                'settings',
                'Pengaturan',
                'settings-outline',
                'settings',
                availableUpdate ? '!' : undefined,
                availableUpdate?.isForceUpdate ? colors.danger : colors.primary
              )}
            </View>
          );
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Beranda',
            headerTitle: 'UD Sahabat Gudang',
          }}
        />
        <Tabs.Screen
          name="scan"
          options={{
            title: 'Katalog',
            headerTitle: 'Katalog & Cari Material',
          }}
        />
        <Tabs.Screen
          name="queue"
          options={{
            title: 'Antrean',
            headerTitle: 'Antrean Gudang',
          }}
        />
        <Tabs.Screen
          name="settings"
          options={{
            title: 'Pengaturan',
            headerTitle: 'Keamanan & Ergonomi',
          }}
        />
        {/* Route lama tetap aktif agar deep link tidak putus, namun disembunyikan dari tab bar */}
        <Tabs.Screen
          name="pickups"
          options={{
            href: null,
            headerTitle: 'Antrean Tiket Ambil Kasir',
          }}
        />
        <Tabs.Screen
          name="reservations"
          options={{
            href: null,
            headerTitle: 'Titipan & Kupon KPT',
          }}
        />
      </Tabs>

      {/* Global Fullscreen QR / Barcode Scanner Modal */}
      <WarehouseBarcodeScanner
        visible={scannerOpen}
        title="Scan QR / Barcode Otomatis"
        subtitle="Arahkan ke kode PKP, KPT, TTP, barcode kemasan, atau kode rak gudang"
        onClose={() => setScannerOpen(false)}
        onScanned={(res) => {
          void handleGlobalScan(res);
        }}
      />

      {scanLookupLoading ? (
        <View style={styles.lookupOverlay}>
          <View style={[styles.lookupCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={[styles.lookupText, { color: colors.text }]}>
              Mencocokkan kode scan...
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
    height: 68,
    paddingBottom: 8,
    paddingHorizontal: 4,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingVertical: 4,
  },
  iconWrap: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: -6,
    right: -12,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '800',
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  centerSlot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-end',
    marginTop: -24,
  },
  scanFab: {
    width: 58,
    height: 58,
    borderRadius: 29,
    borderWidth: 4,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 8,
  },
  centerLabel: {
    fontSize: 11,
    fontWeight: '800',
    marginTop: 2,
  },
  lookupOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lookupCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  lookupText: {
    fontSize: 13,
    fontWeight: '700',
  },
});

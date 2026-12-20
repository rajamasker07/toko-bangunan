import React, { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { ThemeProvider, useAppTheme } from '../src/context/ThemeContext';
import { AuthProvider, useAuth } from '../src/context/AuthContext';
import { FeatureFlagProvider } from '../src/context/FeatureFlagContext';
import { ActiveSiteProvider } from '../src/context/ActiveSiteContext';
import { OfflineSyncProvider } from '../src/context/OfflineSyncContext';
import { AppUpdateProvider } from '../src/context/AppUpdateContext';
import { getServerOrigin } from '../src/services/apiClient';
import { LockScreen } from '../src/components/LockScreen';
import { SitePickerModal } from '../src/components/operations/SitePickerModal';
import { AppUpdateModal } from '../src/components/update/AppUpdateModal';
import { NetworkStatusBanner } from '../src/components/ui/NetworkStatusBanner';
import { FieldButton } from '../src/components/ui/FieldButton';
import {
  configureForegroundNotificationHandler,
  subscribeNotificationTaps,
} from '../src/utils/pushNotifications';

configureForegroundNotificationHandler();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
      gcTime: 24 * 60 * 60 * 1000,
      networkMode: 'offlineFirst',
    },
    mutations: {
      networkMode: 'offlineFirst',
    },
  },
});

const RootNavigator: React.FC = () => {
  const { colors } = useAppTheme();
  const { isAuthenticated, isHydrating, hydrationError, retryHydration, logout, isLocked } =
    useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (isHydrating) return;
    const inAuthGroup = segments[0] === '(auth)';

    if (!isAuthenticated && !inAuthGroup) {
      router.replace('/(auth)/login');
    } else if (isAuthenticated && inAuthGroup) {
      router.replace('/(tabs)');
    }
  }, [isAuthenticated, isHydrating, segments, router]);

  useEffect(() => {
    if (!isAuthenticated) return;
    return subscribeNotificationTaps((route) => {
      router.push(route as any);
    });
  }, [isAuthenticated, router]);

  if (isHydrating) {
    return (
      <SafeAreaView style={[styles.centerScreen, { backgroundColor: colors.bg }]}>
        <StatusBar style={colors.isDark ? 'light' : 'dark'} />
        <View style={[styles.brandBadge, { backgroundColor: colors.primary }]}>
          <Ionicons name="construct" size={34} color={colors.primaryText} />
        </View>
        <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 20 }} />
        <Text style={[styles.loadingTitle, { color: colors.text }]}>UD Sahabat Gudang</Text>
        <Text style={[styles.loadingSub, { color: colors.textMuted }]}>
          Memverifikasi sesi perangkat...
        </Text>
      </SafeAreaView>
    );
  }

  if (!isAuthenticated && hydrationError) {
    return (
      <SafeAreaView style={[styles.centerScreen, { backgroundColor: colors.bg }]}>
        <StatusBar style={colors.isDark ? 'light' : 'dark'} />
        <View
          style={[
            styles.errorCard,
            {
              backgroundColor: colors.surface,
              borderColor: colors.borderStrong,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={[styles.warnCircle, { backgroundColor: colors.warningSoft }]}>
            <Ionicons name="wifi-outline" size={30} color={colors.warning} />
          </View>
          <Text style={[styles.errorTitle, { color: colors.text }]}>
            Koneksi ke Server Terputus
          </Text>
          <Text style={[styles.errorDesc, { color: colors.textSecondary }]}>
            {hydrationError}
            {'\n'}Target: {getServerOrigin()}
          </Text>
          <View style={styles.errorActions}>
            <FieldButton label="Coba Lagi" onPress={retryHydration} />
            <FieldButton
              label="Kembali ke Login"
              variant="outline"
              onPress={() => logout()}
            />
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <View style={[styles.flex, { backgroundColor: colors.bg }]}>
      <StatusBar style={colors.isDark ? 'light' : 'dark'} />
      <NetworkStatusBanner />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.bg },
        }}
      >
        <Stack.Screen name="(auth)" />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen
          name="v/[id]"
          options={{
            headerShown: true,
            title: 'Detail Varian',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="r/[code]"
          options={{
            headerShown: true,
            title: 'Tiket Titipan',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="kpt/[code]"
          options={{
            headerShown: true,
            title: 'Kupon Titipan Gudang (KPT)',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="p/[code]"
          options={{
            headerShown: true,
            title: 'Tiket Ambil Kasir (PKP)',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="movements"
          options={{
            headerShown: true,
            title: 'Riwayat Audit Mutasi',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="receiving/index"
          options={{
            headerShown: true,
            title: 'Penerimaan Truk (Goods Receipt)',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="receiving/create"
          options={{
            headerShown: true,
            title: 'Terima Truk / Nota Baru',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="receiving/[id]"
          options={{
            headerShown: true,
            title: 'Bongkar & Verifikasi Truk',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="opname/index"
          options={{
            headerShown: true,
            title: 'Stock Opname Terstruktur',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="opname/create"
          options={{
            headerShown: true,
            title: 'Buat Sesi Cycle Count',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="opname/[id]"
          options={{
            headerShown: true,
            title: 'Sesi Stock Opname',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="locations/index"
          options={{
            headerShown: true,
            title: 'Lokasi Rak / Zona Gudang',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="locations/[id]"
          options={{
            headerShown: true,
            title: 'Detail Lokasi Rak / Zona',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="notifications"
          options={{
            headerShown: true,
            title: 'Notifikasi & Alert Gudang',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="sync-queue"
          options={{
            headerShown: true,
            title: 'Antrean Sync & Resolusi Konflik',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="outbound/index"
          options={{
            headerShown: true,
            title: 'Barang Keluar (Outbound)',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="outbound/create"
          options={{
            headerShown: true,
            title: 'Catat Barang Keluar Baru',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="outbound/[id]"
          options={{
            headerShown: true,
            title: 'Detail Barang Keluar',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="restock/index"
          options={{
            headerShown: true,
            title: 'Stok Kosong & Order Supplier',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="transfers/index"
          options={{
            headerShown: true,
            title: 'Transfer Stok Antar-Lokasi',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
        <Stack.Screen
          name="transfers/create"
          options={{
            headerShown: true,
            title: 'Kirim Transfer Stok',
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.text,
          }}
        />
      </Stack>

      {isAuthenticated && !isLocked ? <SitePickerModal /> : null}
      {isAuthenticated && isLocked ? <LockScreen /> : null}
    </View>
  );
};

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <AuthProvider>
            <FeatureFlagProvider>
              <ActiveSiteProvider>
                <OfflineSyncProvider>
                  <AppUpdateProvider>
                    <RootNavigator />
                    <AppUpdateModal />
                  </AppUpdateProvider>
                </OfflineSyncProvider>
              </ActiveSiteProvider>
            </FeatureFlagProvider>
          </AuthProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  centerScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  brandBadge: {
    width: 72,
    height: 72,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingTitle: {
    fontSize: 18,
    fontWeight: '800',
    marginTop: 14,
  },
  loadingSub: {
    fontSize: 13,
    marginTop: 4,
  },
  errorCard: {
    width: '100%',
    maxWidth: 380,
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    gap: 12,
  },
  warnCircle: {
    width: 56,
    height: 56,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorTitle: {
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
  },
  errorDesc: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  errorActions: {
    width: '100%',
    gap: 10,
    marginTop: 6,
  },
});

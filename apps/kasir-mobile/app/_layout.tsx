import React, { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Slot, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useKeepAwake } from 'expo-keep-awake';
import { AuthProvider, useAuth } from '../src/context/AuthContext';
import { FeatureFlagProvider } from '../src/context/FeatureFlagContext';
import { PrinterProvider } from '../src/context/PrinterContext';
import { resolveDefaultWorkspaceRoute } from '../src/utils/workspaceRoute';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1,
    },
  },
});

function AuthGateLayout() {
  useKeepAwake('kasir-tablet-workspace');
  const { isAuthenticated, isBootstrapping, user, permissions } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (isBootstrapping) return;
    const inAuthGroup = segments[0] === '(auth)';

    if (!isAuthenticated && !inAuthGroup) {
      router.replace('/(auth)/login');
    } else if (isAuthenticated && inAuthGroup) {
      router.replace(resolveDefaultWorkspaceRoute(user?.role, permissions));
    }
  }, [isAuthenticated, isBootstrapping, segments, router, user?.role, permissions]);

  if (isBootstrapping) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: '#f8fafc',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ActivityIndicator size="large" color="#d97706" />
      </View>
    );
  }

  return <Slot />;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <FeatureFlagProvider>
            <PrinterProvider>
              <StatusBar style="dark" />
              <AuthGateLayout />
            </PrinterProvider>
          </FeatureFlagProvider>
        </AuthProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

import React from 'react';
import { Tabs } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useAppUpdate } from '../../src/context/AppUpdateContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { mobileApi } from '../../src/services/apiClient';

export default function TabsLayout() {
  const { colors } = useAppTheme();
  const { availableUpdate } = useAppUpdate();
  const { activeSiteId } = useActiveSite();

  const { data: pendingPickups } = useQuery({
    queryKey: ['pickup-tickets-pending-count', activeSiteId || 'all'],
    queryFn: () =>
      mobileApi.getPickupTickets({
        status: 'PENDING_PICKUP',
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

  return (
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
        tabBarActiveTintColor: colors.tabBarActive,
        tabBarInactiveTintColor: colors.tabBarInactive,
        tabBarStyle: {
          backgroundColor: colors.tabBarBg,
          borderTopColor: colors.border,
          borderTopWidth: colors.borderWidth,
          height: 64,
          paddingBottom: 8,
          paddingTop: 6,
        },
        tabBarLabelStyle: {
          fontSize: 12,
          fontWeight: '700',
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Beranda',
          headerTitle: 'UD Sahabat Gudang',
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="grid-outline" size={size} color={typeof color === 'string' ? color : undefined} />
          ),
        }}
      />
      <Tabs.Screen
        name="scan"
        options={{
          title: 'Scan & Cari',
          headerTitle: 'Cari Material & Scan',
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="barcode-outline" size={size} color={typeof color === 'string' ? color : undefined} />
          ),
        }}
      />
      <Tabs.Screen
        name="pickups"
        options={{
          title: 'Ambil Kasir',
          headerTitle: 'Antrean Tiket Ambil Kasir',
          tabBarBadge: pendingPickupCount > 0 ? (pendingPickupCount > 99 ? '99+' : pendingPickupCount) : undefined,
          tabBarBadgeStyle:
            pendingPickupCount > 0
              ? {
                  backgroundColor: colors.warning,
                  color: '#ffffff',
                  fontSize: 11,
                  fontWeight: '800',
                }
              : undefined,
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="receipt-outline" size={size} color={typeof color === 'string' ? color : undefined} />
          ),
        }}
      />
      <Tabs.Screen
        name="reservations"
        options={{
          title: 'Titipan',
          headerTitle: 'Titipan & Kupon KPT',
          tabBarBadge:
            pendingCouponCount > 0 ? (pendingCouponCount > 99 ? '99+' : pendingCouponCount) : undefined,
          tabBarBadgeStyle:
            pendingCouponCount > 0
              ? {
                  backgroundColor: colors.primary,
                  color: colors.primaryText,
                  fontSize: 11,
                  fontWeight: '800',
                }
              : undefined,
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="bag-handle-outline" size={size} color={typeof color === 'string' ? color : undefined} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Pengaturan',
          headerTitle: 'Keamanan & Ergonomi',
          tabBarBadge: availableUpdate ? '!' : undefined,
          tabBarBadgeStyle: availableUpdate
            ? {
                backgroundColor: availableUpdate.isForceUpdate ? colors.danger : colors.primary,
                color: '#ffffff',
                fontSize: 11,
                fontWeight: '800',
              }
            : undefined,
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="settings-outline" size={size} color={typeof color === 'string' ? color : undefined} />
          ),
        }}
      />
    </Tabs>
  );
}

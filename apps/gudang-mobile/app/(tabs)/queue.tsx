import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { mobileApi } from '../../src/services/apiClient';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { RADII } from '../../src/theme/tokens';
import PickupTicketsQueueScreen from './pickups';
import ReservationsScreen from './reservations';

type QueueTab = 'pickups' | 'reservations';

/**
 * Tab Antrean gabungan (Ambil Kasir + Titipan) untuk memberi ruang
 * bagi tombol besar Scan QR di tengah bottom navigation bar.
 */
export default function CombinedQueueScreen() {
  const params = useLocalSearchParams<{ section?: string }>();
  const { colors } = useAppTheme();
  const { activeSiteId } = useActiveSite();
  const [activeTab, setActiveTab] = useState<QueueTab>('pickups');

  useEffect(() => {
    if (params.section === 'reservations' || params.section === 'pickups') {
      setActiveTab(params.section);
    }
  }, [params.section]);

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
  const pickupCount = pendingPickups?.total ?? 0;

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
  const couponCount = pendingCoupons?.total ?? 0;

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <View
        style={[
          styles.switcherWrap,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
            borderBottomWidth: colors.borderWidth,
          },
        ]}
      >
        <View
          style={[
            styles.segmented,
            {
              backgroundColor: colors.surfaceAlt,
              borderColor: colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setActiveTab('pickups');
            }}
            style={[
              styles.segBtn,
              activeTab === 'pickups' ? { backgroundColor: colors.primary } : null,
            ]}
          >
            <Text
              style={[
                styles.segText,
                { color: activeTab === 'pickups' ? colors.primaryText : colors.textSecondary },
              ]}
              numberOfLines={1}
            >
              Ambil Kasir{pickupCount > 0 ? ` (${pickupCount})` : ''}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setActiveTab('reservations');
            }}
            style={[
              styles.segBtn,
              activeTab === 'reservations' ? { backgroundColor: colors.primary } : null,
            ]}
          >
            <Text
              style={[
                styles.segText,
                {
                  color: activeTab === 'reservations' ? colors.primaryText : colors.textSecondary,
                },
              ]}
              numberOfLines={1}
            >
              Titipan{couponCount > 0 ? ` (${couponCount})` : ''}
            </Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.content}>
        {activeTab === 'pickups' ? <PickupTicketsQueueScreen /> : <ReservationsScreen />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  switcherWrap: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
  },
  segmented: {
    flexDirection: 'row',
    borderRadius: RADII.lg,
    padding: 4,
    gap: 4,
  },
  segBtn: {
    flex: 1,
    minHeight: 38,
    borderRadius: RADII.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  segText: {
    fontSize: 13,
    fontWeight: '800',
  },
  content: { flex: 1 },
});

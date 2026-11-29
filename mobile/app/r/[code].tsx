import React from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { formatQty } from '../../src/utils/decimal';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { RADII } from '../../src/theme/tokens';

/**
 * Target Deep Link QR: `udsahabat://r/:code` (dan alias `bangunjaya://r/:code`).
 * Mengambil detail tiket titip barang langsung dari `GET /api/v1/reservations/by-code/:code` (Issue #11).
 */
export default function ReservationDeepLinkScreen() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const { colors } = useAppTheme();

  useWarehouseKeepAwake('reservation-detail-screen', true);

  const reservationCode = typeof code === 'string' ? code : '';

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['reservation-code', reservationCode],
    queryFn: () => mobileApi.getReservationByCode(reservationCode),
    enabled: Boolean(reservationCode),
  });

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.muted, { color: colors.textMuted, marginTop: 12 }]}>
          Memuat tiket titipan...
        </Text>
      </View>
    );
  }

  if (error || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <Text style={[styles.errorTitle, { color: colors.danger }]}>
          {(error as Error)?.message || 'Tiket reservasi tidak ditemukan.'}
        </Text>
        <FieldButton label="Muat Ulang" variant="secondary" compact onPress={() => refetch()} />
      </View>
    );
  }

  const items = Array.isArray(data.items) ? data.items : [];

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
    >
      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.surface,
            borderColor: data.is_overdue ? colors.dangerBorder : colors.border,
            borderWidth: colors.borderWidth,
          },
        ]}
      >
        <View style={styles.headerRow}>
          <Text style={[styles.code, { color: colors.primary }]}>{data.reservation_code}</Text>
          <View
            style={[
              styles.statusPill,
              {
                backgroundColor: data.is_overdue ? colors.dangerSoft : colors.primarySoft,
                borderColor: data.is_overdue ? colors.dangerBorder : colors.primaryBorder,
              },
            ]}
          >
            <Text
              style={[
                styles.statusText,
                { color: data.is_overdue ? colors.danger : colors.primary },
              ]}
            >
              {data.is_overdue ? `OVERDUE (${data.days_overdue}H)` : data.status}
            </Text>
          </View>
        </View>

        <Text style={[styles.customer, { color: colors.text }]}>{data.customer_name}</Text>
        <Text style={[styles.muted, { color: colors.textSecondary }]}>
          Batas Ambil: {new Date(data.pickup_deadline).toLocaleDateString('id-ID')}
          {data.customer_phone ? ` • ${data.customer_phone}` : ''}
        </Text>
      </View>

      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.surface,
            borderColor: colors.border,
            borderWidth: colors.borderWidth,
          },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: colors.text }]}>
          Daftar Barang Dititipkan ({items.length})
        </Text>
        {items.map((item) => (
          <View key={item.id} style={[styles.itemRow, { borderTopColor: colors.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.itemName, { color: colors.text }]}>
                {item.product_name} — {item.variant_name}
              </Text>
              <Text style={[styles.muted, { color: colors.textMuted }]}>
                Diambil: {formatQty(item.qty_picked_up_base)} / {formatQty(item.qty_reserved_base)}{' '}
                {item.base_unit_name || item.unit_name}
              </Text>
            </View>
            <Text style={[styles.remQty, { color: colors.primary }]}>
              Sisa {formatQty(item.remaining_base)}
            </Text>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
  },
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  code: { fontSize: 16, fontWeight: '900' },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  statusText: { fontSize: 11, fontWeight: '800' },
  customer: { fontSize: 18, fontWeight: '800' },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: 1,
    gap: 10,
  },
  itemName: { fontSize: 14, fontWeight: '700' },
  remQty: { fontSize: 14, fontWeight: '900' },
  muted: { fontSize: 12 },
  errorTitle: { fontSize: 15, fontWeight: '700', textAlign: 'center' },
});

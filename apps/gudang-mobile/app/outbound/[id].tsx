import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { mobileApi, resolveServerAssetUrl } from '../../src/services/apiClient';
import { formatQty } from '../../src/utils/decimal';
import { generateIdempotencyKey } from '../../src/utils/idempotency';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type { GoodsIssueType } from '../../src/types';

const TYPE_LABEL: Record<GoodsIssueType, string> = {
  SALE_MANUAL: 'Penjualan / Nota Manual',
  PROJECT_DELIVERY: 'Kirim Proyek / Borongan',
  INTERNAL_USE: 'Pemakaian Internal',
  SAMPLE_PROMO: 'Sampel / Promosi',
};

export default function GoodsIssueDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const issueId = String(id || '').trim();
  const { can } = useAuth();
  const { colors } = useAppTheme();
  const { isOffline } = useOfflineSync();
  const queryClient = useQueryClient();

  const [showVoidForm, setShowVoidForm] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voiding, setVoiding] = useState(false);

  const canVoid = can('stock:adjust');

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['goods-issue-detail', issueId],
    queryFn: () => mobileApi.getGoodsIssueById(issueId),
    enabled: Boolean(issueId),
  });

  const handleVoid = async () => {
    if (!data || voiding) return;
    const trimmed = voidReason.trim();
    if (trimmed.length < 3) {
      Alert.alert('Alasan Wajib', 'Masukkan alasan pembatalan minimal 3 karakter.');
      return;
    }
    setVoiding(true);
    try {
      const updated = await mobileApi.voidGoodsIssue(
        data.id,
        { void_reason: trimmed },
        generateIdempotencyKey('outbound-void')
      );
      queryClient.setQueryData(['goods-issue-detail', issueId], updated);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['goods-issues-list'] }),
        queryClient.invalidateQueries({ queryKey: ['goods-issues-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['catalog-products'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
      ]);
      setShowVoidForm(false);
      setVoidReason('');
      triggerFieldFeedback('success');
      Alert.alert('Dokumen Dibatalkan', `Stok dari ${updated.issue_code} telah dikembalikan.`);
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Membatalkan', err?.message || 'Tidak dapat membatalkan dokumen.');
    } finally {
      setVoiding(false);
    }
  };

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  if (error || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <Ionicons name="alert-circle-outline" size={40} color={colors.danger} />
        <Text style={{ color: colors.danger, fontWeight: '700', textAlign: 'center' }}>
          {(error as Error)?.message || 'Dokumen barang keluar tidak ditemukan.'}
        </Text>
      </View>
    );
  }

  const isVoided = data.status === 'VOIDED';
  const resolvedPhoto = resolveServerAssetUrl(data.photo_url);
  const resolvedSignature = resolveServerAssetUrl(data.signature_url);

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={isFetching && !isLoading} onRefresh={() => void refetch()} tintColor={colors.primary} />
      }
    >
      {/* Header Card */}
      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: isVoided ? colors.dangerBorder : colors.border, borderWidth: colors.borderWidth }]}>
        <View style={styles.topRow}>
          <Text style={[styles.code, { color: colors.text }]}>{data.issue_code}</Text>
          <View style={[styles.badge, { backgroundColor: isVoided ? colors.dangerSoft : colors.successSoft }]}>
            <Text style={{ fontSize: 11, fontWeight: '800', color: isVoided ? colors.danger : colors.success }}>
              {isVoided ? 'DIBATALKAN (VOID)' : 'SELESAI'}
            </Text>
          </View>
        </View>
        <Text style={[styles.subText, { color: colors.textSecondary }]}>
          Tujuan: {TYPE_LABEL[data.issue_type] || data.issue_type}
        </Text>
        <Text style={[styles.subText, { color: colors.textSecondary }]}>
          Dicatat oleh {data.issued_by_name} • {new Date(data.issued_at).toLocaleString('id-ID')}
        </Text>
        {data.recipient_name ? (
          <Text style={[styles.subText, { color: colors.text }]}>Penerima: {data.recipient_name}</Text>
        ) : null}
        {data.manual_invoice_no ? (
          <Text style={[styles.subText, { color: colors.text }]}>No. Nota Manual: {data.manual_invoice_no}</Text>
        ) : null}
        {data.vehicle_plate || data.driver_name ? (
          <Text style={[styles.subText, { color: colors.textSecondary }]}>
            Kendaraan: {[data.vehicle_plate, data.driver_name].filter(Boolean).join(' • ')}
          </Text>
        ) : null}
        {data.notes ? (
          <Text style={[styles.subText, { color: colors.textMuted }]}>Catatan: {data.notes}</Text>
        ) : null}

        {isVoided ? (
          <View style={[styles.voidInfo, { backgroundColor: colors.dangerSoft }]}>
            <Text style={{ fontSize: 12, fontWeight: '800', color: colors.danger }}>
              Dibatalkan oleh {data.voided_by_name} • Alasan: {data.void_reason}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Items */}
      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: colors.borderWidth }]}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>
          Rincian Barang ({data.item_count} Item)
        </Text>
        {data.items.map((it) => (
          <View key={it.id} style={[styles.itemRow, { borderBottomColor: colors.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.itemTitle, { color: colors.text }]}>
                {it.product_name} — {it.variant_name}
              </Text>
              <Text style={[styles.itemSub, { color: colors.textMuted }]}>
                SKU: {it.sku} • Stok: {formatQty(it.stock_before)} → {formatQty(it.stock_after)}
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ fontSize: 14, fontWeight: '900', color: colors.danger }}>
                -{formatQty(it.qty_input)} {it.unit_name}
              </Text>
              {it.conversion_factor !== 1 ? (
                <Text style={[styles.itemSub, { color: colors.textSecondary }]}>
                  ({formatQty(it.qty_base)} {it.base_unit_name || 'Unit'})
                </Text>
              ) : null}
            </View>
          </View>
        ))}
      </View>

      {/* POD Preview */}
      {resolvedPhoto || resolvedSignature ? (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: colors.borderWidth }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>Bukti Serah Terima (POD)</Text>
          {resolvedPhoto ? (
            <Image source={{ uri: resolvedPhoto }} style={styles.podImage} resizeMode="cover" />
          ) : null}
          {resolvedSignature ? (
            <Image source={{ uri: resolvedSignature }} style={[styles.podImage, { backgroundColor: '#fff' }]} resizeMode="contain" />
          ) : null}
        </View>
      ) : null}

      {/* Void Action */}
      {canVoid && !isVoided ? (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: colors.borderWidth }]}>
          {!showVoidForm ? (
            <FieldButton
              label="Batalkan (Void) & Kembalikan Stok"
              variant="danger"
              compact
              disabled={isOffline}
              onPress={() => setShowVoidForm(true)}
            />
          ) : (
            <View style={{ gap: 10 }}>
              <Text style={[styles.sectionTitle, { color: colors.danger }]}>
                Konfirmasi Pembatalan Dokumen
              </Text>
              <TextInput
                value={voidReason}
                onChangeText={setVoidReason}
                placeholder="Alasan pembatalan (min. 3 karakter)..."
                placeholderTextColor={colors.textMuted}
                style={[styles.input, { backgroundColor: colors.surfaceAlt, borderColor: colors.dangerBorder, borderWidth: colors.borderWidth, color: colors.text }]}
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <FieldButton
                    label="Ya, Batalkan"
                    variant="danger"
                    compact
                    loading={voiding}
                    onPress={() => void handleVoid()}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <FieldButton
                    label="Tutup"
                    variant="outline"
                    compact
                    onPress={() => setShowVoidForm(false)}
                  />
                </View>
              </View>
            </View>
          )}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, gap: 12, paddingBottom: 32 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
  card: { borderRadius: RADII.lg, padding: 14, gap: 8 },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  code: { fontSize: 17, fontWeight: '900' },
  badge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 99 },
  subText: { fontSize: 13 },
  voidInfo: { padding: 10, borderRadius: RADII.md, marginTop: 4 },
  sectionTitle: { fontSize: 14, fontWeight: '800' },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  itemTitle: { fontSize: 13, fontWeight: '800' },
  itemSub: { fontSize: 12, marginTop: 2 },
  podImage: { width: '100%', height: 200, borderRadius: RADII.md },
  input: {
    minHeight: MIN_TOUCH_SIZE - 4,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    fontSize: 14,
  },
});

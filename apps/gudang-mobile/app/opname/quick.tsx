import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { mobileApi } from '../../src/services/apiClient';
import { formatQty, roundQty, parseDecimal } from '../../src/utils/decimal';
import { triggerFieldFeedback } from '../../src/utils/feedback';

export default function QuickOpnameScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { colors } = useAppTheme();
  const { activeSite } = useActiveSite();
  const params = useLocalSearchParams<{ variantId?: string; siteId?: string }>();

  const targetSiteId = (typeof params.siteId === 'string' && params.siteId) || activeSite?.id || '';
  const [selectedVariantId, setSelectedVariantId] = useState<string>(
    typeof params.variantId === 'string' ? params.variantId : ''
  );
  const [search, setSearch] = useState('');
  const [onlyUnverified, setOnlyUnverified] = useState(true);
  const [qtyText, setQtyText] = useState('');
  const [locationNote, setLocationNote] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const { data: siteStocksData, isLoading } = useQuery({
    queryKey: ['quick-opname-site-stocks', targetSiteId, search],
    queryFn: () =>
      mobileApi.getSiteStocks(targetSiteId, {
        search: search.trim() || undefined,
        limit: 50,
      }),
    enabled: Boolean(targetSiteId),
  });

  const items = useMemo(() => {
    const raw = siteStocksData?.items || [];
    if (!onlyUnverified) return raw;
    return raw.filter((item) => !item.is_stock_verified);
  }, [siteStocksData?.items, onlyUnverified]);

  const selectedItem = useMemo(
    () => (siteStocksData?.items || []).find((i) => i.variant_id === selectedVariantId) || null,
    [siteStocksData?.items, selectedVariantId]
  );

  const handleSubmit = async () => {
    if (!selectedItem) {
      Alert.alert('Pilih Item', 'Pilih 1 varian barang terlebih dahulu.');
      return;
    }
    const countedQty = roundQty(parseDecimal(qtyText, NaN));
    if (!Number.isFinite(countedQty) || countedQty < 0) {
      Alert.alert('Qty Tidak Valid', 'Masukkan jumlah fisik yang valid (>= 0).');
      return;
    }

    setSubmitting(true);
    try {
      const res = await mobileApi.quickOpname({
        site_id: targetSiteId || null,
        variant_id: selectedItem.variant_id,
        counted_qty_base: countedQty,
        stock_at_count: selectedItem.current_stock,
        location_note: locationNote.trim() || null,
        notes: notes.trim() || null,
      });

      triggerFieldFeedback('success');
      await queryClient.invalidateQueries({ queryKey: ['quick-opname-site-stocks'] });
      await queryClient.invalidateQueries({ queryKey: ['opname-sessions'] });
      await queryClient.invalidateQueries({ queryKey: ['opname-summary'] });

      const message =
        res.commit_status === 'CONFLICT'
          ? 'Konflik rebase terdeteksi. Silakan hitung ulang item ini.'
          : res.requires_approval
            ? 'Selisih besar pada item terverifikasi. Menunggu persetujuan Admin/Owner.'
            : `Quick opname berhasil disimpan. Stok akhir: ${formatQty(res.rebased_new_stock ?? countedQty)}.`;

      Alert.alert('Quick Opname', message, [
        {
          text: 'Selesai',
          onPress: () => {
            setSelectedVariantId('');
            setQtyText('');
            setLocationNote('');
            setNotes('');
          },
        },
      ]);
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Menyimpan', err?.message || 'Tidak dapat menyimpan quick opname.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ScrollView style={[styles.container, { backgroundColor: colors.bg }]} contentContainerStyle={styles.content}>
      <View style={styles.headerRow}>
        <Pressable onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={20} color={colors.text} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: colors.text }]}>Quick Opname 1 Item</Text>
          <Text style={[styles.subtitle, { color: colors.textMuted }]}>
            Lokasi: {activeSite?.name || '-'}
          </Text>
        </View>
      </View>

      <TextInput
        value={search}
        onChangeText={setSearch}
        placeholder="Cari nama produk atau SKU..."
        placeholderTextColor={colors.textMuted}
        style={[
          styles.input,
          { backgroundColor: colors.surface, borderColor: colors.border, color: colors.text },
        ]}
      />

      <Pressable
        onPress={() => setOnlyUnverified((v) => !v)}
        style={[
          styles.filterChip,
          {
            backgroundColor: onlyUnverified ? colors.warningSoft : colors.surface,
            borderColor: onlyUnverified ? colors.warningBorder : colors.border,
          },
        ]}
      >
        <Text
          style={{
            color: onlyUnverified ? colors.warning : colors.text,
            fontWeight: '700',
            fontSize: 13,
          }}
        >
          {onlyUnverified ? '✓ Hanya Belum Opname' : 'Tampilkan Semua Item'}
        </Text>
      </Pressable>

      {isLoading ? (
        <ActivityIndicator color={colors.primary} style={{ marginVertical: 20 }} />
      ) : (
        <View style={{ gap: 8 }}>
          {items.slice(0, 20).map((item) => {
            const active = item.variant_id === selectedVariantId;
            return (
              <Pressable
                key={item.variant_id}
                onPress={() => {
                  setSelectedVariantId(item.variant_id);
                  setQtyText('');
                }}
                style={[
                  styles.itemCard,
                  {
                    backgroundColor: active ? colors.infoSoft : colors.surface,
                    borderColor: active ? colors.info : colors.border,
                  },
                ]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={[styles.itemName, { color: colors.text }]}>
                    {item.product_name || '-'} — {item.variant_name || '-'}
                  </Text>
                  <Text style={[styles.itemMeta, { color: colors.textMuted }]}>
                    SKU: {item.sku || '-'} • Sistem: {formatQty(item.current_stock)}{' '}
                    {item.base_unit || 'Unit'}
                  </Text>
                </View>
                <View
                  style={[
                    styles.badge,
                    {
                      backgroundColor: item.is_stock_verified
                        ? colors.successSoft
                        : colors.warningSoft,
                    },
                  ]}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: '800',
                      color: item.is_stock_verified ? colors.success : colors.warning,
                    }}
                  >
                    {item.is_stock_verified ? 'Terverifikasi' : 'Belum Opname'}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}

      {selectedItem ? (
        <View
          style={[
            styles.formCard,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <Text style={[styles.formTitle, { color: colors.text }]}>
            Hitung Fisik: {selectedItem.product_name} ({selectedItem.variant_name})
          </Text>
          <Text style={[styles.formHint, { color: selectedItem.is_stock_verified ? colors.textMuted : colors.warning }]}>
            {selectedItem.is_stock_verified
              ? 'Item sudah terverifikasi. Selisih besar akan menunggu persetujuan Admin/Owner.'
              : 'Opname pertama: hasil hitung langsung berlaku dan memverifikasi stok.'}
          </Text>

          <TextInput
            value={qtyText}
            onChangeText={setQtyText}
            keyboardType="decimal-pad"
            placeholder={`Jumlah fisik (${selectedItem.base_unit || 'Unit'})`}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              { backgroundColor: colors.bg, borderColor: colors.border, color: colors.text },
            ]}
          />
          <TextInput
            value={locationNote}
            onChangeText={setLocationNote}
            placeholder="Catatan lokasi rak (opsional)"
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              { backgroundColor: colors.bg, borderColor: colors.border, color: colors.text },
            ]}
          />
          <TextInput
            value={notes}
            onChangeText={setNotes}
            placeholder="Catatan tambahan (opsional)"
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              { backgroundColor: colors.bg, borderColor: colors.border, color: colors.text },
            ]}
          />

          <Pressable
            disabled={submitting}
            onPress={handleSubmit}
            style={[styles.submitBtn, { backgroundColor: colors.primary }]}
          >
            {submitting ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <Text style={styles.submitBtnText}>Simpan Quick Opname</Text>
            )}
          </Pressable>
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 12, paddingBottom: 40 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  backBtn: { padding: 6 },
  title: { fontSize: 20, fontWeight: '800' },
  subtitle: { fontSize: 13, marginTop: 2 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  filterChip: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  itemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  itemName: { fontSize: 14, fontWeight: '700' },
  itemMeta: { fontSize: 12, marginTop: 2 },
  badge: { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
  formCard: { borderWidth: 1, borderRadius: 12, padding: 14, gap: 10, marginTop: 6 },
  formTitle: { fontSize: 15, fontWeight: '800' },
  formHint: { fontSize: 12 },
  submitBtn: {
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitBtnText: { color: '#ffffff', fontWeight: '800', fontSize: 15 },
});

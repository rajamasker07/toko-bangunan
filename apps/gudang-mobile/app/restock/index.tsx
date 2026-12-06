import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../src/context/ThemeContext';
import { mobileApi } from '../../src/services/apiClient';
import type { StockAlertSeverity, SupplierRestockGroup } from '../../src/types';
import { formatQty } from '../../src/utils/decimal';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import {
  buildSupplierRestockOrderWaMessage,
  openWhatsApp,
  pickBestSalesPhone,
} from '../../src/utils/whatsapp';

const SEVERITY_OPTIONS: Array<{ id: 'ALL' | StockAlertSeverity; label: string }> = [
  { id: 'ALL', label: 'Semua' },
  { id: 'OUT_OF_STOCK', label: 'Habis Total' },
  { id: 'RESERVED_DEPLETED', label: 'Tertahan Titip' },
  { id: 'LOW_STOCK', label: 'Menipis' },
];

export default function RestockCenterScreen() {
  const { colors } = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ severity?: string }>();

  const initialSeverity: 'ALL' | StockAlertSeverity =
    params.severity === 'OUT_OF_STOCK' ||
    params.severity === 'RESERVED_DEPLETED' ||
    params.severity === 'LOW_STOCK'
      ? params.severity
      : 'ALL';

  const [severity, setSeverity] = useState<'ALL' | StockAlertSeverity>(initialSeverity);
  const [search, setSearch] = useState('');

  const { data, isLoading, isFetching, refetch, error } = useQuery({
    queryKey: ['mobile-stock-alerts', severity],
    queryFn: () => mobileApi.getStockAlerts({ severity, targetCoverDays: 14, limit: 500 }),
    staleTime: 30_000,
  });

  const filteredGroups = useMemo(() => {
    const groups = data?.supplier_groups ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => {
        const supplierMatch = g.supplier_name.toLowerCase().includes(q);
        const matchedItems = supplierMatch
          ? g.items
          : g.items.filter(
              (it) =>
                it.product_name.toLowerCase().includes(q) ||
                it.variant_name.toLowerCase().includes(q) ||
                (it.sku || '').toLowerCase().includes(q)
            );
        return { ...g, items: matchedItems, total_items: matchedItems.length };
      })
      .filter((g) => g.items.length > 0);
  }, [data, search]);

  const handleOrderWa = async (group: SupplierRestockGroup) => {
    triggerFieldFeedback('tap');
    const primarySales = group.active_sales[0] || null;
    const bestSalesPhone = primarySales ? pickBestSalesPhone(primarySales as any) : null;
    const phone = bestSalesPhone?.number || group.supplier_phone;

    if (!phone) {
      Alert.alert(
        'Nomor WhatsApp Belum Tersedia',
        `Supplier "${group.supplier_name}" belum memiliki nomor telepon/sales aktif. Lengkapi data di Master Supplier Web.`
      );
      return;
    }

    const msg = buildSupplierRestockOrderWaMessage({
      supplierName: group.supplier_name,
      salesName: primarySales?.name,
      items: group.items.map((it) => ({
        productName: it.product_name,
        variantName: it.variant_name,
        qty: it.suggested_reorder_qty,
        baseUnit: it.base_unit,
        sku: it.sku,
      })),
    });

    const opened = await openWhatsApp(phone, msg);
    if (!opened) {
      Alert.alert('Gagal Membuka WhatsApp', 'Pastikan aplikasi WhatsApp terpasang di perangkat ini.');
    }
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={isFetching && !isLoading}
          onRefresh={() => void refetch()}
          tintColor={colors.primary}
        />
      }
    >
      {/* Summary Strip */}
      {data ? (
        <View style={styles.summaryRow}>
          <View
            style={[
              styles.summaryTile,
              {
                backgroundColor: colors.dangerSoft,
                borderColor: colors.dangerBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.summaryVal, { color: colors.danger }]}>
              {data.summary.out_of_stock_count}
            </Text>
            <Text style={[styles.summaryLbl, { color: colors.danger }]}>Habis Total</Text>
          </View>
          <View
            style={[
              styles.summaryTile,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warningBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.summaryVal, { color: colors.warning }]}>
              {data.summary.low_stock_count + data.summary.reserved_depleted_count}
            </Text>
            <Text style={[styles.summaryLbl, { color: colors.warning }]}>Kritis / Titip</Text>
          </View>
          <View
            style={[
              styles.summaryTile,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.summaryVal, { color: colors.text }]}>
              {data.summary.affected_suppliers_count}
            </Text>
            <Text style={[styles.summaryLbl, { color: colors.textSecondary }]}>Supplier</Text>
          </View>
        </View>
      ) : null}

      {/* Search & Severity Filter */}
      <View
        style={[
          styles.searchBox,
          {
            backgroundColor: colors.surface,
            borderColor: colors.border,
            borderWidth: colors.borderWidth,
          },
        ]}
      >
        <Ionicons name="search-outline" size={18} color={colors.textMuted} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Cari produk, varian, SKU, atau supplier..."
          placeholderTextColor={colors.textMuted}
          style={[styles.searchInput, { color: colors.text }]}
        />
        {search.length > 0 ? (
          <Pressable onPress={() => setSearch('')}>
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
        {SEVERITY_OPTIONS.map((opt) => {
          const active = severity === opt.id;
          return (
            <Pressable
              key={opt.id}
              onPress={() => {
                triggerFieldFeedback('tap');
                setSeverity(opt.id);
              }}
              style={[
                styles.chip,
                {
                  backgroundColor: active ? colors.primary : colors.surface,
                  borderColor: active ? colors.primary : colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  { color: active ? colors.primaryText : colors.textSecondary },
                ]}
              >
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Content */}
      {isLoading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={[styles.centerText, { color: colors.textSecondary }]}>
            Memuat daftar stok kosong & kritis...
          </Text>
        </View>
      ) : error ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: colors.surface, borderColor: colors.dangerBorder, borderWidth: 1 },
          ]}
        >
          <Ionicons name="cloud-offline-outline" size={28} color={colors.danger} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>Gagal Memuat Data</Text>
          <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
            {(error as any)?.message || 'Periksa koneksi ke server.'}
          </Text>
        </View>
      ) : filteredGroups.length === 0 ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1 },
          ]}
        >
          <Ionicons name="checkmark-circle-outline" size={34} color={colors.success} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>Stok Aman</Text>
          <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
            Tidak ada varian kosong atau menipis pada filter ini.
          </Text>
        </View>
      ) : (
        filteredGroups.map((group) => {
          const groupKey = group.supplier_id || '__UNASSIGNED__';
          const primarySales = group.active_sales[0] || null;
          return (
            <View
              key={groupKey}
              style={[
                styles.supplierCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <View style={[styles.supplierHeader, { borderBottomColor: colors.border }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.supplierName, { color: colors.text }]}>
                    {group.supplier_name}
                  </Text>
                  <Text style={[styles.supplierSub, { color: colors.textSecondary }]}>
                    {group.total_items} item
                    {primarySales ? ` • Sales: ${primarySales.name}` : ''}
                  </Text>
                </View>

                <Pressable
                  onPress={() => void handleOrderWa(group)}
                  style={({ pressed }) => [
                    styles.waBtn,
                    {
                      backgroundColor: colors.success,
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Ionicons name="logo-whatsapp" size={16} color="#FFFFFF" />
                  <Text style={styles.waBtnText}>Order WA</Text>
                </Pressable>
              </View>

              <View style={styles.itemsList}>
                {group.items.map((item) => {
                  const isOos = item.severity === 'OUT_OF_STOCK';
                  const isRes = item.severity === 'RESERVED_DEPLETED';
                  return (
                    <Pressable
                      key={item.variant_id}
                      onPress={() => {
                        triggerFieldFeedback('tap');
                        router.push(`/v/${item.variant_id}` as any);
                      }}
                      style={({ pressed }) => [
                        styles.itemRow,
                        {
                          backgroundColor: colors.surfaceAlt,
                          borderColor: colors.border,
                          opacity: pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.itemProduct, { color: colors.text }]} numberOfLines={1}>
                          {item.product_name}
                        </Text>
                        <Text
                          style={[styles.itemVariant, { color: colors.textSecondary }]}
                          numberOfLines={1}
                        >
                          {item.variant_name}
                          {item.sku ? ` • ${item.sku}` : ''}
                        </Text>
                        <View style={styles.itemMetaRow}>
                          <Text
                            style={[
                              styles.statusPill,
                              {
                                color: isOos
                                  ? colors.danger
                                  : isRes
                                    ? colors.primary
                                    : colors.warning,
                              },
                            ]}
                          >
                            {isOos
                              ? `Habis${item.days_out_of_stock !== null ? ` (${item.days_out_of_stock} hr)` : ''}`
                              : isRes
                                ? 'Tertahan Titip'
                                : 'Menipis'}
                          </Text>
                          <Text style={[styles.itemStockText, { color: colors.textMuted }]}>
                            Bebas: {formatQty(item.available_stock)} / Min: {formatQty(item.min_stock)}{' '}
                            {item.base_unit}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.orderBadge}>
                        <Text style={[styles.orderBadgeLbl, { color: colors.textMuted }]}>Order</Text>
                        <Text style={[styles.orderBadgeVal, { color: colors.primary }]}>
                          +{item.suggested_reorder_qty}
                        </Text>
                        <Text style={[styles.orderBadgeUnit, { color: colors.textMuted }]}>
                          {item.base_unit}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, paddingBottom: 32, gap: 12 },
  summaryRow: { flexDirection: 'row', gap: 8 },
  summaryTile: {
    flex: 1,
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  summaryVal: { fontSize: 20, fontWeight: '900' },
  summaryLbl: { fontSize: 11, fontWeight: '700', marginTop: 2 },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    paddingHorizontal: 12,
    height: 44,
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 14, fontWeight: '500' },
  chipsRow: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  chipText: { fontSize: 12, fontWeight: '800' },
  centerBox: { paddingVertical: 40, alignItems: 'center', gap: 10 },
  centerText: { fontSize: 13, fontWeight: '600' },
  emptyCard: {
    borderRadius: 16,
    padding: 28,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: { fontSize: 16, fontWeight: '800' },
  emptyDesc: { fontSize: 13, textAlign: 'center' },
  supplierCard: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  supplierHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderBottomWidth: 1,
    gap: 10,
  },
  supplierName: { fontSize: 15, fontWeight: '900' },
  supplierSub: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  waBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  waBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  itemsList: { padding: 10, gap: 8 },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    gap: 10,
  },
  itemProduct: { fontSize: 13, fontWeight: '800' },
  itemVariant: { fontSize: 12, fontWeight: '600', marginTop: 1 },
  itemMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  statusPill: { fontSize: 11, fontWeight: '800' },
  itemStockText: { fontSize: 11, fontWeight: '600' },
  orderBadge: { alignItems: 'flex-end', minWidth: 54 },
  orderBadgeLbl: { fontSize: 9, fontWeight: '700', textTransform: 'uppercase' },
  orderBadgeVal: { fontSize: 16, fontWeight: '900' },
  orderBadgeUnit: { fontSize: 10, fontWeight: '600' },
});

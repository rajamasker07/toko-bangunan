import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { mobileApi } from '../../src/services/apiClient';
import { FieldButton } from '../../src/components/ui/FieldButton';
import {
  WarehouseBarcodeScanner,
  type ScannedCodeResult,
} from '../../src/components/scanner/WarehouseBarcodeScanner';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import { parseWarehouseDeepLink } from '../../src/utils/deepLink';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { getLocationTypeLabel } from '../../src/utils/locationLabelPdf';
import type { WarehouseLocationType } from '../../src/types';

type TypeFilter = 'ALL' | WarehouseLocationType;

const TYPE_FILTERS: Array<{ key: TypeFilter; label: string }> = [
  { key: 'ALL', label: 'Semua' },
  { key: 'RACK', label: 'Rak' },
  { key: 'ZONE', label: 'Zona' },
  { key: 'PALLET', label: 'Palet' },
  { key: 'DISPLAY', label: 'Display' },
  { key: 'YARD', label: 'Yard/Curah' },
  { key: 'BIN', label: 'Bin/Laci' },
];

const QUICK_ZONE_GROUPS = [
  'Gudang Depan',
  'Gudang Belakang',
  'Area Terbuka / Yard',
  'Toko / Display',
];

export default function WarehouseLocationsDirectoryScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { canAny } = useAuth();
  const { colors } = useAppTheme();

  const canManageLocations = canAny(['master:write', 'stock:adjust']);

  const [typeFilter, setTypeFilter] = useState<TypeFilter>('ALL');
  const [searchText, setSearchText] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [fabExpanded, setFabExpanded] = useState(true);
  const lastScrollY = useRef(0);

  const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = e.nativeEvent.contentOffset.y;
    const prev = lastScrollY.current;
    if (y > prev + 10 && y > 32 && fabExpanded) {
      setFabExpanded(false);
    } else if ((y < prev - 8 || y <= 10) && !fabExpanded) {
      setFabExpanded(true);
    }
    lastScrollY.current = y;
  };

  // Modal Tambah Lokasi Baru
  const [createOpen, setCreateOpen] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [typeInput, setTypeInput] = useState<WarehouseLocationType>('RACK');
  const [zoneGroupInput, setZoneGroupInput] = useState('');
  const [descInput, setDescInput] = useState('');
  const [creating, setCreating] = useState(false);

  const {
    data: summary,
    isFetching: summaryFetching,
    refetch: refetchSummary,
  } = useQuery({
    queryKey: ['warehouse-locations-summary'],
    queryFn: () => mobileApi.getWarehouseLocationsSummary(),
  });

  const {
    data: listData,
    isLoading: listLoading,
    isFetching: listFetching,
    refetch: refetchList,
  } = useQuery({
    queryKey: ['warehouse-locations-list', typeFilter, searchText.trim(), showInactive],
    queryFn: () =>
      mobileApi.getWarehouseLocations({
        locationType: typeFilter,
        search: searchText.trim() || undefined,
        isActive: showInactive ? undefined : true,
        limit: 100,
      }),
  });

  const locations = useMemo(() => listData?.items || [], [listData?.items]);

  const handleRefresh = () => {
    void refetchSummary();
    void refetchList();
  };

  const handleScanQr = (res: ScannedCodeResult) => {
    setScannerOpen(false);
    const raw = res.data.trim();
    if (!raw) return;

    const parsed = parseWarehouseDeepLink(raw);
    if (parsed?.type === 'location') {
      triggerFieldFeedback('success');
      router.push(parsed.route as any);
      return;
    }
    if (parsed?.type === 'variant' || parsed?.type === 'reservation') {
      triggerFieldFeedback('success');
      router.push(parsed.route as any);
      return;
    }

    // Anggap teks polos adalah kode rak/zona (mis. RAK-PIPA-B1)
    triggerFieldFeedback('tap');
    router.push(`/locations/${encodeURIComponent(raw.toUpperCase())}` as any);
  };

  const handleCreate = async () => {
    if (creating) return;
    if (!codeInput.trim() || !nameInput.trim()) {
      Alert.alert('Data Belum Lengkap', 'Kode lokasi dan nama lokasi wajib diisi.');
      return;
    }

    setCreating(true);
    try {
      const created = await mobileApi.createWarehouseLocation({
        code: codeInput.trim(),
        name: nameInput.trim(),
        location_type: typeInput,
        zone_group: zoneGroupInput.trim() || undefined,
        description: descInput.trim() || undefined,
      });
      triggerFieldFeedback('success');
      setCreateOpen(false);
      setCodeInput('');
      setNameInput('');
      setZoneGroupInput('');
      setDescInput('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['warehouse-locations-list'] }),
        queryClient.invalidateQueries({ queryKey: ['warehouse-locations-summary'] }),
      ]);
      router.push(`/locations/${created.id}` as any);
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Membuat Lokasi', err?.message || 'Tidak dapat membuat lokasi baru.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={(summaryFetching || listFetching) && !listLoading}
            onRefresh={handleRefresh}
            tintColor={colors.primary}
          />
        }
      >
        {/* 1. Ringkasan KPI Lokasi Gudang */}
        <View style={styles.kpiRow}>
          <View
            style={[
              styles.kpiCard,
              {
                backgroundColor: colors.primarySoft,
                borderColor: colors.primaryBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiVal, { color: colors.primary }]}>
              {summary?.active_locations_count ?? 0}
            </Text>
            <Text style={[styles.kpiLbl, { color: colors.primary }]}>Lokasi Aktif</Text>
          </View>
          <View
            style={[
              styles.kpiCard,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.successBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiVal, { color: colors.success }]}>
              {summary?.mapped_variants_count ?? 0}
            </Text>
            <Text style={[styles.kpiLbl, { color: colors.success }]}>Varian Terpetakan</Text>
          </View>
          <View
            style={[
              styles.kpiCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiVal, { color: colors.text }]}>
              {summary?.unmapped_variants_count ?? 0}
            </Text>
            <Text style={[styles.kpiLbl, { color: colors.textSecondary }]}>Belum Dipetakan</Text>
          </View>
        </View>

        {/* 2. Pencarian & Filter */}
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
            value={searchText}
            onChangeText={setSearchText}
            placeholder="Cari kode rak (RAK-PIPA-B1), nama, atau zona..."
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.text }]}
          />
          {searchText ? (
            <Pressable onPress={() => setSearchText('')} hitSlop={8}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {TYPE_FILTERS.map((f) => {
            const active = typeFilter === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setTypeFilter(f.key);
                }}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: active ? colors.primary : colors.surface,
                    borderColor: active ? colors.primary : colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterChipText,
                    { color: active ? colors.primaryText : colors.text },
                  ]}
                >
                  {f.label}
                </Text>
              </Pressable>
            );
          })}
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setShowInactive((prev) => !prev);
            }}
            style={[
              styles.filterChip,
              {
                backgroundColor: showInactive ? colors.warningSoft : colors.surface,
                borderColor: showInactive ? colors.warningBorder : colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text
              style={[
                styles.filterChipText,
                { color: showInactive ? colors.warning : colors.textSecondary },
              ]}
            >
              {showInactive ? 'Termasuk Nonaktif' : 'Hanya Aktif'}
            </Text>
          </Pressable>
        </ScrollView>

        {/* 4. Daftar Kartu Lokasi */}
        {listLoading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={[styles.muted, { color: colors.textMuted }]}>
              Memuat direktori lokasi gudang...
            </Text>
          </View>
        ) : locations.length === 0 ? (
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
            <Ionicons name="location-outline" size={34} color={colors.textMuted} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              Belum Ada Lokasi Rak / Zona
            </Text>
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              Tambahkan kode rak atau zona gudang (mis. RAK-PIPA-B1, ZONA-PASIR) agar staf bisa
              menandai posisi barang dan scan QR lokasi.
            </Text>
          </View>
        ) : (
          <View style={styles.listStack}>
            {locations.map((loc) => (
              <Pressable
                key={loc.id}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  router.push(`/locations/${loc.id}` as any);
                }}
                style={({ pressed }) => [
                  styles.locCard,
                  {
                    backgroundColor: colors.surface,
                    borderColor: !loc.is_active
                      ? colors.border
                      : loc.out_of_stock_variant_count > 0
                        ? colors.dangerBorder
                        : colors.border,
                    borderWidth: colors.borderWidth,
                    opacity: pressed ? 0.88 : loc.is_active ? 1 : 0.65,
                  },
                ]}
              >
                <View style={styles.rowBetween}>
                  <Text style={[styles.locCode, { color: colors.primary }]}>{loc.code}</Text>
                  <View
                    style={[
                      styles.typeBadge,
                      {
                        backgroundColor: loc.is_active ? colors.infoSoft : colors.surfaceAlt,
                        borderColor: loc.is_active ? colors.infoBorder : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.typeBadgeText,
                        { color: loc.is_active ? colors.info : colors.textMuted },
                      ]}
                    >
                      {loc.is_active ? getLocationTypeLabel(loc.location_type) : 'Nonaktif'}
                    </Text>
                  </View>
                </View>

                <Text style={[styles.locName, { color: colors.text }]}>{loc.name}</Text>

                {loc.zone_group ? (
                  <Text style={[styles.locZone, { color: colors.textSecondary }]}>
                    Area: {loc.zone_group}
                  </Text>
                ) : null}

                <View style={styles.metaRow}>
                  <View
                    style={[
                      styles.statChip,
                      { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                    ]}
                  >
                    <Ionicons name="cube-outline" size={13} color={colors.textSecondary} />
                    <Text style={[styles.statChipText, { color: colors.text }]}>
                      {loc.variant_count} Varian
                    </Text>
                  </View>

                  {loc.out_of_stock_variant_count > 0 ? (
                    <View
                      style={[
                        styles.statChip,
                        { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder },
                      ]}
                    >
                      <Text style={[styles.statChipText, { color: colors.danger }]}>
                        {loc.out_of_stock_variant_count} Habis
                      </Text>
                    </View>
                  ) : null}

                  {loc.low_stock_variant_count > 0 ? (
                    <View
                      style={[
                        styles.statChip,
                        { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder },
                      ]}
                    >
                      <Text style={[styles.statChipText, { color: colors.warning }]}>
                        {loc.low_stock_variant_count} Menipis
                      </Text>
                    </View>
                  ) : null}

                  <View style={styles.flex} />
                  <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                </View>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>

      {/* Dual Stacked FABs: Scan QR (sekunder) + Tambah Lokasi (primer) */}
      <View style={styles.fabStack}>
        <Pressable
          onPress={() => {
            triggerFieldFeedback('tap');
            setScannerOpen(true);
          }}
          accessibilityLabel="Scan QR lokasi rak"
          style={({ pressed }) => [
            styles.fabSecondary,
            {
              backgroundColor: colors.surface,
              borderColor: colors.borderStrong,
              borderWidth: colors.borderWidth,
              opacity: pressed ? 0.9 : 1,
              transform: [{ scale: pressed ? 0.95 : 1 }],
            },
          ]}
        >
          <Ionicons name="qr-code-outline" size={22} color={colors.primary} />
        </Pressable>

        {canManageLocations ? (
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setCreateOpen(true);
            }}
            accessibilityLabel="Tambah lokasi rak baru"
            style={({ pressed }) => [
              styles.fabPrimary,
              fabExpanded ? styles.fabExpanded : styles.fabShrunk,
              {
                backgroundColor: colors.primary,
                opacity: pressed ? 0.9 : 1,
                transform: [{ scale: pressed ? 0.96 : 1 }],
              },
            ]}
          >
            <Ionicons name="add" size={24} color={colors.primaryText} />
            {fabExpanded ? (
              <Text style={[styles.fabLabel, { color: colors.primaryText }]}>Tambah Lokasi</Text>
            ) : null}
          </Pressable>
        ) : null}
      </View>

      {/* Scanner QR Lokasi */}
      <WarehouseBarcodeScanner
        visible={scannerOpen}
        title="Scan QR Lokasi Rak / Zona"
        subtitle="Arahkan ke stiker QR lokasi (udsahabat://l/...) atau kode rak"
        onClose={() => setScannerOpen(false)}
        onScanned={handleScanQr}
      />

      {/* Modal Tambah Lokasi Baru */}
      <Modal
        visible={createOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setCreateOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              Tambah Lokasi Rak / Zona Baru
            </Text>

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
              Kode Lokasi (Unik, otomatis huruf besar) *
            </Text>
            <TextInput
              value={codeInput}
              onChangeText={setCodeInput}
              autoCapitalize="characters"
              placeholder="Contoh: RAK-PIPA-B1 atau ZONA-PASIR"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
              maxLength={60}
            />

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
              Nama Lokasi *
            </Text>
            <TextInput
              value={nameInput}
              onChangeText={setNameInput}
              placeholder="Contoh: Rak Pipa PVC Lorong B1"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
              maxLength={150}
            />

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Tipe Area</Text>
            <View style={styles.chipsWrap}>
              {TYPE_FILTERS.filter((f) => f.key !== 'ALL').map((f) => {
                const active = typeInput === f.key;
                return (
                  <Pressable
                    key={f.key}
                    onPress={() => setTypeInput(f.key as WarehouseLocationType)}
                    style={[
                      styles.smallChip,
                      {
                        backgroundColor: active ? colors.primary : colors.surfaceAlt,
                        borderColor: active ? colors.primary : colors.border,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.smallChipText,
                        { color: active ? colors.primaryText : colors.text },
                      ]}
                    >
                      {f.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
              Grup Zona / Gedung (Opsional)
            </Text>
            <TextInput
              value={zoneGroupInput}
              onChangeText={setZoneGroupInput}
              placeholder="Contoh: Gudang Depan"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
              maxLength={100}
            />
            <View style={styles.chipsWrap}>
              {QUICK_ZONE_GROUPS.map((z) => (
                <Pressable
                  key={z}
                  onPress={() => setZoneGroupInput(z)}
                  style={[
                    styles.smallChip,
                    { backgroundColor: colors.surfaceAlt, borderColor: colors.border, borderWidth: 1 },
                  ]}
                >
                  <Text style={[styles.smallChipText, { color: colors.textSecondary }]}>{z}</Text>
                </Pressable>
              ))}
            </View>

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
              Deskripsi / Kapasitas (Opsional)
            </Text>
            <TextInput
              value={descInput}
              onChangeText={setDescInput}
              placeholder="Mis. Rak besi 4 tingkat, maks 200 batang"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
              maxLength={300}
            />

            <View style={styles.actionsRow}>
              <FieldButton
                label="Batal"
                variant="outline"
                compact
                style={styles.flex}
                disabled={creating}
                onPress={() => setCreateOpen(false)}
              />
              <FieldButton
                label="Simpan Lokasi"
                compact
                style={styles.flex}
                loading={creating}
                onPress={() => void handleCreate()}
              />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1 },
  content: { padding: 16, gap: 12, paddingBottom: 156 },
  fabStack: {
    position: 'absolute',
    right: 18,
    bottom: 22,
    alignItems: 'flex-end',
    gap: 12,
  },
  fabSecondary: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.2,
    shadowRadius: 5,
    elevation: 5,
  },
  fabPrimary: {
    height: 54,
    borderRadius: 27,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 7,
  },
  fabExpanded: {
    paddingHorizontal: 18,
    gap: 6,
  },
  fabShrunk: {
    width: 54,
    paddingHorizontal: 0,
  },
  fabLabel: {
    fontSize: 14,
    fontWeight: '800',
  },
  kpiRow: { flexDirection: 'row', gap: 8 },
  kpiCard: { flex: 1, borderRadius: RADII.lg, padding: 12, alignItems: 'center' },
  kpiVal: { fontSize: 22, fontWeight: '900' },
  kpiLbl: { fontSize: 11, fontWeight: '700', marginTop: 2, textAlign: 'center' },
  actionsRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  searchBox: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 8 },
  filterRow: { gap: 8, paddingVertical: 2 },
  filterChip: {
    minHeight: 36,
    borderRadius: RADII.pill,
    paddingHorizontal: 13,
    justifyContent: 'center',
    alignItems: 'center',
  },
  filterChipText: { fontSize: 12, fontWeight: '700' },
  centerBox: { paddingVertical: 40, alignItems: 'center', gap: 10 },
  emptyCard: { borderRadius: RADII.lg, padding: 24, alignItems: 'center', gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: '800' },
  muted: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
  listStack: { gap: 10 },
  locCard: { borderRadius: RADII.lg, padding: 14, gap: 6 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  locCode: { fontSize: 17, fontWeight: '900', letterSpacing: 0.4 },
  typeBadge: {
    borderRadius: RADII.pill,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  typeBadgeText: { fontSize: 11, fontWeight: '800' },
  locName: { fontSize: 15, fontWeight: '800' },
  locZone: { fontSize: 12 },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  statChip: {
    borderRadius: RADII.pill,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  statChipText: { fontSize: 11, fontWeight: '800' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: { borderRadius: RADII.xl, padding: 16, gap: 8 },
  modalTitle: { fontSize: 16, fontWeight: '800', marginBottom: 4 },
  fieldLabel: { fontSize: 12, fontWeight: '700', marginTop: 2 },
  input: {
    minHeight: 46,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
  },
  chipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  smallChip: {
    borderRadius: RADII.pill,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  smallChipText: { fontSize: 12, fontWeight: '700' },
});

import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { FieldButton } from '../../src/components/ui/FieldButton';
import {
  WarehouseBarcodeScanner,
  type ScannedCodeResult,
} from '../../src/components/scanner/WarehouseBarcodeScanner';
import { VariantLocationsModal } from '../../src/components/operations/VariantLocationsModal';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import { formatQty } from '../../src/utils/decimal';
import { parseWarehouseDeepLink } from '../../src/utils/deepLink';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import {
  getLocationTypeLabel,
  shareLocationLabelPdf,
} from '../../src/utils/locationLabelPdf';
import type {
  CatalogProductItem,
  LocationAssignedVariant,
  WarehouseLocationDetail,
  WarehouseLocationType,
} from '../../src/types';

const LOCATION_TYPES: Array<{ key: WarehouseLocationType; label: string }> = [
  { key: 'RACK', label: 'Rak' },
  { key: 'ZONE', label: 'Zona' },
  { key: 'PALLET', label: 'Palet' },
  { key: 'DISPLAY', label: 'Display' },
  { key: 'YARD', label: 'Yard/Curah' },
  { key: 'BIN', label: 'Bin/Laci' },
];

export default function WarehouseLocationDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const idOrCode = String(id || '').trim();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can, canAny } = useAuth();
  const { activeSiteId } = useActiveSite();
  const { colors } = useAppTheme();

  useWarehouseKeepAwake('warehouse-location-detail', true);

  const canAssignVariants = canAny(['stock:adjust', 'products:update', 'master:write']);
  const canManageMaster = canAny(['master:write', 'stock:adjust']);
  const canStartOpname = can('stock:adjust');

  const [itemSearch, setItemSearch] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);

  // Modal tambah varian manual via katalog
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogResults, setCatalogResults] = useState<CatalogProductItem[]>([]);
  const [catalogSearching, setCatalogSearching] = useState(false);
  const [placementNoteDraft, setPlacementNoteDraft] = useState('');
  const [assigningId, setAssigningId] = useState<string | null>(null);

  // Modal pindah lokasi 1 varian
  const [moveTarget, setMoveTarget] = useState<LocationAssignedVariant | null>(null);

  // Modal edit lokasi
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<WarehouseLocationType>('RACK');
  const [editZoneGroup, setEditZoneGroup] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [startingOpname, setStartingOpname] = useState(false);
  const [sharingPdf, setSharingPdf] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);

  const {
    data: location,
    isLoading,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['warehouse-location-detail', idOrCode],
    queryFn: () => mobileApi.getWarehouseLocationById(idOrCode),
    enabled: Boolean(idOrCode),
  });

  const syncLocationCaches = async (updated: WarehouseLocationDetail) => {
    queryClient.setQueryData(['warehouse-location-detail', idOrCode], updated);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['warehouse-locations-list'] }),
      queryClient.invalidateQueries({ queryKey: ['warehouse-locations-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['variant-detail'] }),
    ]);
  };

  const filteredVariants = useMemo(() => {
    if (!location) return [];
    const q = itemSearch.trim().toLowerCase();
    if (!q) return location.variants;
    return location.variants.filter(
      (v) =>
        v.product_name.toLowerCase().includes(q) ||
        v.variant_name.toLowerCase().includes(q) ||
        v.variant_sku.toLowerCase().includes(q) ||
        (v.variant_barcode || '').toLowerCase().includes(q) ||
        (v.placement_note || '').toLowerCase().includes(q)
    );
  }, [location, itemSearch]);

  const existingVariantIds = useMemo(
    () => new Set((location?.variants || []).map((v) => v.variant_id)),
    [location?.variants]
  );

  const handleScanToAddVariant = async (result: ScannedCodeResult) => {
    setScannerOpen(false);
    if (!location) return;
    const raw = result.data.trim();
    if (!raw) return;

    const parsed = parseWarehouseDeepLink(raw);
    if (parsed?.type === 'location') {
      triggerFieldFeedback('tap');
      router.replace(parsed.route as any);
      return;
    }

    let targetVariantId: string | null = parsed?.type === 'variant' ? parsed.id : null;
    try {
      if (!targetVariantId) {
        const lookup = await mobileApi.getProductByBarcode(raw);
        const matched = lookup?.matched_variant || lookup?.product?.variants?.[0] || null;
        if (matched?.id) {
          targetVariantId = matched.id;
        }
      }

      if (!targetVariantId) {
        triggerFieldFeedback('warning');
        Alert.alert('Barcode Tidak Ditemukan', `Kode "${raw}" tidak cocok dengan varian produk.`);
        return;
      }

      const updated = await mobileApi.assignVariantToLocation(location.id, {
        variant_id: targetVariantId,
      });
      await syncLocationCaches(updated);
      triggerFieldFeedback('success');
      Alert.alert('Berhasil Ditandai', `Varian telah ditambahkan ke lokasi ${location.code}.`);
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Menandai Varian', err?.message || 'Tidak dapat menautkan varian.');
    }
  };

  const handleCatalogSearch = async () => {
    const q = catalogSearch.trim();
    if (!q) return;
    setCatalogSearching(true);
    try {
      const res = await mobileApi.getProducts({ search: q, mode: 'hybrid', limit: 25 });
      setCatalogResults(res || []);
    } catch (err: any) {
      Alert.alert('Gagal Mencari', err?.message || 'Tidak dapat mencari katalog.');
    } finally {
      setCatalogSearching(false);
    }
  };

  const handleAssignFromCatalog = async (variantId: string) => {
    if (!location || assigningId) return;
    setAssigningId(variantId);
    try {
      const updated = await mobileApi.assignVariantToLocation(location.id, {
        variant_id: variantId,
        placement_note: placementNoteDraft.trim() || undefined,
      });
      await syncLocationCaches(updated);
      triggerFieldFeedback('success');
      setAddModalOpen(false);
      setPlacementNoteDraft('');
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Menambahkan Varian', err?.message || 'Terjadi kesalahan.');
    } finally {
      setAssigningId(null);
    }
  };

  const handleUnassign = (v: LocationAssignedVariant) => {
    if (!location) return;
    Alert.alert(
      'Lepas Varian dari Lokasi?',
      `Hapus penandaan ${v.product_name} (${v.variant_name}) dari ${location.code}? Stok barang tidak berubah.`,
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Lepas',
          style: 'destructive',
          onPress: async () => {
            try {
              const updated = await mobileApi.unassignVariantFromLocation(
                location.id,
                v.variant_id
              );
              await syncLocationCaches(updated);
              triggerFieldFeedback('tap');
            } catch (err: any) {
              triggerFieldFeedback('error');
              Alert.alert('Gagal Melepas', err?.message || 'Terjadi kesalahan.');
            }
          },
        },
      ]
    );
  };

  const handleStartOpnameForLocation = async () => {
    if (!location || startingOpname) return;
    setStartingOpname(true);
    try {
      const session = await mobileApi.createOpnameSession({
        site_id: activeSiteId || undefined,
        scope_type: 'ZONE',
        warehouse_location_id: location.id,
        zone_name: `${location.code} — ${location.name}`,
        is_blind_count: true,
        notes: `Cycle count langsung dari lokasi ${location.code}`,
      });
      triggerFieldFeedback('success');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['stock-opnames-list'] }),
        queryClient.invalidateQueries({ queryKey: ['stock-opnames-summary'] }),
      ]);
      router.push(`/opname/${session.id}` as any);
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Memulai Opname', err?.message || 'Tidak dapat membuat sesi opname.');
    } finally {
      setStartingOpname(false);
    }
  };

  const handleSharePdf = async () => {
    if (!location || sharingPdf) return;
    setSharingPdf(true);
    try {
      await shareLocationLabelPdf(location);
      triggerFieldFeedback('success');
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Cetak/Bagikan Label', err?.message || 'Tidak dapat membuat PDF label.');
    } finally {
      setSharingPdf(false);
    }
  };

  const openEditModal = () => {
    if (!location) return;
    setEditName(location.name);
    setEditType(location.location_type);
    setEditZoneGroup(location.zone_group || '');
    setEditDesc(location.description || '');
    setEditOpen(true);
  };

  const handleSaveEdit = async () => {
    if (!location || savingEdit) return;
    if (!editName.trim()) {
      Alert.alert('Nama Wajib Diisi', 'Nama lokasi tidak boleh kosong.');
      return;
    }
    setSavingEdit(true);
    try {
      const updated = await mobileApi.updateWarehouseLocation(location.id, {
        name: editName.trim(),
        location_type: editType,
        zone_group: editZoneGroup.trim() || null,
        description: editDesc.trim() || null,
      });
      await syncLocationCaches(updated);
      triggerFieldFeedback('success');
      setEditOpen(false);
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Memperbarui', err?.message || 'Tidak dapat menyimpan perubahan.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleActive = async () => {
    if (!location || togglingStatus) return;
    setTogglingStatus(true);
    try {
      const updated = await mobileApi.toggleWarehouseLocationStatus(location.id);
      await syncLocationCaches(updated);
      triggerFieldFeedback('tap');
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Mengubah Status', err?.message || 'Terjadi kesalahan.');
    } finally {
      setTogglingStatus(false);
    }
  };

  if (isLoading && !location) {
    return (
      <View style={[styles.centerScreen, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.muted, { color: colors.textMuted }]}>Memuat detail lokasi...</Text>
      </View>
    );
  }

  if (!location) {
    return (
      <View style={[styles.centerScreen, { backgroundColor: colors.bg }]}>
        <Ionicons name="location-outline" size={44} color={colors.danger} />
        <Text style={[styles.errorTitle, { color: colors.text }]}>
          Lokasi "{idOrCode}" Tidak Ditemukan
        </Text>
        <Text style={[styles.muted, { color: colors.textSecondary }]}>
          Pastikan kode rak/zona sudah terdaftar pada direktori lokasi gudang.
        </Text>
        <FieldButton label="Ke Direktori Lokasi" onPress={() => router.replace('/locations' as any)} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !isLoading}
            onRefresh={() => void refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {/* 1. Header Identitas Rak / Zona */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: location.is_active ? colors.primaryBorder : colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.rowBetween}>
            <Text style={[styles.codeBig, { color: colors.primary }]}>{location.code}</Text>
            <View
              style={[
                styles.typeBadge,
                {
                  backgroundColor: location.is_active ? colors.infoSoft : colors.dangerSoft,
                  borderColor: location.is_active ? colors.infoBorder : colors.dangerBorder,
                },
              ]}
            >
              <Text
                style={[
                  styles.typeBadgeText,
                  { color: location.is_active ? colors.info : colors.danger },
                ]}
              >
                {location.is_active ? getLocationTypeLabel(location.location_type) : 'Nonaktif'}
              </Text>
            </View>
          </View>

          <Text style={[styles.locName, { color: colors.text }]}>{location.name}</Text>
          {location.zone_group ? (
            <Text style={[styles.metaSub, { color: colors.textSecondary }]}>
              Zona / Area: {location.zone_group}
            </Text>
          ) : null}
          {location.description ? (
            <Text style={[styles.metaSub, { color: colors.textMuted }]}>
              {location.description}
            </Text>
          ) : null}

          <View
            style={[
              styles.qrStrip,
              { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
            ]}
          >
            <Ionicons name="qr-code-outline" size={16} color={colors.textSecondary} />
            <Text style={[styles.qrText, { color: colors.textSecondary }]} selectable>
              {location.qr_payload}
            </Text>
          </View>

          {/* Aksi Cepat Lokasi */}
          <View style={styles.actionsStack}>
            {canAssignVariants && location.is_active ? (
              <View style={styles.rowGap}>
                <FieldButton
                  label="Scan & Tambah Barang"
                  compact
                  style={styles.flex}
                  icon={<Ionicons name="scan-outline" size={18} color={colors.primaryText} />}
                  onPress={() => setScannerOpen(true)}
                />
                <FieldButton
                  label="Pilih Katalog"
                  variant="secondary"
                  compact
                  style={styles.flex}
                  icon={<Ionicons name="add-outline" size={18} color={colors.text} />}
                  onPress={() => {
                    setCatalogSearch('');
                    setCatalogResults([]);
                    setPlacementNoteDraft('');
                    setAddModalOpen(true);
                  }}
                />
              </View>
            ) : null}

            <View style={styles.rowGap}>
              {canStartOpname && location.is_active ? (
                <FieldButton
                  label="Opname Rak Ini"
                  variant="success"
                  compact
                  style={styles.flex}
                  loading={startingOpname}
                  icon={<Ionicons name="clipboard-outline" size={17} color="#ffffff" />}
                  onPress={() => void handleStartOpnameForLocation()}
                />
              ) : null}
              <FieldButton
                label="Label PDF"
                variant="outline"
                compact
                style={styles.flex}
                loading={sharingPdf}
                icon={<Ionicons name="print-outline" size={17} color={colors.text} />}
                onPress={() => void handleSharePdf()}
              />
            </View>

            {canManageMaster ? (
              <View style={styles.rowGap}>
                <FieldButton
                  label="Edit Info"
                  variant="outline"
                  compact
                  style={styles.flex}
                  onPress={openEditModal}
                />
                <FieldButton
                  label={location.is_active ? 'Nonaktifkan' : 'Aktifkan'}
                  variant={location.is_active ? 'outline' : 'primary'}
                  compact
                  style={styles.flex}
                  loading={togglingStatus}
                  onPress={() => void handleToggleActive()}
                />
              </View>
            ) : null}
          </View>
        </View>

        {/* 2. Pencarian Varian di Lokasi Ini */}
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            Varian di Lokasi Ini ({location.variant_count})
          </Text>
        </View>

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
            value={itemSearch}
            onChangeText={setItemSearch}
            placeholder="Filter nama produk, SKU, atau catatan posisi..."
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.text }]}
          />
          {itemSearch ? (
            <Pressable onPress={() => setItemSearch('')} hitSlop={8}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        {/* 3. Daftar Varian */}
        {filteredVariants.length === 0 ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
                alignItems: 'center',
                paddingVertical: 24,
              },
            ]}
          >
            <Ionicons name="cube-outline" size={32} color={colors.textMuted} />
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              {location.variant_count === 0
                ? 'Belum ada varian barang yang ditandai di lokasi ini.'
                : 'Tidak ada varian yang cocok dengan pencarian.'}
            </Text>
          </View>
        ) : (
          <View style={styles.listStack}>
            {filteredVariants.map((v) => {
              const stockTone = v.is_out_of_stock
                ? colors.danger
                : v.is_low_stock
                  ? colors.warning
                  : colors.success;
              const stockBg = v.is_out_of_stock
                ? colors.dangerSoft
                : v.is_low_stock
                  ? colors.warningSoft
                  : colors.successSoft;

              return (
                <View
                  key={v.assignment_id}
                  style={[
                    styles.itemCard,
                    {
                      backgroundColor: colors.surface,
                      borderColor: v.is_out_of_stock ? colors.dangerBorder : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Pressable
                    onPress={() => {
                      triggerFieldFeedback('tap');
                      router.push(`/v/${v.variant_id}` as any);
                    }}
                    style={styles.itemHeader}
                  >
                    <View style={styles.flex}>
                      <View style={styles.titleTagsRow}>
                        {v.is_primary ? (
                          <View
                            style={[
                              styles.primaryTag,
                              { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
                            ]}
                          >
                            <Ionicons name="star" size={11} color={colors.primary} />
                            <Text style={[styles.primaryTagText, { color: colors.primary }]}>
                              Utama
                            </Text>
                          </View>
                        ) : null}
                        {v.other_locations_count > 0 ? (
                          <View
                            style={[
                              styles.primaryTag,
                              { backgroundColor: colors.infoSoft, borderColor: colors.infoBorder },
                            ]}
                          >
                            <Text style={[styles.primaryTagText, { color: colors.info }]}>
                              +{v.other_locations_count} lokasi lain
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={[styles.itemName, { color: colors.text }]}>
                        {v.product_name}
                      </Text>
                      <Text style={[styles.itemSub, { color: colors.textSecondary }]}>
                        {v.variant_name} • SKU {v.variant_sku}
                      </Text>
                      {v.placement_note ? (
                        <Text style={[styles.noteLine, { color: colors.primary }]}>
                          Posisi: {v.placement_note}
                        </Text>
                      ) : null}
                    </View>

                    <View style={[styles.stockPill, { backgroundColor: stockBg }]}>
                      <Text style={[styles.stockVal, { color: stockTone }]}>
                        {formatQty(v.available_stock)}
                      </Text>
                      <Text style={[styles.stockUnit, { color: stockTone }]}>{v.base_unit}</Text>
                      <Text style={[styles.stockSub, { color: colors.textMuted }]}>
                        Fisik {formatQty(v.current_stock)}
                      </Text>
                    </View>
                  </Pressable>

                  {canAssignVariants ? (
                    <View
                      style={[
                        styles.itemActions,
                        { borderTopColor: colors.border, borderTopWidth: colors.borderWidth },
                      ]}
                    >
                      <Pressable
                        onPress={() => {
                          triggerFieldFeedback('tap');
                          setMoveTarget(v);
                        }}
                        style={styles.inlineBtn}
                      >
                        <Ionicons name="swap-horizontal-outline" size={16} color={colors.info} />
                        <Text style={[styles.inlineBtnText, { color: colors.info }]}>
                          Pindah Rak
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => handleUnassign(v)}
                        style={styles.inlineBtn}
                      >
                        <Ionicons name="trash-outline" size={16} color={colors.danger} />
                        <Text style={[styles.inlineBtnText, { color: colors.danger }]}>
                          Lepas
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Scanner untuk tambah barang ke rak ini */}
      <WarehouseBarcodeScanner
        visible={scannerOpen}
        title={`Scan Barang untuk ${location.code}`}
        subtitle="Scan barcode kemasan / QR varian untuk langsung menandai di lokasi ini"
        onClose={() => setScannerOpen(false)}
        onScanned={(res) => void handleScanToAddVariant(res)}
      />

      {/* Modal Pindah Lokasi untuk 1 varian */}
      {moveTarget ? (
        <VariantLocationsModal
          visible={Boolean(moveTarget)}
          variantId={moveTarget.variant_id}
          variantTitle={`${moveTarget.product_name} — ${moveTarget.variant_name}`}
          currentLocations={[
            {
              assignment_id: moveTarget.assignment_id,
              location_id: location.id,
              code: location.code,
              name: location.name,
              location_type: location.location_type,
              zone_group: location.zone_group,
              is_active: location.is_active,
              qr_payload: location.qr_payload,
              is_primary: moveTarget.is_primary,
              placement_note: moveTarget.placement_note,
            },
          ]}
          initialMode="move"
          initialFromLocationId={location.id}
          onClose={() => setMoveTarget(null)}
          onSaved={() => void refetch()}
        />
      ) : null}

      {/* Modal Tambah Varian dari Katalog */}
      <Modal
        visible={addModalOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setAddModalOpen(false)}
      >
        <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
          <View
            style={[
              styles.modalHeader,
              { backgroundColor: colors.surface, borderBottomColor: colors.border },
            ]}
          >
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              Tambah Varian ke {location.code}
            </Text>
            <Pressable onPress={() => setAddModalOpen(false)} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>

          <View style={styles.modalBody}>
            <TextInput
              value={placementNoteDraft}
              onChangeText={setPlacementNoteDraft}
              placeholder="Catatan posisi rak (opsional, mis. Tingkat 2 Kiri)"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
              maxLength={160}
            />

            <View style={styles.rowGap}>
              <TextInput
                value={catalogSearch}
                onChangeText={setCatalogSearch}
                onSubmitEditing={() => void handleCatalogSearch()}
                placeholder="Cari produk / SKU / merek..."
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  styles.flex,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
                returnKeyType="search"
              />
              <FieldButton
                label="Cari"
                compact
                loading={catalogSearching}
                onPress={() => void handleCatalogSearch()}
              />
            </View>

            <ScrollView contentContainerStyle={styles.listStack}>
              {catalogResults.map((prod) =>
                (prod.variants || []).map((v) => {
                  const alreadyHere = existingVariantIds.has(v.id);
                  return (
                    <Pressable
                      key={v.id}
                      disabled={alreadyHere || assigningId !== null}
                      onPress={() => void handleAssignFromCatalog(v.id)}
                      style={[
                        styles.itemCard,
                        {
                          backgroundColor: colors.surface,
                          borderColor: colors.border,
                          borderWidth: colors.borderWidth,
                          opacity: alreadyHere ? 0.55 : 1,
                        },
                      ]}
                    >
                      <View style={styles.rowBetween}>
                        <View style={styles.flex}>
                          <Text style={[styles.itemName, { color: colors.text }]}>{prod.name}</Text>
                          <Text style={[styles.itemSub, { color: colors.textSecondary }]}>
                            {v.variant_name} • SKU {v.sku}
                          </Text>
                        </View>
                        {assigningId === v.id ? (
                          <ActivityIndicator size="small" color={colors.primary} />
                        ) : (
                          <Text
                            style={[
                              styles.addText,
                              { color: alreadyHere ? colors.textMuted : colors.primary },
                            ]}
                          >
                            {alreadyHere ? 'Sudah Ada' : '+ Tandai'}
                          </Text>
                        )}
                      </View>
                    </Pressable>
                  );
                })
              )}
            </ScrollView>
          </View>
        </SafeAreaView>
      </Modal>

      {/* Modal Edit Info Lokasi */}
      <Modal
        visible={editOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setEditOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View
            style={[
              styles.editCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              Edit Lokasi {location.code}
            </Text>

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Nama Lokasi</Text>
            <TextInput
              value={editName}
              onChangeText={setEditName}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
            />

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Tipe Area</Text>
            <View style={styles.chipsWrap}>
              {LOCATION_TYPES.map((t) => {
                const active = editType === t.key;
                return (
                  <Pressable
                    key={t.key}
                    onPress={() => setEditType(t.key)}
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
                      {t.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Grup Zona</Text>
            <TextInput
              value={editZoneGroup}
              onChangeText={setEditZoneGroup}
              placeholder="Gudang Depan / Belakang"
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
            />

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Deskripsi</Text>
            <TextInput
              value={editDesc}
              onChangeText={setEditDesc}
              placeholder="Catatan kapasitas / karakteristik rak"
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
            />

            <View style={styles.rowGap}>
              <FieldButton
                label="Batal"
                variant="outline"
                compact
                style={styles.flex}
                disabled={savingEdit}
                onPress={() => setEditOpen(false)}
              />
              <FieldButton
                label="Simpan"
                compact
                style={styles.flex}
                loading={savingEdit}
                onPress={() => void handleSaveEdit()}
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
  centerScreen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  content: { padding: 16, gap: 12, paddingBottom: 36 },
  card: { borderRadius: RADII.lg, padding: 14, gap: 8 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowGap: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  codeBig: { fontSize: 22, fontWeight: '900', letterSpacing: 0.5 },
  typeBadge: {
    borderRadius: RADII.pill,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  typeBadgeText: { fontSize: 11, fontWeight: '800' },
  locName: { fontSize: 16, fontWeight: '800' },
  metaSub: { fontSize: 13 },
  qrStrip: {
    borderRadius: RADII.md,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  qrText: { fontSize: 12, fontWeight: '700' },
  actionsStack: { gap: 8, marginTop: 4 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  searchBox: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 8 },
  listStack: { gap: 8 },
  itemCard: { borderRadius: RADII.lg, padding: 12, gap: 8 },
  itemHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  titleTagsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 4 },
  primaryTag: {
    borderRadius: RADII.pill,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  primaryTagText: { fontSize: 10, fontWeight: '800' },
  itemName: { fontSize: 14, fontWeight: '800' },
  itemSub: { fontSize: 12, marginTop: 2 },
  noteLine: { fontSize: 12, fontWeight: '700', marginTop: 3 },
  stockPill: {
    minWidth: 74,
    borderRadius: RADII.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
    alignItems: 'center',
  },
  stockVal: { fontSize: 16, fontWeight: '900' },
  stockUnit: { fontSize: 11, fontWeight: '700' },
  stockSub: { fontSize: 10, marginTop: 2 },
  itemActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 16,
    paddingTop: 8,
  },
  inlineBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 4 },
  inlineBtnText: { fontSize: 12, fontWeight: '800' },
  muted: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
  errorTitle: { fontSize: 17, fontWeight: '800', textAlign: 'center' },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  modalTitle: { fontSize: 16, fontWeight: '800' },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBody: { flex: 1, padding: 16, gap: 10 },
  input: {
    minHeight: 46,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
  },
  addText: { fontSize: 13, fontWeight: '800' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    padding: 18,
  },
  editCard: { borderRadius: RADII.xl, padding: 16, gap: 8 },
  fieldLabel: { fontSize: 12, fontWeight: '700' },
  chipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  smallChip: { borderRadius: RADII.pill, paddingHorizontal: 10, paddingVertical: 6 },
  smallChipText: { fontSize: 12, fontWeight: '700' },
});

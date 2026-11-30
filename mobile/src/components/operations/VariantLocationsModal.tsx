import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { mobileApi } from '../../services/apiClient';
import { FieldButton } from '../ui/FieldButton';
import {
  WarehouseBarcodeScanner,
  type ScannedCodeResult,
} from '../scanner/WarehouseBarcodeScanner';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { parseWarehouseDeepLink } from '../../utils/deepLink';
import { triggerFieldFeedback } from '../../utils/feedback';
import { getLocationTypeLabel } from '../../utils/locationLabelPdf';
import type { VariantLocationTag, WarehouseLocationItem } from '../../types';

interface VariantLocationsModalProps {
  visible: boolean;
  variantId: string;
  variantTitle: string;
  currentLocations: VariantLocationTag[];
  initialMode?: 'manage' | 'move';
  initialFromLocationId?: string;
  onClose: () => void;
  onSaved?: (locations: VariantLocationTag[]) => void;
}

interface SelectedDraft {
  location_id: string;
  is_primary: boolean;
  placement_note: string;
}

export const VariantLocationsModal: React.FC<VariantLocationsModalProps> = ({
  visible,
  variantId,
  variantTitle,
  currentLocations,
  initialMode = 'manage',
  initialFromLocationId,
  onClose,
  onSaved,
}) => {
  const { colors } = useAppTheme();
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<'manage' | 'move'>(initialMode);
  const [searchText, setSearchText] = useState('');
  const [selectedMap, setSelectedMap] = useState<Record<string, SelectedDraft>>({});
  const [fromLocationId, setFromLocationId] = useState('');
  const [toLocationId, setToLocationId] = useState('');
  const [moveNote, setMoveNote] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const { data: locationsData, isLoading } = useQuery({
    queryKey: ['warehouse-locations-active-picker'],
    queryFn: () => mobileApi.getWarehouseLocations({ isActive: true, limit: 200 }),
    enabled: visible,
  });

  const activeLocations = useMemo(() => locationsData?.items || [], [locationsData?.items]);

  useEffect(() => {
    if (!visible) return;
    setMode(initialMode);
    setSearchText('');

    const draft: Record<string, SelectedDraft> = {};
    for (const loc of currentLocations || []) {
      draft[loc.location_id] = {
        location_id: loc.location_id,
        is_primary: Boolean(loc.is_primary),
        placement_note: loc.placement_note || '',
      };
    }
    setSelectedMap(draft);

    const defaultFrom =
      initialFromLocationId ||
      currentLocations.find((l) => l.is_primary)?.location_id ||
      currentLocations[0]?.location_id ||
      '';
    setFromLocationId(defaultFrom);
    setToLocationId('');
    setMoveNote(
      currentLocations.find((l) => l.location_id === defaultFrom)?.placement_note || ''
    );
  }, [visible, currentLocations, initialMode, initialFromLocationId]);

  const filteredLocations = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return activeLocations;
    return activeLocations.filter(
      (loc) =>
        loc.code.toLowerCase().includes(q) ||
        loc.name.toLowerCase().includes(q) ||
        (loc.zone_group || '').toLowerCase().includes(q)
    );
  }, [activeLocations, searchText]);

  const selectedCount = Object.keys(selectedMap).length;

  const toggleSelectLocation = (loc: WarehouseLocationItem) => {
    triggerFieldFeedback('tap');
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (next[loc.id]) {
        const wasPrimary = next[loc.id].is_primary;
        delete next[loc.id];
        if (wasPrimary) {
          const firstRemaining = Object.keys(next)[0];
          if (firstRemaining) {
            next[firstRemaining] = { ...next[firstRemaining], is_primary: true };
          }
        }
      } else {
        const isFirst = Object.keys(next).length === 0;
        next[loc.id] = {
          location_id: loc.id,
          is_primary: isFirst,
          placement_note: '',
        };
      }
      return next;
    });
  };

  const setPrimaryLocation = (locationId: string) => {
    triggerFieldFeedback('tap');
    setSelectedMap((prev) => {
      if (!prev[locationId]) return prev;
      const next: Record<string, SelectedDraft> = {};
      for (const key of Object.keys(prev)) {
        next[key] = { ...prev[key], is_primary: key === locationId };
      }
      return next;
    });
  };

  const updatePlacementNote = (locationId: string, text: string) => {
    setSelectedMap((prev) => {
      if (!prev[locationId]) return prev;
      return {
        ...prev,
        [locationId]: { ...prev[locationId], placement_note: text },
      };
    });
  };

  const handleScanLocationQr = (result: ScannedCodeResult) => {
    setScannerOpen(false);
    const raw = result.data.trim();
    if (!raw) return;

    const parsed = parseWarehouseDeepLink(raw);
    const targetCode = (parsed?.type === 'location' ? parsed.code : raw).trim().toUpperCase();

    const matched = activeLocations.find(
      (loc) => loc.code.toUpperCase() === targetCode || loc.id === raw
    );
    if (!matched) {
      triggerFieldFeedback('warning');
      Alert.alert(
        'Lokasi Tidak Ditemukan',
        `Kode lokasi "${targetCode}" tidak ditemukan pada daftar lokasi aktif.`
      );
      return;
    }

    triggerFieldFeedback('success');
    if (mode === 'move') {
      if (matched.id === fromLocationId) {
        Alert.alert('Lokasi Sama', 'Lokasi tujuan hasil scan sama dengan lokasi asal.');
        return;
      }
      setToLocationId(matched.id);
    } else {
      setSelectedMap((prev) => {
        if (prev[matched.id]) return prev;
        const isFirst = Object.keys(prev).length === 0;
        return {
          ...prev,
          [matched.id]: {
            location_id: matched.id,
            is_primary: isFirst,
            placement_note: '',
          },
        };
      });
    }
  };

  const invalidateLocationQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['variant-detail', variantId] }),
      queryClient.invalidateQueries({ queryKey: ['warehouse-locations-list'] }),
      queryClient.invalidateQueries({ queryKey: ['warehouse-locations-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['warehouse-location-detail'] }),
    ]);
  };

  const handleSaveManage = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const payload = {
        locations: Object.values(selectedMap).map((d) => ({
          location_id: d.location_id,
          is_primary: d.is_primary,
          placement_note: d.placement_note.trim() ? d.placement_note.trim() : null,
        })),
      };
      const res = await mobileApi.syncVariantLocations(variantId, payload);
      await invalidateLocationQueries();
      triggerFieldFeedback('success');
      onSaved?.(res.locations);
      onClose();
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Menyimpan Lokasi', err?.message || 'Terjadi kesalahan saat menyimpan.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveMove = async () => {
    if (submitting) return;
    if (!fromLocationId) {
      Alert.alert('Pilih Lokasi Asal', 'Silakan pilih lokasi asal varian.');
      return;
    }
    if (!toLocationId) {
      Alert.alert('Pilih Lokasi Tujuan', 'Silakan pilih atau scan QR lokasi tujuan.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await mobileApi.moveVariantLocation(variantId, {
        from_location_id: fromLocationId,
        to_location_id: toLocationId,
        placement_note: moveNote.trim() ? moveNote.trim() : null,
      });
      await invalidateLocationQueries();
      triggerFieldFeedback('success');
      onSaved?.(res.locations);
      onClose();
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Memindahkan Lokasi', err?.message || 'Terjadi kesalahan saat memindahkan.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
        {/* Header */}
        <View
          style={[
            styles.header,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.border,
              borderBottomWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.flex}>
            <Text style={[styles.headerTitle, { color: colors.text }]}>Atur Lokasi Rak / Zona</Text>
            <Text style={[styles.headerSub, { color: colors.textSecondary }]} numberOfLines={1}>
              {variantTitle}
            </Text>
          </View>
          <Pressable
            onPress={onClose}
            style={[
              styles.closeBtn,
              { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
            ]}
          >
            <Ionicons name="close" size={22} color={colors.text} />
          </Pressable>
        </View>

        <View style={styles.body}>
          {/* Mode Switcher */}
          <View style={styles.modeRow}>
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                setMode('manage');
              }}
              style={[
                styles.modeBtn,
                {
                  backgroundColor: mode === 'manage' ? colors.primary : colors.surface,
                  borderColor: mode === 'manage' ? colors.primary : colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Text
                style={[
                  styles.modeBtnText,
                  { color: mode === 'manage' ? colors.primaryText : colors.text },
                ]}
              >
                Multi-Lokasi ({selectedCount})
              </Text>
            </Pressable>
            <Pressable
              disabled={currentLocations.length === 0}
              onPress={() => {
                triggerFieldFeedback('tap');
                setMode('move');
              }}
              style={[
                styles.modeBtn,
                {
                  backgroundColor: mode === 'move' ? colors.primary : colors.surface,
                  borderColor: mode === 'move' ? colors.primary : colors.border,
                  borderWidth: colors.borderWidth,
                  opacity: currentLocations.length === 0 ? 0.45 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.modeBtnText,
                  { color: mode === 'move' ? colors.primaryText : colors.text },
                ]}
              >
                Pindah Lokasi (Move)
              </Text>
            </Pressable>
          </View>

          {/* Search + Scan QR Rak */}
          <View style={styles.searchRow}>
            <View
              style={[
                styles.searchBox,
                styles.flex,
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
                placeholder="Cari kode rak / nama zona..."
                placeholderTextColor={colors.textMuted}
                style={[styles.searchInput, { color: colors.text }]}
              />
            </View>
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                setScannerOpen(true);
              }}
              style={[
                styles.scanBtn,
                {
                  backgroundColor: colors.primarySoft,
                  borderColor: colors.primaryBorder,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons name="qr-code-outline" size={22} color={colors.primary} />
            </Pressable>
          </View>

          {isLoading ? (
            <View style={styles.centerBox}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={[styles.muted, { color: colors.textMuted }]}>
                Memuat daftar lokasi gudang...
              </Text>
            </View>
          ) : mode === 'manage' ? (
            <ScrollView contentContainerStyle={styles.listStack} keyboardShouldPersistTaps="handled">
              {filteredLocations.length === 0 ? (
                <Text style={[styles.muted, { color: colors.textSecondary, paddingVertical: 20 }]}>
                  Belum ada lokasi aktif yang cocok. Buat lokasi baru dari menu Lokasi Rak / Zona.
                </Text>
              ) : (
                filteredLocations.map((loc) => {
                  const selected = selectedMap[loc.id];
                  return (
                    <View
                      key={loc.id}
                      style={[
                        styles.locCard,
                        {
                          backgroundColor: selected ? colors.primarySoft : colors.surface,
                          borderColor: selected ? colors.primary : colors.border,
                          borderWidth: colors.borderWidth,
                        },
                      ]}
                    >
                      <Pressable
                        onPress={() => toggleSelectLocation(loc)}
                        style={styles.locCardTop}
                      >
                        <Ionicons
                          name={selected ? 'checkbox' : 'square-outline'}
                          size={24}
                          color={selected ? colors.primary : colors.textMuted}
                        />
                        <View style={styles.flex}>
                          <Text style={[styles.locCode, { color: colors.text }]}>
                            {loc.code} • {loc.name}
                          </Text>
                          <Text style={[styles.locMeta, { color: colors.textSecondary }]}>
                            {getLocationTypeLabel(loc.location_type)}
                            {loc.zone_group ? ` • ${loc.zone_group}` : ''}
                          </Text>
                        </View>
                        {selected ? (
                          <Pressable
                            onPress={() => setPrimaryLocation(loc.id)}
                            style={[
                              styles.starPill,
                              {
                                backgroundColor: selected.is_primary
                                  ? colors.primary
                                  : colors.surface,
                                borderColor: colors.primary,
                              },
                            ]}
                          >
                            <Ionicons
                              name={selected.is_primary ? 'star' : 'star-outline'}
                              size={14}
                              color={selected.is_primary ? colors.primaryText : colors.primary}
                            />
                            <Text
                              style={[
                                styles.starText,
                                {
                                  color: selected.is_primary
                                    ? colors.primaryText
                                    : colors.primary,
                                },
                              ]}
                            >
                              {selected.is_primary ? 'Utama' : 'Set Utama'}
                            </Text>
                          </Pressable>
                        ) : null}
                      </Pressable>

                      {selected ? (
                        <TextInput
                          value={selected.placement_note}
                          onChangeText={(txt) => updatePlacementNote(loc.id, txt)}
                          placeholder="Catatan penempatan (mis. Tingkat 2 Kiri / Palet Bawah)"
                          placeholderTextColor={colors.textMuted}
                          style={[
                            styles.noteInput,
                            {
                              backgroundColor: colors.surface,
                              borderColor: colors.border,
                              borderWidth: colors.borderWidth,
                              color: colors.text,
                            },
                          ]}
                          maxLength={160}
                        />
                      ) : null}
                    </View>
                  );
                })
              )}
            </ScrollView>
          ) : (
            <ScrollView contentContainerStyle={styles.listStack} keyboardShouldPersistTaps="handled">
              <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
                1. Pilih Lokasi Asal
              </Text>
              <View style={styles.chipsWrap}>
                {currentLocations.map((loc) => {
                  const active = fromLocationId === loc.location_id;
                  return (
                    <Pressable
                      key={loc.location_id}
                      onPress={() => {
                        triggerFieldFeedback('tap');
                        setFromLocationId(loc.location_id);
                        setMoveNote(loc.placement_note || '');
                        if (toLocationId === loc.location_id) setToLocationId('');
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
                          { color: active ? colors.primaryText : colors.text },
                        ]}
                      >
                        {loc.is_primary ? '★ ' : ''}
                        {loc.code}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[styles.sectionLabel, { color: colors.textSecondary, marginTop: 8 }]}>
                2. Pilih / Scan QR Lokasi Tujuan
              </Text>
              {filteredLocations
                .filter((loc) => loc.id !== fromLocationId)
                .map((loc) => {
                  const active = toLocationId === loc.id;
                  return (
                    <Pressable
                      key={loc.id}
                      onPress={() => {
                        triggerFieldFeedback('tap');
                        setToLocationId(loc.id);
                      }}
                      style={[
                        styles.locCard,
                        {
                          backgroundColor: active ? colors.successSoft : colors.surface,
                          borderColor: active ? colors.success : colors.border,
                          borderWidth: colors.borderWidth,
                        },
                      ]}
                    >
                      <View style={styles.locCardTop}>
                        <Ionicons
                          name={active ? 'radio-button-on' : 'radio-button-off'}
                          size={22}
                          color={active ? colors.success : colors.textMuted}
                        />
                        <View style={styles.flex}>
                          <Text style={[styles.locCode, { color: colors.text }]}>
                            {loc.code} • {loc.name}
                          </Text>
                          <Text style={[styles.locMeta, { color: colors.textSecondary }]}>
                            {getLocationTypeLabel(loc.location_type)}
                            {loc.zone_group ? ` • ${loc.zone_group}` : ''}
                          </Text>
                        </View>
                      </View>
                    </Pressable>
                  );
                })}

              <Text style={[styles.sectionLabel, { color: colors.textSecondary, marginTop: 8 }]}>
                3. Catatan Penempatan di Lokasi Baru (Opsional)
              </Text>
              <TextInput
                value={moveNote}
                onChangeText={setMoveNote}
                placeholder="Mis. Dipindah ke Palet Belakang 2"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.noteInput,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
                maxLength={160}
              />
            </ScrollView>
          )}

          {/* Footer Submit */}
          <View style={styles.footer}>
            {mode === 'manage' ? (
              <FieldButton
                label={`Simpan Penempatan (${selectedCount} Lokasi)`}
                loading={submitting}
                icon={<Ionicons name="checkmark-circle-outline" size={20} color={colors.primaryText} />}
                onPress={() => void handleSaveManage()}
              />
            ) : (
              <FieldButton
                label="Pindahkan ke Lokasi Tujuan"
                variant="success"
                loading={submitting}
                disabled={!fromLocationId || !toLocationId}
                icon={<Ionicons name="swap-horizontal-outline" size={20} color="#ffffff" />}
                onPress={() => void handleSaveMove()}
              />
            )}
          </View>
        </View>

        <WarehouseBarcodeScanner
          visible={scannerOpen}
          title="Scan QR Lokasi Rak / Zona"
          subtitle="Scan stiker QR rak untuk langsung memilih lokasi"
          onClose={() => setScannerOpen(false)}
          onScanned={handleScanLocationQr}
        />
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  headerTitle: { fontSize: 17, fontWeight: '800' },
  headerSub: { fontSize: 13, marginTop: 2 },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, padding: 16, gap: 10 },
  modeRow: { flexDirection: 'row', gap: 8 },
  modeBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: RADII.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  modeBtnText: { fontSize: 13, fontWeight: '800' },
  searchRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  searchBox: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 8 },
  scanBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  muted: { fontSize: 13, textAlign: 'center' },
  listStack: { gap: 8, paddingBottom: 16 },
  sectionLabel: { fontSize: 12, fontWeight: '800' },
  chipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 38,
    borderRadius: RADII.pill,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  chipText: { fontSize: 13, fontWeight: '800' },
  locCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 8,
  },
  locCardTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  locCode: { fontSize: 14, fontWeight: '800' },
  locMeta: { fontSize: 12, marginTop: 2 },
  starPill: {
    borderRadius: RADII.pill,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  starText: { fontSize: 11, fontWeight: '800' },
  noteInput: {
    minHeight: 42,
    borderRadius: RADII.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
  },
  footer: { paddingTop: 6 },
});

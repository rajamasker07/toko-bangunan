import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { mobileApi } from '../../src/services/apiClient';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { flattenCategoryTree } from '../../src/utils/unitConversion';
import type { StockOpnameScopeType } from '../../src/types';

const SCOPE_OPTIONS: Array<{
  key: StockOpnameScopeType;
  label: string;
  desc: string;
  icon: keyof typeof Ionicons.glyphMap;
}> = [
  {
    key: 'CATEGORY',
    label: 'Per Kategori',
    desc: 'Otomatis memuat semua varian aktif dalam kategori beserta subkategorinya.',
    icon: 'folder-open-outline',
  },
  {
    key: 'ZONE',
    label: 'Per Zona / Area',
    desc: 'Tentukan nama area fisik (mis. Rak Pipa B1), opsional filter kategori atau scan di lokasi.',
    icon: 'location-outline',
  },
  {
    key: 'LOW_STOCK',
    label: 'Stok Kritis',
    desc: 'Fokus audit pada seluruh varian aktif yang stoknya menipis atau habis.',
    icon: 'trending-down-outline',
  },
  {
    key: 'CUSTOM',
    label: 'Manual / Scan Bebas',
    desc: 'Mulai sesi kosong lalu tambahkan barang dengan scan kamera atau pencarian.',
    icon: 'scan-outline',
  },
];

const QUICK_ZONE_SUGGESTIONS = [
  'Gudang Depan - Rak Utama',
  'Area Semen & Mortar',
  'Rak Pipa PVC & Fitting',
  'Area Besi & Baja Ringan',
  'Lorong Cat & Pelapis',
  'Area Pasir / Curah',
];

export default function CreateStockOpnameScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { activeSiteId } = useActiveSite();
  const { colors } = useAppTheme();

  const [scopeType, setScopeType] = useState<StockOpnameScopeType>('CATEGORY');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('');
  const [zoneName, setZoneName] = useState('');
  const [title, setTitle] = useState('');
  const [isBlindCount, setIsBlindCount] = useState(true);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const { data: categoryTree, isLoading: categoriesLoading } = useQuery({
    queryKey: ['categories-tree'],
    queryFn: () => mobileApi.getCategoriesTree(),
  });

  const flatCategories = useMemo(
    () => flattenCategoryTree(categoryTree || []),
    [categoryTree]
  );

  const selectedCategoryName = useMemo(
    () => flatCategories.find((c) => c.id === selectedCategoryId)?.name || '',
    [flatCategories, selectedCategoryId]
  );

  const handleCreate = async () => {
    if (submitting) return;

    if (scopeType === 'CATEGORY' && !selectedCategoryId) {
      Alert.alert('Pilih Kategori', 'Silakan pilih kategori produk terlebih dahulu.');
      return;
    }
    if (scopeType === 'ZONE' && !zoneName.trim()) {
      Alert.alert('Isi Nama Zona', 'Silakan isi nama zona atau area gudang yang akan dihitung.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await mobileApi.createOpnameSession({
        site_id: activeSiteId || undefined,
        scope_type: scopeType,
        title: title.trim() || undefined,
        category_id:
          scopeType === 'CATEGORY' || (scopeType === 'ZONE' && selectedCategoryId)
            ? selectedCategoryId
            : undefined,
        zone_name: scopeType === 'ZONE' ? zoneName.trim() : undefined,
        is_blind_count: isBlindCount,
        notes: notes.trim() || undefined,
      });

      triggerFieldFeedback('success');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['stock-opnames-list'] }),
        queryClient.invalidateQueries({ queryKey: ['stock-opnames-summary'] }),
      ]);

      router.replace(`/opname/${created.id}` as any);
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Membuat Sesi', err?.message || 'Tidak dapat membuat sesi stock opname.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {/* 1. Pilih Cakupan Cycle Count */}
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
          1. Cakupan Sesi Opname (Cycle Count)
        </Text>
        <View style={styles.scopeGrid}>
          {SCOPE_OPTIONS.map((opt) => {
            const active = scopeType === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setScopeType(opt.key);
                }}
                style={[
                  styles.scopeOption,
                  {
                    backgroundColor: active ? colors.primarySoft : colors.surfaceAlt,
                    borderColor: active ? colors.primary : colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <View style={styles.scopeOptionHeader}>
                  <Ionicons
                    name={opt.icon}
                    size={20}
                    color={active ? colors.primary : colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.scopeLabel,
                      { color: active ? colors.primary : colors.text },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </View>
                <Text style={[styles.scopeDesc, { color: colors.textSecondary }]}>
                  {opt.desc}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* 2. Target Zona / Kategori */}
      {scopeType === 'ZONE' ? (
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
            2. Nama Zona / Area Fisik Gudang
          </Text>
          <TextInput
            value={zoneName}
            onChangeText={setZoneName}
            placeholder="Mis. Rak Pipa PVC B1 / Area Semen"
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
            maxLength={120}
          />
          <View style={styles.chipsWrap}>
            {QUICK_ZONE_SUGGESTIONS.map((z) => (
              <Pressable
                key={z}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setZoneName(z);
                }}
                style={[
                  styles.quickChip,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text style={[styles.quickChipText, { color: colors.textSecondary }]}>{z}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {scopeType === 'CATEGORY' || scopeType === 'ZONE' ? (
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
            {scopeType === 'CATEGORY'
              ? '2. Pilih Kategori Produk (Wajib)'
              : 'Filter Kategori Awal (Opsional)'}
          </Text>
          {scopeType === 'ZONE' ? (
            <Text style={[styles.helperText, { color: colors.textMuted }]}>
              Kosongkan bila ingin mulai sesi kosong lalu scan barang langsung di zona tersebut.
            </Text>
          ) : null}

          {categoriesLoading ? (
            <ActivityIndicator color={colors.primary} style={{ marginVertical: 12 }} />
          ) : (
            <View style={styles.chipsWrap}>
              {scopeType === 'ZONE' ? (
                <Pressable
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setSelectedCategoryId('');
                  }}
                  style={[
                    styles.catChip,
                    {
                      backgroundColor: !selectedCategoryId ? colors.primary : colors.surfaceAlt,
                      borderColor: !selectedCategoryId ? colors.primary : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.catChipText,
                      { color: !selectedCategoryId ? colors.primaryText : colors.text },
                    ]}
                  >
                    Tanpa Filter (Scan di Zona)
                  </Text>
                </Pressable>
              ) : null}
              {flatCategories.map((cat) => {
                const active = selectedCategoryId === cat.id;
                return (
                  <Pressable
                    key={cat.id}
                    onPress={() => {
                      triggerFieldFeedback('tap');
                      setSelectedCategoryId(cat.id);
                    }}
                    style={[
                      styles.catChip,
                      {
                        backgroundColor: active ? colors.primary : colors.surfaceAlt,
                        borderColor: active ? colors.primary : colors.border,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.catChipText,
                        { color: active ? colors.primaryText : colors.text },
                      ]}
                    >
                      {cat.depth > 0 ? `${'  '.repeat(cat.depth)}↳ ` : ''}
                      {cat.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>
      ) : null}

      {/* 3. Blind Count & Detail Sesi */}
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
          3. Mode Hitung & Keterangan Sesi
        </Text>

        <View
          style={[
            styles.blindToggleBox,
            {
              backgroundColor: isBlindCount ? colors.infoSoft : colors.surfaceAlt,
              borderColor: isBlindCount ? colors.infoBorder : colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.flex}>
            <Text style={[styles.blindTitle, { color: isBlindCount ? colors.info : colors.text }]}>
              Mode Blind Count (Disarankan)
            </Text>
            <Text style={[styles.blindDesc, { color: colors.textSecondary }]}>
              Sembunyikan angka stok sistem dari staf gudang selama penghitungan fisik agar hasil
              audit objektif.
            </Text>
          </View>
          <Switch
            value={isBlindCount}
            onValueChange={(val) => {
              triggerFieldFeedback('tap');
              setIsBlindCount(val);
            }}
            trackColor={{ false: colors.border, true: colors.info }}
          />
        </View>

        <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 12 }]}>
          Judul Sesi (Opsional — otomatis jika dikosongkan)
        </Text>
        <TextInput
          value={title}
          onChangeText={setTitle}
          placeholder={
            scopeType === 'CATEGORY' && selectedCategoryName
              ? `Opname Kategori ${selectedCategoryName}`
              : scopeType === 'ZONE' && zoneName.trim()
                ? `Opname Zona ${zoneName.trim()}`
                : 'Mis. Cycle Count Mingguan Gudang Depan'
          }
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
          maxLength={180}
        />

        <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 12 }]}>
          Catatan Sesi (Opsional)
        </Text>
        <TextInput
          value={notes}
          onChangeText={setNotes}
          placeholder="Instruksi khusus atau nama shift penghitung..."
          placeholderTextColor={colors.textMuted}
          style={[
            styles.input,
            styles.multiline,
            {
              backgroundColor: colors.surfaceAlt,
              borderColor: colors.border,
              borderWidth: colors.borderWidth,
              color: colors.text,
            },
          ]}
          multiline
          maxLength={1000}
        />
      </View>

      <FieldButton
        label="Mulai Sesi Opname"
        icon={<Ionicons name="play-circle-outline" size={22} color={colors.primaryText} />}
        loading={submitting}
        onPress={handleCreate}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 36 },
  card: {
    borderRadius: RADII.lg,
    padding: 14,
    gap: 8,
  },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  helperText: { fontSize: 12, lineHeight: 17 },
  scopeGrid: { gap: 8, marginTop: 4 },
  scopeOption: {
    borderRadius: RADII.md,
    padding: 12,
    gap: 4,
  },
  scopeOptionHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  scopeLabel: { fontSize: 14, fontWeight: '800' },
  scopeDesc: { fontSize: 12, lineHeight: 17 },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  multiline: {
    minHeight: 76,
    textAlignVertical: 'top',
  },
  chipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  quickChip: {
    borderRadius: RADII.pill,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  quickChipText: { fontSize: 12, fontWeight: '600' },
  catChip: {
    minHeight: 38,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    justifyContent: 'center',
  },
  catChipText: { fontSize: 13, fontWeight: '700' },
  blindToggleBox: {
    borderRadius: RADII.md,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  blindTitle: { fontSize: 14, fontWeight: '800' },
  blindDesc: { fontSize: 12, lineHeight: 17, marginTop: 2 },
  fieldLabel: { fontSize: 12, fontWeight: '700' },
});

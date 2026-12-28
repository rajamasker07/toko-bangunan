import React, { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatQty, formatRupiah } from '@sahabat/shared/format';
import { getBaseUnit } from '@sahabat/shared/unit-conversion';
import type {
  CatalogProduct,
  CatalogVariant,
  CatalogVariantUnit,
  StorageSite,
} from '../types';
import {
  buildVariantSiteStockRows,
  summarizeTotalAvailableStock,
} from '../utils/siteStock';

interface VariantPickerModalProps {
  visible: boolean;
  product: CatalogProduct | null;
  sites: StorageSite[];
  selectedVariantId?: string;
  canAddToOrder?: boolean;
  onClose: () => void;
  onSelectVariant: (variant: CatalogVariant) => void;
  onAddToCart?: (params: {
    product: CatalogProduct;
    variant: CatalogVariant;
    unit?: CatalogVariantUnit;
    qtyUnit?: number;
  }) => void;
}

export const VariantPickerModal: React.FC<VariantPickerModalProps> = ({
  visible,
  product,
  sites,
  selectedVariantId,
  canAddToOrder = false,
  onClose,
  onSelectVariant,
  onAddToCart,
}) => {
  const [search, setSearch] = useState('');
  const [selectedAttrs, setSelectedAttrs] = useState<Record<string, string>>({});

  useEffect(() => {
    if (visible) {
      setSearch('');
      setSelectedAttrs({});
    }
  }, [visible, product?.id]);

  const variants = product?.variants || [];

  const attributeGroups = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const v of variants) {
      if (!v.attributes) continue;
      for (const [key, rawVal] of Object.entries(v.attributes)) {
        const val = typeof rawVal === 'string' ? rawVal.trim() : '';
        if (!key.trim() || !val) continue;
        if (!map.has(key)) map.set(key, new Set<string>());
        map.get(key)!.add(val);
      }
    }
    return Array.from(map.entries())
      .map(([key, vals]) => ({
        key,
        values: Array.from(vals).sort((a, b) => a.localeCompare(b, 'id')),
      }))
      .sort((a, b) => a.key.localeCompare(b.key, 'id'));
  }, [variants]);

  const filteredVariants = useMemo(() => {
    const q = search.trim().toLowerCase();
    return variants.filter((v) => {
      for (const [attrKey, attrVal] of Object.entries(selectedAttrs)) {
        if (!attrVal) continue;
        const vAttr = v.attributes?.[attrKey];
        if (!vAttr || vAttr.trim().toLowerCase() !== attrVal.toLowerCase()) {
          return false;
        }
      }
      if (!q) return true;
      const inName = v.variant_name.toLowerCase().includes(q);
      const inSku = (v.sku || '').toLowerCase().includes(q);
      const inAttrs = v.attributes
        ? Object.values(v.attributes).some((val) =>
            String(val || '').toLowerCase().includes(q)
          )
        : false;
      return inName || inSku || inAttrs;
    });
  }, [variants, selectedAttrs, search]);

  const activeFilterCount = Object.values(selectedAttrs).filter(Boolean).length;

  const toggleAttr = (key: string, val: string) => {
    setSelectedAttrs((prev) => ({
      ...prev,
      [key]: prev[key] === val ? '' : val,
    }));
  };

  if (!visible || !product) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title} numberOfLines={2}>
                Pilih Varian — {product.name}
              </Text>
              <Text style={styles.subtitle}>
                {filteredVariants.length} dari {variants.length} varian
                {activeFilterCount > 0 ? ` • ${activeFilterCount} filter aktif` : ''}
              </Text>
            </View>
            <Pressable onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color="#0f172a" />
            </Pressable>
          </View>

          <View style={styles.filterSection}>
            <View style={styles.searchWrap}>
              <Ionicons name="search" size={18} color="#64748b" />
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder="Cari warna, ukuran, nama varian, atau SKU..."
                placeholderTextColor="#94a3b8"
                style={styles.searchInput}
              />
              {search ? (
                <Pressable onPress={() => setSearch('')}>
                  <Ionicons name="close-circle" size={18} color="#94a3b8" />
                </Pressable>
              ) : null}
            </View>

            {attributeGroups.length > 0 ? (
              <View style={styles.attrGroupsWrap}>
                {attributeGroups.map((group) => (
                  <View key={group.key} style={styles.attrGroupRow}>
                    <Text style={styles.attrGroupLabel}>{group.key}</Text>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.attrChipsRow}
                    >
                      {group.values.map((val) => {
                        const active = selectedAttrs[group.key] === val;
                        return (
                          <Pressable
                            key={val}
                            onPress={() => toggleAttr(group.key, val)}
                            style={[styles.attrChip, active && styles.attrChipActive]}
                          >
                            <Text
                              style={[
                                styles.attrChipText,
                                active && styles.attrChipTextActive,
                              ]}
                            >
                              {val}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </View>
                ))}
                {activeFilterCount > 0 ? (
                  <Pressable
                    onPress={() => setSelectedAttrs({})}
                    style={styles.resetFilterBtn}
                  >
                    <Ionicons name="refresh-outline" size={14} color="#b91c1c" />
                    <Text style={styles.resetFilterText}>Reset Filter Atribut</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>

          <FlatList
            data={filteredVariants}
            keyExtractor={(v) => v.id}
            contentContainerStyle={styles.listContent}
            renderItem={({ item: v }) => {
              const isSelected = v.id === selectedVariantId;
              const units = v.units || [];
              const baseUnit = getBaseUnit(units) || units[0];
              const baseUnitName = baseUnit?.unit_name || 'Unit';
              const rows = buildVariantSiteStockRows(v, sites);
              const { totalAvailable, hasUnverified } = summarizeTotalAvailableStock(rows);
              const isOut = !hasUnverified && totalAvailable <= 0;
              const attrPairs = v.attributes
                ? Object.entries(v.attributes).filter(([, val]) => Boolean(val))
                : [];

              return (
                <View
                  style={[
                    styles.variantRow,
                    isSelected && styles.variantRowSelected,
                  ]}
                >
                  <Pressable
                    onPress={() => {
                      onSelectVariant(v);
                      if (!onAddToCart) {
                        onClose();
                      }
                    }}
                    style={styles.variantInfo}
                  >
                    <Text style={styles.variantName}>{v.variant_name}</Text>
                    <Text style={styles.variantMeta}>SKU: {v.sku || '-'}</Text>
                    {attrPairs.length > 0 ? (
                      <View style={styles.inlineAttrRow}>
                        {attrPairs.map(([k, val]) => (
                          <View key={k} style={styles.inlineAttrTag}>
                            <Text style={styles.inlineAttrText}>
                              {k}: {val}
                            </Text>
                          </View>
                        ))}
                      </View>
                    ) : null}
                    <View style={styles.stockPriceRow}>
                      <Text
                        style={[
                          styles.stockText,
                          isOut && styles.stockTextOut,
                          hasUnverified && styles.stockTextUnverified,
                        ]}
                      >
                        Sisa Stok Bebas: {formatQty(totalAvailable)} {baseUnitName}
                      </Text>
                      {baseUnit ? (
                        <Text style={styles.priceText}>
                          {formatRupiah(baseUnit.sell_price)} / {baseUnit.unit_name}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>

                  {onAddToCart ? (
                    <Pressable
                      disabled={!canAddToOrder}
                      onPress={() => {
                        onSelectVariant(v);
                        onAddToCart({
                          product,
                          variant: v,
                          unit: baseUnit,
                          qtyUnit: 1,
                        });
                        onClose();
                      }}
                      style={[
                        styles.addBtn,
                        !canAddToOrder && styles.addBtnDisabled,
                      ]}
                    >
                      <Ionicons
                        name="add-circle-outline"
                        size={18}
                        color={!canAddToOrder ? '#94a3b8' : '#ffffff'}
                      />
                      <Text
                        style={[
                          styles.addBtnText,
                          !canAddToOrder && { color: '#94a3b8' },
                        ]}
                      >
                        Pilih &amp; Tambah
                      </Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      onPress={() => {
                        onSelectVariant(v);
                        onClose();
                      }}
                      style={styles.selectBtn}
                    >
                      <Text style={styles.selectBtnText}>
                        {isSelected ? 'Aktif' : 'Pilih'}
                      </Text>
                    </Pressable>
                  )}
                </View>
              );
            }}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Ionicons name="color-filter-outline" size={34} color="#94a3b8" />
                <Text style={styles.emptyTitle}>Varian tidak ditemukan</Text>
                <Text style={styles.emptySub}>
                  Coba ubah filter atribut atau kata kunci pencarian.
                </Text>
              </View>
            }
          />
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  sheet: {
    width: '100%',
    maxWidth: 720,
    maxHeight: '88%',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: '#f8fafc',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  title: { fontSize: 17, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 12, color: '#64748b', marginTop: 2 },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterSection: {
    padding: 14,
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#ffffff',
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 44,
    backgroundColor: '#f8fafc',
  },
  searchInput: { flex: 1, fontSize: 14, color: '#0f172a' },
  attrGroupsWrap: { gap: 8 },
  attrGroupRow: { gap: 5 },
  attrGroupLabel: { fontSize: 12, fontWeight: '800', color: '#334155' },
  attrChipsRow: { flexDirection: 'row', gap: 6 },
  attrChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  attrChipActive: { backgroundColor: '#0f172a', borderColor: '#0f172a' },
  attrChipText: { fontSize: 13, fontWeight: '700', color: '#334155' },
  attrChipTextActive: { color: '#ffffff' },
  resetFilterBtn: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#fee2e2',
  },
  resetFilterText: { fontSize: 12, fontWeight: '700', color: '#b91c1c' },
  listContent: { padding: 14, gap: 10 },
  variantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
  },
  variantRowSelected: { borderColor: '#d97706', borderWidth: 2, backgroundColor: '#fffbeb' },
  variantInfo: { flex: 1, gap: 4 },
  variantName: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  variantMeta: { fontSize: 12, color: '#64748b' },
  inlineAttrRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 2 },
  inlineAttrTag: {
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  inlineAttrText: { fontSize: 11, fontWeight: '700', color: '#475569' },
  stockPriceRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 4,
  },
  stockText: { fontSize: 13, fontWeight: '800', color: '#047857' },
  stockTextOut: { color: '#b91c1c' },
  stockTextUnverified: { color: '#b45309' },
  priceText: { fontSize: 13, fontWeight: '800', color: '#0f172a' },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#d97706',
    borderRadius: 10,
    paddingHorizontal: 14,
    minHeight: 44,
  },
  addBtnDisabled: { backgroundColor: '#e2e8f0' },
  addBtnText: { fontSize: 13, fontWeight: '800', color: '#ffffff' },
  selectBtn: {
    backgroundColor: '#0f172a',
    borderRadius: 10,
    paddingHorizontal: 14,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectBtnText: { fontSize: 13, fontWeight: '800', color: '#ffffff' },
  emptyBox: { alignItems: 'center', padding: 32, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: '#334155' },
  emptySub: { fontSize: 13, color: '#64748b', textAlign: 'center' },
});

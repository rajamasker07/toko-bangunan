import React, { useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { FieldButton } from '../ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { flattenCategoryTree } from '../../utils/unitConversion';
import { triggerFieldFeedback } from '../../utils/feedback';
import type { BrandItem, CategoryTreeNode } from '../../types';

interface CatalogFilterModalProps {
  visible: boolean;
  categories: CategoryTreeNode[];
  brands: BrandItem[];
  selectedCategoryId: string;
  selectedBrand: string;
  onClose: () => void;
  onApply: (next: { categoryId: string; brand: string }) => void;
}

export const CatalogFilterModal: React.FC<CatalogFilterModalProps> = ({
  visible,
  categories,
  brands,
  selectedCategoryId,
  selectedBrand,
  onClose,
  onApply,
}) => {
  const { colors } = useAppTheme();
  const [activeTab, setActiveTab] = useState<'category' | 'brand'>('category');
  const [draftCategoryId, setDraftCategoryId] = useState(selectedCategoryId);
  const [draftBrand, setDraftBrand] = useState(selectedBrand);
  const [filterQuery, setFilterQuery] = useState('');

  React.useEffect(() => {
    if (visible) {
      setDraftCategoryId(selectedCategoryId);
      setDraftBrand(selectedBrand);
      setFilterQuery('');
    }
  }, [visible, selectedCategoryId, selectedBrand]);

  const flatCategories = useMemo(() => flattenCategoryTree(categories), [categories]);

  const filteredCategories = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return flatCategories;
    return flatCategories.filter((c) => c.name.toLowerCase().includes(q));
  }, [flatCategories, filterQuery]);

  const filteredBrands = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return brands;
    return brands.filter((b) => b.name.toLowerCase().includes(q));
  }, [brands, filterQuery]);

  const handleReset = () => {
    triggerFieldFeedback('tap');
    setDraftCategoryId('');
    setDraftBrand('');
    onApply({ categoryId: '', brand: '' });
    onClose();
  };

  const handleApply = () => {
    triggerFieldFeedback('tap');
    onApply({ categoryId: draftCategoryId, brand: draftBrand });
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={[styles.root, { backgroundColor: colors.bg }]}>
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
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: colors.text }]}>Filter Kategori & Merek</Text>
            <Text style={[styles.subtitle, { color: colors.textMuted }]}>
              Saring material bangunan secara presisi
            </Text>
          </View>
          <Pressable
            onPress={onClose}
            style={[
              styles.iconBtn,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="close" size={22} color={colors.text} />
          </Pressable>
        </View>

        {/* Switcher Tab: Kategori / Merek */}
        <View style={[styles.tabRow, { backgroundColor: colors.surface, borderBottomColor: colors.border, borderBottomWidth: colors.borderWidth }]}>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setActiveTab('category');
              setFilterQuery('');
            }}
            style={[
              styles.tabPill,
              {
                backgroundColor: activeTab === 'category' ? colors.primary : colors.surfaceAlt,
                borderColor: activeTab === 'category' ? colors.primary : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons
              name="git-branch-outline"
              size={18}
              color={activeTab === 'category' ? colors.primaryText : colors.text}
            />
            <Text
              style={[
                styles.tabText,
                { color: activeTab === 'category' ? colors.primaryText : colors.text },
              ]}
            >
              Kategori {draftCategoryId ? '(1)' : `(${flatCategories.length})`}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setActiveTab('brand');
              setFilterQuery('');
            }}
            style={[
              styles.tabPill,
              {
                backgroundColor: activeTab === 'brand' ? colors.primary : colors.surfaceAlt,
                borderColor: activeTab === 'brand' ? colors.primary : colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons
              name="pricetag-outline"
              size={18}
              color={activeTab === 'brand' ? colors.primaryText : colors.text}
            />
            <Text
              style={[
                styles.tabText,
                { color: activeTab === 'brand' ? colors.primaryText : colors.text },
              ]}
            >
              Merek {draftBrand ? '(1)' : `(${brands.length})`}
            </Text>
          </Pressable>
        </View>

        {/* Search inside modal */}
        <View style={styles.searchWrap}>
          <View
            style={[
              styles.searchBox,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="search" size={18} color={colors.textMuted} />
            <TextInput
              value={filterQuery}
              onChangeText={setFilterQuery}
              placeholder={
                activeTab === 'category' ? 'Cari nama kategori...' : 'Cari nama merek...'
              }
              placeholderTextColor={colors.textMuted}
              style={[styles.searchInput, { color: colors.text }]}
            />
            {filterQuery ? (
              <Pressable onPress={() => setFilterQuery('')} hitSlop={8}>
                <Ionicons name="close-circle" size={18} color={colors.textMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Option List */}
        {activeTab === 'category' ? (
          <FlatList
            data={filteredCategories}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            ListHeaderComponent={
              <Pressable
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setDraftCategoryId('');
                }}
                style={[
                  styles.optionRow,
                  {
                    backgroundColor: !draftCategoryId ? colors.primarySoft : colors.surface,
                    borderColor: !draftCategoryId ? colors.primaryBorder : colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.optionText,
                    { color: !draftCategoryId ? colors.primary : colors.text },
                  ]}
                >
                  Semua Kategori
                </Text>
                {!draftCategoryId ? (
                  <Ionicons name="checkmark-circle" size={22} color={colors.primary} />
                ) : null}
              </Pressable>
            }
            renderItem={({ item }) => {
              const selected = draftCategoryId === item.id;
              return (
                <Pressable
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setDraftCategoryId(selected ? '' : item.id);
                  }}
                  style={[
                    styles.optionRow,
                    {
                      marginLeft: Math.min(item.depth, 3) * 16,
                      backgroundColor: selected ? colors.primarySoft : colors.surface,
                      borderColor: selected ? colors.primaryBorder : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={styles.optionLabelWrap}>
                    {item.depth > 0 ? (
                      <Ionicons name="return-down-forward" size={15} color={colors.textMuted} />
                    ) : (
                      <Ionicons
                        name={item.hasChildren ? 'folder-open-outline' : 'cube-outline'}
                        size={17}
                        color={selected ? colors.primary : colors.textSecondary}
                      />
                    )}
                    <Text
                      style={[
                        styles.optionText,
                        { color: selected ? colors.primary : colors.text },
                      ]}
                      numberOfLines={1}
                    >
                      {item.name}
                    </Text>
                  </View>
                  {selected ? (
                    <Ionicons name="checkmark-circle" size={22} color={colors.primary} />
                  ) : null}
                </Pressable>
              );
            }}
            ListEmptyComponent={
              <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                Kategori tidak ditemukan.
              </Text>
            }
          />
        ) : (
          <FlatList
            data={filteredBrands}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            ListHeaderComponent={
              <Pressable
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setDraftBrand('');
                }}
                style={[
                  styles.optionRow,
                  {
                    backgroundColor: !draftBrand ? colors.primarySoft : colors.surface,
                    borderColor: !draftBrand ? colors.primaryBorder : colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.optionText,
                    { color: !draftBrand ? colors.primary : colors.text },
                  ]}
                >
                  Semua Merek
                </Text>
                {!draftBrand ? (
                  <Ionicons name="checkmark-circle" size={22} color={colors.primary} />
                ) : null}
              </Pressable>
            }
            renderItem={({ item }) => {
              const selected = draftBrand.toLowerCase() === item.name.toLowerCase();
              return (
                <Pressable
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setDraftBrand(selected ? '' : item.name);
                  }}
                  style={[
                    styles.optionRow,
                    {
                      backgroundColor: selected ? colors.primarySoft : colors.surface,
                      borderColor: selected ? colors.primaryBorder : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={styles.optionLabelWrap}>
                    <Text
                      style={[
                        styles.optionText,
                        { color: selected ? colors.primary : colors.text },
                      ]}
                      numberOfLines={1}
                    >
                      {item.name}
                    </Text>
                    {typeof item.product_count === 'number' ? (
                      <View style={[styles.countBadge, { backgroundColor: colors.surfaceAlt }]}>
                        <Text style={[styles.countText, { color: colors.textMuted }]}>
                          {item.product_count}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  {selected ? (
                    <Ionicons name="checkmark-circle" size={22} color={colors.primary} />
                  ) : null}
                </Pressable>
              );
            }}
            ListEmptyComponent={
              <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                Merek tidak ditemukan.
              </Text>
            }
          />
        )}

        {/* Footer Buttons */}
        <View
          style={[
            styles.footer,
            {
              backgroundColor: colors.surface,
              borderTopColor: colors.border,
              borderTopWidth: colors.borderWidth,
            },
          ]}
        >
          <FieldButton
            label="Reset"
            variant="outline"
            onPress={handleReset}
            style={{ flex: 1 }}
          />
          <FieldButton
            label="Terapkan Filter"
            onPress={handleApply}
            style={{ flex: 2 }}
          />
        </View>
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  title: { fontSize: 17, fontWeight: '800' },
  subtitle: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  iconBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 10,
  },
  tabPill: {
    flex: 1,
    minHeight: 46,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
  },
  tabText: { fontSize: 13, fontWeight: '800' },
  searchWrap: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 6,
  },
  searchBox: {
    minHeight: 48,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    paddingVertical: 8,
  },
  listContent: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
  },
  optionRow: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  optionLabelWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  optionText: {
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  countBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: RADII.pill,
  },
  countText: {
    fontSize: 11,
    fontWeight: '800',
  },
  emptyText: {
    textAlign: 'center',
    paddingVertical: 28,
    fontSize: 13,
    fontWeight: '600',
  },
  footer: {
    flexDirection: 'row',
    padding: 16,
    gap: 10,
  },
});

import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { formatQty } from '../../utils/decimal';
import {
  getCatalogDisplayVariants,
  type CatalogSegment,
} from '../../utils/unitConversion';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { triggerFieldFeedback } from '../../utils/feedback';
import type { CatalogProductItem } from '../../types';

interface ProductSearchCardProps {
  product: CatalogProductItem;
  segment: CatalogSegment;
  activeSiteId?: string | null;
  onSelectVariant: (variantId: string) => void;
}

export const ProductSearchCard: React.FC<ProductSearchCardProps> = ({
  product,
  segment,
  activeSiteId,
  onSelectVariant,
}) => {
  const { colors } = useAppTheme();
  const variants = getCatalogDisplayVariants(product, segment, activeSiteId);
  const singleVariant = variants.length === 1 ? variants[0] : null;
  const hasOutBadge = activeSiteId
    ? variants.some((v) => v.isOutOfStock)
    : Boolean(product.has_out_of_stock);
  const hasLowBadge = activeSiteId
    ? variants.some((v) => v.isLowStock)
    : Boolean(product.has_low_stock);

  const renderMatchBadge = () => {
    if (!product.match_type) return null;
    if (product.match_type === 'exact') {
      return (
        <View style={[styles.badge, { backgroundColor: colors.successSoft, borderColor: colors.successBorder }]}>
          <Text style={[styles.badgeText, { color: colors.success }]}>Cocok Persis</Text>
        </View>
      );
    }
    if (product.match_type === 'hybrid' || product.match_type === 'semantic') {
      const pct =
        typeof product.similarity_score === 'number'
          ? ` ${Math.round(product.similarity_score * 100)}%`
          : '';
      return (
        <View style={[styles.badge, { backgroundColor: colors.infoSoft, borderColor: colors.infoBorder }]}>
          <Ionicons name="sparkles" size={11} color={colors.info} />
          <Text style={[styles.badgeText, { color: colors.info }]}>
            {product.match_type === 'hybrid' ? `AI Hybrid${pct}` : `AI Semantik${pct}`}
          </Text>
        </View>
      );
    }
    return null;
  };

  const handleOpenVariant = (variantId: string) => {
    triggerFieldFeedback('tap');
    onSelectVariant(variantId);
  };

  const cardInner = (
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
      {/* Product Header */}
      <View style={styles.topRow}>
        <View style={styles.titleBlock}>
          <Text style={[styles.productName, { color: colors.text }]} numberOfLines={2}>
            {product.name}
          </Text>
          <Text style={[styles.metaLine, { color: colors.textMuted }]} numberOfLines={1}>
            {[product.category_name, product.brand].filter(Boolean).join(' • ') || 'Material Bangunan'}
          </Text>
        </View>
        {singleVariant ? (
          <Ionicons name="chevron-forward" size={20} color={colors.textMuted} />
        ) : null}
      </View>

      {/* Badges Row */}
      <View style={styles.badgesRow}>
        {renderMatchBadge()}
        {product.has_unbarcoded_variant ? (
          <View style={[styles.badge, { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}>
            <Ionicons name="layers-outline" size={11} color={colors.primary} />
            <Text style={[styles.badgeText, { color: colors.primary }]}>Curah / Non-Barcode</Text>
          </View>
        ) : null}
        {hasOutBadge ? (
          <View style={[styles.badge, { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder }]}>
            <Text style={[styles.badgeText, { color: colors.danger }]}>Ada Varian Habis</Text>
          </View>
        ) : hasLowBadge ? (
          <View style={[styles.badge, { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder }]}>
            <Text style={[styles.badgeText, { color: colors.warning }]}>Stok Menipis</Text>
          </View>
        ) : null}
      </View>

      {/* Single Variant Compact Summary OR Multi-Variant Tappable List */}
      {singleVariant ? (
        <View
          style={[
            styles.singleStockStrip,
            {
              backgroundColor: colors.surfaceAlt,
              borderColor: singleVariant.isOutOfStock
                ? colors.dangerBorder
                : singleVariant.isLowStock
                  ? colors.warningBorder
                  : colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={{ flex: 1 }}>
            <Text style={[styles.skuText, { color: colors.textSecondary }]} numberOfLines={1}>
              SKU: {singleVariant.variant.sku}
              {singleVariant.variant.barcode ? ` • ${singleVariant.variant.barcode}` : ' • Tanpa Barcode'}
            </Text>
            {singleVariant.reservedStock > 0 ? (
              <Text style={[styles.reservedNote, { color: colors.warning }]}>
                Ditahan Titipan: {formatQty(singleVariant.reservedStock)} {singleVariant.baseUnitName}
              </Text>
            ) : null}
          </View>
          <View style={styles.stockRight}>
            <Text
              style={[
                styles.stockNum,
                {
                  color: singleVariant.isOutOfStock
                    ? colors.danger
                    : singleVariant.isLowStock
                      ? colors.warning
                      : colors.success,
                },
              ]}
            >
              {formatQty(singleVariant.availableStock)} {singleVariant.baseUnitName}
            </Text>
            <Text style={[styles.stockSubLabel, { color: colors.textMuted }]}>
              Bebas Jual (Fisik {formatQty(singleVariant.currentStock)})
            </Text>
          </View>
        </View>
      ) : (
        <View style={styles.variantList}>
          {variants.slice(0, 6).map((item) => {
            const stockColor = item.isOutOfStock
              ? colors.danger
              : item.isLowStock
                ? colors.warning
                : colors.success;
            const stripBg = item.isOutOfStock
              ? colors.dangerSoft
              : item.isLowStock
                ? colors.warningSoft
                : colors.surfaceAlt;
            const stripBorder = item.isOutOfStock
              ? colors.dangerBorder
              : item.isLowStock
                ? colors.warningBorder
                : colors.border;

            return (
              <Pressable
                key={item.variant.id}
                onPress={() => handleOpenVariant(item.variant.id)}
                style={({ pressed }) => [
                  styles.variantRow,
                  {
                    backgroundColor: stripBg,
                    borderColor: stripBorder,
                    borderWidth: colors.borderWidth,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={[styles.variantName, { color: colors.text }]} numberOfLines={1}>
                    {item.variant.variant_name}
                  </Text>
                  <Text style={[styles.skuText, { color: colors.textMuted }]} numberOfLines={1}>
                    {item.variant.sku}
                    {item.isUnbarcoded ? ' • Curah' : item.variant.barcode ? ` • ${item.variant.barcode}` : ''}
                  </Text>
                </View>

                <View style={styles.stockRight}>
                  <Text style={[styles.variantStockVal, { color: stockColor }]}>
                    {item.isOutOfStock
                      ? 'HABIS (0)'
                      : `${formatQty(item.availableStock)} ${item.baseUnitName}`}
                  </Text>
                  {item.reservedStock > 0 ? (
                    <Text style={[styles.stockSubLabel, { color: colors.warning }]}>
                      Ditahan {formatQty(item.reservedStock)}
                    </Text>
                  ) : null}
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </Pressable>
            );
          })}
          {variants.length > 6 ? (
            <Text style={[styles.moreVariantsHint, { color: colors.textMuted }]}>
              +{variants.length - 6} varian lainnya (ketik spesifikasi lebih rinci di kolom cari)
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );

  if (singleVariant) {
    return (
      <Pressable
        onPress={() => handleOpenVariant(singleVariant.variant.id)}
        style={({ pressed }) => ({ opacity: pressed ? 0.9 : 1 })}
      >
        {cardInner}
      </Pressable>
    );
  }

  return cardInner;
};

const styles = StyleSheet.create({
  card: {
    borderRadius: RADII.xl,
    padding: 14,
    gap: 10,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  titleBlock: { flex: 1 },
  productName: {
    fontSize: 15,
    fontWeight: '800',
    lineHeight: 20,
  },
  metaLine: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  badgesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  singleStockStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: RADII.lg,
    gap: 10,
  },
  skuText: {
    fontSize: 11,
    fontWeight: '600',
  },
  reservedNote: {
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
  },
  stockRight: {
    alignItems: 'flex-end',
  },
  stockNum: {
    fontSize: 15,
    fontWeight: '900',
  },
  stockSubLabel: {
    fontSize: 10,
    fontWeight: '600',
  },
  variantList: {
    gap: 8,
  },
  variantRow: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  variantName: {
    fontSize: 14,
    fontWeight: '800',
  },
  variantStockVal: {
    fontSize: 13,
    fontWeight: '900',
  },
  moreVariantsHint: {
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
    paddingTop: 2,
  },
});

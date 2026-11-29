import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { formatQty, parseDecimal } from '../../utils/decimal';
import { formatSignedQtyChange, getMovementMeta } from '../../utils/movementLabels';
import { RADII } from '../../theme/tokens';
import type { StockMovementItem } from '../../types';

interface MovementAuditCardProps {
  movement: StockMovementItem;
  onPress?: () => void;
  compact?: boolean;
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const MovementAuditCard: React.FC<MovementAuditCardProps> = ({
  movement,
  onPress,
  compact = false,
}) => {
  const { colors } = useAppTheme();
  const meta = getMovementMeta(movement.movement_type);
  const deltaNum = parseDecimal(movement.quantity_change, 0);

  const toneColor =
    meta.tone === 'success'
      ? colors.success
      : meta.tone === 'danger'
        ? colors.danger
        : meta.tone === 'warning'
          ? colors.warning
          : meta.tone === 'info'
            ? colors.info
            : colors.primary;

  const toneBg =
    meta.tone === 'success'
      ? colors.successSoft
      : meta.tone === 'danger'
        ? colors.dangerSoft
        : meta.tone === 'warning'
          ? colors.warningSoft
          : meta.tone === 'info'
            ? colors.infoSoft
            : colors.primarySoft;

  const toneBorder =
    meta.tone === 'success'
      ? colors.successBorder
      : meta.tone === 'danger'
        ? colors.dangerBorder
        : meta.tone === 'warning'
          ? colors.warningBorder
          : meta.tone === 'info'
            ? colors.infoBorder
            : colors.primaryBorder;

  const actorDisplay = movement.created_by || movement.created_by_username || 'Sistem';
  const roleTag = movement.created_by_role ? ` (${movement.created_by_role})` : '';

  const content = (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.surface,
          borderColor: colors.border,
          borderWidth: colors.borderWidth,
          padding: compact ? 12 : 14,
        },
      ]}
    >
      <View style={styles.topRow}>
        <View style={[styles.typeBadge, { backgroundColor: toneBg, borderColor: toneBorder }]}>
          <Ionicons name={meta.icon} size={13} color={toneColor} />
          <Text style={[styles.typeText, { color: toneColor }]}>{meta.shortLabel}</Text>
        </View>
        <Text style={[styles.timeText, { color: colors.textMuted }]}>
          {formatShortTime(movement.created_at)}
        </Text>
      </View>

      <View style={styles.mainRow}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.productTitle, { color: colors.text }]} numberOfLines={1}>
            {movement.product_name}
          </Text>
          <Text style={[styles.variantSub, { color: colors.textSecondary }]} numberOfLines={1}>
            {movement.variant_name}
            {movement.variant_sku ? ` • ${movement.variant_sku}` : ''}
          </Text>
        </View>

        <View style={styles.qtyBlock}>
          <Text
            style={[
              styles.deltaText,
              {
                color:
                  deltaNum > 0
                    ? colors.success
                    : deltaNum < 0
                      ? colors.danger
                      : colors.textSecondary,
              },
            ]}
          >
            {formatSignedQtyChange(movement.quantity_change)}
          </Text>
          <Text style={[styles.transitionText, { color: colors.textMuted }]}>
            {formatQty(movement.previous_stock)} → {formatQty(movement.current_stock)}
          </Text>
        </View>
      </View>

      {movement.notes ? (
        <Text
          style={[styles.notesText, { color: colors.textSecondary }]}
          numberOfLines={compact ? 2 : 3}
        >
          {movement.notes}
        </Text>
      ) : null}

      <View style={[styles.footerRow, { borderTopColor: colors.border }]}>
        <View style={styles.actorWrap}>
          <Ionicons name="person-circle-outline" size={14} color={colors.textMuted} />
          <Text style={[styles.footerText, { color: colors.textMuted }]} numberOfLines={1}>
            {actorDisplay}
            {roleTag}
          </Text>
        </View>
        {movement.reference_no ? (
          <Text style={[styles.refText, { color: colors.primary }]} numberOfLines={1}>
            Ref: {movement.reference_no}
          </Text>
        ) : null}
      </View>
    </View>
  );

  if (onPress) {
    return (
      <Pressable onPress={onPress} style={({ pressed }) => ({ opacity: pressed ? 0.88 : 1 })}>
        {content}
      </Pressable>
    );
  }

  return content;
};

const styles = StyleSheet.create({
  card: {
    borderRadius: RADII.xl,
    gap: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  typeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  typeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  timeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  mainRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  productTitle: {
    fontSize: 14,
    fontWeight: '800',
  },
  variantSub: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 1,
  },
  qtyBlock: {
    alignItems: 'flex-end',
  },
  deltaText: {
    fontSize: 17,
    fontWeight: '900',
  },
  transitionText: {
    fontSize: 11,
    fontWeight: '700',
  },
  notesText: {
    fontSize: 12,
    lineHeight: 17,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    paddingTop: 7,
    gap: 8,
  },
  actorWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flex: 1,
  },
  footerText: {
    fontSize: 11,
    fontWeight: '700',
  },
  refText: {
    fontSize: 11,
    fontWeight: '800',
  },
});

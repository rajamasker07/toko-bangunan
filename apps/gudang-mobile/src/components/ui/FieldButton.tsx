import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { triggerFieldFeedback } from '../../utils/feedback';

export type FieldButtonVariant = 'primary' | 'secondary' | 'danger' | 'outline' | 'success';

export interface FieldButtonProps {
  label: string;
  onPress: () => void;
  variant?: FieldButtonVariant;
  disabled?: boolean;
  loading?: boolean;
  icon?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  compact?: boolean;
  accessibilityLabel?: string;
}

/**
 * Tombol standar medan gudang (F2): tinggi minimal 52dp (>= 48dp),
 * kontras tinggi, nyaman ditekan dengan sarung tangan, dan feedback haptik instan.
 */
export const FieldButton: React.FC<FieldButtonProps> = ({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  loading = false,
  icon,
  style,
  compact = false,
  accessibilityLabel,
}) => {
  const { colors } = useAppTheme();
  const isDisabled = disabled || loading;

  const getPalette = () => {
    switch (variant) {
      case 'primary':
        return {
          bg: colors.primary,
          border: colors.primary,
          text: colors.primaryText,
        };
      case 'success':
        return {
          bg: colors.success,
          border: colors.success,
          text: '#ffffff',
        };
      case 'danger':
        return {
          bg: colors.danger,
          border: colors.danger,
          text: '#ffffff',
        };
      case 'secondary':
        return {
          bg: colors.surfaceAlt,
          border: colors.borderStrong,
          text: colors.text,
        };
      case 'outline':
      default:
        return {
          bg: 'transparent',
          border: colors.borderStrong,
          text: colors.text,
        };
    }
  };

  const p = getPalette();

  const handlePress = () => {
    if (isDisabled) return;
    triggerFieldFeedback('tap');
    onPress();
  };

  return (
    <Pressable
      onPress={handlePress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || label}
      style={({ pressed }) => [
        styles.button,
        {
          minHeight: compact ? MIN_TOUCH_SIZE : 54,
          backgroundColor: p.bg,
          borderColor: p.border,
          borderWidth: colors.borderWidth,
          opacity: isDisabled ? 0.5 : pressed ? 0.84 : 1,
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={p.text} />
      ) : (
        <View style={styles.content}>
          {icon ? <View style={styles.iconWrap}>{icon}</View> : null}
          <Text style={[styles.label, { color: p.text }]} numberOfLines={1}>
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  button: {
    borderRadius: RADII.lg,
    paddingHorizontal: 16,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconWrap: {
    marginRight: 8,
  },
  label: {
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
});

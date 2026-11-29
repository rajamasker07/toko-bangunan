import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { RADII } from '../../theme/tokens';
import { triggerFieldFeedback } from '../../utils/feedback';

export interface PinKeypadProps {
  value: string;
  maxLength?: number;
  onChange: (nextPin: string) => void;
  onBiometricPress?: () => void;
  showBiometric?: boolean;
  disabled?: boolean;
}

const ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
] as const;

/**
 * Keypad PIN besar ramah sarung tangan (tombol >= 58dp) untuk Quick PIN / Biometrik shift.
 */
export const PinKeypad: React.FC<PinKeypadProps> = ({
  value,
  maxLength = 6,
  onChange,
  onBiometricPress,
  showBiometric = false,
  disabled = false,
}) => {
  const { colors } = useAppTheme();

  const handleDigit = (digit: string) => {
    if (disabled || value.length >= maxLength) return;
    triggerFieldFeedback('tap');
    onChange(`${value}${digit}`);
  };

  const handleBackspace = () => {
    if (disabled || value.length === 0) return;
    triggerFieldFeedback('tap');
    onChange(value.slice(0, -1));
  };

  return (
    <View style={styles.container}>
      {/* PIN Dot Indicators */}
      <View style={styles.dotsRow}>
        {Array.from({ length: maxLength }).map((_, idx) => {
          const filled = idx < value.length;
          return (
            <View
              key={idx}
              style={[
                styles.dot,
                {
                  borderColor: filled ? colors.primary : colors.borderStrong,
                  backgroundColor: filled ? colors.primary : 'transparent',
                },
              ]}
            />
          );
        })}
      </View>

      {/* Numeric Rows */}
      <View style={styles.grid}>
        {ROWS.map((row, rowIdx) => (
          <View key={rowIdx} style={styles.row}>
            {row.map((digit) => (
              <Pressable
                key={digit}
                onPress={() => handleDigit(digit)}
                disabled={disabled}
                style={({ pressed }) => [
                  styles.key,
                  {
                    backgroundColor: pressed ? colors.primarySoft : colors.surface,
                    borderColor: colors.borderStrong,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text style={[styles.keyText, { color: colors.text }]}>{digit}</Text>
              </Pressable>
            ))}
          </View>
        ))}

        {/* Bottom Row: Biometric / Clear, 0, Backspace */}
        <View style={styles.row}>
          {showBiometric && onBiometricPress ? (
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                onBiometricPress();
              }}
              disabled={disabled}
              accessibilityLabel="Buka kunci dengan biometrik"
              style={({ pressed }) => [
                styles.key,
                {
                  backgroundColor: pressed ? colors.primarySoft : colors.surfaceAlt,
                  borderColor: colors.primaryBorder,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons name="finger-print" size={28} color={colors.primary} />
            </Pressable>
          ) : (
            <Pressable
              onPress={() => {
                if (disabled || value.length === 0) return;
                triggerFieldFeedback('tap');
                onChange('');
              }}
              disabled={disabled}
              style={({ pressed }) => [
                styles.key,
                {
                  backgroundColor: pressed ? colors.surfaceAlt : colors.surface,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Text style={[styles.actionText, { color: colors.textMuted }]}>Hapus</Text>
            </Pressable>
          )}

          <Pressable
            onPress={() => handleDigit('0')}
            disabled={disabled}
            style={({ pressed }) => [
              styles.key,
              {
                backgroundColor: pressed ? colors.primarySoft : colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.keyText, { color: colors.text }]}>0</Text>
          </Pressable>

          <Pressable
            onPress={handleBackspace}
            disabled={disabled}
            accessibilityLabel="Hapus satu digit"
            style={({ pressed }) => [
              styles.key,
              {
                backgroundColor: pressed ? colors.dangerSoft : colors.surfaceAlt,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="backspace-outline" size={26} color={colors.text} />
          </Pressable>
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    width: '100%',
    maxWidth: 320,
    alignSelf: 'center',
    gap: 20,
  },
  dotsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 14,
  },
  dot: {
    width: 16,
    height: 16,
    borderRadius: 999,
    borderWidth: 2,
  },
  grid: {
    gap: 10,
  },
  row: {
    flexDirection: 'row',
    gap: 10,
  },
  key: {
    flex: 1,
    minHeight: 60,
    borderRadius: RADII.xl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyText: {
    fontSize: 24,
    fontWeight: '800',
  },
  actionText: {
    fontSize: 13,
    fontWeight: '700',
  },
});

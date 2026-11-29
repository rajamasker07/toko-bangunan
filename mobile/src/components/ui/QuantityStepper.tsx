import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { addQty, clampQty, parseDecimal, roundQty } from '../../utils/decimal';
import { triggerFieldFeedback } from '../../utils/feedback';

export interface QuantityStepperProps {
  value: number;
  onChange: (nextValue: number) => void;
  min?: number;
  max?: number;
  unitLabel?: string;
  label?: string;
}

/**
 * Keypad stepper cepat medan gudang (F2): -10, -1, input manual, +1, +10
 * dengan tombol sentuh besar (>= 48dp) dan kalkulasi desimal 2 digit anti floating-point drift.
 */
export const QuantityStepper: React.FC<QuantityStepperProps> = ({
  value,
  onChange,
  min = 0,
  max = 999999,
  unitLabel,
  label,
}) => {
  const { colors } = useAppTheme();
  const [textValue, setTextValue] = useState<string>(String(roundQty(value)));

  useEffect(() => {
    const parsed = parseDecimal(textValue, Number.NaN);
    if (parsed !== roundQty(value)) {
      setTextValue(String(roundQty(value)));
    }
  }, [value]);

  const applyDelta = (delta: number) => {
    const next = clampQty(addQty(value, delta), min, max);
    triggerFieldFeedback('tap');
    onChange(next);
    setTextValue(String(next));
  };

  const handleTextChange = (raw: string) => {
    const sanitized = raw.replace(/[^0-9.,]/g, '');
    setTextValue(sanitized);
    if (sanitized.trim() === '') {
      onChange(clampQty(0, min, max));
      return;
    }
    const parsed = parseDecimal(sanitized, value);
    onChange(clampQty(parsed, min, max));
  };

  const steps: Array<{ delta: number; label: string; isNegative: boolean }> = [
    { delta: -10, label: '-10', isNegative: true },
    { delta: -1, label: '-1', isNegative: true },
    { delta: 1, label: '+1', isNegative: false },
    { delta: 10, label: '+10', isNegative: false },
  ];

  return (
    <View style={styles.wrapper}>
      {label ? (
        <Text style={[styles.label, { color: colors.textSecondary }]}>
          {label}
          {unitLabel ? ` (${unitLabel})` : ''}
        </Text>
      ) : null}

      <View style={styles.row}>
        {steps.slice(0, 2).map((step) => (
          <Pressable
            key={step.label}
            onPress={() => applyDelta(step.delta)}
            accessibilityRole="button"
            accessibilityLabel={`Kurangi ${Math.abs(step.delta)}`}
            style={({ pressed }) => [
              styles.stepBtn,
              {
                backgroundColor: colors.dangerSoft,
                borderColor: colors.dangerBorder,
                borderWidth: colors.borderWidth,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            <Text style={[styles.stepBtnText, { color: colors.danger }]}>{step.label}</Text>
          </Pressable>
        ))}

        <View
          style={[
            styles.inputWrap,
            {
              backgroundColor: colors.surface,
              borderColor: colors.borderStrong,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <TextInput
            value={textValue}
            onChangeText={handleTextChange}
            keyboardType="decimal-pad"
            selectTextOnFocus
            style={[styles.input, { color: colors.text }]}
            accessibilityLabel="Jumlah kuantitas"
          />
          {unitLabel ? (
            <Text style={[styles.unitSuffix, { color: colors.textMuted }]} numberOfLines={1}>
              {unitLabel}
            </Text>
          ) : null}
        </View>

        {steps.slice(2).map((step) => (
          <Pressable
            key={step.label}
            onPress={() => applyDelta(step.delta)}
            accessibilityRole="button"
            accessibilityLabel={`Tambah ${step.delta}`}
            style={({ pressed }) => [
              styles.stepBtn,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.successBorder,
                borderWidth: colors.borderWidth,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            <Text style={[styles.stepBtnText, { color: colors.success }]}>{step.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    gap: 6,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepBtn: {
    minWidth: MIN_TOUCH_SIZE,
    minHeight: MIN_TOUCH_SIZE + 4,
    paddingHorizontal: 8,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: {
    fontSize: 15,
    fontWeight: '800',
  },
  inputWrap: {
    flex: 1,
    minHeight: MIN_TOUCH_SIZE + 4,
    borderRadius: RADII.lg,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    width: '100%',
    textAlign: 'center',
    fontSize: 18,
    fontWeight: '800',
    paddingVertical: 4,
  },
  unitSuffix: {
    fontSize: 10,
    fontWeight: '700',
    marginTop: -2,
    marginBottom: 2,
  },
});

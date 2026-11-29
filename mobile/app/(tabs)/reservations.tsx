import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../src/context/ThemeContext';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { RADII } from '../../src/theme/tokens';
import { triggerFieldFeedback } from '../../src/utils/feedback';

export default function ReservationsTabScreen() {
  const router = useRouter();
  const { colors } = useAppTheme();
  const [ticketCode, setTicketCode] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleOpenTicket = async () => {
    const clean = ticketCode.trim().toUpperCase();
    if (!clean) {
      setErrorMsg('Masukkan kode tiket titipan, contoh: TTP-20261128-ABCD');
      await triggerFieldFeedback('warning');
      return;
    }
    setErrorMsg(null);
    await triggerFieldFeedback('tap');
    router.push(`/r/${encodeURIComponent(clean)}` as any);
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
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
        <Text style={[styles.title, { color: colors.text }]}>
          Buka Tiket Titip Barang (`TTP-...`)
        </Text>
        <Text style={[styles.sub, { color: colors.textMuted }]}>
          Terhubung langsung ke endpoint `/api/v1/reservations/by-code/:code` dan skema QR{' '}
          `udsahabat://r/:code`. Daftar antrean & alur serah terima lengkap akan ditambahkan pada
          Issue #14.
        </Text>

        <TextInput
          value={ticketCode}
          onChangeText={setTicketCode}
          autoCapitalize="characters"
          autoCorrect={false}
          onSubmitEditing={handleOpenTicket}
          placeholder="TTP-20261128-XXXX"
          placeholderTextColor={colors.textMuted}
          style={[
            styles.input,
            {
              backgroundColor: colors.surfaceAlt,
              borderColor: colors.borderStrong,
              borderWidth: colors.borderWidth,
              color: colors.text,
            },
          ]}
        />

        <FieldButton
          label="Buka Detail Tiket"
          onPress={handleOpenTicket}
          icon={<Ionicons name="ticket-outline" size={20} color={colors.primaryText} />}
        />

        {errorMsg ? (
          <Text style={[styles.errorText, { color: colors.danger }]}>{errorMsg}</Text>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 14 },
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 12,
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
  },
  sub: {
    fontSize: 13,
    lineHeight: 19,
  },
  input: {
    minHeight: 52,
    borderRadius: RADII.lg,
    paddingHorizontal: 14,
    fontSize: 15,
    fontWeight: '700',
  },
  errorText: {
    fontSize: 13,
    fontWeight: '700',
  },
});

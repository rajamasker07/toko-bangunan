import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi } from '../../src/services/apiClient';
import { parseWarehouseDeepLink } from '../../src/utils/deepLink';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { RADII } from '../../src/theme/tokens';
import type { BarcodeLookupPayload } from '../../src/types';

export default function ScanLookupScreen() {
  const router = useRouter();
  const { colors } = useAppTheme();

  useWarehouseKeepAwake('gudang-scan-screen', true);

  const [codeInput, setCodeInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [ambiguousResult, setAmbiguousResult] = useState<BarcodeLookupPayload | null>(null);

  const handleLookup = async () => {
    const trimmed = codeInput.trim();
    if (!trimmed) {
      setErrorMsg('Masukkan barcode, kode tiket TTP-..., atau tautan QR udsahabat://');
      await triggerFieldFeedback('warning');
      return;
    }

    setErrorMsg(null);
    setAmbiguousResult(null);

    // 1. Cek apakah input adalah deep link QR (udsahabat://v/:id, udsahabat://r/:code, atau TTP-...)
    const parsedLink = parseWarehouseDeepLink(trimmed);
    if (parsedLink) {
      await triggerFieldFeedback('success');
      router.push(parsedLink.route as any);
      return;
    }

    // 2. Lookup barcode instan ke endpoint Issue #11
    setSearching(true);
    try {
      const res = await mobileApi.getProductByBarcode(trimmed);
      await triggerFieldFeedback('success');

      if (!res.is_ambiguous && res.matched_variant_id) {
        router.push(`/v/${encodeURIComponent(res.matched_variant_id)}` as any);
        return;
      }
      setAmbiguousResult(res);
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setErrorMsg(err?.message || 'Barcode tidak ditemukan di katalog.');
    } finally {
      setSearching(false);
    }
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
          Lookup Cepat Barcode & QR Deep Link
        </Text>
        <Text style={[styles.sub, { color: colors.textMuted }]}>
          Terhubung ke endpoint instan `/api/v1/products/by-barcode/:code` & skema QR{' '}
          `udsahabat://v/:id`. Pemindaian kamera `expo-camera` akan ditambahkan pada Issue #13.
        </Text>

        <TextInput
          value={codeInput}
          onChangeText={setCodeInput}
          autoCapitalize="none"
          autoCorrect={false}
          onSubmitEditing={handleLookup}
          placeholder="Barcode kemasan atau udsahabat://v/..."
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
          label="Cari Instan"
          loading={searching}
          onPress={handleLookup}
          icon={<Ionicons name="search" size={20} color={colors.primaryText} />}
        />

        {errorMsg ? (
          <View
            style={[
              styles.errorBox,
              {
                backgroundColor: colors.dangerSoft,
                borderColor: colors.dangerBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="alert-circle" size={18} color={colors.danger} />
            <Text style={[styles.errorText, { color: colors.danger }]}>{errorMsg}</Text>
          </View>
        ) : null}
      </View>

      {ambiguousResult ? (
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: colors.primaryBorder,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Text style={[styles.title, { color: colors.text }]}>
            {ambiguousResult.product.name}
          </Text>
          <Text style={[styles.sub, { color: colors.textMuted }]}>
            Pilih varian yang ingin dibuka:
          </Text>
          {(ambiguousResult.product.variants || []).map((v: any) => (
            <FieldButton
              key={v.id}
              label={`${v.variant_name} (${v.sku})`}
              variant="secondary"
              onPress={() => router.push(`/v/${encodeURIComponent(v.id)}` as any)}
            />
          ))}
        </View>
      ) : null}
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
    fontWeight: '600',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.lg,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
});

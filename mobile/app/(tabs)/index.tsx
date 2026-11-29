import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { QuantityStepper } from '../../src/components/ui/QuantityStepper';
import { MIN_TOUCH_SIZE, RADII, THEME_LABELS } from '../../src/theme/tokens';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { getRoleDisplayLabel } from '../../src/utils/rbac';
import type { ThemeMode } from '../../src/storage/preferences';

export default function HomeDashboardScreen() {
  const router = useRouter();
  const { user, pinEnabled, biometricEnabled, lockSession, can } = useAuth();
  const { colors, mode, setThemeMode } = useAppTheme();

  useWarehouseKeepAwake('gudang-home-screen', true);

  const [demoQty, setDemoQty] = useState<number>(10);

  const themeOptions: ThemeMode[] = ['light', 'dark', 'outdoor'];

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
    >
      {/* Operator Card */}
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
        <View style={styles.operatorRow}>
          <View style={[styles.avatar, { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}>
            <Ionicons name="person" size={24} color={colors.primary} />
          </View>
          <View style={styles.operatorMeta}>
            <Text style={[styles.operatorName, { color: colors.text }]}>
              {user?.full_name || 'Operator Gudang'}
            </Text>
            <Text style={[styles.operatorRole, { color: colors.textMuted }]}>
              @{user?.username} &bull; {getRoleDisplayLabel(user?.role)}
            </Text>
          </View>
          {pinEnabled || biometricEnabled ? (
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                lockSession();
              }}
              style={[
                styles.lockPill,
                {
                  backgroundColor: colors.primarySoft,
                  borderColor: colors.primaryBorder,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons name="lock-closed" size={16} color={colors.primary} />
              <Text style={[styles.lockPillText, { color: colors.primary }]}>Kunci</Text>
            </Pressable>
          ) : null}
        </View>

        <View style={styles.permBadges}>
          {can('stock:adjust') ? (
            <View style={[styles.badge, { backgroundColor: colors.successSoft, borderColor: colors.successBorder }]}>
              <Text style={[styles.badgeText, { color: colors.success }]}>Izin Mutasi Stok</Text>
            </View>
          ) : null}
          {can('reservations:pickup') ? (
            <View style={[styles.badge, { backgroundColor: colors.infoSoft, borderColor: colors.infoBorder }]}>
              <Text style={[styles.badgeText, { color: colors.info }]}>Izin Serah Terima Titipan</Text>
            </View>
          ) : null}
          {!can('products:view_buy_price') ? (
            <View style={[styles.badge, { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder }]}>
              <Text style={[styles.badgeText, { color: colors.warning }]}>Harga Modal Tersensor</Text>
            </View>
          ) : null}
        </View>
      </View>

      {/* Quick Theme Switcher (Selaras Frontend Light/Dark + Outdoor High-Contrast) */}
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
        <Text style={[styles.cardTitle, { color: colors.text }]}>Tema Tampilan Lapangan</Text>
        <View style={styles.themeRow}>
          {themeOptions.map((opt) => {
            const active = mode === opt;
            return (
              <Pressable
                key={opt}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setThemeMode(opt);
                }}
                style={[
                  styles.themeChip,
                  {
                    backgroundColor: active ? colors.primary : colors.surfaceAlt,
                    borderColor: active ? colors.primary : colors.borderStrong,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.themeChipText,
                    { color: active ? colors.primaryText : colors.text },
                  ]}
                  numberOfLines={1}
                >
                  {THEME_LABELS[opt]}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Operational Shortcuts (<= 2 tap: 1 tap langsung ke Kamera, Curah, dan Varian Habis) */}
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
        <Text style={[styles.cardTitle, { color: colors.text }]}>Akses Cepat Gudang</Text>
        <View style={styles.actionsStack}>
          <FieldButton
            label="Scan Kamera Barcode / QR"
            onPress={() =>
              router.push({
                pathname: '/(tabs)/scan',
                params: { openScanner: String(Date.now()) },
              } as any)
            }
            icon={<Ionicons name="scan-outline" size={22} color={colors.primaryText} />}
          />
          <View style={styles.feedbackRow}>
            <FieldButton
              label="Material Curah"
              variant="secondary"
              compact
              style={styles.flexBtn}
              onPress={() =>
                router.push({
                  pathname: '/(tabs)/scan',
                  params: { tab: 'bulk' },
                } as any)
              }
              icon={<Ionicons name="layers-outline" size={18} color={colors.text} />}
            />
            <FieldButton
              label="Varian Habis"
              variant="danger"
              compact
              style={styles.flexBtn}
              onPress={() =>
                router.push({
                  pathname: '/(tabs)/scan',
                  params: { tab: 'out' },
                } as any)
              }
              icon={<Ionicons name="alert-circle-outline" size={18} color="#ffffff" />}
            />
          </View>
          <FieldButton
            label="Omni-Search AI Katalog Material"
            variant="secondary"
            onPress={() =>
              router.push({
                pathname: '/(tabs)/scan',
                params: { tab: 'all' },
              } as any)
            }
            icon={<Ionicons name="sparkles-outline" size={20} color={colors.text} />}
          />
          <FieldButton
            label="Cek Tiket Titip Barang (TTP-...)"
            variant="outline"
            onPress={() => router.push('/(tabs)/reservations')}
            icon={<Ionicons name="bag-handle-outline" size={20} color={colors.text} />}
          />
          <FieldButton
            label="Atur Quick PIN, Biometrik & Audio"
            variant="outline"
            onPress={() => router.push('/(tabs)/settings')}
            icon={<Ionicons name="shield-outline" size={20} color={colors.text} />}
          />
        </View>
      </View>

      {/* Ergonomics Sandbox Card (F2 Verification) */}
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
        <Text style={[styles.cardTitle, { color: colors.text }]}>
          Ergonomi Medan Gudang (Stepper & Audio)
        </Text>
        <QuantityStepper
          label="Uji Keypad Cepat"
          unitLabel="Sak"
          value={demoQty}
          onChange={setDemoQty}
          min={0}
        />
        <View style={styles.feedbackRow}>
          <FieldButton
            label="Tes Beep Sukses"
            variant="success"
            compact
            style={styles.flexBtn}
            onPress={() => triggerFieldFeedback('success')}
          />
          <FieldButton
            label="Tes Beep Error"
            variant="danger"
            compact
            style={styles.flexBtn}
            onPress={() => triggerFieldFeedback('error')}
          />
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 12,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  operatorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  operatorMeta: { flex: 1 },
  operatorName: {
    fontSize: 17,
    fontWeight: '800',
  },
  operatorRole: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  lockPill: {
    minHeight: MIN_TOUCH_SIZE,
    paddingHorizontal: 14,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  lockPillText: {
    fontSize: 13,
    fontWeight: '800',
  },
  permBadges: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  themeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  themeChip: {
    flex: 1,
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  themeChipText: {
    fontSize: 12,
    fontWeight: '800',
  },
  actionsStack: {
    gap: 10,
  },
  feedbackRow: {
    flexDirection: 'row',
    gap: 10,
  },
  flexBtn: {
    flex: 1,
  },
});

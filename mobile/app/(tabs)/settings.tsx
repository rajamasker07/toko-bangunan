import React, { useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { preferencesStore, type ThemeMode } from '../../src/storage/preferences';
import { getLatestServerVersion, getServerOrigin, mobileApi } from '../../src/services/apiClient';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { PinKeypad } from '../../src/components/ui/PinKeypad';
import { MIN_TOUCH_SIZE, RADII, THEME_LABELS } from '../../src/theme/tokens';
import { PIN_LENGTH } from '../../src/utils/quickPin';
import { triggerFieldFeedback } from '../../src/utils/feedback';

const AUTO_LOCK_OPTIONS = [
  { label: '1 Menit', minutes: 1 },
  { label: '5 Menit', minutes: 5 },
  { label: '15 Menit', minutes: 15 },
  { label: 'Nonaktif', minutes: 0 },
];

export default function SettingsScreen() {
  const {
    pinEnabled,
    biometricEnabled,
    biometricSupported,
    configureQuickPin,
    disableQuickPin,
    toggleBiometric,
    lockSession,
    logout,
  } = useAuth();
  const { colors, mode, setThemeMode } = useAppTheme();

  const initialPrefs = preferencesStore.getAll();
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(initialPrefs.autoLockMinutes);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(initialPrefs.soundEnabled);
  const [hapticsEnabled, setHapticsEnabled] = useState<boolean>(initialPrefs.hapticsEnabled);
  const [keepAwakeEnabled, setKeepAwakeEnabled] = useState<boolean>(initialPrefs.keepAwakeEnabled);

  const [serverInput, setServerInput] = useState<string>(() => getServerOrigin());
  const [serverInfoText, setServerInfoText] = useState<string | null>(() => {
    const v = getLatestServerVersion();
    return v ? `Server aktif: v${v}` : null;
  });
  const [testingServer, setTestingServer] = useState(false);

  // Modal setup Quick PIN 2 langkah (buat PIN -> konfirmasi PIN)
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinStep, setPinStep] = useState<'enter' | 'confirm'>('enter');
  const [firstPin, setFirstPin] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [pinModalError, setPinModalError] = useState<string | null>(null);

  const appVersion = Constants.expoConfig?.version || '1.1.0';
  const appCommit = (Constants.expoConfig?.extra as any)?.appCommit || 'dev';

  const openPinSetup = () => {
    setPinStep('enter');
    setFirstPin('');
    setPinInput('');
    setPinModalError(null);
    setPinModalOpen(true);
  };

  const handlePinModalChange = async (val: string) => {
    setPinInput(val);
    setPinModalError(null);

    if (val.length === PIN_LENGTH) {
      if (pinStep === 'enter') {
        setFirstPin(val);
        setPinInput('');
        setPinStep('confirm');
      } else {
        if (val !== firstPin) {
          await triggerFieldFeedback('error');
          setPinModalError('Konfirmasi PIN tidak cocok. Silakan ulangi dari awal.');
          setPinStep('enter');
          setFirstPin('');
          setPinInput('');
          return;
        }
        try {
          await configureQuickPin(val);
          await triggerFieldFeedback('success');
          setPinModalOpen(false);
        } catch (err: any) {
          await triggerFieldFeedback('error');
          setPinModalError(err?.message || 'Gagal menyimpan Quick PIN.');
        }
      }
    }
  };

  const handleTestServer = async () => {
    const clean = serverInput.trim().replace(/\/+$/, '');
    if (!clean) return;
    setTestingServer(true);
    try {
      const info = await mobileApi.getSystemVersion(clean);
      preferencesStore.setServerUrl(clean);
      await triggerFieldFeedback('success');
      setServerInfoText(`Terhubung • Server v${info.version} (${info.commit}, API ${info.apiVersion})`);
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setServerInfoText(`Gagal: ${err?.message || 'Server tidak merespons'}`);
    } finally {
      setTestingServer(false);
    }
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
    >
      {/* Keamanan Shift (Quick PIN & Biometrik — F1) */}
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
        <Text style={[styles.sectionTitle, { color: colors.text }]}>
          Keamanan Shift (Quick PIN & Biometrik)
        </Text>

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>Quick PIN 6 Digit</Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              {pinEnabled
                ? 'Aktif — buka sesi cepat tanpa ketik ulang kata sandi'
                : 'Belum diatur — disarankan untuk perangkat gudang'}
            </Text>
          </View>
        </View>

        <View style={styles.btnRow}>
          <FieldButton
            label={pinEnabled ? 'Ubah PIN' : 'Aktifkan Quick PIN'}
            compact
            style={styles.flex}
            onPress={openPinSetup}
          />
          {pinEnabled ? (
            <FieldButton
              label="Matikan PIN"
              variant="outline"
              compact
              style={styles.flex}
              onPress={async () => {
                await disableQuickPin();
                await triggerFieldFeedback('tap');
              }}
            />
          ) : null}
        </View>

        <View style={[styles.divider, { backgroundColor: colors.border }]} />

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>
              Biometrik (Sidik Jari / Face ID)
            </Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              {biometricSupported
                ? 'Perangkat mendukung biometrik lokal'
                : 'Biometrik belum terdaftar atau tidak tersedia pada perangkat ini'}
            </Text>
          </View>
          <Switch
            value={biometricEnabled}
            disabled={!biometricSupported}
            onValueChange={async (val) => {
              const ok = await toggleBiometric(val);
              if (ok) triggerFieldFeedback('success');
            }}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
          />
        </View>

        <View style={styles.autoLockBlock}>
          <Text style={[styles.rowTitle, { color: colors.text }]}>Kunci Otomatis saat Jeda</Text>
          <View style={styles.pillRow}>
            {AUTO_LOCK_OPTIONS.map((opt) => {
              const active = autoLockMinutes === opt.minutes;
              return (
                <Pressable
                  key={opt.minutes}
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setAutoLockMinutes(opt.minutes);
                    preferencesStore.setAutoLockMinutes(opt.minutes);
                  }}
                  style={[
                    styles.pill,
                    {
                      backgroundColor: active ? colors.primary : colors.surfaceAlt,
                      borderColor: active ? colors.primary : colors.borderStrong,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.pillText,
                      { color: active ? colors.primaryText : colors.text },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {pinEnabled || biometricEnabled ? (
          <FieldButton
            label="Kunci Sesi Shift Sekarang"
            variant="secondary"
            compact
            onPress={lockSession}
            icon={<Ionicons name="lock-closed-outline" size={18} color={colors.text} />}
          />
        ) : null}
      </View>

      {/* Ergonomi Lapangan & Tema (F2) */}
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
        <Text style={[styles.sectionTitle, { color: colors.text }]}>
          Tema & Ergonomi Lapangan (F2)
        </Text>

        <View style={styles.pillRow}>
          {(['light', 'dark', 'outdoor'] as ThemeMode[]).map((opt) => {
            const active = mode === opt;
            return (
              <Pressable
                key={opt}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setThemeMode(opt);
                }}
                style={[
                  styles.pill,
                  {
                    backgroundColor: active ? colors.primary : colors.surfaceAlt,
                    borderColor: active ? colors.primary : colors.borderStrong,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[styles.pillText, { color: active ? colors.primaryText : colors.text }]}
                  numberOfLines={1}
                >
                  {THEME_LABELS[opt]}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>Suara Beep Scan</Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              Nada konfirmasi sukses/error lokal tanpa internet
            </Text>
          </View>
          <Switch
            value={soundEnabled}
            onValueChange={(v) => {
              setSoundEnabled(v);
              preferencesStore.setSoundEnabled(v);
            }}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
          />
        </View>

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>Getaran Haptik</Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              Getaran instan saat tombol ditekan atau scan berhasil
            </Text>
          </View>
          <Switch
            value={hapticsEnabled}
            onValueChange={(v) => {
              setHapticsEnabled(v);
              preferencesStore.setHapticsEnabled(v);
            }}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
          />
        </View>

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>
              Layar Tetap Menyala (Keep Awake)
            </Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              Mencegah layar mati otomatis saat bongkar muat & opname
            </Text>
          </View>
          <Switch
            value={keepAwakeEnabled}
            onValueChange={(v) => {
              setKeepAwakeEnabled(v);
              preferencesStore.setKeepAwakeEnabled(v);
            }}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
          />
        </View>
      </View>

      {/* Server LAN & Info Versi */}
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
        <Text style={[styles.sectionTitle, { color: colors.text }]}>
          Server LAN & Info Aplikasi
        </Text>

        <TextInput
          value={serverInput}
          onChangeText={setServerInput}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="http://192.168.1.10:5000"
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
          label="Simpan & Tes Server"
          variant="secondary"
          compact
          loading={testingServer}
          onPress={handleTestServer}
        />

        {serverInfoText ? (
          <Text style={[styles.rowSub, { color: colors.textSecondary }]}>{serverInfoText}</Text>
        ) : null}

        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <Text style={[styles.versionLine, { color: colors.textMuted }]}>
          UD Sahabat Gudang v{appVersion} ({appCommit}) &bull; com.udsahabat.gudang
        </Text>
      </View>

      {/* Logout */}
      <View style={styles.logoutStack}>
        <FieldButton
          label="Keluar dari Perangkat Ini"
          variant="danger"
          onPress={() => logout()}
          icon={<Ionicons name="log-out-outline" size={20} color="#ffffff" />}
        />
        <FieldButton
          label="Keluar dari Semua Perangkat"
          variant="outline"
          compact
          onPress={() => {
            Alert.alert(
              'Konfirmasi Keluar Semua Perangkat',
              'Seluruh sesi aktif pada perangkat lain juga akan dihentikan.',
              [
                { text: 'Batal', style: 'cancel' },
                { text: 'Ya, Keluar Semua', style: 'destructive', onPress: () => logout({ allDevices: true }) },
              ]
            );
          }}
        />
      </View>

      {/* Quick PIN Setup Modal */}
      <Modal visible={pinModalOpen} animationType="slide" onRequestClose={() => setPinModalOpen(false)}>
        <SafeAreaView style={[styles.modalSafe, { backgroundColor: colors.bg }]}>
          <View style={styles.modalHeader}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              {pinStep === 'enter' ? 'Buat Quick PIN 6 Digit' : 'Konfirmasi Quick PIN'}
            </Text>
            <Text style={[styles.modalSub, { color: colors.textMuted }]}>
              {pinStep === 'enter'
                ? 'Masukkan 6 digit angka yang mudah diingat untuk buka kunci cepat.'
                : 'Masukkan ulang 6 digit PIN yang sama untuk konfirmasi.'}
            </Text>
          </View>

          {pinModalError ? (
            <Text style={[styles.modalError, { color: colors.danger }]}>{pinModalError}</Text>
          ) : null}

          <PinKeypad value={pinInput} maxLength={PIN_LENGTH} onChange={handlePinModalChange} />

          <View style={styles.modalFooter}>
            <FieldButton
              label="Batal"
              variant="outline"
              onPress={() => setPinModalOpen(false)}
            />
          </View>
        </SafeAreaView>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 40 },
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 12,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  rowMeta: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  rowSub: {
    fontSize: 12,
    lineHeight: 17,
  },
  btnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  flex: { flex: 1 },
  divider: {
    height: 1,
    width: '100%',
  },
  autoLockBlock: {
    gap: 8,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  pill: {
    flex: 1,
    minWidth: 74,
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  pillText: {
    fontSize: 12,
    fontWeight: '800',
  },
  input: {
    minHeight: 52,
    borderRadius: RADII.lg,
    paddingHorizontal: 14,
    fontSize: 14,
    fontWeight: '600',
  },
  versionLine: {
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
  },
  logoutStack: {
    gap: 10,
  },
  modalSafe: {
    flex: 1,
    justifyContent: 'space-between',
    padding: 24,
  },
  modalHeader: {
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  modalTitle: {
    fontSize: 22,
    fontWeight: '800',
  },
  modalSub: {
    fontSize: 13,
    textAlign: 'center',
  },
  modalError: {
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  modalFooter: {
    width: '100%',
    maxWidth: 320,
    alignSelf: 'center',
  },
});

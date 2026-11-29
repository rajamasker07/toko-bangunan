import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { getServerOrigin, mobileApi } from '../../src/services/apiClient';
import { preferencesStore } from '../../src/storage/preferences';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import { triggerFieldFeedback } from '../../src/utils/feedback';

export default function LoginScreen() {
  const { login } = useAuth();
  const { colors, mode, cycleThemeMode } = useAppTheme();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Konfigurasi alamat server LAN langsung dari layar login
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [serverInput, setServerInput] = useState(() => getServerOrigin());
  const [testingServer, setTestingServer] = useState(false);
  const [serverStatus, setServerStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const appVersion = Constants.expoConfig?.version || '1.1.0';
  const appCommit = (Constants.expoConfig?.extra as any)?.appCommit || 'dev';

  const handleTestServer = async () => {
    const clean = serverInput.trim().replace(/\/+$/, '');
    if (!clean) {
      setServerStatus({ ok: false, text: 'Masukkan URL server, misal http://192.168.1.10:5000' });
      return;
    }
    setTestingServer(true);
    setServerStatus(null);
    try {
      const info = await mobileApi.getSystemVersion(clean);
      preferencesStore.setServerUrl(clean);
      await triggerFieldFeedback('success');
      setServerStatus({
        ok: true,
        text: `Terhubung ke Server v${info.version} (${info.commit}, API ${info.apiVersion})`,
      });
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setServerStatus({
        ok: false,
        text: err?.message || 'Gagal terhubung ke server LAN.',
      });
    } finally {
      setTestingServer(false);
    }
  };

  const handleLogin = async () => {
    if (!identifier.trim() || !password) {
      setErrorMsg('Username/Email dan kata sandi wajib diisi.');
      await triggerFieldFeedback('warning');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await login(identifier.trim(), password);
      await triggerFieldFeedback('success');
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setErrorMsg(err?.message || 'Login gagal. Periksa kredensial atau koneksi server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
        >
          {/* Top Bar: Theme Cycle & Server Config */}
          <View style={styles.topRow}>
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                cycleThemeMode();
              }}
              style={[
                styles.chipBtn,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.borderStrong,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons
                name={mode === 'dark' ? 'moon' : mode === 'outdoor' ? 'sunny' : 'contrast-outline'}
                size={16}
                color={colors.primary}
              />
              <Text style={[styles.chipText, { color: colors.text }]}>
                Tema: {mode === 'outdoor' ? 'Outdoor' : mode === 'dark' ? 'Gelap' : 'Terang'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                setShowServerConfig((v) => !v);
              }}
              style={[
                styles.chipBtn,
                {
                  backgroundColor: showServerConfig ? colors.primarySoft : colors.surface,
                  borderColor: showServerConfig ? colors.primaryBorder : colors.borderStrong,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons name="server-outline" size={16} color={colors.primary} />
              <Text style={[styles.chipText, { color: colors.text }]}>Server LAN</Text>
            </Pressable>
          </View>

          {/* Brand Card */}
          <View style={styles.brandHeader}>
            <View style={[styles.logoBox, { backgroundColor: colors.primary }]}>
              <Ionicons name="construct" size={32} color={colors.primaryText} />
            </View>
            <Text style={[styles.brandTitle, { color: colors.text }]}>UD Sahabat Gudang</Text>
            <Text style={[styles.brandSub, { color: colors.textMuted }]}>
              Sistem Operasional Stok & Titip Barang Lapangan
            </Text>
          </View>

          {/* Optional LAN Server Configuration */}
          {showServerConfig ? (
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
              <Text style={[styles.sectionTitle, { color: colors.text }]}>
                Alamat Server Backend (LAN / Cloud)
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
                label="Simpan & Tes Koneksi"
                variant="secondary"
                compact
                loading={testingServer}
                onPress={handleTestServer}
                icon={<Ionicons name="pulse-outline" size={18} color={colors.text} />}
              />
              <FieldButton
                label="Reset ke Default Otomatis"
                variant="outline"
                compact
                onPress={() => {
                  preferencesStore.setServerUrl('');
                  const autoOrigin = getServerOrigin();
                  setServerInput(autoOrigin);
                  setServerStatus({
                    ok: true,
                    text: `Diatur ke server otomatis: ${autoOrigin}`,
                  });
                }}
              />
              {serverStatus ? (
                <Text
                  style={[
                    styles.statusText,
                    { color: serverStatus.ok ? colors.success : colors.danger },
                  ]}
                >
                  {serverStatus.text}
                </Text>
              ) : null}
            </View>
          ) : null}

          {/* Login Form Card */}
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
            {errorMsg ? (
              <View
                style={[
                  styles.errorBanner,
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

            <View style={styles.fieldGroup}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>
                Username atau Email
              </Text>
              <TextInput
                value={identifier}
                onChangeText={setIdentifier}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!submitting}
                placeholder="Contoh: gudang1 atau owner"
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
            </View>

            <View style={styles.fieldGroup}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Kata Sandi</Text>
              <View style={styles.passwordRow}>
                <TextInput
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry={!showPassword}
                  editable={!submitting}
                  placeholder="Masukkan kata sandi"
                  placeholderTextColor={colors.textMuted}
                  onSubmitEditing={handleLogin}
                  style={[
                    styles.input,
                    styles.passwordInput,
                    {
                      backgroundColor: colors.surfaceAlt,
                      borderColor: colors.borderStrong,
                      borderWidth: colors.borderWidth,
                      color: colors.text,
                    },
                  ]}
                />
                <Pressable
                  onPress={() => setShowPassword((prev) => !prev)}
                  style={[
                    styles.eyeBtn,
                    {
                      backgroundColor: colors.surfaceAlt,
                      borderColor: colors.borderStrong,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                  accessibilityLabel={showPassword ? 'Sembunyikan sandi' : 'Lihat sandi'}
                >
                  <Ionicons
                    name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                    size={22}
                    color={colors.textSecondary}
                  />
                </Pressable>
              </View>
            </View>

            <FieldButton
              label="Masuk ke Sistem Gudang"
              loading={submitting}
              onPress={handleLogin}
              icon={<Ionicons name="log-in-outline" size={20} color={colors.primaryText} />}
              style={{ marginTop: 6 }}
            />

            <View style={[styles.rbacNote, { borderTopColor: colors.border }]}>
              <Ionicons name="shield-checkmark-outline" size={16} color={colors.success} />
              <Text style={[styles.rbacText, { color: colors.textMuted }]}>
                Akses Terproteksi RBAC &bull; Token terenkripsi di Keystore perangkat
              </Text>
            </View>
          </View>

          <Text style={[styles.footerText, { color: colors.textMuted }]}>
            UD Sahabat POS v{appVersion} ({appCommit}) &bull; com.udsahabat.gudang
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  scroll: {
    flexGrow: 1,
    padding: 20,
    justifyContent: 'center',
    gap: 16,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  chipBtn: {
    minHeight: MIN_TOUCH_SIZE,
    paddingHorizontal: 14,
    borderRadius: RADII.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '700',
  },
  brandHeader: {
    alignItems: 'center',
    marginVertical: 8,
    gap: 6,
  },
  logoBox: {
    width: 64,
    height: 64,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  brandTitle: {
    fontSize: 24,
    fontWeight: '900',
    letterSpacing: -0.3,
  },
  brandSub: {
    fontSize: 13,
    textAlign: 'center',
  },
  card: {
    borderRadius: RADII.xl,
    padding: 18,
    gap: 14,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '800',
  },
  fieldGroup: {
    gap: 6,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
  },
  input: {
    minHeight: 52,
    borderRadius: RADII.lg,
    paddingHorizontal: 14,
    fontSize: 15,
    fontWeight: '600',
  },
  passwordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  passwordInput: {
    flex: 1,
  },
  eyeBtn: {
    minWidth: 52,
    minHeight: 52,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBanner: {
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
  statusText: {
    fontSize: 12,
    fontWeight: '700',
  },
  rbacNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 12,
    borderTopWidth: 1,
  },
  rbacText: {
    flex: 1,
    fontSize: 11,
    fontWeight: '600',
  },
  footerText: {
    textAlign: 'center',
    fontSize: 11,
    fontWeight: '600',
    marginTop: 6,
  },
});

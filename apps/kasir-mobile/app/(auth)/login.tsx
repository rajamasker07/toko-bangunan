import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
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
import { getServerOrigin, setApiBaseUrl } from '../../src/services/apiClient';
import { getFriendlyErrorMessage } from '../../src/utils/errorMessage';

export default function LoginScreen() {
  const { login } = useAuth();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [serverUrlInput, setServerUrlInput] = useState(getServerOrigin());
  const [activeServerUrl, setActiveServerUrl] = useState(getServerOrigin());

  useEffect(() => {
    setActiveServerUrl(getServerOrigin());
    setServerUrlInput(getServerOrigin());
  }, []);

  const appVersion = String((Constants.expoConfig?.extra as any)?.appVersion || '1.3.2');

  const handleLogin = async () => {
    if (!identifier.trim() || !password) {
      setErrorMsg('Username atau email dan kata sandi wajib diisi.');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    try {
      await login(identifier.trim(), password);
    } catch (err: any) {
      setErrorMsg(
        getFriendlyErrorMessage(
          err,
          'Gagal masuk. Periksa username, kata sandi, dan koneksi server.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveServerUrl = async () => {
    const saved = await setApiBaseUrl(serverUrlInput);
    setActiveServerUrl(saved);
    setServerUrlInput(saved);
    setServerModalOpen(false);
  };

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          <View style={styles.card}>
            {/* Panel Kiri: Identitas Aplikasi Mandiri */}
            <View style={styles.brandPane}>
              <View style={styles.logoBadge}>
                <Ionicons name="tablet-landscape" size={28} color="#f59e0b" />
              </View>
              <Text style={styles.brandTitle}>UD Sahabat Kasir</Text>
              <Text style={styles.brandSubtitle}>
                Terminal Tablet Pelayanan & Kasir Toko Bahan Bangunan
              </Text>
              <View style={styles.featureList}>
                <Text style={styles.featureItem}>• Cek Stok Bebas Toko Utama vs Gudang</Text>
                <Text style={styles.featureItem}>• Nota Pesanan Cepat P-... & Soft-Hold</Text>
                <Text style={styles.featureItem}>• Ganti Staf Cepat dengan PIN Shift</Text>
              </View>
              <Text style={styles.versionTag}>
                v{appVersion} • com.udsahabat.kasir
              </Text>
            </View>

            {/* Panel Kanan: Form Login */}
            <View style={styles.formPane}>
              <View style={styles.formHeaderRow}>
                <Text style={styles.formTitle}>Masuk Tablet Toko</Text>
                <Pressable
                  onPress={() => setServerModalOpen(true)}
                  style={styles.serverChip}
                >
                  <Ionicons name="server-outline" size={14} color="#475569" />
                  <Text style={styles.serverChipText} numberOfLines={1}>
                    {activeServerUrl}
                  </Text>
                </Pressable>
              </View>

              {errorMsg ? (
                <View style={styles.errorBox}>
                  <Ionicons name="alert-circle" size={16} color="#b91c1c" />
                  <Text style={styles.errorText}>{errorMsg}</Text>
                </View>
              ) : null}

              <View style={styles.fieldGroup}>
                <Text style={styles.label}>Username atau Email</Text>
                <TextInput
                  value={identifier}
                  onChangeText={setIdentifier}
                  placeholder="contoh: pelayanan1 / kasir1"
                  placeholderTextColor="#94a3b8"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.input}
                />
              </View>

              <View style={styles.fieldGroup}>
                <Text style={styles.label}>Kata Sandi</Text>
                <TextInput
                  value={password}
                  onChangeText={setPassword}
                  placeholder="Masukkan kata sandi"
                  placeholderTextColor="#94a3b8"
                  secureTextEntry
                  onSubmitEditing={handleLogin}
                  style={styles.input}
                />
              </View>

              <Pressable
                onPress={handleLogin}
                disabled={submitting}
                style={[styles.loginBtn, submitting && styles.loginBtnDisabled]}
              >
                {submitting ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <Text style={styles.loginBtnText}>Masuk ke Mode Pelayanan</Text>
                )}
              </Pressable>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      <Modal
        visible={serverModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setServerModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Alamat Server Backend (@sahabat/api)</Text>
            <Text style={styles.modalHint}>
              Contoh: http://192.168.1.10:5000 (kosongkan untuk reset ke default).
            </Text>
            <TextInput
              value={serverUrlInput}
              onChangeText={setServerUrlInput}
              placeholder="http://192.168.1.10:5000"
              placeholderTextColor="#94a3b8"
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.input}
            />
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setServerModalOpen(false)}
                style={styles.cancelBtn}
              >
                <Text style={styles.cancelBtnText}>Batal</Text>
              </Pressable>
              <Pressable onPress={handleSaveServerUrl} style={styles.saveBtn}>
                <Text style={styles.saveBtnText}>Simpan URL</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#e2e8f0' },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 860,
    backgroundColor: '#ffffff',
    borderRadius: 20,
    flexDirection: 'row',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  brandPane: {
    width: '42%',
    backgroundColor: '#0f172a',
    padding: 28,
    justifyContent: 'space-between',
    gap: 14,
  },
  logoBadge: {
    width: 54,
    height: 54,
    borderRadius: 14,
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandTitle: { fontSize: 24, fontWeight: '800', color: '#ffffff' },
  brandSubtitle: { fontSize: 14, color: '#cbd5e1', lineHeight: 20 },
  featureList: { gap: 8, marginTop: 6 },
  featureItem: { fontSize: 13, color: '#f8fafc', fontWeight: '500' },
  versionTag: { fontSize: 11, color: '#94a3b8', marginTop: 12 },
  formPane: { flex: 1, padding: 28, gap: 16, justifyContent: 'center' },
  formHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  formTitle: { fontSize: 22, fontWeight: '800', color: '#0f172a' },
  serverChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 210,
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  serverChipText: { fontSize: 11, color: '#475569', fontWeight: '600' },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    padding: 10,
    borderRadius: 10,
  },
  errorText: { color: '#b91c1c', fontSize: 13, fontWeight: '600', flex: 1 },
  fieldGroup: { gap: 6 },
  label: { fontSize: 13, fontWeight: '700', color: '#334155' },
  input: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
    color: '#0f172a',
    backgroundColor: '#f8fafc',
  },
  loginBtn: {
    height: 48,
    borderRadius: 12,
    backgroundColor: '#d97706',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  loginBtnDisabled: { backgroundColor: '#cbd5e1' },
  loginBtnText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalBox: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 20,
    gap: 12,
  },
  modalTitle: { fontSize: 17, fontWeight: '700', color: '#0f172a' },
  modalHint: { fontSize: 13, color: '#64748b' },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 },
  cancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
  },
  cancelBtnText: { fontSize: 14, fontWeight: '600', color: '#334155' },
  saveBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#0f172a',
  },
  saveBtnText: { fontSize: 14, fontWeight: '700', color: '#ffffff' },
});

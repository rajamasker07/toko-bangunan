import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRoleDisplayLabel } from '@sahabat/shared/rbac';
import { useAuth } from '../context/AuthContext';
import { kasirApi } from '../services/apiClient';
import { getFriendlyErrorMessage } from '../utils/errorMessage';

interface PinSwitchModalProps {
  visible: boolean;
  onClose: () => void;
  onSwitched?: (message: string) => void;
}

type ModalMode = 'switch' | 'setup';

export const PinSwitchModal: React.FC<PinSwitchModalProps> = ({
  visible,
  onClose,
  onSwitched,
}) => {
  const { user, switchOperatorByPin } = useAuth();
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<ModalMode>('switch');
  const [selectedUsername, setSelectedUsername] = useState('');
  const [manualUsername, setManualUsername] = useState('');
  const [pin, setPin] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPin, setNewPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const {
    data: operators = [],
    isLoading: loadingOps,
    refetch: refetchOps,
  } = useQuery({
    queryKey: ['shift-operators'],
    queryFn: () => kasirApi.listShiftOperators(),
    enabled: visible,
  });

  const { data: myPinStatus, refetch: refetchMyPin } = useQuery({
    queryKey: ['my-shift-pin'],
    queryFn: () => kasirApi.getShiftPinStatus(),
    enabled: visible,
  });

  useEffect(() => {
    if (!visible) {
      setPin('');
      setCurrentPassword('');
      setNewPin('');
      setErrorMsg('');
      setSuccessMsg('');
      return;
    }
    setMode('switch');
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    if (!selectedUsername && operators.length > 0) {
      const other = operators.find((op) => op.username !== user?.username);
      setSelectedUsername((other || operators[0]).username);
    }
  }, [visible, operators, selectedUsername, user?.username]);

  const targetUsername = (manualUsername.trim() || selectedUsername).trim();

  const handleDigitPress = (digit: string) => {
    setErrorMsg('');
    setPin((prev) => (prev.length < 6 ? `${prev}${digit}` : prev));
  };

  const handleBackspace = () => {
    setErrorMsg('');
    setPin((prev) => prev.slice(0, -1));
  };

  const handleSwitchSubmit = async () => {
    if (!targetUsername) {
      setErrorMsg('Pilih operator atau isi username terlebih dahulu.');
      return;
    }
    if (pin.length !== 6) {
      setErrorMsg('Masukkan 6 digit PIN Shift.');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      const session = await switchOperatorByPin(targetUsername, pin);
      setPin('');
      onSwitched?.(
        `Operator aktif berganti ke ${session.user.full_name} (${getRoleDisplayLabel(session.user.role)})`
      );
      onClose();
    } catch (err: any) {
      setErrorMsg(
        getFriendlyErrorMessage(err, 'PIN Shift salah atau username operator tidak ditemukan.')
      );
      setPin('');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetupPinSubmit = async () => {
    if (!currentPassword) {
      setErrorMsg('Password saat ini wajib diisi.');
      return;
    }
    if (!/^\d{6}$/.test(newPin)) {
      setErrorMsg('PIN baru harus tepat 6 digit angka.');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      await kasirApi.setShiftPin(currentPassword, newPin);
      setCurrentPassword('');
      setNewPin('');
      await Promise.all([refetchOps(), refetchMyPin()]);
      await queryClient.invalidateQueries({ queryKey: ['shift-operators'] });
      setSuccessMsg('PIN Shift 6 digit berhasil disimpan.');
    } catch (err: any) {
      setErrorMsg(getFriendlyErrorMessage(err, 'Gagal menyimpan PIN Shift. Silakan coba lagi.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          {/* Header */}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Ganti Staf Cepat (PIN Shift)</Text>
              <Text style={styles.subtitle}>
                Aktif: {user?.full_name} ({user ? getRoleDisplayLabel(user.role) : '-'})
              </Text>
            </View>
            <View style={styles.modeSwitchRow}>
              <Pressable
                onPress={() => {
                  setMode('switch');
                  setErrorMsg('');
                  setSuccessMsg('');
                }}
                style={[styles.modeBtn, mode === 'switch' && styles.modeBtnActive]}
              >
                <Text style={[styles.modeBtnText, mode === 'switch' && styles.modeBtnTextActive]}>
                  Pilih Staf & PIN
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setMode('setup');
                  setErrorMsg('');
                  setSuccessMsg('');
                }}
                style={[styles.modeBtn, mode === 'setup' && styles.modeBtnActive]}
              >
                <Text style={[styles.modeBtnText, mode === 'setup' && styles.modeBtnTextActive]}>
                  {myPinStatus?.has_pin ? 'Ubah PIN Saya' : 'Atur PIN Saya'}
                </Text>
              </Pressable>
            </View>
            <Pressable onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color="#0f172a" />
            </Pressable>
          </View>

          {errorMsg ? (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={16} color="#b91c1c" />
              <Text style={styles.errorText}>{errorMsg}</Text>
            </View>
          ) : null}

          {successMsg ? (
            <View style={styles.successBanner}>
              <Ionicons name="checkmark-circle" size={16} color="#15803d" />
              <Text style={styles.successText}>{successMsg}</Text>
            </View>
          ) : null}

          {mode === 'switch' ? (
            <View style={styles.twoColBody}>
              {/* Kolom Kiri: Daftar Operator */}
              <View style={styles.leftCol}>
                <Text style={styles.sectionLabel}>Pilih Operator Terdaftar PIN</Text>
                {loadingOps ? (
                  <View style={styles.centerBox}>
                    <ActivityIndicator color="#d97706" />
                  </View>
                ) : (
                  <ScrollView style={styles.operatorScroll} contentContainerStyle={{ gap: 8 }}>
                    {operators.length === 0 ? (
                      <Text style={styles.emptyHint}>
                        Belum ada staf yang mengaktifkan PIN Shift. Gunakan tab &quot;Atur PIN Saya&quot; atau ketik username manual di bawah.
                      </Text>
                    ) : (
                      operators.map((op) => {
                        const isSelected = !manualUsername.trim() && selectedUsername === op.username;
                        const isCurrent = op.username === user?.username;
                        return (
                          <Pressable
                            key={op.id}
                            onPress={() => {
                              setManualUsername('');
                              setSelectedUsername(op.username);
                              setErrorMsg('');
                            }}
                            style={[styles.opCard, isSelected && styles.opCardSelected]}
                          >
                            <View style={{ flex: 1 }}>
                              <Text style={styles.opName}>
                                {op.full_name} {isCurrent ? '(Aktif)' : ''}
                              </Text>
                              <Text style={styles.opMeta}>
                                @{op.username} • {getRoleDisplayLabel(op.role)}
                              </Text>
                            </View>
                            {isSelected ? (
                              <Ionicons name="checkmark-circle" size={20} color="#d97706" />
                            ) : null}
                          </Pressable>
                        );
                      })
                    )}
                  </ScrollView>
                )}
                <TextInput
                  value={manualUsername}
                  onChangeText={setManualUsername}
                  placeholder="Atau ketik username manual..."
                  placeholderTextColor="#94a3b8"
                  autoCapitalize="none"
                  style={styles.manualInput}
                />
              </View>

              {/* Kolom Kanan: PIN Keypad */}
              <View style={styles.rightCol}>
                <Text style={styles.sectionLabel}>
                  PIN 6 Digit {targetUsername ? `untuk @${targetUsername}` : ''}
                </Text>
                <View style={styles.pinDotsRow}>
                  {[0, 1, 2, 3, 4, 5].map((idx) => (
                    <View
                      key={idx}
                      style={[styles.pinDot, idx < pin.length && styles.pinDotFilled]}
                    />
                  ))}
                </View>

                <View style={styles.keypadGrid}>
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((key) => (
                    <Pressable
                      key={key}
                      disabled={submitting}
                      onPress={() => {
                        if (key === 'C') setPin('');
                        else if (key === '⌫') handleBackspace();
                        else handleDigitPress(key);
                      }}
                      style={({ pressed }) => [
                        styles.keyBtn,
                        pressed && { backgroundColor: '#e2e8f0' },
                      ]}
                    >
                      <Text style={styles.keyBtnText}>{key}</Text>
                    </Pressable>
                  ))}
                </View>

                <Pressable
                  onPress={handleSwitchSubmit}
                  disabled={submitting || pin.length !== 6 || !targetUsername}
                  style={[
                    styles.submitBtn,
                    (submitting || pin.length !== 6 || !targetUsername) && styles.submitBtnDisabled,
                  ]}
                >
                  {submitting ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <Text style={styles.submitBtnText}>Beralih Operator</Text>
                  )}
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.setupForm}>
              <Text style={styles.sectionLabel}>
                Aktifkan atau perbarui PIN Shift 6 digit untuk @{user?.username}
              </Text>
              <TextInput
                value={currentPassword}
                onChangeText={setCurrentPassword}
                placeholder="Password akun saat ini"
                placeholderTextColor="#94a3b8"
                secureTextEntry
                style={styles.formInput}
              />
              <TextInput
                value={newPin}
                onChangeText={(t) => setNewPin(t.replace(/\D/g, '').slice(0, 6))}
                placeholder="PIN baru 6 digit angka (contoh: 123456)"
                placeholderTextColor="#94a3b8"
                keyboardType="number-pad"
                secureTextEntry
                maxLength={6}
                style={styles.formInput}
              />
              <Pressable
                onPress={handleSetupPinSubmit}
                disabled={submitting}
                style={[styles.submitBtn, submitting && styles.submitBtnDisabled]}
              >
                {submitting ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <Text style={styles.submitBtnText}>Simpan PIN Shift</Text>
                )}
              </Pressable>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  sheet: {
    width: '100%',
    maxWidth: 780,
    maxHeight: '90%',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 18,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    paddingBottom: 10,
  },
  title: { fontSize: 18, fontWeight: '700', color: '#0f172a' },
  subtitle: { fontSize: 13, color: '#475569', marginTop: 2 },
  modeSwitchRow: { flexDirection: 'row', gap: 6, backgroundColor: '#f1f5f9', padding: 4, borderRadius: 10 },
  modeBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 },
  modeBtnActive: { backgroundColor: '#0f172a' },
  modeBtnText: { fontSize: 12, fontWeight: '600', color: '#475569' },
  modeBtnTextActive: { color: '#ffffff' },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fef2f2',
    borderColor: '#fecaca',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  errorText: { color: '#b91c1c', fontSize: 13, fontWeight: '600', flex: 1 },
  successBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#f0fdf4',
    borderColor: '#bbf7d0',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  successText: { color: '#15803d', fontSize: 13, fontWeight: '600', flex: 1 },
  twoColBody: { flexDirection: 'row', gap: 18, minHeight: 330 },
  leftCol: { flex: 1, gap: 8 },
  rightCol: { width: 290, gap: 10, alignItems: 'center' },
  sectionLabel: { fontSize: 13, fontWeight: '700', color: '#334155' },
  centerBox: { flex: 1, justifyContent: 'center', alignItems: 'center', minHeight: 140 },
  operatorScroll: { maxHeight: 230 },
  emptyHint: { fontSize: 13, color: '#64748b', lineHeight: 19, paddingVertical: 12 },
  opCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f8fafc',
  },
  opCardSelected: { borderColor: '#d97706', backgroundColor: '#fffbeb' },
  opName: { fontSize: 14, fontWeight: '700', color: '#0f172a' },
  opMeta: { fontSize: 12, color: '#475569', marginTop: 2 },
  manualInput: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: '#0f172a',
    backgroundColor: '#ffffff',
  },
  pinDotsRow: { flexDirection: 'row', gap: 12, marginVertical: 4 },
  pinDot: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: '#94a3b8',
    backgroundColor: 'transparent',
  },
  pinDotFilled: { borderColor: '#d97706', backgroundColor: '#d97706' },
  keypadGrid: {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'center',
  },
  keyBtn: {
    width: '30%',
    height: 46,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  keyBtnText: { fontSize: 18, fontWeight: '700', color: '#0f172a' },
  submitBtn: {
    width: '100%',
    height: 46,
    borderRadius: 10,
    backgroundColor: '#d97706',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  submitBtnDisabled: { backgroundColor: '#cbd5e1' },
  submitBtnText: { color: '#ffffff', fontSize: 15, fontWeight: '700' },
  setupForm: { gap: 12, paddingVertical: 6 },
  formInput: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
    color: '#0f172a',
  },
});

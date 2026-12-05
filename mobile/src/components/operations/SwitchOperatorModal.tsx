import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../context/AuthContext';
import { useAppTheme } from '../../context/ThemeContext';
import { mobileApi } from '../../services/apiClient';
import { PinKeypad } from '../ui/PinKeypad';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { triggerFieldFeedback } from '../../utils/feedback';
import { PIN_LENGTH } from '../../utils/quickPin';
import { getRoleDisplayLabel } from '../../utils/rbac';
import type { ShiftOperatorItem } from '../../types';

interface SwitchOperatorModalProps {
  visible: boolean;
  onClose: () => void;
  onSwitched?: (operatorName: string) => void;
}

export const SwitchOperatorModal: React.FC<SwitchOperatorModalProps> = ({
  visible,
  onClose,
  onSwitched,
}) => {
  const { user, switchOperatorWithPin } = useAuth();
  const { colors } = useAppTheme();
  const queryClient = useQueryClient();

  const [selectedOperator, setSelectedOperator] = useState<ShiftOperatorItem | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const {
    data: operators = [],
    isLoading,
    refetch,
  } = useQuery({
    queryKey: ['shift-operators-list'],
    queryFn: () => mobileApi.listShiftOperators(),
    enabled: visible,
  });

  useEffect(() => {
    if (!visible) return;
    setSelectedOperator(null);
    setPinInput('');
    setErrorMsg(null);
    void refetch();
  }, [visible, refetch]);

  const handlePinChange = async (val: string) => {
    if (submitting || !selectedOperator) return;
    setPinInput(val);
    setErrorMsg(null);

    if (val.length === PIN_LENGTH) {
      setSubmitting(true);
      try {
        const session = await switchOperatorWithPin(selectedOperator.username, val);
        await queryClient.clear();
        triggerFieldFeedback('success');
        onSwitched?.(session.user.full_name);
        onClose();
      } catch (err: any) {
        triggerFieldFeedback('error');
        setPinInput('');
        setErrorMsg(err?.message || 'Shift PIN salah. Silakan coba lagi.');
      } finally {
        setSubmitting(false);
      }
    }
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
        <View
          style={[
            styles.header,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.border,
              borderBottomWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.flex}>
            <Text style={[styles.headerTitle, { color: colors.text }]}>
              Ganti Operator Shift
            </Text>
            <Text style={[styles.headerSub, { color: colors.textSecondary }]}>
              Saat ini aktif: {user?.full_name} (@{user?.username})
            </Text>
          </View>
          <Pressable
            onPress={onClose}
            style={[
              styles.closeBtn,
              { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
            ]}
          >
            <Ionicons name="close" size={22} color={colors.text} />
          </Pressable>
        </View>

        {!selectedOperator ? (
          <ScrollView contentContainerStyle={styles.content}>
            <Text style={[styles.hintText, { color: colors.textSecondary }]}>
              Pilih operator yang sudah mengaktifkan Shift PIN 6 digit di server untuk beralih
              akun cepat pada perangkat gudang bersama.
            </Text>

            {isLoading ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="large" color={colors.primary} />
              </View>
            ) : operators.length === 0 ? (
              <View
                style={[
                  styles.emptyCard,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Ionicons name="keypad-outline" size={34} color={colors.textMuted} />
                <Text style={[styles.emptyTitle, { color: colors.text }]}>
                  Belum Ada Operator dengan Shift PIN
                </Text>
                <Text style={[styles.hintText, { color: colors.textSecondary, textAlign: 'center' }]}>
                  Setiap staf dapat mengaktifkan Shift PIN 6 digit di menu Pengaturan → PIN Shift
                  Multi-Operator.
                </Text>
              </View>
            ) : (
              <View style={styles.listStack}>
                {operators.map((op) => {
                  const isCurrent = op.id === user?.id;
                  return (
                    <Pressable
                      key={op.id}
                      disabled={isCurrent}
                      onPress={() => {
                        triggerFieldFeedback('tap');
                        setSelectedOperator(op);
                        setPinInput('');
                        setErrorMsg(null);
                      }}
                      style={({ pressed }) => [
                        styles.opCard,
                        {
                          backgroundColor: colors.surface,
                          borderColor: isCurrent ? colors.primaryBorder : colors.border,
                          borderWidth: colors.borderWidth,
                          opacity: isCurrent ? 0.65 : pressed ? 0.88 : 1,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.avatar,
                          { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
                        ]}
                      >
                        <Ionicons name="person" size={20} color={colors.primary} />
                      </View>
                      <View style={styles.flex}>
                        <Text style={[styles.opName, { color: colors.text }]}>{op.full_name}</Text>
                        <Text style={[styles.opMeta, { color: colors.textSecondary }]}>
                          @{op.username} • {getRoleDisplayLabel(op.role)}
                        </Text>
                      </View>
                      {isCurrent ? (
                        <Text style={[styles.activeTag, { color: colors.primary }]}>Aktif</Text>
                      ) : (
                        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            )}
          </ScrollView>
        ) : (
          <View style={styles.pinBody}>
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                setSelectedOperator(null);
                setPinInput('');
                setErrorMsg(null);
              }}
              style={styles.backRow}
            >
              <Ionicons name="arrow-back" size={18} color={colors.primary} />
              <Text style={[styles.backText, { color: colors.primary }]}>Pilih Operator Lain</Text>
            </Pressable>

            <View style={styles.selectedHeader}>
              <Text style={[styles.selectedName, { color: colors.text }]}>
                {selectedOperator.full_name}
              </Text>
              <Text style={[styles.opMeta, { color: colors.textSecondary }]}>
                Masukkan Shift PIN 6 digit untuk @{selectedOperator.username}
              </Text>
            </View>

            {errorMsg ? (
              <Text style={[styles.errorText, { color: colors.danger }]}>{errorMsg}</Text>
            ) : null}

            {submitting ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="large" color={colors.primary} />
                <Text style={[styles.hintText, { color: colors.textSecondary }]}>
                  Memverifikasi Shift PIN...
                </Text>
              </View>
            ) : (
              <PinKeypad
                value={pinInput}
                onChange={(val) => void handlePinChange(val)}
                maxLength={PIN_LENGTH}
              />
            )}
          </View>
        )}
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  headerTitle: { fontSize: 17, fontWeight: '800' },
  headerSub: { fontSize: 12, marginTop: 2 },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: { padding: 16, gap: 12 },
  hintText: { fontSize: 13, lineHeight: 19 },
  centerBox: { paddingVertical: 40, alignItems: 'center', gap: 10 },
  emptyCard: { borderRadius: RADII.lg, padding: 24, alignItems: 'center', gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '800', textAlign: 'center' },
  listStack: { gap: 10 },
  opCard: {
    borderRadius: RADII.lg,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: RADII.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  opName: { fontSize: 15, fontWeight: '800' },
  opMeta: { fontSize: 12, marginTop: 2 },
  activeTag: { fontSize: 12, fontWeight: '800' },
  pinBody: { flex: 1, padding: 16, gap: 12 },
  backRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  backText: { fontSize: 14, fontWeight: '800' },
  selectedHeader: { alignItems: 'center', gap: 4, marginVertical: 6 },
  selectedName: { fontSize: 18, fontWeight: '900' },
  errorText: { fontSize: 13, fontWeight: '700', textAlign: 'center' },
});

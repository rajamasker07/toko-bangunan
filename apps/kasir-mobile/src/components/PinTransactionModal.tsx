import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';

interface PinTransactionModalProps {
  visible: boolean;
  submitting: boolean;
  errorMessage?: string | null;
  onClose: () => void;
  onSubmit: (pin: string) => void;
}

export const PinTransactionModal: React.FC<PinTransactionModalProps> = ({
  visible,
  submitting,
  errorMessage,
  onClose,
  onSubmit,
}) => {
  const [pin, setPin] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setPin('');
      setLocalError(null);
    }
  }, [visible]);

  useEffect(() => {
    if (errorMessage) {
      setPin('');
    }
  }, [errorMessage]);

  const activeError = errorMessage || localError;

  const handleDigit = (digit: string) => {
    if (submitting) return;
    setLocalError(null);
    setPin((prev) => {
      if (prev.length >= 6) return prev;
      const next = `${prev}${digit}`;
      if (next.length === 6) {
        onSubmit(next);
      }
      return next;
    });
  };

  const handleBackspace = () => {
    if (submitting) return;
    setLocalError(null);
    setPin((prev) => prev.slice(0, -1));
  };

  const handleManualSubmit = () => {
    if (pin.length !== 6) {
      setLocalError('Masukkan tepat 6 digit angka PIN.');
      return;
    }
    onSubmit(pin);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Verifikasi PIN Pelayanan</Text>
              <Text style={styles.subtitle}>
                Masukkan 6 digit PIN Anda untuk memproses transaksi & mencetak kupon.
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              disabled={submitting}
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={20} color="#0f172a" />
            </Pressable>
          </View>

          {activeError ? (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={16} color="#b91c1c" />
              <Text style={styles.errorText}>{activeError}</Text>
            </View>
          ) : null}

          <View style={styles.dotsRow}>
            {[0, 1, 2, 3, 4, 5].map((idx) => (
              <View
                key={idx}
                style={[styles.dot, idx < pin.length && styles.dotFilled]}
              />
            ))}
          </View>

          {submitting ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator size="small" color="#d97706" />
              <Text style={styles.loadingText}>Memverifikasi PIN & memproses nota...</Text>
            </View>
          ) : null}

          <View style={styles.keypadGrid}>
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((key) => (
              <Pressable
                key={key}
                disabled={submitting}
                onPress={() => {
                  if (key === 'C') {
                    setLocalError(null);
                    setPin('');
                  } else if (key === '⌫') {
                    handleBackspace();
                  } else {
                    handleDigit(key);
                  }
                }}
                style={({ pressed }) => [
                  styles.keyBtn,
                  pressed && !submitting && styles.keyBtnPressed,
                ]}
              >
                <Text style={styles.keyText}>{key}</Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.footerRow}>
            <Pressable
              onPress={onClose}
              disabled={submitting}
              style={styles.cancelBtn}
            >
              <Text style={styles.cancelBtnText}>Batal</Text>
            </Pressable>
            <Pressable
              onPress={handleManualSubmit}
              disabled={submitting || pin.length !== 6}
              style={[
                styles.confirmBtn,
                (submitting || pin.length !== 6) && styles.confirmBtnDisabled,
              ]}
            >
              <Text style={styles.confirmBtnText}>Konfirmasi</Text>
            </Pressable>
          </View>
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
    padding: 16,
  },
  sheet: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 20,
    gap: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0f172a',
  },
  subtitle: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#b91c1c',
  },
  dotsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 12,
    paddingVertical: 6,
  },
  dot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: '#cbd5e1',
    backgroundColor: 'transparent',
  },
  dotFilled: {
    borderColor: '#d97706',
    backgroundColor: '#d97706',
  },
  loadingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '600',
  },
  keypadGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'space-between',
  },
  keyBtn: {
    width: '31%',
    height: 50,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyBtnPressed: {
    backgroundColor: '#e2e8f0',
  },
  keyText: {
    fontSize: 18,
    fontWeight: '700',
    color: '#0f172a',
  },
  footerRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  cancelBtn: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  confirmBtn: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#d97706',
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtnDisabled: {
    opacity: 0.45,
  },
  confirmBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#ffffff',
  },
});

import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { useAppTheme } from '../context/ThemeContext';
import { PinKeypad } from './ui/PinKeypad';
import { FieldButton } from './ui/FieldButton';
import { MAX_PIN_ATTEMPTS, PIN_LENGTH } from '../utils/quickPin';
import { triggerFieldFeedback } from '../utils/feedback';
import { getRoleDisplayLabel } from '../utils/rbac';

/**
 * Layar kunci shift cepat (F1): membungkus sesi JWT aktif dengan Quick PIN / Biometrik lokal
 * sehingga operator lapangan tidak perlu mengetik ulang kata sandi panjang.
 */
export const LockScreen: React.FC = () => {
  const {
    user,
    pinEnabled,
    biometricEnabled,
    biometricSupported,
    unlockWithPin,
    unlockWithBiometric,
    logout,
  } = useAuth();
  const { colors } = useAppTheme();

  const [pin, setPin] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const canUseBiometric = biometricEnabled && biometricSupported;

  useEffect(() => {
    if (canUseBiometric) {
      unlockWithBiometric().then((ok) => {
        if (ok) triggerFieldFeedback('success');
      });
    }
  }, [canUseBiometric, unlockWithBiometric]);

  const handlePinChange = async (nextPin: string) => {
    setPin(nextPin);
    setErrorMsg(null);

    if (nextPin.length === PIN_LENGTH) {
      setVerifying(true);
      const res = await unlockWithPin(nextPin);
      setVerifying(false);

      if (res.ok) {
        await triggerFieldFeedback('success');
        setPin('');
      } else {
        await triggerFieldFeedback('error');
        setPin('');
        if (res.lockedOut) {
          setErrorMsg('Terlalu banyak percobaan salah. Silakan login ulang dengan kata sandi.');
        } else {
          setErrorMsg(
            `PIN salah. Sisa percobaan: ${res.remainingAttempts} dari ${MAX_PIN_ATTEMPTS}.`
          );
        }
      }
    }
  };

  const handleBiometric = async () => {
    setErrorMsg(null);
    const ok = await unlockWithBiometric();
    if (ok) {
      await triggerFieldFeedback('success');
    } else {
      await triggerFieldFeedback('warning');
      setErrorMsg('Verifikasi biometrik dibatalkan atau gagal.');
    }
  };

  return (
    <SafeAreaView style={[styles.overlay, { backgroundColor: colors.bg }]}>
      <View style={styles.content}>
        <View style={styles.header}>
          <View style={[styles.iconBox, { backgroundColor: colors.primary }]}>
            <Ionicons name="lock-closed" size={28} color={colors.primaryText} />
          </View>
          <Text style={[styles.title, { color: colors.text }]}>Sesi Shift Terkunci</Text>
          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
            {user?.full_name || 'Operator'} • {getRoleDisplayLabel(user?.role)}
          </Text>
        </View>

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

        {pinEnabled ? (
          <PinKeypad
            value={pin}
            maxLength={PIN_LENGTH}
            onChange={handlePinChange}
            showBiometric={canUseBiometric}
            onBiometricPress={handleBiometric}
            disabled={verifying}
          />
        ) : (
          <View style={styles.bioOnlyBox}>
            <FieldButton
              label="Buka dengan Sidik Jari / Face ID"
              onPress={handleBiometric}
              icon={<Ionicons name="finger-print" size={22} color={colors.primaryText} />}
            />
          </View>
        )}

        <View style={styles.footer}>
          <FieldButton
            label="Ganti Akun / Login Kata Sandi"
            variant="outline"
            onPress={() => logout()}
            icon={<Ionicons name="log-out-outline" size={18} color={colors.text} />}
          />
        </View>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 100,
  },
  content: {
    flex: 1,
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingVertical: 28,
  },
  header: {
    alignItems: 'center',
    gap: 8,
  },
  iconBox: {
    width: 60,
    height: 60,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
  },
  subtitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 12,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  bioOnlyBox: {
    width: '100%',
    maxWidth: 320,
    alignSelf: 'center',
  },
  footer: {
    width: '100%',
    maxWidth: 320,
    alignSelf: 'center',
  },
});

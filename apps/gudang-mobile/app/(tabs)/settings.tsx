import React, { useEffect, useState } from 'react';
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
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useAppUpdate } from '../../src/context/AppUpdateContext';
import { preferencesStore, type ThemeMode } from '../../src/storage/preferences';
import { getLatestServerVersion, getServerOrigin, mobileApi } from '../../src/services/apiClient';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { PinKeypad } from '../../src/components/ui/PinKeypad';
import { SwitchOperatorModal } from '../../src/components/operations/SwitchOperatorModal';
import { MIN_TOUCH_SIZE, RADII, THEME_LABELS } from '../../src/theme/tokens';
import { formatFileSizeLabel } from '../../src/utils/appUpdater';
import { PIN_LENGTH } from '../../src/utils/quickPin';
import { triggerFieldFeedback } from '../../src/utils/feedback';

const IS_DEV_MODE = typeof __DEV__ !== 'undefined' && __DEV__;

const AUTO_LOCK_OPTIONS = [
  { label: '1 Menit', minutes: 1 },
  { label: '5 Menit', minutes: 5 },
  { label: '15 Menit', minutes: 15 },
  { label: 'Nonaktif', minutes: 0 },
];

export default function SettingsScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const {
    pinEnabled,
    biometricEnabled,
    biometricSupported,
    pushRegistration,
    refreshPushRegistration,
    configureQuickPin,
    disableQuickPin,
    toggleBiometric,
    lockSession,
    logout,
  } = useAuth();
  const { colors, mode, setThemeMode } = useAppTheme();
  const {
    isOffline,
    isSyncing,
    isCatalogSyncing,
    pendingCount,
    conflictCount,
    failedCount,
    mirrorStats,
    syncNow,
    syncCatalog,
  } = useOfflineSync();
  const {
    githubRepo,
    availableUpdate,
    lastCheckedAt,
    isChecking: isCheckingUpdate,
    checkForUpdate,
    openUpdateModal,
  } = useAppUpdate();

  // Issue #19: Preferensi Push Notification & Status Shift PIN Server
  const { data: notifPrefs, refetch: refetchNotifPrefs } = useQuery({
    queryKey: ['notification-preferences'],
    queryFn: () => mobileApi.getNotificationPreferences(),
  });

  const { data: shiftPinStatus, refetch: refetchShiftPinStatus } = useQuery({
    queryKey: ['shift-pin-status'],
    queryFn: () => mobileApi.getShiftPinStatus(),
  });

  const [quietStart, setQuietStart] = useState('21:00');
  const [quietEnd, setQuietEnd] = useState('07:00');
  const [savingQuiet, setSavingQuiet] = useState(false);
  const [sendingTestPush, setSendingTestPush] = useState(false);

  // Modal Pengaturan Shift PIN Server (Multi-Operator F1)
  const [serverPinModalOpen, setServerPinModalOpen] = useState(false);
  const [serverPinAction, setServerPinAction] = useState<'set' | 'remove'>('set');
  const [serverPinPassword, setServerPinPassword] = useState('');
  const [serverPinCode, setServerPinCode] = useState('');
  const [savingServerPin, setSavingServerPin] = useState(false);
  const [switchModalOpen, setSwitchModalOpen] = useState(false);

  useEffect(() => {
    if (!notifPrefs) return;
    setQuietStart(notifPrefs.quiet_hours_start || '');
    setQuietEnd(notifPrefs.quiet_hours_end || '');
  }, [notifPrefs]);

  const handleToggleNotifPref = async (
    key:
      | 'stock_out_enabled'
      | 'stock_low_enabled'
      | 'reservation_overdue_enabled'
      | 'reservation_due_soon_enabled'
      | 'opname_approval_enabled',
    value: boolean
  ) => {
    try {
      await mobileApi.updateNotificationPreferences({ [key]: value });
      await refetchNotifPrefs();
    } catch (err: any) {
      Alert.alert('Gagal Menyimpan Preferensi', err?.message || 'Terjadi kesalahan.');
    }
  };

  const handleSaveQuietHours = async () => {
    setSavingQuiet(true);
    try {
      await mobileApi.updateNotificationPreferences({
        quiet_hours_start: quietStart.trim() ? quietStart.trim() : null,
        quiet_hours_end: quietEnd.trim() ? quietEnd.trim() : null,
      });
      await refetchNotifPrefs();
      triggerFieldFeedback('success');
      Alert.alert('Tersimpan', 'Pengaturan jam tenang notifikasi berhasil diperbarui.');
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Format Tidak Valid', err?.message || 'Gunakan format HH:MM (contoh 21:00).');
    } finally {
      setSavingQuiet(false);
    }
  };

  const handleSendTestPush = async () => {
    if (!IS_DEV_MODE || sendingTestPush) return;
    setSendingTestPush(true);
    try {
      const res = await mobileApi.sendTestNotification();
      await queryClient.invalidateQueries({ queryKey: ['notifications-unread-count'] });
      await queryClient.invalidateQueries({ queryKey: ['notifications-inbox'] });
      triggerFieldFeedback('success');
      Alert.alert(
        'Notifikasi Uji Diproses',
        res.tokens_targeted > 0
          ? `Terkirim ke ${res.tokens_sent}/${res.tokens_targeted} perangkat terdaftar & masuk ke Kotak Masuk Notifikasi.`
          : 'Tersimpan di Kotak Masuk Notifikasi (remote push akan otomatis aktif saat memakai Expo Dev Build).'
      );
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Mengirim Uji', err?.message || 'Terjadi kesalahan.');
    } finally {
      setSendingTestPush(false);
    }
  };

  const handleSubmitServerPin = async () => {
    if (savingServerPin) return;
    if (!serverPinPassword) {
      Alert.alert('Password Wajib', 'Masukkan password akun Anda saat ini.');
      return;
    }
    if (serverPinAction === 'set' && !/^\d{6}$/.test(serverPinCode.trim())) {
      Alert.alert('PIN Tidak Valid', 'Shift PIN harus terdiri dari tepat 6 digit angka.');
      return;
    }

    setSavingServerPin(true);
    try {
      if (serverPinAction === 'set') {
        await mobileApi.setShiftPin(serverPinPassword, serverPinCode.trim());
      } else {
        await mobileApi.removeShiftPin(serverPinPassword);
      }
      await refetchShiftPinStatus();
      triggerFieldFeedback('success');
      setServerPinModalOpen(false);
      setServerPinPassword('');
      setServerPinCode('');
      Alert.alert(
        'Berhasil',
        serverPinAction === 'set'
          ? 'Shift PIN 6 digit tersimpan di server. Anda kini bisa berganti shift cepat di perangkat bersama.'
          : 'Shift PIN server telah dinonaktifkan.'
      );
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal', err?.message || 'Password salah atau gagal memproses Shift PIN.');
    } finally {
      setSavingServerPin(false);
    }
  };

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

  const handleCheckAppUpdate = async () => {
    const outcome = await checkForUpdate({ manual: true });
    if (outcome.status === 'up_to_date') {
      await triggerFieldFeedback('success');
      Alert.alert(
        'Aplikasi Sudah Terbaru',
        `UD Sahabat Gudang v${outcome.currentVersion} adalah versi rilis terbaru dari ${outcome.githubRepo}.`
      );
    } else if (outcome.status === 'error') {
      Alert.alert('Gagal Memeriksa Pembaruan', outcome.message);
    }
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.bg }]}
      contentContainerStyle={styles.content}
    >
      {availableUpdate ? (
        <Pressable
          onPress={openUpdateModal}
          style={[
            styles.card,
            {
              backgroundColor: availableUpdate.isForceUpdate
                ? colors.dangerSoft
                : colors.primarySoft,
              borderColor: availableUpdate.isForceUpdate
                ? colors.dangerBorder
                : colors.primaryBorder,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.rowBetween}>
            <View style={styles.rowMeta}>
              <Text
                style={[
                  styles.sectionTitle,
                  { color: availableUpdate.isForceUpdate ? colors.danger : colors.primary },
                ]}
              >
                Pembaruan Tersedia: v{availableUpdate.latestVersion}
              </Text>
              <Text style={[styles.rowSub, { color: colors.textSecondary }]}>
                Ukuran {formatFileSizeLabel(availableUpdate.apk.sizeBytes)} • Ketuk untuk melihat
                catatan rilis dan memasang langsung.
              </Text>
            </View>
            <Ionicons
              name="cloud-download"
              size={24}
              color={availableUpdate.isForceUpdate ? colors.danger : colors.primary}
            />
          </View>
        </Pressable>
      ) : null}

      {/* Mode Offline & Cermin Katalog Lokal (SQLite + FIFO Outbox — Issue #20) */}
      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.surface,
            borderColor: conflictCount > 0 ? colors.dangerBorder : colors.border,
            borderWidth: colors.borderWidth,
          },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: colors.text }]}>
          Mode Offline & Cermin Katalog Lokal
        </Text>
        <Text style={[styles.rowSub, { color: colors.textSecondary }]}>
          Status: {isOffline ? 'Offline (Cermin Lokal Aktif)' : 'Online'} • Engine:{' '}
          {mirrorStats.storageEngine === 'sqlite'
            ? 'SQLite Native (WAL)'
            : `${mirrorStats.storageEngine.toUpperCase()} Fallback`}
        </Text>
        <Text style={[styles.rowSub, { color: colors.textMuted }]}>
          Cermin Lokal: {mirrorStats.productCount} produk, {mirrorStats.variantCount} varian •
          Antrean: {pendingCount} menunggu, {conflictCount} konflik, {failedCount} gagal
        </Text>
        <Text style={[styles.rowSub, { color: colors.textMuted }]}>
          Delta Sync Terakhir:{' '}
          {mirrorStats.lastSyncAt
            ? new Date(mirrorStats.lastSyncAt).toLocaleString('id-ID')
            : 'Belum pernah'}
        </Text>

        <View style={styles.btnRow}>
          <FieldButton
            label="Sync Delta"
            compact
            style={styles.flex}
            disabled={isOffline || isCatalogSyncing}
            loading={isCatalogSyncing}
            onPress={async () => {
              const res = await syncCatalog(false);
              if (res) {
                triggerFieldFeedback('success');
                Alert.alert(
                  'Delta Sync Selesai',
                  `${res.productsUpserted} produk diperbarui, ${res.deletedProducts + res.deletedVariants} item terhapus.`
                );
              }
            }}
          />
          <FieldButton
            label="Sync Penuh"
            variant="outline"
            compact
            style={styles.flex}
            disabled={isOffline || isCatalogSyncing}
            onPress={async () => {
              const res = await syncCatalog(true);
              if (res) {
                triggerFieldFeedback('success');
                Alert.alert(
                  'Sinkronisasi Penuh Selesai',
                  `${res.productsUpserted} produk berhasil dicerminkan ke penyimpanan lokal.`
                );
              }
            }}
          />
        </View>

        <FieldButton
          label={
            conflictCount > 0
              ? `Buka Antrean & Selesaikan ${conflictCount} Konflik`
              : pendingCount + failedCount > 0
                ? `Buka Antrean Sinkronisasi (${pendingCount + failedCount})`
                : 'Buka Antrean Sinkronisasi & Status Offline'
          }
          variant={conflictCount > 0 ? 'danger' : 'secondary'}
          compact
          loading={isSyncing}
          onPress={() => {
            if (!isOffline && pendingCount > 0) {
              void syncNow();
            }
            router.push('/sync-queue' as any);
          }}
        />
      </View>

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

      {/* Push Notification & Alert Kritis (Issue #19 E3) */}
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
          Notifikasi Push & Alert Kritis (E3)
        </Text>

        <View
          style={[
            styles.pushStatusBox,
            {
              backgroundColor:
                pushRegistration?.status === 'registered'
                  ? colors.successSoft
                  : pushRegistration?.status === 'denied' || pushRegistration?.status === 'error'
                    ? colors.warningSoft
                    : colors.infoSoft,
              borderColor:
                pushRegistration?.status === 'registered'
                  ? colors.successBorder
                  : pushRegistration?.status === 'denied' || pushRegistration?.status === 'error'
                    ? colors.warningBorder
                    : colors.infoBorder,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Ionicons
            name={
              pushRegistration?.status === 'registered'
                ? 'notifications'
                : 'information-circle-outline'
            }
            size={18}
            color={
              pushRegistration?.status === 'registered'
                ? colors.success
                : pushRegistration?.status === 'denied' || pushRegistration?.status === 'error'
                  ? colors.warning
                  : colors.info
            }
          />
          <Text style={[styles.rowSub, { color: colors.text, flex: 1 }]}>
            {pushRegistration?.message || 'Memeriksa status registrasi perangkat...'}
          </Text>
        </View>

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>Alert Stok Habis</Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              Notifikasi saat varian bebas jual mencapai 0
            </Text>
          </View>
          <Switch
            value={notifPrefs?.stock_out_enabled ?? true}
            onValueChange={(v) => void handleToggleNotifPref('stock_out_enabled', v)}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
          />
        </View>

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>Alert Stok Menipis</Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              Notifikasi saat stok di bawah batas minimum
            </Text>
          </View>
          <Switch
            value={notifPrefs?.stock_low_enabled ?? true}
            onValueChange={(v) => void handleToggleNotifPref('stock_low_enabled', v)}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
          />
        </View>

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>Titipan Overdue</Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              Peringatan saat titipan pelanggan melewati batas ambil
            </Text>
          </View>
          <Switch
            value={notifPrefs?.reservation_overdue_enabled ?? true}
            onValueChange={(v) => void handleToggleNotifPref('reservation_overdue_enabled', v)}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
          />
        </View>

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>
              Titipan Jatuh Tempo (&lt; 24 Jam)
            </Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              Pengingat persiapan muatan sebelum deadline
            </Text>
          </View>
          <Switch
            value={notifPrefs?.reservation_due_soon_enabled ?? true}
            onValueChange={(v) => void handleToggleNotifPref('reservation_due_soon_enabled', v)}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
          />
        </View>

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>Approval Stock Opname</Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              Khusus Admin/Owner saat ada selisih opname butuh persetujuan
            </Text>
          </View>
          <Switch
            value={notifPrefs?.opname_approval_enabled ?? true}
            onValueChange={(v) => void handleToggleNotifPref('opname_approval_enabled', v)}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
          />
        </View>

        <View style={[styles.divider, { backgroundColor: colors.border }]} />

        <Text style={[styles.rowTitle, { color: colors.text }]}>
          Jam Tenang (Quiet Hours — Format HH:MM)
        </Text>
        <View style={styles.btnRow}>
          <TextInput
            value={quietStart}
            onChangeText={setQuietStart}
            placeholder="21:00"
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              styles.flex,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
                color: colors.text,
              },
            ]}
          />
          <TextInput
            value={quietEnd}
            onChangeText={setQuietEnd}
            placeholder="07:00"
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              styles.flex,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
                color: colors.text,
              },
            ]}
          />
          <FieldButton
            label="Simpan"
            compact
            loading={savingQuiet}
            onPress={() => void handleSaveQuietHours()}
          />
        </View>

        <View style={styles.btnRow}>
          {IS_DEV_MODE ? (
            <FieldButton
              label="Kirim Uji (Dev)"
              variant="secondary"
              compact
              style={styles.flex}
              loading={sendingTestPush}
              onPress={() => void handleSendTestPush()}
            />
          ) : null}
          <FieldButton
            label="Kotak Masuk"
            variant="outline"
            compact
            style={styles.flex}
            onPress={() => router.push('/notifications' as any)}
          />
          <FieldButton
            label="Sinkron Token"
            variant="outline"
            compact
            style={IS_DEV_MODE ? undefined : styles.flex}
            onPress={() => void refreshPushRegistration()}
          />
        </View>
      </View>

      {/* PIN Shift Multi-Operator Server (Issue #19 F1) */}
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
          PIN Shift Multi-Operator (HP Bersama — F1)
        </Text>
        <Text style={[styles.rowSub, { color: colors.textSecondary }]}>
          Status Shift PIN Anda:{' '}
          <Text style={{ fontWeight: '800', color: shiftPinStatus?.pin_configured ? colors.success : colors.textMuted }}>
            {shiftPinStatus?.pin_configured ? 'Aktif (Tersimpan di Server)' : 'Belum Diatur'}
          </Text>
        </Text>
        <View style={styles.btnRow}>
          <FieldButton
            label={shiftPinStatus?.pin_configured ? 'Ubah PIN Shift' : 'Atur PIN Shift'}
            compact
            style={styles.flex}
            onPress={() => {
              setServerPinAction('set');
              setServerPinPassword('');
              setServerPinCode('');
              setServerPinModalOpen(true);
            }}
          />
          <FieldButton
            label="Ganti Operator"
            variant="secondary"
            compact
            style={styles.flex}
            onPress={() => setSwitchModalOpen(true)}
          />
        </View>
        {shiftPinStatus?.pin_configured ? (
          <FieldButton
            label="Nonaktifkan PIN Shift Server"
            variant="outline"
            compact
            onPress={() => {
              setServerPinAction('remove');
              setServerPinPassword('');
              setServerPinCode('');
              setServerPinModalOpen(true);
            }}
          />
        ) : null}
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

        <View style={styles.rowBetween}>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>
              Pembaruan Internal (GitHub Releases)
            </Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]}>
              Sumber: {githubRepo}
              {lastCheckedAt
                ? ` • Dicek ${new Date(lastCheckedAt).toLocaleTimeString('id-ID', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}`
                : ''}
            </Text>
          </View>
        </View>

        <View style={styles.btnRow}>
          <FieldButton
            label={availableUpdate ? `Lihat Update v${availableUpdate.latestVersion}` : 'Cek Pembaruan'}
            variant={availableUpdate ? 'primary' : 'outline'}
            compact
            style={styles.flex}
            loading={isCheckingUpdate}
            onPress={() => {
              if (availableUpdate) {
                openUpdateModal();
              } else {
                void handleCheckAppUpdate();
              }
            }}
            icon={
              <Ionicons
                name="refresh-outline"
                size={18}
                color={availableUpdate ? colors.primaryText : colors.text}
              />
            }
          />
          {availableUpdate ? (
            <FieldButton
              label="Cek Ulang"
              variant="outline"
              compact
              loading={isCheckingUpdate}
              onPress={() => void handleCheckAppUpdate()}
            />
          ) : null}
        </View>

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

      {/* Modal Atur / Nonaktifkan Shift PIN Server */}
      <Modal
        visible={serverPinModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setServerPinModalOpen(false)}
      >
        <View style={styles.serverPinOverlay}>
          <View
            style={[
              styles.serverPinCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              {serverPinAction === 'set'
                ? 'Atur Shift PIN 6 Digit (Server)'
                : 'Nonaktifkan Shift PIN Server'}
            </Text>
            <Text style={[styles.rowSub, { color: colors.textSecondary }]}>
              Verifikasi password akun Anda saat ini untuk keamanan.
            </Text>

            <TextInput
              value={serverPinPassword}
              onChangeText={setServerPinPassword}
              placeholder="Password akun saat ini"
              placeholderTextColor={colors.textMuted}
              secureTextEntry
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
            />

            {serverPinAction === 'set' ? (
              <TextInput
                value={serverPinCode}
                onChangeText={(txt) => setServerPinCode(txt.replace(/[^0-9]/g, '').slice(0, 6))}
                placeholder="Shift PIN 6 digit (contoh: 482910)"
                placeholderTextColor={colors.textMuted}
                keyboardType="number-pad"
                secureTextEntry
                maxLength={6}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
              />
            ) : null}

            <View style={styles.btnRow}>
              <FieldButton
                label="Batal"
                variant="outline"
                compact
                style={styles.flex}
                disabled={savingServerPin}
                onPress={() => setServerPinModalOpen(false)}
              />
              <FieldButton
                label={serverPinAction === 'set' ? 'Simpan PIN' : 'Nonaktifkan'}
                variant={serverPinAction === 'set' ? 'primary' : 'danger'}
                compact
                style={styles.flex}
                loading={savingServerPin}
                onPress={() => void handleSubmitServerPin()}
              />
            </View>
          </View>
        </View>
      </Modal>

      <SwitchOperatorModal
        visible={switchModalOpen}
        onClose={() => setSwitchModalOpen(false)}
        onSwitched={(name) => {
          Alert.alert('Operator Shift Berganti', `Sekarang Anda bertugas sebagai ${name}.`);
        }}
      />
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
  pushStatusBox: {
    borderRadius: RADII.md,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  serverPinOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    padding: 20,
  },
  serverPinCard: {
    borderRadius: RADII.xl,
    padding: 18,
    gap: 10,
  },
});

import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { BluetoothPrinterDevice } from '../../modules/thermal-printer';
import { usePrinter } from '../context/PrinterContext';
import {
  listPairedPrintersSafe,
  pairAndConnectPrinter,
  scanNearbyPrintersSafe,
} from '../services/thermalPrinterService';

interface PrinterSettingsModalProps {
  visible: boolean;
  onClose: () => void;
}

export const PrinterSettingsContent: React.FC = () => {
  const { width } = useWindowDimensions();
  const isTwoCol = width >= 720;

  const {
    preferences,
    hardwareStatus,
    isPrinting,
    updatePreferences,
    forgetPrinter,
    refreshHardwareStatus,
    printTestThermal,
  } = usePrinter();

  const [pairedDevices, setPairedDevices] = useState<BluetoothPrinterDevice[]>([]);
  const [nearbyDevices, setNearbyDevices] = useState<BluetoothPrinterDevice[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [pairingAddress, setPairingAddress] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadPaired = useCallback(async () => {
    refreshHardwareStatus();
    if (!hardwareStatus.supported) {
      setPairedDevices([]);
      return;
    }
    setLoadingDevices(true);
    try {
      const list = await listPairedPrintersSafe();
      setPairedDevices(list);
    } catch (err: any) {
      setBanner({
        type: 'error',
        text: err?.message || 'Gagal membaca daftar printer Bluetooth terpasang.',
      });
    } finally {
      setLoadingDevices(false);
    }
  }, [hardwareStatus.supported, refreshHardwareStatus]);

  useEffect(() => {
    setBanner(null);
    loadPaired();
  }, [loadPaired]);

  const handleScanNearby = async () => {
    setBanner(null);
    setScanning(true);
    try {
      const found = await scanNearbyPrintersSafe(7000);
      const pairedSet = new Set(pairedDevices.map((d) => d.address.toUpperCase()));
      setNearbyDevices(found.filter((d) => !pairedSet.has(d.address.toUpperCase())));
      if (found.length === 0) {
        setBanner({
          type: 'error',
          text: 'Tidak ada perangkat Bluetooth ditemukan. Pastikan printer menyala & mode discoverable.',
        });
      }
    } catch (err: any) {
      setBanner({
        type: 'error',
        text: err?.message || 'Gagal memindai perangkat Bluetooth.',
      });
    } finally {
      setScanning(false);
    }
  };

  const handleSelectAndTestConnect = async (device: BluetoothPrinterDevice) => {
    setBanner(null);
    setPairingAddress(device.address);
    try {
      await pairAndConnectPrinter(device.address);
      updatePreferences({
        printerAddress: device.address,
        printerName: device.name || device.address,
      });
      await loadPaired();
      setNearbyDevices((prev) => prev.filter((d) => d.address !== device.address));
      setBanner({
        type: 'success',
        text: `Printer utama disetel ke ${device.name} (${device.address}).`,
      });
    } catch (err: any) {
      // Tetap simpan jika pengguna memilih perangkat paired meski saat ini sedang off
      if (device.bonded) {
        updatePreferences({
          printerAddress: device.address,
          printerName: device.name || device.address,
        });
        setBanner({
          type: 'error',
          text: `Printer disimpan sebagai utama, namun koneksi langsung gagal (${err?.message || 'printer mati'}). Fallback PDF tetap aktif.`,
        });
      } else {
        setBanner({
          type: 'error',
          text: err?.message || 'Gagal pairing dengan printer Bluetooth.',
        });
      }
    } finally {
      setPairingAddress(null);
    }
  };

  const handleTestPrint = async (forceFallback: boolean) => {
    setBanner(null);
    const res = await printTestThermal(forceFallback);
    if (!res.ok) {
      setBanner({
        type: 'error',
        text: res.error || 'Gagal menjalankan Test Print.',
      });
      return;
    }
    if (res.method === 'bluetooth') {
      setBanner({
        type: 'success',
        text: `Test Print berhasil dikirim ke ${res.printerName || 'Printer Thermal'}.`,
      });
    } else {
      setBanner({
        type: 'success',
        text: res.fallbackReason
          ? `${res.fallbackReason} Dialog cetak sistem/PDF dibuka.`
          : 'Dialog Test Print sistem / PDF dibuka.',
      });
    }
  };

  return (
    <>
          {banner ? (
            <View
              style={[
                styles.banner,
                banner.type === 'success' ? styles.bannerSuccess : styles.bannerError,
              ]}
            >
              <Text
                style={[
                  styles.bannerText,
                  { color: banner.type === 'success' ? '#166534' : '#b91c1c' },
                ]}
              >
                {banner.text}
              </Text>
            </View>
          ) : null}

          <ScrollView contentContainerStyle={styles.body}>
            <View style={[styles.columns, !isTwoCol && { flexDirection: 'column' }]}>
              {/* Kolom Kiri: Konfigurasi Kertas & Printer Tersimpan */}
              <View style={styles.col}>
                <Text style={styles.sectionTitle}>Konfigurasi Kertas & Cetak</Text>

                <View style={styles.card}>
                  <Text style={styles.fieldLabel}>Ukuran Kertas Thermal</Text>
                  <View style={styles.segmentedRow}>
                    {([58, 80] as const).map((w) => {
                      const active = preferences.paperWidth === w;
                      return (
                        <Pressable
                          key={w}
                          onPress={() => updatePreferences({ paperWidth: w })}
                          style={[styles.segBtn, active && styles.segBtnActive]}
                        >
                          <Text style={[styles.segText, active && styles.segTextActive]}>
                            {w}mm ({w === 80 ? '48 kol' : '32 kol'})
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <Text style={[styles.fieldLabel, { marginTop: 12 }]}>Mode Cetak QR Code</Text>
                  <View style={styles.segmentedRow}>
                    {(
                      [
                        { key: 'raster', label: 'Raster Bitmap (Aman)' },
                        { key: 'native', label: 'ESC/POS Native' },
                      ] as const
                    ).map((opt) => {
                      const active = preferences.qrMode === opt.key;
                      return (
                        <Pressable
                          key={opt.key}
                          onPress={() => updatePreferences({ qrMode: opt.key })}
                          style={[styles.segBtn, active && styles.segBtnActive]}
                        >
                          <Text style={[styles.segText, active && styles.segTextActive]}>
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <View style={styles.switchRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.switchTitle}>Cetak Otomatis Saat Konfirmasi Nota</Text>
                      <Text style={styles.switchSub}>
                        Langsung cetak saat modal pratinjau dibuka setelah konfirmasi kasir
                      </Text>
                    </View>
                    <Switch
                      value={preferences.autoPrintOnConfirm}
                      onValueChange={(val) => {
                        updatePreferences({ autoPrintOnConfirm: val });
                      }}
                      trackColor={{ false: '#cbd5e1', true: '#f59e0b' }}
                      thumbColor="#ffffff"
                    />
                  </View>
                </View>

                <Text style={styles.sectionTitle}>Printer Utama Tersimpan (MMKV)</Text>
                <View style={styles.card}>
                  {preferences.printerAddress ? (
                    <>
                      <View style={styles.savedRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.savedName}>{preferences.printerName || 'Printer Thermal'}</Text>
                          <Text style={styles.savedAddr}>{preferences.printerAddress}</Text>
                        </View>
                        <View
                          style={[
                            styles.statusPill,
                            hardwareStatus.connected
                              ? { backgroundColor: '#dcfce7' }
                              : { backgroundColor: '#fef3c7' },
                          ]}
                        >
                          <Text
                            style={[
                              styles.statusPillText,
                              { color: hardwareStatus.connected ? '#166534' : '#92400e' },
                            ]}
                          >
                            {hardwareStatus.connected ? 'Terhubung' : 'Siap / Standby'}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.actionRow}>
                        <Pressable
                          disabled={isPrinting}
                          onPress={() => handleTestPrint(false)}
                          style={styles.primaryBtn}
                        >
                          {isPrinting ? (
                            <ActivityIndicator size="small" color="#ffffff" />
                          ) : (
                            <>
                              <Ionicons name="receipt-outline" size={16} color="#ffffff" />
                              <Text style={styles.primaryBtnText}>Test Print Thermal</Text>
                            </>
                          )}
                        </Pressable>

                        <Pressable
                          onPress={() => forgetPrinter()}
                          style={styles.dangerOutlineBtn}
                        >
                          <Text style={styles.dangerOutlineText}>Lupakan</Text>
                        </Pressable>
                      </View>
                    </>
                  ) : (
                    <Text style={styles.emptyNote}>
                      Belum ada printer Bluetooth dipilih. Pilih dari daftar di samping atau gunakan
                      cetak sistem/PDF di bawah.
                    </Text>
                  )}

                  <Pressable
                    disabled={isPrinting}
                    onPress={() => handleTestPrint(true)}
                    style={styles.secondaryBtn}
                  >
                    <Ionicons name="document-text-outline" size={16} color="#0f172a" />
                    <Text style={styles.secondaryBtnText}>Uji Fallback Sistem / PDF (expo-print)</Text>
                  </Pressable>
                </View>
              </View>

              {/* Kolom Kanan: Daftar Perangkat Bluetooth */}
              <View style={styles.col}>
                <View style={styles.devicesHeader}>
                  <Text style={styles.sectionTitle}>Perangkat Bluetooth</Text>
                  <View style={styles.devicesActions}>
                    <Pressable onPress={loadPaired} style={styles.iconSmallBtn}>
                      <Ionicons name="refresh" size={16} color="#0f172a" />
                    </Pressable>
                    <Pressable
                      disabled={scanning || !hardwareStatus.supported}
                      onPress={handleScanNearby}
                      style={[
                        styles.scanBtn,
                        (!hardwareStatus.supported || scanning) && { opacity: 0.6 },
                      ]}
                    >
                      {scanning ? (
                        <ActivityIndicator size="small" color="#ffffff" />
                      ) : (
                        <>
                          <Ionicons name="bluetooth" size={15} color="#ffffff" />
                          <Text style={styles.scanBtnText}>Scan Sekitar</Text>
                        </>
                      )}
                    </Pressable>
                  </View>
                </View>

                {!hardwareStatus.supported ? (
                  <View style={styles.infoCard}>
                    <Ionicons name="information-circle-outline" size={18} color="#1d4ed8" />
                    <Text style={styles.infoText}>
                      Bluetooth native hanya aktif pada APK / Expo Dev Build Android. Pada Web atau
                      Expo Go, cetak otomatis memakai fallback sistem / PDF (`expo-print`).
                    </Text>
                  </View>
                ) : !hardwareStatus.enabled ? (
                  <View style={styles.warnCard}>
                    <Ionicons name="warning-outline" size={18} color="#b45309" />
                    <Text style={styles.warnText}>
                      Bluetooth tablet sedang nonaktif. Aktifkan Bluetooth di pengaturan Android untuk
                      menghubungkan printer thermal.
                    </Text>
                  </View>
                ) : null}

                <View style={styles.card}>
                  <Text style={styles.fieldLabel}>Perangkat Terpasang (Paired)</Text>
                  {loadingDevices ? (
                    <ActivityIndicator style={{ marginVertical: 12 }} color="#d97706" />
                  ) : pairedDevices.length === 0 ? (
                    <Text style={styles.emptyNote}>
                      Belum ada perangkat terpasang. Tekan "Scan Sekitar" untuk mencari printer baru.
                    </Text>
                  ) : (
                    pairedDevices.map((dev) => {
                      const isSelected =
                        preferences.printerAddress?.toUpperCase() === dev.address.toUpperCase();
                      const isBusy = pairingAddress === dev.address;
                      return (
                        <View
                          key={dev.address}
                          style={[styles.deviceRow, isSelected && styles.deviceRowSelected]}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={styles.deviceName}>{dev.name}</Text>
                            <Text style={styles.deviceAddr}>{dev.address}</Text>
                          </View>
                          <Pressable
                            disabled={isBusy}
                            onPress={() => handleSelectAndTestConnect(dev)}
                            style={[
                              styles.selectBtn,
                              isSelected && styles.selectBtnActive,
                            ]}
                          >
                            {isBusy ? (
                              <ActivityIndicator size="small" color="#ffffff" />
                            ) : (
                              <Text
                                style={[
                                  styles.selectBtnText,
                                  isSelected && styles.selectBtnTextActive,
                                ]}
                              >
                                {isSelected ? 'Utama ✓' : 'Pilih'}
                              </Text>
                            )}
                          </Pressable>
                        </View>
                      );
                    })
                  )}

                  {nearbyDevices.length > 0 ? (
                    <>
                      <Text style={[styles.fieldLabel, { marginTop: 12 }]}>
                        Perangkat Ditemukan Sekitar
                      </Text>
                      {nearbyDevices.map((dev) => {
                        const isBusy = pairingAddress === dev.address;
                        return (
                          <View key={dev.address} style={styles.deviceRow}>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.deviceName}>{dev.name}</Text>
                              <Text style={styles.deviceAddr}>{dev.address}</Text>
                            </View>
                            <Pressable
                              disabled={isBusy}
                              onPress={() => handleSelectAndTestConnect(dev)}
                              style={styles.pairBtn}
                            >
                              {isBusy ? (
                                <ActivityIndicator size="small" color="#ffffff" />
                              ) : (
                                <Text style={styles.pairBtnText}>Pair & Set</Text>
                              )}
                            </Pressable>
                          </View>
                        );
                      })}
                    </>
                  ) : null}
                </View>
              </View>
            </View>
          </ScrollView>
    </>
  );
};

export const PrinterSettingsModal: React.FC<PrinterSettingsModalProps> = ({
  visible,
  onClose,
}) => {
  if (!visible) return null;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={styles.headerIcon}>
              <Ionicons name="print" size={20} color="#0f172a" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Pengaturan Mini Thermal Printer Bluetooth</Text>
              <Text style={styles.subtitle}>
                Simpan printer utama 58mm/80mm di MMKV • Fallback otomatis ke expo-print bila terputus
              </Text>
            </View>
            <Pressable onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color="#475569" />
            </Pressable>
          </View>
          <PrinterSettingsContent />
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  sheet: {
    width: '100%',
    maxWidth: 900,
    maxHeight: '92%',
    backgroundColor: '#f8fafc',
    borderRadius: 16,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  headerIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#fef3c7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 12, color: '#475569', marginTop: 2 },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  banner: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: 1,
  },
  bannerSuccess: { backgroundColor: '#dcfce7', borderBottomColor: '#86efac' },
  bannerError: { backgroundColor: '#fee2e2', borderBottomColor: '#fecaca' },
  bannerText: { fontSize: 12, fontWeight: '700' },
  body: { padding: 14 },
  columns: { flexDirection: 'row', gap: 14 },
  col: { flex: 1, gap: 10 },
  sectionTitle: { fontSize: 13, fontWeight: '800', color: '#0f172a' },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 12,
    gap: 8,
  },
  fieldLabel: { fontSize: 12, fontWeight: '700', color: '#334155' },
  segmentedRow: { flexDirection: 'row', gap: 8 },
  segBtn: {
    flex: 1,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f8fafc',
    alignItems: 'center',
  },
  segBtnActive: {
    backgroundColor: '#0f172a',
    borderColor: '#0f172a',
  },
  segText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  segTextActive: { color: '#ffffff' },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  switchTitle: { fontSize: 13, fontWeight: '700', color: '#0f172a' },
  switchSub: { fontSize: 11, color: '#64748b', marginTop: 2 },
  savedRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  savedName: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  savedAddr: { fontSize: 12, color: '#64748b' },
  statusPill: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  statusPillText: { fontSize: 11, fontWeight: '800' },
  actionRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  primaryBtn: {
    flex: 1,
    height: 40,
    borderRadius: 9,
    backgroundColor: '#0f172a',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  primaryBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '800' },
  dangerOutlineBtn: {
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#fca5a5',
    backgroundColor: '#fef2f2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerOutlineText: { color: '#b91c1c', fontSize: 12, fontWeight: '700' },
  secondaryBtn: {
    height: 40,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f8fafc',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 4,
  },
  secondaryBtnText: { color: '#0f172a', fontSize: 12, fontWeight: '700' },
  emptyNote: { fontSize: 12, color: '#64748b', lineHeight: 17 },
  devicesHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  devicesActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  iconSmallBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanBtn: {
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: '#2563eb',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  scanBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  infoCard: {
    flexDirection: 'row',
    gap: 8,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 10,
    padding: 10,
  },
  infoText: { flex: 1, fontSize: 12, color: '#1e40af', lineHeight: 17 },
  warnCard: {
    flexDirection: 'row',
    gap: 8,
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 10,
    padding: 10,
  },
  warnText: { flex: 1, fontSize: 12, color: '#92400e', lineHeight: 17 },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 9,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  deviceRowSelected: {
    borderColor: '#f59e0b',
    backgroundColor: '#fffbeb',
  },
  deviceName: { fontSize: 13, fontWeight: '700', color: '#0f172a' },
  deviceAddr: { fontSize: 11, color: '#64748b' },
  selectBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 7,
    backgroundColor: '#e2e8f0',
  },
  selectBtnActive: { backgroundColor: '#16a34a' },
  selectBtnText: { fontSize: 12, fontWeight: '700', color: '#0f172a' },
  selectBtnTextActive: { color: '#ffffff' },
  pairBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 7,
    backgroundColor: '#2563eb',
  },
  pairBtnText: { fontSize: 12, fontWeight: '700', color: '#ffffff' },
});

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
  type BarcodeType,
} from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';

interface BarcodeScannerModalProps {
  visible: boolean;
  onClose: () => void;
  onScanned: (code: string) => void;
}

const SUPPORTED_BARCODES: BarcodeType[] = [
  'ean13',
  'ean8',
  'upc_a',
  'upc_e',
  'code128',
  'code39',
  'qr',
];

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  visible,
  onClose,
  onScanned,
}) => {
  const [permission, requestPermission] = useCameraPermissions();
  const [torchEnabled, setTorchEnabled] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [scanPaused, setScanPaused] = useState(false);
  const lastScanRef = useRef<{ data: string; at: number }>({ data: '', at: 0 });
  const isWeb = Platform.OS === 'web';

  useEffect(() => {
    if (!visible) {
      setTorchEnabled(false);
      setManualCode('');
      setScanPaused(false);
      return;
    }
    if (!isWeb && permission && !permission.granted && permission.canAskAgain) {
      requestPermission().catch(() => {});
    }
  }, [visible, isWeb, permission, requestPermission]);

  const handleBarCodeScanned = useCallback(
    (result: BarcodeScanningResult) => {
      if (scanPaused) return;
      const cleaned = String(result?.data || '').trim();
      if (!cleaned) return;
      const now = Date.now();
      if (lastScanRef.current.data === cleaned && now - lastScanRef.current.at < 1500) {
        return;
      }
      lastScanRef.current = { data: cleaned, at: now };
      setScanPaused(true);
      setTorchEnabled(false);
      onScanned(cleaned);
    },
    [scanPaused, onScanned]
  );

  const handleManualSubmit = () => {
    const cleaned = manualCode.trim();
    if (!cleaned) return;
    onScanned(cleaned);
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.safe}>
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Scan Barcode / QR Produk</Text>
            <Text style={styles.subtitle}>
              Arahkan kamera ke barcode kemasan produk atau ketik kode manual di bawah.
            </Text>
          </View>
          {!isWeb && permission?.granted ? (
            <Pressable
              onPress={() => setTorchEnabled((v) => !v)}
              style={[styles.iconBtn, torchEnabled && styles.iconBtnActive]}
            >
              <Ionicons
                name={torchEnabled ? 'flash' : 'flash-outline'}
                size={20}
                color={torchEnabled ? '#0f172a' : '#ffffff'}
              />
            </Pressable>
          ) : null}
          <Pressable onPress={onClose} style={styles.iconBtn}>
            <Ionicons name="close" size={22} color="#ffffff" />
          </Pressable>
        </View>

        <View style={styles.body}>
          <View style={styles.cameraPane}>
            {isWeb ? (
              <View style={styles.fallbackCard}>
                <Ionicons name="barcode-outline" size={44} color="#f59e0b" />
                <Text style={styles.fallbackTitle}>Mode Browser / USB Scanner</Text>
                <Text style={styles.fallbackText}>
                  Kamera langsung berjalan di tablet Android. Di mode web, gunakan input manual atau scanner USB-HID di panel kanan.
                </Text>
              </View>
            ) : !permission ? (
              <View style={styles.fallbackCard}>
                <Text style={styles.fallbackText}>Memeriksa izin kamera perangkat...</Text>
              </View>
            ) : !permission.granted ? (
              <View style={styles.fallbackCard}>
                <Ionicons name="camera-outline" size={44} color="#f59e0b" />
                <Text style={styles.fallbackTitle}>Izin Kamera Diperlukan</Text>
                <Text style={styles.fallbackText}>
                  Izinkan akses kamera untuk memindai barcode barang langsung dari tablet pelayanan.
                </Text>
                <Pressable
                  onPress={() =>
                    permission.canAskAgain ? requestPermission() : Linking.openSettings()
                  }
                  style={styles.permBtn}
                >
                  <Text style={styles.permBtnText}>
                    {permission.canAskAgain ? 'Izinkan Kamera' : 'Buka Pengaturan'}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <View style={styles.cameraBox}>
                <CameraView
                  style={StyleSheet.absoluteFill}
                  facing="back"
                  enableTorch={torchEnabled}
                  barcodeScannerSettings={{ barcodeTypes: SUPPORTED_BARCODES }}
                  onBarcodeScanned={scanPaused ? undefined : handleBarCodeScanned}
                />
                <View style={styles.reticle} />
              </View>
            )}
          </View>

          <View style={styles.manualPane}>
            <Text style={styles.manualTitle}>Input Barcode / SKU Manual</Text>
            <Text style={styles.manualHint}>
              Cocok untuk scanner USB/Bluetooth HID atau saat label barcode tergores.
            </Text>
            <TextInput
              value={manualCode}
              onChangeText={setManualCode}
              placeholder="Contoh: 8991234567890"
              placeholderTextColor="#94a3b8"
              autoCapitalize="none"
              autoCorrect={false}
              onSubmitEditing={handleManualSubmit}
              style={styles.manualInput}
            />
            <Pressable
              onPress={handleManualSubmit}
              disabled={!manualCode.trim()}
              style={[
                styles.manualSubmitBtn,
                !manualCode.trim() && styles.manualSubmitDisabled,
              ]}
            >
              <Ionicons name="search" size={18} color="#ffffff" />
              <Text style={styles.manualSubmitText}>Cari Produk Barcode Ini</Text>
            </Pressable>
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#0f172a' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  title: { color: '#ffffff', fontSize: 18, fontWeight: '800' },
  subtitle: { color: '#cbd5e1', fontSize: 12, marginTop: 2 },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnActive: { backgroundColor: '#f59e0b' },
  body: { flex: 1, flexDirection: 'row', padding: 18, gap: 18 },
  cameraPane: {
    flex: 1.3,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#1e293b',
    justifyContent: 'center',
    alignItems: 'center',
  },
  cameraBox: { width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' },
  reticle: {
    width: '62%',
    height: '45%',
    borderRadius: 14,
    borderWidth: 2,
    borderColor: '#f59e0b',
    backgroundColor: 'transparent',
  },
  fallbackCard: { padding: 24, alignItems: 'center', gap: 10, maxWidth: 380 },
  fallbackTitle: { color: '#ffffff', fontSize: 17, fontWeight: '700', textAlign: 'center' },
  fallbackText: { color: '#cbd5e1', fontSize: 13, textAlign: 'center', lineHeight: 19 },
  permBtn: {
    backgroundColor: '#f59e0b',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
    marginTop: 6,
  },
  permBtnText: { color: '#0f172a', fontWeight: '800', fontSize: 14 },
  manualPane: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 20,
    justifyContent: 'center',
    gap: 12,
  },
  manualTitle: { fontSize: 17, fontWeight: '800', color: '#0f172a' },
  manualHint: { fontSize: 13, color: '#64748b', lineHeight: 18 },
  manualInput: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: '#0f172a',
    backgroundColor: '#f8fafc',
  },
  manualSubmitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 46,
    borderRadius: 10,
    backgroundColor: '#d97706',
  },
  manualSubmitDisabled: { backgroundColor: '#cbd5e1' },
  manualSubmitText: { color: '#ffffff', fontWeight: '800', fontSize: 14 },
});

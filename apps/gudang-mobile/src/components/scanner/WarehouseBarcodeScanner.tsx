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
import { useAppTheme } from '../../context/ThemeContext';
import { FieldButton } from '../ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { triggerFieldFeedback } from '../../utils/feedback';

export interface ScannedCodeResult {
  data: string;
  type: string;
  scannedAt: number;
}

/**
 * Kontrak abstrak pemindai barcode/QR (A3):
 * Memisahkan antarmuka pemindaian dari engine kamera (`expo-camera`) agar di Fase 3 (#21)
 * mudah diperluas ke `vision-camera` atau hardware scanner PDA (DataWedge/HID).
 */
export interface WarehouseBarcodeScannerProps {
  visible: boolean;
  title?: string;
  subtitle?: string;
  supportedTypes?: BarcodeType[];
  cooldownMs?: number;
  onClose: () => void;
  onScanned: (result: ScannedCodeResult) => void;
}

const DEFAULT_BARCODE_TYPES: BarcodeType[] = [
  'ean13',
  'ean8',
  'upc_a',
  'upc_e',
  'code128',
  'code39',
  'qr',
];

export const WarehouseBarcodeScanner: React.FC<WarehouseBarcodeScannerProps> = ({
  visible,
  title = 'Pindai Barcode / QR Gudang',
  subtitle = 'Arahkan kamera ke barcode kemasan, QR rak (udsahabat://), atau tiket PKP-... / TTP-...',
  supportedTypes = DEFAULT_BARCODE_TYPES,
  cooldownMs = 1500,
  onClose,
  onScanned,
}) => {
  const { colors } = useAppTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const [torchEnabled, setTorchEnabled] = useState(false);
  const [scanPaused, setScanPaused] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const lastScanRef = useRef<{ data: string; at: number } | null>(null);

  const isWeb = Platform.OS === 'web';

  useEffect(() => {
    if (visible) {
      setScanPaused(false);
      setManualCode('');
      lastScanRef.current = null;
      if (!isWeb && permission && !permission.granted && permission.canAskAgain) {
        requestPermission().catch(() => {});
      }
    } else {
      setTorchEnabled(false);
    }
  }, [visible, isWeb, permission, requestPermission]);

  const handleBarcodeScanned = useCallback(
    (result: BarcodeScanningResult) => {
      if (scanPaused) return;
      const cleaned = String(result.data || '').trim();
      if (!cleaned) return;

      const now = Date.now();
      if (
        lastScanRef.current &&
        lastScanRef.current.data === cleaned &&
        now - lastScanRef.current.at < cooldownMs
      ) {
        return;
      }

      lastScanRef.current = { data: cleaned, at: now };
      setScanPaused(true);
      setTorchEnabled(false);
      triggerFieldFeedback('tap');
      onScanned({
        data: cleaned,
        type: String(result.type || 'unknown'),
        scannedAt: now,
      });
    },
    [scanPaused, cooldownMs, onScanned]
  );

  const handleManualSubmit = useCallback(() => {
    const cleaned = manualCode.trim();
    if (!cleaned) {
      triggerFieldFeedback('warning');
      return;
    }
    triggerFieldFeedback('tap');
    onScanned({
      data: cleaned,
      type: 'manual_or_hid',
      scannedAt: Date.now(),
    });
  }, [manualCode, onScanned]);

  const renderCameraBody = () => {
    if (isWeb) {
      return (
        <View style={[styles.fallbackCard, { backgroundColor: colors.surface, borderColor: colors.borderStrong, borderWidth: colors.borderWidth }]}>
          <View style={[styles.fallbackIcon, { backgroundColor: colors.primarySoft }]}>
            <Ionicons name="barcode-outline" size={34} color={colors.primary} />
          </View>
          <Text style={[styles.fallbackTitle, { color: colors.text }]}>
            Mode Input Cepat / Scanner USB-HID (Web)
          </Text>
          <Text style={[styles.fallbackDesc, { color: colors.textSecondary }]}>
            Pemindaian kamera langsung berjalan optimal di aplikasi Android/iOS (Expo Go / Dev Build). Di browser desktop, Anda dapat memindai dengan scanner USB-HID atau mengetik kode secara manual.
          </Text>
        </View>
      );
    }

    if (!permission) {
      return (
        <View style={styles.centerBox}>
          <Text style={styles.overlayHint}>Memeriksa izin kamera perangkat...</Text>
        </View>
      );
    }

    if (!permission.granted) {
      return (
        <View style={[styles.fallbackCard, { backgroundColor: colors.surface, borderColor: colors.borderStrong, borderWidth: colors.borderWidth }]}>
          <View style={[styles.fallbackIcon, { backgroundColor: colors.warningSoft }]}>
            <Ionicons name="camera-outline" size={34} color={colors.warning} />
          </View>
          <Text style={[styles.fallbackTitle, { color: colors.text }]}>
            Izin Kamera Diperlukan
          </Text>
          <Text style={[styles.fallbackDesc, { color: colors.textSecondary }]}>
            Izinkan akses kamera agar staf gudang dapat memindai barcode pabrik, QR rak, dan tiket titipan barang secara instan.
          </Text>
          <View style={styles.permissionActions}>
            {permission.canAskAgain ? (
              <FieldButton
                label="Izinkan Kamera Sekarang"
                onPress={() => requestPermission()}
                icon={<Ionicons name="camera" size={20} color={colors.primaryText} />}
              />
            ) : (
              <FieldButton
                label="Buka Pengaturan Aplikasi"
                onPress={() => Linking.openSettings()}
                icon={<Ionicons name="settings-outline" size={20} color={colors.primaryText} />}
              />
            )}
          </View>
        </View>
      );
    }

    return (
      <View style={styles.cameraContainer}>
        <CameraView
          style={styles.camera}
          facing="back"
          enableTorch={torchEnabled}
          barcodeScannerSettings={{
            barcodeTypes: supportedTypes,
          }}
          onBarcodeScanned={scanPaused ? undefined : handleBarcodeScanned}
        />

        {/* Viewfinder Overlay */}
        <View style={styles.overlayLayer} pointerEvents="none">
          <View style={styles.viewfinderBox}>
            <View style={[styles.corner, styles.cornerTL, { borderColor: colors.primary }]} />
            <View style={[styles.corner, styles.cornerTR, { borderColor: colors.primary }]} />
            <View style={[styles.corner, styles.cornerBL, { borderColor: colors.primary }]} />
            <View style={[styles.corner, styles.cornerBR, { borderColor: colors.primary }]} />
            <View style={[styles.scanLine, { backgroundColor: colors.primary }]} />
          </View>
          <View style={styles.hintPill}>
            <Text style={styles.overlayHint}>{subtitle}</Text>
          </View>
        </View>

        {/* Bottom Floating Controls inside Camera: Torch & Resume */}
        <View style={styles.cameraControls}>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setTorchEnabled((prev) => !prev);
            }}
            style={[
              styles.torchBtn,
              {
                backgroundColor: torchEnabled ? colors.primary : 'rgba(15, 23, 42, 0.85)',
                borderColor: torchEnabled ? colors.primary : 'rgba(255,255,255,0.35)',
              },
            ]}
          >
            <Ionicons
              name={torchEnabled ? 'flashlight' : 'flashlight-outline'}
              size={22}
              color={torchEnabled ? colors.primaryText : '#ffffff'}
            />
            <Text
              style={[
                styles.torchText,
                { color: torchEnabled ? colors.primaryText : '#ffffff' },
              ]}
            >
              {torchEnabled ? 'Senter Aktif' : 'Nyalakan Senter'}
            </Text>
          </Pressable>

          {scanPaused ? (
            <Pressable
              onPress={() => {
                triggerFieldFeedback('tap');
                setScanPaused(false);
              }}
              style={[styles.torchBtn, { backgroundColor: colors.success, borderColor: colors.success }]}
            >
              <Ionicons name="refresh" size={20} color="#ffffff" />
              <Text style={[styles.torchText, { color: '#ffffff' }]}>Pindai Ulang</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <SafeAreaView style={[styles.modalRoot, { backgroundColor: isWeb ? colors.bg : '#020617' }]}>
        {/* Header Bar */}
        <View
          style={[
            styles.headerBar,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.border,
              borderBottomWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.headerTextWrap}>
            <Text style={[styles.headerTitle, { color: colors.text }]} numberOfLines={1}>
              {title}
            </Text>
            <Text style={[styles.headerSub, { color: colors.textMuted }]} numberOfLines={1}>
              EAN-13 • Code-128 • QR • Tiket TTP
            </Text>
          </View>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              onClose();
            }}
            style={[
              styles.closeBtn,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
            accessibilityLabel="Tutup pemindai kamera"
          >
            <Ionicons name="close" size={24} color={colors.text} />
          </Pressable>
        </View>

        {/* Camera / Fallback Area */}
        <View style={styles.bodyArea}>{renderCameraBody()}</View>

        {/* Manual / HID Fallback Dock */}
        <View
          style={[
            styles.manualDock,
            {
              backgroundColor: colors.surface,
              borderTopColor: colors.border,
              borderTopWidth: colors.borderWidth,
            },
          ]}
        >
          <Text style={[styles.manualLabel, { color: colors.textSecondary }]}>
            Label rusak / tidak terbaca? Ketik atau scan HID manual:
          </Text>
          <View style={styles.manualRow}>
            <TextInput
              value={manualCode}
              onChangeText={setManualCode}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus={isWeb}
              returnKeyType="search"
              onSubmitEditing={handleManualSubmit}
              placeholder="Barcode / udsahabat://... / PKP-... / TTP-..."
              placeholderTextColor={colors.textMuted}
              style={[
                styles.manualInput,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.borderStrong,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
            />
            <FieldButton
              label="Cek"
              compact
              onPress={handleManualSubmit}
              style={styles.manualSubmitBtn}
            />
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  headerTextWrap: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '800',
  },
  headerSub: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bodyArea: {
    flex: 1,
    justifyContent: 'center',
  },
  cameraContainer: {
    flex: 1,
    position: 'relative',
    backgroundColor: '#000000',
  },
  camera: {
    flex: 1,
  },
  overlayLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 20,
  },
  viewfinderBox: {
    width: 260,
    height: 190,
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.12)',
    borderRadius: 16,
  },
  corner: {
    position: 'absolute',
    width: 30,
    height: 30,
    borderWidth: 4,
  },
  cornerTL: {
    top: 0,
    left: 0,
    borderRightWidth: 0,
    borderBottomWidth: 0,
    borderTopLeftRadius: 14,
  },
  cornerTR: {
    top: 0,
    right: 0,
    borderLeftWidth: 0,
    borderBottomWidth: 0,
    borderTopRightRadius: 14,
  },
  cornerBL: {
    bottom: 0,
    left: 0,
    borderRightWidth: 0,
    borderTopWidth: 0,
    borderBottomLeftRadius: 14,
  },
  cornerBR: {
    bottom: 0,
    right: 0,
    borderLeftWidth: 0,
    borderTopWidth: 0,
    borderBottomRightRadius: 14,
  },
  scanLine: {
    width: '86%',
    height: 2,
    opacity: 0.9,
  },
  hintPill: {
    backgroundColor: 'rgba(2, 6, 23, 0.78)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: RADII.pill,
  },
  overlayHint: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  cameraControls: {
    position: 'absolute',
    bottom: 20,
    left: 16,
    right: 16,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 12,
  },
  torchBtn: {
    minHeight: MIN_TOUCH_SIZE,
    paddingHorizontal: 18,
    borderRadius: RADII.pill,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  torchText: {
    fontSize: 14,
    fontWeight: '800',
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  fallbackCard: {
    margin: 20,
    borderRadius: RADII.xl,
    padding: 22,
    alignItems: 'center',
    gap: 12,
  },
  fallbackIcon: {
    width: 64,
    height: 64,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallbackTitle: {
    fontSize: 17,
    fontWeight: '800',
    textAlign: 'center',
  },
  fallbackDesc: {
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
  },
  permissionActions: {
    width: '100%',
    marginTop: 6,
  },
  manualDock: {
    padding: 14,
    gap: 8,
  },
  manualLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  manualRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  manualInput: {
    flex: 1,
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 14,
    fontSize: 14,
    fontWeight: '600',
  },
  manualSubmitBtn: {
    minWidth: 80,
  },
});

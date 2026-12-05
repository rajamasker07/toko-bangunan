import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions, type CameraType } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { FieldButton } from '../ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { triggerFieldFeedback } from '../../utils/feedback';
import { hasExpoNativeModule } from '../../utils/optionalNative';
import {
  compressPodPhoto,
  pickAndCompressPodPhotoFromGallery,
  type CompressedPodPhoto,
} from '../../utils/podImageCompressor';

interface PodCameraModalProps {
  visible: boolean;
  onClose: () => void;
  onCaptured: (photo: CompressedPodPhoto) => void;
}

/**
 * Kamera in-app bukti muatan berbasis `expo-camera` (`CameraView` + `takePictureAsync`).
 * Menggantikan `ImagePicker.launchCameraAsync()` yang memicu fatal `FileUriExposedException`
 * pada `ScopedContext` Expo Go Android, sekaligus menjaga state layar pickup tidak ter-reset
 * oleh sistem operasi saat memotret.
 */
export function PodCameraModal({ visible, onClose, onCaptured }: PodCameraModalProps) {
  const { colors } = useAppTheme();
  const cameraRef = useRef<CameraView | null>(null);
  const [permission, requestPermission] = useCameraPermissions();

  const [facing, setFacing] = useState<CameraType>('back');
  const [torchEnabled, setTorchEnabled] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const isWeb = Platform.OS === 'web';

  useEffect(() => {
    if (visible) {
      setErrorText(null);
      setCameraReady(false);
      if (!isWeb && permission && !permission.granted && permission.canAskAgain) {
        requestPermission().catch(() => {});
      }
    } else {
      setTorchEnabled(false);
      setCapturing(false);
    }
  }, [visible, isWeb, permission, requestPermission]);

  const handleSnapPicture = async () => {
    if (capturing || !cameraRef.current) return;
    setCapturing(true);
    setErrorText(null);

    try {
      await triggerFieldFeedback('tap');
      const hasManipulator = hasExpoNativeModule('ExpoImageManipulator');
      const captured = await cameraRef.current.takePictureAsync({
        quality: hasManipulator ? 0.78 : 0.42,
        base64: !hasManipulator,
        exif: false,
        skipProcessing: false,
      });

      if (!captured?.uri) {
        throw new Error('Gagal menangkap gambar dari kamera perangkat.');
      }

      setTorchEnabled(false);
      const compressed = await compressPodPhoto(
        captured.uri,
        captured.width,
        captured.height,
        captured.base64 ?? null
      );
      await triggerFieldFeedback('success');
      onCaptured(compressed);
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setErrorText(err?.message || 'Gagal memotret atau mengompresi foto muatan.');
    } finally {
      setCapturing(false);
    }
  };

  const handleFallbackGallery = async () => {
    if (capturing) return;
    setCapturing(true);
    setErrorText(null);
    try {
      const outcome = await pickAndCompressPodPhotoFromGallery();
      if (outcome.status === 'ok' && outcome.photo) {
        await triggerFieldFeedback('success');
        onCaptured(outcome.photo);
      } else if (outcome.status === 'permission-denied' || outcome.status === 'error') {
        setErrorText(outcome.message || 'Gagal membuka galeri foto.');
      }
    } finally {
      setCapturing(false);
    }
  };

  const renderBody = () => {
    if (isWeb) {
      return (
        <View
          style={[
            styles.permissionCard,
            { backgroundColor: colors.surface, borderColor: colors.borderStrong },
          ]}
        >
          <Ionicons name="images-outline" size={38} color={colors.primary} />
          <Text style={[styles.permTitle, { color: colors.text }]}>
            Pilih Foto Muatan (Browser Web)
          </Text>
          <Text style={[styles.permDesc, { color: colors.textSecondary }]}>
            Pada browser web, silakan pilih berkas foto bukti muatan dari perangkat Anda.
          </Text>
          <FieldButton
            label="Pilih Berkas Gambar"
            loading={capturing}
            onPress={() => void handleFallbackGallery()}
            icon={<Ionicons name="folder-open-outline" size={18} color={colors.primaryText} />}
          />
        </View>
      );
    }

    if (!permission) {
      return (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={[styles.permDesc, { color: '#e2e8f0', marginTop: 10 }]}>
            Memeriksa izin kamera...
          </Text>
        </View>
      );
    }

    if (!permission.granted) {
      return (
        <View
          style={[
            styles.permissionCard,
            { backgroundColor: colors.surface, borderColor: colors.borderStrong },
          ]}
        >
          <Ionicons name="camera-outline" size={38} color={colors.warning} />
          <Text style={[styles.permTitle, { color: colors.text }]}>Izin Kamera Diperlukan</Text>
          <Text style={[styles.permDesc, { color: colors.textSecondary }]}>
            Izinkan akses kamera untuk memotret kondisi barang muatan di atas bak kendaraan.
          </Text>
          {permission.canAskAgain ? (
            <FieldButton
              label="Izinkan Kamera"
              onPress={() => void requestPermission()}
              icon={<Ionicons name="camera" size={18} color={colors.primaryText} />}
            />
          ) : (
            <FieldButton
              label="Buka Pengaturan HP"
              onPress={() => void Linking.openSettings()}
              icon={<Ionicons name="settings-outline" size={18} color={colors.primaryText} />}
            />
          )}
        </View>
      );
    }

    return (
      <View style={styles.cameraWrap}>
        <CameraView
          ref={cameraRef}
          style={styles.camera}
          facing={facing}
          mode="picture"
          enableTorch={facing === 'back' && torchEnabled}
          onCameraReady={() => setCameraReady(true)}
        />

        <View pointerEvents="none" style={styles.guideFrameWrap}>
          <View style={styles.guidePill}>
            <Text style={styles.guideText}>
              Arahkan ke muatan barang & plat nomor kendaraan
            </Text>
          </View>
        </View>

        <View style={styles.bottomBar}>
          <Pressable
            disabled={capturing || facing !== 'back'}
            onPress={() => {
              triggerFieldFeedback('tap');
              setTorchEnabled((prev) => !prev);
            }}
            style={[
              styles.iconCircle,
              {
                backgroundColor: torchEnabled ? '#d97706' : 'rgba(15, 23, 42, 0.72)',
                opacity: facing === 'back' ? 1 : 0.4,
              },
            ]}
          >
            <Ionicons
              name={torchEnabled ? 'flash' : 'flash-outline'}
              size={22}
              color="#ffffff"
            />
          </Pressable>

          <Pressable
            disabled={!cameraReady || capturing}
            onPress={() => void handleSnapPicture()}
            style={[
              styles.shutterOuter,
              { opacity: cameraReady && !capturing ? 1 : 0.55 },
            ]}
          >
            {capturing ? (
              <ActivityIndicator size="small" color="#0f172a" />
            ) : (
              <View style={styles.shutterInner} />
            )}
          </Pressable>

          <Pressable
            disabled={capturing}
            onPress={() => {
              triggerFieldFeedback('tap');
              setTorchEnabled(false);
              setFacing((prev) => (prev === 'back' ? 'front' : 'back'));
            }}
            style={[styles.iconCircle, { backgroundColor: 'rgba(15, 23, 42, 0.72)' }]}
          >
            <Ionicons name="camera-reverse-outline" size={22} color="#ffffff" />
          </Pressable>
        </View>
      </View>
    );
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={() => {
        if (!capturing) onClose();
      }}
    >
      <SafeAreaView style={styles.safe}>
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>Foto Bukti Muatan (Opsional)</Text>
            <Text style={styles.headerSub}>Otomatis dikompresi ke ~150–250 KB</Text>
          </View>
          <Pressable
            disabled={capturing}
            onPress={onClose}
            style={styles.closeBtn}
          >
            <Ionicons name="close" size={22} color="#ffffff" />
          </Pressable>
        </View>

        <View style={styles.content}>{renderBody()}</View>

        {errorText ? (
          <View style={styles.errorBanner}>
            <Ionicons name="alert-circle" size={18} color="#fecaca" />
            <Text style={styles.errorBannerText}>{errorText}</Text>
          </View>
        ) : null}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#020617',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(148, 163, 184, 0.2)',
  },
  headerTitle: {
    color: '#f8fafc',
    fontSize: 16,
    fontWeight: '900',
  },
  headerSub: {
    color: '#94a3b8',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    backgroundColor: 'rgba(30, 41, 59, 0.85)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    flex: 1,
    justifyContent: 'center',
  },
  centerBox: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  permissionCard: {
    margin: 20,
    padding: 20,
    borderRadius: RADII.xl,
    borderWidth: 1,
    alignItems: 'center',
    gap: 12,
  },
  permTitle: {
    fontSize: 16,
    fontWeight: '900',
    textAlign: 'center',
  },
  permDesc: {
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 19,
  },
  cameraWrap: {
    flex: 1,
    position: 'relative',
  },
  camera: {
    flex: 1,
  },
  guideFrameWrap: {
    position: 'absolute',
    top: 16,
    left: 16,
    right: 16,
    alignItems: 'center',
  },
  guidePill: {
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: RADII.pill,
  },
  guideText: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '700',
  },
  bottomBar: {
    position: 'absolute',
    bottom: 28,
    left: 24,
    right: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
  },
  iconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  shutterOuter: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: '#ffffff',
    borderWidth: 4,
    borderColor: '#d97706',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterInner: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: '#f8fafc',
    borderWidth: 2,
    borderColor: '#0f172a',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    margin: 12,
    padding: 12,
    borderRadius: RADII.lg,
    backgroundColor: '#7f1d1d',
  },
  errorBannerText: {
    flex: 1,
    color: '#fecaca',
    fontSize: 12,
    fontWeight: '700',
  },
});

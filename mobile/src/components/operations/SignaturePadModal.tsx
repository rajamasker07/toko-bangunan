import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { FieldButton } from '../ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { triggerFieldFeedback } from '../../utils/feedback';
import {
  encodeStrokesToPngDataUri,
  type SignaturePoint,
} from '../../utils/signaturePngEncoder';

export interface CapturedSignatureResult {
  uri: string;
  fileName: string;
  mimeType: 'image/png';
}

interface SignaturePadModalProps {
  visible: boolean;
  receiverName?: string;
  onClose: () => void;
  onSave: (result: CapturedSignatureResult) => void;
}

interface LineSegmentGeom {
  key: string;
  cx: number;
  cy: number;
  length: number;
  angleRad: number;
}

function strokeToSegments(points: SignaturePoint[], prefix: string): LineSegmentGeom[] {
  if (points.length === 0) return [];
  if (points.length === 1) {
    return [
      {
        key: `${prefix}-dot`,
        cx: points[0].x,
        cy: points[0].y,
        length: 3.2,
        angleRad: 0,
      },
    ];
  }
  const segs: LineSegmentGeom[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const p0 = points[i - 1];
    const p1 = points[i];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    segs.push({
      key: `${prefix}-${i}`,
      cx: (p0.x + p1.x) / 2,
      cy: (p0.y + p1.y) / 2,
      length: len + 1.4,
      angleRad: Math.atan2(dy, dx),
    });
  }
  return segs;
}

/**
 * Modal kanvas tanda tangan digital penerima / supir (OPSIONAL — Issue #17).
 * Menggunakan komponen View murni React Native + pure-TS PNG encoder sehingga 100% bebas
 * dependensi modul native tambahan (berjalan identik di Dev Build APK lama/baru, Expo Go, iOS, & Web).
 */
export function SignaturePadModal({
  visible,
  receiverName,
  onClose,
  onSave,
}: SignaturePadModalProps) {
  const { colors } = useAppTheme();
  const canvasSizeRef = useRef({ width: 320, height: 240 });
  const activeStrokeRef = useRef<SignaturePoint[]>([]);

  const [strokes, setStrokes] = useState<SignaturePoint[][]>([]);
  const [activeStroke, setActiveStroke] = useState<SignaturePoint[]>([]);
  const [exporting, setExporting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const hasSignature = strokes.length > 0 || activeStroke.length > 0;

  const renderedSegments = useMemo(() => {
    const all: LineSegmentGeom[] = [];
    strokes.forEach((st, idx) => {
      all.push(...strokeToSegments(st, `s${idx}`));
    });
    if (activeStroke.length > 0) {
      all.push(...strokeToSegments(activeStroke, 'active'));
    }
    return all;
  }, [strokes, activeStroke]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
          setErrorText(null);
          const { locationX, locationY } = evt.nativeEvent;
          const pt = {
            x: Math.max(0, Math.min(canvasSizeRef.current.width, locationX)),
            y: Math.max(0, Math.min(canvasSizeRef.current.height, locationY)),
          };
          activeStrokeRef.current = [pt];
          setActiveStroke([pt]);
        },
        onPanResponderMove: (evt) => {
          const { locationX, locationY } = evt.nativeEvent;
          const pt = {
            x: Math.max(0, Math.min(canvasSizeRef.current.width, locationX)),
            y: Math.max(0, Math.min(canvasSizeRef.current.height, locationY)),
          };
          const prev = activeStrokeRef.current[activeStrokeRef.current.length - 1];
          if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 2) {
            return;
          }
          activeStrokeRef.current = [...activeStrokeRef.current, pt];
          setActiveStroke(activeStrokeRef.current);
        },
        onPanResponderRelease: () => {
          const finished = activeStrokeRef.current;
          if (finished.length > 0) {
            setStrokes((prev) => [...prev, finished]);
          }
          activeStrokeRef.current = [];
          setActiveStroke([]);
        },
        onPanResponderTerminate: () => {
          const finished = activeStrokeRef.current;
          if (finished.length > 0) {
            setStrokes((prev) => [...prev, finished]);
          }
          activeStrokeRef.current = [];
          setActiveStroke([]);
        },
      }),
    []
  );

  const handleCanvasLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      canvasSizeRef.current = { width, height };
    }
  };

  const handleClear = () => {
    triggerFieldFeedback('tap');
    activeStrokeRef.current = [];
    setActiveStroke([]);
    setStrokes([]);
    setErrorText(null);
  };

  const handleConfirm = async () => {
    if (!hasSignature || exporting) {
      setErrorText('Silakan goreskan tanda tangan penerima terlebih dahulu, atau tekan Batal jika ingin melewati.');
      return;
    }

    setExporting(true);
    setErrorText(null);
    const allStrokes = activeStroke.length > 0 ? [...strokes, activeStroke] : strokes;
    const fileName = `pod-signature-${Date.now()}.png`;

    try {
      const dataUri = encodeStrokesToPngDataUri(
        allStrokes,
        canvasSizeRef.current.width,
        canvasSizeRef.current.height
      );
      await triggerFieldFeedback('success');
      onSave({ uri: dataUri, fileName, mimeType: 'image/png' });
      handleClear();
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setErrorText(err?.message || 'Gagal menyimpan gambar tanda tangan. Coba lagi atau lewati.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={() => {
        if (!exporting) onClose();
      }}
    >
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]}>
        <View style={[styles.header, { borderBottomColor: colors.border }]}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: colors.text }]}>
              Tanda Tangan Penerima (Opsional)
            </Text>
            <Text style={[styles.subtitle, { color: colors.textMuted }]}>
              {receiverName?.trim()
                ? `Atas nama: ${receiverName.trim()}`
                : 'Minta penerima / supir membubuhkan tanda tangan di area putih'}
            </Text>
          </View>
          <Pressable
            onPress={onClose}
            disabled={exporting}
            style={[styles.closeBtn, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}
          >
            <Ionicons name="close" size={22} color={colors.text} />
          </Pressable>
        </View>

        <View style={styles.body}>
          <View
            style={[
              styles.canvasFrame,
              {
                borderColor: colors.borderStrong,
                borderWidth: Math.max(1.5, colors.borderWidth),
              },
            ]}
          >
            <View
              onLayout={handleCanvasLayout}
              style={styles.captureCanvas}
              {...panResponder.panHandlers}
            >
              <View pointerEvents="none" style={styles.strokeLayer}>
                {renderedSegments.map((seg) => (
                  <View
                    key={seg.key}
                    style={[
                      styles.strokeSegment,
                      {
                        width: seg.length,
                        left: seg.cx - seg.length / 2,
                        top: seg.cy - 1.6,
                        transform: [{ rotate: `${seg.angleRad}rad` }],
                      },
                    ]}
                  />
                ))}
              </View>
            </View>

            <View pointerEvents="none" style={styles.guideOverlay}>
              {!hasSignature ? (
                <Text style={styles.placeholderText}>Goreskan tanda tangan di sini</Text>
              ) : null}
              <View style={styles.baseline} />
            </View>
          </View>

          {errorText ? (
            <View
              style={[
                styles.errorBox,
                { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder },
              ]}
            >
              <Ionicons name="alert-circle" size={18} color={colors.danger} />
              <Text style={[styles.errorText, { color: colors.danger }]}>{errorText}</Text>
            </View>
          ) : null}

          <View style={styles.actionsRow}>
            <FieldButton
              label="Hapus Ulang"
              variant="outline"
              style={{ flex: 1 }}
              disabled={!hasSignature || exporting}
              onPress={handleClear}
              icon={<Ionicons name="trash-outline" size={18} color={colors.text} />}
            />
            <FieldButton
              label={exporting ? 'Menyimpan...' : 'Gunakan Tanda Tangan'}
              variant="primary"
              style={{ flex: 1.4 }}
              disabled={!hasSignature || exporting}
              loading={exporting}
              onPress={() => void handleConfirm()}
              icon={
                exporting ? (
                  <ActivityIndicator size="small" color={colors.primaryText} />
                ) : (
                  <Ionicons name="checkmark-circle-outline" size={18} color={colors.primaryText} />
                )
              }
            />
          </View>

          <FieldButton
            label="Lewati / Tutup Tanpa Tanda Tangan"
            variant="secondary"
            compact
            disabled={exporting}
            onPress={onClose}
          />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  title: { fontSize: 16, fontWeight: '900' },
  subtitle: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
    padding: 16,
    gap: 14,
    justifyContent: 'center',
  },
  canvasFrame: {
    height: 280,
    borderRadius: RADII.xl,
    overflow: 'hidden',
    backgroundColor: '#ffffff',
    position: 'relative',
  },
  captureCanvas: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  strokeLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  strokeSegment: {
    position: 'absolute',
    height: 3.2,
    borderRadius: 1.6,
    backgroundColor: '#0f172a',
  },
  guideOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'flex-end',
    alignItems: 'center',
    paddingBottom: 38,
    paddingHorizontal: 24,
  },
  placeholderText: {
    position: 'absolute',
    top: '44%',
    color: '#94a3b8',
    fontSize: 14,
    fontWeight: '700',
  },
  baseline: {
    width: '100%',
    height: 1,
    borderBottomWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#cbd5e1',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.lg,
    borderWidth: 1,
  },
  errorText: { flex: 1, fontSize: 12, fontWeight: '700' },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
});

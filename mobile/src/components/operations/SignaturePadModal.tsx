import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { FieldButton } from '../ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';
import { triggerFieldFeedback } from '../../utils/feedback';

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

interface StrokePoint {
  x: number;
  y: number;
}

function pointsToSvgPath(points: StrokePoint[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0];
    return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${(p.x + 0.5).toFixed(1)} ${(p.y + 0.5).toFixed(1)}`;
  }
  const [first, ...rest] = points;
  const cmds = [`M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`];
  for (const pt of rest) {
    cmds.push(`L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`);
  }
  return cmds.join(' ');
}

function renderStrokesToWebPngDataUrl(
  strokes: StrokePoint[][],
  width: number,
  height: number
): string {
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(200, Math.round(width * scale));
  canvas.height = Math.max(120, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D tidak tersedia pada browser ini.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const stroke of strokes) {
    if (stroke.length === 0) continue;
    ctx.beginPath();
    ctx.moveTo(stroke[0].x, stroke[0].y);
    if (stroke.length === 1) {
      ctx.lineTo(stroke[0].x + 0.5, stroke[0].y + 0.5);
    } else {
      for (let i = 1; i < stroke.length; i += 1) {
        ctx.lineTo(stroke[i].x, stroke[i].y);
      }
    }
    ctx.stroke();
  }

  return canvas.toDataURL('image/png');
}

/**
 * Modal kanvas tanda tangan digital penerima / supir (OPSIONAL — Issue #17).
 * Berbasis react-native-svg + PanResponder + react-native-view-shot (100% kompatibel Expo Go SDK 58 & Dev Build).
 */
export function SignaturePadModal({
  visible,
  receiverName,
  onClose,
  onSave,
}: SignaturePadModalProps) {
  const { colors } = useAppTheme();
  const captureViewRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const canvasSizeRef = useRef({ width: 320, height: 240 });
  const activeStrokeRef = useRef<StrokePoint[]>([]);

  const [strokes, setStrokes] = useState<StrokePoint[][]>([]);
  const [activeStroke, setActiveStroke] = useState<StrokePoint[]>([]);
  const [exporting, setExporting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const hasSignature = strokes.length > 0 || activeStroke.length > 0;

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
          if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 1.5) {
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
      if (Platform.OS === 'web') {
        const dataUrl = renderStrokesToWebPngDataUrl(
          allStrokes,
          canvasSizeRef.current.width,
          canvasSizeRef.current.height
        );
        await triggerFieldFeedback('success');
        onSave({ uri: dataUrl, fileName, mimeType: 'image/png' });
        handleClear();
        return;
      }

      // Native Android / iOS: tangkap view SVG langsung ke data-uri PNG di memori
      // agar bebas dari kendala path ScopedContext (%2540) pada Expo Go Android saat upload.
      const viewShot = require('react-native-view-shot');
      const captureFn = viewShot?.captureRef;
      if (typeof captureFn !== 'function' || !captureViewRef.current) {
        throw new Error('Modul penyimpanan kanvas tanda tangan tidak tersedia di perangkat ini.');
      }

      const dataUri: string = await captureFn(captureViewRef.current, {
        format: 'png',
        quality: 0.9,
        result: 'data-uri',
      });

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
            {/* View yang ditangkap ke PNG (latar putih bersih tanpa elemen UI bantu) */}
            <View
              ref={captureViewRef}
              collapsable={false}
              onLayout={handleCanvasLayout}
              style={styles.captureCanvas}
              {...panResponder.panHandlers}
            >
              <Svg style={StyleSheet.absoluteFill}>
                {strokes.map((st, idx) => (
                  <Path
                    key={`stroke-${idx}`}
                    d={pointsToSvgPath(st)}
                    stroke="#0f172a"
                    strokeWidth={3.2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                ))}
                {activeStroke.length > 0 ? (
                  <Path
                    d={pointsToSvgPath(activeStroke)}
                    stroke="#0f172a"
                    strokeWidth={3.2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                ) : null}
              </Svg>
            </View>

            {/* Garis panduan visual (tidak ikut tercetak pada PNG tanda tangan) */}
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

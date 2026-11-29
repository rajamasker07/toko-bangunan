import React, { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { mobileApi, ApiError } from '../../services/apiClient';
import { triggerFieldFeedback } from '../../utils/feedback';
import { WarehouseBarcodeScanner } from '../scanner/WarehouseBarcodeScanner';
import { FieldButton } from '../ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';

export interface QuickBindBarcodeModalProps {
  visible: boolean;
  onClose: () => void;
  variantId: string;
  productName: string;
  variantName: string;
  currentBarcode: string | null | undefined;
  onBoundSuccess: (result: {
    variantId: string;
    barcode: string | null;
    productBarcodeSynced?: boolean;
  }) => void;
}

/**
 * Modal Quick Bind Barcode di Dok Bongkar & Detail Varian (Issue #15 B2 & Issue #10).
 * Memungkinkan petugas memindai barcode kemasan pabrik baru lalu langsung mengikatnya
 * ke varian produk terkait via `PUT /api/v1/variants/:id` lengkap dengan penanganan konflik 409.
 */
export const QuickBindBarcodeModal: React.FC<QuickBindBarcodeModalProps> = ({
  visible,
  onClose,
  variantId,
  productName,
  variantName,
  currentBarcode,
  onBoundSuccess,
}) => {
  const { colors } = useAppTheme();
  const [barcodeInput, setBarcodeInput] = useState(currentBarcode || '');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setBarcodeInput(currentBarcode || '');
      setErrorMessage(null);
      setSubmitting(false);
    }
  }, [visible, currentBarcode]);

  const handleSaveBarcode = async (overrideCode?: string | null) => {
    const rawValue = overrideCode !== undefined ? overrideCode : barcodeInput;
    const normalized = rawValue ? rawValue.trim() : '';

    if (overrideCode !== null && !normalized) {
      setErrorMessage('Pindai atau ketik kode barcode kemasan terlebih dahulu.');
      await triggerFieldFeedback('warning');
      return;
    }

    setErrorMessage(null);
    setSubmitting(true);
    try {
      const updated = await mobileApi.updateVariant(variantId, {
        barcode: normalized || null,
      });
      await triggerFieldFeedback('success');
      onBoundSuccess({
        variantId,
        barcode: updated.barcode,
        productBarcodeSynced: updated.product_barcode_synced,
      });
      onClose();
    } catch (err: unknown) {
      await triggerFieldFeedback('error');
      if (err instanceof ApiError && err.status === 409) {
        setErrorMessage(err.message || 'Barcode tersebut sudah dipakai oleh produk/varian lain.');
      } else {
        setErrorMessage(
          (err as Error)?.message || 'Gagal menyimpan barcode varian. Periksa koneksi jaringan.'
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Modal
        visible={visible}
        animationType="slide"
        transparent
        onRequestClose={() => {
          if (!submitting) onClose();
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[styles.overlay, { backgroundColor: 'rgba(15, 23, 42, 0.65)' }]}
        >
          <View
            style={[
              styles.sheet,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            {/* Header */}
            <View style={styles.headerRow}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.title, { color: colors.text }]}>
                  Quick Bind Barcode Kemasan
                </Text>
                <Text style={[styles.subtitle, { color: colors.textSecondary }]} numberOfLines={2}>
                  {productName} — {variantName}
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  if (!submitting) onClose();
                }}
                style={[
                  styles.closeBtn,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.borderStrong,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Ionicons name="close" size={22} color={colors.text} />
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.body}
              keyboardShouldPersistTaps="handled"
            >
              {/* Current Barcode Info */}
              <View
                style={[
                  styles.infoBox,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text style={[styles.infoLabel, { color: colors.textMuted }]}>
                  Barcode Terdaftar Saat Ini
                </Text>
                <Text
                  style={[
                    styles.infoValue,
                    { color: currentBarcode ? colors.text : colors.warning },
                  ]}
                >
                  {currentBarcode || 'Belum Ada Barcode (Material Curah / Non-Barcode)'}
                </Text>
              </View>

              {/* 1-Tap Open Camera Scanner */}
              <FieldButton
                label="Scan Barcode Kemasan dengan Kamera"
                variant="primary"
                onPress={() => {
                  setErrorMessage(null);
                  setScannerOpen(true);
                }}
                icon={<Ionicons name="barcode-outline" size={22} color={colors.primaryText} />}
              />

              {/* Manual Barcode Input */}
              <View style={styles.inputGroup}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  Kode Barcode Kemasan Baru
                </Text>
                <TextInput
                  value={barcodeInput}
                  onChangeText={(txt) => {
                    setBarcodeInput(txt);
                    setErrorMessage(null);
                  }}
                  placeholder="Contoh: 8991234567890"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="characters"
                  autoCorrect={false}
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
              </View>

              {errorMessage ? (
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
                  <Ionicons name="alert-circle" size={20} color={colors.danger} />
                  <Text style={[styles.errorText, { color: colors.danger }]}>{errorMessage}</Text>
                </View>
              ) : null}

              <View style={styles.actionsCol}>
                <FieldButton
                  label="Simpan & Tautkan Barcode"
                  variant="success"
                  loading={submitting}
                  onPress={() => {
                    void handleSaveBarcode();
                  }}
                  icon={<Ionicons name="checkmark-circle-outline" size={20} color="#ffffff" />}
                />

                {currentBarcode ? (
                  <FieldButton
                    label="Kosongkan Barcode Varian"
                    variant="outline"
                    compact
                    disabled={submitting}
                    onPress={() => {
                      void handleSaveBarcode(null);
                    }}
                    icon={<Ionicons name="trash-outline" size={18} color={colors.danger} />}
                  />
                ) : null}
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <WarehouseBarcodeScanner
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        title="Scan Barcode Kemasan Baru"
        subtitle={`Arahkan kamera ke barcode kemasan untuk ${productName} — ${variantName}`}
        onScanned={(scannedResult) => {
          setScannerOpen(false);
          const clean = scannedResult.data.trim();
          setBarcodeInput(clean);
          setErrorMessage(null);
          void triggerFieldFeedback('success');
        }}
      />
    </>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '88%',
    borderTopLeftRadius: RADII.xl,
    borderTopRightRadius: RADII.xl,
    padding: 16,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  title: {
    fontSize: 17,
    fontWeight: '900',
  },
  subtitle: {
    fontSize: 13,
    fontWeight: '700',
    marginTop: 2,
  },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    gap: 14,
    paddingBottom: 20,
  },
  infoBox: {
    padding: 12,
    borderRadius: RADII.lg,
    gap: 4,
  },
  infoLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  infoValue: {
    fontSize: 14,
    fontWeight: '800',
  },
  inputGroup: {
    gap: 6,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '800',
  },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 14,
    fontSize: 15,
    fontWeight: '700',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.lg,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 18,
  },
  actionsCol: {
    gap: 10,
    marginTop: 4,
  },
});

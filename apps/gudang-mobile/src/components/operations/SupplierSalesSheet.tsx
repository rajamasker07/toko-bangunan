import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { mobileApi } from '../../services/apiClient';
import { FieldButton } from '../ui/FieldButton';
import {
  buildRestockInquiryMessage,
  openPhoneCall,
  openWhatsApp,
  pickBestSalesPhone,
} from '../../utils/whatsapp';
import { triggerFieldFeedback } from '../../utils/feedback';
import { MIN_TOUCH_SIZE, RADII } from '../../theme/tokens';

interface SupplierSalesSheetProps {
  visible: boolean;
  supplierId: string;
  supplierName: string;
  productName: string;
  variantName: string;
  currentStockText: string;
  onClose: () => void;
}

export const SupplierSalesSheet: React.FC<SupplierSalesSheetProps> = ({
  visible,
  supplierId,
  supplierName,
  productName,
  variantName,
  currentStockText,
  onClose,
}) => {
  const { colors } = useAppTheme();

  const { data: salesList = [], isLoading, error, refetch } = useQuery({
    queryKey: ['supplier-sales', supplierId],
    queryFn: () => mobileApi.getSupplierSales(supplierId, true),
    enabled: visible && Boolean(supplierId),
  });

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={[styles.root, { backgroundColor: colors.bg }]}>
        <View
          style={[
            styles.header,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.border,
              borderBottomWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
              Kontak Sales — {supplierName}
            </Text>
            <Text style={[styles.sub, { color: colors.textMuted }]} numberOfLines={1}>
              {productName} • {variantName}
            </Text>
          </View>
          <Pressable
            onPress={onClose}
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

        <ScrollView contentContainerStyle={styles.content}>
          {isLoading ? (
            <View style={styles.centerState}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={[styles.sub, { color: colors.textMuted }]}>
                Memuat daftar sales supplier...
              </Text>
            </View>
          ) : error ? (
            <View style={styles.centerState}>
              <Ionicons name="alert-circle-outline" size={38} color={colors.danger} />
              <Text style={[styles.errorText, { color: colors.danger }]}>
                {(error as Error)?.message || 'Gagal memuat daftar sales.'}
              </Text>
              <FieldButton
                label="Muat Ulang"
                variant="secondary"
                compact
                onPress={() => {
                  void refetch();
                }}
              />
            </View>
          ) : salesList.length === 0 ? (
            <View style={styles.centerState}>
              <Ionicons name="people-outline" size={40} color={colors.textMuted} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Belum Ada Kontak Sales Aktif
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textMuted }]}>
                Tambahkan nomor sales untuk supplier {supplierName} melalui menu Master Supplier di
                web POS agar dapat langsung dihubungi via WhatsApp.
              </Text>
            </View>
          ) : (
            salesList.map((sales) => {
              const bestPhone = pickBestSalesPhone(sales);
              const draftMsg = buildRestockInquiryMessage({
                salesName: sales.name,
                productName,
                variantName,
                currentStockText,
              });

              return (
                <View
                  key={sales.id}
                  style={[
                    styles.card,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={styles.salesHeader}>
                    <View style={[styles.avatar, { backgroundColor: colors.successSoft }]}>
                      <Ionicons name="person" size={20} color={colors.success} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.salesName, { color: colors.text }]}>{sales.name}</Text>
                      <Text style={[styles.sub, { color: colors.textMuted }]}>
                        {bestPhone
                          ? `${bestPhone.number}${bestPhone.label ? ` (${bestPhone.label})` : ''}`
                          : 'Belum ada nomor telepon'}
                      </Text>
                    </View>
                  </View>

                  {sales.notes ? (
                    <Text style={[styles.notes, { color: colors.textSecondary }]}>
                      Catatan: {sales.notes}
                    </Text>
                  ) : null}

                  {bestPhone ? (
                    <View style={styles.actionsRow}>
                      <FieldButton
                        label="Chat WhatsApp"
                        variant="success"
                        compact
                        style={{ flex: 2 }}
                        onPress={async () => {
                          await triggerFieldFeedback('tap');
                          await openWhatsApp(bestPhone.number, draftMsg);
                        }}
                        icon={<Ionicons name="logo-whatsapp" size={18} color="#ffffff" />}
                      />
                      <FieldButton
                        label="Telepon"
                        variant="outline"
                        compact
                        style={{ flex: 1 }}
                        onPress={async () => {
                          await triggerFieldFeedback('tap');
                          await openPhoneCall(bestPhone.number);
                        }}
                        icon={<Ionicons name="call-outline" size={18} color={colors.text} />}
                      />
                    </View>
                  ) : null}

                  {/* Additional phone numbers if sales has more than 1 */}
                  {Array.isArray(sales.phones) && sales.phones.length > 1 ? (
                    <View style={[styles.extraPhones, { borderTopColor: colors.border }]}>
                      {sales.phones
                        .filter((p) => p.number !== bestPhone?.number)
                        .map((p, idx) => (
                          <Pressable
                            key={`${sales.id}-p-${idx}`}
                            onPress={() => openWhatsApp(p.number, draftMsg)}
                            style={styles.extraPhoneRow}
                          >
                            <Ionicons name="logo-whatsapp" size={15} color={colors.success} />
                            <Text style={[styles.extraPhoneText, { color: colors.textSecondary }]}>
                              {p.number} {p.label ? `(${p.label})` : ''}
                            </Text>
                          </Pressable>
                        ))}
                    </View>
                  ) : null}
                </View>
              );
            })
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  title: { fontSize: 16, fontWeight: '800' },
  sub: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  closeBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    padding: 16,
    gap: 12,
    paddingBottom: 28,
  },
  centerState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 10,
  },
  emptyTitle: { fontSize: 16, fontWeight: '800', textAlign: 'center' },
  emptyDesc: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
  errorText: { fontSize: 13, fontWeight: '700', textAlign: 'center' },
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 12,
  },
  salesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  salesName: { fontSize: 15, fontWeight: '800' },
  notes: { fontSize: 12, lineHeight: 17 },
  actionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  extraPhones: {
    borderTopWidth: 1,
    paddingTop: 8,
    gap: 6,
  },
  extraPhoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 4,
  },
  extraPhoneText: {
    fontSize: 12,
    fontWeight: '700',
  },
});

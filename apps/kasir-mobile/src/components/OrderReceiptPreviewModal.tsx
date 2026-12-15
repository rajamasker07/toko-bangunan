import React, { useMemo } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatQty, formatRupiah } from '@sahabat/shared/format';
import type { CashierReservation, ServiceOrder, StorageSite } from '../types';
import { buildPickupReceiptBreakdown } from '../utils/kasirOrder';

interface OrderReceiptPreviewModalProps {
  visible: boolean;
  order: ServiceOrder | null;
  reservations?: CashierReservation[];
  sites?: StorageSite[];
  onClose: () => void;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const OrderReceiptPreviewModal: React.FC<OrderReceiptPreviewModalProps> = ({
  visible,
  order,
  reservations = [],
  sites = [],
  onClose,
}) => {
  const breakdown = useMemo(
    () => (order ? buildPickupReceiptBreakdown(order, sites) : null),
    [order, sites]
  );

  if (!order && reservations.length === 0) return null;

  const isReservationMode =
    order?.fulfillment_mode === 'RESERVATION' || (!order && reservations.length > 0);
  const refs = order?.reservation_refs || [];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          {/* Header */}
          <View style={styles.header}>
            <View
              style={[
                styles.iconCircle,
                isReservationMode ? { backgroundColor: '#dbeafe' } : { backgroundColor: '#dcfce7' },
              ]}
            >
              <Ionicons
                name={isReservationMode ? 'bookmark' : 'checkmark-done'}
                size={22}
                color={isReservationMode ? '#1d4ed8' : '#15803d'}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>
                {isReservationMode
                  ? 'Pratinjau Struk Titipan / Reservasi'
                  : 'Pratinjau Struk Konfirmasi Ambil'}
              </Text>
              <Text style={styles.subtitle}>
                {order
                  ? `Nota ${order.queue_code} • ${order.customer_name || 'Pelanggan Umum'}${order.customer_phone ? ` (${order.customer_phone})` : ''}`
                  : `Tiket Reservasi ${reservations[0]?.reservation_code || ''}`}
              </Text>
            </View>
            <Pressable onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color="#475569" />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.scrollContent}>
            {order ? (
              <View style={styles.metaCard}>
                <Text style={styles.metaText}>
                  Dikonfirmasi oleh: <Text style={styles.bold}>{order.confirmed_by_name || 'Kasir'}</Text>{' '}
                  • {formatDateTime(order.confirmed_at || order.updated_at)}
                </Text>
                {breakdown && breakdown.totalEstimatedSell > 0 ? (
                  <Text style={styles.metaText}>
                    Estimasi Total Harga Jual:{' '}
                    <Text style={styles.bold}>{formatRupiah(breakdown.totalEstimatedSell)}</Text>
                  </Text>
                ) : null}
              </View>
            ) : null}

            {/* Mode PICKUP_NOW: Rincian Potong Toko Utama + Tiket PKP per Gudang */}
            {!isReservationMode && order && breakdown ? (
              <>
                <View style={styles.receiptPaper}>
                  <Text style={styles.paperHeading}>
                    1. STRUK BARANG TOKO UTAMA (STOK LANGSUNG DIPOTONG)
                  </Text>
                  {breakdown.mainStoreItems.length === 0 ? (
                    <Text style={styles.emptyLine}>
                      Tidak ada barang yang diambil dari Toko Utama.
                    </Text>
                  ) : (
                    breakdown.mainStoreItems.map((it) => (
                      <View key={it.id} style={styles.paperRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.paperItemTitle}>
                            {it.product_name} ({it.variant_name})
                          </Text>
                          <Text style={styles.paperItemSub}>
                            Lokasi: {it.fulfillment_site_name || 'Toko Utama'}
                          </Text>
                        </View>
                        <Text style={styles.paperQty}>
                          {formatQty(it.qty_unit)} {it.unit_name}
                        </Text>
                      </View>
                    ))
                  )}
                </View>

                <Text style={styles.sectionTitle}>
                  2. TIKET AMBIL GUDANG TERPECAH ({breakdown.warehouseTickets.length} tiket PKP)
                </Text>

                {breakdown.warehouseTickets.length === 0 ? (
                  <View style={styles.infoBox}>
                    <Text style={styles.infoText}>
                      Seluruh barang berasal dari Toko Utama — tidak ada tiket gudang tambahan.
                    </Text>
                  </View>
                ) : (
                  breakdown.warehouseTickets.map((ticket) => (
                    <View key={ticket.id} style={styles.pkpTicketCard}>
                      <View style={styles.pkpTopRow}>
                        <View style={styles.pkpCodePill}>
                          <Text style={styles.pkpCodeText}>{ticket.ticket_code}</Text>
                        </View>
                        <View style={styles.pkpSiteBadge}>
                          <Text style={styles.pkpSiteText}>
                            {ticket.site_name || ticket.site_code || 'Gudang'}
                          </Text>
                        </View>
                      </View>
                      <Text style={styles.pkpHint}>
                        Serahkan struk ini kepada pelanggan untuk discan petugas{' '}
                        <Text style={styles.bold}>{ticket.site_name || 'Gudang'}</Text>.
                      </Text>

                      <View style={styles.pkpItems}>
                        {(ticket.items || []).map((ti, idx) => (
                          <View key={`${ti.order_item_id}-${idx}`} style={styles.paperRow}>
                            <Text style={styles.paperItemTitle}>
                              • {ti.product_name} ({ti.variant_name})
                            </Text>
                            <Text style={styles.paperQty}>
                              {formatQty(ti.qty_unit)} {ti.unit_name}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </View>
                  ))
                )}
              </>
            ) : null}

            {/* Mode RESERVATION (TTP-...) */}
            {isReservationMode ? (
              <View style={styles.resSection}>
                {reservations.length > 0
                  ? reservations.map((res) => (
                      <View key={res.id} style={styles.ttpCard}>
                        <View style={styles.pkpTopRow}>
                          <View style={[styles.pkpCodePill, { backgroundColor: '#1d4ed8' }]}>
                            <Text style={styles.pkpCodeText}>{res.reservation_code}</Text>
                          </View>
                          <View style={styles.pkpSiteBadge}>
                            <Text style={styles.pkpSiteText}>
                              {res.site_name || res.site_code || 'Lokasi Utama'}
                            </Text>
                          </View>
                        </View>
                        <Text style={styles.metaText}>
                          Pelanggan: <Text style={styles.bold}>{res.customer_name}</Text>
                          {res.customer_phone ? ` • ${res.customer_phone}` : ''}
                        </Text>
                        <Text style={styles.metaText}>
                          Batas Ambil: <Text style={styles.bold}>{formatDateTime(res.pickup_deadline)}</Text>
                        </Text>
                        <View style={styles.pkpItems}>
                          {(res.items || []).map((ri) => (
                            <View key={ri.id} style={styles.paperRow}>
                              <Text style={styles.paperItemTitle}>
                                • {ri.product_name} ({ri.variant_name})
                              </Text>
                              <Text style={styles.paperQty}>
                                {formatQty(ri.qty_ordered_unit)} {ri.unit_name}
                              </Text>
                            </View>
                          ))}
                        </View>
                      </View>
                    ))
                  : refs.map((ref) => (
                      <View key={ref.id} style={styles.ttpCard}>
                        <View style={styles.pkpTopRow}>
                          <View style={[styles.pkpCodePill, { backgroundColor: '#1d4ed8' }]}>
                            <Text style={styles.pkpCodeText}>{ref.reservation_code}</Text>
                          </View>
                          <View style={styles.pkpSiteBadge}>
                            <Text style={styles.pkpSiteText}>
                              {ref.site_name || ref.site_code || 'Lokasi'}
                            </Text>
                          </View>
                        </View>
                      </View>
                    ))}
              </View>
            ) : null}

            <View style={styles.printerNoteBox}>
              <Ionicons name="print-outline" size={16} color="#475569" />
              <Text style={styles.printerNoteText}>
                Cetak langsung ke Mini Thermal Printer Bluetooth 58mm/80mm akan aktif pada Tahap 4.1 (#37).
                Untuk sementara gunakan kode di atas atau tab Daftar Reservasi / PKP.
              </Text>
            </View>
          </ScrollView>

          <View style={styles.footer}>
            <Pressable onPress={onClose} style={styles.doneBtn}>
              <Text style={styles.doneBtnText}>Selesai & Tutup Pratinjau</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  sheet: {
    width: '100%',
    maxWidth: 760,
    maxHeight: '92%',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  iconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 17, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 13, color: '#475569', marginTop: 2 },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: { padding: 16, gap: 12 },
  metaCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 11,
    gap: 4,
  },
  metaText: { fontSize: 13, color: '#334155' },
  bold: { fontWeight: '800', color: '#0f172a' },
  receiptPaper: {
    backgroundColor: '#ecfdf5',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#86efac',
    padding: 12,
    gap: 8,
  },
  paperHeading: { fontSize: 12, fontWeight: '800', color: '#166534' },
  emptyLine: { fontSize: 12, color: '#475569', fontStyle: 'italic' },
  paperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(148,163,184,0.25)',
  },
  paperItemTitle: { fontSize: 13, fontWeight: '700', color: '#0f172a', flex: 1 },
  paperItemSub: { fontSize: 11, color: '#475569' },
  paperQty: { fontSize: 13, fontWeight: '800', color: '#0f172a' },
  sectionTitle: { fontSize: 13, fontWeight: '800', color: '#0f172a', marginTop: 4 },
  infoBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 12,
  },
  infoText: { fontSize: 12, color: '#475569' },
  pkpTicketCard: {
    backgroundColor: '#fffbeb',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#f59e0b',
    padding: 12,
    gap: 8,
  },
  pkpTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  pkpCodePill: {
    backgroundColor: '#0f172a',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  pkpCodeText: { color: '#ffffff', fontWeight: '900', fontSize: 14, letterSpacing: 0.4 },
  pkpSiteBadge: {
    backgroundColor: '#fef3c7',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  pkpSiteText: { color: '#92400e', fontSize: 12, fontWeight: '800' },
  pkpHint: { fontSize: 12, color: '#78350f' },
  pkpItems: { gap: 4 },
  resSection: { gap: 10 },
  ttpCard: {
    backgroundColor: '#eff6ff',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#3b82f6',
    padding: 12,
    gap: 8,
  },
  printerNoteBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    padding: 10,
  },
  printerNoteText: { flex: 1, fontSize: 12, color: '#475569', lineHeight: 17 },
  footer: {
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  doneBtn: {
    height: 46,
    borderRadius: 10,
    backgroundColor: '#0f172a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
});

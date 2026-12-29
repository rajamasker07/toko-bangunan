import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatQty, formatRupiah } from '@sahabat/shared/format';
import { usePrinter } from '../context/PrinterContext';
import type { PrintExecutionResult } from '../services/thermalPrinterService';
import type {
  CashierReservation,
  ReservationPickupCoupon,
  ServiceOrder,
  StorageSite,
} from '../types';
import {
  buildKptCouponQrPayload,
  buildPickupReceiptBreakdown,
} from '../utils/kasirOrder';
import { QrCodeBox } from './QrCodeBox';

interface OrderReceiptPreviewModalProps {
  visible: boolean;
  order: ServiceOrder | null;
  reservations?: CashierReservation[];
  coupons?: ReservationPickupCoupon[];
  sites?: StorageSite[];
  autoPrintOnOpen?: boolean;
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
  coupons = [],
  sites = [],
  autoPrintOnOpen = false,
  onClose,
}) => {
  const {
    preferences,
    isPrinting,
    setSettingsModalOpen,
    printPrimaryOrder,
    printSinglePkpTicket,
    printMainStoreSlip,
    printSingleTtpReservation,
    printSingleKptCoupon,
  } = usePrinter();

  const [printFeedback, setPrintFeedback] = useState<{
    type: 'success' | 'warn' | 'error';
    text: string;
  } | null>(null);
  const autoPrintedRef = useRef(false);

  const breakdown = useMemo(
    () => (order ? buildPickupReceiptBreakdown(order, sites) : null),
    [order, sites]
  );

  const isCouponMode = !order && reservations.length === 0 && coupons.length > 0;
  const isReservationMode =
    !isCouponMode && (order?.fulfillment_mode === 'RESERVATION' || (!order && reservations.length > 0));
  const refs = order?.reservation_refs || [];

  const primarySlipCount = isCouponMode
    ? coupons.length
    : isReservationMode
      ? reservations.length
      : breakdown?.warehouseTickets.length ?? 0;

  const applyPrintFeedback = useCallback((res: PrintExecutionResult) => {
    if (!res.ok) {
      setPrintFeedback({
        type: 'error',
        text: res.error || 'Gagal mencetak struk.',
      });
      return;
    }
    if (res.method === 'bluetooth') {
      setPrintFeedback({
        type: 'success',
        text: `${res.slipCount} potongan struk berhasil dikirim ke ${res.printerName || 'Printer Thermal'}.`,
      });
    } else {
      setPrintFeedback({
        type: 'warn',
        text: res.fallbackReason
          ? `${res.fallbackReason}`
          : 'Dialog cetak sistem / PDF dibuka via expo-print.',
      });
    }
  }, []);

  const handlePrintAllPrimary = useCallback(
    async (forceFallback = false) => {
      const res = await printPrimaryOrder({
        order,
        reservations,
        coupons,
        forceFallback,
      });
      applyPrintFeedback(res);
    },
    [applyPrintFeedback, coupons, order, printPrimaryOrder, reservations]
  );

  // Reset feedback & jalankan auto-print 1x jika diaktifkan saat konfirmasi nota
  useEffect(() => {
    if (!visible) {
      autoPrintedRef.current = false;
      setPrintFeedback(null);
      return;
    }

    if (autoPrintOnOpen && !autoPrintedRef.current && primarySlipCount > 0) {
      autoPrintedRef.current = true;
      handlePrintAllPrimary(false);
    }
  }, [visible, autoPrintOnOpen, primarySlipCount, handlePrintAllPrimary]);

  if (!order && reservations.length === 0 && coupons.length === 0) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          {/* Header */}
          <View style={styles.header}>
            <View
              style={[
                styles.iconCircle,
                isCouponMode
                  ? { backgroundColor: '#fef3c7' }
                  : isReservationMode
                    ? { backgroundColor: '#dbeafe' }
                    : { backgroundColor: '#dcfce7' },
              ]}
            >
              <Ionicons
                name={
                  isCouponMode
                    ? 'ticket'
                    : isReservationMode
                      ? 'bookmark'
                      : 'checkmark-done'
                }
                size={22}
                color={
                  isCouponMode
                    ? '#b45309'
                    : isReservationMode
                      ? '#1d4ed8'
                      : '#15803d'
                }
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>
                {isCouponMode
                  ? 'Pratinjau & Cetak Kupon Titipan Gudang (KPT)'
                  : isReservationMode
                    ? 'Pratinjau & Cetak Struk Titipan (TTP)'
                    : 'Pratinjau & Cetak Struk Ambil (PKP)'}
              </Text>
              <Text style={styles.subtitle}>
                {isCouponMode
                  ? `Kupon ${coupons[0]?.coupon_code || ''}${coupons[0]?.reservation_code ? ` • Ref ${coupons[0].reservation_code}` : ''}`
                  : order
                    ? `Nota ${order.queue_code} • ${order.customer_name || 'Pelanggan Umum'}${order.customer_phone ? ` (${order.customer_phone})` : ''}`
                    : `Tiket Reservasi ${reservations[0]?.reservation_code || ''}`}
              </Text>
            </View>

            <Pressable
              onPress={() => setSettingsModalOpen(true)}
              style={styles.printerBadgeBtn}
            >
              <Ionicons name="settings-outline" size={14} color="#0f172a" />
              <Text style={styles.printerBadgeText}>
                {preferences.printerName
                  ? `${preferences.printerName} (${preferences.paperWidth}mm)`
                  : `Atur Printer (${preferences.paperWidth}mm)`}
              </Text>
            </Pressable>

            <Pressable onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color="#475569" />
            </Pressable>
          </View>

          {printFeedback ? (
            <View
              style={[
                styles.printBanner,
                printFeedback.type === 'success'
                  ? styles.printBannerSuccess
                  : printFeedback.type === 'warn'
                    ? styles.printBannerWarn
                    : styles.printBannerError,
              ]}
            >
              <Ionicons
                name={
                  printFeedback.type === 'success'
                    ? 'checkmark-circle'
                    : printFeedback.type === 'warn'
                      ? 'information-circle'
                      : 'alert-circle'
                }
                size={16}
                color={
                  printFeedback.type === 'success'
                    ? '#166534'
                    : printFeedback.type === 'warn'
                      ? '#92400e'
                      : '#b91c1c'
                }
              />
              <Text
                style={[
                  styles.printBannerText,
                  {
                    color:
                      printFeedback.type === 'success'
                        ? '#166534'
                        : printFeedback.type === 'warn'
                          ? '#92400e'
                          : '#b91c1c',
                  },
                ]}
              >
                {printFeedback.text}
              </Text>
            </View>
          ) : null}

          <ScrollView contentContainerStyle={styles.scrollContent}>
            {order ? (
              <View style={styles.metaCard}>
                {order.created_by_name ? (
                  <Text style={styles.metaText}>
                    Pelayan: <Text style={styles.bold}>{order.created_by_name}</Text>
                  </Text>
                ) : null}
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

            {/* Mode PICKUP_NOW: Rincian Potong Toko Utama (Opsional) + Tiket PKP per Gudang */}
            {!isReservationMode && order && breakdown ? (
              <>
                <View style={styles.receiptPaper}>
                  <View style={styles.paperHeadingRow}>
                    <Text style={styles.paperHeading}>
                      1. BARANG TOKO UTAMA (STOK LANGSUNG DIPOTONG)
                    </Text>
                    {breakdown.mainStoreItems.length > 0 ? (
                      <Pressable
                        disabled={isPrinting}
                        onPress={async () => {
                          const res = await printMainStoreSlip(order, breakdown.mainStoreItems);
                          applyPrintFeedback(res);
                        }}
                        style={styles.miniPrintBtn}
                      >
                        <Ionicons name="print-outline" size={13} color="#166534" />
                        <Text style={styles.miniPrintText}>Cetak Slip Toko (Opsional)</Text>
                      </Pressable>
                    ) : null}
                  </View>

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
                  2. POTONGAN STRUK AMBIL GUDANG ({breakdown.warehouseTickets.length} tiket PKP)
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
                            {(ticket.site_name || ticket.site_code || 'GUDANG').toUpperCase()}
                          </Text>
                        </View>
                        <Pressable
                          disabled={isPrinting}
                          onPress={async () => {
                            const res = await printSinglePkpTicket(ticket, order);
                            applyPrintFeedback(res);
                          }}
                          style={styles.cardPrintBtn}
                        >
                          <Ionicons name="print-outline" size={14} color="#ffffff" />
                          <Text style={styles.cardPrintBtnText}>Cetak Struk Ini</Text>
                        </Pressable>
                      </View>

                      <View style={styles.pkpBodyRow}>
                        <View style={{ flex: 1, gap: 6 }}>
                          <Text style={styles.pkpHint}>
                            Serahkan struk ini kepada pelanggan untuk discan petugas{' '}
                            <Text style={styles.bold}>
                              {(ticket.site_name || 'GUDANG').toUpperCase()}
                            </Text>
                            .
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
                        <View style={styles.qrColumn}>
                          <QrCodeBox value={ticket.ticket_code} size={96} />
                          <Text style={styles.qrCaption}>{ticket.ticket_code}</Text>
                        </View>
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
                              {(res.site_name || res.site_code || 'LOKASI UTAMA').toUpperCase()}
                            </Text>
                          </View>
                          <Pressable
                            disabled={isPrinting}
                            onPress={async () => {
                              const printRes = await printSingleTtpReservation(res);
                              applyPrintFeedback(printRes);
                            }}
                            style={[styles.cardPrintBtn, { backgroundColor: '#1d4ed8' }]}
                          >
                            <Ionicons name="print-outline" size={14} color="#ffffff" />
                            <Text style={styles.cardPrintBtnText}>Cetak Struk Ini</Text>
                          </Pressable>
                        </View>

                        <View style={styles.pkpBodyRow}>
                          <View style={{ flex: 1, gap: 4 }}>
                            <Text style={styles.metaText}>
                              Pelanggan: <Text style={styles.bold}>{res.customer_name}</Text>
                              {res.customer_phone ? ` • ${res.customer_phone}` : ''}
                            </Text>
                            <Text style={styles.metaText}>
                              Batas Ambil:{' '}
                              <Text style={styles.bold}>{formatDateTime(res.pickup_deadline)}</Text>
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
                          <View style={styles.qrColumn}>
                            <QrCodeBox value={res.reservation_code} size={96} />
                            <Text style={styles.qrCaption}>{res.reservation_code}</Text>
                          </View>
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
                              {(ref.site_name || ref.site_code || 'LOKASI').toUpperCase()}
                            </Text>
                          </View>
                        </View>
                      </View>
                    ))}
              </View>
            ) : null}

            {/* Mode KUPON GUDANG (KPT-...) */}
            {isCouponMode ? (
              <View style={styles.resSection}>
                {coupons.map((coupon) => {
                  const qrPayload = buildKptCouponQrPayload(coupon.coupon_code);
                  const statusLabel =
                    coupon.status === 'PENDING_PICKUP'
                      ? 'MENUNGGU DIAMBIL'
                      : coupon.status === 'COMPLETED'
                        ? 'SELESAI MUAT'
                        : coupon.status === 'EXPIRED'
                          ? 'KADALUARSA'
                          : 'DIBATALKAN';
                  return (
                    <View key={coupon.id} style={styles.pkpTicketCard}>
                      <View style={styles.pkpTopRow}>
                        <View style={styles.pkpCodePill}>
                          <Text style={styles.pkpCodeText}>{coupon.coupon_code}</Text>
                        </View>
                        <View style={styles.pkpSiteBadge}>
                          <Text style={styles.pkpSiteText}>
                            {(coupon.site_name || coupon.site_code || 'GUDANG').toUpperCase()}
                          </Text>
                        </View>
                        <View
                          style={[
                            styles.pkpSiteBadge,
                            { backgroundColor: '#e2e8f0' },
                          ]}
                        >
                          <Text style={[styles.pkpSiteText, { color: '#334155' }]}>
                            {statusLabel}
                          </Text>
                        </View>
                        <Pressable
                          disabled={isPrinting}
                          onPress={async () => {
                            const res = await printSingleKptCoupon(coupon);
                            applyPrintFeedback(res);
                          }}
                          style={styles.cardPrintBtn}
                        >
                          <Ionicons name="print-outline" size={14} color="#ffffff" />
                          <Text style={styles.cardPrintBtnText}>Cetak Kupon Ini</Text>
                        </Pressable>
                      </View>

                      <View style={styles.pkpBodyRow}>
                        <View style={{ flex: 1, gap: 4 }}>
                          {coupon.reservation_code ? (
                            <Text style={styles.metaText}>
                              Ref Titipan: <Text style={styles.bold}>{coupon.reservation_code}</Text>
                            </Text>
                          ) : null}
                          {coupon.customer_name ? (
                            <Text style={styles.metaText}>
                              Pelanggan: <Text style={styles.bold}>{coupon.customer_name}</Text>
                              {coupon.customer_phone ? ` • ${coupon.customer_phone}` : ''}
                            </Text>
                          ) : null}
                          <Text style={styles.metaText}>
                            Penerima / Sopir: <Text style={styles.bold}>{coupon.receiver_name}</Text>
                            {coupon.vehicle_plate ? ` (${coupon.vehicle_plate})` : ''}
                          </Text>
                          <Text style={styles.metaText}>
                            Berlaku s/d:{' '}
                            <Text style={styles.bold}>{formatDateTime(coupon.expires_at)}</Text>
                          </Text>
                          {coupon.notes ? (
                            <Text style={styles.metaText}>Catatan: {coupon.notes}</Text>
                          ) : null}
                          <View style={styles.pkpItems}>
                            {(coupon.items || []).map((ci) => {
                              const baseLabel = ci.base_unit_name || ci.unit_name;
                              return (
                                <View key={ci.id} style={styles.paperRow}>
                                  <Text style={styles.paperItemTitle}>
                                    • {ci.product_name || 'Produk'} ({ci.variant_name || '-'})
                                  </Text>
                                  <Text style={styles.paperQty}>
                                    {formatQty(ci.qty_coupon_base)} {baseLabel}
                                  </Text>
                                </View>
                              );
                            })}
                          </View>
                        </View>
                        <View style={styles.qrColumn}>
                          <QrCodeBox value={qrPayload} size={104} />
                          <Text style={styles.qrCaption}>{qrPayload}</Text>
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            {primarySlipCount > 0 ? (
              <Pressable
                disabled={isPrinting}
                onPress={() => handlePrintAllPrimary(true)}
                style={styles.fallbackBtn}
              >
                <Ionicons name="document-text-outline" size={16} color="#0f172a" />
                <Text style={styles.fallbackBtnText}>Cetak Sistem / PDF</Text>
              </Pressable>
            ) : null}

            <Pressable onPress={onClose} style={styles.closeFooterBtn}>
              <Text style={styles.closeFooterBtnText}>Tutup</Text>
            </Pressable>

            {primarySlipCount > 0 ? (
              <Pressable
                disabled={isPrinting}
                onPress={() => handlePrintAllPrimary(false)}
                style={styles.printAllBtn}
              >
                {isPrinting ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <>
                    <Ionicons name="print" size={17} color="#ffffff" />
                    <Text style={styles.printAllBtnText}>
                      {isCouponMode
                        ? `Cetak Kupon KPT (${primarySlipCount})`
                        : isReservationMode
                          ? `Cetak Struk TTP (${primarySlipCount})`
                          : `Cetak Semua Struk PKP (${primarySlipCount})`}
                    </Text>
                  </>
                )}
              </Pressable>
            ) : null}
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
    maxWidth: 820,
    maxHeight: '92%',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 12, color: '#475569', marginTop: 2 },
  printerBadgeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: '#e2e8f0',
  },
  printerBadgeText: { fontSize: 11, fontWeight: '700', color: '#0f172a' },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  printBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderBottomWidth: 1,
  },
  printBannerSuccess: { backgroundColor: '#dcfce7', borderBottomColor: '#86efac' },
  printBannerWarn: { backgroundColor: '#fef3c7', borderBottomColor: '#fde68a' },
  printBannerError: { backgroundColor: '#fee2e2', borderBottomColor: '#fecaca' },
  printBannerText: { flex: 1, fontSize: 12, fontWeight: '700' },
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
  paperHeadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  paperHeading: { fontSize: 12, fontWeight: '800', color: '#166534', flex: 1 },
  miniPrintBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: '#dcfce7',
    borderWidth: 1,
    borderColor: '#86efac',
  },
  miniPrintText: { fontSize: 11, fontWeight: '700', color: '#166534' },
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
    gap: 10,
  },
  pkpTopRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  pkpCodePill: {
    backgroundColor: '#0f172a',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  pkpCodeText: { color: '#ffffff', fontWeight: '900', fontSize: 13, letterSpacing: 0.4 },
  pkpSiteBadge: {
    backgroundColor: '#fef3c7',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  pkpSiteText: { color: '#92400e', fontSize: 12, fontWeight: '800' },
  cardPrintBtn: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#0f172a',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  cardPrintBtnText: { color: '#ffffff', fontSize: 11, fontWeight: '700' },
  pkpBodyRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  pkpHint: { fontSize: 12, color: '#78350f' },
  pkpItems: { gap: 4 },
  qrColumn: { alignItems: 'center', gap: 4 },
  qrCaption: { fontSize: 10, fontWeight: '700', color: '#475569' },
  resSection: { gap: 10 },
  ttpCard: {
    backgroundColor: '#eff6ff',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#3b82f6',
    padding: 12,
    gap: 10,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  fallbackBtn: {
    height: 44,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  fallbackBtnText: { color: '#0f172a', fontSize: 13, fontWeight: '700' },
  closeFooterBtn: {
    height: 44,
    paddingHorizontal: 18,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeFooterBtnText: { color: '#334155', fontSize: 13, fontWeight: '700' },
  printAllBtn: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#0f172a',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  printAllBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '800' },
});

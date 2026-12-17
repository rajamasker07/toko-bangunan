import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { parseDecimal, roundQty } from '@sahabat/shared/decimal';
import { formatQty } from '@sahabat/shared/format';
import { OrderReceiptPreviewModal } from '../../src/components/OrderReceiptPreviewModal';
import { useAuth } from '../../src/context/AuthContext';
import { usePrinter } from '../../src/context/PrinterContext';
import { useDebouncedValue } from '../../src/hooks/useDebouncedValue';
import { kasirApi } from '../../src/services/apiClient';
import type { CashierReservation, ReservationStatus } from '../../src/types';
import { addDaysIsoDate, isValidIsoDateInput } from '../../src/utils/kasirOrder';

type StatusFilter = 'ACTIVE' | 'OVERDUE' | 'COMPLETED' | 'CANCELLED' | 'ALL';

function formatShortDate(iso?: string | null): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

function getReservationBadge(res: CashierReservation) {
  if (res.status === 'COMPLETED') {
    return { label: 'SELESAI DIAMBIL', bg: '#dcfce7', text: '#166534' };
  }
  if (res.status === 'CANCELLED') {
    return { label: 'DIBATALKAN', bg: '#fee2e2', text: '#b91c1c' };
  }
  if (res.is_overdue) {
    return { label: `TERLAMBAT ${res.days_overdue || 1} HARI`, bg: '#fee2e2', text: '#b91c1c' };
  }
  if (res.is_due_soon) {
    return { label: 'SEGERA JATUH TEMPO', bg: '#fef3c7', text: '#92400e' };
  }
  if (res.status === 'PARTIAL') {
    return { label: 'AMBIL SEBAGIAN', bg: '#dbeafe', text: '#1d4ed8' };
  }
  return { label: 'MENUNGGU AMBIL', bg: '#eff6ff', text: '#1d4ed8' };
}

export default function KasirReservationsScreen() {
  const { width } = useWindowDimensions();
  const isTwoCol = width >= 768;
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const { isPrinting, printSingleTtpReservation } = usePrinter();

  const canRead = can('reservations:read');
  const canPickup = can('reservations:pickup');
  const canCancel = can('reservations:cancel');

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ACTIVE');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 250);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [receiptPreviewOpen, setReceiptPreviewOpen] = useState(false);

  // Modal Serah-Terima Barang Reservasi
  const [pickupModalOpen, setPickupModalOpen] = useState(false);
  const [receiverName, setReceiverName] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [pickupNotes, setPickupNotes] = useState('');
  const [pickupQtyByItem, setPickupQtyByItem] = useState<Record<string, string>>({});

  // Modal Perpanjang Deadline & Pembatalan
  const [extendModalOpen, setExtendModalOpen] = useState(false);
  const [newDeadline, setNewDeadline] = useState(() => addDaysIsoDate(7));
  const [extendNotes, setExtendNotes] = useState('');

  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const { data: alerts } = useQuery({
    queryKey: ['reservation-alerts-badge'],
    queryFn: () => kasirApi.getReservationAlerts(),
    enabled: canRead,
    refetchInterval: 30_000,
  });

  const {
    data: listRes,
    isLoading,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['kasir-reservations', statusFilter, debouncedSearch],
    queryFn: () => {
      const apiStatus: ReservationStatus | 'ALL' | undefined =
        statusFilter === 'COMPLETED'
          ? 'COMPLETED'
          : statusFilter === 'CANCELLED'
            ? 'CANCELLED'
            : 'ALL';
      return kasirApi.listReservations({
        status: apiStatus,
        deadlineStatus: statusFilter === 'OVERDUE' ? 'overdue' : 'all',
        search: debouncedSearch.trim() || undefined,
        limit: 50,
      });
    },
    enabled: canRead,
  });

  const reservations = useMemo(() => {
    const raw = listRes?.reservations || listRes?.items || [];
    if (statusFilter === 'ACTIVE') {
      return raw.filter((r) => r.status === 'PENDING' || r.status === 'PARTIAL');
    }
    return raw;
  }, [listRes, statusFilter]);

  useEffect(() => {
    if (reservations.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !reservations.some((r) => r.id === selectedId)) {
      setSelectedId(reservations[0].id);
    }
  }, [reservations, selectedId]);

  const { data: detailData, isLoading: loadingDetail } = useQuery({
    queryKey: ['kasir-reservation-detail', selectedId],
    queryFn: () => kasirApi.getReservationById(selectedId!),
    enabled: Boolean(selectedId) && canRead,
  });

  const invalidateAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['kasir-reservations'] }),
      queryClient.invalidateQueries({ queryKey: ['kasir-reservation-detail'] }),
      queryClient.invalidateQueries({ queryKey: ['reservation-alerts-badge'] }),
      queryClient.invalidateQueries({ queryKey: ['products'] }),
    ]);
  };

  const pickupMutation = useMutation({
    mutationFn: () => {
      if (!detailData) throw new Error('Reservasi belum dipilih.');
      if (!receiverName.trim()) {
        throw new Error('Nama penerima barang wajib diisi.');
      }
      const pickedItems = (detailData.items || [])
        .map((it) => ({
          item_id: it.id,
          qty_picked_up_base: Math.max(0, roundQty(parseDecimal(pickupQtyByItem[it.id], 0))),
        }))
        .filter((it) => it.qty_picked_up_base > 0);

      if (pickedItems.length === 0) {
        throw new Error('Isi minimal 1 jumlah barang yang diambil.');
      }

      return kasirApi.pickupReservation(detailData.id, {
        receiver_name: receiverName.trim(),
        vehicle_plate: vehiclePlate.trim() || undefined,
        notes: pickupNotes.trim() || undefined,
        items: pickedItems,
      });
    },
    onSuccess: async (updated) => {
      setPickupModalOpen(false);
      setBanner({
        type: 'success',
        text: `Pengambilan barang reservasi ${updated.reservation_code} berhasil dicatat.`,
      });
      await invalidateAll();
    },
    onError: (err: any) => {
      setBanner({
        type: 'error',
        text: err?.message || 'Gagal mencatat pengambilan barang reservasi.',
      });
    },
  });

  const extendMutation = useMutation({
    mutationFn: () => {
      if (!detailData) throw new Error('Reservasi belum dipilih.');
      if (!isValidIsoDateInput(newDeadline)) {
        throw new Error('Format tanggal batas ambil baru harus YYYY-MM-DD.');
      }
      return kasirApi.extendReservationDeadline(
        detailData.id,
        `${newDeadline.trim()}T23:59:59`,
        extendNotes.trim() || undefined
      );
    },
    onSuccess: async (updated) => {
      setExtendModalOpen(false);
      setBanner({
        type: 'success',
        text: `Batas ambil ${updated.reservation_code} diperpanjang sampai ${formatShortDate(updated.pickup_deadline)}.`,
      });
      await invalidateAll();
    },
    onError: (err: any) => {
      setBanner({
        type: 'error',
        text: err?.message || 'Gagal memperpanjang batas ambil.',
      });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: () => {
      if (!detailData) throw new Error('Reservasi belum dipilih.');
      if (!cancelReason.trim()) {
        throw new Error('Alasan pembatalan wajib diisi.');
      }
      return kasirApi.cancelReservation(detailData.id, cancelReason.trim());
    },
    onSuccess: async (updated) => {
      setCancelModalOpen(false);
      setCancelReason('');
      setBanner({
        type: 'success',
        text: `Reservasi ${updated.reservation_code} dibatalkan dan stok titipan dilepaskan.`,
      });
      await invalidateAll();
    },
    onError: (err: any) => {
      setBanner({
        type: 'error',
        text: err?.message || 'Gagal membatalkan reservasi.',
      });
    },
  });

  const openPickupModal = () => {
    if (!detailData) return;
    setReceiverName(detailData.customer_name || '');
    setVehiclePlate('');
    setPickupNotes('');
    const initialQty: Record<string, string> = {};
    for (const it of detailData.items || []) {
      const remaining = Math.max(0, roundQty(Number(it.remaining_base ?? 0)));
      initialQty[it.id] = remaining > 0 ? String(remaining) : '0';
    }
    setPickupQtyByItem(initialQty);
    setPickupModalOpen(true);
  };

  const renderCard = ({ item }: { item: CashierReservation }) => {
    const selected = item.id === selectedId;
    const badge = getReservationBadge(item);

    return (
      <Pressable
        onPress={() => setSelectedId(item.id)}
        style={[styles.card, selected && styles.cardSelected]}
      >
        <View style={styles.cardTop}>
          <View style={styles.ttpPill}>
            <Text style={styles.ttpPillText}>{item.reservation_code}</Text>
          </View>
          <View style={[styles.badge, { backgroundColor: badge.bg }]}>
            <Text style={[styles.badgeText, { color: badge.text }]}>{badge.label}</Text>
          </View>
        </View>

        <Text style={styles.customerName} numberOfLines={1}>
          {item.customer_name}
          {item.customer_phone ? ` • ${item.customer_phone}` : ''}
        </Text>

        <View style={styles.metaRow}>
          <Text style={styles.metaText}>
            {item.site_name || 'Lokasi'} • {item.total_items_count ?? item.items?.length ?? 0} item
          </Text>
          <Text style={styles.metaText}>Batas: {formatShortDate(item.pickup_deadline)}</Text>
        </View>
      </Pressable>
    );
  };

  const isActionable =
    detailData && (detailData.status === 'PENDING' || detailData.status === 'PARTIAL');

  return (
    <View style={[styles.container, !isTwoCol && { flexDirection: 'column' }]}>
      {/* Panel Kiri: Daftar Reservasi TTP-... */}
      <View style={styles.leftPane}>
        <View style={styles.headerPanel}>
          <View style={styles.titleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.panelTitle}>Daftar Reservasi (TTP-...)</Text>
              <Text style={styles.panelSub}>
                Barang titipan pelanggan menunggu diambil di Toko Utama atau Gudang
              </Text>
            </View>
            <Pressable onPress={() => refetch()} style={styles.refreshBtn}>
              <Ionicons name="refresh" size={18} color="#0f172a" />
            </Pressable>
          </View>

          {alerts ? (
            <View style={styles.summaryRow}>
              <View style={[styles.summaryChip, { backgroundColor: '#eff6ff' }]}>
                <Text style={[styles.summaryText, { color: '#1d4ed8' }]}>
                  Aktif: {alerts.total_active}
                </Text>
              </View>
              {alerts.overdue_count > 0 ? (
                <View style={[styles.summaryChip, { backgroundColor: '#fee2e2' }]}>
                  <Text style={[styles.summaryText, { color: '#b91c1c' }]}>
                    Terlambat: {alerts.overdue_count}
                  </Text>
                </View>
              ) : null}
              {alerts.due_soon_count > 0 ? (
                <View style={[styles.summaryChip, { backgroundColor: '#fef3c7' }]}>
                  <Text style={[styles.summaryText, { color: '#92400e' }]}>
                    Jatuh Tempo: {alerts.due_soon_count}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}

          <View style={styles.searchWrap}>
            <Ionicons name="search" size={16} color="#64748b" />
            <TextInput
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder="Cari kode TTP-..., nama pelanggan, atau P-..."
              placeholderTextColor="#94a3b8"
              style={styles.searchInput}
            />
            {searchInput ? (
              <Pressable onPress={() => setSearchInput('')}>
                <Ionicons name="close-circle" size={16} color="#94a3b8" />
              </Pressable>
            ) : null}
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterRow}
          >
            {(
              [
                { key: 'ACTIVE', label: 'Aktif' },
                { key: 'OVERDUE', label: 'Terlambat' },
                { key: 'COMPLETED', label: 'Selesai' },
                { key: 'CANCELLED', label: 'Batal' },
                { key: 'ALL', label: 'Semua' },
              ] as const
            ).map((opt) => {
              const active = statusFilter === opt.key;
              return (
                <Pressable
                  key={opt.key}
                  onPress={() => setStatusFilter(opt.key)}
                  style={[styles.filterPill, active && styles.filterPillActive]}
                >
                  <Text style={[styles.filterPillText, active && styles.filterPillTextActive]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        {isLoading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color="#d97706" />
          </View>
        ) : (
          <FlatList
            data={reservations}
            keyExtractor={(item) => item.id}
            renderItem={renderCard}
            contentContainerStyle={styles.listContent}
            refreshControl={
              <RefreshControl
                refreshing={isFetching && !isLoading}
                onRefresh={() => {
                  refetch();
                }}
              />
            }
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Ionicons name="bookmark-outline" size={38} color="#94a3b8" />
                <Text style={styles.emptyTitle}>Tidak Ada Reservasi</Text>
                <Text style={styles.emptySub}>
                  Nota yang dikonversi Kasir menjadi Reservasi / Titip Barang akan muncul di sini.
                </Text>
              </View>
            }
          />
        )}
      </View>

      {/* Panel Kanan: Rincian Reservasi & Aksi Kasir */}
      <View style={styles.rightPane}>
        {banner ? (
          <View
            style={[
              styles.feedbackBanner,
              banner.type === 'success' ? styles.feedbackSuccess : styles.feedbackError,
            ]}
          >
            <Text
              style={[
                styles.feedbackText,
                banner.type === 'success' ? { color: '#166534' } : { color: '#b91c1c' },
              ]}
            >
              {banner.text}
            </Text>
            <Pressable onPress={() => setBanner(null)}>
              <Ionicons name="close" size={16} color="#475569" />
            </Pressable>
          </View>
        ) : null}

        {!selectedId ? (
          <View style={styles.emptyBox}>
            <Ionicons name="document-text-outline" size={40} color="#cbd5e1" />
            <Text style={styles.emptyTitle}>Pilih Tiket Reservasi TTP-...</Text>
            <Text style={styles.emptySub}>
              Ketuk salah satu reservasi di sebelah kiri untuk melihat rincian titipan atau serah-terima
              barang.
            </Text>
          </View>
        ) : loadingDetail || !detailData ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color="#d97706" />
          </View>
        ) : (
          <>
            <ScrollView contentContainerStyle={styles.detailScroll}>
              <View style={styles.detailHeaderCard}>
                <View style={styles.cardTop}>
                  <Text style={styles.detailCode}>{detailData.reservation_code}</Text>
                  <View
                    style={[
                      styles.badge,
                      { backgroundColor: getReservationBadge(detailData).bg },
                    ]}
                  >
                    <Text
                      style={[
                        styles.badgeText,
                        { color: getReservationBadge(detailData).text },
                      ]}
                    >
                      {getReservationBadge(detailData).label}
                    </Text>
                  </View>
                </View>

                <Text style={styles.detailCustomer}>
                  {detailData.customer_name}
                  {detailData.customer_phone ? ` • ${detailData.customer_phone}` : ''}
                </Text>
                {detailData.customer_address ? (
                  <Text style={styles.detailMeta}>Alamat: {detailData.customer_address}</Text>
                ) : null}
                <Text style={styles.detailMeta}>
                  Lokasi Titip: <Text style={styles.bold}>{detailData.site_name || '-'}</Text>
                  {detailData.invoice_no ? ` • Ref Nota: ${detailData.invoice_no}` : ''}
                </Text>
                <Text style={styles.detailMeta}>
                  Batas Ambil: <Text style={styles.bold}>{formatShortDate(detailData.pickup_deadline)}</Text>
                </Text>
                {detailData.notes ? (
                  <Text style={styles.detailNotes}>Catatan: {detailData.notes}</Text>
                ) : null}
              </View>

              <Text style={styles.sectionTitle}>
                Rincian Barang Titipan ({detailData.items?.length || 0} item)
              </Text>

              {(detailData.items || []).map((item) => {
                const remaining = Math.max(0, roundQty(Number(item.remaining_base ?? 0)));
                const baseLabel = item.base_unit_name || item.unit_name;
                return (
                  <View key={item.id} style={styles.lineCard}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.lineTitle}>
                        {item.product_name} — {item.variant_name}
                      </Text>
                      <Text style={styles.lineMeta}>
                        Dipesan: {formatQty(item.qty_ordered_unit)} {item.unit_name} (
                        {formatQty(item.qty_reserved_base)} {baseLabel})
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text
                        style={[
                          styles.lineRemaining,
                          remaining === 0 && { color: '#166534' },
                        ]}
                      >
                        Sisa: {formatQty(remaining)} {baseLabel}
                      </Text>
                      <Text style={styles.linePicked}>
                        Diambil: {formatQty(item.qty_picked_up_base)} {baseLabel}
                      </Text>
                    </View>
                  </View>
                );
              })}

              {detailData.pickups && detailData.pickups.length > 0 ? (
                <>
                  <Text style={styles.sectionTitle}>
                    Riwayat Pengambilan ({detailData.pickups.length})
                  </Text>
                  {detailData.pickups.map((pk) => (
                    <View key={pk.id} style={styles.pickupHistoryCard}>
                      <Text style={styles.lineTitle}>
                        Penerima: {pk.receiver_name}
                        {pk.vehicle_plate ? ` (${pk.vehicle_plate})` : ''}
                      </Text>
                      <Text style={styles.lineMeta}>
                        {formatShortDate(pk.picked_up_at)} • Petugas: {pk.handed_by || '-'}
                      </Text>
                      {pk.notes ? <Text style={styles.lineMeta}>Catatan: {pk.notes}</Text> : null}
                    </View>
                  ))}
                </>
              ) : null}
            </ScrollView>

            <View style={styles.footerBar}>
              <Pressable
                onPress={() => setReceiptPreviewOpen(true)}
                style={styles.previewBtn}
              >
                <Ionicons name="qr-code-outline" size={16} color="#0f172a" />
                <Text style={styles.previewBtnText}>Pratinjau</Text>
              </Pressable>

              <Pressable
                disabled={isPrinting}
                onPress={async () => {
                  const res = await printSingleTtpReservation(detailData);
                  if (!res.ok) {
                    setBanner({ type: 'error', text: res.error || 'Gagal mencetak struk TTP.' });
                    return;
                  }
                  setBanner({
                    type: 'success',
                    text:
                      res.method === 'bluetooth'
                        ? `Struk ${detailData.reservation_code} dicetak ke ${res.printerName || 'Printer'}.`
                        : res.fallbackReason || `Struk ${detailData.reservation_code} dibuka via cetak sistem/PDF.`,
                  });
                }}
                style={styles.previewBtn}
              >
                <Ionicons name="print-outline" size={16} color="#0f172a" />
                <Text style={styles.previewBtnText}>Cetak TTP</Text>
              </Pressable>

              {isActionable && canCancel ? (
                <Pressable
                  onPress={() => {
                    setCancelReason('');
                    setCancelModalOpen(true);
                  }}
                  style={styles.cancelActionBtn}
                >
                  <Text style={styles.cancelActionText}>Batalkan</Text>
                </Pressable>
              ) : null}

              {isActionable && canPickup ? (
                <>
                  <Pressable
                    onPress={() => {
                      setNewDeadline(addDaysIsoDate(7));
                      setExtendNotes('');
                      setExtendModalOpen(true);
                    }}
                    style={styles.extendBtn}
                  >
                    <Text style={styles.extendBtnText}>Perpanjang</Text>
                  </Pressable>

                  <Pressable onPress={openPickupModal} style={styles.pickupBtn}>
                    <Ionicons name="checkmark-circle-outline" size={17} color="#ffffff" />
                    <Text style={styles.pickupBtnText}>Serahkan Barang</Text>
                  </Pressable>
                </>
              ) : null}
            </View>
          </>
        )}
      </View>

      {/* Modal Serah-Terima Barang */}
      <Modal
        visible={pickupModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setPickupModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                Serah-Terima {detailData?.reservation_code}
              </Text>
              <Pressable onPress={() => setPickupModalOpen(false)} style={styles.modalCloseBtn}>
                <Ionicons name="close" size={20} color="#0f172a" />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.modalBody}>
              <Text style={styles.fieldLabel}>Nama Penerima *</Text>
              <TextInput
                value={receiverName}
                onChangeText={setReceiverName}
                placeholder="Nama pengambil / sopir"
                placeholderTextColor="#94a3b8"
                style={styles.inputField}
              />

              <Text style={styles.fieldLabel}>Plat Kendaraan</Text>
              <TextInput
                value={vehiclePlate}
                onChangeText={setVehiclePlate}
                placeholder="Opsional (contoh: B 1234 XY)"
                placeholderTextColor="#94a3b8"
                style={styles.inputField}
              />

              <Text style={styles.fieldLabel}>Jumlah Diambil (Satuan Dasar)</Text>
              {(detailData?.items || []).map((it) => {
                const remaining = Math.max(0, roundQty(Number(it.remaining_base ?? 0)));
                if (remaining <= 0) return null;
                return (
                  <View key={it.id} style={styles.pickupItemRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.lineTitle}>
                        {it.product_name} ({it.variant_name})
                      </Text>
                      <Text style={styles.lineMeta}>
                        Sisa: {formatQty(remaining)} {it.base_unit_name || it.unit_name}
                      </Text>
                    </View>
                    <TextInput
                      value={pickupQtyByItem[it.id] || ''}
                      onChangeText={(t) =>
                        setPickupQtyByItem((prev) => ({ ...prev, [it.id]: t }))
                      }
                      keyboardType="decimal-pad"
                      style={styles.pickupQtyInput}
                    />
                  </View>
                );
              })}

              <Text style={styles.fieldLabel}>Catatan Pengambilan</Text>
              <TextInput
                value={pickupNotes}
                onChangeText={setPickupNotes}
                placeholder="Opsional"
                placeholderTextColor="#94a3b8"
                style={styles.inputField}
              />
            </ScrollView>

            <View style={styles.modalFooter}>
              <Pressable
                onPress={() => setPickupModalOpen(false)}
                style={styles.cancelActionBtn}
              >
                <Text style={styles.cancelActionText}>Batal</Text>
              </Pressable>
              <Pressable
                disabled={pickupMutation.isPending}
                onPress={() => pickupMutation.mutate()}
                style={styles.pickupBtn}
              >
                {pickupMutation.isPending ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.pickupBtnText}>Simpan Pengambilan</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal Perpanjang Batas Ambil */}
      <Modal
        visible={extendModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setExtendModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Perpanjang Batas Ambil</Text>
              <Pressable onPress={() => setExtendModalOpen(false)} style={styles.modalCloseBtn}>
                <Ionicons name="close" size={20} color="#0f172a" />
              </Pressable>
            </View>
            <View style={styles.modalBody}>
              <View style={styles.presetRow}>
                {[3, 7, 14, 30].map((d) => {
                  const dt = addDaysIsoDate(d);
                  const active = newDeadline === dt;
                  return (
                    <Pressable
                      key={d}
                      onPress={() => setNewDeadline(dt)}
                      style={[styles.filterPill, active && styles.filterPillActive]}
                    >
                      <Text style={[styles.filterPillText, active && styles.filterPillTextActive]}>
                        +{d} Hari
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={styles.fieldLabel}>Tanggal Baru (YYYY-MM-DD)</Text>
              <TextInput
                value={newDeadline}
                onChangeText={setNewDeadline}
                placeholder="YYYY-MM-DD"
                placeholderTextColor="#94a3b8"
                style={styles.inputField}
              />
              <Text style={styles.fieldLabel}>Catatan</Text>
              <TextInput
                value={extendNotes}
                onChangeText={setExtendNotes}
                placeholder="Alasan perpanjangan (opsional)"
                placeholderTextColor="#94a3b8"
                style={styles.inputField}
              />
            </View>
            <View style={styles.modalFooter}>
              <Pressable
                onPress={() => setExtendModalOpen(false)}
                style={styles.cancelActionBtn}
              >
                <Text style={styles.cancelActionText}>Batal</Text>
              </Pressable>
              <Pressable
                disabled={extendMutation.isPending}
                onPress={() => extendMutation.mutate()}
                style={styles.pickupBtn}
              >
                <Text style={styles.pickupBtnText}>Simpan Batas Baru</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal Batalkan Reservasi */}
      <Modal
        visible={cancelModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setCancelModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Batalkan Reservasi {detailData?.reservation_code}</Text>
              <Pressable onPress={() => setCancelModalOpen(false)} style={styles.modalCloseBtn}>
                <Ionicons name="close" size={20} color="#0f172a" />
              </Pressable>
            </View>
            <View style={styles.modalBody}>
              <Text style={styles.fieldLabel}>Alasan Pembatalan *</Text>
              <TextInput
                value={cancelReason}
                onChangeText={setCancelReason}
                placeholder="Contoh: Pelanggan membatalkan titipan"
                placeholderTextColor="#94a3b8"
                style={styles.inputField}
              />
            </View>
            <View style={styles.modalFooter}>
              <Pressable
                onPress={() => setCancelModalOpen(false)}
                style={styles.previewBtn}
              >
                <Text style={styles.previewBtnText}>Kembali</Text>
              </Pressable>
              <Pressable
                disabled={cancelMutation.isPending}
                onPress={() => cancelMutation.mutate()}
                style={styles.cancelConfirmBtn}
              >
                <Text style={styles.pickupBtnText}>Konfirmasi Batalkan</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <OrderReceiptPreviewModal
        visible={receiptPreviewOpen}
        order={null}
        reservations={detailData ? [detailData] : []}
        onClose={() => setReceiptPreviewOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: 'row', gap: 12, padding: 12 },
  leftPane: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    overflow: 'hidden',
  },
  rightPane: {
    flex: 1.15,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    overflow: 'hidden',
  },
  headerPanel: {
    padding: 12,
    backgroundColor: '#f8fafc',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    gap: 8,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  panelTitle: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  panelSub: { fontSize: 11, color: '#64748b', marginTop: 1 },
  refreshBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  summaryChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  summaryText: { fontSize: 12, fontWeight: '700' },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 40,
  },
  searchInput: { flex: 1, fontSize: 13, color: '#0f172a' },
  filterRow: { flexDirection: 'row', gap: 6 },
  filterPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#e2e8f0',
  },
  filterPillActive: { backgroundColor: '#0f172a' },
  filterPillText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  filterPillTextActive: { color: '#ffffff' },
  listContent: { padding: 12, gap: 8 },
  card: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    padding: 11,
    gap: 6,
  },
  cardSelected: { borderColor: '#2563eb', borderWidth: 2, backgroundColor: '#eff6ff' },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  ttpPill: {
    backgroundColor: '#1d4ed8',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 8,
  },
  ttpPillText: { color: '#ffffff', fontSize: 13, fontWeight: '900' },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  badgeText: { fontSize: 10, fontWeight: '800' },
  customerName: { fontSize: 14, fontWeight: '700', color: '#0f172a' },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  metaText: { fontSize: 11, color: '#64748b', fontWeight: '600' },
  feedbackBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  feedbackSuccess: { backgroundColor: '#dcfce7' },
  feedbackError: { backgroundColor: '#fee2e2' },
  feedbackText: { flex: 1, fontSize: 12, fontWeight: '700' },
  detailScroll: { padding: 14, gap: 10 },
  detailHeaderCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 13,
    gap: 6,
  },
  detailCode: { fontSize: 18, fontWeight: '900', color: '#1d4ed8' },
  detailCustomer: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  detailMeta: { fontSize: 12, color: '#475569' },
  detailNotes: { fontSize: 12, color: '#0f172a', fontWeight: '600', marginTop: 2 },
  bold: { fontWeight: '800', color: '#0f172a' },
  sectionTitle: { fontSize: 13, fontWeight: '800', color: '#0f172a', marginTop: 4 },
  lineCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 11,
  },
  lineTitle: { fontSize: 14, fontWeight: '700', color: '#0f172a' },
  lineMeta: { fontSize: 12, color: '#64748b', marginTop: 2 },
  lineRemaining: { fontSize: 14, fontWeight: '800', color: '#1d4ed8' },
  linePicked: { fontSize: 11, color: '#475569' },
  pickupHistoryCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 10,
    gap: 3,
  },
  footerBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
    justifyContent: 'flex-end',
  },
  previewBtn: {
    height: 42,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  previewBtnText: { fontSize: 13, fontWeight: '800', color: '#0f172a' },
  cancelActionBtn: {
    height: 42,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#fee2e2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelActionText: { fontSize: 13, fontWeight: '800', color: '#b91c1c' },
  extendBtn: {
    height: 42,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#fef3c7',
    borderWidth: 1,
    borderColor: '#f59e0b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  extendBtnText: { fontSize: 13, fontWeight: '800', color: '#92400e' },
  pickupBtn: {
    height: 42,
    paddingHorizontal: 15,
    borderRadius: 10,
    backgroundColor: '#15803d',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    justifyContent: 'center',
  },
  pickupBtnText: { fontSize: 13, fontWeight: '800', color: '#ffffff' },
  cancelConfirmBtn: {
    height: 42,
    paddingHorizontal: 15,
    borderRadius: 10,
    backgroundColor: '#dc2626',
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: '#334155', textAlign: 'center' },
  emptySub: { fontSize: 13, color: '#64748b', textAlign: 'center', lineHeight: 19 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.58)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  modalSheet: {
    width: '100%',
    maxWidth: 560,
    maxHeight: '90%',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  modalTitle: { fontSize: 16, fontWeight: '800', color: '#0f172a', flex: 1 },
  modalCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBody: { padding: 14, gap: 8 },
  fieldLabel: { fontSize: 12, fontWeight: '700', color: '#334155', marginTop: 4 },
  inputField: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    height: 40,
    fontSize: 13,
    color: '#0f172a',
  },
  pickupItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 10,
  },
  pickupQtyInput: {
    width: 78,
    height: 38,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    textAlign: 'center',
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
  },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
});

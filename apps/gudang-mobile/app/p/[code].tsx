import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi, resolveServerAssetUrl } from '../../src/services/apiClient';
import { formatQty, parseDecimal, roundQty } from '../../src/utils/decimal';
import { generateIdempotencyKey } from '../../src/utils/idempotency';
import {
  formatBytesCompact,
  pickAndCompressPodPhotoFromGallery,
  type CompressedPodPhoto,
} from '../../src/utils/podImageCompressor';
import {
  buildWarehouseTicketHandoverReceiptStubs,
  sharePickupReceiptPdf,
  sharePickupReceiptTextWa,
} from '../../src/utils/pickupReceiptPdf';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { QuantityStepper } from '../../src/components/ui/QuantityStepper';
import { PodCameraModal } from '../../src/components/operations/PodCameraModal';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type { WarehousePickupHandover, WarehousePickupTicket } from '../../src/types';

/**
 * Layar Detail Tiket Ambil Gudang (PKP-...) & Pengambilan Bertahap 1 QR (Issue #39, #56).
 * Sekaligus target Deep Link QR `udsahabat://p/:code` atau kode mentah `PKP-...`.
 */
export default function PickupTicketDetailScreen() {
  const router = useRouter();
  const { code } = useLocalSearchParams<{ code: string }>();
  const { can } = useAuth();
  const { activeSiteId, activeSite, selectActiveSite } = useActiveSite();
  const { colors } = useAppTheme();
  const queryClient = useQueryClient();

  useWarehouseKeepAwake('pickup-ticket-detail-screen', true);

  const ticketCode = typeof code === 'string' ? code.trim().toUpperCase() : '';

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['pickup-ticket-code', ticketCode],
    queryFn: () => mobileApi.getPickupTicketByCode(ticketCode),
    enabled: Boolean(ticketCode),
  });

  const [handoverQtyMap, setHandoverQtyMap] = useState<Record<string, number>>({});
  const lastQtySyncKeyRef = useRef<string>('');

  const [receiverName, setReceiverName] = useState('');
  const [pickupNotes, setPickupNotes] = useState('');
  const [podPhoto, setPodPhoto] = useState<CompressedPodPhoto | null>(null);
  const [uploadedPhotoUrl, setUploadedPhotoUrl] = useState<string | null>(null);
  const [pickingPhoto, setPickingPhoto] = useState(false);
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [previewPhotoUri, setPreviewPhotoUri] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitStage, setSubmitStage] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [lastTripReceipt, setLastTripReceipt] = useState<{
    ticket: WarehousePickupTicket;
    handover: WarehousePickupHandover | null;
  } | null>(null);
  const [sharingPdfKey, setSharingPdfKey] = useState<string | null>(null);
  const [pdfFeedback, setPdfFeedback] = useState<string | null>(null);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);

  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey('pickup'));
  const isSharingPdfRef = useRef(false);

  const items = useMemo(() => (Array.isArray(data?.items) ? data.items : []), [data?.items]);
  const handovers = useMemo(
    () => (Array.isArray(data?.handovers) ? data.handovers : []),
    [data?.handovers]
  );

  const tripCount = data?.trip_count ?? handovers.length;
  const isPending = data?.status === 'PENDING_PICKUP';
  const isPartial = data?.status === 'PARTIAL_PICKUP';
  const isCompleted = data?.status === 'COMPLETED';
  const isConverted = Boolean(data?.converted_reservation_code);
  const isActionable = Boolean(data && (isPending || isPartial) && !isConverted);

  const itemProgress = useMemo(() => {
    return items.map((it) => {
      const ordered = parseDecimal(it.qty_unit, 0);
      const picked =
        it.qty_picked !== undefined && it.qty_picked !== null
          ? parseDecimal(it.qty_picked, 0)
          : isCompleted && !isConverted
            ? ordered
            : 0;
      const remaining =
        it.qty_remaining !== undefined && it.qty_remaining !== null
          ? Math.max(0, roundQty(parseDecimal(it.qty_remaining, 0)))
          : isCompleted && !isConverted
            ? 0
            : Math.max(0, roundQty(ordered - picked));
      const ratio = ordered > 0 ? Math.min(1, Math.max(0, picked / ordered)) : 0;
      return { item: it, ordered, picked, remaining, ratio };
    });
  }, [items, isCompleted, isConverted]);

  const remainingProgressItems = useMemo(
    () => itemProgress.filter((p) => p.remaining > 0),
    [itemProgress]
  );

  // Default form ke "Ambil Semua Sisa" tiap tiket baru / setelah trip selesai
  useEffect(() => {
    if (!data) return;
    const syncKey = `${data.id}:${data.status}:${tripCount}`;
    if (lastQtySyncKeyRef.current === syncKey) return;
    lastQtySyncKeyRef.current = syncKey;

    const defaults: Record<string, number> = {};
    for (const p of itemProgress) {
      defaults[p.item.order_item_id] = p.remaining;
    }
    setHandoverQtyMap(defaults);
  }, [data, tripCount, itemProgress]);

  const canCompletePermission =
    can('reservations:pickup') || can('stock:adjust') || can('orders:confirm');

  const isSiteMismatch = Boolean(
    isActionable && data && activeSiteId && activeSiteId !== data.site_id
  );

  const selectedPayloadItems = useMemo(() => {
    return remainingProgressItems
      .map((p) => {
        const val = Math.min(
          p.remaining,
          Math.max(0, roundQty(parseDecimal(handoverQtyMap[p.item.order_item_id], 0)))
        );
        return {
          order_item_id: p.item.order_item_id,
          qty_unit: val,
          remaining: p.remaining,
        };
      })
      .filter((x) => x.qty_unit > 0);
  }, [remainingProgressItems, handoverQtyMap]);

  const isAllRemainingSelected = useMemo(() => {
    if (remainingProgressItems.length === 0) return false;
    return remainingProgressItems.every((p) => {
      const val = Math.min(
        p.remaining,
        Math.max(0, roundQty(parseDecimal(handoverQtyMap[p.item.order_item_id], 0)))
      );
      return Math.abs(val - p.remaining) <= 1e-6;
    });
  }, [remainingProgressItems, handoverQtyMap]);

  const handleFillAllRemaining = () => {
    triggerFieldFeedback('tap');
    const next: Record<string, number> = {};
    for (const p of itemProgress) {
      next[p.item.order_item_id] = p.remaining;
    }
    setHandoverQtyMap(next);
    setFormError(null);
  };

  const handleResetZero = () => {
    triggerFieldFeedback('tap');
    const next: Record<string, number> = {};
    for (const p of itemProgress) {
      next[p.item.order_item_id] = 0;
    }
    setHandoverQtyMap(next);
    setFormError(null);
  };

  const handlePickPodGallery = async () => {
    if (pickingPhoto || submitting) return;
    setFormError(null);
    setPickingPhoto(true);
    try {
      await triggerFieldFeedback('tap');
      const outcome = await pickAndCompressPodPhotoFromGallery();
      if (outcome.status === 'ok' && outcome.photo) {
        setPodPhoto(outcome.photo);
        setUploadedPhotoUrl(null);
        await triggerFieldFeedback('success');
      } else if (outcome.status === 'permission-denied' || outcome.status === 'error') {
        await triggerFieldFeedback('warning');
        setFormError(outcome.message || 'Tidak dapat memilih foto dari galeri.');
      }
    } finally {
      setPickingPhoto(false);
    }
  };

  const handleConfirmHandover = async () => {
    if (!data || submitting) return;
    if (isSiteMismatch) {
      setFormError(
        `Lokasi aktif Anda (${activeSite?.name || '-'}) berbeda dengan gudang tiket (${data.site_name || data.site_code}). Pindahkan lokasi aktif terlebih dahulu.`
      );
      await triggerFieldFeedback('warning');
      return;
    }
    if (selectedPayloadItems.length === 0) {
      setFormError('Pilih jumlah diambil minimal 1 item (> 0) untuk trip ini.');
      await triggerFieldFeedback('warning');
      return;
    }

    setFormError(null);
    setPdfFeedback(null);
    setPdfNotice(null);
    setSubmitting(true);
    try {
      let resolvedPhotoUrl = uploadedPhotoUrl;
      if (podPhoto && !resolvedPhotoUrl) {
        setSubmitStage('Mengunggah foto bukti muatan...');
        const uploaded = await mobileApi.uploadPodMedia({
          uri: podPhoto.uri,
          base64: podPhoto.base64,
          fileName: podPhoto.fileName,
          mimeType: podPhoto.mimeType,
          purpose: 'PICKUP_PHOTO',
        });
        resolvedPhotoUrl = uploaded.url;
        setUploadedPhotoUrl(uploaded.url);
      }

      setSubmitStage(
        isAllRemainingSelected
          ? 'Memotong stok & menyelesaikan tiket...'
          : `Memotong stok & menyimpan Trip #${tripCount + 1}...`
      );
      const updated = await mobileApi.handoverPickupTicket(
        data.id,
        {
          receiver_name: receiverName.trim() || undefined,
          photo_url: resolvedPhotoUrl ?? undefined,
          notes: pickupNotes.trim() || undefined,
          items: isAllRemainingSelected
            ? undefined
            : selectedPayloadItems.map(({ order_item_id, qty_unit }) => ({
                order_item_id,
                qty_unit,
              })),
        },
        idempotencyKeyRef.current
      );

      await triggerFieldFeedback('success');
      idempotencyKeyRef.current = generateIdempotencyKey('pickup');

      const updatedHandovers = Array.isArray(updated.handovers) ? updated.handovers : [];
      const newestHandover =
        updatedHandovers.length > 0
          ? updatedHandovers.reduce((acc, cur) =>
              cur.trip_number >= acc.trip_number ? cur : acc
            )
          : null;
      setLastTripReceipt({ ticket: updated, handover: newestHandover });

      setReceiverName('');
      setPickupNotes('');
      setPodPhoto(null);
      setUploadedPhotoUrl(null);

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['pickup-ticket-code', ticketCode] }),
        queryClient.invalidateQueries({ queryKey: ['pickup-tickets-list'] }),
        queryClient.invalidateQueries({ queryKey: ['pickup-tickets-pending-count'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
      ]);
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setFormError(err?.message || 'Gagal menyimpan serah terima tiket ambil kasir.');
    } finally {
      setSubmitting(false);
      setSubmitStage(null);
    }
  };

  const handleShareTripPdf = async (
    ticket: WarehousePickupTicket,
    handover: WarehousePickupHandover | null
  ) => {
    if (isSharingPdfRef.current) return;
    const key = handover ? handover.id : ticket.id;
    isSharingPdfRef.current = true;
    setPdfFeedback(null);
    setPdfNotice(null);
    setSharingPdfKey(key);
    try {
      await triggerFieldFeedback('tap');
      const { reservation, pickup } = buildWarehouseTicketHandoverReceiptStubs(ticket, handover);
      const res = await sharePickupReceiptPdf(reservation, pickup);
      if (res.ok) {
        await triggerFieldFeedback('success');
        if (res.notice) setPdfNotice(res.notice);
      } else if (!res.busy) {
        await triggerFieldFeedback('error');
        setPdfFeedback(res.error || 'Gagal membuat PDF bukti serah terima.');
      }
    } finally {
      setSharingPdfKey(null);
      isSharingPdfRef.current = false;
    }
  };

  const handleShareTripWa = async (
    ticket: WarehousePickupTicket,
    handover: WarehousePickupHandover | null
  ) => {
    setPdfFeedback(null);
    await triggerFieldFeedback('tap');
    const { reservation, pickup } = buildWarehouseTicketHandoverReceiptStubs(ticket, handover);
    const sent = await sharePickupReceiptTextWa(reservation, pickup);
    if (!sent) {
      setPdfFeedback('Tidak dapat membuka WhatsApp atau dialog bagikan di perangkat ini.');
    }
  };

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.muted, { color: colors.textMuted, marginTop: 12 }]}>
          Memuat detail tiket ambil kasir...
        </Text>
      </View>
    );
  }

  if (error || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <Ionicons name="alert-circle-outline" size={44} color={colors.danger} />
        <Text style={[styles.errorTitle, { color: colors.danger }]}>
          {(error as Error)?.message || 'Tiket ambil gudang tidak ditemukan.'}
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
    );
  }

  const statusColor = isPartial
    ? colors.info
    : isPending
      ? colors.warning
      : isCompleted
        ? colors.success
        : colors.textMuted;
  const statusBg = isPartial
    ? colors.infoSoft
    : isPending
      ? colors.warningSoft
      : isCompleted
        ? colors.successSoft
        : colors.surfaceAlt;
  const statusBorder = isPartial
    ? colors.infoBorder
    : isPending
      ? colors.warningBorder
      : isCompleted
        ? colors.successBorder
        : colors.border;
  const statusLabel = isPartial
    ? `DIAMBIL SEBAGIAN${tripCount > 0 ? ` • TRIP ${tripCount}` : ''}`
    : isPending
      ? 'MENUNGGU AMBIL'
      : isCompleted
        ? isConverted
          ? 'DIKONVERSI TTP'
          : 'SELESAI MUAT'
        : 'DIBATALKAN';

  const completedPhotoUri = resolveServerAssetUrl(data.photo_url);
  const sortedHandoversDesc = [...handovers].sort((a, b) => b.trip_number - a.trip_number);

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.container, { backgroundColor: colors.bg }]}
    >
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !isLoading}
            onRefresh={() => {
              void refetch();
            }}
            tintColor={colors.primary}
          />
        }
      >
        {lastTripReceipt ? (
          <View
            style={[
              styles.bannerBox,
              {
                backgroundColor:
                  lastTripReceipt.ticket.status === 'COMPLETED'
                    ? colors.successSoft
                    : colors.infoSoft,
                borderColor:
                  lastTripReceipt.ticket.status === 'COMPLETED'
                    ? colors.successBorder
                    : colors.infoBorder,
                borderWidth: colors.borderWidth,
                flexDirection: 'column',
                alignItems: 'stretch',
                gap: 8,
              },
            ]}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Ionicons
                name={
                  lastTripReceipt.ticket.status === 'COMPLETED'
                    ? 'checkmark-circle'
                    : 'cube-outline'
                }
                size={22}
                color={
                  lastTripReceipt.ticket.status === 'COMPLETED' ? colors.success : colors.info
                }
              />
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    styles.bannerTitle,
                    {
                      color:
                        lastTripReceipt.ticket.status === 'COMPLETED'
                          ? colors.success
                          : colors.info,
                    },
                  ]}
                >
                  {lastTripReceipt.ticket.status === 'COMPLETED'
                    ? 'Seluruh Barang Selesai Dimuat!'
                    : `Trip #${lastTripReceipt.handover?.trip_number ?? tripCount} Tersimpan!`}
                </Text>
                <Text
                  style={[
                    styles.bannerSub,
                    {
                      color:
                        lastTripReceipt.ticket.status === 'COMPLETED'
                          ? colors.success
                          : colors.info,
                    },
                  ]}
                >
                  {lastTripReceipt.ticket.status === 'COMPLETED'
                    ? `Stok fisik ${data.site_name || 'gudang'} telah dipotong penuh.`
                    : 'Stok trip ini sudah dipotong. QR yang sama dapat di-scan lagi untuk sisa barang.'}
                </Text>
              </View>
            </View>
            <View style={styles.photoBtnRow}>
              <FieldButton
                label="Struk PDF"
                variant={lastTripReceipt.ticket.status === 'COMPLETED' ? 'success' : 'primary'}
                compact
                style={{ flex: 1 }}
                loading={
                  sharingPdfKey === (lastTripReceipt.handover?.id ?? lastTripReceipt.ticket.id)
                }
                onPress={() =>
                  void handleShareTripPdf(lastTripReceipt.ticket, lastTripReceipt.handover)
                }
                icon={<Ionicons name="document-text-outline" size={16} color="#ffffff" />}
              />
              <FieldButton
                label="WA Update Sisa"
                variant="outline"
                compact
                style={{ flex: 1 }}
                disabled={Boolean(sharingPdfKey)}
                onPress={() =>
                  void handleShareTripWa(lastTripReceipt.ticket, lastTripReceipt.handover)
                }
                icon={<Ionicons name="logo-whatsapp" size={16} color={colors.success} />}
              />
            </View>
          </View>
        ) : null}

        {pdfNotice ? (
          <View
            style={[
              styles.errorBox,
              {
                backgroundColor: colors.infoSoft,
                borderColor: colors.infoBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="information-circle" size={18} color={colors.info} />
            <Text style={[styles.errorText, { color: colors.info }]}>{pdfNotice}</Text>
          </View>
        ) : null}

        {pdfFeedback ? (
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
            <Ionicons name="alert-circle" size={18} color={colors.danger} />
            <Text style={[styles.errorText, { color: colors.danger }]}>{pdfFeedback}</Text>
          </View>
        ) : null}

        {/* Ticket Header Card */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: isPartial
                ? colors.infoBorder
                : isPending
                  ? colors.warningBorder
                  : colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.headerRow}>
            <Text style={[styles.code, { color: colors.primary }]}>{data.ticket_code}</Text>
            <View style={[styles.statusPill, { backgroundColor: statusBg, borderColor: statusBorder }]}>
              <Text style={[styles.statusText, { color: statusColor }]}>{statusLabel}</Text>
            </View>
          </View>

          <Text style={[styles.customer, { color: colors.text }]}>
            {data.customer_name || 'Pelanggan Umum'}
          </Text>

          <View style={styles.metaGrid}>
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              Nota Kasir: <Text style={{ fontWeight: '800', color: colors.text }}>{data.queue_code || '-'}</Text>
            </Text>
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              Gudang Tujuan:{' '}
              <Text style={{ fontWeight: '800', color: colors.text }}>
                {data.site_name || data.site_code || '-'}
              </Text>
            </Text>
            {data.customer_phone ? (
              <Text style={[styles.muted, { color: colors.textSecondary }]}>
                Telepon: {data.customer_phone}
              </Text>
            ) : null}
            {data.notes ? (
              <Text style={[styles.muted, { color: colors.textSecondary }]}>
                Catatan: {data.notes}
              </Text>
            ) : null}
          </View>
        </View>

        {/* EOD Auto-Convert Banner */}
        {isConverted && data.converted_reservation_code ? (
          <View
            style={[
              styles.mismatchCard,
              {
                backgroundColor: colors.infoSoft,
                borderColor: colors.infoBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Ionicons name="swap-horizontal-outline" size={20} color={colors.info} />
              <Text style={[styles.mismatchTitle, { color: colors.info }]}>
                Sisa Dikonversi ke Titipan (EOD)
              </Text>
            </View>
            <Text style={[styles.mismatchDesc, { color: colors.text }]}>
              Sisa barang yang belum diambil hingga akhir hari telah dikonversi otomatis menjadi
              tiket reservasi{' '}
              <Text style={{ fontWeight: '900' }}>{data.converted_reservation_code}</Text>.
            </Text>
            <FieldButton
              label={`Buka Tiket ${data.converted_reservation_code}`}
              variant="primary"
              compact
              onPress={() => {
                triggerFieldFeedback('tap');
                router.push(`/r/${encodeURIComponent(data.converted_reservation_code!)}` as any);
              }}
              icon={<Ionicons name="open-outline" size={16} color={colors.primaryText} />}
            />
          </View>
        ) : null}

        {/* Site Mismatch Guard */}
        {isSiteMismatch ? (
          <View
            style={[
              styles.mismatchCard,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warningBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Ionicons name="warning" size={20} color={colors.warning} />
              <Text style={[styles.mismatchTitle, { color: colors.warning }]}>
                Lokasi Gudang Berbeda
              </Text>
            </View>
            <Text style={[styles.mismatchDesc, { color: colors.text }]}>
              Tiket ini khusus untuk{' '}
              <Text style={{ fontWeight: '800' }}>{data.site_name || data.site_code}</Text>,
              sedangkan lokasi aktif Anda saat ini{' '}
              <Text style={{ fontWeight: '800' }}>{activeSite?.name}</Text>.
            </Text>
            <FieldButton
              label={`Pindah Lokasi ke ${data.site_name || data.site_code}`}
              variant="primary"
              compact
              onPress={() => {
                triggerFieldFeedback('tap');
                selectActiveSite(data.site_id);
                setFormError(null);
              }}
              icon={<Ionicons name="swap-horizontal" size={16} color={colors.primaryText} />}
            />
          </View>
        ) : null}

        {/* Items Progress List */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            Progres Barang ({itemProgress.length} item)
          </Text>

          {itemProgress.map(({ item: it, ordered, picked, remaining, ratio }, idx) => {
            const doneItem = remaining <= 0;
            return (
              <View
                key={`${it.order_item_id || it.variant_id}-${idx}`}
                style={[
                  styles.itemProgressCard,
                  {
                    backgroundColor: colors.surfaceAlt,
                    borderColor: doneItem ? colors.successBorder : colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <View style={styles.itemRowTop}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.itemName, { color: colors.text }]}>
                      {it.product_name || 'Produk'} — {it.variant_name || '-'}
                    </Text>
                    {it.sku ? (
                      <Text style={[styles.itemMeta, { color: colors.textMuted }]}>SKU: {it.sku}</Text>
                    ) : null}
                    {it.notes ? (
                      <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>
                        Catatan: {it.notes}
                      </Text>
                    ) : null}
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 2 }}>
                    <Text style={[styles.itemQty, { color: doneItem ? colors.success : colors.primary }]}>
                      {formatQty(picked)} / {formatQty(ordered)} {it.unit_name}
                    </Text>
                    <Text
                      style={[
                        styles.itemMeta,
                        { color: doneItem ? colors.success : colors.warning, fontWeight: '800' },
                      ]}
                    >
                      {doneItem ? 'Selesai' : `Sisa ${formatQty(remaining)} ${it.unit_name}`}
                    </Text>
                    {it.conversion_factor !== 1 ? (
                      <Text style={[styles.itemMeta, { color: colors.textMuted }]}>
                        ({formatQty(it.qty_base)} {it.base_unit || 'Pcs'})
                      </Text>
                    ) : null}
                  </View>
                </View>

                <View style={[styles.progressTrack, { backgroundColor: colors.border }]}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        width: `${Math.round(ratio * 100)}%`,
                        backgroundColor: doneItem ? colors.success : colors.info,
                      },
                    ]}
                  />
                </View>
              </View>
            );
          })}
        </View>

        {/* Handover Form (for PENDING_PICKUP / PARTIAL_PICKUP) */}
        {isActionable && canCompletePermission ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surface,
                borderColor: colors.primaryBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={styles.headerRow}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>
                {isPartial ? `Muat Trip #${tripCount + 1}` : 'Konfirmasi Muat & Pengeluaran'}
              </Text>
            </View>

            <View style={styles.photoBtnRow}>
              <FieldButton
                label="Ambil Semua Sisa"
                variant={isAllRemainingSelected ? 'primary' : 'outline'}
                compact
                style={{ flex: 1 }}
                disabled={submitting}
                onPress={handleFillAllRemaining}
                icon={
                  <Ionicons
                    name="checkmark-done-outline"
                    size={16}
                    color={isAllRemainingSelected ? colors.primaryText : colors.text}
                  />
                }
              />
              <FieldButton
                label="Reset 0"
                variant="outline"
                compact
                style={{ flex: 0.7 }}
                disabled={submitting}
                onPress={handleResetZero}
                icon={<Ionicons name="refresh-outline" size={16} color={colors.text} />}
              />
            </View>

            {remainingProgressItems.map(({ item: it, remaining }) => {
              const currentVal = Math.min(
                remaining,
                Math.max(0, roundQty(parseDecimal(handoverQtyMap[it.order_item_id], 0)))
              );
              const afterTrip = Math.max(0, roundQty(remaining - currentVal));
              return (
                <View
                  key={`input-${it.order_item_id}`}
                  style={[
                    styles.itemInputCard,
                    {
                      backgroundColor: colors.surfaceAlt,
                      borderColor: currentVal > 0 ? colors.primaryBorder : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={styles.itemRowTop}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.itemName, { color: colors.text }]}>
                        {it.product_name || 'Produk'} — {it.variant_name || '-'}
                      </Text>
                      <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>
                        Sisa saat ini: {formatQty(remaining)} {it.unit_name}
                        {currentVal > 0
                          ? ` • Sisa nanti: ${formatQty(afterTrip)} ${it.unit_name}`
                          : ''}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => {
                        triggerFieldFeedback('tap');
                        setHandoverQtyMap((prev) => ({
                          ...prev,
                          [it.order_item_id]: remaining,
                        }));
                      }}
                      style={[
                        styles.quickMaxChip,
                        {
                          backgroundColor: colors.primarySoft,
                          borderColor: colors.primaryBorder,
                        },
                      ]}
                    >
                      <Text style={[styles.quickMaxText, { color: colors.primary }]}>
                        Semua ({formatQty(remaining)})
                      </Text>
                    </Pressable>
                  </View>

                  <QuantityStepper
                    unitLabel={it.unit_name}
                    value={currentVal}
                    onChange={(nextVal) => {
                      setHandoverQtyMap((prev) => ({
                        ...prev,
                        [it.order_item_id]: Math.min(remaining, Math.max(0, roundQty(nextVal))),
                      }));
                      setFormError(null);
                    }}
                    min={0}
                    max={remaining}
                  />
                </View>
              );
            })}

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
              Nama Pengambil / Supir (Opsional)
            </Text>
            <TextInput
              value={receiverName}
              onChangeText={setReceiverName}
              placeholder="Contoh: Pak Budi / Ambil Sendiri"
              placeholderTextColor={colors.textMuted}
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

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
              Catatan Muat (Opsional)
            </Text>
            <TextInput
              value={pickupNotes}
              onChangeText={setPickupNotes}
              placeholder="Contoh: Muat ke pickup L300 kondisi utuh"
              placeholderTextColor={colors.textMuted}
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

            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
              Foto Bukti Muatan (Opsional)
            </Text>
            {podPhoto ? (
              <View
                style={[
                  styles.podPreviewCard,
                  { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                ]}
              >
                <Pressable onPress={() => setPreviewPhotoUri(podPhoto.uri)}>
                  <Image source={{ uri: podPhoto.uri }} style={styles.podThumb} />
                </Pressable>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.itemName, { color: colors.text }]}>Foto Muatan Siap</Text>
                  <Text style={[styles.itemMeta, { color: colors.textMuted }]}>
                    {podPhoto.width}×{podPhoto.height} • {formatBytesCompact(podPhoto.sizeBytes)}
                  </Text>
                </View>
                <Pressable
                  onPress={() => {
                    setPodPhoto(null);
                    setUploadedPhotoUrl(null);
                  }}
                  hitSlop={8}
                >
                  <Ionicons name="trash-outline" size={20} color={colors.danger} />
                </Pressable>
              </View>
            ) : (
              <View style={styles.photoBtnRow}>
                <FieldButton
                  label="Ambil Foto"
                  variant="secondary"
                  compact
                  style={{ flex: 1 }}
                  disabled={pickingPhoto || submitting}
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setCameraModalOpen(true);
                  }}
                  icon={<Ionicons name="camera-outline" size={18} color={colors.text} />}
                />
                <FieldButton
                  label="Galeri"
                  variant="outline"
                  compact
                  style={{ flex: 1 }}
                  loading={pickingPhoto}
                  disabled={pickingPhoto || submitting}
                  onPress={handlePickPodGallery}
                  icon={<Ionicons name="images-outline" size={18} color={colors.text} />}
                />
              </View>
            )}

            {formError ? (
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
                <Ionicons name="alert-circle" size={18} color={colors.danger} />
                <Text style={[styles.errorText, { color: colors.danger }]}>{formError}</Text>
              </View>
            ) : null}

            <FieldButton
              label={
                submitStage ||
                (selectedPayloadItems.length === 0
                  ? 'Pilih Qty Minimal 1 Item'
                  : isAllRemainingSelected
                    ? `Serahkan Semua Sisa (${selectedPayloadItems.length} item)`
                    : `Simpan Trip #${tripCount + 1} (${selectedPayloadItems.length} item)`)
              }
              variant={isAllRemainingSelected ? 'success' : 'primary'}
              loading={submitting}
              disabled={submitting || isSiteMismatch || selectedPayloadItems.length === 0}
              onPress={() => void handleConfirmHandover()}
              icon={
                <Ionicons
                  name={isAllRemainingSelected ? 'checkmark-done' : 'cube-outline'}
                  size={20}
                  color="#ffffff"
                />
              }
            />
          </View>
        ) : null}

        {/* Trip History Card */}
        {sortedHandoversDesc.length > 0 ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              Riwayat Trip Pengambilan ({sortedHandoversDesc.length})
            </Text>

            {sortedHandoversDesc.map((ho) => {
              const hoPhotoUri = resolveServerAssetUrl(ho.photo_url);
              return (
                <View
                  key={ho.id}
                  style={[
                    styles.tripCard,
                    {
                      backgroundColor: colors.surfaceAlt,
                      borderColor: colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={styles.headerRow}>
                    <Text style={[styles.itemName, { color: colors.primary }]}>
                      Trip #{ho.trip_number}
                    </Text>
                    <Text style={[styles.itemMeta, { color: colors.textMuted }]}>
                      {new Date(ho.handed_at).toLocaleString('id-ID')}
                    </Text>
                  </View>

                  <Text style={[styles.muted, { color: colors.textSecondary }]}>
                    Petugas: {ho.handed_by_name || '-'}
                    {ho.receiver_name ? ` • Pengambil: ${ho.receiver_name}` : ''}
                  </Text>

                  {(ho.items || []).map((hi) => (
                    <Text key={hi.id} style={[styles.itemMeta, { color: colors.text }]}>
                      • {hi.product_name || 'Produk'} ({hi.variant_name || '-'}):{' '}
                      <Text style={{ fontWeight: '800' }}>
                        {formatQty(hi.qty_unit)} {hi.unit_name}
                      </Text>
                      {hi.qty_remaining_after !== undefined && hi.qty_remaining_after !== null
                        ? ` (sisa: ${formatQty(hi.qty_remaining_after)} ${hi.unit_name})`
                        : ''}
                    </Text>
                  ))}

                  {ho.notes ? (
                    <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>
                      Catatan: {ho.notes}
                    </Text>
                  ) : null}

                  {hoPhotoUri ? (
                    <Pressable onPress={() => setPreviewPhotoUri(hoPhotoUri)}>
                      <Image source={{ uri: hoPhotoUri }} style={styles.tripPhoto} />
                    </Pressable>
                  ) : null}

                  <View style={styles.photoBtnRow}>
                    <FieldButton
                      label="Struk PDF"
                      variant="secondary"
                      compact
                      style={{ flex: 1 }}
                      loading={sharingPdfKey === ho.id}
                      onPress={() => void handleShareTripPdf(data, ho)}
                      icon={
                        <Ionicons name="document-text-outline" size={16} color={colors.text} />
                      }
                    />
                    <FieldButton
                      label="Kirim WA"
                      variant="outline"
                      compact
                      style={{ flex: 1 }}
                      disabled={Boolean(sharingPdfKey)}
                      onPress={() => void handleShareTripWa(data, ho)}
                      icon={<Ionicons name="logo-whatsapp" size={16} color={colors.success} />}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        ) : isCompleted && !isConverted ? (
          /* Fallback bukti selesai untuk tiket COMPLETED legacy sebelum tabel handover */
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.successBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.success }]}>
              Bukti Pengeluaran Selesai Muat
            </Text>
            <Text style={[styles.muted, { color: colors.text }]}>
              Waktu Selesai:{' '}
              {data.picked_up_at ? new Date(data.picked_up_at).toLocaleString('id-ID') : '-'}
            </Text>
            <Text style={[styles.muted, { color: colors.text }]}>
              Diserahkan Oleh: {data.handed_by_name || '-'}
            </Text>
            {data.receiver_name ? (
              <Text style={[styles.muted, { color: colors.text }]}>
                Nama Pengambil: {data.receiver_name}
              </Text>
            ) : null}
            {completedPhotoUri ? (
              <Pressable
                onPress={() => setPreviewPhotoUri(completedPhotoUri)}
                style={{ marginTop: 6 }}
              >
                <Image source={{ uri: completedPhotoUri }} style={styles.completedPhoto} />
              </Pressable>
            ) : null}
            <View style={styles.photoBtnRow}>
              <FieldButton
                label="Struk PDF"
                variant="success"
                compact
                style={{ flex: 1 }}
                loading={sharingPdfKey === data.id}
                onPress={() => void handleShareTripPdf(data, null)}
                icon={<Ionicons name="document-text-outline" size={16} color="#ffffff" />}
              />
              <FieldButton
                label="Kirim WA"
                variant="outline"
                compact
                style={{ flex: 1 }}
                disabled={Boolean(sharingPdfKey)}
                onPress={() => void handleShareTripWa(data, null)}
                icon={<Ionicons name="logo-whatsapp" size={16} color={colors.success} />}
              />
            </View>
          </View>
        ) : null}
      </ScrollView>

      <PodCameraModal
        visible={cameraModalOpen}
        onClose={() => setCameraModalOpen(false)}
        onCaptured={(photo) => {
          setPodPhoto(photo);
          setUploadedPhotoUrl(null);
          setCameraModalOpen(false);
        }}
      />

      <Modal
        visible={Boolean(previewPhotoUri)}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewPhotoUri(null)}
      >
        <View style={styles.previewBackdrop}>
          <Pressable style={styles.previewClose} onPress={() => setPreviewPhotoUri(null)}>
            <Ionicons name="close" size={26} color="#ffffff" />
          </Pressable>
          {previewPhotoUri ? (
            <Image
              source={{ uri: previewPhotoUri }}
              style={styles.previewFullImage}
              resizeMode="contain"
            />
          ) : null}
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, gap: 12, paddingBottom: 32 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  errorTitle: { fontSize: 16, fontWeight: '800', textAlign: 'center' },
  bannerBox: {
    borderRadius: RADII.xl,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  bannerTitle: { fontSize: 15, fontWeight: '900' },
  bannerSub: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  card: { borderRadius: RADII.xl, padding: 14, gap: 10 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  code: { fontSize: 18, fontWeight: '900' },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  statusText: { fontSize: 11, fontWeight: '800' },
  customer: { fontSize: 18, fontWeight: '800' },
  metaGrid: { gap: 4 },
  muted: { fontSize: 13, fontWeight: '600' },
  mismatchCard: { borderRadius: RADII.xl, padding: 14, gap: 10 },
  mismatchTitle: { fontSize: 14, fontWeight: '900' },
  mismatchDesc: { fontSize: 13, lineHeight: 19 },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  itemRow: {
    borderRadius: RADII.lg,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  itemProgressCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 8,
  },
  itemInputCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 8,
  },
  itemRowTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  progressTrack: {
    height: 6,
    borderRadius: RADII.pill,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: RADII.pill,
  },
  quickMaxChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  quickMaxText: { fontSize: 11, fontWeight: '800' },
  tripCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 6,
  },
  tripPhoto: { width: '100%', height: 150, borderRadius: RADII.md, marginTop: 4 },
  itemName: { fontSize: 14, fontWeight: '800' },
  itemMeta: { fontSize: 12, fontWeight: '600' },
  itemQty: { fontSize: 15, fontWeight: '900' },
  fieldLabel: { fontSize: 12, fontWeight: '800', marginTop: 2 },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    fontSize: 14,
    fontWeight: '600',
  },
  photoBtnRow: { flexDirection: 'row', gap: 8 },
  podPreviewCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: RADII.lg,
    borderWidth: 1,
  },
  podThumb: { width: 52, height: 52, borderRadius: RADII.md },
  completedPhoto: { width: '100%', height: 180, borderRadius: RADII.lg },
  errorBox: {
    borderRadius: RADII.lg,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  errorText: { flex: 1, fontSize: 12, fontWeight: '700' },
  previewBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.9)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  previewClose: {
    position: 'absolute',
    top: 48,
    right: 20,
    zIndex: 10,
    padding: 8,
  },
  previewFullImage: { width: '100%', height: '80%' },
});

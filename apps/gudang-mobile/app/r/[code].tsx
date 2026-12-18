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
import { useAppTheme } from '../../src/context/ThemeContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { isNetworkOfflineError, mobileApi, resolveServerAssetUrl } from '../../src/services/apiClient';
import { formatQty, parseDecimal } from '../../src/utils/decimal';
import {
  getReservationItemFreeBalanceBase,
  getReservationItemLockedCouponBase,
} from '../../src/utils/reservationCoupon';
import { generateIdempotencyKey } from '../../src/utils/idempotency';
import {
  sharePickupReceiptPdf,
  sharePickupReceiptTextWa,
} from '../../src/utils/pickupReceiptPdf';
import {
  formatBytesCompact,
  pickAndCompressPodPhotoFromGallery,
  type CompressedPodPhoto,
} from '../../src/utils/podImageCompressor';
import { buildReservationCustomerMessage, openWhatsApp } from '../../src/utils/whatsapp';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { QuantityStepper } from '../../src/components/ui/QuantityStepper';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { PodCameraModal } from '../../src/components/operations/PodCameraModal';
import {
  SignaturePadModal,
  type CapturedSignatureResult,
} from '../../src/components/operations/SignaturePadModal';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type { ReservationPickupRecord } from '../../src/types';

/**
 * Layar Detail Tiket Titip Barang, Checklist Muat Parsial/Penuh (C2) & Share PDF WhatsApp (C3).
 * Sekaligus target Deep Link QR `udsahabat://r/:code` (`bangunjaya://r/:code`).
 */
export default function ReservationDetailAndPickupScreen() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const router = useRouter();
  const { can } = useAuth();
  const { colors } = useAppTheme();
  const { isOffline, enqueueReservationPickup } = useOfflineSync();
  const queryClient = useQueryClient();

  useWarehouseKeepAwake('reservation-detail-screen', true);

  const reservationCode = typeof code === 'string' ? code : '';

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['reservation-code', reservationCode],
    queryFn: () => mobileApi.getReservationByCode(reservationCode),
    enabled: Boolean(reservationCode),
  });

  // State checklist muat (itemId -> qty_picked_up_base)
  const [selectedItems, setSelectedItems] = useState<Record<string, boolean>>({});
  const [pickupQtyMap, setPickupQtyMap] = useState<Record<string, number>>({});
  const [receiverName, setReceiverName] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [pickupNotes, setPickupNotes] = useState('');
  // Issue #17: Foto Bukti Muatan & Tanda Tangan Digital (keduanya OPSIONAL)
  const [podPhoto, setPodPhoto] = useState<CompressedPodPhoto | null>(null);
  const [uploadedPhotoUrl, setUploadedPhotoUrl] = useState<string | null>(null);
  const [pickingPhoto, setPickingPhoto] = useState(false);
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [podSignature, setPodSignature] = useState<CapturedSignatureResult | null>(null);
  const [uploadedSignatureUrl, setUploadedSignatureUrl] = useState<string | null>(null);
  const [signatureModalOpen, setSignatureModalOpen] = useState(false);
  const [previewMedia, setPreviewMedia] = useState<{ title: string; uri: string } | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitStage, setSubmitStage] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [latestCompletedPickup, setLatestCompletedPickup] =
    useState<ReservationPickupRecord | null>(null);
  const [sharingPdfId, setSharingPdfId] = useState<string | null>(null);
  const [pdfFeedback, setPdfFeedback] = useState<string | null>(null);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);
  const isSharingPdfRef = useRef(false);

  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey('pickup'));
  const lastFingerprintRef = useRef<string>('');

  const items = useMemo(() => (Array.isArray(data?.items) ? data.items : []), [data?.items]);
  const pickups = useMemo(
    () => (Array.isArray(data?.pickups) ? data.pickups : []),
    [data?.pickups]
  );

  const pickableItems = useMemo(
    () => items.filter((it) => getReservationItemFreeBalanceBase(it) > 0),
    [items]
  );

  const lockedCouponItems = useMemo(
    () => items.filter((it) => getReservationItemLockedCouponBase(it) > 0),
    [items]
  );

  const totalActiveCouponQty = useMemo(
    () =>
      items.reduce(
        (acc, it) => acc + getReservationItemLockedCouponBase(it),
        0
      ),
    [items]
  );

  // Inisialisasi default nilai checklist ketika data pertama kali dimuat atau berubah
  useEffect(() => {
    if (!data) return;
    setSelectedItems((prev) => {
      const next: Record<string, boolean> = {};
      for (const it of pickableItems) {
        next[it.id] = prev[it.id] ?? false;
      }
      return next;
    });
    setPickupQtyMap((prev) => {
      const next: Record<string, number> = {};
      for (const it of pickableItems) {
        const freeRem = getReservationItemFreeBalanceBase(it);
        const existing = prev[it.id];
        next[it.id] =
          existing !== undefined && existing > 0 ? Math.min(existing, freeRem) : freeRem;
      }
      return next;
    });
  }, [data, pickableItems]);

  const handleSelectAllRemaining = () => {
    triggerFieldFeedback('tap');
    const nextSel: Record<string, boolean> = {};
    const nextQty: Record<string, number> = {};
    for (const it of pickableItems) {
      nextSel[it.id] = true;
      nextQty[it.id] = getReservationItemFreeBalanceBase(it);
    }
    setSelectedItems(nextSel);
    setPickupQtyMap(nextQty);
    setFormError(null);
  };

  const selectedPickupPayloadItems = useMemo(() => {
    return pickableItems
      .filter((it) => selectedItems[it.id])
      .map((it) => ({
        item_id: it.id,
        qty_picked_up_base: parseDecimal(pickupQtyMap[it.id], 0),
      }))
      .filter((it) => it.qty_picked_up_base > 0);
  }, [pickableItems, selectedItems, pickupQtyMap]);

  const handleOpenPodCamera = () => {
    if (pickingPhoto || submitting) return;
    setFormError(null);
    triggerFieldFeedback('tap');
    setCameraModalOpen(true);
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

  const handleSubmitPickup = async () => {
    if (!data) return;
    setFormError(null);
    setPdfFeedback(null);

    if (selectedPickupPayloadItems.length === 0) {
      setFormError('Centang minimal 1 barang yang akan dimuat dengan jumlah > 0.');
      await triggerFieldFeedback('warning');
      return;
    }

    const cleanReceiver = receiverName.trim();
    if (!cleanReceiver) {
      setFormError('Nama penerima / supir wajib diisi.');
      await triggerFieldFeedback('warning');
      return;
    }

    setSubmitting(true);
    try {
      const basePayload = {
        receiver_name: cleanReceiver,
        vehicle_plate: vehiclePlate.trim().toUpperCase() || undefined,
        notes: pickupNotes.trim() || undefined,
        items: selectedPickupPayloadItems,
      };

      const fingerprint = JSON.stringify({ reservationId: data.id, ...basePayload });
      if (lastFingerprintRef.current && lastFingerprintRef.current !== fingerprint) {
        idempotencyKeyRef.current = generateIdempotencyKey('pickup');
      }
      lastFingerprintRef.current = fingerprint;

      const queuePickupOffline = async () => {
        const queued = await enqueueReservationPickup({
          reservationId: data.id,
          reservationCode: data.reservation_code,
          payload: {
            ...basePayload,
            photo_url: uploadedPhotoUrl ?? undefined,
            signature_url: uploadedSignatureUrl ?? undefined,
          },
          idempotencyKey: idempotencyKeyRef.current,
          entityLabel: `${data.reservation_code} — ${data.customer_name}`,
          summaryText: `Pickup ${selectedPickupPayloadItems.length} item oleh ${cleanReceiver}`,
          pendingMedia: {
            photo: podPhoto
              ? {
                  purpose: 'PICKUP_PHOTO',
                  uri: podPhoto.uri,
                  fileName: podPhoto.fileName,
                  mimeType: podPhoto.mimeType,
                  base64: podPhoto.base64,
                  uploadedUrl: uploadedPhotoUrl,
                }
              : null,
            signature: podSignature
              ? {
                  purpose: 'PICKUP_SIGNATURE',
                  uri: podSignature.uri,
                  fileName: podSignature.fileName,
                  mimeType: podSignature.mimeType,
                  uploadedUrl: uploadedSignatureUrl,
                }
              : null,
          },
        });
        await triggerFieldFeedback('success');
        idempotencyKeyRef.current = generateIdempotencyKey('pickup');
        lastFingerprintRef.current = '';
        setSelectedItems({});
        setReceiverName('');
        setVehiclePlate('');
        setPickupNotes('');
        setPodPhoto(null);
        setUploadedPhotoUrl(null);
        setPodSignature(null);
        setUploadedSignatureUrl(null);
        setPdfNotice(
          `Serah terima disimpan ke antrean offline (#${queued.seq}). Foto/tanda tangan & pickup akan dikirim otomatis saat sinyal kembali.`
        );
      };

      if (isOffline) {
        await queuePickupOffline();
        return;
      }

      let resolvedPhotoUrl = uploadedPhotoUrl;
      let resolvedSignatureUrl = uploadedSignatureUrl;

      // Upload foto bukti muatan hanya jika pengguna memilih untuk melampirkannya (opsional)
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

      // Upload tanda tangan digital hanya jika pengguna memilih untuk melampirkannya (opsional)
      if (podSignature && !resolvedSignatureUrl) {
        setSubmitStage('Mengunggah tanda tangan penerima...');
        const uploaded = await mobileApi.uploadPodMedia({
          uri: podSignature.uri,
          fileName: podSignature.fileName,
          mimeType: podSignature.mimeType,
          purpose: 'PICKUP_SIGNATURE',
        });
        resolvedSignatureUrl = uploaded.url;
        setUploadedSignatureUrl(uploaded.url);
      }

      setSubmitStage('Menyimpan serah terima...');
      const payload = {
        ...basePayload,
        photo_url: resolvedPhotoUrl ?? undefined,
        signature_url: resolvedSignatureUrl ?? undefined,
      };

      const updated = await mobileApi.pickupReservation(
        data.id,
        payload,
        idempotencyKeyRef.current
      );
      await triggerFieldFeedback('success');

      // Rotasi key untuk pickup berikutnya
      idempotencyKeyRef.current = generateIdempotencyKey('pickup');
      lastFingerprintRef.current = '';

      // Reset form checklist & lampiran POD opsional
      setSelectedItems({});
      setReceiverName('');
      setVehiclePlate('');
      setPickupNotes('');
      setPodPhoto(null);
      setUploadedPhotoUrl(null);
      setPodSignature(null);
      setUploadedSignatureUrl(null);
      const newestPickup = Array.isArray(updated?.pickups) ? updated.pickups[0] || null : null;
      setLatestCompletedPickup(newestPickup);

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['reservation-code', reservationCode] }),
        queryClient.invalidateQueries({ queryKey: ['reservations-list'] }),
        queryClient.invalidateQueries({ queryKey: ['reservation-alerts'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
      ]);
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        try {
          const queued = await enqueueReservationPickup({
            reservationId: data.id,
            reservationCode: data.reservation_code,
            payload: {
              receiver_name: cleanReceiver,
              vehicle_plate: vehiclePlate.trim().toUpperCase() || undefined,
              notes: pickupNotes.trim() || undefined,
              photo_url: uploadedPhotoUrl ?? undefined,
              signature_url: uploadedSignatureUrl ?? undefined,
              items: selectedPickupPayloadItems,
            },
            idempotencyKey: idempotencyKeyRef.current,
            entityLabel: `${data.reservation_code} — ${data.customer_name}`,
            summaryText: `Pickup ${selectedPickupPayloadItems.length} item oleh ${cleanReceiver}`,
            pendingMedia: {
              photo: podPhoto
                ? {
                    purpose: 'PICKUP_PHOTO',
                    uri: podPhoto.uri,
                    fileName: podPhoto.fileName,
                    mimeType: podPhoto.mimeType,
                    base64: podPhoto.base64,
                    uploadedUrl: uploadedPhotoUrl,
                  }
                : null,
              signature: podSignature
                ? {
                    purpose: 'PICKUP_SIGNATURE',
                    uri: podSignature.uri,
                    fileName: podSignature.fileName,
                    mimeType: podSignature.mimeType,
                    uploadedUrl: uploadedSignatureUrl,
                  }
                : null,
            },
          });
          await triggerFieldFeedback('success');
          idempotencyKeyRef.current = generateIdempotencyKey('pickup');
          lastFingerprintRef.current = '';
          setSelectedItems({});
          setReceiverName('');
          setVehiclePlate('');
          setPickupNotes('');
          setPodPhoto(null);
          setUploadedPhotoUrl(null);
          setPodSignature(null);
          setUploadedSignatureUrl(null);
          setPdfNotice(
            `Sinyal terputus — serah terima disimpan ke antrean offline (#${queued.seq}) dan akan otomatis tersinkron.`
          );
          return;
        } catch {
          // fallback ke tampilkan error normal
        }
      }
      await triggerFieldFeedback('error');
      setFormError(err?.message || 'Gagal memproses serah terima. Anda bisa mencoba kirim ulang.');
    } finally {
      setSubmitting(false);
      setSubmitStage(null);
    }
  };

  const handleSharePdf = async (pickup: ReservationPickupRecord) => {
    if (!data || isSharingPdfRef.current) return;
    isSharingPdfRef.current = true;
    setPdfFeedback(null);
    setPdfNotice(null);
    setSharingPdfId(pickup.id);

    try {
      await triggerFieldFeedback('tap');
      const res = await sharePickupReceiptPdf(data, pickup);

      if (res.ok) {
        await triggerFieldFeedback('success');
        if (res.notice) {
          setPdfNotice(res.notice);
        }
      } else if (!res.busy) {
        await triggerFieldFeedback('error');
        setPdfFeedback(res.error || 'Gagal membuat PDF bukti serah terima.');
      }
    } finally {
      setSharingPdfId(null);
      isSharingPdfRef.current = false;
    }
  };

  const handleShareTextWa = async (pickup: ReservationPickupRecord) => {
    if (!data) return;
    setPdfFeedback(null);
    await triggerFieldFeedback('tap');
    const sent = await sharePickupReceiptTextWa(data, pickup);
    if (!sent) {
      await triggerFieldFeedback('warning');
      setPdfFeedback('Tidak dapat membuka WhatsApp atau menu bagikan di perangkat ini.');
    }
  };

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.muted, { color: colors.textMuted, marginTop: 12 }]}>
          Memuat tiket titipan...
        </Text>
      </View>
    );
  }

  if (error || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <Ionicons name="alert-circle-outline" size={44} color={colors.danger} />
        <Text style={[styles.errorTitle, { color: colors.danger }]}>
          {(error as Error)?.message || 'Tiket reservasi tidak ditemukan.'}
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

  const canPickup =
    can('reservations:pickup') &&
    (data.status === 'PENDING' || data.status === 'PARTIAL') &&
    pickableItems.length > 0;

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
        {/* 1. Success Banner + 1-Tap Share PDF to WhatsApp immediately after pickup */}
        {latestCompletedPickup ? (
          <View
            style={[
              styles.successBanner,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.successBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={styles.successHeader}>
              <Ionicons name="checkmark-circle" size={24} color={colors.success} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.successTitle, { color: colors.success }]}>
                  Serah Terima Barang Berhasil!
                </Text>
                <Text style={[styles.successSub, { color: colors.success }]}>
                  Diterima oleh {latestCompletedPickup.receiver_name}
                  {latestCompletedPickup.vehicle_plate
                    ? ` (${latestCompletedPickup.vehicle_plate})`
                    : ''}
                </Text>
              </View>
            </View>
            <View style={styles.shareActionsRow}>
              <FieldButton
                label="Bukti PDF"
                variant="success"
                style={{ flex: 1 }}
                loading={sharingPdfId === latestCompletedPickup.id}
                disabled={sharingPdfId !== null && sharingPdfId !== latestCompletedPickup.id}
                onPress={() => handleSharePdf(latestCompletedPickup)}
                icon={<Ionicons name="document-text-outline" size={20} color="#ffffff" />}
              />
              <FieldButton
                label="Kirim Teks WA"
                variant="outline"
                style={{ flex: 1 }}
                disabled={sharingPdfId !== null}
                onPress={() => handleShareTextWa(latestCompletedPickup)}
                icon={<Ionicons name="logo-whatsapp" size={18} color={colors.success} />}
              />
            </View>
          </View>
        ) : null}

        {pdfNotice ? (
          <View
            style={[
              styles.errorBox,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.successBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="checkmark-circle" size={18} color={colors.success} />
            <Text style={[styles.errorText, { color: colors.success }]}>{pdfNotice}</Text>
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

        {/* 2. Ticket Header & Customer Info */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: data.is_overdue ? colors.dangerBorder : colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.headerRow}>
            <Text style={[styles.code, { color: colors.primary }]}>{data.reservation_code}</Text>
            <View
              style={[
                styles.statusPill,
                {
                  backgroundColor: data.is_overdue
                    ? colors.dangerSoft
                    : data.status === 'COMPLETED'
                      ? colors.successSoft
                      : colors.primarySoft,
                  borderColor: data.is_overdue
                    ? colors.dangerBorder
                    : data.status === 'COMPLETED'
                      ? colors.successBorder
                      : colors.primaryBorder,
                },
              ]}
            >
              <Text
                style={[
                  styles.statusText,
                  {
                    color: data.is_overdue
                      ? colors.danger
                      : data.status === 'COMPLETED'
                        ? colors.success
                        : colors.primary,
                  },
                ]}
              >
                {data.is_overdue ? `OVERDUE ${data.days_overdue}H` : data.status}
              </Text>
            </View>
          </View>

          <Text style={[styles.customer, { color: colors.text }]}>{data.customer_name}</Text>
          <Text style={[styles.muted, { color: colors.textSecondary }]}>
            Batas Ambil: {new Date(data.pickup_deadline).toLocaleDateString('id-ID')}
            {data.invoice_no ? ` • Nota: ${data.invoice_no}` : ''}
          </Text>
          {data.customer_address ? (
            <Text style={[styles.muted, { color: colors.textMuted }]}>
              Alamat: {data.customer_address}
            </Text>
          ) : null}
          {data.notes ? (
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              Catatan Tiket: {data.notes}
            </Text>
          ) : null}

          {data.customer_phone ? (
            <FieldButton
              label={`Chat WA Pelanggan (${data.customer_phone})`}
              variant="outline"
              compact
              onPress={() =>
                openWhatsApp(
                  data.customer_phone,
                  buildReservationCustomerMessage({
                    customerName: data.customer_name,
                    reservationCode: data.reservation_code,
                  })
                )
              }
              icon={<Ionicons name="logo-whatsapp" size={18} color={colors.success} />}
            />
          ) : null}
        </View>

        {/* 3. Guard Kupon KPT-... Aktif & Checklist Muat Parsial / Penuh (C2) */}
        {(data.active_coupons_count ?? 0) > 0 || lockedCouponItems.length > 0 ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warningBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Ionicons name="lock-closed" size={20} color={colors.warning} />
              <Text style={[styles.sectionTitle, { color: colors.warning, flex: 1 }]}>
                Sebagian Saldo Dikunci Kupon KPT-... Aktif
              </Text>
            </View>
            <Text style={[styles.muted, { color: colors.text }]}>
              Terdapat {data.active_coupons_count ?? lockedCouponItems.length} kupon aktif (total{' '}
              {formatQty(data.total_active_coupons_base ?? totalActiveCouponQty)} unit dasar). Jalur
              serah-terima darurat di halaman ini hanya boleh memakai sisa saldo bebas yang belum
              dikunci kupon.
            </Text>
            <FieldButton
              label="Buka Antrean Kupon KPT-..."
              variant="primary"
              compact
              onPress={() =>
                router.push({
                  pathname: '/(tabs)/reservations',
                  params: { mode: 'coupons', search: data.reservation_code },
                } as any)
              }
              icon={<Ionicons name="qr-code-outline" size={18} color={colors.primaryText} />}
            />
          </View>
        ) : null}

        {canPickup ? (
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
            <View style={styles.sectionHeaderRow}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>
                Checklist Muat Darurat — Saldo Bebas ({pickableItems.length} item)
              </Text>
            </View>

            <FieldButton
              label="Pilih & Muat Semua Saldo Bebas"
              variant="secondary"
              compact
              onPress={handleSelectAllRemaining}
              icon={<Ionicons name="checkbox-outline" size={18} color={colors.text} />}
            />

            {pickableItems.map((item) => {
              const checked = Boolean(selectedItems[item.id]);
              const remBase = parseDecimal(item.remaining_base, 0);
              const lockedBase = getReservationItemLockedCouponBase(item);
              const freeRem = getReservationItemFreeBalanceBase(item);
              const baseName = item.base_unit_name || item.unit_name;

              return (
                <View
                  key={item.id}
                  style={[
                    styles.checkCard,
                    {
                      backgroundColor: checked ? colors.primarySoft : colors.surfaceAlt,
                      borderColor: checked ? colors.primaryBorder : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <Pressable
                    onPress={() => {
                      triggerFieldFeedback('tap');
                      setSelectedItems((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
                    }}
                    style={styles.checkHeader}
                  >
                    <Ionicons
                      name={checked ? 'checkbox' : 'square-outline'}
                      size={26}
                      color={checked ? colors.primary : colors.textMuted}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.itemName, { color: colors.text }]}>
                        {item.product_name} — {item.variant_name}
                      </Text>
                      <Text style={[styles.muted, { color: colors.textSecondary }]}>
                        Saldo Bebas: {formatQty(freeRem)} {baseName}
                        {lockedBase > 0 ? ` • Terkunci KPT: ${formatQty(lockedBase)}` : ''} (Sisa:{' '}
                        {formatQty(remBase)})
                      </Text>
                    </View>
                  </Pressable>

                  {checked ? (
                    <View style={styles.stepperWrap}>
                      <QuantityStepper
                        label={`Jumlah Muat (${baseName})`}
                        unitLabel={baseName}
                        value={pickupQtyMap[item.id] ?? freeRem}
                        onChange={(val) =>
                          setPickupQtyMap((prev) => ({
                            ...prev,
                            [item.id]: Math.min(val, freeRem),
                          }))
                        }
                        min={0}
                        max={freeRem}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })}

            {/* Receiver & Vehicle Form */}
            <View style={[styles.formDivider, { borderTopColor: colors.border }]}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                Nama Penerima / Supir (Wajib)
              </Text>
              <TextInput
                value={receiverName}
                onChangeText={setReceiverName}
                placeholder="Contoh: Pak Budi (Supir Pick Up)"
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
                Plat Kendaraan (Opsional)
              </Text>
              <TextInput
                value={vehiclePlate}
                onChangeText={setVehiclePlate}
                autoCapitalize="characters"
                placeholder="Contoh: B 9123 KLM"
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
                placeholder="Contoh: Muat tahap 1 kondisi utuh"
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

              {/* Issue #17: Lampiran Bukti Muatan & Tanda Tangan Digital (Keduanya Opsional) */}
              <View style={[styles.podSection, { borderTopColor: colors.border }]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  Foto Bukti Muatan (Opsional — Kompresi Otomatis)
                </Text>
                {podPhoto ? (
                  <View
                    style={[
                      styles.podPreviewCard,
                      {
                        backgroundColor: colors.surfaceAlt,
                        borderColor: colors.borderStrong,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  >
                    <Pressable
                      onPress={() =>
                        setPreviewMedia({
                          title: 'Foto Bukti Muatan',
                          uri: podPhoto.uri,
                        })
                      }
                    >
                      <Image source={{ uri: podPhoto.uri }} style={styles.podPhotoThumb} />
                    </Pressable>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={[styles.podPreviewTitle, { color: colors.text }]}>
                        Foto Muatan Siap
                      </Text>
                      <Text style={[styles.muted, { color: colors.textMuted }]}>
                        Ukuran terkompresi: {formatBytesCompact(podPhoto.sizeBytes)}
                      </Text>
                      <View style={styles.podMiniActions}>
                        <FieldButton
                          label="Foto Ulang"
                          variant="outline"
                          compact
                          disabled={pickingPhoto || submitting}
                          onPress={handleOpenPodCamera}
                        />
                        <FieldButton
                          label="Hapus"
                          variant="outline"
                          compact
                          disabled={submitting}
                          onPress={() => {
                            triggerFieldFeedback('tap');
                            setPodPhoto(null);
                            setUploadedPhotoUrl(null);
                          }}
                        />
                      </View>
                    </View>
                  </View>
                ) : (
                  <View style={styles.shareActionsRow}>
                    <FieldButton
                      label="Foto Kamera"
                      variant="secondary"
                      compact
                      style={{ flex: 1 }}
                      disabled={pickingPhoto || submitting}
                      onPress={handleOpenPodCamera}
                      icon={<Ionicons name="camera-outline" size={18} color={colors.text} />}
                    />
                    <FieldButton
                      label={pickingPhoto ? 'Memproses...' : 'Pilih Galeri'}
                      variant="outline"
                      compact
                      style={{ flex: 1 }}
                      loading={pickingPhoto}
                      disabled={pickingPhoto || submitting}
                      onPress={() => void handlePickPodGallery()}
                      icon={<Ionicons name="images-outline" size={18} color={colors.text} />}
                    />
                  </View>
                )}

                <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 6 }]}>
                  Tanda Tangan Penerima / Supir (Opsional)
                </Text>
                {podSignature ? (
                  <View
                    style={[
                      styles.podPreviewCard,
                      {
                        backgroundColor: colors.surfaceAlt,
                        borderColor: colors.borderStrong,
                        borderWidth: colors.borderWidth,
                      },
                    ]}
                  >
                    <Pressable
                      onPress={() =>
                        setPreviewMedia({
                          title: 'Tanda Tangan Penerima',
                          uri: podSignature.uri,
                        })
                      }
                      style={styles.signatureThumbWrap}
                    >
                      <Image
                        source={{ uri: podSignature.uri }}
                        style={styles.signatureThumb}
                        resizeMode="contain"
                      />
                    </Pressable>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={[styles.podPreviewTitle, { color: colors.text }]}>
                        Tanda Tangan Dilampirkan
                      </Text>
                      <View style={styles.podMiniActions}>
                        <FieldButton
                          label="Ulangi"
                          variant="outline"
                          compact
                          disabled={submitting}
                          onPress={() => setSignatureModalOpen(true)}
                        />
                        <FieldButton
                          label="Hapus"
                          variant="outline"
                          compact
                          disabled={submitting}
                          onPress={() => {
                            triggerFieldFeedback('tap');
                            setPodSignature(null);
                            setUploadedSignatureUrl(null);
                          }}
                        />
                      </View>
                    </View>
                  </View>
                ) : (
                  <FieldButton
                    label="Tambah Tanda Tangan Penerima (Opsional)"
                    variant="outline"
                    compact
                    disabled={submitting}
                    onPress={() => {
                      triggerFieldFeedback('tap');
                      setSignatureModalOpen(true);
                    }}
                    icon={<Ionicons name="create-outline" size={18} color={colors.text} />}
                  />
                )}
              </View>
            </View>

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
                `Proses Serah Terima (${selectedPickupPayloadItems.length} Item)`
              }
              variant="primary"
              loading={submitting}
              onPress={handleSubmitPickup}
              icon={<Ionicons name="bag-check-outline" size={20} color={colors.primaryText} />}
            />
          </View>
        ) : null}

        {/* 4. Full Items Summary */}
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
            Ringkasan Seluruh Item Tiket ({items.length})
          </Text>
          {items.map((item) => {
            const rem = parseDecimal(item.remaining_base, 0);
            const unitName = item.base_unit_name || item.unit_name;
            return (
              <View key={item.id} style={[styles.itemRow, { borderTopColor: colors.border }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.itemName, { color: colors.text }]}>
                    {item.product_name} — {item.variant_name}
                  </Text>
                  <Text style={[styles.muted, { color: colors.textMuted }]}>
                    Diambil: {formatQty(item.qty_picked_up_base)} / {formatQty(item.qty_reserved_base)}{' '}
                    {unitName}
                  </Text>
                </View>
                <Text
                  style={[
                    styles.remQty,
                    { color: rem <= 0 ? colors.success : colors.primary },
                  ]}
                >
                  {rem <= 0 ? 'Selesai' : `Sisa ${formatQty(rem)}`}
                </Text>
              </View>
            );
          })}
        </View>

        {/* 5. Pickup History + Share PDF Receipt via WhatsApp (C3) */}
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
            Riwayat Serah Terima & Bukti PDF ({pickups.length})
          </Text>
          {pickups.length === 0 ? (
            <Text style={[styles.muted, { color: colors.textMuted }]}>
              Belum ada riwayat pengambilan barang untuk tiket ini.
            </Text>
          ) : (
            pickups.map((pickup, idx) => {
              const pItems = Array.isArray(pickup.items) ? pickup.items : [];
              return (
                <View
                  key={pickup.id || `pickup-${idx}`}
                  style={[
                    styles.pickupCard,
                    {
                      backgroundColor: colors.surfaceAlt,
                      borderColor: colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={styles.pickupHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.pickupReceiver, { color: colors.text }]}>
                        Penerima: {pickup.receiver_name}
                        {pickup.vehicle_plate ? ` • ${pickup.vehicle_plate}` : ''}
                      </Text>
                      <Text style={[styles.muted, { color: colors.textMuted }]}>
                        {new Date(pickup.picked_up_at).toLocaleString('id-ID')} • Petugas:{' '}
                        {pickup.handed_by || '-'}
                      </Text>
                    </View>
                  </View>

                  {pItems.map((pi, pIdx) => (
                    <Text
                      key={`${pickup.id}-i-${pIdx}`}
                      style={[styles.pickupItemLine, { color: colors.textSecondary }]}
                    >
                      • {[pi.product_name, pi.variant_name].filter(Boolean).join(' — ')}:{' '}
                      <Text style={{ fontWeight: '800', color: colors.text }}>
                        {formatQty(pi.qty_picked_up_base ?? pi.qty_picked_up)}{' '}
                        {pi.base_unit_name || pi.unit_name || 'Unit'}
                      </Text>
                    </Text>
                  ))}

                  {pickup.notes ? (
                    <Text style={[styles.muted, { color: colors.textMuted }]}>
                      Catatan: {pickup.notes}
                    </Text>
                  ) : null}

                  {pickup.photo_url || pickup.signature_url ? (
                    <View style={styles.historyMediaRow}>
                      {pickup.photo_url ? (
                        <Pressable
                          onPress={() => {
                            const fullUri = resolveServerAssetUrl(pickup.photo_url);
                            if (fullUri) {
                              setPreviewMedia({
                                title: `Foto Muatan — ${pickup.receiver_name}`,
                                uri: fullUri,
                              });
                            }
                          }}
                          style={[
                            styles.historyMediaChip,
                            {
                              backgroundColor: colors.surface,
                              borderColor: colors.borderStrong,
                            },
                          ]}
                        >
                          <Image
                            source={{ uri: resolveServerAssetUrl(pickup.photo_url) || undefined }}
                            style={styles.historyMediaThumb}
                          />
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.historyMediaLabel, { color: colors.text }]}>
                              Foto Muatan
                            </Text>
                            <Text style={[styles.muted, { color: colors.primary }]}>
                              Ketuk untuk perbesar
                            </Text>
                          </View>
                        </Pressable>
                      ) : null}

                      {pickup.signature_url ? (
                        <Pressable
                          onPress={() => {
                            const fullUri = resolveServerAssetUrl(pickup.signature_url);
                            if (fullUri) {
                              setPreviewMedia({
                                title: `Tanda Tangan — ${pickup.receiver_name}`,
                                uri: fullUri,
                              });
                            }
                          }}
                          style={[
                            styles.historyMediaChip,
                            {
                              backgroundColor: colors.surface,
                              borderColor: colors.borderStrong,
                            },
                          ]}
                        >
                          <View style={styles.historySignThumbWrap}>
                            <Image
                              source={{
                                uri: resolveServerAssetUrl(pickup.signature_url) || undefined,
                              }}
                              style={styles.historySignThumb}
                              resizeMode="contain"
                            />
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.historyMediaLabel, { color: colors.text }]}>
                              Tanda Tangan
                            </Text>
                            <Text style={[styles.muted, { color: colors.primary }]}>
                              Ketuk untuk lihat
                            </Text>
                          </View>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}

                  <View style={styles.shareActionsRow}>
                    <FieldButton
                      label="Bagikan PDF"
                      variant="secondary"
                      compact
                      style={{ flex: 1 }}
                      loading={sharingPdfId === pickup.id}
                      disabled={sharingPdfId !== null && sharingPdfId !== pickup.id}
                      onPress={() => handleSharePdf(pickup)}
                      icon={<Ionicons name="document-text-outline" size={18} color={colors.text} />}
                    />
                    <FieldButton
                      label="Kirim WA"
                      variant="outline"
                      compact
                      style={{ flex: 1 }}
                      disabled={sharingPdfId !== null}
                      onPress={() => handleShareTextWa(pickup)}
                      icon={<Ionicons name="logo-whatsapp" size={18} color={colors.success} />}
                    />
                  </View>
                </View>
              );
            })
          )}
        </View>
      </ScrollView>

      {/* Modal Kamera In-App Foto Bukti Muatan (Opsional, bebas crash Expo Go) */}
      <PodCameraModal
        visible={cameraModalOpen}
        onClose={() => setCameraModalOpen(false)}
        onCaptured={(capturedPhoto) => {
          setPodPhoto(capturedPhoto);
          setUploadedPhotoUrl(null);
          setCameraModalOpen(false);
        }}
      />

      {/* Modal Kanvas Tanda Tangan Digital Penerima (Opsional) */}
      <SignaturePadModal
        visible={signatureModalOpen}
        receiverName={receiverName}
        onClose={() => setSignatureModalOpen(false)}
        onSave={(sig) => {
          setPodSignature(sig);
          setUploadedSignatureUrl(null);
          setSignatureModalOpen(false);
        }}
      />

      {/* Modal Pratinjau Penuh Foto Bukti Muatan / Tanda Tangan */}
      <Modal
        visible={Boolean(previewMedia)}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewMedia(null)}
      >
        <View style={styles.lightboxBackdrop}>
          <View
            style={[
              styles.lightboxCard,
              { backgroundColor: colors.surface, borderColor: colors.borderStrong },
            ]}
          >
            <View style={styles.lightboxHeader}>
              <Text style={[styles.sectionTitle, { color: colors.text, flex: 1 }]} numberOfLines={1}>
                {previewMedia?.title}
              </Text>
              <Pressable
                onPress={() => setPreviewMedia(null)}
                style={[styles.lightboxClose, { backgroundColor: colors.surfaceAlt }]}
              >
                <Ionicons name="close" size={20} color={colors.text} />
              </Pressable>
            </View>
            {previewMedia?.uri ? (
              <Image
                source={{ uri: previewMedia.uri }}
                style={styles.lightboxImage}
                resizeMode="contain"
              />
            ) : null}
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
  },
  successBanner: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 12,
  },
  successHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  successTitle: { fontSize: 15, fontWeight: '900' },
  successSub: { fontSize: 12, fontWeight: '700', marginTop: 2 },
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  code: { fontSize: 16, fontWeight: '900' },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  statusText: { fontSize: 11, fontWeight: '800' },
  customer: { fontSize: 18, fontWeight: '800' },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  checkCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 10,
  },
  checkHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: MIN_TOUCH_SIZE,
  },
  stepperWrap: {
    paddingTop: 4,
  },
  formDivider: {
    borderTopWidth: 1,
    paddingTop: 10,
    gap: 8,
    marginTop: 4,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 14,
    fontSize: 14,
    fontWeight: '600',
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: 1,
    gap: 10,
  },
  itemName: { fontSize: 14, fontWeight: '800' },
  remQty: { fontSize: 13, fontWeight: '900' },
  pickupCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 8,
  },
  pickupHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  pickupReceiver: { fontSize: 14, fontWeight: '800' },
  pickupItemLine: { fontSize: 12, lineHeight: 18 },
  shareActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.lg,
  },
  errorText: { flex: 1, fontSize: 12, fontWeight: '700' },
  muted: { fontSize: 12, fontWeight: '600' },
  errorTitle: { fontSize: 15, fontWeight: '700', textAlign: 'center' },
  podSection: {
    borderTopWidth: 1,
    paddingTop: 10,
    marginTop: 6,
    gap: 8,
  },
  podPreviewCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 10,
    borderRadius: RADII.lg,
  },
  podPhotoThumb: {
    width: 84,
    height: 84,
    borderRadius: RADII.md,
    backgroundColor: '#e2e8f0',
  },
  signatureThumbWrap: {
    width: 112,
    height: 68,
    borderRadius: RADII.md,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 4,
    justifyContent: 'center',
    alignItems: 'center',
  },
  signatureThumb: {
    width: '100%',
    height: '100%',
  },
  podPreviewTitle: {
    fontSize: 13,
    fontWeight: '800',
  },
  podMiniActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  historyMediaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  historyMediaChip: {
    flex: 1,
    minWidth: 140,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 8,
    borderRadius: RADII.md,
    borderWidth: 1,
  },
  historyMediaThumb: {
    width: 44,
    height: 44,
    borderRadius: 6,
    backgroundColor: '#e2e8f0',
  },
  historySignThumbWrap: {
    width: 56,
    height: 40,
    borderRadius: 6,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 2,
  },
  historySignThumb: {
    width: '100%',
    height: '100%',
  },
  historyMediaLabel: {
    fontSize: 12,
    fontWeight: '800',
  },
  lightboxBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  lightboxCard: {
    width: '100%',
    maxWidth: 520,
    borderRadius: RADII.xl,
    borderWidth: 1,
    padding: 14,
    gap: 12,
  },
  lightboxHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  lightboxClose: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lightboxImage: {
    width: '100%',
    height: 340,
    borderRadius: RADII.lg,
    backgroundColor: '#ffffff',
  },
});

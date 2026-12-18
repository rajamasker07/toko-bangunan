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
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi, resolveServerAssetUrl } from '../../src/services/apiClient';
import { formatQty, parseDecimal, roundQty } from '../../src/utils/decimal';
import { generateIdempotencyKey } from '../../src/utils/idempotency';
import {
  buildCouponReceiptStubs,
  formatCouponTtlRemaining,
  isCouponExpiredByClock,
} from '../../src/utils/reservationCoupon';
import {
  sharePickupReceiptPdf,
  sharePickupReceiptTextWa,
} from '../../src/utils/pickupReceiptPdf';
import {
  formatBytesCompact,
  pickAndCompressPodPhotoFromGallery,
  type CompressedPodPhoto,
} from '../../src/utils/podImageCompressor';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { QuantityStepper } from '../../src/components/ui/QuantityStepper';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { PodCameraModal } from '../../src/components/operations/PodCameraModal';
import {
  SignaturePadModal,
  type CapturedSignatureResult,
} from '../../src/components/operations/SignaturePadModal';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import type { ReservationPickupCoupon } from '../../src/types';

/**
 * Layar Detail Kupon Pengambilan Titipan Gudang (KPT-...) & Konfirmasi Muat Aktual (Issue #44).
 * Sekaligus target Deep Link QR `udsahabat://kpt/:code` atau kode mentah `KPT-...`.
 * Penebusan bersifat online-only (validasi TTL ketat di server, idempoten via `idempotency_key`).
 */
export default function ReservationCouponDetailScreen() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const router = useRouter();
  const { can } = useAuth();
  const { activeSiteId, activeSite, selectActiveSite } = useActiveSite();
  const { colors } = useAppTheme();
  const { isOffline } = useOfflineSync();
  const queryClient = useQueryClient();

  useWarehouseKeepAwake('reservation-coupon-detail-screen', true);

  const couponCode = typeof code === 'string' ? code.trim().toUpperCase() : '';

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['reservation-coupon-code', couponCode],
    queryFn: () => mobileApi.getReservationCouponByCode(couponCode),
    enabled: Boolean(couponCode),
  });

  const [receiverName, setReceiverName] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [pickupNotes, setPickupNotes] = useState('');
  const [actualQtyMap, setActualQtyMap] = useState<Record<string, number>>({});
  const initializedCouponIdRef = useRef<string | null>(null);

  // Bukti muatan opsional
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
  const [completedCoupon, setCompletedCoupon] = useState<ReservationPickupCoupon | null>(null);
  const [sharingPdf, setSharingPdf] = useState(false);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);

  // Pembatalan kupon (khusus pemegang izin reservations:cancel)
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey('pickup'));
  const items = useMemo(() => (Array.isArray(data?.items) ? data.items : []), [data?.items]);

  // Pre-fill data penerima dari Kasir + default qty aktual = qty kupon
  useEffect(() => {
    if (!data || initializedCouponIdRef.current === data.id) return;
    initializedCouponIdRef.current = data.id;
    setReceiverName(data.receiver_name || '');
    setVehiclePlate(data.vehicle_plate || '');
    setPickupNotes(data.notes || '');
    const initialQty: Record<string, number> = {};
    for (const it of data.items || []) {
      initialQty[it.id] = parseDecimal(it.qty_coupon_base, 0);
    }
    setActualQtyMap(initialQty);
  }, [data]);

  const canRedeemPermission = can('reservations:pickup') || can('stock:adjust');
  const canCancelPermission = can('reservations:cancel');

  const isExpired = data ? isCouponExpiredByClock(data) : false;
  const isPending = data?.status === 'PENDING_PICKUP' && !isExpired;
  const isCompleted = data?.status === 'COMPLETED';
  const isCancelled = data?.status === 'CANCELLED';

  const isSiteMismatch = Boolean(
    data && isPending && activeSiteId && activeSiteId !== data.site_id
  );

  const totalActualLoaded = useMemo(() => {
    return roundQty(
      items.reduce((acc, it) => acc + Math.max(0, parseDecimal(actualQtyMap[it.id], 0)), 0)
    );
  }, [items, actualQtyMap]);

  const totalReturnedToTtp = useMemo(() => {
    return roundQty(
      items.reduce((acc, it) => {
        const cap = parseDecimal(it.qty_coupon_base, 0);
        const actual = Math.min(cap, Math.max(0, parseDecimal(actualQtyMap[it.id], 0)));
        return acc + Math.max(0, roundQty(cap - actual));
      }, 0)
    );
  }, [items, actualQtyMap]);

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

  const handleInvalidateCaches = async (resCode?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['reservation-coupon-code', couponCode] }),
      queryClient.invalidateQueries({ queryKey: ['reservation-coupons-list'] }),
      queryClient.invalidateQueries({ queryKey: ['reservation-coupons-pending-count'] }),
      queryClient.invalidateQueries({ queryKey: ['reservations-list'] }),
      queryClient.invalidateQueries({ queryKey: ['reservation-alerts'] }),
      ...(resCode
        ? [queryClient.invalidateQueries({ queryKey: ['reservation-code', resCode] })]
        : []),
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['stock-movements'] }),
    ]);
  };

  const handleSubmitRedeem = async () => {
    if (!data || submitting) return;
    setFormError(null);

    if (isOffline) {
      setFormError(
        'Penebusan kupon KPT-... wajib terhubung ke jaringan LAN/Wi-Fi untuk memvalidasi masa berlaku (TTL) dan saldo reservasi.'
      );
      await triggerFieldFeedback('warning');
      return;
    }

    if (isSiteMismatch) {
      setFormError(
        `Lokasi aktif Anda (${activeSite?.name || '-'}) berbeda dengan gudang kupon (${data.site_name || data.site_code}). Pindahkan lokasi aktif terlebih dahulu.`
      );
      await triggerFieldFeedback('warning');
      return;
    }

    if (isCouponExpiredByClock(data)) {
      setFormError('Kupon sudah melewati batas waktu berlaku (TTL). Muat ulang untuk status terbaru.');
      await triggerFieldFeedback('warning');
      void refetch();
      return;
    }

    const cleanReceiver = receiverName.trim();
    if (!cleanReceiver) {
      setFormError('Nama penerima / supir wajib diisi.');
      await triggerFieldFeedback('warning');
      return;
    }

    if (totalActualLoaded <= 0) {
      setFormError(
        'Minimal satu barang harus dimuat (> 0). Jika seluruhnya batal dimuat, minta Kasir/Admin membatalkan kupon.'
      );
      await triggerFieldFeedback('warning');
      return;
    }

    const payloadItems = items.map((it) => {
      const maxQty = parseDecimal(it.qty_coupon_base, 0);
      const qty = Math.min(maxQty, Math.max(0, roundQty(parseDecimal(actualQtyMap[it.id], 0))));
      return {
        coupon_item_id: it.id,
        reservation_item_id: it.reservation_item_id,
        qty_actual_loaded_base: qty,
      };
    });

    setSubmitting(true);
    try {
      let resolvedPhotoUrl = uploadedPhotoUrl;
      let resolvedSignatureUrl = uploadedSignatureUrl;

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

      setSubmitStage('Memotong stok & menyelesaikan kupon...');
      const redeemed = await mobileApi.redeemReservationCoupon(
        data.id,
        {
          receiver_name: cleanReceiver,
          vehicle_plate: vehiclePlate.trim().toUpperCase() || null,
          notes: pickupNotes.trim() || null,
          photo_url: resolvedPhotoUrl ?? undefined,
          signature_url: resolvedSignatureUrl ?? undefined,
          items: payloadItems,
        },
        idempotencyKeyRef.current
      );

      await triggerFieldFeedback('success');
      idempotencyKeyRef.current = generateIdempotencyKey('pickup');
      setCompletedCoupon(redeemed);
      setPodPhoto(null);
      setUploadedPhotoUrl(null);
      setPodSignature(null);
      setUploadedSignatureUrl(null);
      await handleInvalidateCaches(redeemed.reservation_code);
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setFormError(err?.message || 'Gagal menebus kupon pengambilan gudang.');
    } finally {
      setSubmitting(false);
      setSubmitStage(null);
    }
  };

  const handleConfirmCancel = async () => {
    if (!data || cancelling) return;
    if (isOffline) {
      setFormError('Pembatalan kupon wajib terhubung ke jaringan LAN/Wi-Fi.');
      setCancelModalOpen(false);
      return;
    }

    setCancelling(true);
    setFormError(null);
    try {
      await mobileApi.cancelReservationCoupon(
        data.id,
        cancelReason.trim() || 'Dibatalkan melalui aplikasi gudang'
      );
      await triggerFieldFeedback('success');
      setCancelModalOpen(false);
      setCancelReason('');
      await handleInvalidateCaches(data.reservation_code);
    } catch (err: any) {
      await triggerFieldFeedback('error');
      setFormError(err?.message || 'Gagal membatalkan kupon.');
      setCancelModalOpen(false);
    } finally {
      setCancelling(false);
    }
  };

  const handleSharePdf = async (targetCoupon: ReservationPickupCoupon) => {
    if (sharingPdf) return;
    setPdfError(null);
    setPdfNotice(null);
    setSharingPdf(true);
    try {
      await triggerFieldFeedback('tap');
      const { reservation, pickup } = buildCouponReceiptStubs(targetCoupon);
      const res = await sharePickupReceiptPdf(reservation, pickup);
      if (res.ok) {
        await triggerFieldFeedback('success');
        if (res.notice) setPdfNotice(res.notice);
      } else if (!res.busy) {
        await triggerFieldFeedback('error');
        setPdfError(res.error || 'Gagal membuat PDF bukti serah terima.');
      }
    } finally {
      setSharingPdf(false);
    }
  };

  const handleShareWa = async (targetCoupon: ReservationPickupCoupon) => {
    setPdfError(null);
    await triggerFieldFeedback('tap');
    const { reservation, pickup } = buildCouponReceiptStubs(targetCoupon);
    const ok = await sharePickupReceiptTextWa(reservation, pickup);
    if (!ok) {
      await triggerFieldFeedback('warning');
      setPdfError('Tidak dapat membuka WhatsApp atau menu bagikan di perangkat ini.');
    }
  };

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.muted, { color: colors.textMuted, marginTop: 12 }]}>
          Memuat detail kupon {couponCode}...
        </Text>
      </View>
    );
  }

  if (error || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <Ionicons name="alert-circle-outline" size={44} color={colors.danger} />
        <Text style={[styles.errorTitle, { color: colors.danger }]}>
          {(error as Error)?.message || 'Kupon pengambilan titipan tidak ditemukan.'}
        </Text>
        <FieldButton
          label="Muat Ulang"
          variant="secondary"
          compact
          onPress={() => void refetch()}
        />
      </View>
    );
  }

  const activeReceiptCoupon = completedCoupon || (isCompleted ? data : null);
  const completedPhotoUri = resolveServerAssetUrl(data.photo_url);
  const completedSignatureUri = resolveServerAssetUrl(data.signature_url);

  const statusColor = isPending
    ? colors.warning
    : isCompleted
      ? colors.success
      : isExpired
        ? colors.danger
        : colors.textMuted;
  const statusBg = isPending
    ? colors.warningSoft
    : isCompleted
      ? colors.successSoft
      : isExpired
        ? colors.dangerSoft
        : colors.surfaceAlt;
  const statusBorder = isPending
    ? colors.warningBorder
    : isCompleted
      ? colors.successBorder
      : isExpired
        ? colors.dangerBorder
        : colors.border;
  const statusLabel = isPending
    ? 'MENUNGGU AMBIL'
    : isCompleted
      ? 'SELESAI MUAT'
      : isExpired
        ? 'KADALUARSA'
        : isCancelled
          ? 'DIBATALKAN'
          : data.status;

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
            onRefresh={() => void refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {/* Banner sukses setelah tebus + tombol Bagikan PDF / WA */}
        {completedCoupon ? (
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
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Ionicons name="checkmark-circle" size={24} color={colors.success} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.sectionTitle, { color: colors.success }]}>
                  Kupon Selesai Ditebus!
                </Text>
                <Text style={[styles.itemMeta, { color: colors.success }]}>
                  Stok fisik dipotong sesuai qty aktual. Selisih (bila ada) otomatis kembali ke saldo{' '}
                  {completedCoupon.reservation_code || 'TTP-...'}.
                </Text>
              </View>
            </View>
            <View style={styles.rowGap}>
              <FieldButton
                label="Bukti PDF"
                variant="success"
                compact
                style={{ flex: 1 }}
                loading={sharingPdf}
                onPress={() => void handleSharePdf(completedCoupon)}
                icon={<Ionicons name="document-text-outline" size={18} color="#ffffff" />}
              />
              <FieldButton
                label="Kirim Teks WA"
                variant="outline"
                compact
                style={{ flex: 1 }}
                disabled={sharingPdf}
                onPress={() => void handleShareWa(completedCoupon)}
                icon={<Ionicons name="logo-whatsapp" size={18} color={colors.success} />}
              />
            </View>
          </View>
        ) : null}

        {pdfNotice ? (
          <View
            style={[
              styles.infoBox,
              { backgroundColor: colors.successSoft, borderColor: colors.successBorder },
            ]}
          >
            <Ionicons name="checkmark-circle" size={18} color={colors.success} />
            <Text style={[styles.infoText, { color: colors.success }]}>{pdfNotice}</Text>
          </View>
        ) : null}

        {pdfError ? (
          <View
            style={[
              styles.infoBox,
              { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder },
            ]}
          >
            <Ionicons name="alert-circle" size={18} color={colors.danger} />
            <Text style={[styles.infoText, { color: colors.danger }]}>{pdfError}</Text>
          </View>
        ) : null}

        {/* Header Kupon */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: isPending ? colors.warningBorder : colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.headerRow}>
            <Text style={[styles.code, { color: colors.primary }]}>{data.coupon_code}</Text>
            <View style={[styles.statusPill, { backgroundColor: statusBg, borderColor: statusBorder }]}>
              <Text style={[styles.statusText, { color: statusColor }]}>{statusLabel}</Text>
            </View>
          </View>

          <Text style={[styles.customer, { color: colors.text }]}>
            {data.customer_name || data.receiver_name}
          </Text>

          <View style={styles.metaGrid}>
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              Ref Tiket TTP:{' '}
              <Text
                style={{ fontWeight: '800', color: colors.primary }}
                onPress={() => {
                  if (data.reservation_code) {
                    router.push(`/r/${encodeURIComponent(data.reservation_code)}` as any);
                  }
                }}
              >
                {data.reservation_code || '-'}
              </Text>
            </Text>
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              Gudang Tujuan:{' '}
              <Text style={{ fontWeight: '800', color: colors.text }}>
                {data.site_name || data.site_code || '-'}
              </Text>
            </Text>
            <Text style={[styles.muted, { color: isExpired ? colors.danger : colors.warning }]}>
              Batas TTL: {new Date(data.expires_at).toLocaleString('id-ID')} (
              {isPending || isExpired ? formatCouponTtlRemaining(data.expires_at) : '-'})
            </Text>
            {data.issued_by_name ? (
              <Text style={[styles.muted, { color: colors.textMuted }]}>
                Diterbitkan Kasir: {data.issued_by_name}
              </Text>
            ) : null}
            {data.cancel_reason ? (
              <Text style={[styles.muted, { color: colors.danger }]}>
                Alasan Batal: {data.cancel_reason}
              </Text>
            ) : null}
          </View>
        </View>

        {/* Site Mismatch Guard */}
        {isSiteMismatch ? (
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
              <Ionicons name="warning" size={20} color={colors.warning} />
              <Text style={[styles.sectionTitle, { color: colors.warning }]}>
                Lokasi Gudang Berbeda
              </Text>
            </View>
            <Text style={[styles.muted, { color: colors.text }]}>
              Kupon ini khusus untuk{' '}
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

        {/* Peringatan Offline */}
        {isPending && isOffline ? (
          <View
            style={[
              styles.infoBox,
              { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder },
            ]}
          >
            <Ionicons name="cloud-offline-outline" size={20} color={colors.danger} />
            <Text style={[styles.infoText, { color: colors.danger }]}>
              Perangkat sedang offline. Penebusan kupon KPT-... membutuhkan koneksi aktif ke server
              untuk validasi TTL dan saldo reservasi.
            </Text>
          </View>
        ) : null}

        {/* Form Konfirmasi Muat Aktual (saat PENDING_PICKUP) */}
        {isPending && canRedeemPermission ? (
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
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              Konfirmasi Muat Aktual ({items.length} item)
            </Text>
            <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>
              Input jumlah barang yang benar-benar naik ke kendaraan (≤ jatah kupon). Selisih tidak
              termuat otomatis kembali ke saldo tiket {data.reservation_code || 'TTP-...'}.
            </Text>

            {items.map((it) => {
              const cap = parseDecimal(it.qty_coupon_base, 0);
              const val = Math.min(cap, Math.max(0, parseDecimal(actualQtyMap[it.id], 0)));
              const diff = Math.max(0, roundQty(cap - val));
              const baseLabel = it.base_unit_name || it.unit_name;

              return (
                <View
                  key={it.id}
                  style={[
                    styles.itemCard,
                    {
                      backgroundColor: colors.surfaceAlt,
                      borderColor: diff > 0 ? colors.warningBorder : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={{ gap: 2 }}>
                    <Text style={[styles.itemName, { color: colors.text }]}>
                      {it.product_name || 'Produk'} — {it.variant_name || '-'}
                    </Text>
                    <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>
                      Jatah Kupon: <Text style={{ fontWeight: '800' }}>{formatQty(cap)} {baseLabel}</Text>
                      {it.sku ? ` • SKU: ${it.sku}` : ''}
                    </Text>
                  </View>

                  <QuantityStepper
                    label={`Qty Aktual Muat (${baseLabel})`}
                    unitLabel={baseLabel}
                    value={val}
                    onChange={(nextVal) =>
                      setActualQtyMap((prev) => ({
                        ...prev,
                        [it.id]: Math.min(cap, Math.max(0, roundQty(nextVal))),
                      }))
                    }
                    min={0}
                    max={cap}
                  />

                  {diff > 0 ? (
                    <Text style={[styles.diffHint, { color: colors.warning }]}>
                      Selisih {formatQty(diff)} {baseLabel} akan otomatis dikembalikan ke sisa saldo TTP.
                    </Text>
                  ) : null}
                </View>
              );
            })}

            {totalReturnedToTtp > 0 ? (
              <View
                style={[
                  styles.infoBox,
                  { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder },
                ]}
              >
                <Ionicons name="return-up-back-outline" size={18} color={colors.warning} />
                <Text style={[styles.infoText, { color: colors.warning }]}>
                  Total {formatQty(totalReturnedToTtp)} unit dasar tidak termuat dan akan kembali ke
                  saldo {data.reservation_code || 'TTP-...'}.
                </Text>
              </View>
            ) : null}

            {/* Koreksi Data Penerima */}
            <View style={[styles.divider, { borderTopColor: colors.border }]}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                Nama Penerima / Supir (Dapat Dikoreksi) *
              </Text>
              <TextInput
                value={receiverName}
                onChangeText={setReceiverName}
                placeholder="Nama pengambil barang"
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
                placeholder="Catatan kondisi muat / perubahan pengambil"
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
            </View>

            {/* Foto Bukti Muat Opsional */}
            <View style={[styles.divider, { borderTopColor: colors.border }]}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                Foto Bukti Muatan (Opsional)
              </Text>
              {podPhoto ? (
                <View
                  style={[
                    styles.podPreviewCard,
                    { backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong },
                  ]}
                >
                  <Pressable
                    onPress={() =>
                      setPreviewMedia({ title: 'Foto Bukti Muatan', uri: podPhoto.uri })
                    }
                  >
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
                <View style={styles.rowGap}>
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
                    { backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong },
                  ]}
                >
                  <Pressable
                    onPress={() =>
                      setPreviewMedia({ title: 'Tanda Tangan Penerima', uri: podSignature.uri })
                    }
                    style={styles.signatureThumbWrap}
                  >
                    <Image
                      source={{ uri: podSignature.uri }}
                      style={styles.signatureThumb}
                      resizeMode="contain"
                    />
                  </Pressable>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.itemName, { color: colors.text }]}>
                      Tanda Tangan Dilampirkan
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => {
                      setPodSignature(null);
                      setUploadedSignatureUrl(null);
                    }}
                    hitSlop={8}
                  >
                    <Ionicons name="trash-outline" size={20} color={colors.danger} />
                  </Pressable>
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
                  icon={<Ionicons name="pencil-outline" size={18} color={colors.text} />}
                />
              )}
            </View>

            {formError ? (
              <View
                style={[
                  styles.infoBox,
                  { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder },
                ]}
              >
                <Ionicons name="alert-circle" size={18} color={colors.danger} />
                <Text style={[styles.infoText, { color: colors.danger }]}>{formError}</Text>
              </View>
            ) : null}

            <FieldButton
              label={submitStage || `Konfirmasi Selesai Muat (${formatQty(totalActualLoaded)} unit)`}
              variant="success"
              loading={submitting}
              disabled={submitting || isSiteMismatch || isOffline}
              onPress={() => void handleSubmitRedeem()}
              icon={<Ionicons name="checkmark-done" size={20} color="#ffffff" />}
            />

            {canCancelPermission ? (
              <FieldButton
                label="Batalkan Kupon Ini"
                variant="danger"
                compact
                disabled={submitting || cancelling || isOffline}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setCancelModalOpen(true);
                }}
                icon={<Ionicons name="close-circle-outline" size={18} color="#ffffff" />}
              />
            ) : null}
          </View>
        ) : (
          /* Ringkasan item read-only untuk status COMPLETED / EXPIRED / CANCELLED / read-only user */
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
              Rincian Barang Kupon ({items.length} item)
            </Text>
            {items.map((it) => {
              const baseLabel = it.base_unit_name || it.unit_name;
              const actual = it.qty_actual_loaded_base;
              const returned = it.qty_unloaded_returned_base;
              return (
                <View
                  key={it.id}
                  style={[
                    styles.itemCard,
                    { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                  ]}
                >
                  <Text style={[styles.itemName, { color: colors.text }]}>
                    {it.product_name || 'Produk'} — {it.variant_name || '-'}
                  </Text>
                  <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>
                    Jatah Kupon: {formatQty(it.qty_coupon_base)} {baseLabel}
                    {actual !== null && actual !== undefined
                      ? ` • Dimuat Aktual: ${formatQty(actual)} ${baseLabel}`
                      : ''}
                    {returned && returned > 0
                      ? ` • Kembali ke TTP: ${formatQty(returned)} ${baseLabel}`
                      : ''}
                  </Text>
                </View>
              );
            })}
          </View>
        )}

        {/* Bukti Selesai Muat */}
        {isCompleted && activeReceiptCoupon ? (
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
              Bukti Pengambilan Kupon
            </Text>
            <Text style={[styles.muted, { color: colors.text }]}>
              Waktu Muat:{' '}
              {data.picked_up_at ? new Date(data.picked_up_at).toLocaleString('id-ID') : '-'}
            </Text>
            <Text style={[styles.muted, { color: colors.text }]}>
              Penerima: {data.receiver_name}
              {data.vehicle_plate ? ` (${data.vehicle_plate})` : ''}
            </Text>
            <Text style={[styles.muted, { color: colors.text }]}>
              Diserahkan Oleh: {data.handed_by_name || '-'}
            </Text>

            {completedPhotoUri ? (
              <Pressable
                onPress={() =>
                  setPreviewMedia({ title: 'Foto Bukti Muatan', uri: completedPhotoUri })
                }
              >
                <Image source={{ uri: completedPhotoUri }} style={styles.completedPhoto} />
              </Pressable>
            ) : null}

            {completedSignatureUri ? (
              <Pressable
                onPress={() =>
                  setPreviewMedia({
                    title: 'Tanda Tangan Penerima',
                    uri: completedSignatureUri,
                  })
                }
                style={[styles.completedSigBox, { backgroundColor: '#ffffff' }]}
              >
                <Image
                  source={{ uri: completedSignatureUri }}
                  style={styles.completedSigImg}
                  resizeMode="contain"
                />
              </Pressable>
            ) : null}

            <View style={styles.rowGap}>
              <FieldButton
                label="Bukti PDF"
                variant="success"
                compact
                style={{ flex: 1 }}
                loading={sharingPdf}
                onPress={() => void handleSharePdf(activeReceiptCoupon)}
                icon={<Ionicons name="document-text-outline" size={18} color="#ffffff" />}
              />
              <FieldButton
                label="Kirim Teks WA"
                variant="outline"
                compact
                style={{ flex: 1 }}
                disabled={sharingPdf}
                onPress={() => void handleShareWa(activeReceiptCoupon)}
                icon={<Ionicons name="logo-whatsapp" size={18} color={colors.success} />}
              />
            </View>
          </View>
        ) : null}
      </ScrollView>

      {/* Modal Pembatalan Kupon */}
      <Modal
        visible={cancelModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setCancelModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              { backgroundColor: colors.surface, borderColor: colors.borderStrong },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              Batalkan Kupon {data.coupon_code}?
            </Text>
            <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>
              Kunci saldo akan langsung dilepas dan dikembalikan ke tiket{' '}
              {data.reservation_code || 'TTP-...'}.
            </Text>
            <TextInput
              value={cancelReason}
              onChangeText={setCancelReason}
              placeholder="Alasan pembatalan (opsional)"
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
            <View style={styles.rowGap}>
              <FieldButton
                label="Tutup"
                variant="outline"
                compact
                style={{ flex: 1 }}
                onPress={() => setCancelModalOpen(false)}
              />
              <FieldButton
                label="Ya, Batalkan"
                variant="danger"
                compact
                style={{ flex: 1 }}
                loading={cancelling}
                onPress={() => void handleConfirmCancel()}
              />
            </View>
          </View>
        </View>
      </Modal>

      <PodCameraModal
        visible={cameraModalOpen}
        onClose={() => setCameraModalOpen(false)}
        onCaptured={(photo) => {
          setPodPhoto(photo);
          setUploadedPhotoUrl(null);
          setCameraModalOpen(false);
        }}
      />

      <SignaturePadModal
        visible={signatureModalOpen}
        onClose={() => setSignatureModalOpen(false)}
        onSave={(sig) => {
          setPodSignature(sig);
          setUploadedSignatureUrl(null);
          setSignatureModalOpen(false);
        }}
      />

      <Modal
        visible={Boolean(previewMedia)}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewMedia(null)}
      >
        <View style={styles.previewBackdrop}>
          <Pressable style={styles.previewClose} onPress={() => setPreviewMedia(null)}>
            <Ionicons name="close" size={26} color="#ffffff" />
          </Pressable>
          {previewMedia ? (
            <Image
              source={{ uri: previewMedia.uri }}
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
  content: { padding: 14, gap: 12, paddingBottom: 36 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  errorTitle: { fontSize: 16, fontWeight: '800', textAlign: 'center' },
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
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  itemCard: {
    borderRadius: RADII.lg,
    padding: 12,
    gap: 8,
    borderWidth: 1,
  },
  itemName: { fontSize: 14, fontWeight: '800' },
  itemMeta: { fontSize: 12, fontWeight: '600' },
  diffHint: { fontSize: 11, fontWeight: '700' },
  divider: { borderTopWidth: 1, paddingTop: 10, gap: 8 },
  fieldLabel: { fontSize: 12, fontWeight: '800' },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    fontSize: 14,
    fontWeight: '600',
  },
  rowGap: { flexDirection: 'row', gap: 8 },
  podPreviewCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: RADII.lg,
    borderWidth: 1,
  },
  podThumb: { width: 52, height: 52, borderRadius: RADII.md },
  signatureThumbWrap: {
    width: 72,
    height: 44,
    borderRadius: RADII.md,
    backgroundColor: '#ffffff',
    overflow: 'hidden',
  },
  signatureThumb: { width: '100%', height: '100%' },
  completedPhoto: { width: '100%', height: 180, borderRadius: RADII.lg },
  completedSigBox: {
    width: '100%',
    height: 110,
    borderRadius: RADII.lg,
    padding: 6,
    overflow: 'hidden',
  },
  completedSigImg: { width: '100%', height: '100%' },
  infoBox: {
    borderRadius: RADII.lg,
    borderWidth: 1,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  infoText: { flex: 1, fontSize: 12, fontWeight: '700' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    borderRadius: RADII.xl,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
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

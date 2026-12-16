import React, { useMemo, useRef, useState } from 'react';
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
import { useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { mobileApi, resolveServerAssetUrl } from '../../src/services/apiClient';
import { formatQty } from '../../src/utils/decimal';
import { generateIdempotencyKey } from '../../src/utils/idempotency';
import {
  formatBytesCompact,
  pickAndCompressPodPhotoFromGallery,
  type CompressedPodPhoto,
} from '../../src/utils/podImageCompressor';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { PodCameraModal } from '../../src/components/operations/PodCameraModal';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';

/**
 * Layar Detail Tiket Ambil Gudang (PKP-...) & Konfirmasi Selesai Muat (Issue #39).
 * Sekaligus target Deep Link QR `udsahabat://p/:code` atau kode mentah `PKP-...`.
 */
export default function PickupTicketDetailScreen() {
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
  const [completedBanner, setCompletedBanner] = useState(false);

  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey('pickup'));

  const items = useMemo(() => (Array.isArray(data?.items) ? data.items : []), [data?.items]);

  const canCompletePermission =
    can('reservations:pickup') || can('stock:adjust') || can('orders:confirm');

  const isSiteMismatch = Boolean(
    data && data.status === 'PENDING_PICKUP' && activeSiteId && activeSiteId !== data.site_id
  );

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

  const handleConfirmComplete = async () => {
    if (!data || submitting) return;
    if (isSiteMismatch) {
      setFormError(
        `Lokasi aktif Anda (${activeSite?.name || '-'}) berbeda dengan gudang tiket (${data.site_name || data.site_code}). Pindahkan lokasi aktif terlebih dahulu.`
      );
      await triggerFieldFeedback('warning');
      return;
    }

    setFormError(null);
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

      setSubmitStage('Memotong stok & menyelesaikan tiket...');
      await mobileApi.completePickupTicket(
        data.id,
        {
          receiver_name: receiverName.trim() || undefined,
          photo_url: resolvedPhotoUrl ?? undefined,
          notes: pickupNotes.trim() || undefined,
        },
        idempotencyKeyRef.current
      );

      await triggerFieldFeedback('success');
      idempotencyKeyRef.current = generateIdempotencyKey('pickup');
      setCompletedBanner(true);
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
      setFormError(err?.message || 'Gagal menyelesaikan muat tiket ambil kasir.');
    } finally {
      setSubmitting(false);
      setSubmitStage(null);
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

  const isPending = data.status === 'PENDING_PICKUP';
  const isCompleted = data.status === 'COMPLETED';
  const statusColor = isPending
    ? colors.warning
    : isCompleted
      ? colors.success
      : colors.textMuted;
  const statusBg = isPending
    ? colors.warningSoft
    : isCompleted
      ? colors.successSoft
      : colors.surfaceAlt;
  const statusBorder = isPending
    ? colors.warningBorder
    : isCompleted
      ? colors.successBorder
      : colors.border;
  const statusLabel = isPending
    ? 'MENUNGGU AMBIL'
    : isCompleted
      ? 'SELESAI MUAT'
      : 'DIBATALKAN';

  const completedPhotoUri = resolveServerAssetUrl(data.photo_url);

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
        {completedBanner ? (
          <View
            style={[
              styles.bannerBox,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.successBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="checkmark-circle" size={22} color={colors.success} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.bannerTitle, { color: colors.success }]}>
                Selesai Muat Dikonfirmasi!
              </Text>
              <Text style={[styles.bannerSub, { color: colors.success }]}>
                Stok fisik {data.site_name || 'gudang'} telah dipotong & status tiket menjadi COMPLETED.
              </Text>
            </View>
          </View>
        ) : null}

        {/* Ticket Header Card */}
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

        {/* Items List */}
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
            Daftar Barang Dikeluarkan ({items.length} item)
          </Text>

          {items.map((it, idx) => (
            <View
              key={`${it.order_item_id || it.variant_id}-${idx}`}
              style={[
                styles.itemRow,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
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
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={[styles.itemQty, { color: colors.primary }]}>
                  {formatQty(it.qty_unit)} {it.unit_name}
                </Text>
                {it.conversion_factor !== 1 ? (
                  <Text style={[styles.itemMeta, { color: colors.textMuted }]}>
                    ({formatQty(it.qty_base)} {it.base_unit || 'Pcs'})
                  </Text>
                ) : null}
              </View>
            </View>
          ))}
        </View>

        {/* Completion Form (for PENDING_PICKUP) */}
        {isPending && canCompletePermission ? (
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
              Konfirmasi Muat & Pengeluaran Barang
            </Text>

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
              label={submitStage || 'Konfirmasi Selesai Muat'}
              variant="success"
              loading={submitting}
              disabled={submitting || isSiteMismatch}
              onPress={handleConfirmComplete}
              icon={<Ionicons name="checkmark-done" size={20} color="#ffffff" />}
            />
          </View>
        ) : null}

        {/* Completed Details Card */}
        {isCompleted ? (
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

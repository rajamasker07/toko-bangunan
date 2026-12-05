import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { isNetworkOfflineError, mobileApi } from '../../src/services/apiClient';
import { extractConflictDetails } from '../../src/offline/syncEngine';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { OpnameCountModal } from '../../src/components/operations/OpnameCountModal';
import {
  WarehouseBarcodeScanner,
  type ScannedCodeResult,
} from '../../src/components/scanner/WarehouseBarcodeScanner';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import { formatQty, formatRupiah, parseDecimal } from '../../src/utils/decimal';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { generateIdempotencyKey } from '../../src/utils/idempotency';
import { canApproveOpname } from '../../src/utils/rbac';
import type {
  CatalogProductItem,
  StockOpnameItem,
  StockOpnameSessionDetail,
} from '../../src/types';

type ItemFilter = 'all' | 'uncounted' | 'counted' | 'variance';

function extractVariantIdFromDeepLink(raw: string): string | null {
  const match = raw.trim().match(/^(?:udsahabat|bangunjaya):\/\/v\/([0-9a-fA-F-]{36})$/i);
  return match ? match[1] : null;
}

export default function StockOpnameSessionDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const sessionId = String(id || '').trim();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user, permissions, can } = useAuth();
  const { colors } = useAppTheme();
  const { isOffline, enqueueOpnameSubmit } = useOfflineSync();

  useWarehouseKeepAwake('opname-session-detail', true);

  const canAdjustStock = can('stock:adjust');
  const canViewBuyPrice = can('products:view_buy_price');
  const isApprover = canApproveOpname(permissions, user?.role);

  const [itemFilter, setItemFilter] = useState<ItemFilter>('all');
  const [itemSearch, setItemSearch] = useState('');
  const [selectedItem, setSelectedItem] = useState<StockOpnameItem | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Modal tambah varian manual (untuk curah / barang tanpa barcode)
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogResults, setCatalogResults] = useState<CatalogProductItem[]>([]);
  const [catalogSearching, setCatalogSearching] = useState(false);
  const [addingVariantId, setAddingVariantId] = useState<string | null>(null);

  // Modal Submit Sesi
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [submitNotes, setSubmitNotes] = useState('');
  const [submittingSession, setSubmittingSession] = useState(false);
  const submitIdemRef = useRef<string>(generateIdempotencyKey('opname-submit'));

  // Panel Approval (Admin / Owner)
  const [showBuyValue, setShowBuyValue] = useState(false);
  const [reviewNotes, setReviewNotes] = useState('');
  const [reviewingAction, setReviewingAction] = useState<'approve' | 'reopen' | 'reject' | null>(
    null
  );
  const approveIdemRef = useRef<string>(generateIdempotencyKey('opname-approve'));

  const [cancelling, setCancelling] = useState(false);

  const {
    data: session,
    isLoading,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['stock-opname-detail', sessionId],
    queryFn: () => mobileApi.getOpnameSessionById(sessionId),
    enabled: Boolean(sessionId),
  });

  const syncSessionCache = async (updated: StockOpnameSessionDetail) => {
    queryClient.setQueryData(['stock-opname-detail', sessionId], updated);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['stock-opnames-list'] }),
      queryClient.invalidateQueries({ queryKey: ['stock-opnames-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
    ]);
  };

  const filteredItems = useMemo(() => {
    if (!session) return [];
    const q = itemSearch.trim().toLowerCase();
    return session.items.filter((it) => {
      if (itemFilter === 'uncounted' && it.counted_qty_base !== null) return false;
      if (itemFilter === 'counted' && it.counted_qty_base === null) return false;
      if (itemFilter === 'variance') {
        if (it.counted_qty_base === null) return false;
        if (it.variance_qty === null || it.variance_qty === 0) return false;
      }
      if (!q) return true;
      return (
        it.product_name.toLowerCase().includes(q) ||
        it.variant_name.toLowerCase().includes(q) ||
        it.variant_sku.toLowerCase().includes(q) ||
        (it.variant_barcode || '').toLowerCase().includes(q) ||
        (it.location_note || '').toLowerCase().includes(q)
      );
    });
  }, [session, itemFilter, itemSearch]);

  const handleBarcodeScanned = async (result: ScannedCodeResult) => {
    setScannerOpen(false);
    if (!session) return;
    const rawCode = result.data.trim();
    if (!rawCode) return;

    const deepVariantId = extractVariantIdFromDeepLink(rawCode);
    const localMatch = session.items.find((it) => {
      if (deepVariantId && it.variant_id.toLowerCase() === deepVariantId.toLowerCase()) return true;
      if (it.variant_barcode && it.variant_barcode.toLowerCase() === rawCode.toLowerCase()) return true;
      if (it.variant_sku.toLowerCase() === rawCode.toLowerCase()) return true;
      return false;
    });

    if (localMatch) {
      triggerFieldFeedback('success');
      if (session.status === 'IN_PROGRESS' && canAdjustStock) {
        setSelectedItem(localMatch);
      } else {
        setItemSearch(localMatch.variant_sku);
      }
      return;
    }

    if (session.status !== 'IN_PROGRESS' || !canAdjustStock) {
      triggerFieldFeedback('warning');
      Alert.alert('Tidak Ada di Sesi', `Kode "${rawCode}" tidak ditemukan dalam sesi ini.`);
      return;
    }

    // Lookup di katalog lalu tawarkan tambah ke sesi on-the-fly
    try {
      let resolvedVariantId: string | null = deepVariantId;
      let resolvedLabel = rawCode;

      if (!resolvedVariantId) {
        const lookup = await mobileApi.getProductByBarcode(rawCode);
        const matched = lookup?.matched_variant || lookup?.product?.variants?.[0] || null;
        if (matched?.id) {
          resolvedVariantId = matched.id;
          resolvedLabel = `${lookup.product.name} (${matched.variant_name || 'Default'})`;
        }
      }

      if (!resolvedVariantId) {
        triggerFieldFeedback('warning');
        Alert.alert('Kode Tidak Dikenal', `Barcode/QR "${rawCode}" tidak ditemukan di katalog.`);
        return;
      }

      const targetVariantId = resolvedVariantId;
      triggerFieldFeedback('tap');
      Alert.alert(
        'Varian Belum Ada di Daftar Sesi',
        `Tambahkan ${resolvedLabel} ke sesi opname ini lalu langsung hitung?`,
        [
          { text: 'Batal', style: 'cancel' },
          {
            text: 'Tambah & Hitung',
            onPress: async () => {
              try {
                const updated = await mobileApi.addOpnameItem(session.id, {
                  variant_id: targetVariantId,
                });
                await syncSessionCache(updated);
                const added = updated.items.find((it) => it.variant_id === targetVariantId) || null;
                if (added) setSelectedItem(added);
              } catch (err: any) {
                triggerFieldFeedback('error');
                Alert.alert('Gagal Menambah Item', err?.message || 'Tidak dapat menambah varian.');
              }
            },
          },
        ]
      );
    } catch (err: any) {
      triggerFieldFeedback('warning');
      Alert.alert('Barcode Tidak Ditemukan', err?.message || `Kode "${rawCode}" tidak terdaftar.`);
    }
  };

  const handleCatalogSearch = async () => {
    const q = catalogSearch.trim();
    if (!q) return;
    setCatalogSearching(true);
    try {
      const res = await mobileApi.getProducts({ search: q, mode: 'hybrid', limit: 20 });
      setCatalogResults(res || []);
    } catch (err: any) {
      Alert.alert('Gagal Mencari', err?.message || 'Tidak dapat mencari katalog.');
    } finally {
      setCatalogSearching(false);
    }
  };

  const handleAddVariantFromCatalog = async (variantId: string) => {
    if (!session || addingVariantId) return;
    setAddingVariantId(variantId);
    try {
      const updated = await mobileApi.addOpnameItem(session.id, { variant_id: variantId });
      await syncSessionCache(updated);
      triggerFieldFeedback('success');
      setAddModalOpen(false);
      const added = updated.items.find((it) => it.variant_id === variantId) || null;
      if (added) setSelectedItem(added);
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Menambah Varian', err?.message || 'Terjadi kesalahan.');
    } finally {
      setAddingVariantId(null);
    }
  };

  const handleSubmitSession = async (allowUncounted: boolean) => {
    if (!session || submittingSession) return;
    setSubmittingSession(true);

    // Kumpulkan peta expected_stocks untuk validasi optimistik Issue #20
    const expectedStocks: Record<string, number> = {};
    for (const it of session.items) {
      if (it.counted_qty_base === null) continue;
      const snap =
        it.live_current_stock !== null && it.live_current_stock !== undefined
          ? parseDecimal(it.live_current_stock, 0)
          : it.system_stock_snapshot !== null && it.system_stock_snapshot !== undefined
            ? parseDecimal(it.system_stock_snapshot, 0)
            : null;
      if (snap !== null) {
        expectedStocks[it.variant_id] = snap;
      }
    }

    const submitPayload = {
      allow_uncounted: allowUncounted,
      submit_notes: submitNotes.trim() || undefined,
      enforce_expected_stock: true,
      ...(Object.keys(expectedStocks).length > 0 ? { expected_stocks: expectedStocks } : {}),
    };

    const queueOfflineSubmit = async (
      conflict?: ReturnType<typeof extractConflictDetails>,
      errMsg?: string
    ) => {
      const queued = await enqueueOpnameSubmit({
        sessionId: session.id,
        sessionCode: session.session_code,
        payload: submitPayload,
        idempotencyKey: submitIdemRef.current,
        entityLabel: `${session.session_code} — ${session.title}`,
        summaryText: `Submit Sesi Opname (${session.counted_items}/${session.total_items} varian)`,
        conflict: conflict ?? null,
        lastError: errMsg ?? null,
        lastErrorCode: conflict ? 'STOCK_OPNAME_CONFLICT' : null,
      });
      submitIdemRef.current = generateIdempotencyKey('opname-submit');
      setSubmitModalOpen(false);
      setSubmitNotes('');
      triggerFieldFeedback(conflict ? 'warning' : 'success');
      if (conflict) {
        Alert.alert(
          'Konflik Stok Opname Terdeteksi',
          errMsg || 'Stok server berubah sebelum sesi disubmit. Buka layar Antrean Sync untuk menyelesaikan konflik.',
          [
            { text: 'Nanti', style: 'cancel' },
            { text: 'Buka Resolusi Konflik', onPress: () => router.push('/sync-queue' as any) },
          ]
        );
      } else {
        Alert.alert(
          'Tersimpan di Antrean Offline',
          `Submit sesi ${session.session_code} masuk antrean FIFO (#${queued.seq}) dan akan otomatis dikirim saat sinyal kembali.`
        );
      }
    };

    try {
      if (isOffline) {
        await queueOfflineSubmit();
        return;
      }

      const updated = await mobileApi.submitOpnameSession(
        session.id,
        submitPayload,
        submitIdemRef.current
      );
      submitIdemRef.current = generateIdempotencyKey('opname-submit');
      await syncSessionCache(updated);
      setSubmitModalOpen(false);
      setSubmitNotes('');
      triggerFieldFeedback('success');

      if (updated.status === 'PENDING_APPROVAL') {
        Alert.alert(
          'Menunggu Approval Admin/Owner',
          'Sesi berhasil disubmit. Karena terdapat selisih melewati ambang batas, perubahan stok menunggu persetujuan Admin/Owner.'
        );
      } else {
        Alert.alert(
          'Sesi Opname Selesai',
          'Seluruh hasil hitung fisik telah dicommit ke stok gudang dan tercatat di riwayat mutasi.'
        );
      }
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        await queueOfflineSubmit();
        return;
      }
      const conflictDetails = extractConflictDetails(err);
      if (conflictDetails) {
        await queueOfflineSubmit(conflictDetails, err?.message);
        return;
      }
      triggerFieldFeedback('error');
      Alert.alert('Gagal Submit Sesi', err?.message || 'Tidak dapat menyubmit sesi opname.');
    } finally {
      setSubmittingSession(false);
    }
  };

  const handleApprove = async () => {
    if (!session || reviewingAction) return;
    setReviewingAction('approve');
    try {
      const updated = await mobileApi.approveOpnameSession(
        session.id,
        { review_notes: reviewNotes.trim() || undefined },
        approveIdemRef.current
      );
      approveIdemRef.current = generateIdempotencyKey('opname-approve');
      await syncSessionCache(updated);
      setReviewNotes('');
      triggerFieldFeedback('success');
      Alert.alert(
        'Disetujui & Dicommit',
        'Sesi stock opname telah disetujui dan seluruh perubahan stok berhasil diterapkan.'
      );
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Approve', err?.message || 'Tidak dapat menyetujui sesi opname.');
    } finally {
      setReviewingAction(null);
    }
  };

  const handleReject = async (reopen: boolean) => {
    if (!session || reviewingAction) return;
    const trimmed = reviewNotes.trim();
    if (trimmed.length < 3) {
      Alert.alert(
        'Catatan Wajib Diisi',
        'Tuliskan alasan penolakan atau instruksi hitung ulang (minimal 3 karakter) untuk staf gudang.'
      );
      return;
    }

    setReviewingAction(reopen ? 'reopen' : 'reject');
    try {
      const updated = await mobileApi.rejectOpnameSession(session.id, {
        review_notes: trimmed,
        reopen,
      });
      await syncSessionCache(updated);
      setReviewNotes('');
      triggerFieldFeedback('warning');
      Alert.alert(
        reopen ? 'Dikembalikan untuk Hitung Ulang' : 'Sesi Ditolak Permanen',
        reopen
          ? 'Sesi kembali ke status Berlangsung agar staf dapat memeriksa ulang item bertanda selisih.'
          : 'Sesi ditutup sebagai Ditolak tanpa mengubah stok.'
      );
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Menolak', err?.message || 'Tidak dapat memproses penolakan.');
    } finally {
      setReviewingAction(null);
    }
  };

  const handleCancelSession = () => {
    if (!session || cancelling) return;
    Alert.alert(
      'Batalkan Sesi Opname?',
      'Sesi yang dibatalkan tidak akan mengubah stok sistem. Lanjutkan?',
      [
        { text: 'Tidak', style: 'cancel' },
        {
          text: 'Ya, Batalkan',
          style: 'destructive',
          onPress: async () => {
            setCancelling(true);
            try {
              const updated = await mobileApi.cancelOpnameSession(
                session.id,
                'Dibatalkan oleh operator dari aplikasi mobile'
              );
              await syncSessionCache(updated);
              triggerFieldFeedback('tap');
            } catch (err: any) {
              triggerFieldFeedback('error');
              Alert.alert('Gagal Membatalkan', err?.message || 'Terjadi kesalahan.');
            } finally {
              setCancelling(false);
            }
          },
        },
      ]
    );
  };

  if (isLoading && !session) {
    return (
      <View style={[styles.centerScreen, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.mutedText, { color: colors.textMuted }]}>
          Memuat detail sesi opname...
        </Text>
      </View>
    );
  }

  if (!session) {
    return (
      <View style={[styles.centerScreen, { backgroundColor: colors.bg }]}>
        <Ionicons name="alert-circle-outline" size={40} color={colors.danger} />
        <Text style={[styles.errorTitle, { color: colors.text }]}>Sesi Tidak Ditemukan</Text>
        <FieldButton label="Kembali" onPress={() => router.back()} />
      </View>
    );
  }

  const progressPct =
    session.total_items > 0
      ? Math.min(100, Math.round((session.counted_items / session.total_items) * 100))
      : 0;
  const isInProgress = session.status === 'IN_PROGRESS';
  const isPendingApproval = session.status === 'PENDING_APPROVAL';
  const isCompleted = session.status === 'COMPLETED';
  const existingVariantIds = new Set(session.items.map((it) => it.variant_id));

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !isLoading}
            onRefresh={() => void refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {/* 1. Header Sesi & Progres */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: isPendingApproval ? colors.warningBorder : colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <View style={styles.rowBetween}>
            <Text style={[styles.codeText, { color: colors.primary }]}>{session.session_code}</Text>
            <View
              style={[
                styles.badge,
                {
                  backgroundColor: isCompleted
                    ? colors.successSoft
                    : isPendingApproval
                      ? colors.warningSoft
                      : isInProgress
                        ? colors.infoSoft
                        : colors.dangerSoft,
                  borderColor: isCompleted
                    ? colors.successBorder
                    : isPendingApproval
                      ? colors.warningBorder
                      : isInProgress
                        ? colors.infoBorder
                        : colors.dangerBorder,
                },
              ]}
            >
              <Text
                style={[
                  styles.badgeText,
                  {
                    color: isCompleted
                      ? colors.success
                      : isPendingApproval
                        ? colors.warning
                        : isInProgress
                          ? colors.info
                          : colors.danger,
                  },
                ]}
              >
                {session.status}
              </Text>
            </View>
          </View>

          <Text style={[styles.sessionTitle, { color: colors.text }]}>{session.title}</Text>
          <Text style={[styles.metaSub, { color: colors.textSecondary }]}>
            {session.category_name ? `Kategori: ${session.category_name}` : ''}
            {session.zone_name ? `${session.category_name ? ' • ' : ''}Zona: ${session.zone_name}` : ''}
            {!session.category_name && !session.zone_name ? `Tipe: ${session.scope_type}` : ''}
          </Text>

          {session.is_blind_masked ? (
            <View
              style={[
                styles.infoBanner,
                { backgroundColor: colors.infoSoft, borderColor: colors.infoBorder },
              ]}
            >
              <Ionicons name="eye-off-outline" size={18} color={colors.info} />
              <Text style={[styles.infoBannerText, { color: colors.info }]}>
                Mode Blind Count aktif — angka stok sistem disembunyikan hingga sesi disubmit.
              </Text>
            </View>
          ) : null}

          {/* Banner catatan dari Admin/Owner bila sesi dikembalikan untuk hitung ulang */}
          {session.review_notes && isInProgress ? (
            <View
              style={[
                styles.infoBanner,
                { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder },
              ]}
            >
              <Ionicons name="alert-circle-outline" size={18} color={colors.warning} />
              <View style={styles.flex}>
                <Text style={[styles.bannerTitle, { color: colors.warning }]}>
                  Catatan Hitung Ulang ({session.reviewed_by_name || 'Admin/Owner'})
                </Text>
                <Text style={[styles.infoBannerText, { color: colors.text }]}>
                  {session.review_notes}
                </Text>
              </View>
            </View>
          ) : null}

          {/* Progress Bar */}
          <View style={styles.progressSection}>
            <View style={styles.rowBetween}>
              <Text style={[styles.progressLabel, { color: colors.text }]}>
                Progres: {session.counted_items} / {session.total_items} varian ({progressPct}%)
              </Text>
              <Text style={[styles.progressSub, { color: colors.textMuted }]}>
                Sisa: {session.uncounted_items}
              </Text>
            </View>
            <View style={[styles.progressTrack, { backgroundColor: colors.surfaceAlt }]}>
              <View
                style={[
                  styles.progressFill,
                  {
                    width: `${progressPct}%`,
                    backgroundColor: isCompleted
                      ? colors.success
                      : isPendingApproval
                        ? colors.warning
                        : colors.primary,
                  },
                ]}
              />
            </View>
          </View>

          {/* Aksi Cepat Lapangan saat IN_PROGRESS */}
          {isInProgress && canAdjustStock ? (
            <View style={styles.fieldActionsRow}>
              <FieldButton
                label="Scan Barcode"
                compact
                style={styles.flex}
                icon={<Ionicons name="scan-outline" size={18} color={colors.primaryText} />}
                onPress={() => setScannerOpen(true)}
              />
              <FieldButton
                label="Tambah Varian"
                variant="secondary"
                compact
                style={styles.flex}
                icon={<Ionicons name="add-outline" size={18} color={colors.text} />}
                onPress={() => {
                  setCatalogSearch('');
                  setCatalogResults([]);
                  setAddModalOpen(true);
                }}
              />
            </View>
          ) : null}
        </View>

        {/* 2. Panel Review & Approval (Khusus Admin/Owner saat PENDING_APPROVAL) */}
        {isPendingApproval ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surface,
                borderColor: colors.warningBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={styles.rowBetween}>
              <Text style={[styles.sectionTitle, { color: colors.warning }]}>
                Ringkasan Verifikasi Approval
              </Text>
              <Ionicons name="shield-checkmark-outline" size={20} color={colors.warning} />
            </View>

            <View style={styles.statGrid}>
              <View style={[styles.statTile, { backgroundColor: colors.surfaceAlt }]}>
                <Text style={[styles.statLabel, { color: colors.textMuted }]}>Item Berselisih</Text>
                <Text style={[styles.statVal, { color: colors.text }]}>
                  {session.items_with_variance ?? 0}
                </Text>
              </View>
              <View style={[styles.statTile, { backgroundColor: colors.dangerSoft }]}>
                <Text style={[styles.statLabel, { color: colors.danger }]}>Lewati Ambang</Text>
                <Text style={[styles.statVal, { color: colors.danger }]}>
                  {session.items_requiring_approval ?? 0}
                </Text>
              </View>
              <View style={[styles.statTile, { backgroundColor: colors.surfaceAlt }]}>
                <Text style={[styles.statLabel, { color: colors.textMuted }]}>Total |Selisih|</Text>
                <Text style={[styles.statVal, { color: colors.text }]}>
                  {formatQty(session.total_variance_abs ?? 0)}
                </Text>
              </View>
            </View>

            {/* Estimasi Nilai HPP Selisih (RBAC products:view_buy_price + Eye Toggle) */}
            {canViewBuyPrice && session.estimated_net_variance_buy_value !== null ? (
              <Pressable
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setShowBuyValue((v) => !v);
                }}
                style={[
                  styles.hppBox,
                  { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                ]}
              >
                <View style={styles.flex}>
                  <Text style={[styles.hppLabel, { color: colors.textMuted }]}>
                    Estimasi Dampak Nilai HPP (Modal)
                  </Text>
                  <Text
                    style={[
                      styles.hppValue,
                      {
                        color: !showBuyValue
                          ? colors.textSecondary
                          : session.estimated_net_variance_buy_value < 0
                            ? colors.danger
                            : colors.success,
                      },
                    ]}
                  >
                    {showBuyValue
                      ? `${session.estimated_net_variance_buy_value >= 0 ? '+' : ''}${formatRupiah(
                          session.estimated_net_variance_buy_value
                        )}`
                      : 'Rp •••••••• (Ketuk untuk tampilkan)'}
                  </Text>
                </View>
                <Ionicons
                  name={showBuyValue ? 'eye-off-outline' : 'eye-outline'}
                  size={20}
                  color={colors.textSecondary}
                />
              </Pressable>
            ) : null}

            {(session.items_below_reserved ?? 0) > 0 ? (
              <View
                style={[
                  styles.infoBanner,
                  { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder },
                ]}
              >
                <Ionicons name="warning" size={18} color={colors.danger} />
                <Text style={[styles.infoBannerText, { color: colors.danger }]}>
                  Ada {session.items_below_reserved} item yang hasil hitungnya di bawah stok
                  titipan aktif! Kembalikan ke staf untuk hitung ulang sebelum menyetujui.
                </Text>
              </View>
            ) : null}

            {session.submit_notes ? (
              <Text style={[styles.metaSub, { color: colors.textSecondary }]}>
                Catatan Staf ({session.submitted_by_name}): "{session.submit_notes}"
              </Text>
            ) : null}

            {isApprover ? (
              <View style={styles.approvalForm}>
                <TextInput
                  value={reviewNotes}
                  onChangeText={setReviewNotes}
                  placeholder="Catatan approval / alasan minta hitung ulang..."
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.surfaceAlt,
                      borderColor: colors.border,
                      borderWidth: colors.borderWidth,
                      color: colors.text,
                    },
                  ]}
                  multiline
                />
                <FieldButton
                  label="Setujui & Commit Batch ke Stok"
                  variant="success"
                  loading={reviewingAction === 'approve'}
                  disabled={reviewingAction !== null}
                  icon={<Ionicons name="checkmark-done-outline" size={20} color="#ffffff" />}
                  onPress={handleApprove}
                />
                <View style={styles.fieldActionsRow}>
                  <FieldButton
                    label="Minta Hitung Ulang"
                    variant="outline"
                    compact
                    style={styles.flex}
                    loading={reviewingAction === 'reopen'}
                    disabled={reviewingAction !== null}
                    onPress={() => handleReject(true)}
                  />
                  <FieldButton
                    label="Tolak Permanen"
                    variant="danger"
                    compact
                    style={styles.flex}
                    loading={reviewingAction === 'reject'}
                    disabled={reviewingAction !== null}
                    onPress={() => handleReject(false)}
                  />
                </View>
              </View>
            ) : (
              <View
                style={[
                  styles.infoBanner,
                  { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder },
                ]}
              >
                <Ionicons name="time-outline" size={18} color={colors.warning} />
                <Text style={[styles.infoBannerText, { color: colors.warning }]}>
                  Sesi ini menunggu persetujuan Admin atau Owner. Stok gudang belum berubah hingga
                  disetujui.
                </Text>
              </View>
            )}
          </View>
        ) : null}

        {/* 3. Pencarian & Filter Daftar Varian */}
        <View
          style={[
            styles.searchBox,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          <Ionicons name="search-outline" size={18} color={colors.textMuted} />
          <TextInput
            value={itemSearch}
            onChangeText={setItemSearch}
            placeholder="Cari nama produk, varian, SKU, atau barcode..."
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.text }]}
          />
          {itemSearch ? (
            <Pressable onPress={() => setItemSearch('')} hitSlop={8}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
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
              { key: 'all', label: `Semua (${session.total_items})` },
              { key: 'uncounted', label: `Belum (${session.uncounted_items})` },
              { key: 'counted', label: `Sudah (${session.counted_items})` },
              ...(!session.is_blind_masked
                ? [{ key: 'variance', label: `Selisih (${session.items_with_variance ?? 0})` }]
                : []),
            ] as Array<{ key: ItemFilter; label: string }>
          ).map((f) => {
            const active = itemFilter === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setItemFilter(f.key);
                }}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: active ? colors.primary : colors.surface,
                    borderColor: active ? colors.primary : colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterChipText,
                    { color: active ? colors.primaryText : colors.text },
                  ]}
                >
                  {f.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* 4. Daftar Item Varian */}
        {filteredItems.length === 0 ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
                alignItems: 'center',
                paddingVertical: 24,
              },
            ]}
          >
            <Ionicons name="cube-outline" size={30} color={colors.textMuted} />
            <Text style={[styles.mutedText, { color: colors.textSecondary, marginTop: 6 }]}>
              {session.total_items === 0
                ? 'Belum ada varian di sesi ini. Tekan "Scan Barcode" atau "Tambah Varian" untuk memulai.'
                : 'Tidak ada item yang cocok dengan filter.'}
            </Text>
          </View>
        ) : (
          <View style={styles.itemsStack}>
            {filteredItems.map((it) => {
              const isCounted = it.counted_qty_base !== null;
              const isFlagged = Boolean(it.requires_approval);
              const isBelowReserved = Boolean(it.below_live_reserved);
              const breakdownLabel =
                Array.isArray(it.count_breakdown) && it.count_breakdown.length > 0
                  ? it.count_breakdown
                      .map((b) => `${formatQty(b.qty_unit)} ${b.unit_name}`)
                      .join(' + ')
                  : null;

              return (
                <Pressable
                  key={it.id}
                  disabled={!isInProgress || !canAdjustStock}
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    setSelectedItem(it);
                  }}
                  style={({ pressed }) => [
                    styles.itemCard,
                    {
                      backgroundColor: colors.surface,
                      borderColor: isBelowReserved || isFlagged
                        ? colors.dangerBorder
                        : isCounted
                          ? colors.successBorder
                          : colors.border,
                      borderWidth: colors.borderWidth,
                      opacity: pressed ? 0.88 : 1,
                    },
                  ]}
                >
                  <View style={styles.rowBetween}>
                    <View style={styles.flex}>
                      <Text style={[styles.itemName, { color: colors.text }]} numberOfLines={2}>
                        {it.product_name}
                      </Text>
                      <Text style={[styles.itemSub, { color: colors.textSecondary }]}>
                        {it.variant_name} • {it.variant_sku}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.countedPill,
                        {
                          backgroundColor: isCounted ? colors.successSoft : colors.surfaceAlt,
                          borderColor: isCounted ? colors.successBorder : colors.border,
                        },
                      ]}
                    >
                      <Ionicons
                        name={isCounted ? 'checkmark-circle' : 'ellipse-outline'}
                        size={14}
                        color={isCounted ? colors.success : colors.textMuted}
                      />
                      <Text
                        style={[
                          styles.countedPillText,
                          { color: isCounted ? colors.success : colors.textMuted },
                        ]}
                      >
                        {isCounted
                          ? `${formatQty(it.counted_qty_base!)} ${it.base_unit}`
                          : 'Belum dihitung'}
                      </Text>
                    </View>
                  </View>

                  {breakdownLabel ? (
                    <Text style={[styles.breakdownText, { color: colors.primary }]}>
                      Rincian: {breakdownLabel}
                    </Text>
                  ) : null}

                  {it.location_note ? (
                    <Text style={[styles.metaSmall, { color: colors.textMuted }]}>
                      Lokasi: {it.location_note}
                    </Text>
                  ) : null}

                  {/* Kolom sistem & selisih — hanya muncul jika tidak di-mask Blind Count */}
                  {!session.is_blind_masked && it.system_stock_snapshot !== null ? (
                    <View
                      style={[
                        styles.varianceStrip,
                        { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                      ]}
                    >
                      <Text style={[styles.varChip, { color: colors.textSecondary }]}>
                        Sistem: {formatQty(it.system_stock_snapshot)}
                      </Text>
                      {it.live_current_stock !== null &&
                      it.live_current_stock !== it.system_stock_snapshot ? (
                        <Text style={[styles.varChip, { color: colors.info }]}>
                          Live: {formatQty(it.live_current_stock)}
                        </Text>
                      ) : null}
                      {it.variance_qty !== null ? (
                        <Text
                          style={[
                            styles.varChipBold,
                            {
                              color:
                                it.variance_qty === 0
                                  ? colors.success
                                  : isFlagged
                                    ? colors.danger
                                    : colors.warning,
                            },
                          ]}
                        >
                          Selisih: {it.variance_qty > 0 ? '+' : ''}
                          {formatQty(it.variance_qty)}
                          {it.variance_pct !== null ? ` (${it.variance_pct}%)` : ''}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}

                  {isBelowReserved ? (
                    <Text style={[styles.warningLine, { color: colors.danger }]}>
                      ⚠ Di bawah stok titipan aktif ({formatQty(it.live_reserved_stock ?? 0)}{' '}
                      {it.base_unit})
                    </Text>
                  ) : isFlagged ? (
                    <Text style={[styles.warningLine, { color: colors.warning }]}>
                      ⚠ Melewati ambang batas — butuh approval Admin/Owner
                    </Text>
                  ) : null}

                  {isCompleted && it.committed_stock_change !== null ? (
                    <Text style={[styles.metaSmall, { color: colors.success }]}>
                      Dicommit: {formatQty(it.committed_previous_stock ?? 0)} →{' '}
                      {formatQty(it.committed_new_stock ?? 0)} {it.base_unit} (
                      {it.committed_stock_change >= 0 ? '+' : ''}
                      {formatQty(it.committed_stock_change)})
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        )}

        {/* 5. Footer Aksi Submit / Batal */}
        {isInProgress && canAdjustStock ? (
          <View style={styles.footerActions}>
            <FieldButton
              label={
                session.counted_items > 0
                  ? `Selesaikan & Submit (${session.counted_items} Varian)`
                  : 'Hitung Minimal 1 Varian untuk Submit'
              }
              disabled={session.counted_items === 0}
              icon={<Ionicons name="cloud-upload-outline" size={20} color={colors.primaryText} />}
              onPress={() => {
                triggerFieldFeedback('tap');
                setSubmitModalOpen(true);
              }}
            />
            <FieldButton
              label="Batalkan Sesi Opname"
              variant="outline"
              loading={cancelling}
              onPress={handleCancelSession}
            />
          </View>
        ) : null}
      </ScrollView>

      {/* Modal Hitung Fisik Item */}
      <OpnameCountModal
        visible={Boolean(selectedItem)}
        sessionId={session.id}
        sessionCode={session.session_code}
        item={selectedItem}
        isBlindMasked={session.is_blind_masked}
        onClose={() => setSelectedItem(null)}
        onSaved={(updated) => void syncSessionCache(updated)}
        onQueuedOffline={(variantId, countedQtyBase, breakdown, locNote, noteText) => {
          // Perbarui optimistik cache sesi agar progres hitung tetap terlihat saat offline
          const nextItems = session.items.map((it) =>
            it.variant_id === variantId
              ? {
                  ...it,
                  counted_qty_base: countedQtyBase,
                  count_breakdown: breakdown,
                  location_note: locNote,
                  notes: noteText,
                  counted_at: new Date().toISOString(),
                }
              : it
          );
          const countedCount = nextItems.filter((it) => it.counted_qty_base !== null).length;
          queryClient.setQueryData(['stock-opname-detail', sessionId], {
            ...session,
            items: nextItems,
            counted_items: countedCount,
            uncounted_items: Math.max(0, nextItems.length - countedCount),
          });
        }}
      />

      {/* Scanner Barcode / QR */}
      <WarehouseBarcodeScanner
        visible={scannerOpen}
        title="Scan Barang untuk Opname"
        subtitle="Scan barcode kemasan atau QR varian untuk langsung mencatat jumlah fisik"
        onClose={() => setScannerOpen(false)}
        onScanned={(res) => void handleBarcodeScanned(res)}
      />

      {/* Modal Tambah Varian Manual */}
      <Modal
        visible={addModalOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setAddModalOpen(false)}
      >
        <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
          <View
            style={[
              styles.modalHeader,
              { backgroundColor: colors.surface, borderBottomColor: colors.border },
            ]}
          >
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              Tambah Varian ke Sesi Opname
            </Text>
            <Pressable onPress={() => setAddModalOpen(false)} style={styles.closeIconBtn}>
              <Ionicons name="close" size={22} color={colors.text} />
            </Pressable>
          </View>

          <View style={styles.addModalBody}>
            <View style={styles.searchSubmitRow}>
              <TextInput
                value={catalogSearch}
                onChangeText={setCatalogSearch}
                onSubmitEditing={() => void handleCatalogSearch()}
                placeholder="Ketik nama barang / SKU / merek..."
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  styles.flex,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                    color: colors.text,
                  },
                ]}
                returnKeyType="search"
              />
              <FieldButton
                label="Cari"
                compact
                loading={catalogSearching}
                onPress={() => void handleCatalogSearch()}
              />
            </View>

            <ScrollView contentContainerStyle={styles.itemsStack}>
              {catalogResults.map((prod) =>
                (prod.variants || []).map((v) => {
                  const alreadyIn = existingVariantIds.has(v.id);
                  return (
                    <Pressable
                      key={v.id}
                      disabled={alreadyIn || addingVariantId !== null}
                      onPress={() => void handleAddVariantFromCatalog(v.id)}
                      style={[
                        styles.itemCard,
                        {
                          backgroundColor: colors.surface,
                          borderColor: colors.border,
                          borderWidth: colors.borderWidth,
                          opacity: alreadyIn ? 0.55 : 1,
                        },
                      ]}
                    >
                      <View style={styles.rowBetween}>
                        <View style={styles.flex}>
                          <Text style={[styles.itemName, { color: colors.text }]}>{prod.name}</Text>
                          <Text style={[styles.itemSub, { color: colors.textSecondary }]}>
                            {v.variant_name} • SKU {v.sku}
                          </Text>
                        </View>
                        {addingVariantId === v.id ? (
                          <ActivityIndicator size="small" color={colors.primary} />
                        ) : (
                          <Text
                            style={[
                              styles.addTag,
                              { color: alreadyIn ? colors.textMuted : colors.primary },
                            ]}
                          >
                            {alreadyIn ? 'Sudah Ada' : '+ Tambah'}
                          </Text>
                        )}
                      </View>
                    </Pressable>
                  );
                })
              )}
            </ScrollView>
          </View>
        </SafeAreaView>
      </Modal>

      {/* Modal Konfirmasi Submit */}
      <Modal
        visible={submitModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setSubmitModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View
            style={[
              styles.confirmCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              Submit Sesi Stock Opname?
            </Text>
            <Text style={[styles.confirmDesc, { color: colors.textSecondary }]}>
              Tercatat {session.counted_items} dari {session.total_items} varian sudah dihitung.
              {session.uncounted_items > 0
                ? `\n\nPerhatian: Masih ada ${session.uncounted_items} varian belum dihitung. Jika dilanjutkan, hanya item yang sudah dihitung yang akan diproses.`
                : ''}
            </Text>

            <TextInput
              value={submitNotes}
              onChangeText={setSubmitNotes}
              placeholder="Catatan submit untuk atasan / audit (opsional)..."
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
              multiline
            />

            <View style={styles.fieldActionsRow}>
              <FieldButton
                label="Kembali"
                variant="outline"
                compact
                style={styles.flex}
                disabled={submittingSession}
                onPress={() => setSubmitModalOpen(false)}
              />
              <FieldButton
                label={session.uncounted_items > 0 ? 'Submit Sebagian' : 'Ya, Submit'}
                compact
                style={styles.flex}
                loading={submittingSession}
                onPress={() => void handleSubmitSession(session.uncounted_items > 0)}
              />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1 },
  centerScreen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  content: { padding: 16, gap: 12, paddingBottom: 36 },
  card: { borderRadius: RADII.lg, padding: 14, gap: 10 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  codeText: { fontSize: 13, fontWeight: '800' },
  badge: { borderRadius: RADII.pill, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 3 },
  badgeText: { fontSize: 11, fontWeight: '800' },
  sessionTitle: { fontSize: 17, fontWeight: '800' },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  metaSub: { fontSize: 13 },
  metaSmall: { fontSize: 12, marginTop: 2 },
  mutedText: { fontSize: 13, textAlign: 'center' },
  errorTitle: { fontSize: 17, fontWeight: '800' },
  infoBanner: {
    borderRadius: RADII.md,
    borderWidth: 1,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  bannerTitle: { fontSize: 12, fontWeight: '800', marginBottom: 2 },
  infoBannerText: { flex: 1, fontSize: 12, fontWeight: '600', lineHeight: 17 },
  progressSection: { gap: 6 },
  progressLabel: { fontSize: 13, fontWeight: '700' },
  progressSub: { fontSize: 12, fontWeight: '600' },
  progressTrack: { height: 8, borderRadius: RADII.pill, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: RADII.pill },
  fieldActionsRow: { flexDirection: 'row', gap: 8 },
  statGrid: { flexDirection: 'row', gap: 8 },
  statTile: { flex: 1, borderRadius: RADII.md, padding: 10, alignItems: 'center' },
  statLabel: { fontSize: 11, fontWeight: '700', textAlign: 'center' },
  statVal: { fontSize: 18, fontWeight: '900', marginTop: 2 },
  hppBox: {
    borderRadius: RADII.md,
    borderWidth: 1,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  hppLabel: { fontSize: 11, fontWeight: '700' },
  hppValue: { fontSize: 16, fontWeight: '800', marginTop: 2 },
  approvalForm: { gap: 10, marginTop: 4 },
  searchBox: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 8 },
  filterRow: { gap: 8, paddingVertical: 2 },
  filterChip: {
    minHeight: 36,
    borderRadius: RADII.pill,
    paddingHorizontal: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  filterChipText: { fontSize: 12, fontWeight: '700' },
  itemsStack: { gap: 8 },
  itemCard: { borderRadius: RADII.lg, padding: 12, gap: 6 },
  itemName: { fontSize: 14, fontWeight: '800' },
  itemSub: { fontSize: 12, marginTop: 2 },
  countedPill: {
    borderRadius: RADII.pill,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  countedPillText: { fontSize: 12, fontWeight: '800' },
  breakdownText: { fontSize: 12, fontWeight: '700' },
  varianceStrip: {
    borderRadius: RADII.md,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  varChip: { fontSize: 12, fontWeight: '600' },
  varChipBold: { fontSize: 12, fontWeight: '800' },
  warningLine: { fontSize: 12, fontWeight: '700' },
  footerActions: { gap: 10, marginTop: 6 },
  input: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  modalTitle: { fontSize: 16, fontWeight: '800' },
  closeIconBtn: {
    width: MIN_TOUCH_SIZE,
    height: MIN_TOUCH_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addModalBody: { flex: 1, padding: 16, gap: 12 },
  searchSubmitRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  addTag: { fontSize: 13, fontWeight: '800' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    padding: 20,
  },
  confirmCard: { borderRadius: RADII.xl, padding: 18, gap: 12 },
  confirmDesc: { fontSize: 13, lineHeight: 19 },
});

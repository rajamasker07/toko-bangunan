import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { mobileApi } from '../../src/services/apiClient';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { MIN_TOUCH_SIZE, RADII } from '../../src/theme/tokens';
import { triggerFieldFeedback } from '../../src/utils/feedback';
import { canApproveOpname } from '../../src/utils/rbac';
import { formatQty, parseDecimal } from '../../src/utils/decimal';
import type {
  OpnameApprovalConfig,
  StockOpnameScopeType,
  StockOpnameStatus,
} from '../../src/types';

type FilterTab = 'ACTIVE' | 'PENDING_APPROVAL' | 'IN_PROGRESS' | 'COMPLETED' | 'ALL';

const FILTER_TABS: Array<{ key: FilterTab; label: string }> = [
  { key: 'ACTIVE', label: 'Aktif' },
  { key: 'PENDING_APPROVAL', label: 'Approval' },
  { key: 'IN_PROGRESS', label: 'Berlangsung' },
  { key: 'COMPLETED', label: 'Selesai' },
  { key: 'ALL', label: 'Semua' },
];

function getStatusMeta(status: StockOpnameStatus) {
  switch (status) {
    case 'IN_PROGRESS':
      return { label: 'Berlangsung', tone: 'info' as const };
    case 'PENDING_APPROVAL':
      return { label: 'Menunggu Approval', tone: 'warning' as const };
    case 'COMPLETED':
      return { label: 'Selesai / Commit', tone: 'success' as const };
    case 'REJECTED':
      return { label: 'Ditolak', tone: 'danger' as const };
    case 'CANCELLED':
      return { label: 'Dibatalkan', tone: 'muted' as const };
    default:
      return { label: status, tone: 'muted' as const };
  }
}

function getScopeLabel(scope: StockOpnameScopeType, categoryName?: string | null, zoneName?: string | null) {
  switch (scope) {
    case 'CATEGORY':
      return categoryName ? `Kategori: ${categoryName}` : 'Per Kategori';
    case 'ZONE':
      return zoneName ? `Zona: ${zoneName}` : 'Per Zona';
    case 'LOW_STOCK':
      return 'Stok Menipis / Habis';
    case 'CUSTOM':
      return 'Pilihan Manual';
    default:
      return scope;
  }
}

export default function StockOpnameListScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user, permissions, can } = useAuth();
  const { activeSiteId } = useActiveSite();
  const { colors } = useAppTheme();

  const canAdjustStock = can('stock:adjust');
  const isApprover = canApproveOpname(permissions, user?.role);

  const [statusFilter, setStatusFilter] = useState<FilterTab>('ACTIVE');
  const [searchText, setSearchText] = useState('');
  const [fabExpanded, setFabExpanded] = useState(true);
  const lastScrollY = useRef(0);

  const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = e.nativeEvent.contentOffset.y;
    const prev = lastScrollY.current;
    if (y > prev + 10 && y > 32 && fabExpanded) {
      setFabExpanded(false);
    } else if ((y < prev - 8 || y <= 10) && !fabExpanded) {
      setFabExpanded(true);
    }
    lastScrollY.current = y;
  };

  // Modal pengaturan ambang batas approval khusus Admin / Owner
  const [configModalOpen, setConfigModalOpen] = useState(false);
  const [absQtyInput, setAbsQtyInput] = useState('10');
  const [pctInput, setPctInput] = useState('10');
  const [alwaysApprove, setAlwaysApprove] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  const {
    data: summary,
    isFetching: summaryFetching,
    refetch: refetchSummary,
  } = useQuery({
    queryKey: ['stock-opnames-summary'],
    queryFn: () => mobileApi.getOpnameSummary(),
  });

  const {
    data: listData,
    isLoading: listLoading,
    isFetching: listFetching,
    refetch: refetchList,
  } = useQuery({
    queryKey: ['stock-opnames-list', statusFilter, searchText.trim(), activeSiteId],
    queryFn: () =>
      mobileApi.getOpnameSessions({
        status: statusFilter,
        siteId: activeSiteId || undefined,
        search: searchText.trim() || undefined,
        limit: 50,
      }),
  });

  const sessions = useMemo(() => listData?.items || [], [listData?.items]);

  const handleRefresh = () => {
    void refetchSummary();
    void refetchList();
  };

  const openConfigModal = () => {
    const cfg: OpnameApprovalConfig = summary?.approval_config || {
      abs_qty_threshold: 10,
      pct_threshold: 10,
      always_require_approval: false,
    };
    setAbsQtyInput(String(cfg.abs_qty_threshold));
    setPctInput(String(cfg.pct_threshold));
    setAlwaysApprove(Boolean(cfg.always_require_approval));
    triggerFieldFeedback('tap');
    setConfigModalOpen(true);
  };

  const handleSaveConfig = async () => {
    if (savingConfig) return;
    const absVal = parseDecimal(absQtyInput, Number.NaN);
    const pctVal = parseDecimal(pctInput, Number.NaN);
    if (!Number.isFinite(absVal) || absVal < 0) {
      Alert.alert('Input Tidak Valid', 'Ambang batas selisih qty harus berupa angka >= 0.');
      return;
    }
    if (!Number.isFinite(pctVal) || pctVal < 0 || pctVal > 1000) {
      Alert.alert('Input Tidak Valid', 'Ambang batas persentase selisih harus antara 0 hingga 1000%.');
      return;
    }

    setSavingConfig(true);
    try {
      await mobileApi.updateOpnameConfig({
        abs_qty_threshold: absVal,
        pct_threshold: pctVal,
        always_require_approval: alwaysApprove,
      });
      triggerFieldFeedback('success');
      setConfigModalOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['stock-opnames-summary'] });
      Alert.alert('Berhasil', 'Ambang batas approval stock opname telah diperbarui.');
    } catch (err: any) {
      triggerFieldFeedback('error');
      Alert.alert('Gagal Menyimpan', err?.message || 'Tidak dapat menyimpan konfigurasi approval.');
    } finally {
      setSavingConfig(false);
    }
  };

  const getToneColors = (tone: 'info' | 'warning' | 'success' | 'danger' | 'muted') => {
    switch (tone) {
      case 'info':
        return { bg: colors.infoSoft, border: colors.infoBorder, text: colors.info };
      case 'warning':
        return { bg: colors.warningSoft, border: colors.warningBorder, text: colors.warning };
      case 'success':
        return { bg: colors.successSoft, border: colors.successBorder, text: colors.success };
      case 'danger':
        return { bg: colors.dangerSoft, border: colors.dangerBorder, text: colors.danger };
      default:
        return { bg: colors.surfaceAlt, border: colors.border, text: colors.textMuted };
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={(summaryFetching || listFetching) && !listLoading}
            onRefresh={handleRefresh}
            tintColor={colors.primary}
          />
        }
      >
        {/* 1. Ringkasan KPI Sesi Opname */}
        <View style={styles.kpiRow}>
          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setStatusFilter('IN_PROGRESS');
            }}
            style={[
              styles.kpiCard,
              {
                backgroundColor: colors.infoSoft,
                borderColor: colors.infoBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiValue, { color: colors.info }]}>
              {summary?.in_progress_count ?? 0}
            </Text>
            <Text style={[styles.kpiLabel, { color: colors.info }]}>Sedang Dihitung</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setStatusFilter('PENDING_APPROVAL');
            }}
            style={[
              styles.kpiCard,
              {
                backgroundColor:
                  (summary?.pending_approval_count ?? 0) > 0
                    ? colors.warningSoft
                    : colors.surface,
                borderColor:
                  (summary?.pending_approval_count ?? 0) > 0
                    ? colors.warningBorder
                    : colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text
              style={[
                styles.kpiValue,
                {
                  color:
                    (summary?.pending_approval_count ?? 0) > 0
                      ? colors.warning
                      : colors.text,
                },
              ]}
            >
              {summary?.pending_approval_count ?? 0}
            </Text>
            <Text
              style={[
                styles.kpiLabel,
                {
                  color:
                    (summary?.pending_approval_count ?? 0) > 0
                      ? colors.warning
                      : colors.textSecondary,
                },
              ]}
            >
              Menunggu Approval
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerFieldFeedback('tap');
              setStatusFilter('COMPLETED');
            }}
            style={[
              styles.kpiCard,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.successBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiValue, { color: colors.success }]}>
              {summary?.completed_today_count ?? 0}
            </Text>
            <Text style={[styles.kpiLabel, { color: colors.success }]}>Selesai Hari Ini</Text>
          </Pressable>
        </View>

        {/* Pintasan Quick Opname 1 Item (Issue #69) */}
        <Pressable
          onPress={() => {
            triggerFieldFeedback('tap');
            router.push('/opname/quick' as any);
          }}
          style={[
            styles.configBar,
            {
              backgroundColor: colors.warningSoft,
              borderColor: colors.warningBorder,
              borderWidth: colors.borderWidth,
              marginBottom: 10,
            },
          ]}
        >
          <Ionicons name="flash-outline" size={20} color={colors.warning} />
          <View style={styles.flex}>
            <Text style={[styles.configTitle, { color: colors.text }]}>
              Quick Opname 1 Item
            </Text>
            <Text style={[styles.configSub, { color: colors.textSecondary }]}>
              Cek cepat & verifikasi stok Belum Opname tanpa sesi panjang
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.warning} />
        </Pressable>

        {/* 2. Konfigurasi Threshold (Admin / Owner) */}
        {isApprover ? (
          <View style={styles.topActions}>
            <Pressable
              onPress={openConfigModal}
              style={[
                styles.configBar,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons name="options-outline" size={18} color={colors.primary} />
              <View style={styles.flex}>
                <Text style={[styles.configTitle, { color: colors.text }]}>
                  Ambang Batas Approval Selisih
                </Text>
                <Text style={[styles.configSub, { color: colors.textSecondary }]}>
                  {summary?.approval_config?.always_require_approval
                    ? 'Semua opname staf gudang wajib approval'
                    : `|Selisih| >= ${summary?.approval_config?.abs_qty_threshold ?? 10} unit atau >= ${summary?.approval_config?.pct_threshold ?? 10}%`}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
            </Pressable>
          </View>
        ) : null}

        {/* 3. Pencarian & Filter Status */}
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
            value={searchText}
            onChangeText={setSearchText}
            placeholder="Cari kode OPN-..., judul, kategori, atau zona..."
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.text }]}
          />
          {searchText ? (
            <Pressable onPress={() => setSearchText('')} hitSlop={8}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {FILTER_TABS.map((tab) => {
            const active = statusFilter === tab.key;
            return (
              <Pressable
                key={tab.key}
                onPress={() => {
                  triggerFieldFeedback('tap');
                  setStatusFilter(tab.key);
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
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* 4. Daftar Kartu Sesi Opname */}
        {listLoading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={[styles.emptyText, { color: colors.textMuted }]}>
              Memuat daftar sesi stock opname...
            </Text>
          </View>
        ) : sessions.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="clipboard-outline" size={34} color={colors.textMuted} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              Belum Ada Sesi Opname
            </Text>
            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
              Buat sesi baru berdasarkan kategori, zona gudang, atau stok menipis untuk mulai
              penghitungan terstruktur.
            </Text>
          </View>
        ) : (
          <View style={styles.listStack}>
            {sessions.map((s) => {
              const statusMeta = getStatusMeta(s.status);
              const tone = getToneColors(statusMeta.tone);
              const progressPct =
                s.total_items > 0 ? Math.min(100, Math.round((s.counted_items / s.total_items) * 100)) : 0;

              return (
                <Pressable
                  key={s.id}
                  onPress={() => {
                    triggerFieldFeedback('tap');
                    router.push(`/opname/${s.id}` as any);
                  }}
                  style={({ pressed }) => [
                    styles.sessionCard,
                    {
                      backgroundColor: colors.surface,
                      borderColor:
                        s.status === 'PENDING_APPROVAL' ? colors.warningBorder : colors.border,
                      borderWidth: colors.borderWidth,
                      opacity: pressed ? 0.88 : 1,
                    },
                  ]}
                >
                  <View style={styles.sessionTop}>
                    <Text style={[styles.sessionCode, { color: colors.primary }]}>
                      {s.session_code}
                    </Text>
                    <View
                      style={[
                        styles.statusBadge,
                        { backgroundColor: tone.bg, borderColor: tone.border },
                      ]}
                    >
                      <Text style={[styles.statusBadgeText, { color: tone.text }]}>
                        {statusMeta.label}
                      </Text>
                    </View>
                  </View>

                  <Text style={[styles.sessionTitle, { color: colors.text }]} numberOfLines={2}>
                    {s.title}
                  </Text>

                  <View style={styles.metaTagsRow}>
                    <View
                      style={[
                        styles.metaTag,
                        { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                      ]}
                    >
                      <Ionicons name="grid-outline" size={12} color={colors.textSecondary} />
                      <Text style={[styles.metaTagText, { color: colors.textSecondary }]}>
                        {getScopeLabel(s.scope_type, s.category_name, s.zone_name)}
                      </Text>
                    </View>

                    {s.is_blind_count ? (
                      <View
                        style={[
                          styles.metaTag,
                          { backgroundColor: colors.infoSoft, borderColor: colors.infoBorder },
                        ]}
                      >
                        <Ionicons name="eye-off-outline" size={12} color={colors.info} />
                        <Text style={[styles.metaTagText, { color: colors.info }]}>
                          Blind Count
                        </Text>
                      </View>
                    ) : null}

                    {s.items_requiring_approval !== null && s.items_requiring_approval > 0 ? (
                      <View
                        style={[
                          styles.metaTag,
                          { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder },
                        ]}
                      >
                        <Ionicons name="warning-outline" size={12} color={colors.danger} />
                        <Text style={[styles.metaTagText, { color: colors.danger }]}>
                          {s.items_requiring_approval} Selisih Besar
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  {/* Progress Bar */}
                  <View style={styles.progressWrap}>
                    <View style={styles.progressHeader}>
                      <Text style={[styles.progressLabel, { color: colors.textSecondary }]}>
                        Progres Hitung: {s.counted_items} / {s.total_items} varian ({progressPct}%)
                      </Text>
                      {s.items_with_variance !== null ? (
                        <Text style={[styles.progressVar, { color: colors.textMuted }]}>
                          {s.items_with_variance} selisih
                        </Text>
                      ) : null}
                    </View>
                    <View style={[styles.progressTrack, { backgroundColor: colors.surfaceAlt }]}>
                      <View
                        style={[
                          styles.progressFill,
                          {
                            width: `${progressPct}%`,
                            backgroundColor:
                              s.status === 'COMPLETED'
                                ? colors.success
                                : s.status === 'PENDING_APPROVAL'
                                  ? colors.warning
                                  : colors.primary,
                          },
                        ]}
                      />
                    </View>
                  </View>

                  <View style={styles.sessionFooter}>
                    <Text style={[styles.footerMeta, { color: colors.textMuted }]}>
                      Dibuat: {s.created_by_name}
                      {s.submitted_by_name ? ` • Submit: ${s.submitted_by_name}` : ''}
                    </Text>
                    <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}
      </ScrollView>

      {canAdjustStock ? (
        <Pressable
          onPress={() => {
            triggerFieldFeedback('tap');
            router.push('/opname/create' as any);
          }}
          accessibilityLabel="Mulai sesi opname baru"
          style={({ pressed }) => [
            styles.fab,
            fabExpanded ? styles.fabExpanded : styles.fabShrunk,
            {
              backgroundColor: colors.primary,
              opacity: pressed ? 0.9 : 1,
              transform: [{ scale: pressed ? 0.96 : 1 }],
            },
          ]}
        >
          <Ionicons name="add" size={24} color={colors.primaryText} />
          {fabExpanded ? (
            <Text style={[styles.fabLabel, { color: colors.primaryText }]}>Sesi Opname</Text>
          ) : null}
        </Pressable>
      ) : null}

      {/* Modal Pengaturan Ambang Batas Approval (Admin / Owner) */}
      <Modal
        visible={configModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setConfigModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              Ambang Batas Approval Selisih
            </Text>
            <Text style={[styles.modalDesc, { color: colors.textSecondary }]}>
              Sesi opname yang disubmit staf gudang akan masuk antrean approval jika salah satu
              batas di bawah terlewati.
            </Text>

            <View style={styles.switchRow}>
              <View style={styles.flex}>
                <Text style={[styles.fieldLabel, { color: colors.text }]}>
                  Wajib Approval Semua Sesi Staf Gudang
                </Text>
                <Text style={[styles.fieldHint, { color: colors.textMuted }]}>
                  Jika aktif, semua sesi staf gudang selalu melewati review Admin/Owner.
                </Text>
              </View>
              <Switch
                value={alwaysApprove}
                onValueChange={setAlwaysApprove}
                trackColor={{ false: colors.border, true: colors.primary }}
              />
            </View>

            <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 10 }]}>
              Batas Selisih Absolut (Satuan Dasar)
            </Text>
            <TextInput
              value={absQtyInput}
              onChangeText={setAbsQtyInput}
              keyboardType="decimal-pad"
              placeholder="10"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.modalInput,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
            />

            <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 10 }]}>
              Batas Selisih Persentase (%)
            </Text>
            <TextInput
              value={pctInput}
              onChangeText={setPctInput}
              keyboardType="decimal-pad"
              placeholder="10"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.modalInput,
                {
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: colors.borderWidth,
                  color: colors.text,
                },
              ]}
            />

            <View style={styles.modalActions}>
              <FieldButton
                label="Batal"
                variant="outline"
                compact
                style={styles.flex}
                disabled={savingConfig}
                onPress={() => setConfigModalOpen(false)}
              />
              <FieldButton
                label="Simpan"
                compact
                style={styles.flex}
                loading={savingConfig}
                onPress={handleSaveConfig}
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
  content: { padding: 16, gap: 12, paddingBottom: 96 },
  fab: {
    position: 'absolute',
    right: 18,
    bottom: 22,
    height: 54,
    borderRadius: 27,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 7,
  },
  fabExpanded: {
    paddingHorizontal: 18,
    gap: 6,
  },
  fabShrunk: {
    width: 54,
    paddingHorizontal: 0,
  },
  fabLabel: {
    fontSize: 14,
    fontWeight: '800',
  },
  kpiRow: { flexDirection: 'row', gap: 8 },
  kpiCard: {
    flex: 1,
    borderRadius: RADII.lg,
    padding: 12,
    alignItems: 'center',
  },
  kpiValue: { fontSize: 22, fontWeight: '900' },
  kpiLabel: { fontSize: 11, fontWeight: '700', marginTop: 2, textAlign: 'center' },
  topActions: { gap: 8 },
  configBar: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  configTitle: { fontSize: 13, fontWeight: '800' },
  configSub: { fontSize: 12, marginTop: 1 },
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
    minHeight: 38,
    borderRadius: RADII.pill,
    paddingHorizontal: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  filterChipText: { fontSize: 13, fontWeight: '700' },
  centerBox: { paddingVertical: 40, alignItems: 'center', gap: 10 },
  emptyCard: {
    borderRadius: RADII.lg,
    padding: 24,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { fontSize: 16, fontWeight: '800' },
  emptyText: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
  listStack: { gap: 10 },
  sessionCard: {
    borderRadius: RADII.lg,
    padding: 14,
    gap: 8,
  },
  sessionTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sessionCode: { fontSize: 13, fontWeight: '800' },
  statusBadge: {
    borderRadius: RADII.pill,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  statusBadgeText: { fontSize: 11, fontWeight: '800' },
  sessionTitle: { fontSize: 16, fontWeight: '800' },
  metaTagsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  metaTag: {
    borderRadius: RADII.pill,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  metaTagText: { fontSize: 11, fontWeight: '700' },
  progressWrap: { gap: 5, marginTop: 2 },
  progressHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  progressLabel: { fontSize: 12, fontWeight: '700' },
  progressVar: { fontSize: 12, fontWeight: '700' },
  progressTrack: {
    height: 8,
    borderRadius: RADII.pill,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: RADII.pill,
  },
  sessionFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  footerMeta: { fontSize: 12 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    borderRadius: RADII.xl,
    padding: 18,
    gap: 6,
  },
  modalTitle: { fontSize: 17, fontWeight: '800' },
  modalDesc: { fontSize: 13, lineHeight: 18, marginBottom: 6 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 6,
  },
  fieldLabel: { fontSize: 13, fontWeight: '700' },
  fieldHint: { fontSize: 12, marginTop: 2 },
  modalInput: {
    minHeight: MIN_TOUCH_SIZE,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    fontSize: 15,
    fontWeight: '700',
    marginTop: 4,
  },
  modalActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
});

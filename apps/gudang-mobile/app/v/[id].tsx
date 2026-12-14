import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { useActiveSite } from '../../src/context/ActiveSiteContext';
import { useAppTheme } from '../../src/context/ThemeContext';
import { useOfflineSync } from '../../src/context/OfflineSyncContext';
import { useWarehouseKeepAwake } from '../../src/hooks/useWarehouseKeepAwake';
import { isNetworkOfflineError, mobileApi } from '../../src/services/apiClient';
import { catalogRepository } from '../../src/offline/catalogRepository';
import { formatQty, parseDecimal } from '../../src/utils/decimal';
import { getVariantSiteStock } from '../../src/utils/siteStock';
import { convertFromUnit } from '../../src/utils/unitConversion';
import { MultiUnitCalculator } from '../../src/components/variant/MultiUnitCalculator';
import { LogisticsEstimateCard } from '../../src/components/variant/LogisticsEstimateCard';
import { VariantVelocityCard } from '../../src/components/variant/VariantVelocityCard';
import {
  StockOperationModal,
  type StockOperationTab,
} from '../../src/components/operations/StockOperationModal';
import { QuickBindBarcodeModal } from '../../src/components/operations/QuickBindBarcodeModal';
import { VariantLocationsModal } from '../../src/components/operations/VariantLocationsModal';
import { SupplierSalesSheet } from '../../src/components/operations/SupplierSalesSheet';
import { MovementAuditCard } from '../../src/components/audit/MovementAuditCard';
import { FieldButton } from '../../src/components/ui/FieldButton';
import { RADII } from '../../src/theme/tokens';

/**
 * Layar Detail Varian, Kalkulator Multi-Satuan (A2) & Panel Aksi Operasional (B1, D1, E1)
 * sekaligus target Deep Link QR `udsahabat://v/:id` (`bangunjaya://v/:id`).
 */
export default function VariantDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { can, canAny } = useAuth();
  const { activeSiteId, activeSite, openSitePicker } = useActiveSite();
  const { colors } = useAppTheme();
  const { isOffline, outboxItems } = useOfflineSync();
  const [fromLocalMirror, setFromLocalMirror] = useState(false);

  const [calcBaseQty, setCalcBaseQty] = useState<number>(1);
  const [stockModalOpen, setStockModalOpen] = useState(false);
  const [stockModalTab, setStockModalTab] = useState<StockOperationTab>('inbound');
  const [salesSheetOpen, setSalesSheetOpen] = useState(false);
  const [bindBarcodeOpen, setBindBarcodeOpen] = useState(false);
  const [locationsModalOpen, setLocationsModalOpen] = useState(false);
  const [successToast, setSuccessToast] = useState<string | null>(null);

  useWarehouseKeepAwake('variant-detail-screen', true);

  const variantId = typeof id === 'string' ? id : '';

  const pendingVariantOutbox = useMemo(
    () =>
      outboxItems.filter(
        (it) =>
          it.entity_id === variantId &&
          (it.status === 'PENDING' || it.status === 'SYNCING' || it.status === 'CONFLICT')
      ),
    [outboxItems, variantId]
  );

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['variant-detail', variantId, isOffline ? 'offline' : 'online'],
    queryFn: async () => {
      if (isOffline) {
        const local = await catalogRepository.getLocalVariantById(variantId);
        if (local) {
          setFromLocalMirror(true);
          return local;
        }
        throw new Error('Perangkat offline dan varian ini belum ada di cermin katalog lokal.');
      }
      try {
        const live = await mobileApi.getVariantById(variantId);
        setFromLocalMirror(false);
        void catalogRepository.updateVariantStockFromServer(
          live.id,
          parseDecimal(live.current_stock, 0),
          parseDecimal(live.reserved_stock, 0),
          live.site_stocks
        );
        return live;
      } catch (err) {
        if (isNetworkOfflineError(err)) {
          const local = await catalogRepository.getLocalVariantById(variantId);
          if (local) {
            setFromLocalMirror(true);
            return local;
          }
        }
        throw err;
      }
    },
    enabled: Boolean(variantId),
  });

  const canReadMovements = can('stock:read');
  const { data: variantMovementsRes, refetch: refetchMovements } = useQuery({
    queryKey: ['variant-movements', variantId, activeSiteId],
    queryFn: () =>
      mobileApi.getStockMovements({
        variantId,
        siteId: activeSiteId || undefined,
        limit: 5,
        offset: 0,
      }),
    enabled: Boolean(variantId) && canReadMovements && !isOffline,
  });

  const baseUnit = useMemo(() => {
    if (!data?.units?.length) return null;
    return data.units.find((u) => u.is_base_unit) || data.units[0];
  }, [data?.units]);

  const resolvedSiteStock = useMemo(
    () => getVariantSiteStock(data, activeSiteId),
    [data, activeSiteId]
  );

  const currentStock = resolvedSiteStock.currentStock;
  const reservedStock = resolvedSiteStock.reservedStock;
  const availableStock = resolvedSiteStock.availableStock;

  const stockLargestHighlight = useMemo(() => {
    if (!data?.units?.length || !baseUnit) return null;
    return convertFromUnit(availableStock, baseUnit.id, data.units).largestUnitHighlight;
  }, [data?.units, baseUnit, availableStock]);

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.muted, { color: colors.textMuted, marginTop: 12 }]}>
          Memuat detail varian & satuan...
        </Text>
      </View>
    );
  }

  if (error || !data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]}>
        <Ionicons name="alert-circle-outline" size={44} color={colors.danger} />
        <Text style={[styles.errorTitle, { color: colors.danger }]}>
          {(error as Error)?.message || 'Varian tidak ditemukan.'}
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

  const baseUnitName = baseUnit?.unit_name || 'Unit';
  const attributeEntries = Object.entries(data.attributes || {}).filter(
    ([, val]) => val !== null && val !== undefined && String(val).trim() !== ''
  );
  const isUnbarcoded = !data.barcode && !data.product.barcode;
  const isSiteOutOfStock =
    activeSiteId && resolvedSiteStock.hasSiteBreakdown
      ? currentStock <= 0
      : data.is_out_of_stock;
  const isSiteLowStock =
    activeSiteId && resolvedSiteStock.hasSiteBreakdown
      ? !isSiteOutOfStock && currentStock <= parseDecimal(data.min_stock, 0)
      : data.is_low_stock;
  const stockBadgeColor = isSiteOutOfStock
    ? colors.danger
    : isSiteLowStock
      ? colors.warning
      : colors.success;
  const stockBadgeBg = isSiteOutOfStock
    ? colors.dangerSoft
    : isSiteLowStock
      ? colors.warningSoft
      : colors.successSoft;
  const stockBadgeBorder = isSiteOutOfStock
    ? colors.dangerBorder
    : isSiteLowStock
      ? colors.warningBorder
      : colors.successBorder;

  const canAdjustStock = can('stock:adjust');
  const canUpdateProduct = can('products:update');
  const canReadSuppliers = can('suppliers:read');
  const hasSupplier = Boolean(data.product.supplier_id);
  const recentMovements = variantMovementsRes?.items || [];

  const openStockOp = (tab: StockOperationTab) => {
    setSuccessToast(null);
    setStockModalTab(tab);
    setStockModalOpen(true);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !isLoading}
            onRefresh={() => {
              void refetch();
              if (canReadMovements) void refetchMovements();
            }}
            tintColor={colors.primary}
          />
        }
      >
        {/* Indikator Cermin Lokal / Antrean Outbox Tertunda */}
        {fromLocalMirror || pendingVariantOutbox.length > 0 ? (
          <Pressable
            onPress={() => router.push('/sync-queue' as any)}
            style={[
              styles.toastBox,
              {
                backgroundColor: pendingVariantOutbox.some((x) => x.status === 'CONFLICT')
                  ? colors.dangerSoft
                  : colors.warningSoft,
                borderColor: pendingVariantOutbox.some((x) => x.status === 'CONFLICT')
                  ? colors.dangerBorder
                  : colors.warningBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons
              name={
                pendingVariantOutbox.some((x) => x.status === 'CONFLICT')
                  ? 'warning'
                  : 'cloud-offline-outline'
              }
              size={20}
              color={
                pendingVariantOutbox.some((x) => x.status === 'CONFLICT')
                  ? colors.danger
                  : colors.warning
              }
            />
            <Text
              style={[
                styles.toastText,
                {
                  color: pendingVariantOutbox.some((x) => x.status === 'CONFLICT')
                    ? colors.danger
                    : colors.warning,
                },
              ]}
            >
              {pendingVariantOutbox.length > 0
                ? `${pendingVariantOutbox.length} mutasi offline varian ini menunggu sinkronisasi/resolusi — Ketuk untuk tinjau.`
                : 'Menampilkan data dari cermin katalog lokal (mode offline).'}
            </Text>
          </Pressable>
        ) : null}

        {/* Success Feedback Toast */}
        {successToast ? (
          <View
            style={[
              styles.toastBox,
              {
                backgroundColor: colors.successSoft,
                borderColor: colors.successBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="checkmark-circle" size={20} color={colors.success} />
            <Text style={[styles.toastText, { color: colors.success }]}>{successToast}</Text>
          </View>
        ) : null}

        {/* 1. Product & Variant Identity Card */}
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
          <View style={styles.badgesRow}>
            <View
              style={[
                styles.badge,
                { backgroundColor: stockBadgeBg, borderColor: stockBadgeBorder },
              ]}
            >
              <Text style={[styles.badgeText, { color: stockBadgeColor }]}>
                {isSiteOutOfStock
                  ? 'Stok Habis'
                  : isSiteLowStock
                    ? 'Stok Menipis'
                    : 'Stok Aman'}
              </Text>
            </View>
            {isUnbarcoded ? (
              <View
                style={[
                  styles.badge,
                  { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
                ]}
              >
                <Ionicons name="layers-outline" size={12} color={colors.primary} />
                <Text style={[styles.badgeText, { color: colors.primary }]}>
                  Material Curah / Non-Barcode
                </Text>
              </View>
            ) : null}
            {data.product.category_name ? (
              <View
                style={[
                  styles.badge,
                  { backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong },
                ]}
              >
                <Text style={[styles.badgeText, { color: colors.textSecondary }]}>
                  {data.product.category_name}
                </Text>
              </View>
            ) : null}
            {data.product.brand ? (
              <View
                style={[
                  styles.badge,
                  { backgroundColor: colors.surfaceAlt, borderColor: colors.borderStrong },
                ]}
              >
                <Text style={[styles.badgeText, { color: colors.textSecondary }]}>
                  {data.product.brand}
                </Text>
              </View>
            ) : null}
          </View>

          <Text style={[styles.productName, { color: colors.textMuted }]}>
            {data.product.name}
          </Text>
          <Text style={[styles.variantName, { color: colors.text }]}>{data.variant_name}</Text>
          <Text style={[styles.metaLine, { color: colors.textSecondary }]}>
            SKU: {data.sku}
            {data.barcode ? ` • Barcode: ${data.barcode}` : ''}
          </Text>

          {attributeEntries.length > 0 ? (
            <View style={styles.attrRow}>
              {attributeEntries.map(([k, v]) => (
                <View
                  key={k}
                  style={[
                    styles.attrPill,
                    { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                  ]}
                >
                  <Text style={[styles.attrText, { color: colors.textSecondary }]}>
                    {k}: <Text style={{ color: colors.text, fontWeight: '800' }}>{String(v)}</Text>
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>

        {/* 1b. Kecepatan Habis & Estimasi Sisa Hari (Issue #23) */}
        <VariantVelocityCard variantId={data.id} />

        {/* 2b. Lokasi Rak / Zona Gudang (Relasi Many-to-Many — Issue #18) */}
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
          <View style={styles.locationHeaderRow}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Ionicons name="location-outline" size={18} color={colors.primary} />
              <Text style={[styles.locationSectionTitle, { color: colors.text }]}>
                Lokasi Rak / Zona Gudang
              </Text>
            </View>
            {canAny(['stock:adjust', 'products:update', 'master:write']) ? (
              <Pressable
                onPress={() => setLocationsModalOpen(true)}
                style={[
                  styles.locationEditBtn,
                  { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
                ]}
              >
                <Ionicons name="swap-horizontal-outline" size={14} color={colors.primary} />
                <Text style={[styles.locationEditBtnText, { color: colors.primary }]}>
                  Atur / Pindah
                </Text>
              </Pressable>
            ) : null}
          </View>

          {data.locations && data.locations.length > 0 ? (
            <View style={styles.locationChipsWrap}>
              {data.locations.map((loc) => (
                <Pressable
                  key={loc.location_id}
                  onPress={() => router.push(`/locations/${encodeURIComponent(loc.code)}` as any)}
                  style={[
                    styles.locationChip,
                    {
                      backgroundColor: loc.is_primary ? colors.primarySoft : colors.surfaceAlt,
                      borderColor: loc.is_primary ? colors.primaryBorder : colors.border,
                      borderWidth: colors.borderWidth,
                    },
                  ]}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    {loc.is_primary ? (
                      <Ionicons name="star" size={12} color={colors.primary} />
                    ) : (
                      <Ionicons name="location" size={12} color={colors.textSecondary} />
                    )}
                    <Text
                      style={[
                        styles.locationChipCode,
                        { color: loc.is_primary ? colors.primary : colors.text },
                      ]}
                    >
                      {loc.code}
                    </Text>
                    <Ionicons name="chevron-forward" size={13} color={colors.textMuted} />
                  </View>
                  <Text style={[styles.locationChipSub, { color: colors.textSecondary }]}>
                    {loc.name}
                    {loc.placement_note ? ` • ${loc.placement_note}` : ''}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : (
            <Text style={[styles.muted, { color: colors.textMuted }]}>
              Belum ditandai ke rak atau zona mana pun. Ketuk &ldquo;Atur / Pindah&rdquo; untuk
              memetakan posisi barang.
            </Text>
          )}
        </View>

        {/* 2. Stock 3 KPI Cards: Fisik / Ditahan / Bebas Jual */}
        <View style={styles.kpiRow}>
          <View
            style={[
              styles.kpiCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>Fisik</Text>
            <Text style={[styles.kpiValue, { color: colors.text }]}>
              {formatQty(currentStock)}
            </Text>
            <Text style={[styles.kpiUnit, { color: colors.textMuted }]}>{baseUnitName}</Text>
          </View>

          <View
            style={[
              styles.kpiCard,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warningBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text style={[styles.kpiLabel, { color: colors.warning }]}>Ditahan</Text>
            <Text style={[styles.kpiValue, { color: colors.warning }]}>
              {formatQty(reservedStock)}
            </Text>
            <Text style={[styles.kpiUnit, { color: colors.warning }]}>Titipan</Text>
          </View>

          <View
            style={[
              styles.kpiCard,
              {
                backgroundColor: isSiteOutOfStock ? colors.dangerSoft : colors.successSoft,
                borderColor: isSiteOutOfStock ? colors.dangerBorder : colors.successBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Text
              style={[
                styles.kpiLabel,
                { color: isSiteOutOfStock ? colors.danger : colors.success },
              ]}
            >
              Bebas Jual
            </Text>
            <Text
              style={[
                styles.kpiValue,
                { color: isSiteOutOfStock ? colors.danger : colors.success },
              ]}
            >
              {formatQty(availableStock)}
            </Text>
            <Text
              style={[
                styles.kpiUnit,
                { color: isSiteOutOfStock ? colors.danger : colors.success },
              ]}
            >
              {baseUnitName}
            </Text>
          </View>
        </View>

        {Array.isArray(data.site_stocks) && data.site_stocks.length > 0 ? (
          <Pressable
            onPress={openSitePicker}
            style={[
              styles.highlightStrip,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="business-outline" size={16} color={colors.primary} />
            <Text style={[styles.highlightText, { color: colors.textSecondary }]}>
              {activeSite ? `Lokasi Aktif (${activeSite.name}) • ` : 'Stok per Lokasi: '}
              {data.site_stocks
                .map(
                  (s) =>
                    `${s.site_name || s.site_code || 'Lokasi'}: ${formatQty(s.available_stock)}`
                )
                .join(' • ')}
            </Text>
            <Ionicons name="swap-horizontal" size={15} color={colors.primary} />
          </Pressable>
        ) : null}

        {stockLargestHighlight ? (
          <View
            style={[
              styles.highlightStrip,
              {
                backgroundColor: colors.primarySoft,
                borderColor: colors.primaryBorder,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <Ionicons name="cube-outline" size={16} color={colors.primary} />
            <Text style={[styles.highlightText, { color: colors.primary }]}>
              Stok Bebas Jual setara {stockLargestHighlight} (Batas min: {formatQty(data.min_stock)}{' '}
              {baseUnitName})
            </Text>
          </View>
        ) : null}

        {/* 3. Operational Field Actions (B1 Inbound Restock + WA Sales, B2 Quick Bind Barcode, D1 Opname/Rusak/Retur) */}
        {canAdjustStock || canUpdateProduct || (canReadSuppliers && hasSupplier) ? (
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
              Aksi Operasional Gudang
            </Text>
            {canAdjustStock ? (
              <View style={{ gap: 8 }}>
                <FieldButton
                  label="Catat Barang Keluar"
                  variant="danger"
                  compact
                  onPress={() => openStockOp('outbound')}
                  icon={<Ionicons name="exit-outline" size={18} color="#ffffff" />}
                />
                <View style={styles.opsRow}>
                  <FieldButton
                    label="Terima Barang"
                    variant="success"
                    compact
                    style={styles.flexBtn}
                    onPress={() => openStockOp('inbound')}
                    icon={<Ionicons name="arrow-down-circle-outline" size={18} color="#ffffff" />}
                  />
                  <FieldButton
                    label="Opname / Rusak"
                    variant="primary"
                    compact
                    style={styles.flexBtn}
                    onPress={() => openStockOp('opname')}
                    icon={<Ionicons name="clipboard-outline" size={18} color={colors.primaryText} />}
                  />
                </View>
              </View>
            ) : null}

            {canUpdateProduct ? (
              <FieldButton
                label={
                  data.barcode || data.product.barcode
                    ? `Ubah Barcode (${data.barcode || data.product.barcode})`
                    : 'Quick Bind Barcode Kemasan Baru'
                }
                variant="secondary"
                compact
                onPress={() => {
                  setSuccessToast(null);
                  setBindBarcodeOpen(true);
                }}
                icon={<Ionicons name="barcode-outline" size={18} color={colors.text} />}
              />
            ) : null}

            {canReadSuppliers && hasSupplier ? (
              <FieldButton
                label={`Hubungi Sales WA (${data.product.supplier_name || 'Supplier'})`}
                variant="outline"
                compact
                onPress={() => setSalesSheetOpen(true)}
                icon={<Ionicons name="logo-whatsapp" size={18} color={colors.success} />}
              />
            ) : null}
          </View>
        ) : null}

        {/* 4. Interactive Multi-Unit Calculator (RBAC + Eye Toggle for buy_price) */}
        <MultiUnitCalculator
          units={data.units}
          currentStock={currentStock}
          availableStock={availableStock}
          canViewBuyPrice={can('products:view_buy_price')}
          onBaseQtyChange={setCalcBaseQty}
        />

        {/* 5. Reactive Logistics & Truck Load Estimate Card */}
        <LogisticsEstimateCard
          baseQty={calcBaseQty}
          baseUnitName={baseUnitName}
          product={data.product}
        />

        {/* 6. Recent Audit Movements for This Variant */}
        {canReadMovements ? (
          <View style={styles.auditSection}>
            <View style={styles.auditHeader}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>
                Riwayat Mutasi Varian Ini
              </Text>
              <FieldButton
                label="Lihat Semua"
                variant="outline"
                compact
                onPress={() =>
                  router.push({
                    pathname: '/movements',
                    params: { variantId: data.id },
                  } as any)
                }
              />
            </View>
            {recentMovements.length === 0 ? (
              <View
                style={[
                  styles.emptyAudit,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                    borderWidth: colors.borderWidth,
                  },
                ]}
              >
                <Text style={[styles.muted, { color: colors.textMuted }]}>
                  Belum ada riwayat mutasi untuk varian ini.
                </Text>
              </View>
            ) : (
              recentMovements.map((mov) => (
                <MovementAuditCard key={mov.id} movement={mov} compact />
              ))
            )}
          </View>
        ) : null}

        {/* 7. Quick Field Action: Scan Next Item */}
        <FieldButton
          label="Pindai Barcode / QR Barang Lain"
          variant="secondary"
          onPress={() =>
            router.replace({
              pathname: '/(tabs)/scan',
              params: { openScanner: String(Date.now()) },
            } as any)
          }
          icon={<Ionicons name="scan-outline" size={20} color={colors.text} />}
        />
      </ScrollView>

      {/* Modals: Inbound Restock / Opname / Rusak & Supplier Sales WA */}
      {canAdjustStock ? (
        <StockOperationModal
          visible={stockModalOpen}
          initialTab={stockModalTab}
          variant={data}
          onClose={() => setStockModalOpen(false)}
          onSuccess={(res) => {
            setSuccessToast(
              `Mutasi berhasil disimpan! Stok fisik: ${formatQty(res.previous_stock)} → ${formatQty(res.current_stock)} ${baseUnitName}.`
            );
          }}
          onOutboundSuccess={(issue) => {
            setSuccessToast(
              `Barang keluar ${issue.issue_code} berhasil dicatat (-${formatQty(issue.total_qty_base)} ${baseUnitName}).`
            );
            void refetch();
          }}
          onQueuedOffline={(queued) => {
            setSuccessToast(
              `Disimpan ke antrean offline (#${queued.seq}): ${queued.summary_text}. Akan otomatis dikirim saat sinyal kembali.`
            );
            void refetch();
          }}
        />
      ) : null}

      {canReadSuppliers && data.product.supplier_id ? (
        <SupplierSalesSheet
          visible={salesSheetOpen}
          supplierId={data.product.supplier_id}
          supplierName={data.product.supplier_name || 'Supplier'}
          productName={data.product.name}
          variantName={data.variant_name}
          currentStockText={`${formatQty(currentStock)} ${baseUnitName}`}
          onClose={() => setSalesSheetOpen(false)}
        />
      ) : null}

      {canUpdateProduct ? (
        <QuickBindBarcodeModal
          visible={bindBarcodeOpen}
          onClose={() => setBindBarcodeOpen(false)}
          variantId={data.id}
          productName={data.product.name}
          variantName={data.variant_name}
          currentBarcode={data.barcode || data.product.barcode}
          onBoundSuccess={({ barcode, productBarcodeSynced }) => {
            setSuccessToast(
              barcode
                ? `Barcode "${barcode}" berhasil ditautkan ke ${data.variant_name}${productBarcodeSynced ? ' & tersinkron ke produk induk' : ''}.`
                : `Barcode varian ${data.variant_name} dikosongkan.`
            );
            void refetch();
          }}
        />
      ) : null}

      {canAny(['stock:adjust', 'products:update', 'master:write']) ? (
        <VariantLocationsModal
          visible={locationsModalOpen}
          variantId={data.id}
          variantTitle={`${data.product.name} — ${data.variant_name}`}
          currentLocations={data.locations || []}
          onClose={() => setLocationsModalOpen(false)}
          onSaved={(updatedLocs) => {
            setSuccessToast(
              updatedLocs.length > 0
                ? `Lokasi varian diperbarui (${updatedLocs.map((l) => l.code).join(', ')}).`
                : 'Semua penandaan lokasi varian telah dilepas.'
            );
            void refetch();
          }}
        />
      ) : null}
    </View>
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
  toastBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: RADII.lg,
  },
  locationHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 8,
  },
  locationSectionTitle: { fontSize: 14, fontWeight: '800' },
  locationEditBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  locationEditBtnText: { fontSize: 12, fontWeight: '800' },
  locationChipsWrap: { gap: 8 },
  locationChip: {
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 2,
  },
  locationChipCode: { fontSize: 14, fontWeight: '900' },
  locationChipSub: { fontSize: 12 },
  toastText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '800',
  },
  card: {
    borderRadius: RADII.xl,
    padding: 16,
    gap: 10,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  opsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  flexBtn: {
    flex: 1,
  },
  badgesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 2,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  productName: { fontSize: 13, fontWeight: '700' },
  variantName: { fontSize: 21, fontWeight: '900' },
  metaLine: { fontSize: 12, fontWeight: '600' },
  attrRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  attrPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: RADII.md,
    borderWidth: 1,
  },
  attrText: {
    fontSize: 12,
    fontWeight: '600',
  },
  kpiRow: { flexDirection: 'row', gap: 10 },
  kpiCard: {
    flex: 1,
    borderRadius: RADII.xl,
    padding: 12,
    alignItems: 'center',
    gap: 2,
  },
  kpiLabel: { fontSize: 11, fontWeight: '700' },
  kpiValue: { fontSize: 22, fontWeight: '900' },
  kpiUnit: { fontSize: 11, fontWeight: '600' },
  highlightStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: RADII.lg,
  },
  highlightText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '800',
  },
  auditSection: {
    gap: 10,
  },
  auditHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  emptyAudit: {
    borderRadius: RADII.xl,
    padding: 14,
    alignItems: 'center',
  },
  muted: { fontSize: 13, fontWeight: '600' },
  errorTitle: { fontSize: 15, fontWeight: '700', textAlign: 'center' },
});

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Platform,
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
import { FEATURE_FLAGS } from '@sahabat/shared/feature-flags';
import { formatQty, formatRupiah } from '@sahabat/shared/format';
import { getBaseUnit } from '@sahabat/shared/unit-conversion';
import { AllocationBadges } from '../../src/components/AllocationBadges';
import { CatalogStockBrowser } from '../../src/components/CatalogStockBrowser';
import { OrderReceiptPreviewModal } from '../../src/components/OrderReceiptPreviewModal';
import { useAuth } from '../../src/context/AuthContext';
import { useFeatureFlags } from '../../src/context/FeatureFlagContext';
import { usePrinter } from '../../src/context/PrinterContext';
import { useDebouncedValue } from '../../src/hooks/useDebouncedValue';
import { isFeatureDisabledError, kasirApi } from '../../src/services/apiClient';
import type {
  CashierReservation,
  CatalogProduct,
  CatalogVariant,
  CatalogVariantUnit,
  ServiceOrder,
  ServiceOrderFulfillmentMode,
} from '../../src/types';
import { getSoftHoldRemainingInfo } from '../../src/utils/countdown';
import {
  addDaysIsoDate,
  getOrderDisplayStatusMeta,
  getPickupTicketStatusLabel,
  isValidIsoDateInput,
  mapServiceOrderToDraftLines,
  toServiceOrderItemsPayload,
  type CashierOrderDraftLine,
} from '../../src/utils/kasirOrder';
import { pickDefaultFulfillmentSiteId, sortStorageSites } from '../../src/utils/siteStock';

function createCartSessionId(): string {
  return `ks-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

type QueueStatusFilter = 'WAITING_CASHIER' | 'INCOMPLETE_PICKUP' | 'CONFIRMED' | 'ALL';

function formatDateTimeShort(iso?: string | null): string {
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

function getTicketBadgeColors(status: string): { bg: string; text: string } {
  switch (status) {
    case 'COMPLETED':
      return { bg: '#dcfce7', text: '#166534' };
    case 'PARTIAL_PICKUP':
      return { bg: '#dbeafe', text: '#1d4ed8' };
    case 'CANCELLED':
      return { bg: '#fee2e2', text: '#b91c1c' };
    default:
      return { bg: '#fef3c7', text: '#92400e' };
  }
}

function askConfirm(
  title: string,
  message: string,
  confirmLabel: string,
  onConfirm: () => void
): void {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
    if (window.confirm(`${title}\n\n${message}`)) {
      onConfirm();
    }
    return;
  }
  Alert.alert(title, message, [
    { text: 'Batal', style: 'cancel' },
    { text: confirmLabel, style: 'destructive', onPress: onConfirm },
  ]);
}

export default function KasirWorkspaceScreen() {
  const { width } = useWindowDimensions();
  const isTwoCol = width >= 768;
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const {
    isEnabled: isFeatureEnabled,
    getMessage: getFeatureMessage,
    markDisabled: markFeatureDisabled,
    refresh: refreshFeatureFlags,
    isLoading: isRefreshingFeatures,
  } = useFeatureFlags();
  const { preferences } = usePrinter();

  const canConfirm = can('orders:confirm');
  const canCancel = can('orders:cancel');
  const isTransactionEnabled = isFeatureEnabled(FEATURE_FLAGS.KASIR_TRANSACTION);
  const transactionDisabledMessage = getFeatureMessage(FEATURE_FLAGS.KASIR_TRANSACTION);

  // Filter antrean sebelah kiri
  const [statusFilter, setStatusFilter] = useState<QueueStatusFilter>('WAITING_CASHIER');
  const [searchInput, setSearchInput] = useState('');
  const [dateFromInput, setDateFromInput] = useState('');
  const [dateToInput, setDateToInput] = useState('');
  const [showDateFilter, setShowDateFilter] = useState(false);
  const debouncedSearch = useDebouncedValue(searchInput, 250);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Pilihan nota aktif atau mode buat nota baru langsung di Kasir
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [cartSessionId, setCartSessionId] = useState<string>(() => createCartSessionId());
  const [holdingVariantIds, setHoldingVariantIds] = useState<Record<string, boolean>>({});
  const [isNewDraft, setIsNewDraft] = useState(false);

  // State editor nota
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [draftLines, setDraftLines] = useState<CashierOrderDraftLine[]>([]);
  const [isDirty, setIsDirty] = useState(false);

  // Cache daftar satuan varian bila kasir ingin mengganti satuan pada nota dari Pelayanan
  const [unitsByVariantId, setUnitsByVariantId] = useState<Record<string, CatalogVariantUnit[]>>(
    {}
  );

  // Modals & Banner
  const [catalogModalOpen, setCatalogModalOpen] = useState(false);
  const [reservationModalOpen, setReservationModalOpen] = useState(false);
  const [resCustomerName, setResCustomerName] = useState('');
  const [resCustomerPhone, setResCustomerPhone] = useState('');
  const [resCustomerAddress, setResCustomerAddress] = useState('');
  const [resPickupDeadline, setResPickupDeadline] = useState(() => addDaysIsoDate(7));
  const [resNotes, setResNotes] = useState('');

  const [receiptModalState, setReceiptModalState] = useState<{
    visible: boolean;
    order: ServiceOrder | null;
    reservations: CashierReservation[];
    autoPrintOnOpen: boolean;
  }>({ visible: false, order: null, reservations: [], autoPrintOnOpen: false });
  const [loadingReprint, setLoadingReprint] = useState(false);

  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const { data: sites = [] } = useQuery({
    queryKey: ['sites'],
    queryFn: () => kasirApi.getSites(),
  });

  const sortedSites = useMemo(
    () => sortStorageSites(sites.filter((s) => s.is_active !== false)),
    [sites]
  );

  const validDateFrom = isValidIsoDateInput(dateFromInput) ? dateFromInput.trim() : undefined;
  const validDateTo = isValidIsoDateInput(dateToInput) ? dateToInput.trim() : undefined;

  const {
    data: ordersRes,
    isLoading: loadingList,
    isFetching: fetchingList,
    refetch: refetchList,
  } = useQuery({
    queryKey: ['kasir-service-orders', statusFilter, debouncedSearch, validDateFrom, validDateTo],
    queryFn: () =>
      kasirApi.listServiceOrders({
        status: statusFilter === 'INCOMPLETE_PICKUP' ? 'CONFIRMED' : statusFilter,
        incompletePickupOnly: statusFilter === 'INCOMPLETE_PICKUP' ? true : undefined,
        dateFrom: validDateFrom,
        dateTo: validDateTo,
        search: debouncedSearch.trim() || undefined,
        limit: 40,
      }),
    enabled: can('orders:read'),
    refetchInterval: 8_000,
  });

  const orders = useMemo(() => ordersRes?.data || [], [ordersRes?.data]);
  const summary = ordersRes?.summary;

  // Pilih otomatis item pertama jika belum ada yang dipilih & bukan mode draft baru
  useEffect(() => {
    if (isNewDraft) return;
    if (orders.length === 0) {
      setSelectedOrderId(null);
      return;
    }
    if (!selectedOrderId || !orders.some((o) => o.id === selectedOrderId)) {
      setSelectedOrderId(orders[0].id);
    }
  }, [orders, selectedOrderId, isNewDraft]);

  const { data: selectedOrderDetail, isLoading: loadingDetail } = useQuery({
    queryKey: ['service-order-detail', selectedOrderId],
    queryFn: () => kasirApi.getServiceOrderById(selectedOrderId!),
    enabled: Boolean(selectedOrderId) && !isNewDraft && can('orders:read'),
  });

  // Sinkronkan draft editor saat berganti nota
  useEffect(() => {
    if (isNewDraft) return;
    if (!selectedOrderDetail) {
      setDraftLines([]);
      setCustomerName('');
      setCustomerPhone('');
      setOrderNotes('');
      setIsDirty(false);
      return;
    }
    setCustomerName(selectedOrderDetail.customer_name || '');
    setCustomerPhone(selectedOrderDetail.customer_phone || '');
    setOrderNotes(selectedOrderDetail.notes || '');
    setDraftLines(mapServiceOrderToDraftLines(selectedOrderDetail));
    setIsDirty(false);
  }, [selectedOrderDetail?.id, selectedOrderDetail?.updated_at, isNewDraft]);

  // Preload daftar satuan varian untuk item nota dari Pelayanan agar kasir bisa ubah satuan
  useEffect(() => {
    if (!selectedOrderDetail?.items?.length) return;
    const missingProductIds = Array.from(
      new Set(
        selectedOrderDetail.items
          .filter((it) => it.product_id && !unitsByVariantId[it.variant_id])
          .map((it) => it.product_id!)
      )
    );
    if (missingProductIds.length === 0) return;

    let cancelled = false;
    (async () => {
      const additions: Record<string, CatalogVariantUnit[]> = {};
      await Promise.all(
        missingProductIds.slice(0, 8).map(async (pid) => {
          try {
            const product = await kasirApi.getProductById(pid);
            for (const v of product.variants || []) {
              if (v.units?.length) {
                additions[v.id] = v.units;
              }
            }
          } catch {
            // abaikan jika gagal ambil satuan tambahan
          }
        })
      );
      if (!cancelled && Object.keys(additions).length > 0) {
        setUnitsByVariantId((prev) => ({ ...prev, ...additions }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedOrderDetail?.id, selectedOrderDetail?.items, unitsByVariantId]);

  const handleStartNewDraft = () => {
    setIsNewDraft(true);
    setSelectedOrderId(null);
    setCustomerName('');
    setCustomerPhone('');
    setOrderNotes('');
    setDraftLines([]);
    setIsDirty(false);
    setFeedbackBanner(null);
  };

  const handleSelectOrder = (orderId: string) => {
    setIsNewDraft(false);
    setSelectedOrderId(orderId);
    setFeedbackBanner(null);
  };

  const syncVariantHold = useCallback(
    async (
      sessionId: string,
      variantId: string,
      totalQtyBase: number,
      mode: 'reserve' | 'update' | 'release'
    ) => {
      setHoldingVariantIds((prev) => ({ ...prev, [variantId]: true }));
      try {
        if (mode === 'release' || totalQtyBase <= 0) {
          await kasirApi.releaseCartHold({ cart_session_id: sessionId, variant_id: variantId });
          return;
        }
        const res =
          mode === 'reserve'
            ? await kasirApi.reserveCartHold({
                cart_session_id: sessionId,
                variant_id: variantId,
                qty_base: totalQtyBase,
              })
            : await kasirApi.updateCartHoldQty({
                cart_session_id: sessionId,
                variant_id: variantId,
                qty_base: totalQtyBase,
              });
        setDraftLines((prev) =>
          prev.map((l) =>
            l.variantId === variantId
              ? {
                  ...l,
                  fulfillmentSiteId:
                    res.allocation.allocations[0]?.site_id || l.fulfillmentSiteId,
                  allocations: res.allocation.allocations,
                  holdExpiresAt: res.expires_at,
                  holdError: null,
                }
              : l
          )
        );
      } catch (err: any) {
        const msg =
          err?.message ||
          'Stok bebas tidak mencukupi atau gagal mengunci alokasi gudang.';
        setDraftLines((prev) =>
          prev.map((l) => (l.variantId === variantId ? { ...l, holdError: msg } : l))
        );
        setFeedbackBanner({ type: 'error', text: msg });
      } finally {
        setHoldingVariantIds((prev) => {
          const next = { ...prev };
          delete next[variantId];
          return next;
        });
      }
    },
    []
  );

  const handleAddLineFromCatalog = useCallback(
    (params: {
      product: CatalogProduct;
      variant: CatalogVariant;
      unit?: CatalogVariantUnit;
      qtyUnit?: number;
      fulfillmentSiteId?: string;
    }) => {
      const units = params.variant.units || [];
      const chosenUnit = params.unit || getBaseUnit(units) || units[0];
      if (!chosenUnit) return;

      if (units.length > 0) {
        setUnitsByVariantId((prev) => ({ ...prev, [params.variant.id]: units }));
      }

      const chosenSiteId =
        params.fulfillmentSiteId ||
        pickDefaultFulfillmentSiteId(
          sortedSites.map((s) => ({
            site_id: s.id,
            site_code: s.code,
            site_name: s.name,
            site_type: s.site_type,
            is_default: Boolean(s.is_default),
            current_stock: 0,
            reserved_stock: 0,
            soft_hold_stock: 0,
            available_stock: 0,
            is_stock_verified: false,
          })),
          params.qtyUnit || 1
        );

      if (!chosenSiteId) return;

      const qtyToAdd = Math.max(0.01, roundQty(params.qtyUnit ?? 1));
      const baseUnit = getBaseUnit(units);
      const factor = Math.max(0.0001, parseDecimal(chosenUnit.conversion_factor, 1));
      const lineKey = `${params.variant.id}::${chosenUnit.unit_name}`;

      let nextTotalBase = 0;
      let existed = false;
      setDraftLines((prev) => {
        const idx = prev.findIndex(
          (l) =>
            l.variantId === params.variant.id &&
            l.unitName.toLowerCase() === chosenUnit.unit_name.toLowerCase()
        );
        let nextList: CashierOrderDraftLine[];
        if (idx !== -1) {
          existed = true;
          nextList = [...prev];
          nextList[idx] = {
            ...nextList[idx],
            qtyUnit: roundQty(nextList[idx].qtyUnit + qtyToAdd),
          };
        } else {
          nextList = [
            ...prev,
            {
              key: `${lineKey}::${Date.now()}`,
              productId: params.product.id,
              productName: params.product.name,
              variantId: params.variant.id,
              variantName: params.variant.variant_name,
              sku: params.variant.sku,
              baseUnitName: baseUnit?.unit_name || chosenUnit.unit_name,
              units,
              unitName: chosenUnit.unit_name,
              conversionFactor: factor,
              sellPrice: parseDecimal(chosenUnit.sell_price, 0),
              qtyUnit: qtyToAdd,
              fulfillmentSiteId: chosenSiteId,
            },
          ];
        }
        nextTotalBase = roundQty(
          nextList
            .filter((l) => l.variantId === params.variant.id)
            .reduce((sum, l) => sum + l.qtyUnit * l.conversionFactor, 0)
        );
        return nextList;
      });
      setIsDirty(true);
      setCatalogModalOpen(false);
      void syncVariantHold(
        cartSessionId,
        params.variant.id,
        nextTotalBase || roundQty(qtyToAdd * factor),
        existed ? 'update' : 'reserve'
      );
    },
    [sortedSites, cartSessionId, syncVariantHold]
  );

  const updateLineQty = (key: string, nextQty: number) => {
    const safeQty = Math.max(0.01, roundQty(nextQty));
    let targetVariantId = '';
    let nextTotalBase = 0;
    setDraftLines((prev) => {
      const nextList = prev.map((l) => {
        if (l.key === key) {
          targetVariantId = l.variantId;
          return { ...l, qtyUnit: safeQty };
        }
        return l;
      });
      if (targetVariantId) {
        nextTotalBase = roundQty(
          nextList
            .filter((l) => l.variantId === targetVariantId)
            .reduce((sum, l) => sum + l.qtyUnit * l.conversionFactor, 0)
        );
      }
      return nextList;
    });
    setIsDirty(true);
    if (targetVariantId && nextTotalBase > 0) {
      void syncVariantHold(cartSessionId, targetVariantId, nextTotalBase, 'update');
    }
  };

  const updateLineUnit = (key: string, unit: CatalogVariantUnit) => {
    const factor = Math.max(0.0001, parseDecimal(unit.conversion_factor, 1));
    let targetVariantId = '';
    let nextTotalBase = 0;
    setDraftLines((prev) => {
      const nextList = prev.map((l) => {
        if (l.key === key) {
          targetVariantId = l.variantId;
          return {
            ...l,
            unitName: unit.unit_name,
            conversionFactor: factor,
            sellPrice: parseDecimal(unit.sell_price, 0),
          };
        }
        return l;
      });
      if (targetVariantId) {
        nextTotalBase = roundQty(
          nextList
            .filter((l) => l.variantId === targetVariantId)
            .reduce((sum, l) => sum + l.qtyUnit * l.conversionFactor, 0)
        );
      }
      return nextList;
    });
    setIsDirty(true);
    if (targetVariantId && nextTotalBase > 0) {
      void syncVariantHold(cartSessionId, targetVariantId, nextTotalBase, 'update');
    }
  };

  const removeLine = (key: string) => {
    const target = draftLines.find((l) => l.key === key);
    const nextList = draftLines.filter((l) => l.key !== key);
    setDraftLines(nextList);
    setIsDirty(true);
    if (target) {
      const remainingBase = roundQty(
        nextList
          .filter((l) => l.variantId === target.variantId)
          .reduce((sum, l) => sum + l.qtyUnit * l.conversionFactor, 0)
      );
      void syncVariantHold(
        cartSessionId,
        target.variantId,
        remainingBase,
        remainingBase > 0 ? 'update' : 'release'
      );
    }
  };

  const draftSummary = useMemo(() => {
    let totalSell = 0;
    let mainStoreCount = 0;
    const warehouseIds = new Set<string>();
    for (const l of draftLines) {
      totalSell += Math.round(l.qtyUnit * l.sellPrice);
      const site = sortedSites.find((s) => s.id === l.fulfillmentSiteId);
      if (site?.site_type === 'MAIN_STORE') {
        mainStoreCount += 1;
      } else if (site) {
        warehouseIds.add(site.id);
      }
    }
    return {
      totalSell,
      mainStoreCount,
      warehouseTicketCount: warehouseIds.size,
    };
  }, [draftLines, sortedSites]);

  const invalidateKasirQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['kasir-service-orders'] }),
      queryClient.invalidateQueries({ queryKey: ['service-orders'] }),
      queryClient.invalidateQueries({ queryKey: ['service-orders-badge'] }),
      queryClient.invalidateQueries({ queryKey: ['service-order-detail'] }),
      queryClient.invalidateQueries({ queryKey: ['products'] }),
      queryClient.invalidateQueries({ queryKey: ['reservations'] }),
      queryClient.invalidateQueries({ queryKey: ['reservation-alerts-badge'] }),
    ]);
  };

  const saveRevisionMutation = useMutation({
    mutationFn: async () => {
      if (!selectedOrderDetail) throw new Error('Pilih nota terlebih dahulu.');
      return kasirApi.updateServiceOrder(selectedOrderDetail.id, {
        customer_name: customerName.trim() || null,
        customer_phone: customerPhone.trim() || null,
        notes: orderNotes.trim() || null,
        items: toServiceOrderItemsPayload(draftLines),
      });
    },
    onSuccess: async (updated) => {
      setIsDirty(false);
      setFeedbackBanner({
        type: 'success',
        text: `Revisi nota ${updated.queue_code} disimpan.`,
      });
      await invalidateKasirQueries();
    },
    onError: (err: any) => {
      setFeedbackBanner({
        type: 'error',
        text: err?.message || 'Gagal menyimpan revisi nota.',
      });
    },
  });

  const cancelOrderMutation = useMutation({
    mutationFn: (orderId: string) =>
      kasirApi.cancelServiceOrder(orderId, 'Dibatalkan manual oleh kasir'),
    onSuccess: async (cancelled) => {
      setFeedbackBanner({
        type: 'success',
        text: `Nota ${cancelled.queue_code} dibatalkan dan soft-hold stok dilepaskan.`,
      });
      await invalidateKasirQueries();
    },
    onError: (err: any) => {
      setFeedbackBanner({
        type: 'error',
        text: err?.message || 'Gagal membatalkan nota.',
      });
    },
  });

  const confirmMutation = useMutation({
    mutationFn: async (params: {
      mode: ServiceOrderFulfillmentMode;
      resName?: string;
      resPhone?: string;
      resAddress?: string;
      resDeadline?: string;
      resNotes?: string;
    }) => {
      if (draftLines.length === 0) {
        throw new Error('Minimal 1 barang harus ada di dalam nota.');
      }

      const effectiveName =
        params.mode === 'RESERVATION'
          ? (params.resName || customerName).trim()
          : customerName.trim();
      const effectivePhone =
        params.mode === 'RESERVATION'
          ? (params.resPhone || customerPhone).trim()
          : customerPhone.trim();
      const effectiveNotes =
        params.mode === 'RESERVATION'
          ? (params.resNotes || orderNotes).trim()
          : orderNotes.trim();

      let targetOrderId = selectedOrderDetail?.id;

      // Jika Kasir membuat nota baru langsung tanpa Pelayanan, buat dulu lalu langsung konfirmasi
      if (isNewDraft || !targetOrderId) {
        const created = await kasirApi.createServiceOrder({
          customer_name: effectiveName || null,
          customer_phone: effectivePhone || null,
          notes: effectiveNotes || null,
          items: toServiceOrderItemsPayload(draftLines),
        });
        targetOrderId = created.id;
      }

      const confirmed = await kasirApi.confirmServiceOrder(targetOrderId, {
        mode: params.mode,
        customer_name: effectiveName || null,
        customer_phone: effectivePhone || null,
        customer_address: params.resAddress?.trim() || null,
        pickup_deadline: params.mode === 'RESERVATION' ? params.resDeadline : null,
        notes: effectiveNotes || null,
        items: isNewDraft ? undefined : toServiceOrderItemsPayload(draftLines),
      });

      let createdReservations: CashierReservation[] = [];
      if (
        params.mode === 'RESERVATION' &&
        confirmed.reservation_refs &&
        confirmed.reservation_refs.length > 0
      ) {
        const fetched = await Promise.all(
          confirmed.reservation_refs.map((r) =>
            kasirApi.getReservationById(r.id).catch(() => null)
          )
        );
        createdReservations = fetched.filter((r): r is CashierReservation => Boolean(r));
      }

      return { confirmed, createdReservations };
    },
    onSuccess: async ({ confirmed, createdReservations }) => {
      setReservationModalOpen(false);
      setIsNewDraft(false);
      setSelectedOrderId(confirmed.id);
      setIsDirty(false);

      const ticketCount = confirmed.pickup_tickets?.length ?? 0;
      const resCodes = (confirmed.reservation_refs || [])
        .map((r) => r.reservation_code)
        .join(', ');

      setFeedbackBanner({
        type: 'success',
        text:
          confirmed.fulfillment_mode === 'RESERVATION'
            ? `Nota ${confirmed.queue_code} dikonfirmasi menjadi Reservasi ${resCodes}.`
            : ticketCount > 0
              ? `Nota ${confirmed.queue_code} selesai! Stok Toko Utama dipotong & ${ticketCount} tiket ambil gudang (PKP) diterbitkan.`
              : `Nota ${confirmed.queue_code} selesai & stok Toko Utama telah dipotong.`,
      });

      setReceiptModalState({
        visible: true,
        order: confirmed,
        reservations: createdReservations,
        autoPrintOnOpen: preferences.autoPrintOnConfirm,
      });

      await invalidateKasirQueries();
    },
    onError: (err: any) => {
      if (isFeatureDisabledError(err)) {
        const msg = err?.message || transactionDisabledMessage;
        markFeatureDisabled(FEATURE_FLAGS.KASIR_TRANSACTION, msg);
        setReservationModalOpen(false);
        setFeedbackBanner({ type: 'error', text: msg });
        return;
      }
      setFeedbackBanner({
        type: 'error',
        text: err?.message || 'Gagal memproses konfirmasi nota di kasir.',
      });
    },
  });

  const openReprintPreview = async (orderToPrint: ServiceOrder) => {
    setLoadingReprint(true);
    try {
      let linkedReservations: CashierReservation[] = [];
      if (
        orderToPrint.fulfillment_mode === 'RESERVATION' &&
        orderToPrint.reservation_refs &&
        orderToPrint.reservation_refs.length > 0
      ) {
        const fetched = await Promise.all(
          orderToPrint.reservation_refs.map((r) =>
            kasirApi.getReservationById(r.id).catch(() => null)
          )
        );
        linkedReservations = fetched.filter((r): r is CashierReservation => Boolean(r));
      }
      setReceiptModalState({
        visible: true,
        order: orderToPrint,
        reservations: linkedReservations,
        autoPrintOnOpen: false,
      });
    } finally {
      setLoadingReprint(false);
    }
  };

  const openReservationModal = () => {
    setResCustomerName(customerName);
    setResCustomerPhone(customerPhone);
    setResCustomerAddress('');
    setResPickupDeadline(addDaysIsoDate(7));
    setResNotes(orderNotes);
    setReservationModalOpen(true);
  };

  const handleSubmitReservation = () => {
    if (!resCustomerName.trim()) {
      setFeedbackBanner({
        type: 'error',
        text: 'Nama pelanggan wajib diisi untuk membuat Reservasi (TTP-...).',
      });
      return;
    }
    if (!isValidIsoDateInput(resPickupDeadline)) {
      setFeedbackBanner({
        type: 'error',
        text: 'Format batas waktu ambil harus YYYY-MM-DD (contoh: 2026-12-24).',
      });
      return;
    }
    confirmMutation.mutate({
      mode: 'RESERVATION',
      resName: resCustomerName.trim(),
      resPhone: resCustomerPhone.trim(),
      resAddress: resCustomerAddress.trim(),
      resDeadline: `${resPickupDeadline.trim()}T23:59:59`,
      resNotes: resNotes.trim(),
    });
  };

  const renderQueueCard = ({ item }: { item: ServiceOrder }) => {
    const selected = !isNewDraft && item.id === selectedOrderId;
    const badge = getOrderDisplayStatusMeta(item);
    const countdown = getSoftHoldRemainingInfo(item.expires_at, nowMs);

    return (
      <Pressable
        onPress={() => handleSelectOrder(item.id)}
        style={[styles.queueCard, selected && styles.queueCardSelected]}
      >
        <View style={styles.queueCardTop}>
          <View style={styles.queueCodePill}>
            <Text style={styles.queueCodeText}>{item.queue_code}</Text>
          </View>
          <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
            <Text style={[styles.statusText, { color: badge.text }]}>{badge.label}</Text>
          </View>
        </View>

        <Text style={styles.queueCustomer} numberOfLines={1}>
          {item.customer_name || 'Pelanggan Umum'}
          {item.customer_phone ? ` • ${item.customer_phone}` : ''}
        </Text>

        <View style={styles.queueMetaRow}>
          <Text style={styles.queueMeta}>
            {item.item_count ?? item.items?.length ?? 0} item • {item.created_by_name || 'Staf'}
          </Text>
          {item.status === 'WAITING_CASHIER' ? (
            <Text
              style={[
                styles.queueCountdown,
                (countdown.isExpired || countdown.isUrgent) && { color: '#b91c1c' },
              ]}
            >
              {countdown.isExpired ? 'Habis' : countdown.formattedLabel}
            </Text>
          ) : item.fulfillment_mode ? (
            <Text style={styles.queueModeTag}>
              {item.fulfillment_mode === 'RESERVATION'
                ? 'Titip TTP'
                : `Ambil (${item.pickup_tickets?.length || 0} PKP)`}
            </Text>
          ) : null}
        </View>
      </Pressable>
    );
  };

  const isWaitingEditable = isNewDraft || selectedOrderDetail?.status === 'WAITING_CASHIER';

  return (
    <View style={[styles.container, !isTwoCol && { flexDirection: 'column' }]}>
      {/* PANEL KIRI: Antrean Nota P-... */}
      <View style={styles.leftPane}>
        <View style={styles.leftHeader}>
          <View style={styles.leftTitleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.panelTitle}>Antrean Nota Kasir (P-...)</Text>
              <Text style={styles.panelSub}>
                Polling otomatis 8 dtk • {summary?.waiting_cashier_count ?? 0} menunggu •{' '}
                {summary?.confirmed_today_count ?? 0} selesai hari ini
              </Text>
            </View>
            <Pressable onPress={handleStartNewDraft} style={styles.newOrderBtn}>
              <Ionicons name="add" size={16} color="#ffffff" />
              <Text style={styles.newOrderBtnText}>Nota Baru</Text>
            </Pressable>
          </View>

          <View style={styles.searchWrap}>
            <Ionicons name="search" size={16} color="#64748b" />
            <TextInput
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder="Cari kode P-..., pelanggan, atau PKP-..."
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
                { key: 'WAITING_CASHIER', label: 'Menunggu' },
                { key: 'INCOMPLETE_PICKUP', label: 'Belum Diambil' },
                { key: 'CONFIRMED', label: 'Selesai' },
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
            <Pressable
              onPress={() => setShowDateFilter((v) => !v)}
              style={[
                styles.dateToggleBtn,
                (showDateFilter || Boolean(validDateFrom || validDateTo)) &&
                  styles.dateToggleBtnActive,
              ]}
            >
              <Ionicons
                name="calendar-outline"
                size={15}
                color={
                  showDateFilter || Boolean(validDateFrom || validDateTo)
                    ? '#ffffff'
                    : '#0f172a'
                }
              />
            </Pressable>
            <Pressable onPress={() => refetchList()} style={styles.refreshIconBtn}>
              <Ionicons name="refresh" size={16} color="#0f172a" />
            </Pressable>
          </ScrollView>

          {showDateFilter || validDateFrom || validDateTo ? (
            <View style={styles.dateFilterPanel}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.datePresetRow}
              >
                {[
                  { label: 'Semua', from: '', to: '' },
                  { label: 'Hari Ini', from: addDaysIsoDate(0), to: addDaysIsoDate(0) },
                  { label: '7 Hari', from: addDaysIsoDate(-6), to: addDaysIsoDate(0) },
                  { label: '30 Hari', from: addDaysIsoDate(-29), to: addDaysIsoDate(0) },
                ].map((preset) => {
                  const active = dateFromInput === preset.from && dateToInput === preset.to;
                  return (
                    <Pressable
                      key={preset.label}
                      onPress={() => {
                        setDateFromInput(preset.from);
                        setDateToInput(preset.to);
                      }}
                      style={[styles.datePresetChip, active && styles.datePresetChipActive]}
                    >
                      <Text
                        style={[
                          styles.datePresetText,
                          active && styles.datePresetTextActive,
                        ]}
                      >
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
              <View style={styles.dateInputsRow}>
                <TextInput
                  value={dateFromInput}
                  onChangeText={setDateFromInput}
                  placeholder="Dari (YYYY-MM-DD)"
                  placeholderTextColor="#94a3b8"
                  style={[styles.dateInput, { flex: 1 }]}
                />
                <Text style={styles.dateSep}>-</Text>
                <TextInput
                  value={dateToInput}
                  onChangeText={setDateToInput}
                  placeholder="Sampai (YYYY-MM-DD)"
                  placeholderTextColor="#94a3b8"
                  style={[styles.dateInput, { flex: 1 }]}
                />
                {dateFromInput || dateToInput ? (
                  <Pressable
                    onPress={() => {
                      setDateFromInput('');
                      setDateToInput('');
                    }}
                    style={styles.dateClearBtn}
                  >
                    <Ionicons name="close" size={16} color="#b91c1c" />
                  </Pressable>
                ) : null}
              </View>
            </View>
          ) : null}
        </View>

        {loadingList ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color="#d97706" />
          </View>
        ) : (
          <FlatList
            data={orders}
            keyExtractor={(item) => item.id}
            renderItem={renderQueueCard}
            contentContainerStyle={styles.queueListContent}
            refreshControl={
              <RefreshControl
                refreshing={fetchingList && !loadingList}
                onRefresh={() => {
                  refetchList();
                }}
              />
            }
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Ionicons name="receipt-outline" size={38} color="#94a3b8" />
                <Text style={styles.emptyTitle}>Antrean Nota Kosong</Text>
                <Text style={styles.emptySub}>
                  Nota P-... dari Tablet Pelayanan muncul di sini, atau klik "Nota Baru" di atas.
                </Text>
              </View>
            }
          />
        )}
      </View>

      {/* PANEL KANAN: Editor & Konfirmasi Kasir */}
      <View style={styles.rightPane}>
        {!isTransactionEnabled ? (
          <View style={styles.maintenanceBanner}>
            <Ionicons name="construct-outline" size={16} color="#92400e" />
            <Text style={styles.maintenanceText}>{transactionDisabledMessage}</Text>
            <Pressable
              disabled={isRefreshingFeatures}
              onPress={() => void refreshFeatureFlags()}
              style={styles.maintenanceRefreshBtn}
            >
              <Text style={styles.maintenanceRefreshText}>
                {isRefreshingFeatures ? 'Memuat...' : 'Cek Ulang'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {feedbackBanner ? (
          <View
            style={[
              styles.feedbackBanner,
              feedbackBanner.type === 'success' ? styles.feedbackSuccess : styles.feedbackError,
            ]}
          >
            <Text
              style={[
                styles.feedbackText,
                feedbackBanner.type === 'success' ? { color: '#166534' } : { color: '#b91c1c' },
              ]}
            >
              {feedbackBanner.text}
            </Text>
            <Pressable onPress={() => setFeedbackBanner(null)}>
              <Ionicons name="close" size={16} color="#475569" />
            </Pressable>
          </View>
        ) : null}

        {!isNewDraft && !selectedOrderId ? (
          <View style={styles.emptyBox}>
            <Ionicons name="cash-outline" size={44} color="#cbd5e1" />
            <Text style={styles.emptyTitle}>Pilih Antrean Nota P-...</Text>
            <Text style={styles.emptySub}>
              Ketuk nota di sebelah kiri untuk memproses Ambil Sekarang atau Reservasi (TTP-...), atau
              buat nota baru langsung di Kasir.
            </Text>
          </View>
        ) : !isNewDraft && (loadingDetail || !selectedOrderDetail) ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color="#d97706" />
          </View>
        ) : (
          <>
            {/* Header Nota Aktif */}
            <View style={styles.detailTopBar}>
              <View style={{ flex: 1 }}>
                <View style={styles.detailBadgeRow}>
                  <Text style={styles.detailTitle}>
                    {isNewDraft ? 'Nota Baru Langsung Kasir' : selectedOrderDetail?.queue_code}
                  </Text>
                  {selectedOrderDetail && !isNewDraft ? (
                    <View
                      style={[
                        styles.statusBadge,
                        { backgroundColor: getOrderDisplayStatusMeta(selectedOrderDetail).bg },
                      ]}
                    >
                      <Text
                        style={[
                          styles.statusText,
                          { color: getOrderDisplayStatusMeta(selectedOrderDetail).text },
                        ]}
                      >
                        {getOrderDisplayStatusMeta(selectedOrderDetail).label}
                      </Text>
                    </View>
                  ) : null}
                </View>

                {selectedOrderDetail && !isNewDraft ? (
                  <Text style={styles.detailSub}>
                    Dibuat oleh {selectedOrderDetail.created_by_name || 'Staf'}
                    {selectedOrderDetail.status === 'WAITING_CASHIER'
                      ? ` • Sisa soft-hold: ${getSoftHoldRemainingInfo(selectedOrderDetail.expires_at, nowMs).formattedLabel}`
                      : ''}
                  </Text>
                ) : (
                  <Text style={styles.detailSub}>
                    Tambahkan barang lalu konfirmasi Ambil Sekarang atau Jadikan Reservasi.
                  </Text>
                )}
              </View>

              {isWaitingEditable ? (
                <Pressable onPress={() => setCatalogModalOpen(true)} style={styles.addItemBtn}>
                  <Ionicons name="add-circle-outline" size={16} color="#ffffff" />
                  <Text style={styles.addItemBtnText}>+ Barang</Text>
                </Pressable>
              ) : selectedOrderDetail ? (
                <Pressable
                  disabled={loadingReprint}
                  onPress={() => openReprintPreview(selectedOrderDetail)}
                  style={styles.previewReceiptBtn}
                >
                  {loadingReprint ? (
                    <ActivityIndicator size="small" color="#0f172a" />
                  ) : (
                    <>
                      <Ionicons name="print-outline" size={16} color="#0f172a" />
                      <Text style={styles.previewReceiptText}>Cetak Ulang (Reprint)</Text>
                    </>
                  )}
                </Pressable>
              ) : null}
            </View>

            <ScrollView contentContainerStyle={styles.editorScroll}>
              {/* Info Pelanggan */}
              <View style={styles.customerCard}>
                <View style={styles.customerRow}>
                  <TextInput
                    editable={isWaitingEditable}
                    value={customerName}
                    onChangeText={(t) => {
                      setCustomerName(t);
                      setIsDirty(true);
                    }}
                    placeholder="Nama pelanggan (wajib jika Reservasi)"
                    placeholderTextColor="#94a3b8"
                    style={[styles.inputField, { flex: 1.1 }]}
                  />
                  <TextInput
                    editable={isWaitingEditable}
                    value={customerPhone}
                    onChangeText={(t) => {
                      setCustomerPhone(t);
                      setIsDirty(true);
                    }}
                    placeholder="No. HP / WhatsApp"
                    placeholderTextColor="#94a3b8"
                    keyboardType="phone-pad"
                    style={[styles.inputField, { flex: 0.9 }]}
                  />
                </View>
                <TextInput
                  editable={isWaitingEditable}
                  value={orderNotes}
                  onChangeText={(t) => {
                    setOrderNotes(t);
                    setIsDirty(true);
                  }}
                  placeholder="Catatan pengiriman / ambil barang (opsional)"
                  placeholderTextColor="#94a3b8"
                  style={styles.inputField}
                />
              </View>

              {/* Daftar Barang */}
              {draftLines.length === 0 ? (
                <View style={styles.emptyItemsCard}>
                  <Text style={styles.emptyItemsText}>
                    Belum ada barang di nota ini. Ketuk tombol "+ Barang" di kanan atas untuk mencari
                    produk atau scan barcode.
                  </Text>
                </View>
              ) : (
                draftLines.map((line) => {
                  const availableUnits = unitsByVariantId[line.variantId] || line.units;
                  return (
                    <View key={line.key} style={styles.lineCard}>
                      <View style={styles.lineHeader}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.lineTitle}>
                            {line.productName} ({line.variantName})
                          </Text>
                          <Text style={styles.lineMeta}>
                            SKU: {line.sku} • Est:{' '}
                            {formatRupiah(Math.round(line.qtyUnit * line.sellPrice))}
                          </Text>
                        </View>
                        {isWaitingEditable ? (
                          <Pressable onPress={() => removeLine(line.key)} style={styles.deleteBtn}>
                            <Ionicons name="trash-outline" size={16} color="#dc2626" />
                          </Pressable>
                        ) : null}
                      </View>

                      {/* Qty + Satuan */}
                      <View style={styles.lineControls}>
                        <View style={styles.qtyBox}>
                          {isWaitingEditable ? (
                            <Pressable
                              onPress={() => updateLineQty(line.key, Math.max(1, line.qtyUnit - 1))}
                              style={styles.qtyStepBtn}
                            >
                              <Text style={styles.qtyStepText}>−</Text>
                            </Pressable>
                          ) : null}
                          <TextInput
                            editable={isWaitingEditable}
                            value={String(line.qtyUnit)}
                            onChangeText={(t) => {
                              const parsed = parseDecimal(t, 0);
                              if (parsed > 0) updateLineQty(line.key, parsed);
                            }}
                            keyboardType="decimal-pad"
                            style={styles.qtyInput}
                          />
                          {isWaitingEditable ? (
                            <Pressable
                              onPress={() => updateLineQty(line.key, line.qtyUnit + 1)}
                              style={styles.qtyStepBtn}
                            >
                              <Text style={styles.qtyStepText}>+</Text>
                            </Pressable>
                          ) : null}
                        </View>

                        <ScrollView
                          horizontal
                          showsHorizontalScrollIndicator={false}
                          contentContainerStyle={styles.chipRow}
                        >
                          {availableUnits.map((u) => {
                            const active =
                              u.unit_name.toLowerCase() === line.unitName.toLowerCase();
                            return (
                              <Pressable
                                key={`${line.key}-${u.unit_name}`}
                                disabled={!isWaitingEditable}
                                onPress={() => updateLineUnit(line.key, u)}
                                style={[styles.chip, active && styles.chipActive]}
                              >
                                <Text style={[styles.chipText, active && styles.chipTextActive]}>
                                  {u.unit_name}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </ScrollView>
                      </View>

                      {/* Badge Alokasi Gudang Otomatis (Read-Only) */}
                      <AllocationBadges
                        allocations={line.allocations}
                        baseUnitName={line.baseUnitName}
                        loading={Boolean(holdingVariantIds[line.variantId])}
                        expired={Boolean(
                          line.holdExpiresAt &&
                            new Date(line.holdExpiresAt).getTime() <= nowMs
                        )}
                        errorText={line.holdError}
                        fallbackSiteName={
                          sortedSites.find((s) => s.id === line.fulfillmentSiteId)?.name
                        }
                      />
                    </View>
                  );
                })
              )}

              {/* Tampilkan Riwayat Pengambilan & Dokumen Terbit */}
              {selectedOrderDetail?.status === 'CONFIRMED' &&
              (selectedOrderDetail.confirmed_at ||
                selectedOrderDetail.pickup_tickets?.length ||
                selectedOrderDetail.reservation_refs?.length) ? (
                <View style={styles.confirmedRefsCard}>
                  <Text style={styles.confirmedRefsTitle}>
                    Riwayat Pengambilan &amp; Dokumen Terbit
                  </Text>
                  {selectedOrderDetail.confirmed_at ? (
                    <Text style={styles.confirmedMetaLine}>
                      Dikonfirmasi: {formatDateTimeShort(selectedOrderDetail.confirmed_at)}
                      {selectedOrderDetail.confirmed_by_name
                        ? ` • Kasir: ${selectedOrderDetail.confirmed_by_name}`
                        : ''}
                    </Text>
                  ) : null}

                  {(selectedOrderDetail.pickup_tickets || []).map((t) => {
                    const badge = getTicketBadgeColors(t.status);
                    const handovers = t.handovers || [];
                    return (
                      <View key={t.id} style={styles.ticketDetailBox}>
                        <View style={styles.ticketDetailHeader}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.confirmedRefLine}>
                              Tiket Ambil: <Text style={styles.bold}>{t.ticket_code}</Text>
                              {t.site_name ? ` (${t.site_name})` : ''}
                            </Text>
                          </View>
                          <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
                            <Text style={[styles.statusText, { color: badge.text }]}>
                              {getPickupTicketStatusLabel(t.status)}
                            </Text>
                          </View>
                        </View>

                        {handovers.length > 0 ? (
                          <View style={styles.timelineWrap}>
                            {handovers.map((h, idx) => {
                              const isLast = idx === handovers.length - 1;
                              return (
                                <View key={h.id} style={styles.timelineRow}>
                                  <View style={styles.timelineRail}>
                                    <View
                                      style={[
                                        styles.timelineDot,
                                        isLast && t.status === 'COMPLETED' && styles.timelineDotDone,
                                      ]}
                                    />
                                    {!isLast ? <View style={styles.timelineLine} /> : null}
                                  </View>
                                  <View style={styles.timelineBody}>
                                    <View style={styles.timelineTopRow}>
                                      <Text style={styles.timelineTripLabel}>
                                        Tahap #{h.trip_number}
                                      </Text>
                                      <Text style={styles.timelineTime}>
                                        {formatDateTimeShort(h.handed_at)}
                                      </Text>
                                    </View>
                                    <Text style={styles.timelineMeta}>
                                      Penerima:{' '}
                                      <Text style={styles.bold}>{h.receiver_name || '-'}</Text>
                                      {h.handed_by_name
                                        ? ` • Petugas: ${h.handed_by_name}`
                                        : ''}
                                    </Text>
                                    {(h.items || []).map((hi) => (
                                      <Text key={hi.id} style={styles.timelineItemText}>
                                        • {hi.product_name || 'Produk'}
                                        {hi.variant_name ? ` (${hi.variant_name})` : ''}:{' '}
                                        {formatQty(hi.qty_unit)} {hi.unit_name}
                                        {hi.qty_remaining_after !== undefined &&
                                        hi.qty_remaining_after > 0
                                          ? ` (sisa ${formatQty(hi.qty_remaining_after)} ${hi.unit_name})`
                                          : ''}
                                      </Text>
                                    ))}
                                    {h.notes ? (
                                      <Text style={styles.timelineNote}>Catatan: {h.notes}</Text>
                                    ) : null}
                                  </View>
                                </View>
                              );
                            })}
                          </View>
                        ) : t.picked_up_at || t.receiver_name ? (
                          <View style={styles.singlePickupBox}>
                            <Text style={styles.timelineMeta}>
                              Waktu Ambil: {formatDateTimeShort(t.picked_up_at)}
                            </Text>
                            <Text style={styles.timelineMeta}>
                              Penerima: <Text style={styles.bold}>{t.receiver_name || '-'}</Text>
                              {t.handed_by_name ? ` • Petugas: ${t.handed_by_name}` : ''}
                            </Text>
                          </View>
                        ) : (
                          <Text style={styles.ticketPendingHint}>
                            Menunggu konfirmasi pengambilan dari gudang.
                          </Text>
                        )}
                      </View>
                    );
                  })}

                  {(selectedOrderDetail.reservation_refs || []).map((r) => (
                    <Text key={r.id} style={styles.confirmedRefLine}>
                      • Reservasi: <Text style={styles.bold}>{r.reservation_code}</Text> (
                      {r.site_name})
                    </Text>
                  ))}
                </View>
              ) : null}
            </ScrollView>

            {/* Footer Aksi Kasir (Tanpa Input Pembayaran Uang) */}
            {isWaitingEditable && canConfirm ? (
              <View style={styles.actionFooter}>
                <View style={styles.summaryBar}>
                  <Text style={styles.summaryText}>
                    {draftLines.length} baris • Toko Utama: {draftSummary.mainStoreCount} item •
                    Gudang: {draftSummary.warehouseTicketCount} tiket PKP
                  </Text>
                  <Text style={styles.summaryEstimate}>
                    Est. {formatRupiah(draftSummary.totalSell)}
                  </Text>
                </View>

                <View style={styles.actionButtonsRow}>
                  {!isNewDraft && selectedOrderDetail && isDirty ? (
                    <Pressable
                      disabled={saveRevisionMutation.isPending || draftLines.length === 0}
                      onPress={() => saveRevisionMutation.mutate()}
                      style={styles.saveRevBtn}
                    >
                      <Text style={styles.saveRevText}>Simpan Revisi</Text>
                    </Pressable>
                  ) : null}

                  {!isNewDraft && selectedOrderDetail && canCancel ? (
                    <Pressable
                      disabled={cancelOrderMutation.isPending}
                      onPress={() =>
                        askConfirm(
                          `Batalkan Nota ${selectedOrderDetail.queue_code}?`,
                          'Soft-hold stok akan segera dilepaskan kembali ke Stok Bebas Jual.',
                          'Batalkan Nota',
                          () => cancelOrderMutation.mutate(selectedOrderDetail.id)
                        )
                      }
                      style={styles.cancelBtn}
                    >
                      <Text style={styles.cancelBtnText}>Batalkan</Text>
                    </Pressable>
                  ) : null}

                  <Pressable
                    disabled={
                      !isTransactionEnabled || confirmMutation.isPending || draftLines.length === 0
                    }
                    onPress={openReservationModal}
                    style={[
                      styles.reserveBtn,
                      (!isTransactionEnabled ||
                        confirmMutation.isPending ||
                        draftLines.length === 0) &&
                        styles.btnDisabled,
                    ]}
                  >
                    <Ionicons name="bookmark-outline" size={16} color="#1d4ed8" />
                    <Text style={styles.reserveBtnText}>Reservasi (TTP-...)</Text>
                  </Pressable>

                  <Pressable
                    disabled={
                      !isTransactionEnabled || confirmMutation.isPending || draftLines.length === 0
                    }
                    onPress={() => confirmMutation.mutate({ mode: 'PICKUP_NOW' })}
                    style={[
                      styles.pickupNowBtn,
                      (!isTransactionEnabled ||
                        confirmMutation.isPending ||
                        draftLines.length === 0) &&
                        styles.btnDisabled,
                    ]}
                  >
                    {confirmMutation.isPending ? (
                      <ActivityIndicator size="small" color="#ffffff" />
                    ) : (
                      <>
                        <Ionicons name="checkmark-done-outline" size={18} color="#ffffff" />
                        <Text style={styles.pickupNowBtnText}>Selesai — Ambil Sekarang</Text>
                      </>
                    )}
                  </Pressable>
                </View>
              </View>
            ) : null}
          </>
        )}
      </View>

      {/* Modal Tambah Barang ke Nota (CatalogStockBrowser) */}
      <Modal
        visible={catalogModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setCatalogModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.catalogSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Tambah Barang ke Nota Kasir</Text>
              <Pressable onPress={() => setCatalogModalOpen(false)} style={styles.modalCloseBtn}>
                <Ionicons name="close" size={20} color="#0f172a" />
              </Pressable>
            </View>
            <CatalogStockBrowser
              sites={sortedSites}
              canAddToOrder
              onAddLine={handleAddLineFromCatalog}
            />
          </View>
        </View>
      </Modal>

      {/* Modal Konversi ke Reservasi / Titip Barang (TTP-...) */}
      <Modal
        visible={reservationModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setReservationModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.resSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Jadikan Reservasi / Titip Barang (TTP-...)</Text>
              <Pressable
                onPress={() => setReservationModalOpen(false)}
                style={styles.modalCloseBtn}
              >
                <Ionicons name="close" size={20} color="#0f172a" />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.resFormBody}>
              <Text style={styles.fieldLabel}>Nama Pelanggan *</Text>
              <TextInput
                value={resCustomerName}
                onChangeText={setResCustomerName}
                placeholder="Nama lengkap pelanggan / mandor"
                placeholderTextColor="#94a3b8"
                style={styles.inputField}
              />

              <Text style={styles.fieldLabel}>No. HP / WhatsApp</Text>
              <TextInput
                value={resCustomerPhone}
                onChangeText={setResCustomerPhone}
                placeholder="08..."
                placeholderTextColor="#94a3b8"
                keyboardType="phone-pad"
                style={styles.inputField}
              />

              <Text style={styles.fieldLabel}>Alamat Pengambilan / Proyek</Text>
              <TextInput
                value={resCustomerAddress}
                onChangeText={setResCustomerAddress}
                placeholder="Opsional"
                placeholderTextColor="#94a3b8"
                style={styles.inputField}
              />

              <Text style={styles.fieldLabel}>Batas Waktu Ambil (YYYY-MM-DD) *</Text>
              <View style={styles.presetDaysRow}>
                {[0, 3, 7, 14, 30].map((days) => {
                  const target = addDaysIsoDate(days);
                  const active = resPickupDeadline === target;
                  return (
                    <Pressable
                      key={days}
                      onPress={() => setResPickupDeadline(target)}
                      style={[styles.presetDayPill, active && styles.presetDayPillActive]}
                    >
                      <Text style={[styles.presetDayText, active && { color: '#ffffff' }]}>
                        {days === 0 ? 'Hari Ini' : `+${days} Hari`}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <TextInput
                value={resPickupDeadline}
                onChangeText={setResPickupDeadline}
                placeholder="YYYY-MM-DD"
                placeholderTextColor="#94a3b8"
                style={styles.inputField}
              />

              <Text style={styles.fieldLabel}>Catatan Titipan</Text>
              <TextInput
                value={resNotes}
                onChangeText={setResNotes}
                placeholder="Catatan khusus gudang / kasir"
                placeholderTextColor="#94a3b8"
                style={styles.inputField}
              />
            </ScrollView>

            <View style={styles.resFooter}>
              <Pressable
                onPress={() => setReservationModalOpen(false)}
                style={styles.cancelBtn}
              >
                <Text style={styles.cancelBtnText}>Batal</Text>
              </Pressable>
              <Pressable
                disabled={!isTransactionEnabled || confirmMutation.isPending}
                onPress={handleSubmitReservation}
                style={[
                  styles.confirmResBtn,
                  (!isTransactionEnabled || confirmMutation.isPending) && styles.btnDisabled,
                ]}
              >
                {confirmMutation.isPending ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.pickupNowBtnText}>Terbitkan Tiket Reservasi TTP</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <OrderReceiptPreviewModal
        visible={receiptModalState.visible}
        order={receiptModalState.order}
        reservations={receiptModalState.reservations}
        sites={sortedSites}
        autoPrintOnOpen={receiptModalState.autoPrintOnOpen}
        onClose={() =>
          setReceiptModalState({
            visible: false,
            order: null,
            reservations: [],
            autoPrintOnOpen: false,
          })
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: 'row', gap: 12, padding: 12 },
  leftPane: {
    flex: 0.9,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    overflow: 'hidden',
  },
  rightPane: {
    flex: 1.25,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    overflow: 'hidden',
  },
  leftHeader: {
    padding: 12,
    backgroundColor: '#f8fafc',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    gap: 8,
  },
  leftTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  panelTitle: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  panelSub: { fontSize: 11, color: '#64748b', marginTop: 1 },
  newOrderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#0f172a',
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 10,
  },
  newOrderBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '800' },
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
  filterRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: '#e2e8f0',
  },
  filterPillActive: { backgroundColor: '#0f172a' },
  filterPillText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  filterPillTextActive: { color: '#ffffff' },
  dateToggleBtn: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dateToggleBtnActive: { backgroundColor: '#2563eb' },
  refreshIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dateFilterPanel: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    padding: 8,
    gap: 6,
  },
  datePresetRow: { flexDirection: 'row', gap: 6 },
  datePresetChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#f1f5f9',
  },
  datePresetChipActive: { backgroundColor: '#2563eb' },
  datePresetText: { fontSize: 11, fontWeight: '700', color: '#334155' },
  datePresetTextActive: { color: '#ffffff' },
  dateInputsRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dateInput: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 8,
    height: 36,
    fontSize: 12,
    color: '#0f172a',
  },
  dateSep: { fontSize: 13, fontWeight: '700', color: '#64748b' },
  dateClearBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#fee2e2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  queueListContent: { padding: 12, gap: 8 },
  queueCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    padding: 11,
    gap: 6,
  },
  queueCardSelected: { borderColor: '#d97706', borderWidth: 2, backgroundColor: '#fffbeb' },
  queueCardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  queueCodePill: {
    backgroundColor: '#0f172a',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 8,
  },
  queueCodeText: { color: '#ffffff', fontSize: 13, fontWeight: '900' },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  statusText: { fontSize: 10, fontWeight: '800' },
  queueCustomer: { fontSize: 14, fontWeight: '700', color: '#0f172a' },
  queueMetaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  queueMeta: { fontSize: 11, color: '#64748b', fontWeight: '600' },
  queueCountdown: { fontSize: 12, fontWeight: '800', color: '#92400e' },
  queueModeTag: { fontSize: 11, fontWeight: '700', color: '#047857' },
  maintenanceBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#fef3c7',
    borderBottomWidth: 1,
    borderBottomColor: '#fcd34d',
  },
  maintenanceText: { flex: 1, fontSize: 12, fontWeight: '700', color: '#92400e' },
  maintenanceRefreshBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: '#fde68a',
  },
  maintenanceRefreshText: { fontSize: 11, fontWeight: '800', color: '#78350f' },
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
  detailTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  detailBadgeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  detailTitle: { fontSize: 18, fontWeight: '900', color: '#0f172a' },
  detailSub: { fontSize: 12, color: '#64748b', marginTop: 2 },
  addItemBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#d97706',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
  },
  addItemBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '800' },
  previewReceiptBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#e2e8f0',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
  },
  previewReceiptText: { color: '#0f172a', fontSize: 13, fontWeight: '800' },
  editorScroll: { padding: 12, gap: 10 },
  customerCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 10,
    gap: 8,
  },
  customerRow: { flexDirection: 'row', gap: 8 },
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
  emptyItemsCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#cbd5e1',
    padding: 20,
    alignItems: 'center',
  },
  emptyItemsText: { fontSize: 13, color: '#64748b', textAlign: 'center', lineHeight: 19 },
  lineCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    padding: 11,
    gap: 8,
  },
  lineHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  lineTitle: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  lineMeta: { fontSize: 12, color: '#64748b', marginTop: 2 },
  deleteBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#fee2e2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lineControls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  qtyBox: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  qtyStepBtn: {
    width: 34,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyStepText: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  qtyInput: {
    width: 62,
    height: 36,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    textAlign: 'center',
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
  },
  chipRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  chipActive: { backgroundColor: '#0f172a', borderColor: '#0f172a' },
  chipText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  chipTextActive: { color: '#ffffff' },
  siteChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  siteChipStore: { backgroundColor: '#ecfdf5', borderColor: '#86efac' },
  siteChipWarehouse: { backgroundColor: '#fffbeb', borderColor: '#fde68a' },
  siteChipActive: { backgroundColor: '#0f172a', borderColor: '#0f172a' },
  siteChipText: { fontSize: 12, fontWeight: '700', color: '#0f172a' },
  siteChipTextActive: { color: '#ffffff' },
  confirmedRefsCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 11,
    gap: 5,
  },
  confirmedRefsTitle: { fontSize: 13, fontWeight: '800', color: '#0f172a' },
  confirmedRefLine: { fontSize: 12, color: '#334155' },
  bold: { fontWeight: '800', color: '#0f172a' },
  actionFooter: {
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
    padding: 12,
    gap: 8,
  },
  summaryBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  summaryText: { fontSize: 12, color: '#475569', fontWeight: '600', flex: 1 },
  summaryEstimate: { fontSize: 14, fontWeight: '900', color: '#0f172a' },
  actionButtonsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' },
  saveRevBtn: {
    height: 44,
    paddingHorizontal: 13,
    borderRadius: 10,
    backgroundColor: '#fef3c7',
    borderWidth: 1,
    borderColor: '#f59e0b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveRevText: { fontSize: 13, fontWeight: '800', color: '#92400e' },
  cancelBtn: {
    height: 44,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: '#fee2e2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: { fontSize: 13, fontWeight: '800', color: '#b91c1c' },
  reserveBtn: {
    height: 44,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: '#eff6ff',
    borderWidth: 1.5,
    borderColor: '#3b82f6',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  reserveBtnText: { fontSize: 13, fontWeight: '800', color: '#1d4ed8' },
  pickupNowBtn: {
    height: 44,
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: '#15803d',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pickupNowBtnText: { fontSize: 13, fontWeight: '800', color: '#ffffff' },
  btnDisabled: { opacity: 0.45 },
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
  catalogSheet: {
    width: '100%',
    maxWidth: 960,
    height: '92%',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    overflow: 'hidden',
  },
  resSheet: {
    width: '100%',
    maxWidth: 560,
    maxHeight: '92%',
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
  resFormBody: { padding: 14, gap: 8 },
  fieldLabel: { fontSize: 12, fontWeight: '700', color: '#334155', marginTop: 4 },
  presetDaysRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  presetDayPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#e2e8f0',
  },
  presetDayPillActive: { backgroundColor: '#1d4ed8' },
  presetDayText: { fontSize: 12, fontWeight: '700', color: '#0f172a' },
  resFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  confirmResBtn: {
    height: 44,
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: '#1d4ed8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmedMetaLine: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '600',
  },
  ticketDetailBox: {
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 10,
    gap: 8,
    marginTop: 4,
  },
  ticketDetailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  timelineWrap: {
    paddingTop: 4,
    gap: 0,
  },
  timelineRow: {
    flexDirection: 'row',
    gap: 10,
  },
  timelineRail: {
    width: 14,
    alignItems: 'center',
  },
  timelineDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#2563eb',
    marginTop: 4,
  },
  timelineDotDone: {
    backgroundColor: '#16a34a',
  },
  timelineLine: {
    flex: 1,
    width: 2,
    backgroundColor: '#cbd5e1',
    marginTop: 2,
    minHeight: 16,
  },
  timelineBody: {
    flex: 1,
    paddingBottom: 10,
    gap: 2,
  },
  timelineTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  timelineTripLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0f172a',
  },
  timelineTime: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748b',
  },
  timelineMeta: {
    fontSize: 12,
    color: '#334155',
  },
  timelineItemText: {
    fontSize: 11,
    color: '#475569',
    marginLeft: 4,
  },
  timelineNote: {
    fontSize: 11,
    color: '#64748b',
    fontStyle: 'italic',
  },
  singlePickupBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 8,
    padding: 8,
    gap: 2,
  },
  ticketPendingHint: {
    fontSize: 12,
    color: '#92400e',
    fontStyle: 'italic',
  },
});

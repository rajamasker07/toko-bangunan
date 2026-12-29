import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  Pressable,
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
import { formatQty, formatRupiah } from '@sahabat/shared/format';
import { getBaseUnit } from '@sahabat/shared/unit-conversion';
import { AllocationBadges } from '../../src/components/AllocationBadges';
import { BarcodeScannerModal } from '../../src/components/BarcodeScannerModal';
import { PinTransactionModal } from '../../src/components/PinTransactionModal';
import { UnitCalculatorModal } from '../../src/components/UnitCalculatorModal';
import { VariantPickerModal } from '../../src/components/VariantPickerModal';
import { useAuth } from '../../src/context/AuthContext';
import { useDebouncedValue } from '../../src/hooks/useDebouncedValue';
import { kasirApi } from '../../src/services/apiClient';
import type {
  CatalogProduct,
  CatalogVariant,
  CatalogVariantUnit,
  OrderCartLine,
  ServiceOrder,
} from '../../src/types';
import { getSoftHoldRemainingInfo } from '../../src/utils/countdown';
import { toServiceOrderItemsPayload } from '../../src/utils/kasirOrder';
import {
  buildVariantSiteStockRows,
  pickDefaultFulfillmentSiteId,
  sortStorageSites,
  summarizeTotalAvailableStock,
} from '../../src/utils/siteStock';

function createCartSessionId(): string {
  return `cs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

type SearchMode = 'hybrid' | 'keyword';
type RightPanelTab = 'cart' | 'queue';

function askConfirm(title: string, message: string, onConfirm: () => void): void {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
    if (window.confirm(`${title}\n\n${message}`)) {
      onConfirm();
    }
    return;
  }
  Alert.alert(title, message, [
    { text: 'Batal', style: 'cancel' },
    { text: 'Ya, Batalkan Nota', style: 'destructive', onPress: onConfirm },
  ]);
}

export default function PelayananWorkspaceScreen() {
  const { width } = useWindowDimensions();
  const isLandscapeTwoCol = width >= 768;
  const queryClient = useQueryClient();
  const { can } = useAuth();

  const canCreateOrder = can('orders:create');
  const canCancelOrder = can('orders:cancel');

  // Kiri: Pencarian AI Hybrid + Barcode
  const [searchInput, setSearchInput] = useState('');
  const [cartSessionId, setCartSessionId] = useState<string>(() => createCartSessionId());
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [holdingVariantIds, setHoldingVariantIds] = useState<Record<string, boolean>>({});
  const [searchMode, setSearchMode] = useState<SearchMode>('hybrid');
  const debouncedSearch = useDebouncedValue(searchInput, 300);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanStatusMsg, setScanStatusMsg] = useState('');
  const [selectedVariantByProduct, setSelectedVariantByProduct] = useState<Record<string, string>>(
    {}
  );
  const [calculatorTarget, setCalculatorTarget] = useState<{
    product: CatalogProduct;
    variant: CatalogVariant;
  } | null>(null);
  const [variantPickerProduct, setVariantPickerProduct] = useState<CatalogProduct | null>(null);

  // Kanan: Keranjang Nota P-... & Antrean Aktif
  const [rightTab, setRightTab] = useState<RightPanelTab>('cart');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [cartLines, setCartLines] = useState<OrderCartLine[]>([]);
  const [submittedOrder, setSubmittedOrder] = useState<ServiceOrder | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Detik hitung mundur soft-hold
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

  const { data: orderConfig } = useQuery({
    queryKey: ['service-order-config'],
    queryFn: () => kasirApi.getServiceOrderConfig(),
    enabled: can('orders:read'),
  });

  const {
    data: products = [],
    isLoading: loadingProducts,
    isFetching: fetchingProducts,
    refetch: refetchProducts,
  } = useQuery({
    queryKey: ['products', debouncedSearch, searchMode],
    queryFn: () =>
      kasirApi.getProducts({
        search: debouncedSearch.trim() || undefined,
        mode: searchMode,
        saleStatus: 'active',
        limit: 40,
      }),
    enabled: can('products:read'),
  });

  const {
    data: activeOrdersRes,
    isLoading: loadingQueue,
    refetch: refetchQueue,
  } = useQuery({
    queryKey: ['service-orders', 'WAITING_CASHIER'],
    queryFn: () =>
      kasirApi.listServiceOrders({
        status: 'WAITING_CASHIER',
        limit: 30,
      }),
    enabled: can('orders:read'),
    refetchInterval: 15_000,
  });

  const activeQueueOrders = useMemo(
    () => activeOrdersRes?.data || [],
    [activeOrdersRes?.data]
  );

  // Sinkronkan submittedOrder bila status di queue berubah atau kadaluarsa
  useEffect(() => {
    if (!submittedOrder) return;
    const match = activeQueueOrders.find((o) => o.id === submittedOrder.id);
    if (match) {
      setSubmittedOrder(match);
    }
  }, [activeQueueOrders, submittedOrder]);

  // Peta stok bebas saat ini untuk semua varian yang ada di katalog & cart
  const variantStockMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof buildVariantSiteStockRows>>();
    for (const p of products) {
      for (const v of p.variants || []) {
        map.set(v.id, buildVariantSiteStockRows(v, sortedSites));
      }
    }
    return map;
  }, [products, sortedSites]);

  // Agregat qty_base per (variantId, fulfillmentSiteId) di seluruh keranjang
  const cartDemandByVariantSite = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of cartLines) {
      const k = `${line.variantId}::${line.fulfillmentSiteId}`;
      const qtyBase = roundQty(line.qtyUnit * line.conversionFactor);
      map.set(k, roundQty((map.get(k) || 0) + qtyBase));
    }
    return map;
  }, [cartLines]);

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
        setCartLines((prev) =>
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
        setCartLines((prev) =>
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

  const addLineToCart = useCallback(
    (params: {
      product: CatalogProduct;
      variant: CatalogVariant;
      unit?: CatalogVariantUnit;
      qtyUnit?: number;
      fulfillmentSiteId?: string;
    }) => {
      const units = params.variant.units || [];
      const chosenUnit = params.unit || getBaseUnit(units) || units[0];
      if (!chosenUnit) {
        setFeedbackBanner({
          type: 'error',
          text: `Varian "${params.variant.variant_name}" belum memiliki satuan harga jual.`,
        });
        return;
      }

      const siteRows = buildVariantSiteStockRows(params.variant, sortedSites);
      const chosenSiteId =
        params.fulfillmentSiteId || pickDefaultFulfillmentSiteId(siteRows, params.qtyUnit || 1);

      if (!chosenSiteId) {
        setFeedbackBanner({
          type: 'error',
          text: 'Master titik lokasi (Toko Utama / Gudang) belum tersedia.',
        });
        return;
      }

      const qtyToAdd = Math.max(0.01, roundQty(params.qtyUnit ?? 1));
      const baseUnit = getBaseUnit(units);
      const factor = Math.max(0.0001, parseDecimal(chosenUnit.conversion_factor, 1));
      const lineKey = `${params.variant.id}::${chosenUnit.unit_name}`;

      let nextTotalBase = 0;
      let existed = false;
      setCartLines((prev) => {
        const existingIdx = prev.findIndex((item) => item.key === lineKey);
        let nextList: OrderCartLine[];
        if (existingIdx !== -1) {
          existed = true;
          nextList = [...prev];
          nextList[existingIdx] = {
            ...nextList[existingIdx],
            qtyUnit: roundQty(nextList[existingIdx].qtyUnit + qtyToAdd),
          };
        } else {
          const nextLine: OrderCartLine = {
            key: lineKey,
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
            wholesalePrice:
              chosenUnit.wholesale_price != null
                ? parseDecimal(chosenUnit.wholesale_price, 0)
                : null,
            qtyUnit: qtyToAdd,
            fulfillmentSiteId: chosenSiteId,
          };
          nextList = [...prev, nextLine];
        }
        nextTotalBase = roundQty(
          nextList
            .filter((l) => l.variantId === params.variant.id)
            .reduce((sum, l) => sum + l.qtyUnit * l.conversionFactor, 0)
        );
        return nextList;
      });

      setSubmittedOrder(null);
      setRightTab('cart');
      setFeedbackBanner(null);

      void syncVariantHold(
        cartSessionId,
        params.variant.id,
        nextTotalBase || roundQty(qtyToAdd * factor),
        existed ? 'update' : 'reserve'
      );
    },
    [sortedSites, cartSessionId, syncVariantHold]
  );

  const handleBarcodeScanned = useCallback(
    async (code: string) => {
      setScannerOpen(false);
      setScanStatusMsg(`Mencari barcode "${code}"...`);
      try {
        const res = await kasirApi.getProductByBarcode(code);
        setSearchInput(res.product.name);
        if (res.matched_variant_id && res.matched_variant) {
          setSelectedVariantByProduct((prev) => ({
            ...prev,
            [res.product.id]: res.matched_variant_id!,
          }));
          setCalculatorTarget({ product: res.product, variant: res.matched_variant });
          setScanStatusMsg(
            `Ditemukan: ${res.product.name} — ${res.matched_variant.variant_name}`
          );
        } else {
          setScanStatusMsg(`Ditemukan produk: ${res.product.name}. Pilih varian yang sesuai.`);
        }
      } catch (err: any) {
        setSearchInput(code);
        setScanStatusMsg(
          err?.message || `Barcode "${code}" tidak ditemukan, dialihkan ke pencarian.`
        );
      }
    },
    []
  );

  const updateCartLineQty = (key: string, nextQty: number) => {
    const safeQty = Math.max(0.01, roundQty(nextQty));
    let targetVariantId = '';
    let nextTotalBase = 0;
    setCartLines((prev) => {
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
    if (targetVariantId && nextTotalBase > 0) {
      void syncVariantHold(cartSessionId, targetVariantId, nextTotalBase, 'update');
    }
  };

  const updateCartLineUnit = (key: string, unit: CatalogVariantUnit) => {
    const factor = Math.max(0.0001, parseDecimal(unit.conversion_factor, 1));
    let targetVariantId = '';
    let nextTotalBase = 0;
    setCartLines((prev) => {
      const nextList = prev.map((l) => {
        if (l.key === key) {
          targetVariantId = l.variantId;
          return {
            ...l,
            unitName: unit.unit_name,
            conversionFactor: factor,
            sellPrice: parseDecimal(unit.sell_price, 0),
            wholesalePrice:
              unit.wholesale_price != null ? parseDecimal(unit.wholesale_price, 0) : null,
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
    if (targetVariantId && nextTotalBase > 0) {
      void syncVariantHold(cartSessionId, targetVariantId, nextTotalBase, 'update');
    }
  };

  const removeCartLine = (key: string) => {
    const target = cartLines.find((l) => l.key === key);
    const nextList = cartLines.filter((l) => l.key !== key);
    setCartLines(nextList);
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

  const hasStockViolation = useMemo(() => {
    return cartLines.some((line) => Boolean(line.holdError));
  }, [cartLines]);

  const cartSummary = useMemo(() => {
    let totalEstimatedSell = 0;
    let mainStoreLines = 0;
    let warehouseLines = 0;

    for (const l of cartLines) {
      totalEstimatedSell += Math.round(l.qtyUnit * l.sellPrice);
      const site = sortedSites.find((s) => s.id === l.fulfillmentSiteId);
      if (site?.site_type === 'MAIN_STORE') {
        mainStoreLines += 1;
      } else {
        warehouseLines += 1;
      }
    }
    return { totalEstimatedSell, mainStoreLines, warehouseLines };
  }, [cartLines, sortedSites]);

  const createOrderMutation = useMutation({
    mutationFn: (pin: string) =>
      kasirApi.createServiceOrder({
        customer_name: customerName.trim() || null,
        customer_phone: customerPhone.trim() || null,
        notes: orderNotes.trim() || null,
        pin,
        items: toServiceOrderItemsPayload(cartLines),
      }),
    onSuccess: async (created) => {
      setPinModalOpen(false);
      setPinError(null);
      void kasirApi.clearCartHolds({ cart_session_id: cartSessionId }).catch(() => undefined);
      setCartSessionId(createCartSessionId());
      setSubmittedOrder(created);
      setCartLines([]);
      setCustomerName('');
      setCustomerPhone('');
      setOrderNotes('');
      setFeedbackBanner({
        type: 'success',
        text: `Nota ${created.queue_code} terkirim ke Kasir oleh ${created.created_by_name || 'Pelayan'}. Stok ditahan (soft-hold).`,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['products'] }),
        queryClient.invalidateQueries({ queryKey: ['service-orders'] }),
      ]);
    },
    onError: (err: any) => {
      const msg = err?.message || 'Gagal mengirim nota pesanan ke Kasir.';
      setPinError(msg);
      setFeedbackBanner({
        type: 'error',
        text: msg,
      });
    },
  });

  const cancelOrderMutation = useMutation({
    mutationFn: (orderId: string) =>
      kasirApi.cancelServiceOrder(orderId, 'Dibatalkan oleh staf pelayanan'),
    onSuccess: async (cancelled) => {
      if (submittedOrder?.id === cancelled.id) {
        setSubmittedOrder(null);
      }
      setFeedbackBanner({
        type: 'success',
        text: `Nota ${cancelled.queue_code} dibatalkan. Soft-hold stok telah dilepaskan.`,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['products'] }),
        queryClient.invalidateQueries({ queryKey: ['service-orders'] }),
      ]);
    },
    onError: (err: any) => {
      setFeedbackBanner({
        type: 'error',
        text: err?.message || 'Gagal membatalkan nota pesanan.',
      });
    },
  });

  const handleCancelOrderPress = (order: ServiceOrder) => {
    askConfirm(
      `Batalkan Nota ${order.queue_code}?`,
      'Soft-hold stok untuk nota ini akan segera dilepaskan kembali ke Stok Bebas Jual.',
      () => cancelOrderMutation.mutate(order.id)
    );
  };

  const renderProductCard = ({ item }: { item: CatalogProduct }) => {
    const variants = item.variants || [];
    const activeVariant =
      variants.find((v) => v.id === selectedVariantByProduct[item.id]) || variants[0];
    if (!activeVariant) return null;

    const units = activeVariant.units || [];
    const baseUnit = getBaseUnit(units) || units[0];
    const baseUnitName = baseUnit?.unit_name || 'Unit';
    const siteRows = buildVariantSiteStockRows(activeVariant, sortedSites);
    const { totalAvailable, hasUnverified: hasUnverifiedSite } =
      summarizeTotalAvailableStock(siteRows);
    const isTotalOut = !hasUnverifiedSite && totalAvailable <= 0;
    const hasMultiVariants = variants.length > 1 || item.has_variants;

    return (
      <View style={styles.productCard}>
        <View style={styles.productHeader}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Text style={styles.productTitle}>{item.name}</Text>
              {hasUnverifiedSite ? (
                <View style={styles.unverifiedBadge}>
                  <Text style={styles.unverifiedBadgeText}>⚠️ Belum Opname</Text>
                </View>
              ) : null}
            </View>
            <Text style={styles.productMeta}>
              {item.category_name || 'Umum'}
              {item.brand ? ` • ${item.brand}` : ''} • SKU: {activeVariant.sku || item.sku}
              {activeVariant.barcode || item.barcode
                ? ` • Barcode: ${activeVariant.barcode || item.barcode}`
                : ''}
            </Text>
          </View>
          <Pressable
            onPress={() => setCalculatorTarget({ product: item, variant: activeVariant })}
            style={styles.calcBtn}
          >
            <Ionicons name="calculator-outline" size={15} color="#0f172a" />
            <Text style={styles.calcBtnText}>Kalkulator Satuan</Text>
          </Pressable>
        </View>

        {/* Pemilih Varian via Popup */}
        {hasMultiVariants ? (
          <Pressable
            onPress={() => setVariantPickerProduct(item)}
            style={styles.variantTriggerBtn}
          >
            <Ionicons name="color-filter-outline" size={16} color="#0f172a" />
            <Text style={styles.variantTriggerText} numberOfLines={1}>
              Varian ({variants.length}): {activeVariant.variant_name}
            </Text>
            <Ionicons name="chevron-down" size={16} color="#475569" />
          </Pressable>
        ) : null}

        {/* Sisa Stok Bebas (Detail per gudang tersedia di menu Cek Stok) */}
        <View style={styles.freeStockRow}>
          <Ionicons
            name="cube-outline"
            size={15}
            color={isTotalOut ? '#b91c1c' : hasUnverifiedSite ? '#b45309' : '#047857'}
          />
          <Text
            style={[
              styles.freeStockText,
              isTotalOut && styles.siteStockValueEmpty,
              hasUnverifiedSite && styles.siteStockValueUnverified,
            ]}
          >
            Sisa Stok Bebas: {formatQty(totalAvailable)} {baseUnitName}
          </Text>
        </View>

        {/* Daftar Harga Jual & Grosir (Tanpa HPP) */}
        <View style={styles.priceStrip}>
          {units.map((u) => (
            <View key={u.id} style={styles.priceTag}>
              <Text style={styles.priceTagMain}>
                {formatRupiah(u.sell_price)} / {u.unit_name}
              </Text>
              {u.wholesale_price != null && Number(u.wholesale_price) > 0 ? (
                <Text style={styles.priceTagWholesale}>
                  Grosir: {formatRupiah(u.wholesale_price)}
                </Text>
              ) : null}
            </View>
          ))}
        </View>

        <Pressable
          disabled={!canCreateOrder}
          onPress={() => {
            if (variants.length > 1) {
              setVariantPickerProduct(item);
              return;
            }
            addLineToCart({
              product: item,
              variant: activeVariant,
              unit: baseUnit,
              qtyUnit: 1,
            });
          }}
          style={[
            styles.quickAddBtn,
            !canCreateOrder && styles.quickAddBtnDisabled,
          ]}
        >
          <Ionicons
            name={variants.length > 1 ? 'color-filter-outline' : 'add-circle-outline'}
            size={18}
            color={!canCreateOrder ? '#94a3b8' : '#ffffff'}
          />
          <Text
            style={[
              styles.quickAddText,
              !canCreateOrder && styles.quickAddTextDisabled,
            ]}
          >
            {variants.length > 1 ? 'Pilih Varian & Tambah' : '+ Tambah ke Nota (Otomatis)'}
          </Text>
        </Pressable>
      </View>
    );
  };

  const renderOrderTicketCard = (order: ServiceOrder, isHighlighted: boolean) => {
    const countdown = getSoftHoldRemainingInfo(order.expires_at, nowMs);
    const items = order.items || [];

    return (
      <View
        key={order.id}
        style={[
          styles.ticketCard,
          isHighlighted && styles.ticketCardHighlighted,
        ]}
      >
        <View style={styles.ticketTopRow}>
          <View style={styles.queueCodeBadge}>
            <Text style={styles.queueCodeText}>{order.queue_code}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.ticketTitle}>
              {order.customer_name || 'Pelanggan Umum'}
              {order.customer_phone ? ` • ${order.customer_phone}` : ''}
            </Text>
            <Text style={styles.ticketSub}>
              {order.item_count ?? items.length} item • Dibuat oleh {order.created_by_name || 'Pelayanan'}
            </Text>
          </View>
          <View
            style={[
              styles.countdownPill,
              countdown.isExpired
                ? styles.countdownExpired
                : countdown.isUrgent
                  ? styles.countdownUrgent
                  : styles.countdownActive,
            ]}
          >
            <Ionicons
              name="time-outline"
              size={14}
              color={countdown.isExpired || countdown.isUrgent ? '#b91c1c' : '#92400e'}
            />
            <Text
              style={[
                styles.countdownText,
                (countdown.isExpired || countdown.isUrgent) && { color: '#b91c1c' },
              ]}
            >
              {countdown.isExpired ? 'Soft-Hold Habis' : `Sisa ${countdown.formattedLabel}`}
            </Text>
          </View>
        </View>

        {items.length > 0 ? (
          <View style={styles.ticketItemsList}>
            {items.map((it) => {
              const isStore = it.fulfillment_site_type === 'MAIN_STORE';
              return (
                <View key={it.id} style={styles.ticketItemRow}>
                  <Text style={styles.ticketItemName} numberOfLines={1}>
                    • {it.product_name || 'Produk'} ({it.variant_name || 'Varian'})
                  </Text>
                  <Text style={styles.ticketItemQty}>
                    {formatQty(it.qty_unit)} {it.unit_name}
                  </Text>
                  <View
                    style={[
                      styles.ticketSiteTag,
                      isStore ? styles.ticketSiteStore : styles.ticketSiteWarehouse,
                    ]}
                  >
                    <Text style={styles.ticketSiteTagText}>
                      {it.fulfillment_site_name || it.fulfillment_site_code || 'Lokasi'}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
        ) : null}

        <View style={styles.ticketActionsRow}>
          {isHighlighted ? (
            <Pressable
              onPress={() => {
                setSubmittedOrder(null);
                setRightTab('cart');
              }}
              style={styles.newOrderBtn}
            >
              <Ionicons name="add-outline" size={16} color="#ffffff" />
              <Text style={styles.newOrderBtnText}>Nota Pelanggan Baru</Text>
            </Pressable>
          ) : null}

          {canCancelOrder && order.status === 'WAITING_CASHIER' ? (
            <Pressable
              disabled={cancelOrderMutation.isPending}
              onPress={() => handleCancelOrderPress(order)}
              style={styles.cancelOrderBtn}
            >
              <Ionicons name="close-circle-outline" size={16} color="#b91c1c" />
              <Text style={styles.cancelOrderBtnText}>Batalkan Nota</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <View style={[styles.workspace, !isLandscapeTwoCol && styles.workspaceStacked]}>
      {/* PANEL KIRI: Cek Stok Multi-Lokasi */}
      <View style={[styles.leftPane, !isLandscapeTwoCol && { flex: 1 }]}>
        <View style={styles.searchHeader}>
          <View style={styles.searchBarRow}>
            <View style={styles.searchInputWrap}>
              <Ionicons name="search" size={18} color="#64748b" />
              <TextInput
                value={searchInput}
                onChangeText={(t) => {
                  setSearchInput(t);
                  setScanStatusMsg('');
                }}
                placeholder="Cari semen, pipa, keramik, cat, ukuran, atau SKU..."
                placeholderTextColor="#94a3b8"
                style={styles.searchInput}
              />
              {searchInput ? (
                <Pressable onPress={() => setSearchInput('')}>
                  <Ionicons name="close-circle" size={18} color="#94a3b8" />
                </Pressable>
              ) : null}
            </View>

            <Pressable onPress={() => setScannerOpen(true)} style={styles.scanBtn}>
              <Ionicons name="barcode-outline" size={18} color="#ffffff" />
              <Text style={styles.scanBtnText}>Scan</Text>
            </Pressable>

            <Pressable onPress={() => refetchProducts()} style={styles.refreshBtn}>
              <Ionicons
                name="refresh"
                size={18}
                color="#0f172a"
              />
            </Pressable>
          </View>

          <View style={styles.searchMetaRow}>
            <View style={styles.modeToggleGroup}>
              <Pressable
                onPress={() => setSearchMode('hybrid')}
                style={[styles.modePill, searchMode === 'hybrid' && styles.modePillActive]}
              >
                <Ionicons
                  name="sparkles-outline"
                  size={13}
                  color={searchMode === 'hybrid' ? '#ffffff' : '#475569'}
                />
                <Text
                  style={[
                    styles.modePillText,
                    searchMode === 'hybrid' && styles.modePillTextActive,
                  ]}
                >
                  AI Hybrid
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setSearchMode('keyword')}
                style={[styles.modePill, searchMode === 'keyword' && styles.modePillActive]}
              >
                <Text
                  style={[
                    styles.modePillText,
                    searchMode === 'keyword' && styles.modePillTextActive,
                  ]}
                >
                  Kata Kunci
                </Text>
              </Pressable>
            </View>

            <Text style={styles.resultCountText}>
              {fetchingProducts ? 'Memuat stok...' : `${products.length} produk`}
            </Text>
          </View>

          {scanStatusMsg ? (
            <View style={styles.scanBanner}>
              <Ionicons name="qr-code-outline" size={14} color="#1d4ed8" />
              <Text style={styles.scanBannerText}>{scanStatusMsg}</Text>
            </View>
          ) : null}
        </View>

        {loadingProducts ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color="#d97706" />
          </View>
        ) : (
          <FlatList
            data={products}
            keyExtractor={(item) => item.id}
            renderItem={renderProductCard}
            contentContainerStyle={styles.productListContent}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Ionicons name="cube-outline" size={36} color="#94a3b8" />
                <Text style={styles.emptyTitle}>Produk tidak ditemukan</Text>
                <Text style={styles.emptySub}>
                  Coba ubah kata kunci pencarian AI Hybrid atau pindai barcode kemasan.
                </Text>
              </View>
            }
          />
        )}
      </View>

      {/* PANEL KANAN: Keranjang Nota P-... & Antrean Kasir */}
      <View style={[styles.rightPane, !isLandscapeTwoCol && { flex: 1 }]}>
        <View style={styles.rightHeader}>
          <Pressable
            onPress={() => setRightTab('cart')}
            style={[styles.rightTabBtn, rightTab === 'cart' && styles.rightTabBtnActive]}
          >
            <Text
              style={[styles.rightTabText, rightTab === 'cart' && styles.rightTabTextActive]}
            >
              Keranjang Nota ({cartLines.length})
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setRightTab('queue')}
            style={[styles.rightTabBtn, rightTab === 'queue' && styles.rightTabBtnActive]}
          >
            <Text
              style={[styles.rightTabText, rightTab === 'queue' && styles.rightTabTextActive]}
            >
              Antrean Kasir ({activeQueueOrders.length})
            </Text>
          </Pressable>

          <Pressable onPress={() => refetchQueue()} style={styles.smallRefreshBtn}>
            <Ionicons name="refresh-outline" size={16} color="#475569" />
          </Pressable>
        </View>

        {feedbackBanner ? (
          <View
            style={[
              styles.feedbackBanner,
              feedbackBanner.type === 'success'
                ? styles.feedbackSuccess
                : styles.feedbackError,
            ]}
          >
            <Text
              style={[
                styles.feedbackText,
                feedbackBanner.type === 'success'
                  ? { color: '#166534' }
                  : { color: '#b91c1c' },
              ]}
            >
              {feedbackBanner.text}
            </Text>
            <Pressable onPress={() => setFeedbackBanner(null)}>
              <Ionicons name="close" size={16} color="#475569" />
            </Pressable>
          </View>
        ) : null}

        {rightTab === 'cart' ? (
          <View style={styles.cartContainer}>
            {submittedOrder ? (
              <ScrollView contentContainerStyle={styles.scrollPad}>
                {renderOrderTicketCard(submittedOrder, true)}
              </ScrollView>
            ) : (
              <>
                <View style={styles.customerFieldsRow}>
                  <TextInput
                    value={customerName}
                    onChangeText={setCustomerName}
                    placeholder="Nama Pelanggan (opsional)"
                    placeholderTextColor="#94a3b8"
                    style={[styles.smallInput, { flex: 1.2 }]}
                  />
                  <TextInput
                    value={customerPhone}
                    onChangeText={setCustomerPhone}
                    placeholder="No. HP (opsional)"
                    placeholderTextColor="#94a3b8"
                    keyboardType="phone-pad"
                    style={[styles.smallInput, { flex: 1 }]}
                  />
                </View>

                <TextInput
                  value={orderNotes}
                  onChangeText={setOrderNotes}
                  placeholder="Catatan pesanan (opsional, misal: diantar sore)"
                  placeholderTextColor="#94a3b8"
                  style={styles.noteInput}
                />

                <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.cartListContent}>
                  {cartLines.length === 0 ? (
                    <View style={styles.emptyCartBox}>
                      <Ionicons name="receipt-outline" size={40} color="#cbd5e1" />
                      <Text style={styles.emptyTitle}>Nota Pesanan Masih Kosong</Text>
                      <Text style={styles.emptySub}>
                        Pilih barang & lokasi pengambilan (Toko Utama atau Gudang) dari panel kiri untuk dikirim ke Kasir.
                      </Text>
                    </View>
                  ) : (
                    cartLines.map((line) => {
                      const baseQty = roundQty(line.qtyUnit * line.conversionFactor);
                      const siteRows = variantStockMap.get(line.variantId) || [];
                      const selectedSiteRow = siteRows.find(
                        (s) => s.site_id === line.fulfillmentSiteId
                      );
                      const totalSiteDemand =
                        cartDemandByVariantSite.get(
                          `${line.variantId}::${line.fulfillmentSiteId}`
                        ) || baseQty;
                      const isOver =
                        Boolean(selectedSiteRow) &&
                        totalSiteDemand > (selectedSiteRow?.available_stock ?? 0);

                      return (
                        <View
                          key={line.key}
                          style={[styles.cartLineCard, isOver && styles.cartLineCardWarn]}
                        >
                          <View style={styles.cartLineHeader}>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.cartLineTitle} numberOfLines={1}>
                                {line.productName} — {line.variantName}
                              </Text>
                              <Text style={styles.cartLineSub}>
                                {formatRupiah(line.sellPrice)} / {line.unitName} • Subtotal:{' '}
                                {formatRupiah(Math.round(line.qtyUnit * line.sellPrice))}
                              </Text>
                            </View>
                            <Pressable
                              onPress={() => removeCartLine(line.key)}
                              style={styles.removeBtn}
                            >
                              <Ionicons name="trash-outline" size={16} color="#dc2626" />
                            </Pressable>
                          </View>

                          {/* Pemilih Satuan + Stepper Qty */}
                          <View style={styles.cartControlsRow}>
                            <View style={styles.stepperWrap}>
                              <Pressable
                                onPress={() => updateCartLineQty(line.key, line.qtyUnit - 1)}
                                style={styles.qtyStepBtn}
                              >
                                <Text style={styles.qtyStepText}>-</Text>
                              </Pressable>
                              <TextInput
                                value={String(line.qtyUnit)}
                                onChangeText={(txt) => {
                                  const parsed = parseDecimal(txt, 0);
                                  if (parsed > 0) updateCartLineQty(line.key, parsed);
                                }}
                                keyboardType="decimal-pad"
                                style={styles.qtyInlineInput}
                              />
                              <Pressable
                                onPress={() => updateCartLineQty(line.key, line.qtyUnit + 1)}
                                style={styles.qtyStepBtn}
                              >
                                <Text style={styles.qtyStepText}>+</Text>
                              </Pressable>
                              <Text style={styles.baseConvHint}>
                                = {formatQty(baseQty)} {line.baseUnitName}
                              </Text>
                            </View>

                            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                              <View style={{ flexDirection: 'row', gap: 5 }}>
                                {line.units.map((u) => {
                                  const active = u.unit_name === line.unitName;
                                  return (
                                    <Pressable
                                      key={u.id}
                                      onPress={() => updateCartLineUnit(line.key, u)}
                                      style={[styles.miniPill, active && styles.miniPillActive]}
                                    >
                                      <Text
                                        style={[
                                          styles.miniPillText,
                                          active && styles.miniPillTextActive,
                                        ]}
                                      >
                                        {u.unit_name}
                                      </Text>
                                    </Pressable>
                                  );
                                })}
                              </View>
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
                            fallbackSiteName={selectedSiteRow?.site_name}
                          />
                        </View>
                      );
                    })
                  )}
                </ScrollView>

                {/* Sticky Footer Nota */}
                <View style={styles.cartFooter}>
                  <View style={styles.footerSummaryRow}>
                    <View>
                      <Text style={styles.footerSummaryTitle}>
                        Total Estimasi: {formatRupiah(cartSummary.totalEstimatedSell)}
                      </Text>
                      <Text style={styles.footerSummarySub}>
                        {cartSummary.mainStoreLines} item Toko Utama • {cartSummary.warehouseLines}{' '}
                        item Gudang • Soft-hold {orderConfig?.soft_hold_ttl_minutes ?? 120} menit
                      </Text>
                    </View>
                    {cartLines.length > 0 ? (
                      <Pressable onPress={() => setCartLines([])} style={styles.clearBtn}>
                        <Text style={styles.clearBtnText}>Kosongkan</Text>
                      </Pressable>
                    ) : null}
                  </View>

                  <Pressable
                    disabled={
                      !canCreateOrder ||
                      cartLines.length === 0 ||
                      hasStockViolation ||
                      createOrderMutation.isPending
                    }
                    onPress={() => {
                      setPinError(null);
                      setPinModalOpen(true);
                    }}
                    style={[
                      styles.submitOrderBtn,
                      (!canCreateOrder ||
                        cartLines.length === 0 ||
                        hasStockViolation ||
                        createOrderMutation.isPending) &&
                        styles.submitOrderBtnDisabled,
                    ]}
                  >
                    {createOrderMutation.isPending ? (
                      <ActivityIndicator color="#ffffff" />
                    ) : (
                      <>
                        <Ionicons name="paper-plane" size={17} color="#ffffff" />
                        <Text style={styles.submitOrderBtnText}>
                          {hasStockViolation
                            ? 'Periksa Stok Lokasi Melebihi Batas'
                            : 'Kirim ke Kasir (Buat Antrean P-...)'}
                        </Text>
                      </>
                    )}
                  </Pressable>
                </View>
              </>
            )}
          </View>
        ) : (
          /* Sub-Tab Antrean Aktif WAITING_CASHIER */
          <View style={styles.cartContainer}>
            {loadingQueue ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="large" color="#d97706" />
              </View>
            ) : (
              <ScrollView contentContainerStyle={styles.scrollPad}>
                {activeQueueOrders.length === 0 ? (
                  <View style={styles.emptyCartBox}>
                    <Ionicons name="hourglass-outline" size={38} color="#cbd5e1" />
                    <Text style={styles.emptyTitle}>Belum Ada Antrean Menunggu Kasir</Text>
                    <Text style={styles.emptySub}>
                      Nota pelayanan (P-...) yang masih aktif menahan stok (soft-hold) akan tampil di sini.
                    </Text>
                  </View>
                ) : (
                  activeQueueOrders.map((order) =>
                    renderOrderTicketCard(order, submittedOrder?.id === order.id)
                  )
                )}
              </ScrollView>
            )}
          </View>
        )}
      </View>

      <PinTransactionModal
        visible={pinModalOpen}
        submitting={createOrderMutation.isPending}
        errorMessage={pinError}
        onClose={() => {
          if (!createOrderMutation.isPending) {
            setPinModalOpen(false);
            setPinError(null);
          }
        }}
        onSubmit={(pin) => {
          setPinError(null);
          createOrderMutation.mutate(pin);
        }}
      />

      <BarcodeScannerModal
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScanned={handleBarcodeScanned}
      />

      <UnitCalculatorModal
        visible={Boolean(calculatorTarget)}
        product={calculatorTarget?.product || null}
        variant={calculatorTarget?.variant || null}
        sites={sortedSites}
        onClose={() => setCalculatorTarget(null)}
        onAddToCart={(payload) => addLineToCart(payload)}
      />

      <VariantPickerModal
        visible={Boolean(variantPickerProduct)}
        product={variantPickerProduct}
        sites={sortedSites}
        selectedVariantId={
          variantPickerProduct ? selectedVariantByProduct[variantPickerProduct.id] : undefined
        }
        canAddToOrder={canCreateOrder}
        onClose={() => setVariantPickerProduct(null)}
        onSelectVariant={(variant) => {
          if (!variantPickerProduct) return;
          setSelectedVariantByProduct((prev) => ({
            ...prev,
            [variantPickerProduct.id]: variant.id,
          }));
        }}
        onAddToCart={canCreateOrder ? (payload) => addLineToCart(payload) : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  workspace: { flex: 1, flexDirection: 'row', gap: 12, padding: 12 },
  workspaceStacked: { flexDirection: 'column' },
  leftPane: {
    flex: 1.25,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    overflow: 'hidden',
  },
  rightPane: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    overflow: 'hidden',
  },
  searchHeader: {
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
    gap: 8,
  },
  searchBarRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  searchInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 42,
  },
  searchInput: { flex: 1, fontSize: 14, color: '#0f172a' },
  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#0f172a',
    height: 42,
    paddingHorizontal: 13,
    borderRadius: 10,
  },
  scanBtnText: { color: '#ffffff', fontWeight: '700', fontSize: 13 },
  refreshBtn: {
    width: 42,
    height: 42,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modeToggleGroup: { flexDirection: 'row', gap: 6 },
  modePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#e2e8f0',
  },
  modePillActive: { backgroundColor: '#d97706' },
  modePillText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  modePillTextActive: { color: '#ffffff' },
  resultCountText: { fontSize: 12, fontWeight: '600', color: '#64748b' },
  scanBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#eff6ff',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  scanBannerText: { fontSize: 12, color: '#1d4ed8', fontWeight: '600', flex: 1 },
  productListContent: { padding: 12, gap: 10 },
  productCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 12,
    gap: 9,
  },
  productHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  productTitle: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  productMeta: { fontSize: 12, color: '#64748b', marginTop: 2 },
  calcBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
  },
  calcBtnText: { fontSize: 11, fontWeight: '700', color: '#0f172a' },
  variantPillsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  variantPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  variantPillSelected: { backgroundColor: '#0f172a', borderColor: '#0f172a' },
  variantPillText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  variantPillTextSelected: { color: '#ffffff' },
  siteStockGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  siteStockCard: {
    minWidth: 170,
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    padding: 9,
    gap: 4,
  },
  siteStockStore: { backgroundColor: '#f0fdf4', borderColor: '#86efac' },
  siteStockWarehouse: { backgroundColor: '#fffbeb', borderColor: '#fcd34d' },
  siteStockEmpty: { backgroundColor: '#f8fafc', borderColor: '#e2e8f0' },
  siteStockHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  siteStockName: { fontSize: 12, fontWeight: '800', color: '#0f172a', flex: 1 },
  siteTypeBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  siteTypeStoreBadge: { backgroundColor: '#dcfce7' },
  siteTypeWarehouseBadge: { backgroundColor: '#fef3c7' },
  siteTypeText: { fontSize: 10, fontWeight: '700', color: '#334155' },
  siteStockValue: { fontSize: 14, fontWeight: '800', color: '#047857' },
  siteStockValueEmpty: { color: '#94a3b8' },
  siteStockValueUnverified: { color: '#b45309' },
  unverifiedBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#fef3c7',
    borderColor: '#f59e0b',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginBottom: 2,
  },
  unverifiedBadgeText: { fontSize: 10, fontWeight: '800', color: '#92400e' },
  siteHeldCaption: { fontSize: 11, color: '#b45309', fontWeight: '600' },
  variantTriggerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    minHeight: 40,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  variantTriggerText: { flex: 1, fontSize: 13, fontWeight: '700', color: '#0f172a' },
  freeStockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  freeStockText: { fontSize: 13, fontWeight: '800', color: '#047857' },
  quickAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#d97706',
    borderRadius: 10,
    minHeight: 44,
    paddingHorizontal: 12,
    marginTop: 2,
  },
  quickAddBtnDisabled: { backgroundColor: '#e2e8f0' },
  quickAddText: { fontSize: 13, fontWeight: '800', color: '#ffffff' },
  quickAddTextDisabled: { color: '#94a3b8' },
  priceStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  priceTag: {
    backgroundColor: '#f8fafc',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  priceTagMain: { fontSize: 12, fontWeight: '800', color: '#0f172a' },
  priceTagWholesale: { fontSize: 11, fontWeight: '700', color: '#1d4ed8' },
  rightHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    padding: 10,
    backgroundColor: '#f8fafc',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  rightTabBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
  },
  rightTabBtnActive: { backgroundColor: '#0f172a' },
  rightTabText: { fontSize: 13, fontWeight: '700', color: '#475569' },
  rightTabTextActive: { color: '#ffffff' },
  smallRefreshBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  feedbackBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  feedbackSuccess: { backgroundColor: '#dcfce7' },
  feedbackError: { backgroundColor: '#fee2e2' },
  feedbackText: { flex: 1, fontSize: 12, fontWeight: '700' },
  cartContainer: { flex: 1 },
  customerFieldsRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 10 },
  smallInput: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    color: '#0f172a',
    backgroundColor: '#f8fafc',
  },
  noteInput: {
    marginHorizontal: 12,
    marginTop: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    color: '#0f172a',
    backgroundColor: '#f8fafc',
  },
  cartListContent: { padding: 12, gap: 10 },
  emptyCartBox: { alignItems: 'center', justifyContent: 'center', padding: 28, gap: 8 },
  emptyBox: { alignItems: 'center', justifyContent: 'center', padding: 36, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: '#334155', textAlign: 'center' },
  emptySub: { fontSize: 13, color: '#64748b', textAlign: 'center', lineHeight: 19 },
  cartLineCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    padding: 10,
    gap: 8,
  },
  cartLineCardWarn: { borderColor: '#ef4444', backgroundColor: '#fef2f2' },
  cartLineHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  cartLineTitle: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  cartLineSub: { fontSize: 12, fontWeight: '600', color: '#047857', marginTop: 2 },
  removeBtn: { padding: 4 },
  cartControlsRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepperWrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  qtyStepBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyStepText: { fontSize: 17, fontWeight: '800', color: '#0f172a' },
  qtyInlineInput: {
    width: 54,
    height: 30,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    textAlign: 'center',
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
    backgroundColor: '#ffffff',
  },
  baseConvHint: { fontSize: 11, color: '#64748b', fontWeight: '600' },
  miniPill: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f8fafc',
  },
  miniPillActive: { borderColor: '#0f172a', backgroundColor: '#0f172a' },
  miniPillText: { fontSize: 11, fontWeight: '700', color: '#334155' },
  miniPillTextActive: { color: '#ffffff' },
  pickupSiteRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pickupLabel: { fontSize: 11, fontWeight: '700', color: '#475569' },
  siteSelectPill: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  siteSelectStore: { backgroundColor: '#f0fdf4', borderColor: '#86efac' },
  siteSelectWarehouse: { backgroundColor: '#fffbeb', borderColor: '#fcd34d' },
  siteSelectPillActive: { borderColor: '#0f172a', borderWidth: 2 },
  siteSelectText: { fontSize: 11, fontWeight: '700', color: '#0f172a' },
  siteSelectTextActive: { fontWeight: '800' },
  lineWarnText: { fontSize: 11, fontWeight: '700', color: '#b91c1c' },
  cartFooter: {
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
    padding: 12,
    gap: 8,
  },
  footerSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  footerSummaryTitle: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  footerSummarySub: { fontSize: 11, color: '#475569', marginTop: 2 },
  clearBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
  },
  clearBtnText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  submitOrderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 46,
    borderRadius: 11,
    backgroundColor: '#d97706',
  },
  submitOrderBtnDisabled: { backgroundColor: '#cbd5e1' },
  submitOrderBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  scrollPad: { padding: 12, gap: 10 },
  ticketCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    padding: 12,
    gap: 10,
  },
  ticketCardHighlighted: { borderColor: '#d97706', borderWidth: 2, backgroundColor: '#fffbeb' },
  ticketTopRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  queueCodeBadge: {
    backgroundColor: '#0f172a',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  queueCodeText: { color: '#f59e0b', fontSize: 20, fontWeight: '900' },
  ticketTitle: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  ticketSub: { fontSize: 12, color: '#475569', marginTop: 2 },
  countdownPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
  },
  countdownActive: { backgroundColor: '#fef3c7' },
  countdownUrgent: { backgroundColor: '#fee2e2' },
  countdownExpired: { backgroundColor: '#fecaca' },
  countdownText: { fontSize: 12, fontWeight: '800', color: '#92400e' },
  ticketItemsList: {
    backgroundColor: '#f8fafc',
    borderRadius: 9,
    padding: 8,
    gap: 5,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  ticketItemRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  ticketItemName: { flex: 1, fontSize: 12, fontWeight: '600', color: '#0f172a' },
  ticketItemQty: { fontSize: 12, fontWeight: '800', color: '#0f172a' },
  ticketSiteTag: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 },
  ticketSiteStore: { backgroundColor: '#dcfce7' },
  ticketSiteWarehouse: { backgroundColor: '#fef3c7' },
  ticketSiteTagText: { fontSize: 10, fontWeight: '700', color: '#0f172a' },
  ticketActionsRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  newOrderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#0f172a',
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 9,
  },
  newOrderBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '800' },
  cancelOrderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9,
  },
  cancelOrderBtnText: { color: '#b91c1c', fontSize: 12, fontWeight: '800' },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});

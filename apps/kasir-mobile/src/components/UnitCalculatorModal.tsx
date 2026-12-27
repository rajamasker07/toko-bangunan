import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { parseDecimal, roundQty } from '@sahabat/shared/decimal';
import { formatQty, formatRupiah } from '@sahabat/shared/format';
import {
  convertFromUnit,
  getBaseUnit,
  sumMixedUnitQuantities,
} from '@sahabat/shared/unit-conversion';
import type { CatalogProduct, CatalogVariant, CatalogVariantUnit, StorageSite } from '../types';
import {
  buildVariantSiteStockRows,
  pickDefaultFulfillmentSiteId,
} from '../utils/siteStock';

interface UnitCalculatorModalProps {
  visible: boolean;
  product: CatalogProduct | null;
  variant: CatalogVariant | null;
  sites: StorageSite[];
  onClose: () => void;
  onAddToCart?: (params: {
    product: CatalogProduct;
    variant: CatalogVariant;
    unit: CatalogVariantUnit;
    qtyUnit: number;
    fulfillmentSiteId: string;
  }) => void;
}

export const UnitCalculatorModal: React.FC<UnitCalculatorModalProps> = ({
  visible,
  product,
  variant,
  sites,
  onClose,
  onAddToCart,
}) => {
  const units = useMemo(() => variant?.units || [], [variant?.units]);
  const baseUnit = useMemo(() => getBaseUnit(units), [units]);

  const [selectedUnitId, setSelectedUnitId] = useState('');
  const [qtyText, setQtyText] = useState('1');
  const [selectedSiteId, setSelectedSiteId] = useState('');

  const siteRows = useMemo(
    () => (variant ? buildVariantSiteStockRows(variant, sites) : []),
    [variant, sites]
  );

  useEffect(() => {
    if (!visible || !variant) return;
    const defUnit = getBaseUnit(variant.units) || variant.units[0];
    setSelectedUnitId(defUnit?.id || '');
    setQtyText('1');
    setSelectedSiteId(pickDefaultFulfillmentSiteId(siteRows, 1));
  }, [visible, variant, siteRows]);

  const activeUnit = useMemo(
    () => units.find((u) => u.id === selectedUnitId) || baseUnit || units[0] || null,
    [units, selectedUnitId, baseUnit]
  );

  const qtyNumber = Math.max(0, parseDecimal(qtyText, 0));

  const conversionSummary = useMemo(() => {
    if (!activeUnit || units.length === 0) return null;
    return convertFromUnit(qtyNumber, activeUnit.id, units);
  }, [activeUnit, qtyNumber, units]);

  const selectedSiteRow = useMemo(
    () => siteRows.find((r) => r.site_id === selectedSiteId) || siteRows[0] || null,
    [siteRows, selectedSiteId]
  );

  const estimatedSellTotal = useMemo(() => {
    if (!activeUnit) return 0;
    return Math.round(qtyNumber * parseDecimal(activeUnit.sell_price, 0));
  }, [activeUnit, qtyNumber]);

  const estimatedWholesaleTotal = useMemo(() => {
    if (!activeUnit || activeUnit.wholesale_price == null) return null;
    const wp = parseDecimal(activeUnit.wholesale_price, 0);
    if (wp <= 0) return null;
    return Math.round(qtyNumber * wp);
  }, [activeUnit, qtyNumber]);

  const baseQtyNeeded = conversionSummary?.baseQty ?? 0;
  const isSelectedSiteUnverified = Boolean(selectedSiteRow && !selectedSiteRow.is_stock_verified);
  const isOverSiteStockRaw =
    Boolean(selectedSiteRow) && baseQtyNeeded > (selectedSiteRow?.available_stock ?? 0);
  const isOverSiteStock = !isSelectedSiteUnverified && isOverSiteStockRaw;

  if (!product || !variant) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Kalkulator Satuan & Cek Titik Ambil</Text>
              <Text style={styles.subtitle}>
                {product.name} — {variant.variant_name} ({variant.sku})
              </Text>
            </View>
            <Pressable onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color="#0f172a" />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.scrollBody}>
            {/* Input Qty + Pilih Satuan */}
            <View style={styles.twoCol}>
              <View style={styles.panel}>
                <Text style={styles.panelTitle}>1. Hitung Jumlah & Satuan</Text>
                <View style={styles.qtyRow}>
                  <Pressable
                    onPress={() => setQtyText(String(Math.max(1, roundQty(qtyNumber - 1))))}
                    style={styles.stepBtn}
                  >
                    <Text style={styles.stepBtnText}>-</Text>
                  </Pressable>
                  <TextInput
                    value={qtyText}
                    onChangeText={setQtyText}
                    keyboardType="decimal-pad"
                    style={styles.qtyInput}
                  />
                  <Pressable
                    onPress={() => setQtyText(String(roundQty(qtyNumber + 1)))}
                    style={styles.stepBtn}
                  >
                    <Text style={styles.stepBtnText}>+</Text>
                  </Pressable>
                  <Text style={styles.activeUnitLabel}>{activeUnit?.unit_name || '-'}</Text>
                </View>

                <View style={styles.unitChipsRow}>
                  {units.map((u) => {
                    const selected = activeUnit?.id === u.id;
                    return (
                      <Pressable
                        key={u.id}
                        onPress={() => setSelectedUnitId(u.id)}
                        style={[styles.unitChip, selected && styles.unitChipSelected]}
                      >
                        <Text style={[styles.unitChipText, selected && styles.unitChipTextSelected]}>
                          {u.unit_name} (1 = {formatQty(u.conversion_factor)} {baseUnit?.unit_name || 'Unit'})
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <View style={styles.resultBox}>
                  <Text style={styles.resultLabel}>Setara Satuan Dasar:</Text>
                  <Text style={styles.resultValue}>
                    {formatQty(baseQtyNeeded)} {baseUnit?.unit_name || 'Unit'}
                  </Text>
                  <Text style={styles.priceSummaryLine}>
                    Estimasi Harga Jual: {formatRupiah(estimatedSellTotal)}
                  </Text>
                  {estimatedWholesaleTotal !== null ? (
                    <Text style={styles.wholesaleSummaryLine}>
                      Estimasi Harga Grosir: {formatRupiah(estimatedWholesaleTotal)}
                    </Text>
                  ) : null}
                </View>
              </View>

              {/* Tabel Konversi + Harga Jual/Grosir (Tanpa HPP) */}
              <View style={styles.panel}>
                <Text style={styles.panelTitle}>2. Rincian Satuan & Harga (Tanpa HPP)</Text>
                {(conversionSummary?.rows || sumMixedUnitQuantities({}, units).rows).map((row) => (
                  <View key={row.unit.id} style={styles.convRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.convUnitName}>
                        {row.unit.unit_name} (×{formatQty(row.conversionFactor)})
                      </Text>
                      <Text style={styles.convSubText}>
                        Setara: {row.breakdownLabel}
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={styles.convSell}>
                        {formatRupiah(row.unit.sell_price)} / {row.unit.unit_name}
                      </Text>
                      {row.unit.wholesale_price != null && Number(row.unit.wholesale_price) > 0 ? (
                        <Text style={styles.convWholesale}>
                          Grosir: {formatRupiah(row.unit.wholesale_price)}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                ))}
              </View>
            </View>

            {/* Pilih Lokasi Pengambilan */}
            <View style={styles.panel}>
              <Text style={styles.panelTitle}>
                3. Pilih Titik Ambil Barang (Cek Stok Bebas Jual)
              </Text>
              <View style={styles.sitesGrid}>
                {siteRows.map((row) => {
                  const selected = row.site_id === selectedSiteId;
                  const factor = Math.max(0.0001, parseDecimal(activeUnit?.conversion_factor, 1));
                  const maxInSelectedUnit = roundQty(row.available_stock / factor);
                  const isMainStore = row.site_type === 'MAIN_STORE';
                  return (
                    <Pressable
                      key={row.site_id}
                      onPress={() => setSelectedSiteId(row.site_id)}
                      style={[
                        styles.siteCard,
                        isMainStore ? styles.siteCardStore : styles.siteCardWarehouse,
                        selected && styles.siteCardSelected,
                      ]}
                    >
                      <Text style={styles.siteCardTitle}>
                        {row.site_name} ({isMainStore ? 'Toko Utama' : 'Gudang'})
                      </Text>
                      {!row.is_stock_verified ? (
                        <View style={styles.unverifiedPill}>
                          <Text style={styles.unverifiedPillText}>Belum Opname</Text>
                        </View>
                      ) : null}
                      <Text style={styles.siteCardStock}>
                        Stok Bebas: {formatQty(row.available_stock)} {baseUnit?.unit_name || 'Unit'}
                      </Text>
                      {factor > 1 ? (
                        <Text style={styles.siteCardSub}>
                          ≈ {formatQty(maxInSelectedUnit)} {activeUnit?.unit_name}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>

              {isOverSiteStock ? (
                <Text style={styles.warnText}>
                  Permintaan ({formatQty(baseQtyNeeded)} {baseUnit?.unit_name}) melebihi Stok Bebas di{' '}
                  {selectedSiteRow?.site_name} ({formatQty(selectedSiteRow?.available_stock || 0)}{' '}
                  {baseUnit?.unit_name}).
                </Text>
              ) : isSelectedSiteUnverified && isOverSiteStockRaw ? (
                <Text style={styles.unverifiedInfoText}>
                  Info: Stok {selectedSiteRow?.site_name} berstatus Belum Opname ({formatQty(selectedSiteRow?.available_stock || 0)}{' '}
                  {baseUnit?.unit_name}). Transaksi tetap diizinkan dan akan direkonsiliasi saat opname.
                </Text>
              ) : null}
            </View>
          </ScrollView>

          <View style={styles.footer}>
            <Pressable onPress={onClose} style={styles.cancelBtn}>
              <Text style={styles.cancelBtnText}>Tutup</Text>
            </Pressable>
            {onAddToCart ? (
              <Pressable
                disabled={!activeUnit || qtyNumber <= 0 || !selectedSiteId || isOverSiteStock}
                onPress={() => {
                  if (!activeUnit || qtyNumber <= 0 || !selectedSiteId) return;
                  onAddToCart({
                    product,
                    variant,
                    unit: activeUnit,
                    qtyUnit: qtyNumber,
                    fulfillmentSiteId: selectedSiteId,
                  });
                  onClose();
                }}
                style={[
                  styles.addBtn,
                  (!activeUnit || qtyNumber <= 0 || !selectedSiteId || isOverSiteStock) &&
                    styles.addBtnDisabled,
                ]}
              >
                <Ionicons name="cart-outline" size={18} color="#ffffff" />
                <Text style={styles.addBtnText}>Masukkan ke Nota</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  sheet: {
    width: '100%',
    maxWidth: 860,
    maxHeight: '92%',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 18,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    paddingBottom: 10,
  },
  title: { fontSize: 18, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 13, color: '#475569', marginTop: 2 },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollBody: { gap: 12 },
  twoCol: { flexDirection: 'row', gap: 12 },
  panel: {
    flex: 1,
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 12,
    gap: 10,
  },
  panelTitle: { fontSize: 13, fontWeight: '800', color: '#0f172a' },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: { fontSize: 20, fontWeight: '800', color: '#0f172a' },
  qtyInput: {
    width: 82,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    textAlign: 'center',
    fontSize: 16,
    fontWeight: '700',
    color: '#0f172a',
  },
  activeUnitLabel: { fontSize: 14, fontWeight: '700', color: '#334155' },
  unitChipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  unitChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
  },
  unitChipSelected: { borderColor: '#d97706', backgroundColor: '#fffbeb' },
  unitChipText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  unitChipTextSelected: { color: '#92400e', fontWeight: '700' },
  resultBox: {
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 10,
    gap: 4,
  },
  resultLabel: { fontSize: 12, color: '#64748b' },
  resultValue: { fontSize: 18, fontWeight: '800', color: '#0f172a' },
  priceSummaryLine: { fontSize: 13, fontWeight: '700', color: '#047857' },
  wholesaleSummaryLine: { fontSize: 12, fontWeight: '600', color: '#1d4ed8' },
  convRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  convUnitName: { fontSize: 13, fontWeight: '700', color: '#0f172a' },
  convSubText: { fontSize: 12, color: '#64748b' },
  convSell: { fontSize: 13, fontWeight: '700', color: '#047857' },
  convWholesale: { fontSize: 11, fontWeight: '600', color: '#1d4ed8' },
  sitesGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  siteCard: {
    minWidth: 170,
    flex: 1,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
  },
  siteCardStore: { backgroundColor: '#f0fdf4' },
  siteCardWarehouse: { backgroundColor: '#fffbeb' },
  siteCardSelected: { borderColor: '#0f172a' },
  siteCardTitle: { fontSize: 12, fontWeight: '700', color: '#334155' },
  siteCardStock: { fontSize: 15, fontWeight: '800', color: '#0f172a', marginTop: 3 },
  siteCardSub: { fontSize: 11, color: '#475569', marginTop: 2 },
  warnText: { color: '#b91c1c', fontSize: 12, fontWeight: '700' },
  unverifiedPill: {
    alignSelf: 'flex-start',
    backgroundColor: '#fef3c7',
    borderColor: '#f59e0b',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
    marginVertical: 2,
  },
  unverifiedPillText: { fontSize: 10, fontWeight: '800', color: '#92400e' },
  unverifiedInfoText: { color: '#b45309', fontSize: 12, fontWeight: '700' },
  footer: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    paddingTop: 10,
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
  },
  cancelBtnText: { fontWeight: '700', color: '#334155', fontSize: 14 },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: '#d97706',
  },
  addBtnDisabled: { backgroundColor: '#cbd5e1' },
  addBtnText: { fontWeight: '800', color: '#ffffff', fontSize: 14 },
});

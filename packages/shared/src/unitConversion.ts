import { parseDecimal, roundQty } from './decimal.js';
import { formatQty } from './format.js';

export interface SharedVariantUnitLike {
  id: string;
  unit_name: string;
  conversion_factor: number | string;
  is_base_unit: boolean;
  sell_price: number | string;
  wholesale_price?: number | string | null;
  buy_price?: number | string | null;
}

export interface SharedLogisticsProductLike {
  weight?: number | string | null;
  length?: number | string | null;
  width?: number | string | null;
  height?: number | string | null;
}

export interface SharedCategoryTreeNode {
  id: string;
  name: string;
  parent_id?: string | null;
  children?: SharedCategoryTreeNode[];
}

export interface UnitConversionRow<TUnit extends SharedVariantUnitLike = SharedVariantUnitLike> {
  unit: TUnit;
  conversionFactor: number;
  equivalentQty: number;
  wholeUnits: number;
  remainderBase: number;
  breakdownLabel: string;
  estimatedSellTotal: number;
  estimatedWholesaleTotal: number | null;
  estimatedBuyTotal: number | null;
}

export interface UnitConversionSummary<
  TUnit extends SharedVariantUnitLike = SharedVariantUnitLike,
> {
  baseQty: number;
  baseUnitName: string;
  sourceUnit: TUnit | null;
  rows: UnitConversionRow<TUnit>[];
  largestUnitHighlight: string | null;
}

export interface LogisticsVehicleRecommendation {
  tier: 'light' | 'pickup' | 'engkel' | 'cdd' | 'fuso';
  label: string;
  capacityLabel: string;
}

export interface LogisticsEstimate {
  baseQty: number;
  unitWeightKg: number | null;
  totalWeightKg: number | null;
  totalWeightTons: number | null;
  formattedWeight: string | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  hasDimensions: boolean;
  formattedDimensions: string | null;
  unitVolumeM3: number | null;
  totalVolumeM3: number | null;
  formattedVolume: string | null;
  vehicle: LogisticsVehicleRecommendation | null;
}

export interface FlattenedCategoryItem {
  id: string;
  name: string;
  parentId: string | null;
  depth: number;
  hasChildren: boolean;
}

export function getBaseUnit<TUnit extends SharedVariantUnitLike>(
  units: readonly TUnit[]
): TUnit | null {
  if (!Array.isArray(units) || units.length === 0) return null;
  return units.find((u) => u.is_base_unit) || units[0];
}

function buildRowsForBaseQty<TUnit extends SharedVariantUnitLike>(
  baseQty: number,
  units: readonly TUnit[],
  sourceUnit: TUnit | null
): UnitConversionSummary<TUnit> {
  const safeBaseQty = Math.max(0, roundQty(baseQty));
  const baseUnit = getBaseUnit(units);
  const baseUnitName = baseUnit?.unit_name || 'Unit';

  const sortedUnits = [...units].sort((a, b) => {
    if (a.is_base_unit !== b.is_base_unit) return a.is_base_unit ? -1 : 1;
    return parseDecimal(a.conversion_factor, 1) - parseDecimal(b.conversion_factor, 1);
  });

  const rows: UnitConversionRow<TUnit>[] = sortedUnits.map((unit) => {
    const factor = Math.max(0.0001, parseDecimal(unit.conversion_factor, 1));
    const equivalentQty = roundQty(safeBaseQty / factor);
    const wholeUnits =
      factor > 1 ? Math.floor((safeBaseQty + 1e-6) / factor) : Math.floor(safeBaseQty);
    const remainderBase = factor > 1 ? roundQty(safeBaseQty - wholeUnits * factor) : 0;

    let breakdownLabel = `${formatQty(equivalentQty)} ${unit.unit_name}`;
    if (!unit.is_base_unit && factor > 1 && wholeUnits > 0 && remainderBase > 0) {
      breakdownLabel = `${formatQty(wholeUnits)} ${unit.unit_name} + ${formatQty(remainderBase)} ${baseUnitName}`;
    }

    const sellPrice = parseDecimal(unit.sell_price, 0);
    const wholesalePrice =
      unit.wholesale_price !== null && unit.wholesale_price !== undefined
        ? parseDecimal(unit.wholesale_price, 0)
        : null;
    const buyPrice =
      unit.buy_price !== null && unit.buy_price !== undefined
        ? parseDecimal(unit.buy_price, 0)
        : null;

    return {
      unit,
      conversionFactor: factor,
      equivalentQty,
      wholeUnits,
      remainderBase,
      breakdownLabel,
      estimatedSellTotal: Math.round(equivalentQty * sellPrice),
      estimatedWholesaleTotal:
        wholesalePrice !== null ? Math.round(equivalentQty * wholesalePrice) : null,
      estimatedBuyTotal: buyPrice !== null ? Math.round(equivalentQty * buyPrice) : null,
    };
  });

  let largestUnitHighlight: string | null = null;
  const nonBaseRows = rows.filter((r) => !r.unit.is_base_unit && r.conversionFactor > 1);
  if (safeBaseQty > 0 && nonBaseRows.length > 0) {
    const largest = nonBaseRows[nonBaseRows.length - 1];
    largestUnitHighlight =
      largest.wholeUnits > 0 && largest.remainderBase > 0
        ? largest.breakdownLabel
        : `≈ ${formatQty(largest.equivalentQty)} ${largest.unit.unit_name}`;
  }

  return {
    baseQty: safeBaseQty,
    baseUnitName,
    sourceUnit,
    rows,
    largestUnitHighlight,
  };
}

/**
 * Mengonversi jumlah dari satuan input apa pun (Truk, Pick Up, Ikat, Dus, Batang, Sak)
 * ke satuan dasar dan seluruh variant_units secara presisi 2 desimal.
 */
export function convertFromUnit<TUnit extends SharedVariantUnitLike>(
  qty: number,
  sourceUnitId: string | null,
  units: readonly TUnit[]
): UnitConversionSummary<TUnit> {
  const safeUnits = Array.isArray(units) ? units : [];
  const sourceUnit = safeUnits.find((u) => u.id === sourceUnitId) || getBaseUnit(safeUnits);
  const sourceFactor = sourceUnit
    ? Math.max(0.0001, parseDecimal(sourceUnit.conversion_factor, 1))
    : 1;
  const baseQty = roundQty(Math.max(0, parseDecimal(qty, 0)) * sourceFactor);
  return buildRowsForBaseQty(baseQty, safeUnits, sourceUnit);
}

/**
 * Menjumlahkan input campuran multi-satuan (mis. 3 Ikat + 4 Batang -> 34 Batang)
 * lalu menghitung konversi ke seluruh satuan varian.
 */
export function sumMixedUnitQuantities<TUnit extends SharedVariantUnitLike>(
  entries: Record<string, number>,
  units: readonly TUnit[]
): UnitConversionSummary<TUnit> {
  const safeUnits = Array.isArray(units) ? units : [];
  let totalBase = 0;

  for (const unit of safeUnits) {
    const qty = Math.max(0, parseDecimal(entries[unit.id], 0));
    if (qty > 0) {
      const factor = Math.max(0.0001, parseDecimal(unit.conversion_factor, 1));
      totalBase = roundQty(totalBase + roundQty(qty * factor));
    }
  }

  return buildRowsForBaseQty(totalBase, safeUnits, getBaseUnit(safeUnits));
}

/**
 * Menghitung estimasi berat muatan (kg/Ton), volume (m3), dan rekomendasi kelas kendaraan
 * berdasarkan qty dalam satuan dasar dan dimensi produk induk.
 */
export function calculateLogisticsEstimate(
  baseQty: number,
  product: Partial<SharedLogisticsProductLike> | null | undefined
): LogisticsEstimate {
  const safeQty = Math.max(0, roundQty(baseQty));
  const rawWeight = product?.weight;
  const unitWeightKg =
    rawWeight !== null && rawWeight !== undefined && String(rawWeight).trim() !== ''
      ? parseDecimal(rawWeight, 0)
      : null;

  const validUnitWeight = unitWeightKg !== null && unitWeightKg > 0 ? unitWeightKg : null;
  const totalWeightKg = validUnitWeight !== null ? roundQty(safeQty * validUnitWeight) : null;
  const totalWeightTons =
    totalWeightKg !== null && totalWeightKg >= 1000 ? roundQty(totalWeightKg / 1000) : null;

  let formattedWeight: string | null = null;
  if (totalWeightKg !== null) {
    formattedWeight =
      totalWeightTons !== null
        ? `${formatQty(totalWeightKg)} kg (${formatQty(totalWeightTons)} Ton)`
        : `${formatQty(totalWeightKg)} kg`;
  }

  const lengthCm =
    product?.length !== null && product?.length !== undefined && String(product.length).trim() !== ''
      ? parseDecimal(product.length, 0)
      : null;
  const widthCm =
    product?.width !== null && product?.width !== undefined && String(product.width).trim() !== ''
      ? parseDecimal(product.width, 0)
      : null;
  const heightCm =
    product?.height !== null && product?.height !== undefined && String(product.height).trim() !== ''
      ? parseDecimal(product.height, 0)
      : null;

  const hasDimensions = Boolean(
    lengthCm && lengthCm > 0 && widthCm && widthCm > 0 && heightCm && heightCm > 0
  );

  const formattedDimensions = hasDimensions
    ? `${formatQty(lengthCm)} × ${formatQty(widthCm)} × ${formatQty(heightCm)} cm`
    : null;

  const unitVolumeM3 = hasDimensions
    ? Math.round(((lengthCm! * widthCm! * heightCm!) / 1_000_000) * 10_000) / 10_000
    : null;
  const totalVolumeM3 =
    unitVolumeM3 !== null ? Math.round(unitVolumeM3 * safeQty * 1000) / 1000 : null;
  const formattedVolume =
    totalVolumeM3 !== null
      ? `${totalVolumeM3.toLocaleString('id-ID', { maximumFractionDigits: 3 })} m³`
      : null;

  let vehicle: LogisticsVehicleRecommendation | null = null;
  if (totalWeightKg !== null && totalWeightKg > 0) {
    if (totalWeightKg <= 100) {
      vehicle = { tier: 'light', label: 'Motor / Gerobak', capacityLabel: '≤ 100 kg' };
    } else if (totalWeightKg <= 1000) {
      vehicle = { tier: 'pickup', label: 'Pick Up / L300', capacityLabel: '≤ 1 Ton' };
    } else if (totalWeightKg <= 2500) {
      vehicle = { tier: 'engkel', label: 'Engkel (CDE)', capacityLabel: '≤ 2,5 Ton' };
    } else if (totalWeightKg <= 5000) {
      vehicle = { tier: 'cdd', label: 'Truk Double (CDD)', capacityLabel: '≤ 5 Ton' };
    } else {
      vehicle = { tier: 'fuso', label: 'Truk Besar / Fuso', capacityLabel: '> 5 Ton' };
    }
  }

  return {
    baseQty: safeQty,
    unitWeightKg: validUnitWeight,
    totalWeightKg,
    totalWeightTons,
    formattedWeight,
    lengthCm: lengthCm && lengthCm > 0 ? lengthCm : null,
    widthCm: widthCm && widthCm > 0 ? widthCm : null,
    heightCm: heightCm && heightCm > 0 ? heightCm : null,
    hasDimensions,
    formattedDimensions,
    unitVolumeM3,
    totalVolumeM3,
    formattedVolume,
    vehicle,
  };
}

/**
 * Meratakan pohon kategori menjadi daftar berurut dengan atribut kedalaman (depth).
 */
export function flattenCategoryTree(
  nodes: readonly SharedCategoryTreeNode[],
  depth = 0
): FlattenedCategoryItem[] {
  const result: FlattenedCategoryItem[] = [];
  if (!Array.isArray(nodes)) return result;

  for (const node of nodes) {
    const children = Array.isArray(node.children) ? node.children : [];
    result.push({
      id: node.id,
      name: node.name,
      parentId: node.parent_id ?? null,
      depth,
      hasChildren: children.length > 0,
    });
    if (children.length > 0) {
      result.push(...flattenCategoryTree(children, depth + 1));
    }
  }

  return result;
}

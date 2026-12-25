import * as XLSX from 'xlsx';
import type {
  ReservationPickupCoupon,
  StockReservation,
  WarehousePickupTicket,
} from '../types';
import { formatDate, formatStock } from './format';

export type AgingDocType = 'TITIPAN' | 'PKP' | 'KPT';
export type AgingUrgency = 'OVERDUE' | 'DUE_SOON' | 'ON_TRACK' | 'RESOLVED';
export type AgingBucket = '0_7D' | '8_14D' | '15_30D' | 'GT_30D';

export const AGING_DOC_TYPE_LABELS: Record<AgingDocType, string> = {
  TITIPAN: 'Titipan (RSV)',
  PKP: 'Struk Ambil Gudang (PKP)',
  KPT: 'Kupon Titipan (KPT)',
};

export const AGING_BUCKET_LABELS: Record<AgingBucket, string> = {
  '0_7D': '0–7 Hari',
  '8_14D': '8–14 Hari',
  '15_30D': '15–30 Hari',
  GT_30D: '> 30 Hari',
};

export interface AgingReportDocItem {
  key: string;
  productName: string;
  variantName: string;
  sku: string;
  orderedQty: number;
  pickedQty: number;
  remainingQty: number;
  unitName: string;
}

export interface AgingReportRow {
  key: string;
  docType: AgingDocType;
  docCode: string;
  parentRef: string;
  siteId: string;
  siteName: string;
  customerName: string;
  contactInfo: string;
  createdAt: string;
  deadlineAt: string | null;
  deadlineLabel: string;
  rawStatus: string;
  statusLabel: string;
  urgency: AgingUrgency;
  urgencyLabel: string;
  isUncollected: boolean;
  ageHours: number;
  ageDays: number;
  ageLabel: string;
  agingBucket: AgingBucket;
  itemCount: number;
  totalRemainingBase: number;
  itemsSummary: string;
  notes: string;
  items: AgingReportDocItem[];
}

export interface AgingReportStats {
  uncollectedTotal: number;
  titipanActive: number;
  pkpActive: number;
  kptActive: number;
  overdueCount: number;
  dueSoonCount: number;
  agedOver14dCount: number;
  bucket0to7: number;
  bucket8to14: number;
  bucket15to30: number;
  bucketGt30: number;
}

export interface AgingReportExportMeta {
  storeName: string;
  tagline?: string;
  printedBy?: string;
  periodLabel: string;
  filePeriodSlug: string;
  docTypeLabel: string;
  urgencyFilterLabel: string;
  bucketFilterLabel: string;
  locationLabel: string;
  searchQuery?: string;
  olderOverdueAlertNote?: string;
  expandedKeys?: Set<string>;
  stats: AgingReportStats;
}

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

function roundQty(n: number): number {
  return Math.round(n * 100) / 100;
}

function resolveAgingBucket(ageDays: number): AgingBucket {
  if (ageDays <= 7) return '0_7D';
  if (ageDays <= 14) return '8_14D';
  if (ageDays <= 30) return '15_30D';
  return 'GT_30D';
}

function formatAgeDuration(ageHours: number): string {
  if (ageHours < 1) {
    const mins = Math.max(1, Math.round(ageHours * 60));
    return `${mins} menit`;
  }
  if (ageHours < 48) {
    return `${Math.floor(ageHours)} jam`;
  }
  return `${Math.floor(ageHours / 24)} hari`;
}

export function normalizeReservationToAgingRow(
  r: StockReservation,
  nowMs = Date.now()
): AgingReportRow {
  const createdMs = new Date(r.created_at).getTime();
  const ageMs = Math.max(0, nowMs - (Number.isFinite(createdMs) ? createdMs : nowMs));
  const ageHours = ageMs / MS_PER_HOUR;
  const ageDays = Math.floor(ageMs / MS_PER_DAY);
  const isActive = r.status === 'PENDING' || r.status === 'PARTIAL';

  const deadlineMs = r.pickup_deadline ? new Date(r.pickup_deadline).getTime() : NaN;
  let urgency: AgingUrgency = 'RESOLVED';
  let urgencyLabel = 'Selesai';

  const statusMap: Record<string, string> = {
    PENDING: 'Menunggu Ambil',
    PARTIAL: 'Diambil Sebagian',
    COMPLETED: 'Selesai Diambil',
    CANCELLED: 'Dibatalkan',
    CLOSED_PARTIAL: 'Ditutup Sebagian',
  };
  const statusLabel = statusMap[r.status] || r.status;

  if (isActive) {
    if (Number.isFinite(deadlineMs) && deadlineMs < nowMs) {
      const overdueDays = Math.max(1, Math.ceil((nowMs - deadlineMs) / MS_PER_DAY));
      urgency = 'OVERDUE';
      urgencyLabel = `Lewat JT ${overdueDays} hari`;
    } else if (Number.isFinite(deadlineMs) && deadlineMs - nowMs <= 3 * MS_PER_DAY) {
      const remHours = Math.max(1, Math.ceil((deadlineMs - nowMs) / MS_PER_HOUR));
      urgency = 'DUE_SOON';
      urgencyLabel =
        remHours < 24 ? `JT ${remHours} jam lagi` : `JT ${Math.ceil(remHours / 24)} hari lagi`;
    } else {
      urgency = 'ON_TRACK';
      urgencyLabel = 'Dalam Batas JT';
    }
  } else {
    urgencyLabel = statusLabel;
  }

  const items: AgingReportDocItem[] = (r.items || []).map((it) => {
    const ordered = roundQty(Number(it.qty_reserved_base) || 0);
    const picked = roundQty(Number(it.qty_picked_up_base) || 0);
    const rem = roundQty(
      it.qty_remaining_base !== undefined
        ? Number(it.qty_remaining_base)
        : Math.max(0, ordered - picked)
    );
    return {
      key: it.id,
      productName: it.product_name || '-',
      variantName: it.variant_name || '-',
      sku: it.sku || '',
      orderedQty: ordered,
      pickedQty: picked,
      remainingQty: isActive ? rem : 0,
      unitName: it.base_unit_name || it.unit_name || 'unit',
    };
  });

  const totalRemainingBase = roundQty(items.reduce((acc, it) => acc + it.remainingQty, 0));
  const itemsSummary =
    items
      .slice(0, 3)
      .map(
        (it) =>
          `${it.productName} (${formatStock(isActive ? it.remainingQty : it.orderedQty)} ${it.unitName})`
      )
      .join(', ') + (items.length > 3 ? ` +${items.length - 3} lainnya` : '');

  return {
    key: `rsv-${r.id}`,
    docType: 'TITIPAN',
    docCode: r.reservation_code,
    parentRef: r.invoice_no ? `Nota: ${r.invoice_no}` : '-',
    siteId: r.site_id || '',
    siteName: r.site_name || 'Gudang Utama',
    customerName: r.customer_name || '-',
    contactInfo: r.customer_phone || '-',
    createdAt: r.created_at,
    deadlineAt: r.pickup_deadline || null,
    deadlineLabel: r.pickup_deadline ? formatDate(r.pickup_deadline) : '-',
    rawStatus: r.status,
    statusLabel,
    urgency,
    urgencyLabel,
    isUncollected: isActive,
    ageHours,
    ageDays,
    ageLabel: formatAgeDuration(ageHours),
    agingBucket: resolveAgingBucket(ageDays),
    itemCount: items.length || Number(r.total_items_count || 0),
    totalRemainingBase,
    itemsSummary: itemsSummary || '-',
    notes: r.notes || '-',
    items,
  };
}

export function normalizePickupTicketToAgingRow(
  t: WarehousePickupTicket,
  nowMs = Date.now()
): AgingReportRow {
  const createdMs = new Date(t.created_at).getTime();
  const endRefMs =
    t.status === 'PENDING_PICKUP'
      ? nowMs
      : t.picked_up_at
        ? new Date(t.picked_up_at).getTime()
        : nowMs;
  const ageMs = Math.max(
    0,
    (Number.isFinite(endRefMs) ? endRefMs : nowMs) -
      (Number.isFinite(createdMs) ? createdMs : nowMs)
  );
  const ageHours = ageMs / MS_PER_HOUR;
  const ageDays = Math.floor(ageMs / MS_PER_DAY);
  const isActive = t.status === 'PENDING_PICKUP';

  const statusMap: Record<string, string> = {
    PENDING_PICKUP: 'Belum Diambil',
    COMPLETED: 'Sudah Diambil',
    CANCELLED: 'Dibatalkan',
  };
  const statusLabel = statusMap[t.status] || t.status;

  let urgency: AgingUrgency = 'RESOLVED';
  let urgencyLabel = statusLabel;

  if (isActive) {
    if (ageHours > 24) {
      urgency = 'OVERDUE';
      const daysHeld = Math.max(1, Math.floor(ageHours / 24));
      urgencyLabel = `Mengendap ${daysHeld} hari (>24j)`;
    } else if (ageHours >= 2) {
      urgency = 'DUE_SOON';
      urgencyLabel = `Tertahan ${Math.floor(ageHours)} jam`;
    } else {
      urgency = 'ON_TRACK';
      urgencyLabel = 'Baru Terbit (<2j)';
    }
  }

  const items: AgingReportDocItem[] = (t.items || []).map((it, idx) => {
    const qtyBase = roundQty(Number(it.qty_base) || 0);
    return {
      key: `${t.id}-${it.order_item_id || idx}`,
      productName: it.product_name || '-',
      variantName: it.variant_name || '-',
      sku: it.sku || '',
      orderedQty: qtyBase,
      pickedQty: isActive ? 0 : qtyBase,
      remainingQty: isActive ? qtyBase : 0,
      unitName: it.base_unit || it.unit_name || 'unit',
    };
  });

  const totalRemainingBase = roundQty(items.reduce((acc, it) => acc + it.remainingQty, 0));
  const itemsSummary =
    items
      .slice(0, 3)
      .map(
        (it) =>
          `${it.productName} (${formatStock(isActive ? it.remainingQty : it.orderedQty)} ${it.unitName})`
      )
      .join(', ') + (items.length > 3 ? ` +${items.length - 3} lainnya` : '');

  return {
    key: `pkp-${t.id}`,
    docType: 'PKP',
    docCode: t.ticket_code,
    parentRef: t.queue_code ? `Antrean: ${t.queue_code}` : '-',
    siteId: t.site_id || '',
    siteName: t.site_name || 'Gudang Utama',
    customerName: t.customer_name || 'Pelanggan Umum',
    contactInfo: t.customer_phone || t.receiver_name || '-',
    createdAt: t.created_at,
    deadlineAt: null,
    deadlineLabel: 'Ambil Langsung (SLA ≤24j)',
    rawStatus: t.status,
    statusLabel,
    urgency,
    urgencyLabel,
    isUncollected: isActive,
    ageHours,
    ageDays,
    ageLabel: formatAgeDuration(ageHours),
    agingBucket: resolveAgingBucket(ageDays),
    itemCount: items.length,
    totalRemainingBase,
    itemsSummary: itemsSummary || '-',
    notes: t.notes || '-',
    items,
  };
}

export function normalizeCouponToAgingRow(
  c: ReservationPickupCoupon,
  nowMs = Date.now()
): AgingReportRow {
  const createdMs = new Date(c.created_at).getTime();
  const ageMs = Math.max(0, nowMs - (Number.isFinite(createdMs) ? createdMs : nowMs));
  const ageHours = ageMs / MS_PER_HOUR;
  const ageDays = Math.floor(ageMs / MS_PER_DAY);

  const expiresMs = c.expires_at ? new Date(c.expires_at).getTime() : NaN;
  const isUncollected = c.status === 'PENDING_PICKUP' || c.status === 'EXPIRED';

  const statusMap: Record<string, string> = {
    PENDING_PICKUP: 'Menunggu Tebus',
    EXPIRED: 'Kedaluwarsa (Belum Ditebus)',
    COMPLETED: 'Sudah Ditebus',
    CANCELLED: 'Dibatalkan',
  };
  const statusLabel = statusMap[c.status] || c.status;

  let urgency: AgingUrgency = 'RESOLVED';
  let urgencyLabel = statusLabel;

  if (c.status === 'EXPIRED' || (c.status === 'PENDING_PICKUP' && Number.isFinite(expiresMs) && expiresMs < nowMs)) {
    urgency = 'OVERDUE';
    urgencyLabel = 'Kupon Kedaluwarsa';
  } else if (c.status === 'PENDING_PICKUP') {
    if (Number.isFinite(expiresMs) && expiresMs - nowMs <= MS_PER_HOUR) {
      const remMins = Math.max(1, Math.ceil((expiresMs - nowMs) / 60_000));
      urgency = 'DUE_SOON';
      urgencyLabel = `Exp ${remMins} menit lagi`;
    } else {
      urgency = 'ON_TRACK';
      urgencyLabel = 'Kupon Aktif';
    }
  }

  const items: AgingReportDocItem[] = (c.items || []).map((it) => {
    const ordered = roundQty(Number(it.qty_coupon_base) || 0);
    const loaded =
      it.qty_actual_loaded_base !== null && it.qty_actual_loaded_base !== undefined
        ? roundQty(Number(it.qty_actual_loaded_base))
        : 0;
    return {
      key: it.id,
      productName: it.product_name || '-',
      variantName: it.variant_name || '-',
      sku: it.sku || '',
      orderedQty: ordered,
      pickedQty: c.status === 'COMPLETED' ? loaded : 0,
      remainingQty: isUncollected ? ordered : 0,
      unitName: it.base_unit_name || it.unit_name || 'unit',
    };
  });

  const fallbackRemaining = isUncollected ? roundQty(Number(c.total_qty_coupon_base || 0)) : 0;
  const totalRemainingBase =
    items.length > 0
      ? roundQty(items.reduce((acc, it) => acc + it.remainingQty, 0))
      : fallbackRemaining;

  const itemsSummary =
    items.length > 0
      ? items
          .slice(0, 3)
          .map(
            (it) =>
              `${it.productName} (${formatStock(isUncollected ? it.remainingQty : it.orderedQty)} ${it.unitName})`
          )
          .join(', ') + (items.length > 3 ? ` +${items.length - 3} lainnya` : '')
      : `${c.item_count || 0} item`;

  const contactParts = [
    c.receiver_name ? `Penerima: ${c.receiver_name}` : '',
    c.vehicle_plate ? `Plat: ${c.vehicle_plate}` : '',
    c.customer_phone || '',
  ]
    .filter(Boolean)
    .join(' • ');

  return {
    key: `kpt-${c.id}`,
    docType: 'KPT',
    docCode: c.coupon_code,
    parentRef: c.reservation_code ? `Ref: ${c.reservation_code}` : '-',
    siteId: c.site_id || '',
    siteName: c.site_name || 'Gudang Utama',
    customerName: c.customer_name || c.receiver_name || '-',
    contactInfo: contactParts || '-',
    createdAt: c.created_at,
    deadlineAt: c.expires_at || null,
    deadlineLabel: c.expires_at ? formatDate(c.expires_at) : '-',
    rawStatus: c.status,
    statusLabel,
    urgency,
    urgencyLabel,
    isUncollected,
    ageHours,
    ageDays,
    ageLabel: formatAgeDuration(ageHours),
    agingBucket: resolveAgingBucket(ageDays),
    itemCount: items.length || Number(c.item_count || 0),
    totalRemainingBase,
    itemsSummary,
    notes: c.notes || '-',
    items,
  };
}

/** Export Aging / Monitoring Titipan, PKP & KPT to a 2-sheet Excel (.xlsx) workbook. */
export function exportAgingReportXlsx(
  rows: AgingReportRow[],
  meta: AgingReportExportMeta
): void {
  const wb = XLSX.utils.book_new();
  const { stats } = meta;

  const summaryAoA: (string | number)[][] = [
    ['LAPORAN AGING / MONITORING TITIPAN, PKP & KPT'],
    ['Toko', meta.storeName],
    ['Periode Terbit', meta.periodLabel],
    ['Jenis Dokumen', meta.docTypeLabel],
    ['Status / Urgensi', meta.urgencyFilterLabel],
    ['Aging Bucket', meta.bucketFilterLabel],
    ['Lokasi', meta.locationLabel],
    ...(meta.searchQuery ? [['Pencarian', meta.searchQuery]] : []),
    ...(meta.olderOverdueAlertNote ? [['Catatan Alert', meta.olderOverdueAlertNote]] : []),
    [],
    ['RINGKASAN MONITORING', 'Jumlah Dokumen'],
    ['Total Belum Diambil / Perlu Perhatian', stats.uncollectedTotal],
    ['  - Titipan Pelanggan (RSV)', stats.titipanActive],
    ['  - Struk Ambil Gudang (PKP)', stats.pkpActive],
    ['  - Kupon Titipan Gudang (KPT)', stats.kptActive],
    ['Lewat Jatuh Tempo / Mengendap (Overdue)', stats.overdueCount],
    ['Segera Jatuh Tempo / Tertahan (Due Soon)', stats.dueSoonCount],
    ['Mengendap > 14 Hari', stats.agedOver14dCount],
    [],
    ['DISTRIBUSI UMUR DOKUMEN (AGING BUCKET)', 'Jumlah Dokumen'],
    ['0–7 Hari', stats.bucket0to7],
    ['8–14 Hari', stats.bucket8to14],
    ['15–30 Hari', stats.bucket15to30],
    ['> 30 Hari', stats.bucketGt30],
  ];

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryAoA);
  wsSummary['!cols'] = [{ wch: 42 }, { wch: 48 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Ringkasan Aging');

  const detailHeader = [
    'Jenis Dokumen',
    'Kode Dokumen',
    'Referensi',
    'Lokasi',
    'Pelanggan',
    'Kontak / Penerima / Plat',
    'Tgl Terbit',
    'Batas Ambil / Expired',
    'Umur Dokumen',
    'Aging Bucket',
    'Status Dokumen',
    'Status Urgensi',
    'Jml Item',
    'Sisa Qty (Unit Dasar)',
    'Ringkasan Barang',
    'Catatan',
  ];

  const detailBody = rows.map((r) => [
    AGING_DOC_TYPE_LABELS[r.docType],
    r.docCode,
    r.parentRef,
    r.siteName,
    r.customerName,
    r.contactInfo,
    formatDate(r.createdAt),
    r.deadlineLabel,
    r.ageLabel,
    AGING_BUCKET_LABELS[r.agingBucket],
    r.statusLabel,
    r.urgencyLabel,
    r.itemCount,
    r.totalRemainingBase,
    r.itemsSummary,
    r.notes,
  ]);

  const wsDetail = XLSX.utils.aoa_to_sheet([detailHeader, ...detailBody]);
  wsDetail['!cols'] = [
    { wch: 24 },
    { wch: 20 },
    { wch: 18 },
    { wch: 18 },
    { wch: 22 },
    { wch: 26 },
    { wch: 18 },
    { wch: 22 },
    { wch: 14 },
    { wch: 12 },
    { wch: 22 },
    { wch: 22 },
    { wch: 10 },
    { wch: 18 },
    { wch: 36 },
    { wch: 24 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Daftar Dokumen');

  const filename = `aging-titipan-pkp-kpt_${meta.filePeriodSlug}.xlsx`;
  XLSX.writeFile(wb, filename);
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Export Aging / Monitoring rows to UTF-8 BOM CSV. */
export function exportAgingReportCsv(
  rows: AgingReportRow[],
  meta: AgingReportExportMeta
): void {
  const header = [
    'Jenis Dokumen',
    'Kode Dokumen',
    'Referensi',
    'Lokasi',
    'Pelanggan',
    'Kontak / Penerima',
    'Tgl Terbit',
    'Batas Ambil',
    'Umur Dokumen',
    'Aging Bucket',
    'Status Dokumen',
    'Status Urgensi',
    'Jml Item',
    'Sisa Qty (Unit Dasar)',
    'Ringkasan Barang',
    'Catatan',
  ];

  const lines = [
    header.map(escapeCsvCell).join(','),
    ...rows.map((r) =>
      [
        AGING_DOC_TYPE_LABELS[r.docType],
        r.docCode,
        r.parentRef,
        r.siteName,
        r.customerName,
        r.contactInfo,
        formatDate(r.createdAt),
        r.deadlineLabel,
        r.ageLabel,
        AGING_BUCKET_LABELS[r.agingBucket],
        r.statusLabel,
        r.urgencyLabel,
        r.itemCount,
        r.totalRemainingBase,
        r.itemsSummary,
        r.notes,
      ]
        .map(escapeCsvCell)
        .join(',')
    ),
  ];

  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `aging-titipan-pkp-kpt_${meta.filePeriodSlug}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Open a dedicated A4 landscape print window containing only the Aging Monitoring report
 * (no sidebar/navbar/app shell).
 */
export function printAgingReport(
  rows: AgingReportRow[],
  meta: AgingReportExportMeta
): boolean {
  const win = window.open('', '_blank', 'width=1140,height=780');
  if (!win) return false;

  const printedAt = new Date().toLocaleString('id-ID');
  const printedBy = meta.printedBy || 'Admin';
  const { stats } = meta;

  const tableRowsHtml = rows
    .map((r) => {
      const urgClass =
        r.urgency === 'OVERDUE'
          ? 'badge-overdue'
          : r.urgency === 'DUE_SOON'
            ? 'badge-duesoon'
            : r.urgency === 'ON_TRACK'
              ? 'badge-ontrack'
              : 'badge-resolved';
      const typeClass =
        r.docType === 'TITIPAN'
          ? 'type-rsv'
          : r.docType === 'PKP'
            ? 'type-pkp'
            : 'type-kpt';

      return `
        <tr>
          <td class="nowrap"><span class="badge ${typeClass}">${escapeHtml(r.docType)}</span></td>
          <td class="nowrap">
            <div class="mono bold">${escapeHtml(r.docCode)}</div>
            <div class="sub">${escapeHtml(r.parentRef)}</div>
          </td>
          <td class="nowrap">${escapeHtml(r.siteName)}</td>
          <td>
            <div class="bold">${escapeHtml(r.customerName)}</div>
            <div class="sub">${escapeHtml(r.contactInfo)}</div>
          </td>
          <td class="nowrap">
            <div>${escapeHtml(formatDate(r.createdAt))}</div>
            <div class="sub">Batas: ${escapeHtml(r.deadlineLabel)}</div>
          </td>
          <td class="nowrap">
            <div class="bold">${escapeHtml(r.ageLabel)} (${escapeHtml(AGING_BUCKET_LABELS[r.agingBucket])})</div>
            <div><span class="badge ${urgClass}">${escapeHtml(r.urgencyLabel)}</span></div>
          </td>
          <td>
            <div>${escapeHtml(r.itemsSummary)}</div>
            ${r.notes && r.notes !== '-' ? `<div class="sub">Catatan: ${escapeHtml(r.notes)}</div>` : ''}
          </td>
          <td class="num nowrap bold">${escapeHtml(formatStock(r.totalRemainingBase))}</td>
        </tr>`;
    })
    .join('');

  const searchLine = meta.searchQuery
    ? ` &bull; Pencarian: &ldquo;${escapeHtml(meta.searchQuery)}&rdquo;`
    : '';

  const alertHtml = meta.olderOverdueAlertNote
    ? `<div class="alert-box"><strong>Catatan Penting:</strong> ${escapeHtml(meta.olderOverdueAlertNote)}</div>`
    : '';

  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>Laporan Aging Titipan, PKP &amp; KPT (${escapeHtml(meta.periodLabel)})</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      color: #0f172a;
      margin: 0;
      padding: 16px;
      font-size: 11px;
      background: #fff;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid #0f172a;
      padding-bottom: 10px;
      margin-bottom: 12px;
    }
    .brand h1 { margin: 0; font-size: 18px; font-weight: 700; }
    .brand p { margin: 2px 0 0; font-size: 11px; color: #475569; }
    .meta-right { text-align: right; font-size: 10px; color: #334155; line-height: 1.5; }
    .title { text-align: center; margin-bottom: 10px; }
    .title h2 { margin: 0; font-size: 14px; text-transform: uppercase; letter-spacing: 0.4px; }
    .title p { margin: 3px 0 0; font-size: 11px; color: #334155; }
    .alert-box {
      border: 1px solid #f59e0b;
      background: #fffbeb;
      color: #92400e;
      border-radius: 6px;
      padding: 7px 10px;
      font-size: 10px;
      margin-bottom: 10px;
    }
    .kpis {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 8px;
      margin-bottom: 12px;
    }
    .kpi {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 8px 10px;
    }
    .kpi-label { font-size: 10px; color: #475569; }
    .kpi-val { font-size: 15px; font-weight: 700; margin-top: 2px; }
    .kpi-sub { font-size: 10px; color: #64748b; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10px;
    }
    thead { display: table-header-group; }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 5px 6px;
      vertical-align: top;
      text-align: left;
    }
    th {
      background: #f1f5f9;
      font-weight: 700;
      color: #0f172a;
      white-space: nowrap;
    }
    tr { page-break-inside: avoid; }
    .nowrap { white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .num { text-align: right; }
    .bold { font-weight: 700; color: #0f172a; }
    .sub { font-size: 9px; color: #475569; margin-top: 1px; }
    .badge {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 9px;
      font-weight: 700;
      margin-top: 2px;
    }
    .type-rsv { background: #e0e7ff; color: #3730a3; }
    .type-pkp { background: #e0f2fe; color: #075985; }
    .type-kpt { background: #fef3c7; color: #92400e; }
    .badge-overdue { background: #ffe4e6; color: #9f1239; }
    .badge-duesoon { background: #fef3c7; color: #92400e; }
    .badge-ontrack { background: #dcfce7; color: #166534; }
    .badge-resolved { background: #f1f5f9; color: #475569; }
    .signatures {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 24px;
      margin-top: 28px;
      text-align: center;
      font-size: 11px;
      page-break-inside: avoid;
    }
    .sig-space { height: 52px; }
    .sig-line {
      display: inline-block;
      border-top: 1px solid #334155;
      padding: 4px 24px 0;
      font-weight: 600;
    }
    @media print {
      body { padding: 0; }
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">
      <h1>${escapeHtml(meta.storeName)}</h1>
      ${meta.tagline ? `<p>${escapeHtml(meta.tagline)}</p>` : ''}
    </div>
    <div class="meta-right">
      <div>Dicetak: ${escapeHtml(printedAt)}</div>
      <div>Oleh: ${escapeHtml(printedBy)}</div>
    </div>
  </div>

  <div class="title">
    <h2>Laporan Aging / Monitoring Titipan, PKP &amp; KPT</h2>
    <p>Periode Terbit: ${escapeHtml(meta.periodLabel)} &bull; Lokasi: ${escapeHtml(meta.locationLabel)} &bull; Jenis: ${escapeHtml(meta.docTypeLabel)}</p>
    <p>Status/Urgensi: ${escapeHtml(meta.urgencyFilterLabel)} &bull; Aging Bucket: ${escapeHtml(meta.bucketFilterLabel)}${searchLine}</p>
  </div>

  ${alertHtml}

  <div class="kpis">
    <div class="kpi">
      <div class="kpi-label">Belum Diambil / Aktif</div>
      <div class="kpi-val">${stats.uncollectedTotal} dokumen</div>
      <div class="kpi-sub">${stats.titipanActive} Titipan &bull; ${stats.pkpActive} PKP &bull; ${stats.kptActive} KPT</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Lewat Jatuh Tempo / Mengendap</div>
      <div class="kpi-val" style="color:#9f1239">${stats.overdueCount} dokumen</div>
      <div class="kpi-sub">Perlu tindak lanjut segera</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Segera Jatuh Tempo / Tertahan</div>
      <div class="kpi-val" style="color:#92400e">${stats.dueSoonCount} dokumen</div>
      <div class="kpi-sub">Mendekati batas SLA</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Mengendap &gt; 14 Hari</div>
      <div class="kpi-val">${stats.agedOver14dCount} dokumen</div>
      <div class="kpi-sub">15–30 hr: ${stats.bucket15to30} &bull; &gt;30 hr: ${stats.bucketGt30}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Jenis</th>
        <th>Kode / Ref</th>
        <th>Lokasi</th>
        <th>Pelanggan / Kontak</th>
        <th>Terbit &amp; Batas</th>
        <th>Umur &amp; Status</th>
        <th>Ringkasan Barang</th>
        <th style="text-align:right">Sisa Qty</th>
      </tr>
    </thead>
    <tbody>
      ${tableRowsHtml}
    </tbody>
  </table>

  <div class="signatures">
    <div>
      <div>Mengetahui,</div>
      <div class="sig-space"></div>
      <div class="sig-line">Owner</div>
    </div>
    <div>
      <div>Diperiksa oleh,</div>
      <div class="sig-space"></div>
      <div class="sig-line">Kepala Gudang</div>
    </div>
    <div>
      <div>Dibuat oleh,</div>
      <div class="sig-space"></div>
      <div class="sig-line">${escapeHtml(printedBy)}</div>
    </div>
  </div>

  <script>
    window.addEventListener('load', function () {
      window.focus();
      window.print();
    });
  </script>
</body>
</html>`;

  win.document.open();
  win.document.write(html);
  win.document.close();
  return true;
}

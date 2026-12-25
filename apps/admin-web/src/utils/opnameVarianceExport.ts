import * as XLSX from 'xlsx';
import type { StockOpnameStatus, StockOpnameVarianceReportItem } from '../types';
import { formatDate, formatRupiah, formatStock } from './format';

export type OpnameValuationBasis = 'BUY' | 'SELL';

export const OPNAME_STATUS_LABELS: Record<StockOpnameStatus, string> = {
  IN_PROGRESS: 'Sedang Dihitung',
  PENDING_APPROVAL: 'Menunggu Approval',
  COMPLETED: 'Selesai',
  REJECTED: 'Ditolak',
  CANCELLED: 'Dibatalkan',
};

export function getOpnameStatusLabel(status: StockOpnameStatus): string {
  return OPNAME_STATUS_LABELS[status] || status;
}

export function formatSignedRupiah(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '-';
  if (val > 0) return `+${formatRupiah(val)}`;
  if (val < 0) return `-${formatRupiah(Math.abs(val))}`;
  return formatRupiah(0);
}

export function getUnitPriceByBasis(
  item: StockOpnameVarianceReportItem,
  basis: OpnameValuationBasis
): number | null {
  return basis === 'BUY' ? item.base_buy_price : item.base_sell_price;
}

export function getVarianceValueByBasis(
  item: StockOpnameVarianceReportItem,
  basis: OpnameValuationBasis
): number | null {
  return basis === 'BUY' ? item.estimated_buy_value : item.estimated_sell_value;
}

export interface OpnameVarianceStats {
  lossItemsCount: number;
  lossQty: number;
  lossValue: number | null;
  gainItemsCount: number;
  gainQty: number;
  gainValue: number | null;
  netQty: number;
  netValue: number | null;
  sessionCount: number;
  varianceItemsCount: number;
}

export interface OpnameVarianceExportMeta {
  storeName: string;
  tagline?: string;
  printedBy?: string;
  startDate: string;
  endDate: string;
  locationLabel: string;
  sessionLabel: string;
  statusLabel: string;
  rowModeLabel: string;
  valuationBasis: OpnameValuationBasis;
  canViewBuyPrice: boolean;
  searchQuery?: string;
  stats: OpnameVarianceStats;
}

export function getBasisLabel(basis: OpnameValuationBasis): string {
  return basis === 'BUY' ? 'HPP (Harga Beli)' : 'Harga Jual';
}

/** Export Laporan Selisih Stok Opname to a 2-sheet Excel (.xlsx) workbook. */
export function exportOpnameVarianceXlsx(
  rows: StockOpnameVarianceReportItem[],
  meta: OpnameVarianceExportMeta
): void {
  const wb = XLSX.utils.book_new();
  const basisLabel = getBasisLabel(meta.valuationBasis);
  const { stats } = meta;

  // Group per-session summary for Sheet 1
  const sessionMap = new Map<
    string,
    {
      code: string;
      title: string;
      date: string;
      site: string;
      status: string;
      itemCount: number;
      lossQty: number;
      gainQty: number;
      netQty: number;
      netValue: number | null;
    }
  >();

  for (const r of rows) {
    const val = getVarianceValueByBasis(r, meta.valuationBasis);
    const existing = sessionMap.get(r.session_id);
    const lossAdd = r.variance_qty < 0 ? Math.abs(r.variance_qty) : 0;
    const gainAdd = r.variance_qty > 0 ? r.variance_qty : 0;
    if (existing) {
      existing.itemCount += 1;
      existing.lossQty += lossAdd;
      existing.gainQty += gainAdd;
      existing.netQty += r.variance_qty;
      if (val !== null) {
        existing.netValue = (existing.netValue ?? 0) + val;
      }
    } else {
      sessionMap.set(r.session_id, {
        code: r.session_code,
        title: r.session_title,
        date: formatDate(r.effective_date),
        site: r.site_name || 'Gudang Utama',
        status: getOpnameStatusLabel(r.session_status),
        itemCount: 1,
        lossQty: lossAdd,
        gainQty: gainAdd,
        netQty: r.variance_qty,
        netValue: val,
      });
    }
  }

  const summarySheetAoA: (string | number)[][] = [
    ['LAPORAN SELISIH STOK OPNAME'],
    ['Toko', meta.storeName],
    ['Periode', `${meta.startDate} s/d ${meta.endDate}`],
    ['Lokasi', meta.locationLabel],
    ['Sesi Opname', meta.sessionLabel],
    ['Status Sesi', meta.statusLabel],
    ['Filter Baris', meta.rowModeLabel],
    ['Basis Estimasi Nilai', basisLabel],
    ...(meta.searchQuery ? [['Pencarian', meta.searchQuery]] : []),
    [],
    ['Metrik Ringkasan', 'Kuantitas (Unit Dasar)', `Estimasi Nilai (${basisLabel})`],
    [
      `Selisih Kurang / Defisit (${stats.lossItemsCount} item)`,
      -stats.lossQty,
      stats.lossValue !== null ? -stats.lossValue : '-',
    ],
    [
      `Selisih Lebih / Surplus (${stats.gainItemsCount} item)`,
      stats.gainQty,
      stats.gainValue !== null ? stats.gainValue : '-',
    ],
    [
      'Selisih Bersih (Net Variance)',
      stats.netQty,
      stats.netValue !== null ? stats.netValue : '-',
    ],
    ['Total Sesi Tercakup', stats.sessionCount, `${rows.length} baris item`],
    [],
    ['REKAP PER SESI OPNAME'],
    [
      'Kode Sesi',
      'Judul Sesi',
      'Tanggal',
      'Lokasi',
      'Status',
      'Jml Item',
      'Qty Kurang',
      'Qty Lebih',
      'Net Qty',
      `Est. Nilai Bersih (${basisLabel})`,
    ],
    ...Array.from(sessionMap.values()).map((s) => [
      s.code,
      s.title,
      s.date,
      s.site,
      s.status,
      s.itemCount,
      -s.lossQty,
      s.gainQty,
      s.netQty,
      s.netValue !== null ? Math.round(s.netValue) : '-',
    ]),
  ];

  const wsSummary = XLSX.utils.aoa_to_sheet(summarySheetAoA);
  wsSummary['!cols'] = [
    { wch: 24 },
    { wch: 28 },
    { wch: 20 },
    { wch: 18 },
    { wch: 18 },
    { wch: 12 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 24 },
  ];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Ringkasan Selisih');

  const detailHeader: string[] = [
    'Tanggal',
    'Kode Sesi',
    'Judul Sesi',
    'Status',
    'Lokasi',
    'SKU',
    'Produk',
    'Varian',
    'Satuan',
    'Stok Sistem',
    'Stok Fisik',
    'Selisih Qty',
    'Selisih (%)',
    `Harga Satuan (${basisLabel})`,
    `Est. Nilai Selisih (${basisLabel})`,
    ...(meta.canViewBuyPrice
      ? [
          meta.valuationBasis === 'BUY'
            ? 'Harga Jual / Unit'
            : 'HPP (Harga Beli) / Unit',
          meta.valuationBasis === 'BUY'
            ? 'Est. Nilai Selisih (Harga Jual)'
            : 'Est. Nilai Selisih (HPP)',
        ]
      : []),
    'Dihitung Oleh',
    'Catatan',
  ];

  const detailBody = rows.map((r) => {
    const primaryUnit = getUnitPriceByBasis(r, meta.valuationBasis);
    const primaryVal = getVarianceValueByBasis(r, meta.valuationBasis);
    const secondaryBasis: OpnameValuationBasis = meta.valuationBasis === 'BUY' ? 'SELL' : 'BUY';
    const secondaryUnit = getUnitPriceByBasis(r, secondaryBasis);
    const secondaryVal = getVarianceValueByBasis(r, secondaryBasis);
    const noteParts = [r.location_note ? `Rak: ${r.location_note}` : '', r.notes || '']
      .filter(Boolean)
      .join(' • ');

    return [
      formatDate(r.effective_date),
      r.session_code,
      r.session_title,
      getOpnameStatusLabel(r.session_status),
      r.site_name || 'Gudang Utama',
      r.variant_sku || '-',
      r.product_name,
      r.variant_name,
      r.base_unit,
      r.system_qty,
      r.physical_qty,
      r.variance_qty,
      r.variance_pct,
      primaryUnit !== null ? Math.round(primaryUnit) : '-',
      primaryVal !== null ? Math.round(primaryVal) : '-',
      ...(meta.canViewBuyPrice
        ? [
            secondaryUnit !== null ? Math.round(secondaryUnit) : '-',
            secondaryVal !== null ? Math.round(secondaryVal) : '-',
          ]
        : []),
      r.counted_by_name || '-',
      noteParts || '-',
    ];
  });

  const wsDetail = XLSX.utils.aoa_to_sheet([detailHeader, ...detailBody]);
  wsDetail['!cols'] = [
    { wch: 18 },
    { wch: 20 },
    { wch: 24 },
    { wch: 18 },
    { wch: 18 },
    { wch: 15 },
    { wch: 26 },
    { wch: 18 },
    { wch: 10 },
    { wch: 13 },
    { wch: 13 },
    { wch: 13 },
    { wch: 12 },
    { wch: 20 },
    { wch: 24 },
    ...(meta.canViewBuyPrice ? [{ wch: 20 }, { wch: 24 }] : []),
    { wch: 16 },
    { wch: 28 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Detail Item Opname');

  const basisSlug = meta.valuationBasis === 'BUY' ? 'hpp' : 'harga-jual';
  const filename = `selisih-opname_${basisSlug}_${meta.startDate}_sd_${meta.endDate}.xlsx`;
  XLSX.writeFile(wb, filename);
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Export Laporan Selisih Stok Opname rows to UTF-8 BOM CSV. */
export function exportOpnameVarianceCsv(
  rows: StockOpnameVarianceReportItem[],
  meta: OpnameVarianceExportMeta
): void {
  const basisLabel = getBasisLabel(meta.valuationBasis);
  const header = [
    'Tanggal',
    'Kode Sesi',
    'Judul Sesi',
    'Status',
    'Lokasi',
    'SKU',
    'Produk',
    'Varian',
    'Satuan',
    'Stok Sistem',
    'Stok Fisik',
    'Selisih Qty',
    'Selisih (%)',
    `Harga Satuan (${basisLabel})`,
    `Estimasi Nilai (${basisLabel})`,
    'Dihitung Oleh',
    'Catatan',
  ];

  const lines = [
    header.map(escapeCsvCell).join(','),
    ...rows.map((r) => {
      const unitPrice = getUnitPriceByBasis(r, meta.valuationBasis);
      const estVal = getVarianceValueByBasis(r, meta.valuationBasis);
      const noteParts = [r.location_note ? `Rak: ${r.location_note}` : '', r.notes || '']
        .filter(Boolean)
        .join(' • ');
      return [
        formatDate(r.effective_date),
        r.session_code,
        r.session_title,
        getOpnameStatusLabel(r.session_status),
        r.site_name || 'Gudang Utama',
        r.variant_sku || '-',
        r.product_name,
        r.variant_name,
        r.base_unit,
        r.system_qty,
        r.physical_qty,
        r.variance_qty,
        r.variance_pct,
        unitPrice !== null ? Math.round(unitPrice) : '-',
        estVal !== null ? Math.round(estVal) : '-',
        r.counted_by_name || '-',
        noteParts || '-',
      ]
        .map(escapeCsvCell)
        .join(',');
    }),
  ];

  const basisSlug = meta.valuationBasis === 'BUY' ? 'hpp' : 'harga-jual';
  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `selisih-opname_${basisSlug}_${meta.startDate}_sd_${meta.endDate}.csv`;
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
 * Open a dedicated A4 landscape print window containing only the Selisih Stok Opname report
 * (no sidebar/navbar/app shell).
 */
export function printOpnameVarianceReport(
  rows: StockOpnameVarianceReportItem[],
  meta: OpnameVarianceExportMeta
): boolean {
  const win = window.open('', '_blank', 'width=1120,height=780');
  if (!win) return false;

  const printedAt = new Date().toLocaleString('id-ID');
  const printedBy = meta.printedBy || 'Admin';
  const basisLabel = getBasisLabel(meta.valuationBasis);
  const shortBasis = meta.valuationBasis === 'BUY' ? 'HPP' : 'Jual';
  const { stats } = meta;

  const tableRowsHtml = rows
    .map((r) => {
      const unitPrice = getUnitPriceByBasis(r, meta.valuationBasis);
      const estVal = getVarianceValueByBasis(r, meta.valuationBasis);
      const sign = r.variance_qty > 0 ? '+' : '';
      const pctSign = r.variance_pct > 0 ? '+' : '';
      const qtyClass =
        r.variance_qty < 0 ? 'qty-loss' : r.variance_qty > 0 ? 'qty-gain' : '';
      const variantLine = r.variant_sku
        ? `${escapeHtml(r.variant_name)} &bull; ${escapeHtml(r.variant_sku)}`
        : escapeHtml(r.variant_name);
      const noteParts = [
        r.counted_by_name ? `Oleh: ${r.counted_by_name}` : '',
        r.location_note ? `Rak: ${r.location_note}` : '',
        r.notes || '',
      ]
        .filter(Boolean)
        .join(' • ');

      return `
        <tr>
          <td class="nowrap">
            <div class="mono bold">${escapeHtml(r.session_code)}</div>
            <div class="prod-sub">${escapeHtml(formatDate(r.effective_date))}</div>
          </td>
          <td class="nowrap">
            <div>${escapeHtml(r.site_name || 'Gudang Utama')}</div>
            <div class="prod-sub">${escapeHtml(getOpnameStatusLabel(r.session_status))}</div>
          </td>
          <td>
            <div class="prod-name">${escapeHtml(r.product_name)}</div>
            <div class="prod-sub">${variantLine}</div>
          </td>
          <td class="num nowrap">${escapeHtml(formatStock(r.system_qty))} ${escapeHtml(r.base_unit)}</td>
          <td class="num nowrap bold">${escapeHtml(formatStock(r.physical_qty))} ${escapeHtml(r.base_unit)}</td>
          <td class="num nowrap ${qtyClass}">
            <div>${sign}${escapeHtml(formatStock(r.variance_qty))} ${escapeHtml(r.base_unit)}</div>
            <div class="prod-sub">(${pctSign}${escapeHtml(formatStock(r.variance_pct))}%)</div>
          </td>
          <td class="num nowrap">${unitPrice !== null ? escapeHtml(formatRupiah(unitPrice)) : '-'}</td>
          <td class="num nowrap ${qtyClass}">${escapeHtml(formatSignedRupiah(estVal))}</td>
          <td>${escapeHtml(noteParts || '-')}</td>
        </tr>`;
    })
    .join('');

  const searchLine = meta.searchQuery
    ? ` &bull; Pencarian: &ldquo;${escapeHtml(meta.searchQuery)}&rdquo;`
    : '';

  const lossValText =
    stats.lossValue !== null ? `-${formatRupiah(stats.lossValue)}` : 'Nilai disensor';
  const gainValText =
    stats.gainValue !== null ? `+${formatRupiah(stats.gainValue)}` : 'Nilai disensor';
  const netValText = formatSignedRupiah(stats.netValue);
  const netQtySign = stats.netQty > 0 ? '+' : '';

  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>Laporan Selisih Stok Opname (${escapeHtml(meta.startDate)} s/d ${escapeHtml(meta.endDate)})</title>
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
    .title { text-align: center; margin-bottom: 12px; }
    .title h2 { margin: 0; font-size: 14px; text-transform: uppercase; letter-spacing: 0.4px; }
    .title p { margin: 3px 0 0; font-size: 11px; color: #334155; }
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
    .kpi-val { font-size: 14px; font-weight: 700; margin-top: 2px; }
    .kpi-sub { font-size: 10px; color: #475569; margin-top: 1px; font-weight: 600; }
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
    .num { text-align: right; font-weight: 600; }
    .bold { font-weight: 700; color: #0f172a; }
    .prod-name { font-weight: 600; color: #0f172a; }
    .prod-sub { font-size: 9px; color: #475569; font-weight: 400; }
    .qty-loss { color: #9f1239; }
    .qty-gain { color: #166534; }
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
    <h2>Laporan Selisih Stok Opname</h2>
    <p>Periode: ${escapeHtml(meta.startDate)} s/d ${escapeHtml(meta.endDate)} &bull; Lokasi: ${escapeHtml(meta.locationLabel)} &bull; Sesi: ${escapeHtml(meta.sessionLabel)}</p>
    <p>Status: ${escapeHtml(meta.statusLabel)} &bull; Filter: ${escapeHtml(meta.rowModeLabel)} &bull; Basis Nilai: <strong>${escapeHtml(basisLabel)}</strong>${searchLine}</p>
  </div>

  <div class="kpis">
    <div class="kpi">
      <div class="kpi-label">Selisih Kurang / Defisit (${stats.lossItemsCount} item)</div>
      <div class="kpi-val qty-loss">${escapeHtml(lossValText)}</div>
      <div class="kpi-sub qty-loss">-${escapeHtml(formatStock(stats.lossQty))} unit dasar</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Selisih Lebih / Surplus (${stats.gainItemsCount} item)</div>
      <div class="kpi-val qty-gain">${escapeHtml(gainValText)}</div>
      <div class="kpi-sub qty-gain">+${escapeHtml(formatStock(stats.gainQty))} unit dasar</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Selisih Bersih / Net (${escapeHtml(shortBasis)})</div>
      <div class="kpi-val ${stats.netQty < 0 ? 'qty-loss' : stats.netQty > 0 ? 'qty-gain' : ''}">${escapeHtml(netValText)}</div>
      <div class="kpi-sub">${netQtySign}${escapeHtml(formatStock(stats.netQty))} unit dasar</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Cakupan Opname</div>
      <div class="kpi-val">${rows.length} baris item</div>
      <div class="kpi-sub">${stats.sessionCount} sesi (${stats.varianceItemsCount} item selisih)</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Sesi / Tanggal</th>
        <th>Lokasi / Status</th>
        <th>Produk / Varian</th>
        <th style="text-align:right">Stok Sistem</th>
        <th style="text-align:right">Stok Fisik</th>
        <th style="text-align:right">Selisih Qty</th>
        <th style="text-align:right">Harga (${escapeHtml(shortBasis)})</th>
        <th style="text-align:right">Est. Nilai (${escapeHtml(shortBasis)})</th>
        <th>Keterangan</th>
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

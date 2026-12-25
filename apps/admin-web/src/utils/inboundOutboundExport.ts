import * as XLSX from 'xlsx';
import { formatDate, formatStock } from './format';

export interface InboundOutboundRow {
  key: string;
  date: string;
  docCode: string;
  type: 'IN' | 'OUT';
  typeLabel: string;
  siteId: string;
  siteName: string;
  party: string;
  sku: string;
  productName: string;
  variantName: string;
  qtyBase: number;
  unitName: string;
  notes: string;
  recordedBy: string;
  status: string;
}

export interface InboundOutboundExportMeta {
  storeName: string;
  tagline?: string;
  printedBy?: string;
  typeLabel?: string;
  searchQuery?: string;
  startDate: string;
  endDate: string;
  locationLabel: string;
  supplierLabel: string;
  purposeLabel: string;
  totalInDocs: number;
  totalInQty: number;
  totalOutDocs: number;
  totalOutQty: number;
  netQty: number;
}

/** Export Rekap Barang Masuk & Keluar to a 2-sheet Excel (.xlsx) workbook. */
export function exportInboundOutboundXlsx(
  rows: InboundOutboundRow[],
  meta: InboundOutboundExportMeta
): void {
  const wb = XLSX.utils.book_new();

  const summaryRows = [
    ['LAPORAN REKAP BARANG MASUK & KELUAR'],
    ['Toko', meta.storeName],
    ['Periode', `${meta.startDate} s/d ${meta.endDate}`],
    ['Lokasi', meta.locationLabel],
    ['Supplier (Masuk)', meta.supplierLabel],
    ['Tujuan (Keluar)', meta.purposeLabel],
    [],
    ['Metrik', 'Nilai'],
    ['Total Dokumen Masuk (GR)', meta.totalInDocs],
    ['Total Qty Masuk (unit dasar)', meta.totalInQty],
    ['Total Dokumen Keluar (GI)', meta.totalOutDocs],
    ['Total Qty Keluar (unit dasar)', meta.totalOutQty],
    ['Selisih Net (Masuk - Keluar)', meta.netQty],
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 30 }, { wch: 32 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Ringkasan');

  const detailHeader = [
    'Tanggal',
    'No. Dokumen',
    'Tipe',
    'Status',
    'Lokasi',
    'Supplier / Tujuan',
    'SKU',
    'Produk',
    'Varian',
    'Qty',
    'Satuan',
    'Keterangan',
    'Dicatat Oleh',
  ];

  const detailBody = rows.map((r) => [
    formatDate(r.date),
    r.docCode,
    r.type === 'IN' ? 'MASUK' : 'KELUAR',
    r.status,
    r.siteName,
    r.party,
    r.sku,
    r.productName,
    r.variantName,
    r.type === 'IN' ? r.qtyBase : -r.qtyBase,
    r.unitName,
    r.notes,
    r.recordedBy,
  ]);

  const wsDetail = XLSX.utils.aoa_to_sheet([detailHeader, ...detailBody]);
  wsDetail['!cols'] = [
    { wch: 14 },
    { wch: 18 },
    { wch: 10 },
    { wch: 14 },
    { wch: 18 },
    { wch: 24 },
    { wch: 14 },
    { wch: 26 },
    { wch: 18 },
    { wch: 10 },
    { wch: 10 },
    { wch: 26 },
    { wch: 16 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Detail Transaksi');

  const filename = `rekap-masuk-keluar_${meta.startDate}_sd_${meta.endDate}.xlsx`;
  XLSX.writeFile(wb, filename);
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
 * Open a dedicated print window containing only the generated report
 * (no sidebar/navbar/app shell) for all filtered rows.
 */
export function printInboundOutboundReport(
  rows: InboundOutboundRow[],
  meta: InboundOutboundExportMeta
): boolean {
  const win = window.open('', '_blank', 'width=1100,height=780');
  if (!win) return false;

  const printedAt = new Date().toLocaleString('id-ID');
  const printedBy = meta.printedBy || 'Admin';
  const totalDocs = meta.totalInDocs + meta.totalOutDocs;
  const netSign = meta.netQty >= 0 ? '+' : '';

  const tableRowsHtml = rows
    .map((r) => {
      const qtyPrefix = r.type === 'IN' ? '+' : '-';
      const badgeClass = r.type === 'IN' ? 'badge-in' : 'badge-out';
      const qtyClass = r.type === 'IN' ? 'qty-in' : 'qty-out';
      const variantLine = r.sku
        ? `${escapeHtml(r.variantName)} &bull; ${escapeHtml(r.sku)}`
        : escapeHtml(r.variantName);
      return `
        <tr>
          <td class="nowrap">${escapeHtml(formatDate(r.date))}</td>
          <td class="mono nowrap">${escapeHtml(r.docCode)}</td>
          <td class="nowrap"><span class="badge ${badgeClass}">${r.type === 'IN' ? 'MASUK' : 'KELUAR'}</span></td>
          <td class="nowrap">${escapeHtml(r.siteName)}</td>
          <td>${escapeHtml(r.party)}</td>
          <td>
            <div class="prod-name">${escapeHtml(r.productName)}</div>
            <div class="prod-sub">${variantLine}</div>
          </td>
          <td class="num nowrap ${qtyClass}">${qtyPrefix}${escapeHtml(formatStock(r.qtyBase))} ${escapeHtml(r.unitName)}</td>
          <td>${escapeHtml(r.notes)}</td>
        </tr>`;
    })
    .join('');

  const searchLine = meta.searchQuery
    ? ` &bull; Pencarian: &ldquo;${escapeHtml(meta.searchQuery)}&rdquo;`
    : '';

  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>Rekap Barang Masuk &amp; Keluar (${escapeHtml(meta.startDate)} s/d ${escapeHtml(meta.endDate)})</title>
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
    .num { text-align: right; font-weight: 600; }
    .prod-name { font-weight: 600; color: #0f172a; }
    .prod-sub { font-size: 9px; color: #475569; }
    .badge {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 9px;
      font-weight: 700;
    }
    .badge-in { background: #dcfce7; color: #166534; }
    .badge-out { background: #ffe4e6; color: #9f1239; }
    .qty-in { color: #166534; }
    .qty-out { color: #9f1239; }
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
    <h2>Laporan Rekap Barang Masuk &amp; Keluar</h2>
    <p>Periode: ${escapeHtml(meta.startDate)} s/d ${escapeHtml(meta.endDate)} &bull; Lokasi: ${escapeHtml(meta.locationLabel)} &bull; Tipe: ${escapeHtml(meta.typeLabel || 'Semua')}</p>
    <p>Supplier: ${escapeHtml(meta.supplierLabel)} &bull; Tujuan: ${escapeHtml(meta.purposeLabel)}${searchLine}</p>
  </div>

  <div class="kpis">
    <div class="kpi">
      <div class="kpi-label">Barang Masuk (GR)</div>
      <div class="kpi-val">+${escapeHtml(formatStock(meta.totalInQty))}</div>
      <div class="kpi-sub">${meta.totalInDocs} dokumen</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Barang Keluar (GI)</div>
      <div class="kpi-val">-${escapeHtml(formatStock(meta.totalOutQty))}</div>
      <div class="kpi-sub">${meta.totalOutDocs} dokumen</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Selisih Net</div>
      <div class="kpi-val">${netSign}${escapeHtml(formatStock(meta.netQty))}</div>
      <div class="kpi-sub">${meta.netQty >= 0 ? 'Surplus unit' : 'Defisit unit'}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Total Baris / Dok.</div>
      <div class="kpi-val">${rows.length}</div>
      <div class="kpi-sub">${totalDocs} dokumen unik</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Tanggal</th>
        <th>No. Dok</th>
        <th>Tipe</th>
        <th>Lokasi</th>
        <th>Supplier / Tujuan</th>
        <th>Produk / Varian</th>
        <th style="text-align:right">Qty</th>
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

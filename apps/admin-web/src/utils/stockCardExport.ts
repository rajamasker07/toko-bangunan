import * as XLSX from 'xlsx';
import { formatDate, formatStock } from './format';

export const STOCK_MOVEMENT_LABELS: Record<string, string> = {
  INITIAL_STOCK: 'Stok Awal',
  PURCHASE_RESTOCK: 'Barang Masuk',
  RESTOCK_IN: 'Barang Masuk',
  SALE_DEDUCT: 'Penjualan',
  RESERVATION_HOLD: 'Hold Titipan',
  RESERVATION_PICKUP: 'Ambil Titipan',
  RESERVATION_RELEASE: 'Rilis Titipan',
  STOCK_OPNAME: 'Opname Fisik',
  MANUAL_ADJUSTMENT: 'Koreksi Manual',
  DAMAGED_EXPIRED: 'Rusak / Pecah',
  RETURN_IN: 'Retur Masuk',
  RETURN_OUT: 'Retur Keluar',
  GOODS_ISSUE_INTERNAL: 'Keluar Internal',
  GOODS_ISSUE_VOID: 'Batal Keluar',
  STOCK_TRANSFER_IN: 'Transfer Masuk',
  STOCK_TRANSFER_OUT: 'Transfer Keluar',
  VARIANT_MOVED: 'Pindah Produk',
};

export function getStockMovementLabel(type: string): string {
  return STOCK_MOVEMENT_LABELS[type] || type;
}

export interface StockCardMovementItem {
  id: string;
  createdAt: string;
  movementType: string;
  movementLabel: string;
  referenceNo: string;
  previousStock: number;
  inQty: number;
  outQty: number;
  currentStock: number;
  notes: string;
  createdBy: string;
}

export interface StockCardSummaryRow {
  key: string;
  productId: string;
  variantId: string;
  productName: string;
  variantName: string;
  sku: string;
  siteId: string;
  siteName: string;
  unitName: string;
  openingStock: number;
  inQty: number;
  outQty: number;
  closingStock: number;
  movementCount: number;
  movements: StockCardMovementItem[];
}

export interface StockCardExportMeta {
  storeName: string;
  tagline?: string;
  printedBy?: string;
  startDate: string;
  endDate: string;
  locationLabel: string;
  productLabel: string;
  searchQuery?: string;
  totalOpening: number;
  totalIn: number;
  totalOut: number;
  totalClosing: number;
  includeAllDetailsInPrint?: boolean;
  expandedKeys?: Set<string>;
}

/** Export Kartu Stok to a 2-sheet Excel (.xlsx) workbook. */
export function exportStockCardXlsx(
  rows: StockCardSummaryRow[],
  meta: StockCardExportMeta
): void {
  const wb = XLSX.utils.book_new();

  const summaryHeaderInfo: (string | number)[][] = [
    ['LAPORAN KARTU STOK / MUTASI PER PRODUK & LOKASI'],
    ['Toko', meta.storeName],
    ['Periode', `${meta.startDate} s/d ${meta.endDate}`],
    ['Lokasi', meta.locationLabel],
    ['Produk / Varian', meta.productLabel],
    ...(meta.searchQuery ? [['Pencarian', meta.searchQuery]] : []),
    [],
    ['Total Saldo Awal', meta.totalOpening, 'Total Masuk', meta.totalIn],
    ['Total Keluar', meta.totalOut, 'Total Saldo Akhir', meta.totalClosing],
    [],
    [
      'SKU',
      'Produk',
      'Varian',
      'Lokasi',
      'Satuan',
      'Saldo Awal',
      'Masuk',
      'Keluar',
      'Saldo Akhir',
      'Jml Mutasi',
    ],
  ];

  const summaryBody = rows.map((r) => [
    r.sku || '-',
    r.productName,
    r.variantName,
    r.siteName,
    r.unitName,
    r.openingStock,
    r.inQty,
    r.outQty,
    r.closingStock,
    r.movementCount,
  ]);

  const wsSummary = XLSX.utils.aoa_to_sheet([...summaryHeaderInfo, ...summaryBody]);
  wsSummary['!cols'] = [
    { wch: 16 },
    { wch: 28 },
    { wch: 20 },
    { wch: 18 },
    { wch: 10 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Ringkasan Kartu Stok');

  const detailHeader = [
    'Tanggal',
    'Lokasi',
    'SKU',
    'Produk',
    'Varian',
    'Tipe Mutasi',
    'Referensi',
    'Saldo Sebelum',
    'Masuk',
    'Keluar',
    'Saldo Akhir',
    'Satuan',
    'Catatan',
    'Dicatat Oleh',
  ];

  const detailBody: (string | number)[][] = [];
  for (const r of rows) {
    for (const m of r.movements) {
      detailBody.push([
        formatDate(m.createdAt),
        r.siteName,
        r.sku || '-',
        r.productName,
        r.variantName,
        m.movementLabel,
        m.referenceNo,
        m.previousStock,
        m.inQty,
        m.outQty,
        m.currentStock,
        r.unitName,
        m.notes,
        m.createdBy,
      ]);
    }
  }

  const wsDetail = XLSX.utils.aoa_to_sheet([detailHeader, ...detailBody]);
  wsDetail['!cols'] = [
    { wch: 16 },
    { wch: 18 },
    { wch: 15 },
    { wch: 26 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 10 },
    { wch: 30 },
    { wch: 16 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Detail Mutasi');

  const filename = `kartu-stok_${meta.startDate}_sd_${meta.endDate}.xlsx`;
  XLSX.writeFile(wb, filename);
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Export Kartu Stok summary rows to UTF-8 BOM CSV. */
export function exportStockCardCsv(
  rows: StockCardSummaryRow[],
  meta: StockCardExportMeta
): void {
  const header = [
    'SKU',
    'Produk',
    'Varian',
    'Lokasi',
    'Satuan',
    'Saldo Awal',
    'Masuk',
    'Keluar',
    'Saldo Akhir',
    'Jumlah Mutasi',
  ];

  const lines = [
    header.map(escapeCsvCell).join(','),
    ...rows.map((r) =>
      [
        r.sku || '-',
        r.productName,
        r.variantName,
        r.siteName,
        r.unitName,
        r.openingStock,
        r.inQty,
        r.outQty,
        r.closingStock,
        r.movementCount,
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
  link.download = `kartu-stok_${meta.startDate}_sd_${meta.endDate}.csv`;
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
 * Open a dedicated A4 landscape print window containing only the Kartu Stok report
 * (no sidebar/navbar/app shell).
 */
export function printStockCardReport(
  rows: StockCardSummaryRow[],
  meta: StockCardExportMeta
): boolean {
  const win = window.open('', '_blank', 'width=1100,height=780');
  if (!win) return false;

  const printedAt = new Date().toLocaleString('id-ID');
  const printedBy = meta.printedBy || 'Admin';
  const totalMovements = rows.reduce((acc, r) => acc + r.movementCount, 0);

  const summaryRowsHtml = rows
    .map((r) => {
      const variantLine = r.sku
        ? `${escapeHtml(r.variantName)} &bull; ${escapeHtml(r.sku)}`
        : escapeHtml(r.variantName);
      return `
        <tr>
          <td>
            <div class="prod-name">${escapeHtml(r.productName)}</div>
            <div class="prod-sub">${variantLine}</div>
          </td>
          <td class="nowrap">${escapeHtml(r.siteName)}</td>
          <td class="nowrap">${escapeHtml(r.unitName)}</td>
          <td class="num nowrap">${escapeHtml(formatStock(r.openingStock))}</td>
          <td class="num nowrap qty-in">+${escapeHtml(formatStock(r.inQty))}</td>
          <td class="num nowrap qty-out">-${escapeHtml(formatStock(r.outQty))}</td>
          <td class="num nowrap bold">${escapeHtml(formatStock(r.closingStock))}</td>
          <td class="num nowrap">${r.movementCount}</td>
        </tr>`;
    })
    .join('');

  const detailTargets = rows.filter(
    (r) =>
      r.movements.length > 0 &&
      (meta.includeAllDetailsInPrint || meta.expandedKeys?.has(r.key))
  );

  const detailSectionHtml =
    detailTargets.length > 0
      ? `
    <div class="detail-section">
      <h3>Rincian Mutasi Kronologis</h3>
      ${detailTargets
        .map(
          (r) => `
        <div class="detail-group">
          <div class="detail-group-header">
            <strong>${escapeHtml(r.productName)} (${escapeHtml(r.variantName)})</strong>
            ${r.sku ? ` &bull; SKU: ${escapeHtml(r.sku)}` : ''}
            &bull; Lokasi: ${escapeHtml(r.siteName)}
            &bull; Saldo Awal: ${escapeHtml(formatStock(r.openingStock))} ${escapeHtml(r.unitName)}
            &bull; Saldo Akhir: ${escapeHtml(formatStock(r.closingStock))} ${escapeHtml(r.unitName)}
          </div>
          <table>
            <thead>
              <tr>
                <th>Tanggal</th>
                <th>Tipe Mutasi</th>
                <th>Referensi</th>
                <th style="text-align:right">Masuk</th>
                <th style="text-align:right">Keluar</th>
                <th style="text-align:right">Saldo</th>
                <th>Catatan</th>
                <th>Oleh</th>
              </tr>
            </thead>
            <tbody>
              ${r.movements
                .map(
                  (m) => `
                <tr>
                  <td class="nowrap">${escapeHtml(formatDate(m.createdAt))}</td>
                  <td class="nowrap">${escapeHtml(m.movementLabel)}</td>
                  <td class="mono nowrap">${escapeHtml(m.referenceNo)}</td>
                  <td class="num nowrap qty-in">${m.inQty > 0 ? `+${escapeHtml(formatStock(m.inQty))}` : '-'}</td>
                  <td class="num nowrap qty-out">${m.outQty > 0 ? `-${escapeHtml(formatStock(m.outQty))}` : '-'}</td>
                  <td class="num nowrap bold">${escapeHtml(formatStock(m.currentStock))} ${escapeHtml(r.unitName)}</td>
                  <td>${escapeHtml(m.notes)}</td>
                  <td class="nowrap">${escapeHtml(m.createdBy)}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`
        )
        .join('')}
    </div>`
      : '';

  const searchLine = meta.searchQuery
    ? ` &bull; Pencarian: &ldquo;${escapeHtml(meta.searchQuery)}&rdquo;`
    : '';

  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>Kartu Stok (${escapeHtml(meta.startDate)} s/d ${escapeHtml(meta.endDate)})</title>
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
    .bold { font-weight: 700; color: #0f172a; }
    .prod-name { font-weight: 600; color: #0f172a; }
    .prod-sub { font-size: 9px; color: #475569; }
    .qty-in { color: #166534; }
    .qty-out { color: #9f1239; }
    .detail-section { margin-top: 18px; }
    .detail-section h3 {
      font-size: 12px;
      text-transform: uppercase;
      margin: 0 0 8px;
      border-bottom: 1px solid #94a3b8;
      padding-bottom: 4px;
    }
    .detail-group { margin-bottom: 12px; page-break-inside: avoid; }
    .detail-group-header {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-bottom: none;
      padding: 5px 8px;
      font-size: 10px;
    }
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
    <h2>Laporan Kartu Stok / Mutasi per Produk &amp; Lokasi</h2>
    <p>Periode: ${escapeHtml(meta.startDate)} s/d ${escapeHtml(meta.endDate)} &bull; Lokasi: ${escapeHtml(meta.locationLabel)}</p>
    <p>Produk / Varian: ${escapeHtml(meta.productLabel)}${searchLine}</p>
  </div>

  <div class="kpis">
    <div class="kpi">
      <div class="kpi-label">Saldo Awal</div>
      <div class="kpi-val">${escapeHtml(formatStock(meta.totalOpening))}</div>
      <div class="kpi-sub">${rows.length} baris produk-lokasi</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Total Masuk</div>
      <div class="kpi-val qty-in">+${escapeHtml(formatStock(meta.totalIn))}</div>
      <div class="kpi-sub">Akumulasi penambahan</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Total Keluar</div>
      <div class="kpi-val qty-out">-${escapeHtml(formatStock(meta.totalOut))}</div>
      <div class="kpi-sub">Akumulasi pengurangan</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Saldo Akhir</div>
      <div class="kpi-val">${escapeHtml(formatStock(meta.totalClosing))}</div>
      <div class="kpi-sub">${totalMovements} transaksi mutasi</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Produk / Varian</th>
        <th>Lokasi</th>
        <th>Satuan</th>
        <th style="text-align:right">Saldo Awal</th>
        <th style="text-align:right">Masuk</th>
        <th style="text-align:right">Keluar</th>
        <th style="text-align:right">Saldo Akhir</th>
        <th style="text-align:right">Mutasi</th>
      </tr>
    </thead>
    <tbody>
      ${summaryRowsHtml}
    </tbody>
  </table>

  ${detailSectionHtml}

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

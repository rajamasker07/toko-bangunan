import { formatQty, parseDecimal } from './decimal';
import type { ReservationDetailPayload, ReservationPickupRecord } from '../types';

function getPlatformOS(): string {
  try {
    const rn = require('react-native');
    return rn?.Platform?.OS ?? 'web';
  } catch {
    return 'node';
  }
}

export function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTimeId(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Menyusun HTML bukti serah terima barang titipan resmi UD Sahabat Gudang (C3)
 * siap cetak/ekspor ke PDF via `expo-print` dan dibagikan ke WhatsApp via `expo-sharing`.
 */
export function buildPickupReceiptHtml(
  reservation: ReservationDetailPayload,
  pickup: ReservationPickupRecord
): string {
  const pickupItems = Array.isArray(pickup.items) ? pickup.items : [];

  const rowsHtml = pickupItems
    .map((item, idx) => {
      const pickedQty = parseDecimal(item.qty_picked_up_base ?? item.qty_picked_up, 0);
      const remainingAfter =
        item.remaining_base_after !== undefined && item.remaining_base_after !== null
          ? parseDecimal(item.remaining_base_after, 0)
          : null;
      const unitLabel = item.base_unit_name || item.unit_name || 'Unit';
      const itemTitle = [item.product_name, item.variant_name].filter(Boolean).join(' — ') || 'Material';

      return `
        <tr>
          <td class="num">${idx + 1}</td>
          <td>
            <div class="item-title">${escapeHtml(itemTitle)}</div>
          </td>
          <td class="qty"><strong>${escapeHtml(formatQty(pickedQty))} ${escapeHtml(unitLabel)}</strong></td>
          <td class="qty">${remainingAfter !== null ? `${escapeHtml(formatQty(remainingAfter))} ${escapeHtml(unitLabel)}` : '-'}</td>
        </tr>
      `;
    })
    .join('');

  const statusText =
    reservation.status === 'COMPLETED'
      ? 'SELESAI DIAMBIL PENUH'
      : reservation.status === 'PARTIAL'
        ? 'PENGAMBILAN BERTAHAP (PARSIAL)'
        : reservation.status;

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Bukti Serah Terima ${escapeHtml(reservation.reservation_code)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
      color: #0f172a;
      margin: 0;
      padding: 24px;
      background: #ffffff;
      font-size: 12px;
      line-height: 1.45;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid #d97706;
      padding-bottom: 12px;
      margin-bottom: 16px;
    }
    .brand {
      font-size: 18px;
      font-weight: 800;
      color: #0f172a;
      letter-spacing: 0.2px;
    }
    .brand-sub {
      font-size: 11px;
      color: #475569;
      margin-top: 2px;
    }
    .doc-badge {
      text-align: right;
    }
    .doc-title {
      font-size: 13px;
      font-weight: 800;
      color: #d97706;
      text-transform: uppercase;
    }
    .ticket-code {
      font-size: 16px;
      font-weight: 900;
      color: #0f172a;
      margin-top: 2px;
    }
    .status-pill {
      display: inline-block;
      margin-top: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      background: #fef3c7;
      border: 1px solid #f59e0b;
      color: #92400e;
      font-size: 10px;
      font-weight: 800;
    }
    .meta-grid {
      display: table;
      width: 100%;
      margin-bottom: 16px;
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 10px 12px;
    }
    .meta-row {
      display: table-row;
    }
    .meta-cell {
      display: table-cell;
      width: 50%;
      padding: 3px 6px;
      vertical-align: top;
    }
    .meta-label {
      font-size: 10px;
      color: #64748b;
      text-transform: uppercase;
      font-weight: 700;
    }
    .meta-val {
      font-size: 12px;
      font-weight: 700;
      color: #0f172a;
    }
    table.items {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 16px;
    }
    table.items th {
      background: #0f172a;
      color: #ffffff;
      text-align: left;
      padding: 8px 10px;
      font-size: 11px;
      font-weight: 700;
    }
    table.items td {
      border-bottom: 1px solid #e2e8f0;
      padding: 8px 10px;
      vertical-align: top;
    }
    table.items th.num, table.items td.num { width: 32px; text-align: center; }
    table.items th.qty, table.items td.qty { width: 26%; text-align: right; }
    .item-title { font-weight: 700; color: #0f172a; }
    .notes-box {
      background: #fffbeb;
      border: 1px solid #fde68a;
      border-radius: 8px;
      padding: 8px 12px;
      margin-bottom: 20px;
      font-size: 11px;
    }
    .sign-grid {
      display: table;
      width: 100%;
      margin-top: 24px;
    }
    .sign-col {
      display: table-cell;
      width: 50%;
      text-align: center;
      padding: 0 16px;
    }
    .sign-line {
      margin-top: 52px;
      border-top: 1px solid #475569;
      padding-top: 6px;
      font-weight: 700;
    }
    .footer {
      margin-top: 24px;
      padding-top: 10px;
      border-top: 1px dashed #cbd5e1;
      text-align: center;
      font-size: 10px;
      color: #64748b;
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">UD SAHABAT GUDANG</div>
      <div class="brand-sub">Bukti Serah Terima Pengambilan Barang Titipan</div>
    </div>
    <div class="doc-badge">
      <div class="doc-title">Tiket Titipan</div>
      <div class="ticket-code">${escapeHtml(reservation.reservation_code)}</div>
      <div class="status-pill">${escapeHtml(statusText)}</div>
    </div>
  </div>

  <div class="meta-grid">
    <div class="meta-row">
      <div class="meta-cell">
        <div class="meta-label">Pelanggan</div>
        <div class="meta-val">${escapeHtml(reservation.customer_name)}</div>
      </div>
      <div class="meta-cell">
        <div class="meta-label">Waktu Serah Terima</div>
        <div class="meta-val">${escapeHtml(formatDateTimeId(pickup.picked_up_at))}</div>
      </div>
    </div>
    <div class="meta-row">
      <div class="meta-cell">
        <div class="meta-label">Penerima / Supir</div>
        <div class="meta-val">${escapeHtml(pickup.receiver_name)}</div>
      </div>
      <div class="meta-cell">
        <div class="meta-label">Plat Kendaraan</div>
        <div class="meta-val">${escapeHtml(pickup.vehicle_plate || '-')}</div>
      </div>
    </div>
    <div class="meta-row">
      <div class="meta-cell">
        <div class="meta-label">Nomor Nota / Ref</div>
        <div class="meta-val">${escapeHtml(reservation.invoice_no || '-')}</div>
      </div>
      <div class="meta-cell">
        <div class="meta-label">Diserahkan Oleh (Petugas)</div>
        <div class="meta-val">${escapeHtml(pickup.handed_by || '-')}</div>
      </div>
    </div>
  </div>

  <table class="items">
    <thead>
      <tr>
        <th class="num">#</th>
        <th>Nama Material / Varian</th>
        <th class="qty">Diambil Sesi Ini</th>
        <th class="qty">Sisa Ditahan</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml || '<tr><td colspan="4" style="text-align:center;">Tidak ada rincian item</td></tr>'}
    </tbody>
  </table>

  ${
    pickup.notes
      ? `<div class="notes-box"><strong>Catatan Serah Terima:</strong> ${escapeHtml(pickup.notes)}</div>`
      : ''
  }

  <div class="sign-grid">
    <div class="sign-col">
      <div>Petugas Gudang</div>
      <div class="sign-line">${escapeHtml(pickup.handed_by || 'Petugas Gudang')}</div>
    </div>
    <div class="sign-col">
      <div>Penerima / Supir</div>
      <div class="sign-line">${escapeHtml(pickup.receiver_name)}</div>
    </div>
  </div>

  <div class="footer">
    Dokumen dicetak otomatis melalui aplikasi UD Sahabat Gudang • Kode Tiket: ${escapeHtml(reservation.reservation_code)}
  </div>
</body>
</html>`;
}

export async function sharePickupReceiptPdf(
  reservation: ReservationDetailPayload,
  pickup: ReservationPickupRecord
): Promise<{ ok: boolean; method: 'share' | 'print'; error?: string }> {
  const html = buildPickupReceiptHtml(reservation, pickup);
  const platformOs = getPlatformOS();

  try {
    const Print = await import('expo-print');

    if (platformOs === 'web') {
      await Print.printAsync({ html });
      return { ok: true, method: 'print' };
    }

    const { uri } = await Print.printToFileAsync({
      html,
      base64: false,
    });

    const Sharing = await import('expo-sharing');
    const canShare = await Sharing.isAvailableAsync();
    if (canShare) {
      await Sharing.shareAsync(uri, {
        mimeType: 'application/pdf',
        UTI: 'com.adobe.pdf',
        dialogTitle: `Bagikan Bukti Serah Terima ${reservation.reservation_code} (WhatsApp / PDF)`,
      });
      return { ok: true, method: 'share' };
    }

    await Print.printAsync({ uri });
    return { ok: true, method: 'print' };
  } catch (err: any) {
    return {
      ok: false,
      method: platformOs === 'web' ? 'print' : 'share',
      error: err?.message || 'Gagal membuat atau membagikan PDF bukti serah terima.',
    };
  }
}

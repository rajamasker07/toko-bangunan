import { formatQty, parseDecimal, roundQty } from './decimal';
import { openWhatsApp } from './whatsapp';
import { getAccessToken, resolveServerAssetUrl } from '../services/apiClient';
import type {
  ReservationDetailPayload,
  ReservationPickupRecord,
  WarehousePickupHandover,
  WarehousePickupTicket,
} from '../types';

export interface EmbeddedReceiptMedia {
  photoDataUri?: string | null;
  signatureDataUri?: string | null;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return typeof btoa === 'function' ? btoa(binary) : '';
}

async function fetchMediaAsDataUri(rawUrl: string | null | undefined): Promise<string | null> {
  const resolved = resolveServerAssetUrl(rawUrl);
  if (!resolved) return null;
  if (resolved.startsWith('data:image/')) return resolved;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const token = await getAccessToken();
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(resolved, { headers, signal: controller.signal });
    if (!response.ok) return null;
    const contentType = response.headers.get('content-type') || 'image/jpeg';
    if (!contentType.toLowerCase().startsWith('image/')) return null;

    const arrayBuffer = await response.arrayBuffer();
    const base64 = uint8ArrayToBase64(new Uint8Array(arrayBuffer));
    if (!base64) return null;
    return `data:${contentType.split(';')[0].trim()};base64,${base64}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function getRNRuntime(): {
  Platform?: { OS?: string };
  Share?: { share: (content: { message: string; title?: string }) => Promise<any> };
  AppState?: {
    currentState?: string;
    addEventListener?: (
      type: 'change',
      listener: (state: string) => void
    ) => { remove: () => void };
  };
} {
  try {
    return require('react-native') ?? {};
  } catch {
    return {};
  }
}

function getPlatformOS(): string {
  const rn = getRNRuntime();
  return rn?.Platform?.OS ?? 'node';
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
 * Menghasilkan nama berkas PDF yang bersih, aman untuk filesystem Android/iOS,
 * dan mudah dikenali pelanggan saat dikirim lewat WhatsApp.
 */
export function buildSafeReceiptPdfFilename(
  reservationCode: string | null | undefined,
  pickupId?: string | null
): string {
  const safeCode =
    String(reservationCode || 'TIKET')
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'TIKET';

  const shortPickup = pickupId
    ? String(pickupId)
        .replace(/[^A-Za-z0-9]+/g, '')
        .slice(-6)
    : '';

  const suffix = shortPickup ? `-${shortPickup}` : '';
  return `Bukti-Serah-Terima-${safeCode}${suffix}.pdf`;
}

/**
 * Mengonversi tiket ambil kasir PKP-... beserta 1 trip handover (atau fallback legacy COMPLETED)
 * menjadi struktur kompatibel untuk memakai ulang generator PDF & pesan WA.
 */
export function buildWarehouseTicketHandoverReceiptStubs(
  ticket: WarehousePickupTicket,
  handover?: WarehousePickupHandover | null
): {
  reservation: ReservationDetailPayload;
  pickup: ReservationPickupRecord;
} {
  const ticketItems = Array.isArray(ticket.items) ? ticket.items : [];
  const allHandovers = Array.isArray(ticket.handovers) ? ticket.handovers : [];
  const targetTrip = handover?.trip_number ?? null;

  const pickedUpToTrip = new Map<string, number>();
  if (targetTrip !== null) {
    for (const h of allHandovers) {
      if (h.trip_number <= targetTrip) {
        for (const hi of h.items || []) {
          const prev = pickedUpToTrip.get(hi.order_item_id) || 0;
          pickedUpToTrip.set(hi.order_item_id, roundQty(prev + parseDecimal(hi.qty_unit, 0)));
        }
      }
    }
  }

  const tripItemByOrderItemId = new Map<
    string,
    { qty_unit: number; qty_remaining_after?: number }
  >();
  if (handover) {
    for (const hi of handover.items || []) {
      tripItemByOrderItemId.set(hi.order_item_id, {
        qty_unit: parseDecimal(hi.qty_unit, 0),
        qty_remaining_after:
          hi.qty_remaining_after !== undefined && hi.qty_remaining_after !== null
            ? Math.max(0, roundQty(parseDecimal(hi.qty_remaining_after, 0)))
            : undefined,
      });
    }
  }

  const mappedItems = ticketItems.map((it) => {
    const ordered = parseDecimal(it.qty_unit, 0);
    if (!handover) {
      const picked =
        it.qty_picked !== undefined && it.qty_picked !== null
          ? parseDecimal(it.qty_picked, ordered)
          : ordered;
      const remaining =
        it.qty_remaining !== undefined && it.qty_remaining !== null
          ? Math.max(0, parseDecimal(it.qty_remaining, 0))
          : 0;
      return {
        item: it,
        ordered,
        pickedThisTrip: picked,
        remainingAfter: remaining,
      };
    }

    const tripEntry = tripItemByOrderItemId.get(it.order_item_id);
    const pickedThisTrip = tripEntry?.qty_unit ?? 0;
    const cumulativePicked = pickedUpToTrip.get(it.order_item_id) ?? 0;
    const remainingAfter =
      tripEntry?.qty_remaining_after !== undefined
        ? tripEntry.qty_remaining_after
        : Math.max(0, roundQty(ordered - cumulativePicked));

    return {
      item: it,
      ordered,
      pickedThisTrip,
      remainingAfter,
    };
  });

  // Tampilkan item yang dimuat pada trip ini serta item lain yang masih punya sisa.
  const visibleItems = handover
    ? mappedItems.filter((m) => m.pickedThisTrip > 0 || m.remainingAfter > 0)
    : mappedItems;

  const hasRemainingAfterTrip = mappedItems.some((m) => m.remainingAfter > 0);
  const effectiveStatus = hasRemainingAfterTrip ? 'PARTIAL' : 'COMPLETED';
  const noteParts: string[] = [];
  if (handover) {
    noteParts.push(`Trip #${handover.trip_number}`);
  }
  const rawNotes = handover ? handover.notes : ticket.notes;
  if (rawNotes && rawNotes.trim()) {
    noteParts.push(rawNotes.trim());
  }

  const reservation: ReservationDetailPayload = {
    id: ticket.id,
    reservation_code: ticket.ticket_code,
    site_id: ticket.site_id,
    site_code: ticket.site_code || null,
    site_name: ticket.site_name || null,
    invoice_no: ticket.queue_code || ticket.ticket_code,
    customer_name: ticket.customer_name || 'Pelanggan Umum',
    customer_phone: ticket.customer_phone || null,
    customer_address: null,
    status: effectiveStatus,
    pickup_deadline: ticket.created_at,
    notes: ticket.notes || null,
    created_by: null,
    is_overdue: false,
    is_due_soon: false,
    days_overdue: 0,
    days_remaining: 0,
    items: mappedItems.map((m) => ({
      id: m.item.order_item_id,
      reservation_id: ticket.id,
      product_id: m.item.product_id || m.item.variant_id,
      product_name: m.item.product_name || 'Produk',
      variant_id: m.item.variant_id,
      variant_name: m.item.variant_name || '-',
      sku: m.item.sku || '-',
      unit_name: m.item.unit_name,
      base_unit_name: m.item.unit_name,
      conversion_factor: m.item.conversion_factor,
      qty_ordered_unit: m.ordered,
      qty_reserved_base: m.ordered,
      qty_picked_up_base: Math.max(0, roundQty(m.ordered - m.remainingAfter)),
      remaining_base: m.remainingAfter,
      qty_remaining_base: m.remainingAfter,
    })),
    pickups: null,
    created_at: ticket.created_at,
  };

  const pickup: ReservationPickupRecord = {
    id: handover ? `${ticket.id}-T${handover.trip_number}` : ticket.id,
    reservation_id: ticket.id,
    receiver_name: (handover ? handover.receiver_name : ticket.receiver_name) || 'Pengambil',
    vehicle_plate: null,
    notes: noteParts.length > 0 ? noteParts.join(' • ') : null,
    handed_by: (handover ? handover.handed_by_name : ticket.handed_by_name) || 'Petugas Gudang',
    user_id: (handover ? handover.handed_by : ticket.handed_by) || null,
    photo_url: (handover ? handover.photo_url : ticket.photo_url) || null,
    signature_url: null,
    picked_up_at:
      (handover ? handover.handed_at : ticket.picked_up_at) || ticket.updated_at || ticket.created_at,
    items: visibleItems.map((m) => ({
      item_id: m.item.order_item_id,
      product_id: m.item.product_id,
      product_name: m.item.product_name,
      variant_id: m.item.variant_id,
      variant_name: m.item.variant_name,
      unit_name: m.item.unit_name,
      base_unit_name: m.item.unit_name,
      qty_picked_up_base: m.pickedThisTrip,
      remaining_base_after: m.remainingAfter,
    })),
  };

  return { reservation, pickup };
}

/**
 * Menyusun ringkasan teks bukti serah terima resmi untuk dikirim langsung via chat WhatsApp.
 */
export function buildPickupReceiptWhatsappText(
  reservation: ReservationDetailPayload,
  pickup: ReservationPickupRecord
): string {
  const isWarehouseTicket = /^PKP-/i.test(reservation.reservation_code || '');
  const remLabel = isWarehouseTicket ? 'Sisa belum diambil' : 'Sisa ditahan';
  const pickupItems = Array.isArray(pickup.items) ? pickup.items : [];
  const itemLines = pickupItems.map((item, idx) => {
    const pickedQty = parseDecimal(item.qty_picked_up_base ?? item.qty_picked_up, 0);
    const remainingAfter =
      item.remaining_base_after !== undefined && item.remaining_base_after !== null
        ? parseDecimal(item.remaining_base_after, 0)
        : null;
    const unitLabel = item.base_unit_name || item.unit_name || 'Unit';
    const title = [item.product_name, item.variant_name].filter(Boolean).join(' — ') || 'Material';
    const remInfo =
      remainingAfter !== null ? ` (${remLabel}: ${formatQty(remainingAfter)} ${unitLabel})` : '';
    return `${idx + 1}. ${title}: *${formatQty(pickedQty)} ${unitLabel}*${remInfo}`;
  });

  const statusText =
    reservation.status === 'COMPLETED'
      ? 'SELESAI DIAMBIL PENUH'
      : reservation.status === 'PARTIAL'
        ? isWarehouseTicket
          ? 'PENGAMBILAN BERTAHAP (MASIH ADA SISA)'
          : 'PENGAMBILAN BERTAHAP (PARSIAL)'
        : reservation.status;

  const lines = [
    '*BUKTI SERAH TERIMA BARANG — UD SAHABAT GUDANG*',
    `Tiket: *${reservation.reservation_code}* (${statusText})`,
    `Pelanggan: ${reservation.customer_name}`,
    `Waktu Serah Terima: ${formatDateTimeId(pickup.picked_up_at)}`,
    `Penerima / Supir: ${pickup.receiver_name}${pickup.vehicle_plate ? ` (${pickup.vehicle_plate})` : ''}`,
    `Petugas Gudang: ${pickup.handed_by || '-'}`,
    ...(reservation.invoice_no ? [`No. Nota: ${reservation.invoice_no}`] : []),
    '',
    '*Rincian Barang Dimuat:*',
    ...(itemLines.length > 0 ? itemLines : ['-']),
    ...(pickup.notes ? ['', `Catatan: ${pickup.notes}`] : []),
  ];

  return lines.join('\n');
}

/**
 * Menyusun HTML bukti serah terima barang titipan resmi UD Sahabat Gudang (C3)
 * siap cetak/ekspor ke PDF via `expo-print` dan dibagikan ke WhatsApp via `expo-sharing`.
 */
export function buildPickupReceiptHtml(
  reservation: ReservationDetailPayload,
  pickup: ReservationPickupRecord,
  embeddedMedia?: EmbeddedReceiptMedia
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
      const itemTitle =
        [item.product_name, item.variant_name].filter(Boolean).join(' — ') || 'Material';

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

  const isWarehouseTicket = /^PKP-/i.test(reservation.reservation_code || '');
  const statusText =
    reservation.status === 'COMPLETED'
      ? 'SELESAI DIAMBIL PENUH'
      : reservation.status === 'PARTIAL'
        ? isWarehouseTicket
          ? 'PENGAMBILAN BERTAHAP (MASIH ADA SISA)'
          : 'PENGAMBILAN BERTAHAP (PARSIAL)'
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
    .sign-line-signed {
      margin-top: 8px;
      border-top: 1px solid #475569;
      padding-top: 6px;
      font-weight: 700;
    }
    .sign-img-wrap {
      height: 54px;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-top: 8px;
    }
    .sign-img {
      max-height: 52px;
      max-width: 170px;
      object-fit: contain;
    }
    .pod-photo-box {
      margin-top: 18px;
      padding: 10px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      background: #f8fafc;
      text-align: center;
      page-break-inside: avoid;
    }
    .pod-photo-label {
      font-size: 11px;
      font-weight: 700;
      color: #475569;
      margin-bottom: 8px;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    .pod-photo-img {
      max-width: 100%;
      max-height: 220px;
      border-radius: 6px;
      object-fit: contain;
      border: 1px solid #cbd5e1;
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
      <div class="brand-sub">${isWarehouseTicket ? 'Bukti Serah Terima & Update Sisa Pengambilan Barang' : 'Bukti Serah Terima Pengambilan Barang Titipan'}</div>
    </div>
    <div class="doc-badge">
      <div class="doc-title">${isWarehouseTicket ? 'Tiket Ambil Kasir' : 'Tiket Titipan'}</div>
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
        <th class="qty">${isWarehouseTicket ? 'Sisa Belum Diambil' : 'Sisa Ditahan'}</th>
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
      ${
        embeddedMedia?.signatureDataUri
          ? `<div class="sign-img-wrap"><img class="sign-img" src="${embeddedMedia.signatureDataUri}" alt="Tanda tangan penerima" /></div><div class="sign-line-signed">${escapeHtml(pickup.receiver_name)}</div>`
          : `<div class="sign-line">${escapeHtml(pickup.receiver_name)}</div>`
      }
    </div>
  </div>

  ${
    embeddedMedia?.photoDataUri
      ? `<div class="pod-photo-box">
          <div class="pod-photo-label">Lampiran Foto Bukti Muatan</div>
          <img class="pod-photo-img" src="${embeddedMedia.photoDataUri}" alt="Foto bukti muatan" />
        </div>`
      : ''
  }

  <div class="footer">
    Dokumen dicetak otomatis melalui aplikasi UD Sahabat Gudang • Kode Tiket: ${escapeHtml(reservation.reservation_code)}
  </div>
</body>
</html>`;
}

/**
 * Membungkus promise `Sharing.shareAsync` agar tidak menggantung selamanya di Android/Expo Go
 * apabila `OnActivityResult` tidak terpanggil setelah user menutup dialog share sistem.
 */
async function awaitShareWithResumeUnlock(sharePromise: Promise<unknown>): Promise<void> {
  const rn = getRNRuntime();
  const appState = rn?.AppState;
  if (!appState?.addEventListener) {
    await sharePromise;
    return;
  }

  let sawBackground = false;
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;
  let subscription: { remove: () => void } | undefined;

  try {
    await Promise.race([
      sharePromise,
      new Promise<void>((resolve) => {
        subscription = appState.addEventListener!('change', (nextState: string) => {
          if (nextState === 'background' || nextState === 'inactive') {
            sawBackground = true;
          } else if (sawBackground && nextState === 'active') {
            if (resumeTimer) clearTimeout(resumeTimer);
            resumeTimer = setTimeout(() => resolve(), 1200);
          }
        });
      }),
    ]);
  } finally {
    if (resumeTimer) clearTimeout(resumeTimer);
    if (subscription) subscription.remove();
  }
}

let isPdfOperationActive = false;

export interface SharePickupReceiptResult {
  ok: boolean;
  method: 'share' | 'preview' | 'print';
  busy?: boolean;
  notice?: string;
  error?: string;
}

/**
 * Mengekspor & membagikan PDF bukti serah terima dengan rantai pengaman berlapis:
 * 1. Tulis berkas PDF bernama rapi (`Bukti-Serah-Terima-TTP-....pdf`) via `expo-file-system`
 *    agar terhindar dari masalah path `%2540` / FD terbuka dari `PrintModule`.
 * 2. Coba `Sharing.shareAsync` (cache -> fallback document directory).
 * 3. Jika `ExpoSharing.shareAsync` ditolak di lingkungan sandbox Expo Go Android
 *    (`SharingFileProvider` / `ScopedContext`), otomatis buka PDF di penampil dokumen perangkat
 *    via `File.preview()` (`FileSystemFileProvider`) yang memiliki tombol Bagikan ke WhatsApp.
 * 4. Jika perangkat tidak memiliki penampil PDF, otomatis buka dialog sistem Simpan PDF / Cetak
 *    via `Print.printAsync({ html })`.
 */
export async function sharePickupReceiptPdf(
  reservation: ReservationDetailPayload,
  pickup: ReservationPickupRecord
): Promise<SharePickupReceiptResult> {
  if (isPdfOperationActive) {
    return {
      ok: false,
      method: 'share',
      busy: true,
      error: 'Proses pembuatan PDF sedang berjalan, mohon tunggu sebentar.',
    };
  }

  isPdfOperationActive = true;
  const [photoDataUri, signatureDataUri] = await Promise.all([
    fetchMediaAsDataUri(pickup.photo_url),
    fetchMediaAsDataUri(pickup.signature_url),
  ]);
  const html = buildPickupReceiptHtml(reservation, pickup, {
    photoDataUri,
    signatureDataUri,
  });
  const platformOs = getPlatformOS();
  const fileName = buildSafeReceiptPdfFilename(reservation.reservation_code, pickup.id);

  try {
    const Print = await import('expo-print');

    if (platformOs === 'web') {
      await Print.printAsync({ html });
      return { ok: true, method: 'print' };
    }

    const printed = await Print.printToFileAsync({
      html,
      base64: true,
    });

    let stagedCacheFile: any = null;
    let stagedDocFile: any = null;

    try {
      const { File, Paths } = await import('expo-file-system');
      if (printed.base64) {
        const cacheCandidate = new File(Paths.cache, fileName);
        cacheCandidate.create({ overwrite: true, intermediates: true });
        await cacheCandidate.write(printed.base64, { encoding: 'base64' });
        if (cacheCandidate.exists) {
          stagedCacheFile = cacheCandidate;
        }
      }
    } catch (fsStageErr) {
      console.warn('[PDF Share] Gagal menyiapkan berkas di Paths.cache:', fsStageErr);
    }

    const shareOptions = {
      mimeType: 'application/pdf',
      UTI: 'com.adobe.pdf',
      dialogTitle: `Bagikan Bukti Serah Terima ${reservation.reservation_code}`,
    };

    // Tier 1: ExpoSharing.shareAsync (coba dari Paths.cache, lalu Paths.document bila ditolak root provider)
    try {
      const Sharing = await import('expo-sharing');
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        const primaryUri = stagedCacheFile?.uri || printed.uri;
        try {
          await awaitShareWithResumeUnlock(Sharing.shareAsync(primaryUri, shareOptions));
          return { ok: true, method: 'share' };
        } catch (firstShareErr: any) {
          const msg = String(firstShareErr?.message || '');
          console.warn('[PDF Share] Percobaan pertama ExpoSharing.shareAsync ditolak:', msg);

          const isAlreadyInProgress = /another share request/i.test(msg);
          if (!isAlreadyInProgress && printed.base64) {
            try {
              const { File, Paths } = await import('expo-file-system');
              const docCandidate = new File(Paths.document, fileName);
              docCandidate.create({ overwrite: true, intermediates: true });
              await docCandidate.write(printed.base64, { encoding: 'base64' });
              if (docCandidate.exists) {
                stagedDocFile = docCandidate;
                await awaitShareWithResumeUnlock(
                  Sharing.shareAsync(docCandidate.uri, shareOptions)
                );
                return { ok: true, method: 'share' };
              }
            } catch (secondShareErr: any) {
              console.warn(
                '[PDF Share] Percobaan kedua ExpoSharing.shareAsync (Paths.document) ditolak:',
                secondShareErr?.message || secondShareErr
              );
            }
          }
        }
      }
    } catch (sharingImportErr) {
      console.warn('[PDF Share] Modul expo-sharing tidak tersedia:', sharingImportErr);
    }

    // Tier 2: Buka PDF bernama rapi lewat FileSystemFileProvider (`File.preview`) di Android/iOS
    const previewCandidate = stagedCacheFile || stagedDocFile;
    if (previewCandidate) {
      try {
        const canPreview = await previewCandidate.canPreview({ mimeType: 'application/pdf' });
        if (canPreview) {
          await previewCandidate.preview({
            title: fileName,
            mimeType: 'application/pdf',
          });
          return {
            ok: true,
            method: 'preview',
            notice:
              'PDF Bukti Serah Terima dibuka. Ketuk ikon Bagikan di pojok penampil PDF untuk meneruskan berkas ke WhatsApp.',
          };
        }
      } catch (previewErr) {
        console.warn('[PDF Share] Fallback File.preview gagal, beralih ke Print.printAsync:', previewErr);
      }
    }

    // Tier 3: Dialog sistem Cetak / Simpan sebagai PDF bawaan OS (tanpa ketergantungan FileProvider)
    await Print.printAsync({ html });
    return {
      ok: true,
      method: 'print',
      notice:
        'Dialog Simpan PDF / Cetak dibuka. Pilih "Simpan sebagai PDF" lalu bagikan ke WhatsApp.',
    };
  } catch (err: any) {
    return {
      ok: false,
      method: platformOs === 'web' ? 'print' : 'share',
      error: err?.message || 'Gagal membuat atau membagikan PDF bukti serah terima.',
    };
  } finally {
    isPdfOperationActive = false;
  }
}

/**
 * Mengirimkan ringkasan teks bukti serah terima langsung ke WhatsApp pelanggan
 * (atau membuka system share teks bila nomor telepon pelanggan belum tercatat).
 */
export async function sharePickupReceiptTextWa(
  reservation: ReservationDetailPayload,
  pickup: ReservationPickupRecord
): Promise<boolean> {
  const message = buildPickupReceiptWhatsappText(reservation, pickup);

  if (reservation.customer_phone) {
    const opened = await openWhatsApp(reservation.customer_phone, message);
    if (opened) return true;
  }

  const rn = getRNRuntime();
  if (rn?.Share?.share) {
    try {
      await rn.Share.share({
        title: `Bukti Serah Terima ${reservation.reservation_code}`,
        message,
      });
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

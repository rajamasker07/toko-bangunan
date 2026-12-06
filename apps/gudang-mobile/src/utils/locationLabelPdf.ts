import { escapeHtml } from './pickupReceiptPdf';
import type { WarehouseLocationDetail, WarehouseLocationType } from '../types';

export const LOCATION_TYPE_LABELS: Record<WarehouseLocationType, string> = {
  RACK: 'Rak',
  ZONE: 'Zona / Area',
  PALLET: 'Palet',
  DISPLAY: 'Display Depan',
  YARD: 'Area Curah / Yard',
  BIN: 'Bin / Laci',
};

export function getLocationTypeLabel(type?: string | null): string {
  const key = String(type || '').toUpperCase() as WarehouseLocationType;
  return LOCATION_TYPE_LABELS[key] || type || 'Lokasi';
}

export function buildSafeLocationPdfFilename(code: string | null | undefined): string {
  const safeCode =
    String(code || 'LOKASI')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'LOKASI';
  return `Label-Lokasi-${safeCode}.pdf`;
}

/**
 * Menghasilkan HTML stiker label lokasi rak/zona (HTML-escaped) untuk dicetak
 * atau dibagikan sebagai PDF sebelum integrasi printer thermal Bluetooth (Issue #21).
 */
export function buildLocationLabelHtml(location: WarehouseLocationDetail): string {
  const typeLabel = getLocationTypeLabel(location.location_type);
  const topVariants = (location.variants || []).slice(0, 12);
  const variantListHtml =
    topVariants.length > 0
      ? topVariants
          .map(
            (v) => `
          <tr>
            <td><strong>${escapeHtml(v.product_name)}</strong><br/><span class="muted">${escapeHtml(v.variant_name)} • ${escapeHtml(v.variant_sku)}</span></td>
            <td>${escapeHtml(v.placement_note || (v.is_primary ? 'Utama' : 'Cadangan'))}</td>
          </tr>`
          )
          .join('')
      : `<tr><td colspan="2" class="muted" style="text-align:center;">Belum ada varian tertaut pada lokasi ini.</td></tr>`;

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Label Lokasi ${escapeHtml(location.code)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
      color: #0f172a;
      margin: 0;
      padding: 20px;
      background: #ffffff;
    }
    .label-box {
      border: 3px solid #0f172a;
      border-radius: 14px;
      padding: 18px 20px;
      max-width: 520px;
      margin: 0 auto 18px auto;
    }
    .brand-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 2px solid #d97706;
      padding-bottom: 8px;
      margin-bottom: 12px;
    }
    .brand { font-size: 13px; font-weight: 900; letter-spacing: 0.4px; }
    .type-pill {
      background: #fef3c7;
      border: 1px solid #d97706;
      color: #92400e;
      font-size: 11px;
      font-weight: 800;
      padding: 3px 10px;
      border-radius: 999px;
      text-transform: uppercase;
    }
    .code-big {
      font-size: 36px;
      font-weight: 900;
      letter-spacing: 1px;
      text-align: center;
      padding: 10px 8px;
      background: #f8fafc;
      border: 2px dashed #94a3b8;
      border-radius: 10px;
      margin-bottom: 10px;
    }
    .loc-name {
      font-size: 17px;
      font-weight: 800;
      text-align: center;
      margin-bottom: 4px;
    }
    .loc-zone {
      font-size: 12px;
      color: #475569;
      text-align: center;
      margin-bottom: 10px;
    }
    .qr-payload {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      font-weight: 700;
      text-align: center;
      background: #0f172a;
      color: #ffffff;
      padding: 7px 10px;
      border-radius: 8px;
    }
    .hint {
      font-size: 10px;
      color: #64748b;
      text-align: center;
      margin-top: 6px;
    }
    table {
      width: 100%;
      max-width: 520px;
      margin: 0 auto;
      border-collapse: collapse;
      font-size: 11px;
    }
    th {
      background: #0f172a;
      color: #ffffff;
      text-align: left;
      padding: 6px 8px;
    }
    td {
      border-bottom: 1px solid #e2e8f0;
      padding: 6px 8px;
      vertical-align: top;
    }
    .muted { color: #64748b; font-size: 10px; }
  </style>
</head>
<body>
  <div class="label-box">
    <div class="brand-bar">
      <div class="brand">UD SAHABAT GUDANG</div>
      <div class="type-pill">${escapeHtml(typeLabel)}</div>
    </div>
    <div class="code-big">${escapeHtml(location.code)}</div>
    <div class="loc-name">${escapeHtml(location.name)}</div>
    <div class="loc-zone">${escapeHtml(location.zone_group || 'Area Gudang Umum')}${
      location.description ? ` • ${escapeHtml(location.description)}` : ''
    }</div>
    <div class="qr-payload">${escapeHtml(location.qr_payload)}</div>
    <div class="hint">Scan kode QR / ketik kode di atas pada menu Scan UD Sahabat Gudang</div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Daftar Varian di Lokasi Ini (${location.variant_count})</th>
        <th style="width:32%;">Penempatan</th>
      </tr>
    </thead>
    <tbody>
      ${variantListHtml}
    </tbody>
  </table>
</body>
</html>`;
}

let isSharingLocationPdf = false;

export async function shareLocationLabelPdf(location: WarehouseLocationDetail): Promise<{
  method: 'sharing' | 'preview' | 'print';
}> {
  if (isSharingLocationPdf) {
    throw new Error('Proses cetak/bagikan label masih berlangsung.');
  }
  isSharingLocationPdf = true;

  try {
    const Print = require('expo-print');
    const Sharing = require('expo-sharing');
    const html = buildLocationLabelHtml(location);
    const filename = buildSafeLocationPdfFilename(location.code);

    const printed = await Print.printToFileAsync({ html, base64: true });

    let shareUri: string = printed.uri;
    let fileInstance: any = null;

    if (printed.base64) {
      try {
        const FS = require('expo-file-system');
        const { File, Paths } = FS;
        if (File && Paths?.cache) {
          const target = new File(Paths.cache, filename);
          if (target.exists) {
            try {
              target.delete();
            } catch {}
          }
          target.create({ overwrite: true });
          target.write(printed.base64, { encoding: 'base64' });
          shareUri = target.uri;
          fileInstance = target;
        }
      } catch {
        // fallback ke printed.uri
      }
    }

    try {
      const available = await Sharing.isAvailableAsync();
      if (available) {
        await Sharing.shareAsync(shareUri, {
          mimeType: 'application/pdf',
          dialogTitle: `Label Lokasi ${location.code}`,
          UTI: 'com.adobe.pdf',
        });
        return { method: 'sharing' };
      }
    } catch {
      // Lanjut ke fallback aman Expo Go Android
    }

    if (fileInstance && typeof fileInstance.preview === 'function') {
      try {
        await fileInstance.preview();
        return { method: 'preview' };
      } catch {
        // Lanjut ke Print.printAsync
      }
    }

    await Print.printAsync({ html });
    return { method: 'print' };
  } finally {
    isSharingLocationPdf = false;
  }
}

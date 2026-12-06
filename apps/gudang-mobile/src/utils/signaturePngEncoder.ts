/**
 * Encoder PNG grayscale ringan murni TypeScript (tanpa modul native / WebView).
 * Dipakai untuk merasterisasi goresan tanda tangan digital langsung ke `data:image/png;base64,...`
 * di semua platform (Android Dev Build lama/baru, Expo Go, iOS, Web, dan Node test).
 */

export interface SignaturePoint {
  x: number;
  y: number;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function makePngChunk(typeAscii: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeUint32BE(chunk, 0, data.length);
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = typeAscii.charCodeAt(i) & 0xff;
  }
  chunk.set(data, 8);
  const crcVal = crc32(chunk.subarray(4, 8 + data.length));
  writeUint32BE(chunk, 8 + data.length, crcVal);
  return chunk;
}

function zlibStoreUncompressed(raw: Uint8Array): Uint8Array {
  // Zlib header (CMF=0x78, FLG=0x01) + stored blocks (max 65535 bytes each) + Adler32
  const maxBlock = 65535;
  const numBlocks = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + numBlocks * 5 + raw.length + 4);
  out[0] = 0x78;
  out[1] = 0x01;

  let inOffset = 0;
  let outOffset = 2;
  for (let b = 0; b < numBlocks; b += 1) {
    const isLast = b === numBlocks - 1;
    const len = Math.min(maxBlock, raw.length - inOffset);
    const nlen = (~len) & 0xffff;
    out[outOffset] = isLast ? 0x01 : 0x00;
    out[outOffset + 1] = len & 0xff;
    out[outOffset + 2] = (len >>> 8) & 0xff;
    out[outOffset + 3] = nlen & 0xff;
    out[outOffset + 4] = (nlen >>> 8) & 0xff;
    outOffset += 5;
    if (len > 0) {
      out.set(raw.subarray(inOffset, inOffset + len), outOffset);
      inOffset += len;
      outOffset += len;
    }
  }

  writeUint32BE(out, outOffset, adler32(raw));
  return out;
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function drawThickSegment(
  pixels: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) * 2));
  const r2 = radius * radius;
  const ceilR = Math.ceil(radius);

  for (let s = 0; s <= steps; s += 1) {
    const cx = x0 + (dx * s) / steps;
    const cy = y0 + (dy * s) / steps;
    const minX = Math.max(0, Math.floor(cx - ceilR));
    const maxX = Math.min(width - 1, Math.ceil(cx + ceilR));
    const minY = Math.max(0, Math.floor(cy - ceilR));
    const maxY = Math.min(height - 1, Math.ceil(cy + ceilR));

    for (let py = minY; py <= maxY; py += 1) {
      const distY = py - cy;
      const rowOffset = py * width;
      for (let px = minX; px <= maxX; px += 1) {
        const distX = px - cx;
        const d2 = distX * distX + distY * distY;
        if (d2 <= r2) {
          // Anti-aliased dark ink (#0f172a ~ gray 22)
          const edgeRatio = d2 / r2;
          const gray = edgeRatio > 0.65 ? Math.round(22 + (edgeRatio - 0.65) * 450) : 22;
          const idx = rowOffset + px;
          if (gray < pixels[idx]) {
            pixels[idx] = Math.max(15, Math.min(255, gray));
          }
        }
      }
    }
  }
}

/**
 * Mengubah array goresan tanda tangan menjadi PNG 8-bit grayscale berlatar putih bersih (`data:image/png;base64,...`).
 */
export function encodeStrokesToPngDataUri(
  strokes: SignaturePoint[][],
  sourceWidth: number,
  sourceHeight: number,
  targetWidth = 420
): string {
  const safeSrcW = Math.max(100, sourceWidth || 320);
  const safeSrcH = Math.max(60, sourceHeight || 220);
  const scale = targetWidth / safeSrcW;
  const outW = Math.max(120, Math.round(safeSrcW * scale));
  const outH = Math.max(80, Math.round(safeSrcH * scale));

  // Latar belakang putih (255)
  const pixels = new Uint8Array(outW * outH);
  pixels.fill(255);

  const strokeRadius = Math.max(1.4, 1.8 * scale);
  for (const stroke of strokes) {
    if (!stroke || stroke.length === 0) continue;
    if (stroke.length === 1) {
      drawThickSegment(
        pixels,
        outW,
        outH,
        stroke[0].x * scale,
        stroke[0].y * scale,
        (stroke[0].x + 0.5) * scale,
        (stroke[0].y + 0.5) * scale,
        strokeRadius
      );
      continue;
    }
    for (let i = 1; i < stroke.length; i += 1) {
      drawThickSegment(
        pixels,
        outW,
        outH,
        stroke[i - 1].x * scale,
        stroke[i - 1].y * scale,
        stroke[i].x * scale,
        stroke[i].y * scale,
        strokeRadius
      );
    }
  }

  // Susun scanline PNG (1 byte filter=0 di awal setiap baris)
  const rowStride = 1 + outW;
  const rawScanlines = new Uint8Array(rowStride * outH);
  for (let y = 0; y < outH; y += 1) {
    rawScanlines[y * rowStride] = 0; // Filter None
    rawScanlines.set(pixels.subarray(y * outW, (y + 1) * outW), y * rowStride + 1);
  }

  const ihdr = new Uint8Array(13);
  writeUint32BE(ihdr, 0, outW);
  writeUint32BE(ihdr, 4, outH);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 0; // Color type 0: Grayscale
  ihdr[10] = 0; // Compression
  ihdr[11] = 0; // Filter
  ihdr[12] = 0; // No interlace

  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', zlibStoreUncompressed(rawScanlines));
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const pngBytes = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let pos = 0;
  pngBytes.set(signature, pos);
  pos += signature.length;
  pngBytes.set(ihdrChunk, pos);
  pos += ihdrChunk.length;
  pngBytes.set(idatChunk, pos);
  pos += idatChunk.length;
  pngBytes.set(iendChunk, pos);

  return `data:image/png;base64,${uint8ToBase64(pngBytes)}`;
}

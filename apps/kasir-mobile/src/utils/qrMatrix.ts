/**
 * Generator QR Code murni TypeScript (offline, tanpa dependensi eksternal).
 * Mendukung Byte Mode dengan Error Correction Level M (Versi 1..6, hingga 106 byte).
 * Output digunakan untuk:
 * - Render SVG di UI modal pratinjau & dokumen fallback PDF (`expo-print`)
 * - Render Raster Bit-Image ESC/POS (`GS v 0`) agar kompatibel dengan semua printer thermal 58mm/80mm
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function polyMul(p: number[], q: number[]): number[] {
  const res = new Array<number>(p.length + q.length - 1).fill(0);
  for (let j = 0; j < q.length; j += 1) {
    for (let i = 0; i < p.length; i += 1) {
      res[i + j] ^= gfMul(p[i], q[j]);
    }
  }
  return res;
}

function getGeneratorPoly(ecLength: number): number[] {
  let poly = [1];
  for (let i = 0; i < ecLength; i += 1) {
    poly = polyMul(poly, [1, GF_EXP[i]]);
  }
  return poly;
}

function computeEcBytes(data: number[], ecLength: number): number[] {
  const gen = getGeneratorPoly(ecLength);
  const buffer = [...data, ...new Array<number>(ecLength).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const factor = buffer[i];
    if (factor !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        buffer[i + j] ^= gfMul(gen[j], factor);
      }
    }
  }
  return buffer.slice(data.length);
}

interface QrVersionSpec {
  version: number;
  size: number;
  maxBytes: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number[]; // jumlah data codewords per blok
  alignment: number[];
}

// Spesifikasi EC Level M untuk Versi 1..6
const QR_SPECS_M: QrVersionSpec[] = [
  { version: 1, size: 21, maxBytes: 14, dataCodewords: 16, ecPerBlock: 10, blocks: [16], alignment: [] },
  { version: 2, size: 25, maxBytes: 26, dataCodewords: 28, ecPerBlock: 16, blocks: [28], alignment: [6, 18] },
  { version: 3, size: 29, maxBytes: 42, dataCodewords: 44, ecPerBlock: 26, blocks: [44], alignment: [6, 22] },
  { version: 4, size: 33, maxBytes: 62, dataCodewords: 64, ecPerBlock: 18, blocks: [32, 32], alignment: [6, 26] },
  { version: 5, size: 37, maxBytes: 84, dataCodewords: 86, ecPerBlock: 24, blocks: [43, 43], alignment: [6, 30] },
  {
    version: 6,
    size: 41,
    maxBytes: 106,
    dataCodewords: 108,
    ecPerBlock: 16,
    blocks: [27, 27, 27, 27],
    alignment: [6, 34],
  },
];

// Format info precomputed untuk EC Level M (00) + mask 0..7 dengan BCH & XOR 0x5412
const FORMAT_INFO_M = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

function utf8ToBytes(text: string): number[] {
  if (typeof TextEncoder !== 'undefined') {
    return Array.from(new TextEncoder().encode(text));
  }
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return bytes;
}

function encodeDataCodewords(payloadBytes: number[], spec: QrVersionSpec): number[] {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >> i) & 1);
    }
  };

  // Mode Byte = 0100
  pushBits(0b0100, 4);
  // Panjang karakter (8-bit untuk versi 1..9)
  pushBits(payloadBytes.length, 8);
  for (const b of payloadBytes) {
    pushBits(b, 8);
  }

  const maxBits = spec.dataCodewords * 8;
  const terminatorLen = Math.min(4, maxBits - bits.length);
  pushBits(0, terminatorLen);

  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | bits[i + j];
    }
    codewords.push(byte);
  }

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (codewords.length < spec.dataCodewords) {
    codewords.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }

  // Bagi ke blok + EC interleaving
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;
  for (const blockLen of spec.blocks) {
    const slice = codewords.slice(offset, offset + blockLen);
    offset += blockLen;
    dataBlocks.push(slice);
    ecBlocks.push(computeEcBytes(slice, spec.ecPerBlock));
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) interleaved.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) {
      if (i < ec.length) interleaved.push(ec[i]);
    }
  }
  return interleaved;
}

function buildMatrixSkeleton(spec: QrVersionSpec): {
  modules: (boolean | null)[][];
  reserved: boolean[][];
} {
  const n = spec.size;
  const modules: (boolean | null)[][] = Array.from({ length: n }, () =>
    new Array<boolean | null>(n).fill(null)
  );
  const reserved: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));

  const setModule = (r: number, c: number, dark: boolean, isReserved = true) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    modules[r][c] = dark;
    if (isReserved) reserved[r][c] = true;
  };

  const placeFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = topR + dr;
        const c = leftC + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const isBorder = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        const isOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setModule(r, c, !isBorder && (isOuter || isInner));
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, n - 7);
  placeFinder(n - 7, 0);

  // Alignment patterns
  const centers = spec.alignment;
  for (const r of centers) {
    for (const c of centers) {
      if (reserved[r][c]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setModule(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i += 1) {
    if (!reserved[6][i]) setModule(6, i, i % 2 === 0);
    if (!reserved[i][6]) setModule(i, 6, i % 2 === 0);
  }

  // Dark module
  setModule(n - 8, 8, true);

  // Reserve format info cells
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][n - 1 - i] = true;
    if (i < 7) reserved[n - 1 - i][8] = true;
  }

  return { modules, reserved };
}

function applyMaskAndFormat(
  baseModules: (boolean | null)[][],
  reserved: boolean[][],
  codewords: number[],
  maskId: number
): boolean[][] {
  const n = baseModules.length;
  const matrix: boolean[][] = baseModules.map((row) => row.map((cell) => Boolean(cell)));

  const maskFn = (r: number, c: number): boolean => {
    switch (maskId) {
      case 0:
        return (r + c) % 2 === 0;
      case 1:
        return r % 2 === 0;
      case 2:
        return c % 3 === 0;
      case 3:
        return (r + c) % 3 === 0;
      case 4:
        return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5:
        return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7:
      default:
        return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  };

  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let dirUp = true;

  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let i = 0; i < n; i += 1) {
      const r = dirUp ? n - 1 - i : i;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          const byte = codewords[bitIdx >> 3];
          dark = ((byte >> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx += 1;
        }
        matrix[r][c] = maskFn(r, c) ? !dark : dark;
      }
    }
    dirUp = !dirUp;
  }

  // Format info
  const fmt = FORMAT_INFO_M[maskId];
  for (let i = 0; i < 15; i += 1) {
    const bit = ((fmt >> i) & 1) === 1;
    if (i < 6) matrix[i][8] = bit;
    else if (i < 8) matrix[i + 1][8] = bit;
    else matrix[n - 15 + i][8] = bit;

    if (i < 8) matrix[8][n - 1 - i] = bit;
    else if (i < 9) matrix[8][7] = bit;
    else matrix[8][14 - i] = bit;
  }

  return matrix;
}

function scorePenalty(matrix: boolean[][]): number {
  const n = matrix.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive modules in row/col
  for (let r = 0; r < n; r += 1) {
    let runRow = 1;
    let runCol = 1;
    for (let c = 1; c < n; c += 1) {
      if (matrix[r][c] === matrix[r][c - 1]) {
        runRow += 1;
      } else {
        if (runRow >= 5) penalty += 3 + (runRow - 5);
        runRow = 1;
      }
      if (matrix[c][r] === matrix[c - 1][r]) {
        runCol += 1;
      } else {
        if (runCol >= 5) penalty += 3 + (runCol - 5);
        runCol = 1;
      }
    }
    if (runRow >= 5) penalty += 3 + (runRow - 5);
    if (runCol >= 5) penalty += 3 + (runCol - 5);
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = matrix[r][c];
      if (v === matrix[r][c + 1] && v === matrix[r + 1][c] && v === matrix[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark ratio
  let darkCount = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (matrix[r][c]) darkCount += 1;
    }
  }
  const pct = (darkCount * 100) / (n * n);
  const prev5 = Math.floor(pct / 5) * 5;
  const next5 = prev5 + 5;
  penalty += Math.min(Math.abs(prev5 - 50), Math.abs(next5 - 50)) * 2;

  return penalty;
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = utf8ToBytes(text.trim() || 'UD-SAHABAT');
  const spec = QR_SPECS_M.find((s) => bytes.length <= s.maxBytes) || QR_SPECS_M[QR_SPECS_M.length - 1];
  const clampedBytes = bytes.slice(0, spec.maxBytes);
  const codewords = encodeDataCodewords(clampedBytes, spec);
  const { modules, reserved } = buildMatrixSkeleton(spec);

  let bestMatrix = applyMaskAndFormat(modules, reserved, codewords, 0);
  let bestPenalty = scorePenalty(bestMatrix);

  for (let mask = 1; mask < 8; mask += 1) {
    const candidate = applyMaskAndFormat(modules, reserved, codewords, mask);
    const p = scorePenalty(candidate);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMatrix = candidate;
    }
  }

  return bestMatrix;
}

export function qrMatrixToSvgPath(
  matrix: boolean[][],
  moduleSize = 4,
  quietZone = 2
): { path: string; viewBoxSize: number } {
  const n = matrix.length;
  const total = (n + quietZone * 2) * moduleSize;
  const parts: string[] = [];

  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (!matrix[r][c]) continue;
      const x = (c + quietZone) * moduleSize;
      const y = (r + quietZone) * moduleSize;
      parts.push(`M${x},${y}h${moduleSize}v${moduleSize}h-${moduleSize}z`);
    }
  }

  return {
    path: parts.join(''),
    viewBoxSize: total,
  };
}

export function qrPayloadToSvgMarkup(payload: string, pxSize = 140): string {
  const matrix = generateQrMatrix(payload);
  const { path, viewBoxSize } = qrMatrixToSvgPath(matrix, 4, 2);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pxSize}" height="${pxSize}" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" shape-rendering="crispEdges"><rect width="${viewBoxSize}" height="${viewBoxSize}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`;
}

/**
 * Mengonversi matriks QR menjadi perintah ESC/POS Raster Bit-Image (`GS v 0`).
 * Sangat andal untuk semua mini thermal printer 58mm/80mm murah yang tidak mendukung `GS ( k`.
 */
export function qrMatrixToEscPosRaster(matrix: boolean[][], scale = 6): Uint8Array {
  const n = matrix.length;
  const quiet = 2;
  const totalModules = n + quiet * 2;
  const pixelSize = totalModules * scale;
  const widthBytes = Math.ceil(pixelSize / 8);

  // Header GS v 0 m xL xH yL yH
  const header = [
    0x1d,
    0x76,
    0x30,
    0x00,
    widthBytes & 0xff,
    (widthBytes >> 8) & 0xff,
    pixelSize & 0xff,
    (pixelSize >> 8) & 0xff,
  ];

  const raster = new Uint8Array(header.length + widthBytes * pixelSize);
  raster.set(header, 0);

  let outIdx = header.length;
  for (let py = 0; py < pixelSize; py += 1) {
    const modR = Math.floor(py / scale) - quiet;
    const rowDark = modR >= 0 && modR < n;
    for (let bx = 0; bx < widthBytes; bx += 1) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit += 1) {
        const px = bx * 8 + bit;
        if (px >= pixelSize) continue;
        const modC = Math.floor(px / scale) - quiet;
        if (rowDark && modC >= 0 && modC < n && matrix[modR][modC]) {
          byte |= 0x80 >> bit;
        }
      }
      raster[outIdx] = byte;
      outIdx += 1;
    }
  }

  return raster;
}

/**
 * Perintah QR Native ESC/POS (`GS ( k`) untuk printer modern yang mendukung QR hardware.
 */
export function qrPayloadToEscPosNative(payload: string, moduleSize = 6): Uint8Array {
  const data = utf8ToBytes(payload);
  const storeLen = data.length + 3;
  const pL = storeLen & 0xff;
  const pH = (storeLen >> 8) & 0xff;

  const bytes: number[] = [
    // Select QR model 2
    0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00,
    // Set module size (1..16)
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, Math.max(3, Math.min(10, moduleSize)),
    // Set error correction level M (49)
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31,
    // Store data
    0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30,
    ...data,
    // Print QR
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30,
  ];

  return new Uint8Array(bytes);
}

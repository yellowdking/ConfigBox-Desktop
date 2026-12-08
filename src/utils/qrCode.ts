// Zero-dependency ISO/IEC 18004 QR matrix builder (Versions 1-13, ECC Level M, <= 331 bytes).

interface QrVersionSpec {
  ver: number;
  size: number;
  numBlocksG1: number;
  dataCwG1: number;
  numBlocksG2: number;
  dataCwG2: number;
  ecCwPerBlock: number;
  align: number[];
}

const ALIGNMENT_CENTERS: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
};

const QR_VERSIONS_M: QrVersionSpec[] = [
  { ver: 1, size: 21, numBlocksG1: 1, dataCwG1: 16, numBlocksG2: 0, dataCwG2: 0, ecCwPerBlock: 10, align: ALIGNMENT_CENTERS[1] },
  { ver: 2, size: 25, numBlocksG1: 1, dataCwG1: 28, numBlocksG2: 0, dataCwG2: 0, ecCwPerBlock: 16, align: ALIGNMENT_CENTERS[2] },
  { ver: 3, size: 29, numBlocksG1: 1, dataCwG1: 44, numBlocksG2: 0, dataCwG2: 0, ecCwPerBlock: 26, align: ALIGNMENT_CENTERS[3] },
  { ver: 4, size: 33, numBlocksG1: 2, dataCwG1: 32, numBlocksG2: 0, dataCwG2: 0, ecCwPerBlock: 18, align: ALIGNMENT_CENTERS[4] },
  { ver: 5, size: 37, numBlocksG1: 2, dataCwG1: 43, numBlocksG2: 0, dataCwG2: 0, ecCwPerBlock: 24, align: ALIGNMENT_CENTERS[5] },
  { ver: 6, size: 41, numBlocksG1: 4, dataCwG1: 27, numBlocksG2: 0, dataCwG2: 0, ecCwPerBlock: 16, align: ALIGNMENT_CENTERS[6] },
  { ver: 7, size: 45, numBlocksG1: 4, dataCwG1: 31, numBlocksG2: 0, dataCwG2: 0, ecCwPerBlock: 18, align: ALIGNMENT_CENTERS[7] },
  { ver: 8, size: 49, numBlocksG1: 2, dataCwG1: 38, numBlocksG2: 2, dataCwG2: 39, ecCwPerBlock: 22, align: ALIGNMENT_CENTERS[8] },
  { ver: 9, size: 53, numBlocksG1: 3, dataCwG1: 36, numBlocksG2: 2, dataCwG2: 37, ecCwPerBlock: 22, align: ALIGNMENT_CENTERS[9] },
  { ver: 10, size: 57, numBlocksG1: 4, dataCwG1: 43, numBlocksG2: 1, dataCwG2: 44, ecCwPerBlock: 26, align: ALIGNMENT_CENTERS[10] },
  { ver: 11, size: 61, numBlocksG1: 1, dataCwG1: 50, numBlocksG2: 4, dataCwG2: 51, ecCwPerBlock: 30, align: ALIGNMENT_CENTERS[11] },
  { ver: 12, size: 65, numBlocksG1: 6, dataCwG1: 36, numBlocksG2: 2, dataCwG2: 37, ecCwPerBlock: 22, align: ALIGNMENT_CENTERS[12] },
  { ver: 13, size: 69, numBlocksG1: 8, dataCwG1: 37, numBlocksG2: 1, dataCwG2: 38, ecCwPerBlock: 22, align: ALIGNMENT_CENTERS[13] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function qrDataCapacityCw(spec: QrVersionSpec): number {
  return spec.numBlocksG1 * spec.dataCwG1 + spec.numBlocksG2 * spec.dataCwG2;
}

function qrCharCountBits(ver: number): number {
  return ver >= 10 ? 16 : 8;
}

function qrMaxByteCapacity(spec: QrVersionSpec): number {
  const totalBits = qrDataCapacityCw(spec) * 8;
  const headerBits = 4 + qrCharCountBits(spec.ver);
  return Math.floor((totalBits - headerBits) / 8);
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  let gen = new Uint8Array([1]);
  for (let i = 0; i < ecLen; i++) {
    const next = new Uint8Array(gen.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], factor);
    }
    gen = next;
  }
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const f = data[i] ^ rem[0];
    for (let j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], f);
    rem[ecLen - 1] = gfMul(gen[ecLen], f);
  }
  return rem;
}

function encodeQrCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const dataCap = qrDataCapacityCw(spec);
  const countBits = qrCharCountBits(spec.ver);
  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, countBits);
  for (const b of bytes) push(b, 8);
  const capBits = dataCap * 8;
  push(0, Math.min(4, capBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(dataCap);
  for (let i = 0; i < bits.length / 8; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
    data[i] = v;
  }
  for (let i = bits.length / 8, p = 0; i < dataCap; i++, p++) {
    data[i] = p % 2 === 0 ? 0xec : 0x11;
  }

  const dBlocks: Uint8Array[] = [];
  const eBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.numBlocksG1; b++) {
    const slice = data.subarray(offset, offset + spec.dataCwG1);
    offset += spec.dataCwG1;
    dBlocks.push(slice);
    eBlocks.push(rsRemainder(slice, spec.ecCwPerBlock));
  }
  for (let b = 0; b < spec.numBlocksG2; b++) {
    const slice = data.subarray(offset, offset + spec.dataCwG2);
    offset += spec.dataCwG2;
    dBlocks.push(slice);
    eBlocks.push(rsRemainder(slice, spec.ecCwPerBlock));
  }

  const totalBlocks = spec.numBlocksG1 + spec.numBlocksG2;
  const maxDataCw = Math.max(spec.dataCwG1, spec.dataCwG2);
  const out = new Uint8Array(dataCap + totalBlocks * spec.ecCwPerBlock);
  let pos = 0;
  for (let i = 0; i < maxDataCw; i++) {
    for (let b = 0; b < totalBlocks; b++) {
      if (i < dBlocks[b].length) out[pos++] = dBlocks[b][i];
    }
  }
  for (let i = 0; i < spec.ecCwPerBlock; i++) {
    for (let b = 0; b < totalBlocks; b++) {
      out[pos++] = eBlocks[b][i];
    }
  }
  return out;
}

function formatBitsM(mask: number): number {
  let rem = mask << 10;
  for (let i = 4; i >= 0; i--) {
    if ((rem >> (i + 10)) & 1) rem ^= 0x537 << i;
  }
  return ((mask << 10) | rem) ^ 0x5412;
}

function versionInfoBits(ver: number): number {
  let rem = ver << 12;
  for (let i = 5; i >= 0; i--) {
    if ((rem >> (i + 12)) & 1) rem ^= 0x1f25 << i;
  }
  return (ver << 12) | rem;
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function placeFormat(m: number[][], size: number, mask: number) {
  const fmt = formatBitsM(mask);
  const bit = (i: number) => (fmt >> i) & 1;
  for (let i = 0; i <= 5; i++) m[8][i] = bit(14 - i);
  m[8][7] = bit(8);
  m[8][8] = bit(7);
  m[7][8] = bit(6);
  for (let i = 0; i <= 5; i++) m[5 - i][8] = bit(5 - i);
  for (let i = 0; i <= 6; i++) m[size - 1 - i][8] = bit(14 - i);
  m[size - 8][8] = 1;
  for (let i = 0; i <= 7; i++) m[8][size - 8 + i] = bit(7 - i);
}

function hasFinderLikeAt(line: number[], idx: number): boolean {
  if (
    line[idx] !== 1 ||
    line[idx + 1] !== 0 ||
    line[idx + 2] !== 1 ||
    line[idx + 3] !== 1 ||
    line[idx + 4] !== 1 ||
    line[idx + 5] !== 0 ||
    line[idx + 6] !== 1
  ) {
    return false;
  }
  const leftClear =
    idx >= 4 &&
    line[idx - 1] === 0 &&
    line[idx - 2] === 0 &&
    line[idx - 3] === 0 &&
    line[idx - 4] === 0;
  const rightClear =
    idx + 10 < line.length &&
    line[idx + 7] === 0 &&
    line[idx + 8] === 0 &&
    line[idx + 9] === 0 &&
    line[idx + 10] === 0;
  return leftClear || rightClear;
}

function penaltyScore(m: number[][], size: number): number {
  let score = 0;
  let dark = 0;
  for (let r = 0; r < size; r++) {
    const row = m[r];
    let run = 1;
    for (let c = 0; c < size; c++) {
      if (row[c]) dark++;
      if (c > 0 && row[c] === row[c - 1]) {
        if (++run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
      if (r < size - 1 && c < size - 1) {
        const v = row[c];
        if (v === row[c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
      }
      if (c + 6 < size && hasFinderLikeAt(row, c)) score += 40;
    }
  }
  const colBuf = new Array<number>(size);
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) colBuf[r] = m[r][c];
    let run = 1;
    for (let r = 0; r < size; r++) {
      if (r > 0) {
        if (colBuf[r] === colBuf[r - 1]) {
          if (++run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
      if (r + 6 < size && hasFinderLikeAt(colBuf, r)) score += 40;
    }
  }
  const pct = Math.abs((dark * 100) / (size * size) - 50);
  return score + Math.floor(pct / 5) * 10;
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = QR_VERSIONS_M.find((v) => bytes.length <= qrMaxByteCapacity(v));
  if (!spec) {
    throw new Error('二维码内容超出长度限制');
  }
  const { size, ver } = spec;
  const base: number[][] = Array.from({ length: size }, () => Array(size).fill(-1));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const setFunc = (r: number, c: number, v: number) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      base[r][c] = v;
      reserved[r][c] = true;
    }
  };
  const drawFinder = (tr: number, tc: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inside &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(tr + dr, tc + dc, dark ? 1 : 0);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if (
        (ar <= 8 && ac <= 8) ||
        (ar <= 8 && ac >= size - 9) ||
        (ar >= size - 9 && ac <= 8)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1 ? 1 : 0);
        }
      }
    }
  }

  for (let i = 8; i < size - 8; i++) {
    if (!reserved[6][i]) setFunc(6, i, i % 2 === 0 ? 1 : 0);
    if (!reserved[i][6]) setFunc(i, 6, i % 2 === 0 ? 1 : 0);
  }

  for (let i = 0; i <= 8; i++) {
    if (!reserved[8][i]) reserved[8][i] = true;
    if (!reserved[i][8]) reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }
  setFunc(size - 8, 8, 1);

  if (ver >= 7) {
    const vBits = versionInfoBits(ver);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >> i) & 1;
      const rem = i % 3;
      const div = Math.floor(i / 3);
      setFunc(size - 11 + rem, div, bit);
      setFunc(div, size - 11 + rem, bit);
    }
  }

  const codewords = encodeQrCodewords(bytes, spec);
  let bitIdx = 0;
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (reserved[r][c]) continue;
        const byteIdx = bitIdx >> 3;
        base[r][c] =
          byteIdx < codewords.length ? (codewords[byteIdx] >> (7 - (bitIdx & 7))) & 1 : 0;
        bitIdx++;
      }
    }
    up = !up;
  }

  let bestScore = Infinity;
  let bestGrid = base;
  for (let mk = 0; mk < 8; mk++) {
    const fn = MASKS[mk];
    const g = base.map((row, r) =>
      row.map((v, c) => (!reserved[r][c] && fn(r, c) ? v ^ 1 : v)),
    );
    placeFormat(g, size, mk);
    const sc = penaltyScore(g, size);
    if (sc < bestScore) {
      bestScore = sc;
      bestGrid = g;
    }
  }
  return bestGrid.map((row) => row.map((v) => v === 1));
}

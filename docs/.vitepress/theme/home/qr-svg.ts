/**
 * Self-contained, deterministic ISO/IEC 18004 QR Code encoder & pure-SVG renderer.
 * Supports Byte mode (UTF-8) across Versions 1–10 (ECC Level M) with full Reed-Solomon
 * error correction, all 8 mask evaluations (N1–N4 penalty rules), and crisp run-merged SVG paths.
 * Zero external dependencies, zero CDN or third-party QR API calls, SSR-safe.
 */

export type QrEccLevel = 'L' | 'M';

type VersionSpec = readonly [
  totalCodewords: number,
  eccPerBlock: number,
  group1Blocks: number,
  group2Blocks: number,
];

// ISO/IEC 18004 Table 9 — Versions 1..10 specs: [totalCodewords, eccPerBlock, group1Blocks, group2Blocks]
const VERSION_SPECS: Record<QrEccLevel, readonly VersionSpec[]> = {
  L: [
    [26, 7, 1, 0], // V1: 19 data
    [44, 10, 1, 0], // V2: 34 data
    [70, 15, 1, 0], // V3: 55 data
    [100, 20, 1, 0], // V4: 80 data
    [134, 26, 1, 0], // V5: 108 data
    [172, 18, 2, 0], // V6: 136 data
    [196, 20, 2, 0], // V7: 156 data
    [242, 24, 2, 0], // V8: 194 data
    [292, 30, 2, 0], // V9: 232 data
    [346, 18, 2, 2], // V10: 274 data
  ],
  M: [
    [26, 10, 1, 0], // V1: 16 data
    [44, 16, 1, 0], // V2: 28 data
    [70, 26, 1, 0], // V3: 44 data
    [100, 18, 2, 0], // V4: 64 data
    [134, 24, 2, 0], // V5: 86 data
    [172, 16, 4, 0], // V6: 108 data
    [196, 18, 4, 0], // V7: 124 data
    [242, 22, 2, 2], // V8: 154 data
    [292, 22, 3, 2], // V9: 182 data
    [346, 26, 4, 1], // V10: 216 data
  ],
};

// ISO/IEC 18004 Table E.1 — Alignment pattern center coordinates for Versions 1..10
const ALIGNMENT_COORDS: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

const ECC_FORMAT_BITS: Record<QrEccLevel, number> = {
  L: 0b01,
  M: 0b00,
};

// Precompute GF(256) exp & log tables (primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 = 0x11D)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function buildRsDivisor(degree: number): Uint8Array {
  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMul(result[j]!, root);
      if (j + 1 < degree) {
        result[j] ^= result[j + 1]!;
      }
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function computeRsRemainder(data: Uint8Array, divisor: Uint8Array): Uint8Array {
  const result = new Uint8Array(divisor.length);
  for (const byte of data) {
    const factor = byte ^ result[0]!;
    result.copyWithin(0, 1);
    result[result.length - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < divisor.length; i++) {
        result[i] ^= gfMul(divisor[i]!, factor);
      }
    }
  }
  return result;
}

function charCountBitsForByteMode(version: number): number {
  return version <= 9 ? 8 : 16;
}

function dataCapacityCodewords(spec: VersionSpec): number {
  const [total, eccPerBlock, g1, g2] = spec;
  return total - eccPerBlock * (g1 + g2);
}

function selectVersion(
  byteLength: number,
  ecc: QrEccLevel,
): { version: number; spec: VersionSpec } {
  const specs = VERSION_SPECS[ecc];
  for (let i = 0; i < specs.length; i++) {
    const version = i + 1;
    const spec = specs[i]!;
    const capBits = dataCapacityCodewords(spec) * 8;
    const neededBits = 4 + charCountBitsForByteMode(version) + byteLength * 8;
    if (neededBits <= capBits) {
      return { version, spec };
    }
  }
  throw new RangeError(`QR payload too long for Versions 1–10 (${byteLength} bytes)`);
}

function encodeDataCodewords(
  bytes: Uint8Array,
  version: number,
  capacityCodewords: number,
): Uint8Array {
  const capacityBits = capacityCodewords * 8;
  const bits: number[] = [];
  const pushBits = (val: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator = 0100
  pushBits(0b0100, 4);
  pushBits(bytes.length, charCountBitsForByteMode(version));
  for (const b of bytes) {
    pushBits(b, 8);
  }

  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminatorLen);

  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords = new Uint8Array(capacityCodewords);
  const dataLen = bits.length >>> 3;
  for (let i = 0; i < dataLen; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | bits[i * 8 + b]!;
    }
    codewords[i] = val;
  }

  // Pad alternating 0xEC and 0x11
  for (let i = dataLen, padIdx = 0; i < capacityCodewords; i++, padIdx++) {
    codewords[i] = padIdx % 2 === 0 ? 0xec : 0x11;
  }

  return codewords;
}

function addEccAndInterleave(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const [totalCodewords, eccPerBlock, g1Blocks, g2Blocks] = spec;
  const numBlocks = g1Blocks + g2Blocks;
  const totalData = data.length;
  const shortDataLen = Math.floor(totalData / numBlocks);
  const divisor = buildRsDivisor(eccPerBlock);

  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < numBlocks; i++) {
    const datLen = shortDataLen + (i < g1Blocks ? 0 : 1);
    const block = data.subarray(offset, offset + datLen);
    offset += datLen;
    dataBlocks.push(block);
    eccBlocks.push(computeRsRemainder(block, divisor));
  }

  const result = new Uint8Array(totalCodewords);
  let outIdx = 0;
  const maxDataLen = shortDataLen + (g2Blocks > 0 ? 1 : 0);

  for (let col = 0; col < maxDataLen; col++) {
    for (let blk = 0; blk < numBlocks; blk++) {
      const block = dataBlocks[blk]!;
      if (col < block.length) {
        result[outIdx++] = block[col]!;
      }
    }
  }
  for (let col = 0; col < eccPerBlock; col++) {
    for (let blk = 0; blk < numBlocks; blk++) {
      result[outIdx++] = eccBlocks[blk]![col]!;
    }
  }

  return result;
}

function computeFormatBits(ecc: QrEccLevel, mask: number): number {
  const data = (ECC_FORMAT_BITS[ecc] << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function applyMaskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function drawFormatModules(
  modules: Uint8Array,
  isFunc: Uint8Array,
  size: number,
  ecc: QrEccLevel,
  mask: number,
): void {
  const bits = computeFormatBits(ecc, mask);
  const setFunc = (row: number, col: number, dark: boolean): void => {
    modules[row * size + col] = dark ? 1 : 0;
    isFunc[row * size + col] = 1;
  };

  // First copy around top-left finder
  for (let i = 0; i <= 5; i++) setFunc(i, 8, ((bits >>> i) & 1) !== 0);
  setFunc(7, 8, ((bits >>> 6) & 1) !== 0);
  setFunc(8, 8, ((bits >>> 7) & 1) !== 0);
  setFunc(8, 7, ((bits >>> 8) & 1) !== 0);
  for (let i = 9; i < 15; i++) setFunc(8, 14 - i, ((bits >>> i) & 1) !== 0);

  // Second copy split across top-right and bottom-left finders
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, ((bits >>> i) & 1) !== 0);
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, ((bits >>> i) & 1) !== 0);

  // Fixed dark module
  setFunc(size - 8, 8, true);
}

function computePenaltyScore(modules: Uint8Array, size: number): number {
  let penalty = 0;

  // N1: 5+ consecutive same-color modules in rows and columns
  for (let row = 0; row < size; row++) {
    let runColor = modules[row * size]!;
    let runLen = 1;
    for (let col = 1; col < size; col++) {
      const c = modules[row * size + col]!;
      if (c === runColor) {
        runLen++;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = c;
        runLen = 1;
      }
    }
  }
  for (let col = 0; col < size; col++) {
    let runColor = modules[col]!;
    let runLen = 1;
    for (let row = 1; row < size; row++) {
      const c = modules[row * size + col]!;
      if (c === runColor) {
        runLen++;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = c;
        runLen = 1;
      }
    }
  }

  // N2: 2x2 blocks of identical color
  for (let row = 0; row < size - 1; row++) {
    for (let col = 0; col < size - 1; col++) {
      const c = modules[row * size + col]!;
      if (
        c === modules[row * size + col + 1] &&
        c === modules[(row + 1) * size + col] &&
        c === modules[(row + 1) * size + col + 1]
      ) {
        penalty += 3;
      }
    }
  }

  // N3: Finder-like 1:1:3:1:1 patterns preceded or followed by 4 light modules
  const hasFinderLike = (getCell: (idx: number) => number): number => {
    let hits = 0;
    for (let i = 0; i <= size - 11; i++) {
      const p1 =
        getCell(i) === 1 &&
        getCell(i + 1) === 0 &&
        getCell(i + 2) === 1 &&
        getCell(i + 3) === 1 &&
        getCell(i + 4) === 1 &&
        getCell(i + 5) === 0 &&
        getCell(i + 6) === 1 &&
        getCell(i + 7) === 0 &&
        getCell(i + 8) === 0 &&
        getCell(i + 9) === 0 &&
        getCell(i + 10) === 0;
      const p2 =
        getCell(i) === 0 &&
        getCell(i + 1) === 0 &&
        getCell(i + 2) === 0 &&
        getCell(i + 3) === 0 &&
        getCell(i + 4) === 1 &&
        getCell(i + 5) === 0 &&
        getCell(i + 6) === 1 &&
        getCell(i + 7) === 1 &&
        getCell(i + 8) === 1 &&
        getCell(i + 9) === 0 &&
        getCell(i + 10) === 1;
      if (p1 || p2) hits++;
    }
    return hits * 40;
  };

  for (let row = 0; row < size; row++) {
    penalty += hasFinderLike((col) => modules[row * size + col]!);
  }
  for (let col = 0; col < size; col++) {
    penalty += hasFinderLike((row) => modules[row * size + col]!);
  }

  // N4: Balance of dark modules vs 50%
  let darkCount = 0;
  const total = size * size;
  for (let i = 0; i < total; i++) {
    if (modules[i] === 1) darkCount++;
  }
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1;
  if (k > 0) penalty += k * 10;

  return penalty;
}

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly mask: number;
  readonly modules: readonly (readonly boolean[])[];
}

export function encodeQrMatrix(text: string, ecc: QrEccLevel = 'M'): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const { version, spec } = selectVersion(bytes.length, ecc);
  const dataCw = encodeDataCodewords(bytes, version, dataCapacityCodewords(spec));
  const allCodewords = addEccAndInterleave(dataCw, spec);

  const size = version * 4 + 17;
  const baseModules = new Uint8Array(size * size);
  const isFunc = new Uint8Array(size * size);

  const setFunc = (row: number, col: number, dark: boolean): void => {
    if (row < 0 || row >= size || col < 0 || col >= size) return;
    baseModules[row * size + col] = dark ? 1 : 0;
    isFunc[row * size + col] = 1;
  };

  // 1. Timing patterns
  for (let i = 0; i < size; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // 2. Three 7x7 finder patterns + 1-module white separators
  const drawFinder = (topRow: number, leftCol: number): void => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const dist = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
        const dark = dist !== 2 && dist !== 4;
        setFunc(topRow + dy, leftCol + dx, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // 3. Alignment patterns (5x5), skipping the 3 finder corners
  const alignList = ALIGNMENT_COORDS[version - 1] ?? [];
  const numAlign = alignList.length;
  for (let i = 0; i < numAlign; i++) {
    for (let j = 0; j < numAlign; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === numAlign - 1) ||
        (i === numAlign - 1 && j === 0)
      ) {
        continue;
      }
      const cy = alignList[i]!;
      const cx = alignList[j]!;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunc(cy + dy, cx + dx, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // 4. Reserve format bits with dummy mask 0 so zigzag placement skips them
  drawFormatModules(baseModules, isFunc, size, ecc, 0);

  // 5. Place interleaved data + ECC bits in 2-column upward/downward zigzag
  let bitIdx = 0;
  const totalBits = allCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      const row = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        if (isFunc[row * size + col]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((allCodewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) !== 0;
          bitIdx++;
        }
        baseModules[row * size + col] = dark ? 1 : 0;
      }
    }
  }

  // 6. Evaluate all 8 masks and pick minimum penalty score
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules = baseModules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = new Uint8Array(baseModules);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const idx = row * size + col;
        if (!isFunc[idx] && applyMaskBit(mask, row, col)) {
          candidate[idx] ^= 1;
        }
      }
    }
    drawFormatModules(candidate, isFunc, size, ecc, mask);
    const score = computePenaltyScore(candidate, size);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  const grid: boolean[][] = [];
  for (let row = 0; row < size; row++) {
    const line: boolean[] = [];
    for (let col = 0; col < size; col++) {
      line.push(bestModules[row * size + col] === 1);
    }
    grid.push(line);
  }

  return {
    version,
    size,
    mask: bestMask,
    modules: grid,
  };
}

export interface QrSvgGeometry {
  readonly version: number;
  readonly matrixSize: number;
  readonly margin: number;
  readonly viewBoxSize: number;
  readonly viewBox: string;
  readonly pathD: string;
}

export function buildQrSvgGeometry(
  text: string,
  options: { ecc?: QrEccLevel; margin?: number } = {},
): QrSvgGeometry {
  const ecc = options.ecc ?? 'M';
  const margin = options.margin ?? 4;
  const qr = encodeQrMatrix(text, ecc);
  const viewBoxSize = qr.size + margin * 2;

  // Merge horizontally contiguous dark modules into crisp integer subpaths
  const commands: string[] = [];
  for (let row = 0; row < qr.size; row++) {
    const line = qr.modules[row]!;
    let col = 0;
    while (col < qr.size) {
      if (!line[col]) {
        col++;
        continue;
      }
      let run = 1;
      while (col + run < qr.size && line[col + run]) {
        run++;
      }
      commands.push(`M${col + margin},${row + margin}h${run}v1h-${run}z`);
      col += run;
    }
  }

  return {
    version: qr.version,
    matrixSize: qr.size,
    margin,
    viewBoxSize,
    viewBox: `0 0 ${viewBoxSize} ${viewBoxSize}`,
    pathD: commands.join(''),
  };
}

export function renderQrSvg(
  text: string,
  options: {
    ecc?: QrEccLevel;
    margin?: number;
    ariaLabel?: string;
    bgFill?: string;
    fgFill?: string;
    rx?: number;
  } = {},
): string {
  const geo = buildQrSvgGeometry(text, options);
  const bgFill = options.bgFill ?? '#ffffff';
  const fgFill = options.fgFill ?? '#111827';
  const rx = options.rx ?? 2;
  const labelAttr = options.ariaLabel
    ? ` role="img" aria-label="${options.ariaLabel.replaceAll('"', '&quot;')}"`
    : ' aria-hidden="true"';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${geo.viewBox}" shape-rendering="crispEdges"${labelAttr}><rect width="${geo.viewBoxSize}" height="${geo.viewBoxSize}" rx="${rx}" fill="${bgFill}"/><path d="${geo.pathD}" fill="${fgFill}"/></svg>`;
}

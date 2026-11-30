// Hebrow — 1-click offline QR code generator.
//
// A self-contained QR encoder (ISO/IEC 18004) with zero runtime dependencies.
// Supports byte mode, error-correction levels L/M/Q/H, and versions 1–10
// (up to ~270 bytes — ample for any URL). Renders to SVG (DOM/string) and PNG
// (canvas data URL).

export type ErrorCorrectionLevel = "L" | "M" | "Q" | "H";

export interface QrResult {
  matrix: boolean[][]; // true = dark module (no quiet zone)
  size: number; // module count per side
  version: number;
  level: ErrorCorrectionLevel;
  mask: number; // applied mask pattern (0–7)
}

// ---------------------------------------------------------------------------
// Galois field GF(2^8) with primitive polynomial 0x11D
// ---------------------------------------------------------------------------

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
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

// ---------------------------------------------------------------------------
// Version tables (1–10)
// ---------------------------------------------------------------------------

interface EcInfo {
  ec: number; // error-correction codewords per block
  groups: [number, number][]; // [blockCount, dataCodewordsPerBlock]
}

type LevelTable = Record<ErrorCorrectionLevel, EcInfo>;

// Authoritative block structure from ISO/IEC 18004 (versions 1–10).
const RS_BLOCKS: Record<number, LevelTable> = {
  1: {
    L: { ec: 7, groups: [[1, 19]] },
    M: { ec: 10, groups: [[1, 16]] },
    Q: { ec: 13, groups: [[1, 13]] },
    H: { ec: 17, groups: [[1, 9]] },
  },
  2: {
    L: { ec: 10, groups: [[1, 34]] },
    M: { ec: 16, groups: [[1, 28]] },
    Q: { ec: 22, groups: [[1, 22]] },
    H: { ec: 28, groups: [[1, 16]] },
  },
  3: {
    L: { ec: 15, groups: [[1, 55]] },
    M: { ec: 26, groups: [[1, 44]] },
    Q: { ec: 18, groups: [[2, 17]] },
    H: { ec: 22, groups: [[2, 13]] },
  },
  4: {
    L: { ec: 20, groups: [[1, 80]] },
    M: { ec: 18, groups: [[2, 32]] },
    Q: { ec: 26, groups: [[2, 24]] },
    H: { ec: 16, groups: [[4, 9]] },
  },
  5: {
    L: { ec: 26, groups: [[1, 108]] },
    M: { ec: 24, groups: [[2, 43]] },
    Q: { ec: 18, groups: [[2, 15], [2, 16]] },
    H: { ec: 22, groups: [[2, 11], [2, 12]] },
  },
  6: {
    L: { ec: 18, groups: [[2, 68]] },
    M: { ec: 16, groups: [[4, 27]] },
    Q: { ec: 24, groups: [[4, 19]] },
    H: { ec: 28, groups: [[4, 15]] },
  },
  7: {
    L: { ec: 20, groups: [[2, 78]] },
    M: { ec: 18, groups: [[4, 31]] },
    Q: { ec: 18, groups: [[2, 14], [4, 15]] },
    H: { ec: 26, groups: [[4, 13], [1, 14]] },
  },
  8: {
    L: { ec: 24, groups: [[2, 97]] },
    M: { ec: 22, groups: [[2, 38], [2, 39]] },
    Q: { ec: 22, groups: [[4, 18], [2, 19]] },
    H: { ec: 26, groups: [[4, 14], [2, 15]] },
  },
  9: {
    L: { ec: 30, groups: [[2, 116]] },
    M: { ec: 22, groups: [[3, 36], [2, 37]] },
    Q: { ec: 20, groups: [[4, 16], [4, 17]] },
    H: { ec: 24, groups: [[4, 12], [4, 13]] },
  },
  10: {
    L: { ec: 18, groups: [[2, 68], [2, 69]] },
    M: { ec: 26, groups: [[4, 43], [1, 44]] },
    Q: { ec: 24, groups: [[6, 19], [2, 20]] },
    H: { ec: 28, groups: [[6, 15], [2, 16]] },
  },
};

const ALIGNMENT_POSITIONS: Record<number, number[]> = {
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
};

const EC_BITS: Record<ErrorCorrectionLevel, number> = { L: 1, M: 0, Q: 3, H: 2 };

// ---------------------------------------------------------------------------
// Reed-Solomon error correction
// ---------------------------------------------------------------------------

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      // Multiply the polynomial by (x + α^i).
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, generator: Uint8Array): number[] {
  const res = new Uint8Array(data.length + generator.length - 1);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 1; j < generator.length; j++) {
        res[i + j] ^= gfMul(generator[j], coef);
      }
    }
  }
  return Array.from(res.slice(data.length));
}

// ---------------------------------------------------------------------------
// Data encoding
// ---------------------------------------------------------------------------

function totalDataCodewords(info: EcInfo): number {
  return info.groups.reduce((sum, [count, data]) => sum + count * data, 0);
}

function buildDataCodewords(bytes: Uint8Array, version: number, info: EcInfo): number[] {
  const ccBits = version <= 9 ? 8 : 16;
  const capacityBits = totalDataCodewords(info) * 8;

  // Throw when the payload cannot fit this version/level, so the caller's
  // auto-selection loop advances to a larger version (or fails cleanly).
  const neededBits = 4 + ccBits + bytes.length * 8;
  if (neededBits > capacityBits) {
    throw new Error("QR: content does not fit this version");
  }

  const bits: number[] = [];
  // Byte mode indicator: 0100
  bits.push(0, 1, 0, 0);
  // Character count indicator
  for (let i = ccBits - 1; i >= 0; i--) bits.push((bytes.length >> i) & 1);
  // Data
  for (const b of bytes) {
    for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
  }
  // Terminator
  const term = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);
  // Pad bytes 0xEC, 0x11 alternating
  const pads = [0xec, 0x11];
  let pi = 0;
  while (bits.length < capacityBits) {
    const p = pads[pi % 2];
    for (let i = 7; i >= 0; i--) bits.push((p >> i) & 1);
    pi++;
  }

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    codewords.push(v);
  }
  return codewords;
}

function interleave(data: number[], info: EcInfo): number[] {
  const blocks: number[][] = [];
  let offset = 0;
  for (const [count, dataCount] of info.groups) {
    for (let i = 0; i < count; i++) {
      blocks.push(data.slice(offset, offset + dataCount));
      offset += dataCount;
    }
  }

  const generator = rsGenerator(info.ec);
  const ecBlocks = blocks.map((b) => rsRemainder(Uint8Array.from(b), generator));

  const result: number[] = [];
  const maxData = Math.max(...blocks.map((b) => b.length));
  for (let i = 0; i < maxData; i++) {
    for (const b of blocks) if (i < b.length) result.push(b[i]);
  }
  for (let i = 0; i < info.ec; i++) {
    for (const e of ecBlocks) result.push(e[i]);
  }
  return result;
}

function codewordsToBits(codewords: number[]): number[] {
  const bits: number[] = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bits.push((cw >> i) & 1);
  }
  return bits;
}

// ---------------------------------------------------------------------------
// Matrix construction
// ---------------------------------------------------------------------------

function formatInfo(mask: number, ecBits: number): number {
  let rem = ecBits;
  rem = (rem << 3) | mask;
  const data = rem;
  rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function versionInfo(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

const MASK_FUNCS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r, _c) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

class MatrixBuilder {
  size: number;
  modules: boolean[][]; // true = dark (data modules only, before mask)
  isFunction: boolean[][];

  constructor(version: number) {
    this.size = 17 + 4 * version;
    this.modules = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.isFunction = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }

  setFunction(r: number, c: number, dark: boolean): void {
    this.modules[r][c] = dark;
    this.isFunction[r][c] = true;
  }

  drawFinder(r: number, c: number): void {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const rr = r + dr;
        const cc = c + dc;
        if (rr < 0 || rr >= this.size || cc < 0 || cc >= this.size) continue;
        const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inFinder && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        this.setFunction(rr, cc, dark);
      }
    }
  }

  drawAlignment(r: number, c: number): void {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        this.setFunction(r + dr, c + dc, dark);
      }
    }
  }

  drawTiming(): void {
    // Full row/column 6; the finder patterns drawn afterwards overwrite the ends.
    for (let i = 0; i < this.size; i++) {
      this.setFunction(6, i, i % 2 === 0);
      this.setFunction(i, 6, i % 2 === 0);
    }
  }

  build(version: number): void {
    // Timing patterns first; finder/alignment patterns overwrite the ends.
    this.drawTiming();

    // Finder + separators
    this.drawFinder(0, 0);
    this.drawFinder(this.size - 7, 0);
    this.drawFinder(0, this.size - 7);

    // Alignment patterns — skip only the three finder corners (by index).
    const positions = ALIGNMENT_POSITIONS[version];
    const n = positions.length;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) {
          continue;
        }
        this.drawAlignment(positions[i], positions[j]);
      }
    }

    // Dark module
    this.setFunction(this.size - 8, 8, true);

    // Reserve format info cells (values set after mask selection)
    for (let i = 0; i < 8; i++) {
      this.isFunction[8][i] = true;
      this.isFunction[i][8] = true;
    }
    for (let i = 0; i < 8; i++) {
      this.isFunction[8][this.size - 1 - i] = true;
      this.isFunction[this.size - 1 - i][8] = true;
    }
    this.isFunction[8][8] = true;
    this.isFunction[this.size - 8][8] = true;

    // Version info (v >= 7)
    if (version >= 7) {
      const bits = versionInfo(version);
      let idx = 0;
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 3; j++) {
          this.setFunction(i, this.size - 11 + j, ((bits >> idx) & 1) === 1);
          this.setFunction(this.size - 11 + j, i, ((bits >> idx) & 1) === 1);
          idx++;
        }
      }
    }
  }

  placeData(dataBits: number[]): void {
    let bit = 0;
    const size = this.size;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          const upward = ((right + 1) & 2) === 0;
          const r = upward ? size - 1 - vert : vert;
          if (!this.isFunction[r][c] && bit < dataBits.length) {
            this.modules[r][c] = dataBits[bit] === 1;
            bit++;
          }
        }
      }
    }
  }

  applyFormat(mask: number, ecBits: number): void {
    const bits = formatInfo(mask, ecBits);
    const size = this.size;
    const bit = (i: number) => ((bits >> i) & 1) === 1;

    // First copy — around the top-left finder (rows/cols 8, timing skipped).
    this.modules[0][8] = bit(0);
    this.modules[1][8] = bit(1);
    this.modules[2][8] = bit(2);
    this.modules[3][8] = bit(3);
    this.modules[4][8] = bit(4);
    this.modules[5][8] = bit(5);
    this.modules[7][8] = bit(6);
    this.modules[8][8] = bit(7);
    this.modules[8][7] = bit(8);
    this.modules[8][5] = bit(9);
    this.modules[8][4] = bit(10);
    this.modules[8][3] = bit(11);
    this.modules[8][2] = bit(12);
    this.modules[8][1] = bit(13);
    this.modules[8][0] = bit(14);

    // Second copy — split between the bottom-left and top-right corners.
    this.modules[8][size - 1] = bit(0);
    this.modules[8][size - 2] = bit(1);
    this.modules[8][size - 3] = bit(2);
    this.modules[8][size - 4] = bit(3);
    this.modules[8][size - 5] = bit(4);
    this.modules[8][size - 6] = bit(5);
    this.modules[8][size - 7] = bit(6);
    this.modules[8][size - 8] = bit(7);
    this.modules[size - 7][8] = bit(8);
    this.modules[size - 6][8] = bit(9);
    this.modules[size - 5][8] = bit(10);
    this.modules[size - 4][8] = bit(11);
    this.modules[size - 3][8] = bit(12);
    this.modules[size - 2][8] = bit(13);
    this.modules[size - 1][8] = bit(14);
  }
}

function penaltyScore(m: boolean[][]): number {
  const size = m.length;
  let score = 0;

  // N1: runs of same-color modules
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (m[r][c] === m[r][c - 1]) run++;
      else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    if (run >= 5) score += run - 2;
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (m[r][c] === m[r - 1][c]) run++;
      else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    if (run >= 5) score += run - 2;
  }

  // N2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
    }
  }

  // N3: finder-like pattern
  const pat = [true, false, true, true, true, false, true, false, false, false, false];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size - 10; c++) {
      let ok = true;
      for (let i = 0; i < 11; i++) if (m[r][c + i] !== pat[i]) { ok = false; break; }
      if (ok) score += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size - 10; r++) {
      let ok = true;
      for (let i = 0; i < 11; i++) if (m[r + i][c] !== pat[i]) { ok = false; break; }
      if (ok) score += 40;
    }
  }

  // N4: dark ratio
  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (m[r][c]) dark++;
  const total = size * size;
  const ratio = (dark * 100) / total;
  const prev = Math.floor(ratio / 5) * 5;
  score += Math.min(Math.abs(prev - 50) / 5, Math.abs(prev + 5 - 50) / 5) * 10;

  return score;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function generateQr(text: string, level: ErrorCorrectionLevel = "M"): QrResult {
  if (!text) throw new Error("QR: empty input");
  const bytes = new TextEncoder().encode(text);

  let chosen: { version: number; info: EcInfo; data: number[] } | null = null;
  for (let version = 1; version <= 10; version++) {
    const info = RS_BLOCKS[version][level];
    try {
      const data = buildDataCodewords(bytes, version, info);
      chosen = { version, info, data };
      break;
    } catch {
      // try next version
    }
  }
  if (!chosen) {
    throw new Error("QR: content too long for versions 1–10 at level " + level);
  }

  const { version, info, data } = chosen;
  const finalCodewords = interleave(data, info);
  const dataBits = codewordsToBits(finalCodewords);

  const builder = new MatrixBuilder(version);
  builder.build(version);
  builder.placeData(dataBits);

  // Evaluate all 8 masks and pick the lowest penalty.
  let bestMask = 0;
  let bestScore = Infinity;
  let bestMatrix = builder.modules.map((row) => row.slice());
  const ecBits = EC_BITS[level];

  for (let mask = 0; mask < 8; mask++) {
    const test = new MatrixBuilder(version);
    test.modules = builder.modules.map((row) => row.slice());
    test.isFunction = builder.isFunction.map((row) => row.slice());

    const fn = MASK_FUNCS[mask];
    for (let r = 0; r < test.size; r++) {
      for (let c = 0; c < test.size; c++) {
        if (!test.isFunction[r][c] && fn(r, c)) test.modules[r][c] = !test.modules[r][c];
      }
    }
    test.applyFormat(mask, ecBits);

    const score = penaltyScore(test.modules);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestMatrix = test.modules.map((row) => row.slice());
    }
  }

  // Apply the chosen mask to the base matrix (recompute to be exact).
  const fn = MASK_FUNCS[bestMask];
  const final = new MatrixBuilder(version);
  final.modules = builder.modules.map((row) => row.slice());
  final.isFunction = builder.isFunction.map((row) => row.slice());
  for (let r = 0; r < final.size; r++) {
    for (let c = 0; c < final.size; c++) {
      if (!final.isFunction[r][c] && fn(r, c)) final.modules[r][c] = !final.modules[r][c];
    }
  }
  final.applyFormat(bestMask, ecBits);
  bestMatrix = final.modules.map((row) => row.slice());

  return { matrix: bestMatrix, size: final.size, version, level, mask: bestMask };
}

/** Render the QR matrix to an SVG string (with quiet zone of `margin` modules). */
export function matrixToSvg(result: QrResult, moduleSize = 4, margin = 4): string {
  const { matrix, size } = result;
  const dim = (size + margin * 2) * moduleSize;
  const parts: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${dim}" height="${dim}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/>`];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c]) {
        const x = (c + margin) * moduleSize;
        const y = (r + margin) * moduleSize;
        parts.push(`<rect x="${x}" y="${y}" width="${moduleSize}" height="${moduleSize}" fill="#000000"/>`);
      }
    }
  }
  parts.push("</svg>");
  return parts.join("");
}

/** Render the QR matrix to a PNG data URL via an offscreen canvas. */
export function matrixToPngDataUrl(result: QrResult, moduleSize = 8, margin = 4): string {
  const { matrix, size } = result;
  const dim = (size + margin * 2) * moduleSize;
  const canvas = document.createElement("canvas");
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("QR: canvas unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, dim, dim);
  ctx.fillStyle = "#000000";
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c]) ctx.fillRect((c + margin) * moduleSize, (r + margin) * moduleSize, moduleSize, moduleSize);
    }
  }
  return canvas.toDataURL("image/png");
}

/** Convenience: build a QR SVG string directly from text. */
export function qrToSvg(text: string, level: ErrorCorrectionLevel = "M", moduleSize = 4, margin = 4): string {
  return matrixToSvg(generateQr(text, level), moduleSize, margin);
}

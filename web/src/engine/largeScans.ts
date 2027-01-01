/**
 * Draws scans too large for a canvas.
 *
 * PDF.js unpacks a whole scan onto a canvas of its own before it shrinks it on to the page. A
 * page scanned at 1,200 dpi is 154 million pixels, 616 MB that way. An iPad allows no canvas
 * over 67 million pixels (16.8 before iPadOS 18): it draws nothing, and says nothing. Such pages
 * were white. A black-and-white scan stored as a mask also gets a canvas as large as the whole
 * page, even if only a part of a page zoomed in far is drawn.
 *
 * So these scans never go on a canvas whole. Their pixels are averaged straight from memory,
 * where a black-and-white one takes a single bit each: only those seen, only as finely as they
 * are shown, and in bands.
 *
 * Ordinary black-and-white scans are drawn this way too, as it is several times as fast: PDF.js
 * unpacks all of the scan again each time, for a part of a zoomed page as well. They look the same.
 *
 * PDF.js offers no way in, so this steps in at three places: where it reads a decoded picture,
 * where a page's drawing commands arrive, and where a picture is put on the canvas.
 */
import { CANVAS_PIXELS } from './pagePart';

/** A black-and-white picture or mask this large is a scan: a smaller one is a drawing or a letter. */
const SCAN_PIXELS = 1_000_000;
/** The most of a scan on a canvas at once, once it is averaged. */
const BAND_PIXELS = 4_000_000;
/** The most pixels each way made into one. */
const MOST_AT_ONCE = 16;

/** How PDF.js hands over a picture's pixels (its `ImageKind`). A mask has none of these. */
const GRAY_1BPP = 1;
const RGB_24BPP = 2;

type Matrix = Pick<DOMMatrixReadOnly, 'a' | 'b' | 'c' | 'd' | 'e' | 'f'>;

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScanPixels {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
  /** 1: a bit a pixel, 1 is white. 2: RGB. 3: RGBA. None: a mask, a bit a pixel, 0 is painted. */
  kind?: number;
}

/** Stands in for a scan where PDF.js expects a picture. One pixel large, so it isn't shrunk. */
class LargeScan {
  readonly width = 1;
  readonly height = 1;
  constructor(readonly pixels: ScanPixels) {}
  close() {}
}

/**
 * For blocks of `by` × `by`: how many of them the bits looked up at once hold, and for all those
 * bits, how many are set in each block (8 bits for each, the first block lowest).
 */
interface BlockCounts {
  blocks: number;
  counts: Uint32Array;
}
const blockCounts = new Map<number, BlockCounts>();

function countsFor(by: number): BlockCounts {
  let known = blockCounts.get(by);
  if (!known) {
    // At most 16 bits at a time, and a block's count (by × by at most) fits in its 8 bits.
    const blocks = by <= 4 ? 4 : by <= 8 ? 2 : 1;
    const bits = blocks * by;
    const counts = new Uint32Array(1 << bits);
    for (let i = 1; i < counts.length; i++) {
      const last = 31 - Math.clz32(i & -i);
      counts[i] = counts[i & (i - 1)] + (1 << (8 * (blocks - 1 - Math.floor(last / by))));
    }
    known = { blocks, counts };
    blockCounts.set(by, known);
  }
  return known;
}

/** A pixel for each share of white (`of` + 1 of them, none to all), as canvas pixels in one number. */
function pixelsByWhite(of: number, mask: boolean, [r, g, b]: readonly number[]): Uint32Array {
  return Uint32Array.from({ length: of + 1 }, (_, n) => {
    const white = Math.round((255 * n) / of);
    return mask ? r | (g << 8) | (b << 16) | ((255 - white) << 24) : (white * 0x010101) | (255 << 24);
  });
}

/** averagePixels for scans with a bit a pixel, which most sheet music is. */
function averageBits(
  { data, width, kind }: ScanPixels,
  area: Area,
  by: number,
  color: readonly number[],
  out: Uint32Array,
  cols: number,
  right: number,
  bottom: number,
): void {
  const stride = (width + 7) >> 3;
  const mask = kind === undefined;

  if (by === 1) {
    // Eight pixels for each byte, just written out.
    const [black, white] = pixelsByWhite(1, mask, color);
    const eight = new Uint32Array(256 * 8);
    for (let i = 0; i < eight.length; i++) eight[i] = (i >> 3) & (128 >> (i & 7)) ? white : black;
    for (let y = area.y, row = 0; y < bottom; y++, row++) {
      const line = y * stride;
      let o = row * cols;
      let x = area.x;
      for (; x < right && x & 7; x++) out[o++] = eight[data[line + (x >> 3)] * 8 + (x & 7)];
      for (let at = line + (x >> 3); x + 8 <= right; x += 8, at++, o += 8) {
        const e = data[at] * 8;
        out[o] = eight[e];
        out[o + 1] = eight[e + 1];
        out[o + 2] = eight[e + 2];
        out[o + 3] = eight[e + 3];
        out[o + 4] = eight[e + 4];
        out[o + 5] = eight[e + 5];
        out[o + 6] = eight[e + 6];
        out[o + 7] = eight[e + 7];
      }
      for (; x < right; x++) out[o++] = eight[data[line + (x >> 3)] * 8 + (x & 7)];
    }
    return;
  }

  const { blocks, counts } = countsFor(by);
  const bits = blocks * by;
  const all = counts.length - 1;
  // Three bytes are read at once: the last ones of a line, and what is left over, one by one.
  const groups = Math.max(0, Math.floor((Math.min(right, (stride - 2) * 8) - area.x) / bits));
  const grouped = groups * blocks;
  const inGroups = new Uint32Array(groups);
  const inRest = new Uint16Array(cols - grouped);
  let pixels = pixelsByWhite(by * by, mask, color);
  for (let row = 0, top = area.y; top < bottom; row++, top += by) {
    const end = Math.min(bottom, top + by);
    if (end - top < by) pixels = pixelsByWhite(by * (end - top), mask, color);
    inGroups.fill(0);
    inRest.fill(0);
    for (let y = top; y < end; y++) {
      const line = y * stride;
      for (let i = 0, x = area.x; i < groups; i++, x += bits) {
        const at = line + (x >> 3);
        inGroups[i] += counts[(((data[at] << 16) | (data[at + 1] << 8) | data[at + 2]) >> (24 - (x & 7) - bits)) & all];
      }
      for (let x = area.x + grouped * by; x < right; x++) {
        if (data[line + (x >> 3)] & (128 >> (x & 7))) inRest[Math.floor((x - area.x) / by) - grouped]++;
      }
    }
    let o = row * cols;
    if (blocks === 1) {
      for (let i = 0; i < groups; i++) out[o++] = pixels[inGroups[i]];
    } else {
      for (let i = 0; i < groups; i++) {
        const n = inGroups[i];
        out[o++] = pixels[n & 255];
        out[o++] = pixels[(n >> 8) & 255];
        if (blocks === 2) continue;
        out[o++] = pixels[(n >> 16) & 255];
        out[o++] = pixels[n >>> 24];
      }
    }
    for (let i = 0; i < inRest.length; i++) {
      // The last block may be cut off by the scan's edge.
      const wide = Math.min(by, right - area.x - (grouped + i) * by);
      out[o++] = (wide < by ? pixelsByWhite(wide * (end - top), mask, color) : pixels)[inRest[i]];
    }
  }
}

/**
 * This area of a scan, `by` × `by` pixels averaged into one, as RGBA. `x` and `y` are whole
 * multiples of `by`; blocks over the scan's edge average what there is. `color` is a mask's.
 */
export function averagePixels(
  scan: ScanPixels,
  area: Area,
  by: number,
  color: readonly number[] = [0, 0, 0],
): Uint8ClampedArray<ArrayBuffer> {
  const { data, width, kind } = scan;
  const cols = Math.ceil(area.width / by);
  const rows = Math.ceil(area.height / by);
  const out = new Uint8ClampedArray(cols * rows * 4);
  const right = Math.min(width, area.x + area.width);
  const bits = kind === undefined || kind === GRAY_1BPP;
  const channels = kind === RGB_24BPP ? 3 : 4;
  const stride = bits ? (width + 7) >> 3 : width * channels;
  // A damaged file may end early: what is missing stays clear.
  const bottom = Math.min(scan.height, area.y + area.height, Math.floor(data.length / stride));

  if (bits) {
    averageBits(scan, area, by, color, new Uint32Array(out.buffer), cols, right, bottom);
    return out;
  }
  if (by === 1) {
    const whole = new Uint32Array(out.buffer);
    for (let y = area.y; y < bottom; y++) {
      let o = (y - area.y) * cols;
      for (let x = area.x, i = y * stride + x * channels; x < right; x++, i += channels) {
        const alpha = channels === 4 ? data[i + 3] : 255;
        whole[o++] = data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (alpha << 24);
      }
    }
    return out;
  }

  const sums = new Float64Array(cols * 4);
  for (let row = 0; row < rows; row++) {
    const top = area.y + row * by;
    const end = Math.min(bottom, top + by);
    if (end <= top) break;
    sums.fill(0);
    for (let y = top; y < end; y++) {
      let i = y * stride + area.x * channels;
      for (let x = area.x; x < right; ) {
        const o = ((x - area.x) / by) * 4;
        const stop = Math.min(right, x + by);
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (; x < stop; x++, i += channels) {
          // What is see-through counts for less in the color.
          const alpha = channels === 4 ? data[i + 3] : 255;
          r += data[i] * alpha;
          g += data[i + 1] * alpha;
          b += data[i + 2] * alpha;
          a += alpha;
        }
        sums[o] += r;
        sums[o + 1] += g;
        sums[o + 2] += b;
        sums[o + 3] += a;
      }
    }
    for (let col = 0, o = row * cols * 4; col < cols; col++, o += 4) {
      const alpha = sums[col * 4 + 3];
      if (alpha === 0) continue;
      out[o] = sums[col * 4] / alpha;
      out[o + 1] = sums[col * 4 + 1] / alpha;
      out[o + 2] = sums[col * 4 + 2] / alpha;
      out[o + 3] = alpha / (Math.min(by, right - area.x - col * by) * (end - top));
    }
  }
  return out;
}

/** How many pixels of a scan go into one, each way, drawn with this matrix. */
export function averageBy(m: Matrix): number {
  const shrink = 1 / Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d), 1e-9);
  return Math.max(1, Math.min(MOST_AT_ONCE, Math.floor(shrink + 1e-6)));
}

/** The pixels of a scan that this part of the canvas shows, in whole blocks, or null for none. */
export function pixelsSeen(m: Matrix, scan: { width: number; height: number }, part: Area, by: number): Area | null {
  const det = m.a * m.d - m.b * m.c;
  if (!det) return null;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const px of [part.x, part.x + part.width]) {
    for (const py of [part.y, part.y + part.height]) {
      xs.push((m.d * (px - m.e) - m.c * (py - m.f)) / det);
      ys.push((m.a * (py - m.f) - m.b * (px - m.e)) / det);
    }
  }
  // A few more all round, for the smoothing to work with.
  const more = 4 * by;
  const x = Math.max(0, Math.floor((Math.min(...xs) - more) / by) * by);
  const y = Math.max(0, Math.floor((Math.min(...ys) - more) / by) * by);
  const right = Math.min(scan.width, Math.ceil((Math.max(...xs) + more) / by) * by);
  const bottom = Math.min(scan.height, Math.ceil((Math.max(...ys) + more) / by) * by);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

type Context = OffscreenCanvasRenderingContext2D;
type DrawImage = (...args: unknown[]) => void;

/** A fill color as numbers, or black if it isn't a plain one. */
function rgbOf(fill: unknown): number[] {
  const hex = typeof fill === 'string' ? /^#([0-9a-f]{6})$/i.exec(fill) : null;
  if (!hex) return [0, 0, 0];
  const n = parseInt(hex[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

function drawScan(ctx: Context, drawImage: DrawImage, scan: ScanPixels, x: number, y: number, w: number, h: number): void {
  const t = ctx.getTransform();
  const [sx, sy] = [w / scan.width, h / scan.height];
  const m = { a: t.a * sx, b: t.b * sx, c: t.c * sy, d: t.d * sy, e: t.a * x + t.c * y + t.e, f: t.b * x + t.d * y + t.f };
  const by = averageBy(m);
  const color = rgbOf(ctx.fillStyle);
  // PDF.js shows the pixels of a scan enlarged beyond them as they are, with hard edges. (It can't
  // say so of a mask, and the largest scans have always been smoothed.)
  const smooth = scan.kind === undefined || scan.width * scan.height > CANVAS_PIXELS || ctx.imageSmoothingEnabled;

  const band = (part: Area): void => {
    const area = pixelsSeen(m, scan, part, by);
    if (!area) return;
    if ((area.width * area.height) / by ** 2 > BAND_PIXELS && part.height > 64) {
      const half = part.height >> 1;
      band({ ...part, height: half });
      band({ ...part, y: part.y + half, height: part.height - half });
      return;
    }
    const pixels = averagePixels(scan, area, by, color);
    const cols = Math.ceil(area.width / by);
    const piece = new OffscreenCanvas(cols, pixels.length / 4 / cols);
    piece.getContext('2d', { willReadFrequently: true })!.putImageData(new ImageData(pixels, cols), 0, 0);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(part.x, part.y, part.width, part.height);
    ctx.clip();
    ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.imageSmoothingEnabled = smooth;
    ctx.imageSmoothingQuality = 'high';
    drawImage(piece, 0, 0, area.width / by, area.height / by, area.x, area.y, area.width, area.height);
    ctx.restore();
    piece.width = 0;
    piece.height = 0;
  };
  band({ x: 0, y: 0, width: ctx.canvas.width, height: ctx.canvas.height });
}

/** Lets a canvas PDF.js draws on take the large scans of `takeLargeScans`. */
export function drawsLargeScans<T extends Context | null>(ctx: T): T {
  if (!ctx) return ctx;
  const drawImage = ctx.drawImage.bind(ctx) as DrawImage;
  ctx.drawImage = ((...args: unknown[]) => {
    if (!(args[0] instanceof LargeScan)) return drawImage(...args);
    const [x, y, w, h] = args.slice(-4) as number[];
    drawScan(ctx, drawImage, args[0].pixels, x, y, w, h);
  }) as typeof ctx.drawImage;
  return ctx;
}

/** What this needs of a PDF.js page, some of it its own business. */
interface PageInside {
  objs: Objects;
  commonObjs: Objects;
  _renderPageChunk?: (chunk: Commands, state: unknown) => void;
}
interface Objects {
  get(id: string, callback?: unknown): unknown;
}
interface Commands {
  fnArray: number[];
  argsArray: unknown[];
}
interface PdfOps {
  paintImageMaskXObject: number;
  paintImageXObject: number;
  setFillColorN: number;
}

const seen = new WeakSet<object>();
/** Scans stored as masks that are painted as pictures, by the store that holds them. */
const maskScans = new WeakMap<object, Set<string>>();

function watchObjects(objs: Objects): Set<string> {
  const known = maskScans.get(objs);
  if (known) return known;
  const masks = new Set<string>();
  maskScans.set(objs, masks);
  const get = objs.get.bind(objs);
  objs.get = (id, callback) => {
    const found = get(id, callback) as (ScanPixels & { interpolate?: boolean }) | null;
    if (!found?.data || !(found.width > 0 && found.height > 0)) return found;
    const pixels = found.width * found.height;
    const taken =
      found.kind === undefined ? masks.has(id) : pixels > (found.kind === GRAY_1BPP ? SCAN_PIXELS : CANVAS_PIXELS);
    if (!taken) return found;
    const { width, height, interpolate } = found;
    return { width, height, interpolate, bitmap: new LargeScan(found) };
  };
  return masks;
}

/** Has the large scans of a page drawn from memory. Call it before the page is drawn. */
export function takeLargeScans(page: object, ops: PdfOps): void {
  if (seen.has(page)) return;
  seen.add(page);
  const inside = page as PageInside;
  const masks = watchObjects(inside.objs);
  const sharedMasks = watchObjects(inside.commonObjs);
  const pass = inside._renderPageChunk?.bind(page);
  if (!pass) return;
  // A pattern to fill masks with isn't a color: PDF.js paints those itself.
  let patterns = false;
  inside._renderPageChunk = (chunk, state) => {
    chunk.fnArray.forEach((fn, i) => {
      if (fn === ops.setFillColorN) patterns = true;
      if (fn !== ops.paintImageMaskXObject || patterns) return;
      const [mask] = chunk.argsArray[i] as [{ data?: unknown; width: number; height: number }];
      if (typeof mask?.data !== 'string' || mask.width * mask.height < SCAN_PIXELS) return;
      (mask.data.startsWith('g_') ? sharedMasks : masks).add(mask.data);
      chunk.fnArray[i] = ops.paintImageXObject;
      chunk.argsArray[i] = [mask.data, mask.width, mask.height];
    });
    pass(chunk, state);
  };
}

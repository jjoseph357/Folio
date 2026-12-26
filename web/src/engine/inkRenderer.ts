import { safeUuid } from '../utils/uuid';
import { measuredPart } from './penPressure';
import { watchPictures } from './pictureCheck';
import {
  getTextLabelFontCss,
  type InkPoint,
  type InkStroke,
  type PageAnnotations,
  type StickerItem,
  type StrokeTool,
  type TextLabelItem,
} from '../types/score';

// Cached deterministic fine paper-tooth graphite tiles keyed by color.
// Uniform micro-grain density (no blotches) drawn as a SINGLE continuous path so
// live drawing and committed strokes look 100% identical with consistent opacity.
const graphiteTileCache = new Map<string, HTMLCanvasElement>();
let watchingTiles = false;

function getGraphiteTile(color: string): HTMLCanvasElement {
  const existing = graphiteTileCache.get(color);
  if (existing) return existing;

  const size = 48;
  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const tctx = tile.getContext('2d');
  if (tctx) {
    let seed = 0x517cc1b7;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };

    tctx.fillStyle = color;
    // Consistent smooth graphite base so the stroke is never patchy or messy
    tctx.globalAlpha = 0.52;
    tctx.fillRect(0, 0, size, size);

    // Fine, even 1px–1.5px paper-tooth micro-grain
    for (let y = 0; y < size; y += 2) {
      for (let x = 0; x < size; x += 2) {
        const n = rand();
        if (n > 0.25) {
          tctx.globalAlpha = 0.28 + n * 0.44;
          tctx.fillRect(x, y, 1.35, 1.35);
        }
      }
    }
  }

  if (!watchingTiles) {
    watchingTiles = true;
    watchPictures({ held: () => [...graphiteTileCache.values()], lost: () => graphiteTileCache.clear() });
  }
  graphiteTileCache.set(color, tile);
  return tile;
}

/** Radius in canvas pixels of the ink laid down at one point. */
export function inkRadius(tool: StrokeTool, width: number, canvasW: number, pressure: number): number {
  if (tool === 'highlighter') return Math.max(1.5, width * canvasW * 0.5);
  if (tool === 'pencil') return Math.max(0.9, width * canvasW * (0.95 + pressure * 0.45) * 0.5);
  return Math.max(0.55, Math.max(1.2, width * canvasW) * (0.38 + pressure * 1.24) * 0.5);
}

/**
 * Appends samples (x, y, r triples, canvas px) of the curve from point 1 to point 2, leaving out
 * point 1. Points 0 and 3 are the neighbours; pass point 1 again as point 0 at the start of a
 * stroke and point 2 again as point 3 at its end.
 *
 * Centripetal Catmull–Rom: the curve passes through every point the Pencil reported, so the sharp
 * turn in the middle of a 3 stays where it was drawn. Unlike uniform Catmull–Rom it never
 * overshoots or loops where the Pencil slows into a corner and the points bunch up.
 */
export function appendCurveSamples(
  out: number[],
  x0: number, y0: number,
  x1: number, y1: number,
  x2: number, y2: number,
  x3: number, y3: number,
  r1: number, r2: number,
) {
  const chord = Math.hypot(x2 - x1, y2 - y1);
  if (chord < 1.5) {
    out.push(x2, y2, r2);
    return;
  }
  const d12 = Math.sqrt(chord);
  const d01 = Math.sqrt(Math.hypot(x1 - x0, y1 - y0));
  const d23 = Math.sqrt(Math.hypot(x3 - x2, y3 - y2));
  let mx1 = x2 - x1;
  let my1 = y2 - y1;
  if (d01 > 1e-3) {
    mx1 = ((x1 - x0) / d01 - (x2 - x0) / (d01 + d12) + (x2 - x1) / d12) * d12;
    my1 = ((y1 - y0) / d01 - (y2 - y0) / (d01 + d12) + (y2 - y1) / d12) * d12;
  }
  let mx2 = x2 - x1;
  let my2 = y2 - y1;
  if (d23 > 1e-3) {
    mx2 = ((x2 - x1) / d12 - (x3 - x1) / (d12 + d23) + (x3 - x2) / d23) * d12;
    my2 = ((y2 - y1) / d12 - (y3 - y1) / (d12 + d23) + (y3 - y2) / d23) * d12;
  }
  // As many samples as the curve needs to look smooth (one per ~11° of turn): a straight piece
  // needs none, since the band between two samples is exact even as the width changes.
  const turn = Math.abs(Math.atan2(mx1 * my2 - my1 * mx2, mx1 * mx2 + my1 * my2));
  const steps = Math.min(24, Math.max(Math.ceil(turn / 0.2), Math.ceil(chord / 24), 1));
  for (let k = 1; k <= steps; k++) {
    const t = k / steps;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = 3 * t2 - 2 * t3;
    const h11 = t3 - t2;
    out.push(
      h00 * x1 + h10 * mx1 + h01 * x2 + h11 * mx2,
      h00 * y1 + h10 * my1 + h01 * y2 + h11 * my2,
      r1 + (r2 - r1) * t,
    );
  }
}

/** All samples of a stroke in canvas px. */
export function strokeSamples(
  points: InkPoint[],
  tool: StrokeTool,
  width: number,
  w: number,
  h: number,
): number[] {
  const n = points.length;
  const out: number[] = [];
  if (n === 0) return out;
  const [from, to] = measuredPart(points);
  const r = (i: number) => inkRadius(tool, width, w, points[Math.max(from, Math.min(to, i))].pressure);
  out.push(points[0].x * w, points[0].y * h, r(0));
  for (let i = 0; i < n - 1; i++) {
    const a = points[i > 0 ? i - 1 : i];
    const d = points[i + 2 < n ? i + 2 : i + 1];
    appendCurveSamples(
      out,
      a.x * w, a.y * h,
      points[i].x * w, points[i].y * h,
      points[i + 1].x * w, points[i + 1].y * h,
      d.x * w, d.y * h,
      r(i), r(i + 1),
    );
  }
  return out;
}

/**
 * Adds samples [from, to) to the current path: the band joining each sample to the one before,
 * round ends, and at each bend the sliver the two bands leave open on its outside (a disc at
 * sharp turns). Every piece winds the same way, so one fill() inks each pixel once: a translucent
 * stroke stays even where it crosses itself, and a sharp reversal can't twist the outline into a
 * pinch or a hole. The last sample gets a round end, so a stroke drawn in pieces stays sealed.
 */
export function traceRibbon(ctx: CanvasRenderingContext2D, s: number[], from: number, to: number) {
  const count = s.length / 3;
  for (let i = from; i < to; i++) {
    const x = s[i * 3];
    const y = s[i * 3 + 1];
    const r = s[i * 3 + 2];
    if (i > 0) {
      const px = s[i * 3 - 3];
      const py = s[i * 3 - 2];
      const pr = s[i * 3 - 1];
      const dx = x - px;
      const dy = y - py;
      const d = Math.hypot(dx, dy);
      if (d > 1e-3) {
        const nx = -dy / d;
        const ny = dx / d;
        ctx.moveTo(px + nx * pr, py + ny * pr);
        ctx.lineTo(px - nx * pr, py - ny * pr);
        ctx.lineTo(x - nx * r, y - ny * r);
        ctx.lineTo(x + nx * r, y + ny * r);
        ctx.closePath();
      }
    }
    if (i === 0 || i === count - 1 || i === to - 1) {
      disc(ctx, x, y, r);
      continue;
    }
    // Bend at this sample: directions in and out.
    let ax = x - s[i * 3 - 3];
    let ay = y - s[i * 3 - 2];
    let bx = s[i * 3 + 3] - x;
    let by = s[i * 3 + 4] - y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-3 || lb < 1e-3) {
      disc(ctx, x, y, r);
      continue;
    }
    ax /= la;
    ay /= la;
    bx /= lb;
    by /= lb;
    const cos = ax * bx + ay * by;
    if (cos > 0.9998) continue; // straight on: the bands already meet
    if (cos < 0.82) {
      disc(ctx, x, y, r); // sharp turn (over ~35°): a round join
      continue;
    }
    // Gentle bend: the gap is a thin wedge on the outside, which a triangle fills (off from a
    // round join by under a sixth of a pixel at the widest pen).
    const side = -ay * bx + ax * by < 0 ? 1 : -1; // +1: the gap is on the left normal's side
    const ux = x + side * -ay * r;
    const uy = y + side * ax * r;
    const vx = x + side * -by * r;
    const vy = y + side * bx * r;
    // Wind it the same way as the rest.
    if ((ux - x) * (vy - y) - (uy - y) * (vx - x) > 0) {
      ctx.moveTo(x, y);
      ctx.lineTo(ux, uy);
      ctx.lineTo(vx, vy);
    } else {
      ctx.moveTo(x, y);
      ctx.lineTo(vx, vy);
      ctx.lineTo(ux, uy);
    }
    ctx.closePath();
  }
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, Math.PI * 2);
}

/** Adds samples [from - 1, to) as one polyline (round caps and joins come from the stroke style). */
export function tracePolyline(ctx: CanvasRenderingContext2D, s: number[], from: number, to: number) {
  const start = Math.max(0, from - 1);
  ctx.moveTo(s[start * 3], s[start * 3 + 1]);
  // A lone point still needs a length for Safari to draw its round cap as a dot.
  if (to - start === 1) ctx.lineTo(s[start * 3] + 0.01, s[start * 3 + 1]);
  for (let i = start + 1; i < to; i++) ctx.lineTo(s[i * 3], s[i * 3 + 1]);
}

/** Highlighters and pressure-free strokes have one width and are drawn as a stroked line. */
export function isUniformWidth(tool: StrokeTool, s: number[]): boolean {
  if (tool === 'highlighter') return true;
  const r0 = s[2];
  for (let i = 5; i < s.length; i += 3) if (Math.abs(s[i] - r0) > 0.01) return false;
  return true;
}

export function inkPaint(
  ctx: CanvasRenderingContext2D,
  tool: StrokeTool,
  color: string,
): string | CanvasPattern {
  return tool === 'pencil' ? (ctx.createPattern(getGraphiteTile(color), 'repeat') ?? color) : color;
}

export function inkOpacity(tool: StrokeTool, opacity: number): number {
  return tool === 'highlighter' ? opacity : Math.max(0.05, Math.min(1, opacity));
}

/**
 * Safari on iPad paints a stroke() of more than 256 points in several pieces (WebKit bug 223799),
 * so translucent ink got a darker layer everywhere the pieces overlapped. Lines longer than this
 * (well under that limit) are painted solid on a canvas of their own and laid down once.
 */
const DIRECT_STROKE_MAX_POINTS = 128;

/** The spare canvas for that. Kept while small; a big one goes as soon as the painting is done. */
let inkLayer: HTMLCanvasElement | null = null;
const KEEP_INK_LAYER_PIXELS = 1_000_000;

/** Frees the spare canvas if it holds much memory. */
function releaseInkLayer() {
  if (!inkLayer || inkLayer.width * inkLayer.height <= KEEP_INK_LAYER_PIXELS) return;
  inkLayer.width = 0;
  inkLayer.height = 0;
  inkLayer = null;
}

/** A clear spare canvas of at least this size, its origin at (x, y) of the canvas painted on. */
function clearInkLayer(x: number, y: number, w: number, h: number): CanvasRenderingContext2D | null {
  inkLayer ??= document.createElement('canvas');
  const ctx = inkLayer.getContext('2d');
  if (!ctx) return null;
  if (inkLayer.width < w || inkLayer.height < h) {
    inkLayer.width = Math.max(inkLayer.width, w); // sizing it also clears it
    inkLayer.height = Math.max(inkLayer.height, h);
  } else {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
  }
  ctx.setTransform(1, 0, 0, 1, -x, -y);
  return ctx;
}

/** Adds a stroke's samples to the canvas in one go. */
function inkSamples(
  ctx: CanvasRenderingContext2D,
  tool: StrokeTool,
  s: number[],
  paint: string | CanvasPattern,
) {
  ctx.beginPath();
  if (isUniformWidth(tool, s)) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = s[2] * 2;
    ctx.strokeStyle = paint;
    tracePolyline(ctx, s, 0, s.length / 3);
    ctx.stroke();
  } else {
    ctx.fillStyle = paint;
    traceRibbon(ctx, s, 0, s.length / 3);
    ctx.fill();
  }
}

/**
 * Puts ink on `ctx` as one even layer, however often it crosses itself: solid on the spare canvas
 * first, like the ink under the pen (LiveInkStroke), then laid down once with the opacity and
 * blending set on `ctx`. False when there is no canvas to spare.
 */
function layDownOnce(
  ctx: CanvasRenderingContext2D,
  { tool, color }: InkStroke,
  pieces: number[][],
  clip: InkRect,
): boolean {
  let box: InkRect | null = null;
  for (const s of pieces) {
    const b = samplesBox(s);
    box = box
      ? {
          x0: Math.min(box.x0, b.x0),
          y0: Math.min(box.y0, b.y0),
          x1: Math.max(box.x1, b.x1),
          y1: Math.max(box.y1, b.y1),
        }
      : b;
  }
  if (!box) return true;
  const x = Math.max(clip.x0, box.x0);
  const y = Math.max(clip.y0, box.y0);
  const w = Math.min(clip.x1, box.x1) - x;
  const h = Math.min(clip.y1, box.y1) - y;
  if (w <= 0 || h <= 0) return true;
  const layer = clearInkLayer(x, y, w, h);
  if (!layer) return false;
  for (const s of pieces) inkSamples(layer, tool, s, color);
  if (tool === 'pencil') {
    // The graphite's grain is see-through itself: put into the finished shape, once.
    layer.globalCompositeOperation = 'source-in';
    layer.fillStyle = inkPaint(layer, tool, color);
    layer.fillRect(x, y, w, h);
    layer.globalCompositeOperation = 'source-over';
  }
  ctx.drawImage(layer.canvas, 0, 0, w, h, x, y, w, h);
  return true;
}

/** Whether two strokes are what erasing left of the same one. */
export function samePiece(a: InkStroke | undefined, b: InkStroke | undefined): boolean {
  return a?.partOf !== undefined && a.partOf === b?.partOf;
}

/**
 * Paints strokes in order, each as one even layer (and what erasing left of one stroke together
 * as one). With `clip`, only that box of the canvas needs its ink.
 */
export function drawStrokesOnCtx(
  ctx: CanvasRenderingContext2D,
  strokes: InkStroke[],
  w: number,
  h: number,
  clip: InkRect = { x0: 0, y0: 0, x1: Math.ceil(w), y1: Math.ceil(h) },
) {
  for (let i = 0; i < strokes.length; ) {
    const stroke = strokes[i];
    const pieces: number[][] = [];
    do {
      const { points, tool, width } = strokes[i];
      const s = strokeSamples(points, tool, width, w, h);
      if (tool === 'pen' && s.length === 3) s[2] = Math.max(0.8, s[2]);
      if (s.length > 0) pieces.push(s);
      i++;
    } while (samePiece(stroke, strokes[i]));

    ctx.save();
    ctx.globalAlpha = inkOpacity(stroke.tool, stroke.opacity);
    // Highlighter: multiply, so the notes underneath stay black.
    if (stroke.tool === 'highlighter') ctx.globalCompositeOperation = 'multiply';
    const solid = stroke.tool === 'pen' && ctx.globalAlpha === 1;
    const direct =
      solid ||
      (pieces.length === 1 &&
        (pieces[0].length / 3 <= DIRECT_STROKE_MAX_POINTS || !isUniformWidth(stroke.tool, pieces[0])));
    if (direct || !layDownOnce(ctx, stroke, pieces, clip)) {
      const paint = inkPaint(ctx, stroke.tool, stroke.color);
      for (const s of pieces) inkSamples(ctx, stroke.tool, s, paint);
    }
    ctx.restore();
  }
  releaseInkLayer();
}

/**
 * Sets the font of a stamp on a page `w` wide, the same as the stamp's button in PageCanvas, and
 * returns its size.
 */
function setStampFont(ctx: CanvasRenderingContext2D, st: StickerItem, w: number): number {
  const fontPx = Math.max(8, w * 0.032 * st.scale);
  ctx.font = `italic bold ${fontPx.toFixed(1)}px ui-serif, Georgia, Cambria, "Times New Roman", Times, serif`;
  ctx.letterSpacing = `${(fontPx * -0.025).toFixed(2)}px`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  return fontPx;
}

/** How far down from the stamp's middle its letters stand: the font's own height is centred. */
function stampBaseline(ctx: CanvasRenderingContext2D): number {
  const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = ctx.measureText('x');
  return (up - down) / 2;
}

/** How far a stamp's ink reaches from its middle, to either side and up or down. */
export function stampReach(ctx: CanvasRenderingContext2D, st: StickerItem, w: number): { x: number; y: number } {
  ctx.save();
  // Browsers can leave out what they slant or thicken themselves, so there is some to spare.
  const spare = setStampFont(ctx, st, w) * 0.1;
  const base = stampBaseline(ctx);
  const m = ctx.measureText(st.symbol);
  ctx.restore();
  const angle = (st.rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const reach = { x: 0, y: 0 };
  for (const x of [-m.actualBoundingBoxLeft - spare, m.actualBoundingBoxRight + spare]) {
    for (const y of [base - m.actualBoundingBoxAscent - spare, base + m.actualBoundingBoxDescent + spare]) {
      reach.x = Math.max(reach.x, Math.abs(x * cos - y * sin));
      reach.y = Math.max(reach.y, Math.abs(x * sin + y * cos));
    }
  }
  return reach;
}

/** Draws a stamp as large as on a page `w` wide, with its middle at (cx, cy). */
export function drawStamp(ctx: CanvasRenderingContext2D, st: StickerItem, w: number, cx: number, cy: number) {
  ctx.save();
  setStampFont(ctx, st, w);
  ctx.translate(cx, cy);
  ctx.rotate((st.rotation * Math.PI) / 180);
  ctx.fillStyle = st.color;
  ctx.fillText(st.symbol, 0, stampBaseline(ctx));
  ctx.restore();
}

export function drawStickersOnCtx(
  ctx: CanvasRenderingContext2D,
  stickers: StickerItem[],
  w: number,
  h: number,
) {
  for (const st of stickers) drawStamp(ctx, st, w, st.x * w, st.y * h);
}

interface TextLabelLayout {
  lines: string[];
  fontPx: number;
  /** Width of the outline around the letters, on each side. */
  outline: number;
  border: number;
  radius: number;
  boxW: number;
  boxH: number;
}

/** Where a line may break, as in the browser: after spaces and hyphens, and between CJK letters. */
const LINE_PIECES =
  /\s+|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|[^\s\-\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]+-*|-+/gu;

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split('\n').map((line) => line.match(LINE_PIECES) ?? []);
  // A word is never broken, so the longest one sets the least width.
  let max = maxWidth;
  for (const piece of paragraphs.flat()) max = Math.max(max, ctx.measureText(piece.trim()).width);
  const lines: string[] = [];
  for (const pieces of paragraphs) {
    let line = '';
    for (const piece of pieces) {
      if (line.trim() && ctx.measureText((line + piece).trimEnd()).width > max + 0.5) {
        lines.push(line.trimEnd());
        line = piece.trimStart();
      } else {
        line += piece;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/**
 * The size and lines of a text label on a page `w` wide, the same as the label's button in
 * PageCanvas. Leaves the label's font set on `ctx`.
 */
export function layoutTextLabel(
  ctx: CanvasRenderingContext2D,
  lb: TextLabelItem,
  w: number,
): TextLabelLayout {
  const scale = w / 640;
  const fontPx = Math.max(7, lb.fontSize * scale);
  ctx.font = `${lb.fontStyle} ${lb.fontWeight} ${fontPx.toFixed(1)}px ${getTextLabelFontCss(lb.fontFamily)}`;
  const shaped = lb.bgShape !== 'none';
  const border = shaped && lb.borderColor && lb.borderWidth > 0 ? Math.max(0.5, lb.borderWidth * scale) : 0;
  const edgeX = (shaped ? (lb.bgShape === 'pill' ? 13 : 9) : 4) * scale + border;
  const edgeY = (shaped ? 4 : 2) * scale + border;
  // On the page a label takes at most 80 %, and no more than there is to the right of its middle.
  const lines = wrapText(ctx, lb.text, Math.min(0.8, 1 - lb.x) * w - edgeX * 2);
  const boxW = Math.max(...lines.map((line) => ctx.measureText(line).width)) + edgeX * 2;
  const boxH = lines.length * fontPx * 1.2 + edgeY * 2;
  const radius =
    lb.bgShape === 'pill' ? boxH / 2 : lb.bgShape === 'rounded' ? 9 * scale : lb.bgShape === 'square' ? 2 * scale : 0;
  return {
    lines,
    fontPx,
    outline: lb.textOutlineColor ? Math.max(0.75, scale) : 0,
    border,
    radius: Math.min(radius, boxW / 2, boxH / 2),
    boxW,
    boxH,
  };
}

/** Draws a label with its middle at (cx, cy). Call right after its `layoutTextLabel`. */
export function drawTextLabel(
  ctx: CanvasRenderingContext2D,
  lb: TextLabelItem,
  layout: TextLabelLayout,
  cx: number,
  cy: number,
) {
  const { lines, fontPx, outline, border, radius, boxW, boxH } = layout;
  const box = (inset: number) => {
    const rect = [cx - boxW / 2 + inset, cy - boxH / 2 + inset, boxW - inset * 2, boxH - inset * 2] as const;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(...rect, Math.max(0, radius - inset));
    else ctx.rect(...rect);
  };
  ctx.save();
  if (lb.bgShape !== 'none' && lb.bgColor) {
    box(0);
    ctx.globalAlpha = lb.bgOpacity;
    ctx.fillStyle = lb.bgColor;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  if (border > 0 && lb.borderColor) {
    box(border / 2);
    ctx.strokeStyle = lb.borderColor;
    ctx.lineWidth = border;
    ctx.stroke();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  // The font's own height is centred in each line, as the browser does.
  const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = ctx.measureText('x');
  const lineH = fontPx * 1.2;
  const firstY = cy - ((lines.length - 1) * lineH) / 2 + (up - down) / 2;
  if (outline > 0 && lb.textOutlineColor) {
    ctx.lineJoin = 'round';
    ctx.strokeStyle = lb.textOutlineColor;
    ctx.lineWidth = outline * 2;
    lines.forEach((line, i) => ctx.strokeText(line, cx, firstY + i * lineH));
  }
  ctx.fillStyle = lb.textColor;
  lines.forEach((line, i) => ctx.fillText(line, cx, firstY + i * lineH));
  ctx.restore();
}

export function drawTextLabelsOnCtx(
  ctx: CanvasRenderingContext2D,
  labels: TextLabelItem[],
  w: number,
  h: number,
) {
  for (const lb of labels) {
    ctx.save();
    drawTextLabel(ctx, lb, layoutTextLabel(ctx, lb, w), lb.x * w, lb.y * h);
    ctx.restore();
  }
}

export function drawPageAnnotationsOnCtx(
  ctx: CanvasRenderingContext2D,
  annotations: PageAnnotations,
  pageNumber: number,
  w: number,
  h: number,
  layerFilter: 'all' | 'behind' | 'over' = 'all',
) {
  const pageStrokes = annotations.strokes.filter((s) => {
    if (s.page !== pageNumber) return false;
    const isOver = s.tool !== 'highlighter' && s.layer === 'over';
    return layerFilter === 'all' || (layerFilter === 'over') === isOver;
  });
  drawStrokesOnCtx(ctx, pageStrokes, w, h);
  if (layerFilter !== 'behind') {
    const pageStickers = annotations.stickers.filter((s) => s.page === pageNumber);
    const pageLabels = (annotations.textLabels ?? []).filter((t) => t.page === pageNumber);
    if (pageStickers.length > 0) {
      drawStickersOnCtx(ctx, pageStickers, w, h);
    }
    if (pageLabels.length > 0) {
      drawTextLabelsOnCtx(ctx, pageLabels, w, h);
    }
  }
}

interface StrokeBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

// Strokes are never changed in place (an edit makes a new object), so their bounds are kept.
const boundsCache = new WeakMap<InkStroke, StrokeBounds>();

export function strokeBounds(stroke: InkStroke): StrokeBounds {
  let b = boundsCache.get(stroke);
  if (b) return b;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of stroke.points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  b = { minX, minY, maxX, maxY };
  boundsCache.set(stroke, b);
  return b;
}

/** How far a stroke's ink reaches from its centre line at most, as a fraction of the page width. */
export function inkReach(stroke: InkStroke): number {
  if (stroke.tool === 'highlighter') return stroke.width * 0.5;
  if (stroke.tool === 'pencil') return stroke.width * 0.7;
  return Math.max(stroke.width, 0.0014) * 0.81;
}

export interface InkRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The canvas pixels the ink of these points covers, drawn as part of a stroke of that tool and width. */
function samplesRect(points: InkPoint[], tool: StrokeTool, width: number, w: number, h: number): InkRect {
  const s = strokeSamples(points, tool, width, w, h);
  if (tool === 'pen' && s.length === 3) s[2] = Math.max(0.8, s[2]);
  return samplesBox(s);
}

/** The canvas pixels the ink of these samples (x, y, r) covers. */
function samplesBox(s: number[]): InkRect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < s.length; i += 3) {
    const r = s[i + 2];
    if (s[i] - r < x0) x0 = s[i] - r;
    if (s[i + 1] - r < y0) y0 = s[i + 1] - r;
    if (s[i] + r > x1) x1 = s[i] + r;
    if (s[i + 1] + r > y1) y1 = s[i + 1] + r;
  }
  // Two pixels more for anti-aliasing
  return { x0: Math.floor(x0 - 2), y0: Math.floor(y0 - 2), x1: Math.ceil(x1 + 2), y1: Math.ceil(y1 + 2) };
}

const inkRectCache = new WeakMap<InkStroke, { w: number; h: number; rect: InkRect }>();

/** The canvas pixels a stroke's ink covers: clearing and repainting this box leaves nothing of it. */
export function strokeInkRect(stroke: InkStroke, w: number, h: number): InkRect {
  const cached = inkRectCache.get(stroke);
  if (cached && cached.w === w && cached.h === h) return cached.rect;
  const rect = samplesRect(stroke.points, stroke.tool, stroke.width, w, h);
  inkRectCache.set(stroke, { w, h, rect });
  return rect;
}

/**
 * Where erasing changed a stroke's ink: runs of points whose curve covers every changed pixel,
 * the old ink taken away and the new ends of what is left. Turned into canvas boxes when painting.
 */
export interface InkChange {
  stroke: InkStroke;
  runs: InkPoint[][];
}

export function inkChangeRects(changes: InkChange[], w: number, h: number): InkRect[] {
  const rects: InkRect[] = [];
  for (const c of changes) {
    for (const run of c.runs) {
      rects.push(
        run === c.stroke.points
          ? strokeInkRect(c.stroke, w, h)
          : samplesRect(run, c.stroke.tool, c.stroke.width, w, h),
      );
    }
  }
  return rects;
}

/**
 * The canvas box to repaint when a page's strokes go from `before` to `after`: the union of the
 * ink of every stroke that went or came. Null when a full repaint is needed instead, because the
 * kept strokes changed order or the box covers most of the canvas; empty when nothing changed.
 */
export function changedInkRect(
  before: InkStroke[],
  after: InkStroke[],
  w: number,
  h: number,
): InkRect | null {
  const inAfter = new Set(after);
  const inBefore = new Set(before);
  // Kept strokes must stay in the same order, or their overlaps would stack differently.
  let j = 0;
  for (const s of after) {
    if (!inBefore.has(s)) continue;
    while (j < before.length && !inAfter.has(before[j])) j++;
    if (before[j] !== s) return null;
    j++;
  }
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const grow = (s: InkStroke) => {
    const r = strokeInkRect(s, w, h);
    if (r.x0 < x0) x0 = r.x0;
    if (r.y0 < y0) y0 = r.y0;
    if (r.x1 > x1) x1 = r.x1;
    if (r.y1 > y1) y1 = r.y1;
  };
  for (const s of before) if (!inAfter.has(s)) grow(s);
  for (const s of after) if (!inBefore.has(s)) grow(s);
  if (x0 === Infinity) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  x0 = Math.max(0, x0);
  y0 = Math.max(0, y0);
  x1 = Math.min(w, x1);
  y1 = Math.min(h, y1);
  if ((x1 - x0) * (y1 - y0) > w * h * 0.5) return null;
  return { x0, y0, x1, y1 };
}

/**
 * The strokes on a page that an eraser circle touches (centre and radius in page-width
 * units, y in page-height units). Touching the ink counts, not just its centre line.
 */
export function strokesTouchedBy(
  strokes: InkStroke[],
  page: number,
  cx: number,
  cy: number,
  radius: number,
  aspectRatio: number,
): InkStroke[] {
  const aspect = aspectRatio > 0.05 ? aspectRatio : 0.77;
  const hits: InkStroke[] = [];
  for (const stroke of strokes) {
    if (stroke.page !== page || stroke.points.length === 0) continue;
    const r = radius + inkReach(stroke);
    const b = strokeBounds(stroke);
    if (cx + r < b.minX || cx - r > b.maxX || cy + r * aspect < b.minY || cy - r * aspect > b.maxY) {
      continue;
    }
    const pts = stroke.points;
    const r2 = r * r;
    let hit = false;
    if (pts.length === 1) {
      const dx = pts[0].x - cx;
      const dy = (pts[0].y - cy) / aspect;
      hit = dx * dx + dy * dy <= r2;
    }
    for (let i = 1; i < pts.length && !hit; i++) {
      // Distance from the centre to the segment, in page-width units
      const ax = pts[i - 1].x - cx;
      const ay = (pts[i - 1].y - cy) / aspect;
      const dx = pts[i].x - pts[i - 1].x;
      const dy = (pts[i].y - pts[i - 1].y) / aspect;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const px = ax + dx * t;
      const py = ay + dy * t;
      hit = px * px + py * py <= r2;
    }
    if (hit) hits.push(stroke);
  }
  return hits;
}

/**
 * Erase Area: cuts away the part of each stroke inside the eraser circle. A stroke is cut exactly
 * where its centre line crosses the circle (grown by the ink's half-width, so no ink is left inside
 * the ring), and keeps its own points everywhere else: the rest of it looks exactly as before.
 * Returns the same array when nothing was touched.
 */
export function eraseAreaFromStrokes(
  strokes: InkStroke[],
  page: number,
  cx: number,
  cy: number,
  radius: number,
  aspectRatio: number,
  changes?: InkChange[],
): { changed: boolean; nextStrokes: InkStroke[] } {
  const aspect = aspectRatio > 0.05 ? aspectRatio : 0.77;
  let nextStrokes: InkStroke[] | null = null;

  for (let si = 0; si < strokes.length; si++) {
    const stroke = strokes[si];
    let replaced: InkStroke[] | null = null;
    if (stroke.page === page && stroke.points.length > 0) {
      const r = radius + inkReach(stroke);
      const b = strokeBounds(stroke);
      if (
        !(cx + r < b.minX || cx - r > b.maxX || cy + r * aspect < b.minY || cy - r * aspect > b.maxY)
      ) {
        replaced = cutStroke(stroke, cx, cy, r, aspect, changes);
      }
    }
    if (replaced) {
      if (!nextStrokes) nextStrokes = strokes.slice(0, si);
      for (const piece of replaced) nextStrokes.push(piece);
    } else if (nextStrokes) {
      nextStrokes.push(stroke);
    }
  }
  return nextStrokes ? { changed: true, nextStrokes } : { changed: false, nextStrokes: strokes };
}

/** The pieces left of a stroke after cutting out a circle, or null when the circle misses it. */
function cutStroke(
  stroke: InkStroke,
  cx: number,
  cy: number,
  r: number,
  aspect: number,
  changes?: InkChange[],
): InkStroke[] | null {
  const pts = stroke.points;
  const r2 = r * r;
  const inside = (p: InkPoint) => {
    const dx = p.x - cx;
    const dy = (p.y - cy) / aspect;
    return dx * dx + dy * dy <= r2;
  };
  const at = (a: InkPoint, b: InkPoint, t: number): InkPoint => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    pressure: a.pressure + (b.pressure - a.pressure) * t,
  });

  if (pts.length === 1) {
    if (!inside(pts[0])) return null;
    changes?.push({ stroke, runs: [pts] });
    return [];
  }

  const pieces: InkPoint[][] = [];
  let current: InkPoint[] = [];
  let touched = false;
  // First and last point index of the segments the circle touches
  let lo = pts.length;
  let hi = -1;
  const flush = () => {
    if (current.length >= 2) pieces.push(current);
    current = [];
  };

  if (inside(pts[0])) {
    touched = true;
    lo = 0;
    hi = 0;
  } else {
    current.push(pts[0]);
  }

  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    // Where the segment a→b is inside the circle: |a + t(b - a) - c| <= r, for t in [t0, t1]
    const dx = b.x - a.x;
    const dy = (b.y - a.y) / aspect;
    const fx = a.x - cx;
    const fy = (a.y - cy) / aspect;
    const A = dx * dx + dy * dy;
    const B = 2 * (fx * dx + fy * dy);
    const C = fx * fx + fy * fy - r2;
    const disc = B * B - 4 * A * C;
    let t0 = 1;
    let t1 = 0;
    if (A > 1e-14 && disc > 0) {
      const sq = Math.sqrt(disc);
      t0 = (-B - sq) / (2 * A);
      t1 = (-B + sq) / (2 * A);
    } else if (C <= 0) {
      // Too short to measure, and inside
      t0 = 0;
      t1 = 1;
    }
    const enter = Math.max(0, t0);
    const exit = Math.min(1, t1);
    if (enter >= exit) {
      // This segment stays outside the circle
      current.push(b);
      continue;
    }
    touched = true;
    if (i - 1 < lo) lo = i - 1;
    if (i > hi) hi = i;
    if (enter > 0) {
      current.push(at(a, b, enter));
      flush();
    } else {
      current = [];
    }
    if (exit < 1) current = [at(a, b, exit), b];
  }
  flush();
  if (!touched) return null;
  if (changes) {
    // A segment's curve also depends on the points either side of it: three either way covers
    // every segment whose shape changed. The new ends are the last few points of each piece.
    const runs = [pts.slice(Math.max(0, lo - 3), Math.min(pts.length, hi + 4))];
    for (const piece of pieces) {
      if (piece[0] !== pts[0]) runs.push(piece.slice(0, 5));
      if (piece[piece.length - 1] !== pts[pts.length - 1]) runs.push(piece.slice(-5));
    }
    changes.push({ stroke, runs });
  }
  return pieces.map((points, i) => ({
    ...stroke,
    id: i === 0 ? stroke.id : safeUuid(),
    ...(pieces.length > 1 && { partOf: stroke.partOf ?? stroke.id }),
    points,
  }));
}

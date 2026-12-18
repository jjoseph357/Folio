import { safeUuid } from '../utils/uuid';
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
  const r = (i: number) => inkRadius(tool, width, w, points[i].pressure);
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

export function drawStrokeOnCtx(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  w: number,
  h: number,
) {
  if (stroke.points.length === 0) return;
  const s = strokeSamples(stroke.points, stroke.tool, stroke.width, w, h);
  if (stroke.tool === 'pen' && s.length === 3) s[2] = Math.max(0.8, s[2]);
  const count = s.length / 3;

  ctx.save();
  const paint = inkPaint(ctx, stroke.tool, stroke.color);
  ctx.globalAlpha = inkOpacity(stroke.tool, stroke.opacity);
  // Highlighter: multiply, so the notes underneath stay black.
  if (stroke.tool === 'highlighter') ctx.globalCompositeOperation = 'multiply';
  ctx.beginPath();
  if (isUniformWidth(stroke.tool, s)) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = s[2] * 2;
    ctx.strokeStyle = paint;
    tracePolyline(ctx, s, 0, count);
    ctx.stroke();
  } else {
    ctx.fillStyle = paint;
    traceRibbon(ctx, s, 0, count);
    ctx.fill();
  }
  ctx.restore();
}

export function drawStickersOnCtx(
  ctx: CanvasRenderingContext2D,
  stickers: StickerItem[],
  w: number,
  h: number,
) {
  for (const st of stickers) {
    ctx.save();
    const x = st.x * w;
    const y = st.y * h;
    const fontSize = Math.max(8, w * 0.032 * st.scale);
    ctx.translate(x, y);
    if (st.rotation) {
      ctx.rotate((st.rotation * Math.PI) / 180);
    }
    ctx.font = `italic bold ${fontSize.toFixed(1)}px Georgia, "Times New Roman", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = st.color;
    ctx.fillText(st.symbol, 0, 0);
    ctx.restore();
  }
}

export function drawTextLabelsOnCtx(
  ctx: CanvasRenderingContext2D,
  labels: TextLabelItem[],
  w: number,
  h: number,
) {
  for (const lb of labels) {
    const scale = w / 640;
    const fontPx = Math.max(7, lb.fontSize * scale);
    const lines = lb.text.split('\n');
    ctx.save();
    ctx.font = `${lb.fontStyle} ${lb.fontWeight} ${fontPx.toFixed(1)}px ${getTextLabelFontCss(lb.fontFamily)}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const lineH = fontPx * 1.2;
    let maxLineW = 0;
    for (const line of lines) {
      maxLineW = Math.max(maxLineW, ctx.measureText(line).width);
    }
    const cx = lb.x * w;
    const cy = lb.y * h;
    const padX = lb.bgShape === 'none' ? 2 * scale : (lb.bgShape === 'pill' ? 12 : 8) * scale;
    const padY = lb.bgShape === 'none' ? 1 * scale : 4 * scale;
    const boxW = maxLineW + padX * 2;
    const boxH = lines.length * lineH + padY * 2;
    const bx = cx - boxW / 2;
    const by = cy - boxH / 2;

    if (lb.bgShape !== 'none' && (lb.bgColor || (lb.borderColor && lb.borderWidth > 0))) {
      const r =
        lb.bgShape === 'pill'
          ? boxH / 2
          : lb.bgShape === 'rounded'
            ? Math.min(8 * scale, boxH / 2)
            : 1.5 * scale;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(bx, by, boxW, boxH, r);
      } else {
        ctx.rect(bx, by, boxW, boxH);
      }
      if (lb.bgColor) {
        ctx.save();
        ctx.globalAlpha = lb.bgOpacity;
        ctx.fillStyle = lb.bgColor;
        ctx.fill();
        ctx.restore();
      }
      if (lb.borderColor && lb.borderWidth > 0) {
        ctx.strokeStyle = lb.borderColor;
        ctx.lineWidth = Math.max(0.5, lb.borderWidth * scale);
        ctx.stroke();
      }
    }

    const startY = cy - ((lines.length - 1) * lineH) / 2;
    for (let i = 0; i < lines.length; i++) {
      const ly = startY + i * lineH;
      if (lb.textOutlineColor) {
        ctx.lineJoin = 'round';
        ctx.strokeStyle = lb.textOutlineColor;
        ctx.lineWidth = Math.max(1.5, fontPx * 0.16);
        ctx.strokeText(lines[i], cx, ly);
      }
      ctx.fillStyle = lb.textColor;
      ctx.fillText(lines[i], cx, ly);
    }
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
  const pageStrokes = annotations.strokes.filter((s) => s.page === pageNumber);
  for (const stroke of pageStrokes) {
    const isOver = stroke.tool !== 'highlighter' && stroke.layer === 'over';
    if (layerFilter === 'behind' && isOver) continue;
    if (layerFilter === 'over' && !isOver) continue;
    drawStrokeOnCtx(ctx, stroke, w, h);
  }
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

/**
 * Vector partial-area eraser: splits any stroke intersecting the eraser circle cleanly at the
 * boundary, erasing ONLY the area under the eraser while preserving remaining segments as crisp
 * vector strokes (works with Undo/Redo, thumbnails, and Rust PDF export!).
 */
export function eraseAreaFromStrokes(
  strokes: InkStroke[],
  page: number,
  cx: number,
  cy: number,
  radius: number,
  aspectRatio: number,
): { changed: boolean; nextStrokes: InkStroke[] } {
  const aspect = aspectRatio > 0.05 ? aspectRatio : 0.77;
  let changed = false;
  const nextStrokes: InkStroke[] = [];

  for (const stroke of strokes) {
    if (stroke.page !== page || stroke.points.length === 0) {
      nextStrokes.push(stroke);
      continue;
    }

    const effR = radius + stroke.width * 0.35;

    // Fast AABB rejection
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const pt of stroke.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    if (
      cx + effR < minX ||
      cx - effR > maxX ||
      cy + effR * aspect < minY ||
      cy - effR * aspect > maxY
    ) {
      nextStrokes.push(stroke);
      continue;
    }

    // Subdivide long segments so partial erasing cuts cleanly right at the eraser edge
    const dense: InkPoint[] = [stroke.points[0]];
    const maxStep = Math.max(0.0025, radius * 0.32);
    for (let i = 1; i < stroke.points.length; i++) {
      const a = stroke.points[i - 1];
      const b = stroke.points[i];
      const dist = Math.hypot(b.x - a.x, (b.y - a.y) / aspect);
      const steps = Math.max(1, Math.min(48, Math.ceil(dist / maxStep)));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        dense.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          pressure: a.pressure + (b.pressure - a.pressure) * t,
        });
      }
    }

    const pieces: InkPoint[][] = [];
    let current: InkPoint[] = [];
    let strokeTouched = false;

    for (const pt of dense) {
      const d = Math.hypot(pt.x - cx, (pt.y - cy) / aspect);
      if (d <= effR) {
        strokeTouched = true;
        if (current.length >= 2) {
          pieces.push(current);
        }
        current = [];
      } else {
        current.push(pt);
      }
    }
    if (current.length >= 2 || (stroke.points.length === 1 && !strokeTouched && current.length === 1)) {
      pieces.push(current);
    }

    if (!strokeTouched) {
      nextStrokes.push(stroke);
    } else {
      changed = true;
      for (let i = 0; i < pieces.length; i++) {
        nextStrokes.push({
          ...stroke,
          id: i === 0 ? stroke.id : safeUuid(),
          points: pieces[i],
        });
      }
    }
  }

  return { changed, nextStrokes };
}

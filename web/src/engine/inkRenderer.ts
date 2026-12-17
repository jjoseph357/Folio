import { safeUuid } from '../utils/uuid';
import { smoothStroke } from '../wasm/engine';
import {
  getTextLabelFontCss,
  type InkPoint,
  type InkStroke,
  type PageAnnotations,
  type StickerItem,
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

function traceSmoothSinglePath(
  ctx: CanvasRenderingContext2D,
  pts: InkPoint[],
  w: number,
  h: number,
) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x * w, pts[0].y * h);
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x * w, pts[1].y * h);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = ((pts[i].x + pts[i + 1].x) * 0.5) * w;
    const midY = ((pts[i].y + pts[i + 1].y) * 0.5) * h;
    ctx.quadraticCurveTo(pts[i].x * w, pts[i].y * h, midX, midY);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x * w, last.y * h);
}

/**
 * Renders a pressure-sensitive Apple Pencil pen stroke as ONE single filled tapered ribbon.
 * Eliminates per-segment cap-overlap aliasing AND gives uniform opacity even when translucent!
 */
function drawTaperedRibbon(
  ctx: CanvasRenderingContext2D,
  pts: InkPoint[],
  w: number,
  h: number,
  baseW: number,
) {
  const n = pts.length;
  const leftX = new Float64Array(n);
  const leftY = new Float64Array(n);
  const rightX = new Float64Array(n);
  const rightY = new Float64Array(n);
  const radii = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const r = Math.max(0.55, baseW * (0.38 + p.pressure * 1.24) * 0.5);
    radii[i] = r;

    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(n - 1, i + 1)];
    let dx = (next.x - prev.x) * w;
    let dy = (next.y - prev.y) * h;
    const len = Math.hypot(dx, dy);
    if (len > 1e-4) {
      dx /= len;
      dy /= len;
    } else {
      dx = 1;
      dy = 0;
    }
    // Perpendicular unit normal
    const nx = -dy;
    const ny = dx;
    const cx = p.x * w;
    const cy = p.y * h;
    leftX[i] = cx + nx * r;
    leftY[i] = cy + ny * r;
    rightX[i] = cx - nx * r;
    rightY[i] = cy - ny * r;
  }

  ctx.beginPath();
  ctx.moveTo(leftX[0], leftY[0]);
  for (let i = 1; i < n - 1; i++) {
    const mx = (leftX[i] + leftX[i + 1]) * 0.5;
    const my = (leftY[i] + leftY[i + 1]) * 0.5;
    ctx.quadraticCurveTo(leftX[i], leftY[i], mx, my);
  }
  ctx.lineTo(leftX[n - 1], leftY[n - 1]);

  // Rounded endcap at tip
  const endAngle = Math.atan2(leftY[n - 1] - pts[n - 1].y * h, leftX[n - 1] - pts[n - 1].x * w);
  ctx.arc(pts[n - 1].x * w, pts[n - 1].y * h, radii[n - 1], endAngle, endAngle + Math.PI, true);

  for (let i = n - 2; i >= 1; i--) {
    const mx = (rightX[i] + rightX[i - 1]) * 0.5;
    const my = (rightY[i] + rightY[i - 1]) * 0.5;
    ctx.quadraticCurveTo(rightX[i], rightY[i], mx, my);
  }
  ctx.lineTo(rightX[0], rightY[0]);

  // Rounded startcap
  const startAngle = Math.atan2(rightY[0] - pts[0].y * h, rightX[0] - pts[0].x * w);
  ctx.arc(pts[0].x * w, pts[0].y * h, radii[0], startAngle, startAngle + Math.PI, true);

  ctx.closePath();
  ctx.fill();
}

export function drawStrokeOnCtx(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  w: number,
  h: number,
) {
  if (stroke.points.length === 0) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 1. Highlighter: smooth single-path Multiply chisel marker
  if (stroke.tool === 'highlighter') {
    const pts = stroke.points.length >= 3 ? smoothStroke(stroke.points, 2) : stroke.points;
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = stroke.opacity;
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(3, stroke.width * w);
    traceSmoothSinglePath(ctx, pts, w, h);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 2. Pencil: SINGLE continuous path with uniform fine graphite paper-tooth pattern.
  // Zero per-segment alpha overlap -> zero splotches, 100% identical live vs released!
  if (stroke.tool === 'pencil') {
    const tile = getGraphiteTile(stroke.color);
    const pattern = ctx.createPattern(tile, 'repeat');
    const style = pattern ?? stroke.color;

    // Average stroke pressure gently scales width while keeping opacity 100% uniform
    let avgP = 0.55;
    if (stroke.points.length > 0) {
      let sum = 0;
      for (const p of stroke.points) sum += p.pressure;
      avgP = sum / stroke.points.length;
    }
    const lineW = Math.max(1.8, stroke.width * w * (0.95 + avgP * 0.45));

    ctx.strokeStyle = style;
    ctx.fillStyle = style;
    ctx.globalAlpha = Math.max(0.05, Math.min(1, stroke.opacity));
    ctx.lineWidth = lineW;

    if (stroke.points.length === 1) {
      ctx.beginPath();
      ctx.arc(stroke.points[0].x * w, stroke.points[0].y * h, lineW * 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    traceSmoothSinglePath(ctx, stroke.points, w, h);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 3. Pen: crisp liquid ink — single-pass smooth Bézier (uniform pressure or thin/zoomed out)
  //    or single-pass filled tapered ribbon (Apple Pencil pressure variation) -> zero stair-stepping!
  const pts = stroke.points.length >= 3 ? smoothStroke(stroke.points, 2) : stroke.points;
  const effOpacity = Math.max(0.05, Math.min(1, stroke.opacity));
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.globalAlpha = effOpacity;

  const baseW = Math.max(1.2, stroke.width * w);
  if (pts.length === 1) {
    const r = Math.max(0.8, baseW * (0.45 + pts[0].pressure * 0.9) * 0.5);
    ctx.beginPath();
    ctx.arc(pts[0].x * w, pts[0].y * h, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  let minP = pts[0].pressure;
  let maxP = pts[0].pressure;
  let sumP = 0;
  for (const p of pts) {
    if (p.pressure < minP) minP = p.pressure;
    if (p.pressure > maxP) maxP = p.pressure;
    sumP += p.pressure;
  }
  const hasPressureVariation = maxP - minP >= 0.08 && baseW >= 2.2 && pts.length >= 3;

  if (hasPressureVariation) {
    drawTaperedRibbon(ctx, pts, w, h, baseW);
    ctx.restore();
    return;
  }

  // Uniform pressure (mouse/finger) or thin zoomed-out stroke: 1 single smooth anti-aliased curve
  const avgP = sumP / pts.length;
  ctx.lineWidth = Math.max(1.0, baseW * (0.38 + avgP * 1.24));
  traceSmoothSinglePath(ctx, pts, w, h);
  ctx.stroke();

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

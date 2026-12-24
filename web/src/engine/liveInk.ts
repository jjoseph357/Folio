import type { InkPoint, StrokeTool } from '../types/score';
import {
  appendCurveSamples,
  inkPaint,
  inkRadius,
  tracePolyline,
  traceRibbon,
} from './inkRenderer';
import { PenPressure } from './penPressure';

/**
 * Paints the stroke under the Pencil while it is being drawn, at a cost that does not grow with
 * the stroke's length: each frame draws only the curve added since the last frame.
 *
 * The curve between two points depends on the point after them, so the last piece is provisional.
 * Finished pieces are drawn once into a backing canvas; each frame the small area around the
 * provisional tail is copied back from it and the new tail drawn on top. Everything is drawn
 * opaque, and the canvas's CSS opacity makes the ink translucent, so overlapping pieces never
 * darken. Pencil ink is drawn as a solid shape and its graphite grain filled into that shape.
 */

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

let sharedBacking: HTMLCanvasElement | null = null;
let sharedInUse = false;

/** Frees the shared backing canvas (a page's worth of pixels) when no stroke is using it. */
export function releaseLiveInkBuffer() {
  if (sharedInUse || !sharedBacking) return;
  sharedBacking.width = 0;
  sharedBacking.height = 0;
  sharedBacking = null;
}

function growBox(box: Box | null, s: number[], from: number, to: number): Box | null {
  let b = box;
  for (let i = Math.max(0, from); i < to; i++) {
    const x = s[i * 3];
    const y = s[i * 3 + 1];
    const r = s[i * 3 + 2];
    if (!b) b = { x0: x - r, y0: y - r, x1: x + r, y1: y + r };
    else {
      if (x - r < b.x0) b.x0 = x - r;
      if (y - r < b.y0) b.y0 = y - r;
      if (x + r > b.x1) b.x1 = x + r;
      if (y + r > b.y1) b.y1 = y + r;
    }
  }
  return b;
}

function union(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

export class LiveInkStroke {
  /** Every point the Pencil reported, normalized to the page. */
  readonly points: InkPoint[] = [];
  private readonly pressure = new PenPressure();

  private readonly ctx: CanvasRenderingContext2D;
  private readonly back: HTMLCanvasElement;
  private readonly bctx: CanvasRenderingContext2D;
  private readonly ownsShared: boolean;
  private readonly w: number;
  private readonly h: number;
  private readonly uniform: boolean;
  private readonly paint: string | CanvasPattern;
  /** Finished samples (x, y, r) already drawn into the backing canvas. */
  private readonly done: number[] = [];
  /** Next segment (points[i] → points[i + 1]) not yet finished. */
  private nextSegment = 0;
  private tailBox: Box | null = null;
  private touched: Box | null = null;
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly tool: StrokeTool,
    private readonly color: string,
    private readonly width: number,
  ) {
    this.w = canvas.width;
    this.h = canvas.height;
    // One backing canvas serves every page; a second stroke at the same time gets its own.
    this.ownsShared = !sharedInUse;
    if (this.ownsShared) {
      sharedInUse = true;
      sharedBacking ??= document.createElement('canvas');
      this.back = sharedBacking;
    } else {
      this.back = document.createElement('canvas');
    }
    if (this.back.width !== this.w || this.back.height !== this.h) {
      this.back.width = this.w;
      this.back.height = this.h;
    }
    this.ctx = canvas.getContext('2d')!;
    this.bctx = this.back.getContext('2d')!;
    this.uniform = tool === 'highlighter';
    this.paint = inkPaint(this.ctx, tool, color);
  }

  /** Adds a point, with the pressure as the pen reported it (0: none), if the pen has moved. */
  add(pt: InkPoint) {
    const guessed = !this.pressure.measured;
    const pressure = this.pressure.read(pt.pressure);
    if (guessed && this.pressure.measured && this.points.length > 0) {
      // It does measure pressure, but reported none as it landed: the start takes this one.
      for (const p of this.points) p.pressure = pressure;
      this.startAgain();
    }
    const prev = this.points[this.points.length - 1];
    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) <= 0.0014) return;
    this.points.push({ x: pt.x, y: pt.y, pressure });
  }

  /** The stroke as drawn, now that the pen has lifted. */
  finished(): InkPoint[] {
    return this.points.length === 1 ? [{ ...this.points[0], pressure: this.pressure.ofDot }] : this.points;
  }

  /** Has the next render draw the whole stroke afresh. */
  private startAgain() {
    this.done.length = 0;
    this.nextSegment = 0;
    const t = this.touched;
    if (!t) return;
    this.bctx.clearRect(t.x0, t.y0, t.x1 - t.x0, t.y1 - t.y0);
    this.tailBox = union(this.tailBox, t);
  }

  private radius(p: InkPoint) {
    const r = inkRadius(this.tool, this.width, this.w, p.pressure);
    return this.tool === 'pen' && this.points.length === 1 ? Math.max(0.8, r) : r;
  }

  private segment(out: number[], a: InkPoint, b: InkPoint, c: InkPoint, d: InkPoint) {
    const { w, h } = this;
    appendCurveSamples(
      out,
      a.x * w, a.y * h,
      b.x * w, b.y * h,
      c.x * w, c.y * h,
      d.x * w, d.y * h,
      this.radius(b), this.radius(c),
    );
  }

  private trace(ctx: CanvasRenderingContext2D, s: number[], from: number, to: number) {
    ctx.beginPath();
    if (this.uniform) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = s[2] * 2;
      ctx.strokeStyle = this.color;
      tracePolyline(ctx, s, from, to);
      ctx.stroke();
    } else {
      ctx.fillStyle = this.color;
      traceRibbon(ctx, s, from, to);
      ctx.fill();
    }
  }

  /** Draws what changed since the last call. */
  render() {
    const pts = this.points;
    const n = pts.length;
    // The canvas was resized under us (it is cleared then): stop drawing; the points still commit.
    if (this.disposed || n === 0 || this.canvas.width !== this.w || this.canvas.height !== this.h) return;
    const s = this.done;

    // 1. Finish every segment whose following point is now known.
    const firstNew = s.length / 3;
    if (firstNew === 0) s.push(pts[0].x * this.w, pts[0].y * this.h, this.radius(pts[0]));
    while (this.nextSegment + 2 < n) {
      const i = this.nextSegment;
      this.segment(s, pts[i > 0 ? i - 1 : i], pts[i], pts[i + 1], pts[i + 2]);
      this.nextSegment++;
    }
    const doneCount = s.length / 3;
    let dirty: Box | null = null;
    if (doneCount > firstNew) {
      this.trace(this.bctx, s, firstNew, doneCount);
      dirty = growBox(null, s, firstNew - 1, doneCount);
    }

    // 2. The provisional tail, from the last finished sample to the newest point, drawn as it
    // would be if the stroke ended here.
    const last = doneCount - 1;
    const tail = [s[last * 3], s[last * 3 + 1], s[last * 3 + 2]];
    for (let i = this.nextSegment; i + 1 < n; i++) {
      this.segment(tail, pts[i > 0 ? i - 1 : i], pts[i], pts[i + 1], pts[i + 2 < n ? i + 2 : i + 1]);
    }
    const tailCount = tail.length / 3;
    const tailBox = tailCount > 1 ? growBox(null, tail, 0, tailCount) : null;
    dirty = union(union(dirty, this.tailBox), tailBox);
    this.tailBox = tailBox;
    if (!dirty) return;

    // 3. Repaint only that area of the visible canvas.
    const x = Math.max(0, Math.floor(dirty.x0 - 2));
    const y = Math.max(0, Math.floor(dirty.y0 - 2));
    const rw = Math.min(this.w, Math.ceil(dirty.x1 + 2)) - x;
    const rh = Math.min(this.h, Math.ceil(dirty.y1 + 2)) - y;
    if (rw <= 0 || rh <= 0) return;
    this.touched = union(this.touched, { x0: x, y0: y, x1: x + rw, y1: y + rh });
    const ctx = this.ctx;
    ctx.clearRect(x, y, rw, rh);
    ctx.drawImage(this.back, x, y, rw, rh, x, y, rw, rh);
    if (tailCount > 1) this.trace(ctx, tail, 1, tailCount);
    if (this.tool === 'pencil') {
      ctx.save();
      // source-in clears everything outside what it fills unless clipped to the area.
      ctx.beginPath();
      ctx.rect(x, y, rw, rh);
      ctx.clip();
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = this.paint;
      ctx.fillRect(x, y, rw, rh);
      ctx.restore();
    }
  }

  /** Wipes the stroke from both canvases (only the area it touched) and frees the backing canvas. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const t = this.touched;
    if (t) {
      if (this.canvas.width === this.w && this.canvas.height === this.h) {
        this.ctx.clearRect(t.x0, t.y0, t.x1 - t.x0, t.y1 - t.y0);
      }
      if (this.ownsShared) this.bctx.clearRect(t.x0, t.y0, t.x1 - t.x0, t.y1 - t.y0);
    }
    if (this.ownsShared) {
      sharedInUse = false;
    } else {
      this.back.width = 0;
      this.back.height = 0;
    }
  }
}

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import {
  changedInkRect,
  drawStrokesOnCtx,
  inkChangeRects,
  samePiece,
  strokeInkRect,
  type InkChange,
  type InkRect,
} from '../engine/inkRenderer';
import type { PagePart } from '../engine/pagePart';
import { watchPictures } from '../engine/pictureCheck';
import type { InkStroke } from '../types/score';

/** What an eraser drag changed since the ink was last painted. */
export interface EraseHint {
  from: InkStroke[];
  to: InkStroke[];
  changes: InkChange[];
}

/** Whether two stroke lists hold the same strokes in the same order. */
function sameStrokes(a: InkStroke[], b: InkStroke[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const isBehind = (s: InkStroke) => s.tool === 'highlighter' || s.layer !== 'over';
const isOver = (s: InkStroke) => !isBehind(s);

interface InkLayersProps {
  strokes: InkStroke[];
  /** The part of the page these canvases cover (all of it, at an ordinary zoom). */
  part: PagePart;
  style?: CSSProperties;
  /** Read while painting: what erasing changed, so only those pixels are painted again. */
  eraseHint: { readonly current: EraseHint | null };
}

/**
 * A page's finished ink: one canvas behind the notes and one over them, each there only when
 * the page has such strokes. A new stroke paints one stroke; erasing repaints what it touched.
 */
export function InkLayers({ strokes, part, style, eraseHint }: InkLayersProps) {
  const behindRef = useRef<HTMLCanvasElement | null>(null);
  const overRef = useRef<HTMLCanvasElement | null>(null);
  const paintedRef = useRef<{
    strokes: InkStroke[];
    behind: HTMLCanvasElement | null;
    over: HTMLCanvasElement | null;
    part: PagePart;
  } | null>(null);
  const [repaint, setRepaint] = useState(0);
  const hasBehind = strokes.some(isBehind);
  const hasOver = strokes.some(isOver);

  // Emptied while Folio was behind another app (see pictureCheck.ts): painted again.
  useEffect(
    () =>
      watchPictures({
        held: () => [behindRef.current, overRef.current].filter((c): c is HTMLCanvasElement => !!c && c.width > 0),
        lost: () => {
          paintedRef.current = null;
          setRepaint((n) => n + 1);
        },
      }),
    [],
  );

  const { pageWidth: pxW, pageHeight: pxH, x, y, width, height } = part;
  // Before the browser paints
  useLayoutEffect(() => {
    if (!hasBehind && !hasOver) {
      paintedRef.current = null;
      return;
    }
    const hint = eraseHint.current;
    const view: InkRect = { x0: x, y0: y, x1: x + width, y1: y + height };

    // The reader hands over a freshly filtered list on every render. When the strokes already
    // painted are still the first ones in it, draw only the ones added since (a new stroke draws
    // one stroke, not the whole page) and nothing at all when the list is unchanged. When some
    // went or changed (erasing, undo), repaint only the boxes they covered.
    const next = strokes;
    const prev = paintedRef.current;
    const samePlace =
      !!prev &&
      prev.part.pageWidth === pxW &&
      prev.part.pageHeight === pxH &&
      prev.part.x === x &&
      prev.part.y === y &&
      prev.part.width === width &&
      prev.part.height === height;
    let alreadyPainted = -1;
    let dirty: InkRect[] | null = null;
    if (samePlace) {
      if (next.length >= prev.strokes.length) {
        alreadyPainted = prev.strokes.length;
        for (let i = 0; i < prev.strokes.length; i++) {
          if (next[i] !== prev.strokes[i]) {
            alreadyPainted = -1;
            break;
          }
        }
        // A piece of the last stroke painted (an undone erase) goes into that stroke's layer.
        if (samePiece(next[alreadyPainted - 1], next[alreadyPainted])) alreadyPainted = -1;
      }
      if (alreadyPainted < 0) {
        if (hint && sameStrokes(hint.from, prev.strokes) && sameStrokes(hint.to, next)) {
          dirty = inkChangeRects(hint.changes, pxW, pxH);
        } else {
          const box = changedInkRect(prev.strokes, next, pxW, pxH);
          dirty = box && [box];
        }
        if (dirty) {
          // Clamped to the canvas; a repaint of most of it is done whole instead
          let area = 0;
          dirty = dirty
            .map((r) => ({
              x0: Math.max(view.x0, r.x0),
              y0: Math.max(view.y0, r.y0),
              x1: Math.min(view.x1, r.x1),
              y1: Math.min(view.y1, r.y1),
            }))
            .filter((r) => r.x1 > r.x0 && r.y1 > r.y0);
          for (const r of dirty) area += (r.x1 - r.x0) * (r.y1 - r.y0);
          if (area > width * height * 0.5) dirty = null;
        }
      }
    }
    const isWhole = width === pxW && height === pxH;
    const touches = (stroke: InkStroke, boxes: InkRect[]) => {
      const r = strokeInkRect(stroke, pxW, pxH);
      return boxes.some((d) => r.x1 > d.x0 && r.x0 < d.x1 && r.y1 > d.y0 && r.y0 < d.y1);
    };
    const paintLayer = (
      canvas: HTMLCanvasElement,
      prevCanvas: HTMLCanvasElement | null | undefined,
      inLayer: (stroke: InkStroke) => boolean,
    ) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const reuse = canvas === prevCanvas && canvas.width === width && canvas.height === height;
      if (reuse && alreadyPainted >= 0) {
        drawStrokesOnCtx(ctx, next.slice(alreadyPainted).filter(inLayer), pxW, pxH, view);
        return;
      }
      if (reuse && dirty) {
        if (dirty.length === 0) return;
        // Strokes only need painting inside the box around all the changes.
        const around = dirty.reduce((a, d) => ({
          x0: Math.min(a.x0, d.x0),
          y0: Math.min(a.y0, d.y0),
          x1: Math.max(a.x1, d.x1),
          y1: Math.max(a.y1, d.y1),
        }));
        ctx.save();
        ctx.beginPath();
        for (const d of dirty) ctx.rect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0);
        ctx.clip();
        for (const d of dirty) ctx.clearRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0);
        const boxes = dirty;
        const near = next.filter((stroke) => inLayer(stroke) && touches(stroke, boxes));
        drawStrokesOnCtx(ctx, near, pxW, pxH, around);
        ctx.restore();
        return;
      }
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      // Strokes are drawn in the page's own pixels, wherever the canvas lies on it.
      ctx.setTransform(1, 0, 0, 1, -x, -y);
      ctx.clearRect(x, y, width, height);
      drawStrokesOnCtx(ctx, next.filter((s) => inLayer(s) && (isWhole || touches(s, [view]))), pxW, pxH, view);
    };

    const behind = hasBehind ? behindRef.current : null;
    const over = hasOver ? overRef.current : null;
    if (behind) paintLayer(behind, prev?.behind, isBehind);
    if (over) paintLayer(over, prev?.over, isOver);
    paintedRef.current = { strokes: next, behind, over, part };
  }, [strokes, hasBehind, hasOver, pxW, pxH, x, y, width, height, repaint]);

  const place = style ? 'absolute' : 'absolute inset-0 h-full w-full';
  return (
    <>
      {/* Behind the notes: multiplied, so they stay black. */}
      {hasBehind && (
        <canvas
          ref={behindRef}
          data-ink="behind"
          className={`pointer-events-none ${place}`}
          style={{ ...style, mixBlendMode: 'multiply' }}
        />
      )}
      {hasOver && (
        <canvas ref={overRef} data-ink="over" className={`pointer-events-none ${place}`} style={style} />
      )}
    </>
  );
}

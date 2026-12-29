import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PagePart } from '../engine/pagePart';
import type { PdfRenderEngine } from '../engine/pdfRenderer';
import { watchPictures } from '../engine/pictureCheck';
import { useCanvas } from '../hooks/useCanvas';

interface SharpPartProps {
  engine: PdfRenderEngine;
  pageNumber: number;
  part: PagePart;
  /** Parts can't be drawn here after all: the page is to be drawn whole again. */
  onFailed: () => void;
}

const isSame = (a: PagePart | null, b: PagePart) =>
  a !== null &&
  a.pageWidth === b.pageWidth &&
  a.pageHeight === b.pageHeight &&
  a.x === b.x &&
  a.y === b.y &&
  a.width === b.width &&
  a.height === b.height;

/**
 * The part of a zoomed page that is on the screen, in the screen's own pixels. A new part shows
 * at once what is already there of it: the page's ordinary picture enlarged, and over it
 * whatever the last part had drawn. The finished picture replaces that.
 */
export function SharpPart({ engine, pageNumber, part, onFailed }: SharpPartProps) {
  const [canvasRef, partCanvas] = useCanvas();
  /** The part that lies on the canvas now. */
  const onCanvasRef = useRef<PagePart | null>(null);
  /** The part that has been drawn sharp. */
  const sharpRef = useRef<PagePart | null>(null);
  const failedRef = useRef(onFailed);
  failedRef.current = onFailed;
  const [redraw, setRedraw] = useState(0);

  // Emptied while Folio was behind another app (see pictureCheck.ts): drawn again.
  useEffect(
    () =>
      watchPictures({
        // (A part with nothing but paper on it is drawn once more for nothing.)
        held: () => (canvasRef.current && sharpRef.current ? [canvasRef.current] : []),
        lost: () => {
          onCanvasRef.current = null;
          sharpRef.current = null;
          setRedraw((n) => n + 1);
        },
      }),
    [],
  );

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== part.width) sharpRef.current = null;
    else if (isSame(onCanvasRef.current, part)) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    const was = onCanvasRef.current;
    const { width, height } = part;

    // What is on the canvas goes to a spare one, as sizing or painting the canvas loses it.
    let old: HTMLCanvasElement | null = null;
    if (was) {
      old = document.createElement('canvas');
      old.width = canvas.width;
      old.height = canvas.height;
      old.getContext('2d', { alpha: false })?.drawImage(canvas, 0, 0);
    }
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    // Page pixels to canvas pixels
    ctx.setTransform(1, 0, 0, 1, -part.x, -part.y);
    const whole = engine.finestPicture(pageNumber);
    if (whole) ctx.drawImage(whole, 0, 0, part.pageWidth, part.pageHeight);
    if (was && old) {
      const kx = part.pageWidth / was.pageWidth;
      const ky = part.pageHeight / was.pageHeight;
      ctx.drawImage(old, was.x * kx, was.y * ky, was.width * kx, was.height * ky);
      old.width = 0;
      old.height = 0;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    onCanvasRef.current = part;
  }, [engine, pageNumber, part, redraw]);

  useEffect(() => {
    if (isSame(sharpRef.current, part)) return;
    const stop = new AbortController();
    engine.drawPart(pageNumber, part, stop.signal).then(
      (picture) => {
        const canvas = canvasRef.current;
        if (canvas && !stop.signal.aborted) {
          canvas.getContext('2d', { alpha: false })?.drawImage(picture, 0, 0);
          sharpRef.current = part;
        }
        picture.close();
      },
      (err: Error) => {
        if (!stop.signal.aborted && err?.name !== 'RenderingCancelledException') failedRef.current();
      },
    );
    return () => stop.abort();
  }, [engine, pageNumber, part, redraw]);

  return (
    <canvas ref={partCanvas} data-picture="part" className="pointer-events-none absolute inset-0 h-full w-full" />
  );
}

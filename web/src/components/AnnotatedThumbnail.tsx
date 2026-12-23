import React, { useEffect, useRef } from 'react';
import { FileMusic } from 'lucide-react';
import { drawPageAnnotationsOnCtx } from '../engine/inkRenderer';
import { useScoreThumbnail } from '../hooks/useScoreThumbnail';
import type { PageAnnotations } from '../types/score';
import { picturePage } from '../utils/coverPage';

interface AnnotatedThumbnailProps {
  /** The score whose saved picture to show (read from the library when first shown). */
  scoreId?: string;
  /** A picture already in hand, shown instead of the saved one. */
  src?: string;
  alt: string;
  annotations?: PageAnnotations;
  annotationsVisible?: boolean;
  /** The page shown; for a score's cover, left out: the page the picture itself shows. */
  pageNumber?: number;
  className?: string;
  /** On screen from the start: load and draw it straight away rather than lazily. */
  eager?: boolean;
}

/**
 * Safari loads a lazy picture inside a scrolling box only once it is on screen, so on iPad covers
 * would come in blank for a moment in a fast swipe. Theirs are in memory already (data: URLs), and
 * a picture is still only decoded when it is drawn.
 */
const TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/**
 * Renders a crisp sheet-music page thumbnail with live vector annotations & stickers
 * overlaid cleanly (zero idle CPU; repaints only when annotations change).
 */
export const AnnotatedThumbnail: React.FC<AnnotatedThumbnailProps> = ({
  scoreId,
  src: givenSrc,
  alt,
  annotations,
  annotationsVisible = true,
  pageNumber: givenPage,
  className = '',
  eager = false,
}) => {
  // undefined while the saved picture is being read: the card stays blank paper meanwhile
  // (a few milliseconds) rather than flashing the no-picture icon.
  const src = useScoreThumbnail(scoreId, givenSrc);
  // The marks drawn over the picture are those of the page it shows.
  const pageNumber = givenPage ?? picturePage(src);
  const behindCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const hasBehindMarks =
    annotationsVisible &&
    Boolean(
      annotations?.strokes.some(
        (s) => s.page === pageNumber && (s.tool === 'highlighter' || s.layer !== 'over'),
      ),
    );

  const hasOverMarks =
    annotationsVisible &&
    Boolean(
      annotations &&
        (annotations.strokes.some(
          (s) => s.page === pageNumber && s.tool !== 'highlighter' && s.layer === 'over',
        ) ||
          annotations.stickers.some((s) => s.page === pageNumber) ||
          (annotations.textLabels ?? []).some((t) => t.page === pageNumber)),
    );

  useEffect(() => {
    if ((!hasBehindMarks && !hasOverMarks) || !annotations) return;
    const w = 480;
    const h = 640;

    const behindCanvas = behindCanvasRef.current;
    if (behindCanvas && hasBehindMarks) {
      if (behindCanvas.width !== w || behindCanvas.height !== h) {
        behindCanvas.width = w;
        behindCanvas.height = h;
      }
      const bctx = behindCanvas.getContext('2d');
      if (bctx) {
        bctx.clearRect(0, 0, w, h);
        drawPageAnnotationsOnCtx(bctx, annotations, pageNumber, w, h, 'behind');
      }
    }

    const overCanvas = overCanvasRef.current;
    if (overCanvas && hasOverMarks) {
      if (overCanvas.width !== w || overCanvas.height !== h) {
        overCanvas.width = w;
        overCanvas.height = h;
      }
      const octx = overCanvas.getContext('2d');
      if (octx) {
        octx.clearRect(0, 0, w, h);
        drawPageAnnotationsOnCtx(octx, annotations, pageNumber, w, h, 'over');
      }
    }
  }, [hasBehindMarks, hasOverMarks, annotations, pageNumber]);

  return (
    <div className={`relative h-full w-full overflow-hidden bg-[#fbfaf6] ${className}`}>
      {src ? (
        <img
          src={src}
          alt={alt}
          loading={eager || TOUCH ? 'eager' : 'lazy'}
          fetchPriority={eager ? 'high' : 'auto'}
          decoding={eager ? 'sync' : 'async'}
          draggable={false}
          className="h-full w-full object-cover object-top"
        />
      ) : src === undefined ? null : (
        <div className="flex h-full w-full items-center justify-center text-neutral-400">
          <FileMusic className="h-8 w-8" />
        </div>
      )}
      {hasBehindMarks && (
        <canvas
          ref={behindCanvasRef}
          className="pointer-events-none absolute inset-0 h-full w-full"
          style={{ mixBlendMode: 'multiply' }}
        />
      )}
      {hasOverMarks && (
        <canvas
          ref={overCanvasRef}
          className="pointer-events-none absolute inset-0 h-full w-full"
        />
      )}
    </div>
  );
};

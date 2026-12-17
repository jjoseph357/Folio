import React, { useEffect, useRef } from 'react';
import { FileMusic } from 'lucide-react';
import { drawPageAnnotationsOnCtx } from '../engine/inkRenderer';
import type { PageAnnotations } from '../types/score';

interface AnnotatedThumbnailProps {
  src?: string;
  alt: string;
  annotations?: PageAnnotations;
  annotationsVisible?: boolean;
  pageNumber?: number;
  className?: string;
}

/**
 * Renders a crisp sheet-music page thumbnail with live vector annotations & stickers
 * overlaid cleanly (zero idle CPU; repaints only when annotations change).
 */
export const AnnotatedThumbnail: React.FC<AnnotatedThumbnailProps> = ({
  src,
  alt,
  annotations,
  annotationsVisible = true,
  pageNumber = 1,
  className = '',
}) => {
  const behindCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const hasMarks =
    annotationsVisible &&
    Boolean(
      annotations &&
        (annotations.strokes.some((s) => s.page === pageNumber) ||
          annotations.stickers.some((s) => s.page === pageNumber) ||
          (annotations.textLabels ?? []).some((t) => t.page === pageNumber)),
    );

  useEffect(() => {
    if (!hasMarks || !annotations) return;
    const w = 480;
    const h = 640;

    const behindCanvas = behindCanvasRef.current;
    if (behindCanvas) {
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
    if (overCanvas) {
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
  }, [hasMarks, annotations, pageNumber]);

  return (
    <div className={`relative h-full w-full overflow-hidden bg-[#fbfaf6] ${className}`}>
      {src ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="h-full w-full object-cover object-top"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-neutral-400">
          <FileMusic className="h-8 w-8" />
        </div>
      )}
      {hasMarks && (
        <>
          <canvas
            ref={behindCanvasRef}
            className="pointer-events-none absolute inset-0 h-full w-full"
            style={{ mixBlendMode: 'multiply' }}
          />
          <canvas
            ref={overCanvasRef}
            className="pointer-events-none absolute inset-0 h-full w-full"
          />
        </>
      )}
    </div>
  );
};

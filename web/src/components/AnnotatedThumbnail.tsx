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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const hasMarks =
    annotationsVisible &&
    Boolean(
      annotations &&
        (annotations.strokes.some((s) => s.page === pageNumber) ||
          annotations.stickers.some((s) => s.page === pageNumber) ||
          (annotations.textLabels ?? []).some((t) => t.page === pageNumber)),
    );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !hasMarks || !annotations) return;
    const w = 480;
    const h = 640;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    drawPageAnnotationsOnCtx(ctx, annotations, pageNumber, w, h);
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
        <canvas
          ref={canvasRef}
          className="pointer-events-none absolute inset-0 h-full w-full"
          style={{ mixBlendMode: 'multiply' }}
        />
      )}
    </div>
  );
};

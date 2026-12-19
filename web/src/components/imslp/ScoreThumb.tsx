import React, { useLayoutEffect, useRef, useState } from 'react';
import { FileMusic } from 'lucide-react';

interface ScoreThumbProps {
  src: string | null;
  alt: string;
  className?: string;
  /** object-fit for the image; sheet music reads best anchored to the top. */
  fit?: 'cover' | 'contain';
  eager?: boolean;
}

/**
 * IMSLP first-page thumbnail on a plain placeholder while loading, with an icon fallback.
 * Nothing animates: a list of 200 editions used to pulse 200 placeholders every frame.
 */
export const ScoreThumb: React.FC<ScoreThumbProps> = ({
  src,
  alt,
  className = '',
  fit = 'cover',
  eager = false,
}) => {
  const imgRef = useRef<HTMLImageElement | null>(null);
  // Derived from the current src, so a cached image that loads instantly is never reset.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const state: 'loading' | 'ok' | 'error' =
    !src || failedSrc === src ? 'error' : loadedSrc === src ? 'ok' : 'loading';

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (src && img?.complete && img.naturalWidth > 0) setLoadedSrc(src);
  }, [src]);

  return (
    <div className={`relative overflow-hidden bg-white ${className}`}>
      {src && state !== 'error' && (
        <img
          ref={imgRef}
          src={src}
          alt={alt}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailedSrc(src)}
          className={`h-full w-full ${
            fit === 'cover' ? 'object-cover object-top' : 'object-contain'
          } ${state === 'ok' ? '' : 'invisible'}`}
        />
      )}
      {state === 'loading' && (
        <div className="absolute inset-0 bg-[var(--bg-elevated)]" />
      )}
      {state === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[var(--bg-elevated)] text-[var(--text-muted)]">
          <FileMusic className="h-7 w-7 opacity-60" />
          <span className="text-[10px]">No preview</span>
        </div>
      )}
    </div>
  );
};

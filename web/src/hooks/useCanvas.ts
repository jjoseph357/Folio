import { useCallback, useRef, type RefObject } from 'react';

/**
 * A canvas that gives its memory back the moment it leaves the page. Safari keeps the pixels of a
 * canvas that is gone until it happens to clean up, and closes a page that holds too many.
 * Returns where to find the canvas, and the ref to put on it.
 */
export function useCanvas(): [RefObject<HTMLCanvasElement | null>, (el: HTMLCanvasElement) => () => void] {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const attach = useCallback((el: HTMLCanvasElement) => {
    canvas.current = el;
    return () => {
      canvas.current = null;
      el.width = 0;
      el.height = 0;
    };
  }, []);
  return [canvas, attach];
}

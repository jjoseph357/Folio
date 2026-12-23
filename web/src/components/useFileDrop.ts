import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';

/**
 * Whether something being dragged started on this page: selected text, a picture, a page being
 * reordered. It is never a file to import, even where the browser offers a dragged picture as one.
 */
let ownDrag = false;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const listen = (type: string, own: boolean) =>
    window.addEventListener(type, () => (ownDrag = own), { capture: true, passive: true });
  listen('dragstart', true);
  listen('dragend', false);
  // A press can only come once the last drag is over, whether or not the browser said so.
  listen('pointerdown', false);
}

const bringsFiles = (e: DragEvent) => !ownDrag && e.dataTransfer.types.includes('Files');

/** A drag still going reports several times a second. This long without a word, and it is over. */
const SILENT_MS = 1500;

/**
 * Files dropped on a part of the page, and whether to say "drop them here" now.
 *
 * Only files count: on an iPad, selected text can be dragged too. And that message covers
 * everything, so it must never stay behind. A drag doesn't always say that it ended (iPadOS can
 * cancel one without a word), so besides leaving and dropping, a press, a key, the app going
 * away or silence ends it.
 */
export function useFileDrop(onFiles: (files: FileList) => void) {
  const [dragging, setDragging] = useState(false);
  const latest = useRef(onFiles);
  latest.current = onFiles;
  const heardAt = useRef(0);
  /** What the drag went on to last. Leaving anything else is only moving about inside. */
  const over = useRef<EventTarget | null>(null);

  const dropProps = useMemo(() => {
    const heard = (e: DragEvent) => {
      if (!bringsFiles(e)) return;
      // Without this the browser would open the file instead.
      e.preventDefault();
      heardAt.current = performance.now();
      setDragging(true);
    };
    return {
      onDragEnter: (e: DragEvent) => {
        over.current = e.target;
        heard(e);
      },
      onDragOver: heard,
      onDragLeave: (e: DragEvent) => {
        if (e.target === over.current) setDragging(false);
      },
      onDrop: (e: DragEvent) => {
        setDragging(false);
        if (!bringsFiles(e)) return;
        e.preventDefault();
        if (e.dataTransfer.files.length > 0) latest.current(e.dataTransfer.files);
      },
    };
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const stop = () => setDragging(false);
    const ends = ['pointerdown', 'touchstart', 'keydown', 'dragend', 'drop', 'blur', 'pagehide'];
    for (const type of ends) window.addEventListener(type, stop, { capture: true, passive: true });
    document.addEventListener('visibilitychange', stop);
    let timer = 0;
    const listenOn = () => {
      const left = heardAt.current + SILENT_MS - performance.now();
      if (left <= 0) stop();
      else timer = window.setTimeout(listenOn, left);
    };
    listenOn();
    return () => {
      window.clearTimeout(timer);
      for (const type of ends) window.removeEventListener(type, stop, { capture: true });
      document.removeEventListener('visibilitychange', stop);
    };
  }, [dragging]);

  return { dragging, dropProps };
}

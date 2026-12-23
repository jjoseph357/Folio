import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronLeft, FileUp, Loader2, Play, Plus, X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { openPdfPreview, renderPreviewPage } from '../../engine/pdfPreview';
import type { ImslpFileItem } from '../../services/imslpClient';
import { editionTitle } from './format';

interface ImportPreviewProps {
  bytes: Uint8Array;
  fileName: string;
  defaultTitle: string;
  defaultComposer: string;
  edition: ImslpFileItem | null;
  onBack: () => void;
  onChooseAnother: () => void;
  onImport: (title: string, composer: string) => Promise<void>;
  /** Open the whole PDF in Folio's reader without importing it yet. */
  onPlay: (title: string, composer: string) => void;
}

/** Shows every page of the chosen PDF so the user can confirm it before importing. */
export const ImportPreview: React.FC<ImportPreviewProps> = ({
  bytes,
  fileName,
  defaultTitle,
  defaultComposer,
  edition,
  onBack,
  onChooseAnother,
  onImport,
  onPlay,
}) => {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState(defaultTitle);
  const [composer, setComposer] = useState(defaultComposer);
  const [importing, setImporting] = useState(false);
  const [zoomPage, setZoomPage] = useState<number | null>(null);

  // Render pages one at a time so a 200-page score doesn't stall the UI.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const enqueue = useCallback((job: () => Promise<void>) => {
    queue.current = queue.current.then(job, job).catch(() => undefined);
    return queue.current;
  }, []);

  useEffect(() => {
    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    setDoc(null);
    setError(null);
    openPdfPreview(bytes)
      .then((d) => {
        opened = d;
        if (cancelled) d.destroy();
        else setDoc(d);
      })
      .catch(() => {
        if (!cancelled) setError('This file could not be opened as a PDF.');
      });
    return () => {
      cancelled = true;
      opened?.destroy();
    };
  }, [bytes]);

  useEffect(() => setTitle(defaultTitle), [defaultTitle]);
  useEffect(() => setComposer(defaultComposer), [defaultComposer]);

  const pageCount = doc?.numPages ?? 0;
  const expected = edition?.pageCount ?? null;
  const mismatch = doc !== null && expected !== null && Math.abs(expected - pageCount) > 1;

  const handleImport = async () => {
    setImporting(true);
    setError(null);
    try {
      await onImport(title.trim() || defaultTitle || fileName, composer.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import PDF');
      setImporting(false);
    }
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-5 pt-3 pb-3.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> Back
          </button>
          <button
            type="button"
            onClick={onChooseAnother}
            className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <FileUp className="h-3.5 w-3.5" /> Choose a different file
          </button>
        </div>

        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold">Review the full score before importing</h2>
          <p className="text-[11px] text-[var(--text-muted)]">
            Skim every page here, or play it in Folio's reader first — it's only added to your
            library when you import.
          </p>
          <p className="truncate text-[11px] text-[var(--text-muted)]">
            {fileName}
            {doc ? ` · ${pageCount} page${pageCount === 1 ? '' : 's'}` : ''}
            {edition ? ` · ${editionTitle(edition)}` : ''}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto_auto]">
          <label className="flex flex-col gap-1 text-[11px] font-medium text-[var(--text-muted)]">
            Title
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px] font-medium text-[var(--text-muted)]">
            Composer
            <input
              value={composer}
              onChange={(e) => setComposer(e.target.value)}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
          </label>
          <button
            type="button"
            onClick={() => onPlay(title.trim() || defaultTitle || fileName, composer.trim())}
            disabled={!doc || importing}
            className="inline-flex items-center justify-center gap-1.5 self-end rounded-xl bg-[var(--bg-elevated)] px-4 py-2.5 text-xs font-semibold hover:opacity-85 disabled:opacity-40"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            Play in Folio
          </button>
          <button
            type="button"
            onClick={handleImport}
            disabled={!doc || importing}
            className="inline-flex items-center justify-center gap-1.5 self-end rounded-xl bg-[var(--accent)] px-4 py-2.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
          >
            {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            Import to Library
          </button>
        </div>

        {mismatch && (
          <div className="flex items-start gap-2 rounded-xl bg-amber-500/12 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
            This PDF has {pageCount} pages but the edition you picked lists {expected}. Make sure
            it's the right file.
          </div>
        )}
        {error && (
          <div className="rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">{error}</div>
        )}
      </div>

      <div className="mb-4 min-h-0 flex-1 overflow-y-auto px-5 pt-4">
        {!doc && !error ? (
          <div className="flex items-center justify-center py-14 text-xs text-[var(--text-muted)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Opening PDF…
          </div>
        ) : doc ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {Array.from({ length: pageCount }, (_, i) => (
              <PageTile
                key={i}
                doc={doc}
                pageNumber={i + 1}
                enqueue={enqueue}
                onOpen={() => setZoomPage(i + 1)}
              />
            ))}
          </div>
        ) : null}
      </div>

      {doc && zoomPage !== null && (
        <PageZoom
          doc={doc}
          pageNumber={zoomPage}
          pageCount={pageCount}
          onChange={setZoomPage}
          onClose={() => setZoomPage(null)}
        />
      )}
    </div>
  );
};

const TILE_PX = 420;

const PageTile: React.FC<{
  doc: PDFDocumentProxy;
  pageNumber: number;
  enqueue: (job: () => Promise<void>) => Promise<void>;
  onOpen: () => void;
}> = ({ doc, pageNumber, enqueue, onOpen }) => {
  const holder = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendered, setRendered] = useState(false);
  const [aspect, setAspect] = useState(3 / 4);

  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    let done = false;
    const io = new IntersectionObserver(
      (entries) => {
        if (done || !entries.some((e) => e.isIntersecting)) return;
        done = true;
        io.disconnect();
        enqueue(async () => {
          const canvas = canvasRef.current;
          if (!canvas) return;
          await renderPreviewPage(doc, pageNumber, canvas, TILE_PX);
          setAspect(canvas.width / Math.max(1, canvas.height));
          setRendered(true);
        });
      },
      { rootMargin: '400px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [doc, pageNumber, enqueue]);

  return (
    <button
      ref={holder}
      type="button"
      onClick={onOpen}
      className="group flex flex-col gap-1 text-left"
      aria-label={`Page ${pageNumber}`}
    >
      <div
        className="relative w-full overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-white transition-colors group-hover:border-[var(--accent)]"
        style={{ aspectRatio: String(aspect) }}
      >
        <canvas ref={canvasRef} className="h-full w-full" />
        {!rendered && (
          <div className="absolute inset-0 animate-pulse bg-[var(--bg-elevated)]" />
        )}
      </div>
      <span className="text-center text-[10px] text-[var(--text-muted)] tabular-nums">
        {pageNumber}
      </span>
    </button>
  );
};

const PageZoom: React.FC<{
  doc: PDFDocumentProxy;
  pageNumber: number;
  pageCount: number;
  onChange: (page: number) => void;
  onClose: () => void;
}> = ({ doc, pageNumber, pageCount, onChange, onClose }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const px = Math.min(2000, Math.round(1100 * (window.devicePixelRatio || 1)));
    renderPreviewPage(doc, pageNumber, canvas, px)
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [doc, pageNumber]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowLeft' && pageNumber > 1) onChange(pageNumber - 1);
      else if (e.key === 'ArrowRight' && pageNumber < pageCount) onChange(pageNumber + 1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pageNumber, pageCount, onChange, onClose]);

  return (
    <div className="absolute inset-0 z-20 flex flex-col rounded-b-[17px] bg-[var(--bg-elevated)]">
      <div className="flex items-center justify-between px-4 py-2.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={pageNumber <= 1}
            onClick={() => onChange(pageNumber - 1)}
            className="rounded-full px-2.5 py-1 text-xs font-semibold hover:bg-[var(--bg-surface)] disabled:opacity-30"
          >
            ‹ Prev
          </button>
          <span className="text-xs tabular-nums">
            Page {pageNumber} / {pageCount}
          </span>
          <button
            type="button"
            disabled={pageNumber >= pageCount}
            onClick={() => onChange(pageNumber + 1)}
            className="rounded-full px-2.5 py-1 text-xs font-semibold hover:bg-[var(--bg-surface)] disabled:opacity-30"
          >
            Next ›
          </button>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close page"
          className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-surface)] pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="relative mb-4 min-h-0 flex-1 overflow-auto px-4">
        <canvas
          ref={canvasRef}
          className="mx-auto block max-h-full max-w-full rounded-md bg-white shadow-lg"
        />
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-[var(--text-muted)]" />
          </div>
        )}
      </div>
    </div>
  );
};

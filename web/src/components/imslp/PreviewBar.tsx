import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Eye, FileUp, Loader2, Plus, X } from 'lucide-react';
import type { ImslpFileItem } from '../../services/imslpClient';

interface PreviewBarProps {
  kind: 'sample' | 'full';
  edition: ImslpFileItem | null;
  samplePages?: number;
  importing: boolean;
  error: string | null;
  onImport: () => void;
  onLoadFullPdf: (file: File) => void;
}

/**
 * Sits in the reader's toolbar while an IMSLP score is being tried out: a small button that
 * marks the piece as not yet in the library. A sample opens a panel with the full-PDF options;
 * a full PDF imports in one tap. Nothing covers the music unless the panel is open.
 */
export const PreviewBar: React.FC<PreviewBarProps> = ({
  kind,
  edition,
  samplePages = 1,
  importing,
  error,
  onImport,
  onLoadFullPdf,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // A new error opens the panel so it's seen; it can still be closed.
  const [prevError, setPrevError] = useState(error);
  if (prevError !== error) {
    setPrevError(error);
    if (error) setOpen(true);
  }
  const showPanel = open;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const total = edition?.pageCount ?? null;
  const shown = samplePages > 1 ? 'Page 1 and a sample page' : 'Page 1';
  const chipLabel = kind === 'sample' ? 'Sample' : 'Import';

  return (
    <div ref={rootRef} onPointerDown={(e) => e.stopPropagation()}>
      {kind === 'sample' ? (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={showPanel}
          title="IMSLP sample preview: not in your library"
          className="inline-flex h-8 items-center gap-1 rounded-full border border-[var(--accent)]/70 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--accent)] hover:bg-[var(--bg-elevated)]"
        >
          <Eye className="h-3.5 w-3.5" />
          {chipLabel}
        </button>
      ) : (
        <button
          type="button"
          onClick={onImport}
          disabled={importing}
          title="Import this score to your library"
          className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 text-[11px] font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50"
        >
          {importing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Plus className="h-3.5 w-3.5" />
          )}
          {chipLabel}
        </button>
      )}

      {showPanel && (
        <div className="fixed top-[calc(var(--safe-top)+60px)] left-1/2 z-[45] w-[min(94vw,420px)] -translate-x-1/2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-[var(--text-primary)] shadow-2xl">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold">
                {kind === 'sample' ? 'IMSLP sample preview' : 'IMSLP preview'}
              </p>
              <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                {kind === 'sample'
                  ? `${shown}${total ? ` of ${total}` : ''}. IMSLP only shares the full PDF after its human check, so download it there and play it here.`
                  : 'Not in your library yet. Annotations and layout come with it when you import.'}
              </p>
              {error && <p className="mt-1 text-[11px] text-red-500">{error}</p>}
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="-mt-1 -mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] pointer-coarse:h-11 pointer-coarse:w-11"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {kind === 'sample' && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {edition && (
                <a
                  href={edition.directUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-xl bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px] font-semibold hover:opacity-85"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Full PDF on IMSLP
                </a>
              )}
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-fg)] hover:opacity-90"
              >
                <FileUp className="h-3.5 w-3.5" />
                Play downloaded PDF
              </button>
            </div>
          )}
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) {
            setOpen(false);
            onLoadFullPdf(file);
          }
        }}
      />
    </div>
  );
};

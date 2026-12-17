import React, { useRef, useState } from 'react';
import { ChevronDown, ExternalLink, Eye, FileUp, Loader2, Plus } from 'lucide-react';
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
 * Floats over the reader while an IMSLP score is being tried out, so it's clear the
 * piece isn't in the library yet and importing (or getting the full PDF) is one tap away.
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
  const [collapsed, setCollapsed] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const total = edition?.pageCount ?? null;
  const sampleLabel = samplePages > 1 ? 'Page 1 and a sample page' : 'Page 1';
  const detail =
    kind === 'sample'
      ? `${sampleLabel}${total ? ` of ${total}` : ''} · get the full PDF from IMSLP to play every page`
      : 'Not in your library yet · annotations and layout come with it when you import';

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        className="fixed top-[calc(env(safe-area-inset-top)+60px)] right-3 z-[35] inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-semibold shadow-lg"
      >
        <Eye className="h-3.5 w-3.5 text-[var(--accent)]" />
        IMSLP preview
      </button>
    );
  }

  return (
    <div className="fixed top-[calc(env(safe-area-inset-top)+60px)] left-1/2 z-[35] w-[min(96vw,720px)] -translate-x-1/2 rounded-2xl border border-[var(--accent)]/60 bg-[var(--bg-surface)]/95 px-3 py-2.5 shadow-xl backdrop-blur">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <Eye className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
          <div className="min-w-0">
            <p className="text-xs font-semibold">
              {kind === 'sample' ? 'IMSLP sample preview' : 'IMSLP preview'}
            </p>
            <p className="text-[11px] leading-snug text-[var(--text-muted)]">{detail}</p>
            {error && <p className="text-[11px] text-red-500">{error}</p>}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {kind === 'sample' ? (
            <>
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
            </>
          ) : (
            <button
              type="button"
              onClick={onImport}
              disabled={importing}
              className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50"
            >
              {importing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              Import to Library
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            aria-label="Minimize preview bar"
            title="Minimize"
            className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onLoadFullPdf(file);
        }}
      />
    </div>
  );
};

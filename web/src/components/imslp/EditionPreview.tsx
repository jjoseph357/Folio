import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Play,
  Star,
  Upload,
  X,
} from 'lucide-react';
import type { ImslpFileItem } from '../../services/imslpClient';
import { editionTitle } from './format';
import { ScoreThumb } from './ScoreThumb';

interface EditionPreviewProps {
  file: ImslpFileItem;
  workTitle: string;
  position: number;
  count: number;
  onPrev?: () => void;
  onNext?: () => void;
  onClose: () => void;
  onImport: () => void;
  onPlay: () => void;
}

/** Full-height look at an edition's first page (and sample page), with details and actions. */
export const EditionPreview: React.FC<EditionPreviewProps> = ({
  file: f,
  workTitle,
  position,
  count,
  onPrev,
  onNext,
  onClose,
  onImport,
  onPlay,
}) => {
  const [showSample, setShowSample] = useState(false);

  useEffect(() => {
    setShowSample(false);
  }, [f.fileName]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Close this overlay instead of the whole dialog.
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowLeft' && onPrev) {
        onPrev();
      } else if (e.key === 'ArrowRight' && onNext) {
        onNext();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, onPrev, onNext]);

  const details: Array<[string, string | null]> = [
    ['Section', [f.section, f.arrangement].filter(Boolean).join(' · ') || null],
    ['Editor', f.editor],
    ['Arranger', f.arranger],
    ['Publisher', f.publisher],
    ['Pages', f.pagesLabel],
    ['File size', f.sizeLabel],
    ['IMSLP #', f.imslpId],
  ];

  const imageSrc = showSample && f.previewUrl ? f.previewUrl : f.thumbUrl;

  return (
    <div
      role="dialog"
      aria-label={`Preview of ${editionTitle(f)}`}
      className="absolute inset-0 z-20 flex flex-col rounded-b-[17px] bg-[var(--bg-surface)] md:flex-row"
    >
      {/* Page image (rounded where it meets the window's corners: the window doesn't clip) */}
      <div className="relative flex min-h-0 flex-1 flex-col bg-[var(--bg-elevated)] md:rounded-bl-[17px]">
        <div className="flex items-center justify-between gap-2 px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> All editions
          </button>
          {f.previewUrl && (
            <div className="flex items-center gap-0.5 rounded-full bg-[var(--bg-surface)] p-0.5 text-[11px]">
              {(
                [
                  [false, 'First page'],
                  [true, 'Sample page'],
                ] as Array<[boolean, string]>
              ).map(([val, label]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setShowSample(val)}
                  className={`rounded-full px-2.5 py-0.5 font-semibold ${
                    showSample === val
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {position} / {count}
          </span>
        </div>
        <div className="relative min-h-0 flex-1 px-4 pb-4">
          <ScoreThumb
            key={imageSrc ?? 'none'}
            src={imageSrc}
            alt={`${showSample ? 'Sample page' : 'First page'} of ${workTitle}`}
            fit="contain"
            eager
            className="h-full w-full rounded-lg !bg-transparent"
          />
          {onPrev && (
            <button
              type="button"
              aria-label="Previous edition"
              onClick={onPrev}
              className="absolute top-1/2 left-6 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          {onNext && (
            <button
              type="button"
              aria-label="Next edition"
              onClick={onNext}
              className="absolute top-1/2 right-6 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          )}
        </div>
      </div>

      {/* Details & actions */}
      <div className="mb-4 flex max-h-[46%] w-full shrink-0 flex-col border-t border-[var(--border-subtle)] md:max-h-none md:w-[340px] md:border-t-0 md:border-l">
        <div className="flex shrink-0 items-center justify-between gap-2 py-2 pr-2 pl-5">
          <div className="min-w-0">
            <h3 className="text-sm leading-snug font-semibold">{editionTitle(f)}</h3>
            <p className="truncate text-xs text-[var(--text-muted)]">{workTitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] pointer-coarse:h-11 pointer-coarse:w-11"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="folio-window-body flex flex-1 flex-col gap-3 px-5 pt-1 pb-1">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className="inline-flex items-center gap-1 font-semibold">
              <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
              {f.downloads.toLocaleString()} downloads
            </span>
            {f.rating !== null && f.ratingCount > 0 ? (
              <span className="inline-flex items-center gap-1">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                {f.rating.toFixed(1)}
                <span className="text-[var(--text-muted)]">({f.ratingCount})</span>
              </span>
            ) : (
              <span className="text-[var(--text-muted)]">Unrated</span>
            )}
          </div>

          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
            {details
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <React.Fragment key={k}>
                  <dt className="text-[var(--text-muted)]">{k}</dt>
                  <dd className="min-w-0 break-words">{v}</dd>
                </React.Fragment>
              ))}
          </dl>

          <div className="mt-auto flex flex-col gap-2 pt-2">
            <a
              href={f.directUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open full score on IMSLP
            </a>
            {f.thumbUrl && (
              <button
                type="button"
                onClick={onPlay}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-2.5 text-xs font-semibold hover:opacity-85"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Play in Folio
              </button>
            )}
            <button
              type="button"
              onClick={onImport}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-2.5 text-xs font-semibold hover:opacity-85"
            >
              <Upload className="h-3.5 w-3.5" />
              Import downloaded PDF
            </button>
            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
              <span className="font-semibold">Play in Folio</span> opens the pages IMSLP shows
              publicly (page 1 and any sample page). For every page, open the full score on
              IMSLP (it asks for a one-time human check), save the PDF, then choose{' '}
              <span className="font-semibold">Import downloaded PDF</span> or drop it here — you
              can play all of it in Folio before it's added to your library.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

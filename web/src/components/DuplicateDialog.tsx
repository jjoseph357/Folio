import React, { useEffect, useRef } from 'react';
import { Copy } from 'lucide-react';
import { useScoreThumbnail } from '../hooks/useScoreThumbnail';
import type { ScoreRecord } from '../types/score';

export type DuplicateChoice = 'open' | 'import' | 'skip';

export interface DuplicateAsk {
  /** The library score with the same PDF. */
  existing: ScoreRecord;
  /** Name of what's being imported, as the user knows it. */
  incomingTitle: string;
  /** Part of a multi-file import: offer Skip instead of opening the existing score. */
  batch: boolean;
}

interface DuplicateDialogProps {
  ask: DuplicateAsk | null;
  onChoose: (choice: DuplicateChoice) => void;
}

/** Asked when an import is exactly the same PDF as a score already in the library. */
export const DuplicateDialog: React.FC<DuplicateDialogProps> = ({ ask, onChoose }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const choiceRef = useRef<DuplicateChoice>('skip');
  const picture = useScoreThumbnail(ask?.existing.id, ask?.existing.thumbnailDataUrl);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (ask && !dialog.open) {
      choiceRef.current = 'skip';
      dialog.showModal();
    } else if (!ask && dialog.open) {
      dialog.close();
    }
  }, [ask]);

  // Every way out (a button, Esc, the backdrop) ends in one close event, answered once.
  const choose = (choice: DuplicateChoice) => {
    choiceRef.current = choice;
    dialogRef.current?.close();
  };

  const existing = ask?.existing;
  const sameName =
    !!existing && !!ask && existing.title.trim().toLowerCase() === ask.incomingTitle.trim().toLowerCase();

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="duplicate-title"
      onClose={() => onChoose(choiceRef.current)}
      className="folio-dialog !max-w-[min(92vw,420px)]"
    >
      {ask && existing && (
        <div className="flex flex-col gap-4 p-6">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/15 text-[var(--accent)]">
              <Copy className="h-5 w-5" />
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <h1 id="duplicate-title" className="text-base font-semibold">
                Already in your library
              </h1>
              <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                {sameName
                  ? `You already have this exact PDF.`
                  : `You already have this exact PDF, as "${existing.title}".`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 rounded-xl bg-[var(--bg-canvas)] p-2.5">
            {picture ? (
              <img
                src={picture}
                alt=""
                className="h-16 w-12 shrink-0 rounded-md bg-white object-cover"
              />
            ) : (
              <div className="h-16 w-12 shrink-0 rounded-md bg-[var(--bg-elevated)]" />
            )}
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-semibold">{existing.title}</span>
              {existing.composer && (
                <span className="truncate text-xs text-[var(--text-muted)]">{existing.composer}</span>
              )}
              <span className="text-[11px] text-[var(--text-muted)]">
                {existing.pageCount} page{existing.pageCount === 1 ? '' : 's'} · added{' '}
                {new Date(existing.addedAt).toLocaleDateString()}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => choose('skip')}
              className={
                ask.batch
                  ? 'rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90'
                  : 'rounded-xl bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold hover:opacity-85'
              }
              autoFocus={ask.batch}
            >
              {ask.batch ? 'Skip' : 'Cancel'}
            </button>
            <button
              type="button"
              onClick={() => choose('import')}
              className="rounded-xl bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold hover:opacity-85"
            >
              Import anyway
            </button>
            {!ask.batch && (
              <button
                type="button"
                autoFocus
                onClick={() => choose('open')}
                className="rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90"
              >
                Open it
              </button>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
};

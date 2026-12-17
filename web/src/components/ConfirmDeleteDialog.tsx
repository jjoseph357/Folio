import React, { useEffect, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { ScoreRecord } from '../types/score';

interface ConfirmDeleteDialogProps {
  scores: ScoreRecord[];
  onConfirm: (ids: string[]) => void;
  onCancel: () => void;
}

export const ConfirmDeleteDialog: React.FC<ConfirmDeleteDialogProps> = ({
  scores,
  onConfirm,
  onCancel,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const open = scores.length > 0;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const totalAnnotations = scores.reduce(
    (sum, s) => sum + s.annotations.strokes.length + s.annotations.stickers.length,
    0,
  );

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="confirm-delete-title"
      onClose={onCancel}
      className="folio-dialog !max-w-[min(92vw,440px)]"
    >
      {open && (
        <div className="flex flex-col gap-4 p-6">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-500/15 text-red-500">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="flex flex-col gap-1">
              <h1 id="confirm-delete-title" className="text-base font-semibold">
                {scores.length === 1
                  ? `Delete "${scores[0].title}"?`
                  : `Delete ${scores.length} scores?`}
              </h1>
              <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                This permanently removes the PDF{scores.length > 1 ? 's' : ''}
                {totalAnnotations > 0
                  ? `, ${totalAnnotations} annotation mark${totalAnnotations === 1 ? '' : 's'},`
                  : ''}{' '}
                and any practice history from this device. This cannot be undone.
              </p>
            </div>
          </div>

          {scores.length > 1 && (
            <ul className="max-h-32 overflow-y-auto rounded-xl bg-[var(--bg-canvas)] px-3.5 py-2 text-xs text-[var(--text-muted)]">
              {scores.map((s) => (
                <li key={s.id} className="truncate py-0.5">
                  • {s.title}
                </li>
              ))}
            </ul>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              autoFocus
              onClick={onCancel}
              className="rounded-xl bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold hover:opacity-85"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onConfirm(scores.map((s) => s.id))}
              className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
            >
              {scores.length === 1 ? 'Delete Score' : `Delete ${scores.length} Scores`}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
};

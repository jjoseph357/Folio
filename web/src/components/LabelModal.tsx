import React, { useEffect, useRef, useState } from 'react';
import { ListMusic, Tag, X } from 'lucide-react';

/** A playlist or a tag, to rename or delete. A tag has no id but its own name. */
export interface LibraryLabel {
  kind: 'playlist' | 'tag';
  id: string;
  name: string;
  count: number;
}

interface LabelModalProps {
  label: LibraryLabel | null;
  /** Asks to delete it straight away, without the name to change first. */
  toDelete?: boolean;
  /** Every label of the same kind: a name already in use joins the two. */
  all: readonly { id: string; name: string }[];
  onRename: (label: LibraryLabel, name: string) => void;
  onDelete: (label: LibraryLabel) => void;
  onClose: () => void;
}

const scoresIn = (n: number) => (n === 1 ? '1 score' : `${n} scores`);
const BUTTON =
  'inline-flex min-h-10 items-center justify-center rounded-full px-4 text-xs font-semibold disabled:opacity-40 pointer-coarse:min-h-11';

/** Renames or deletes one playlist or tag. */
export const LabelModal: React.FC<LabelModalProps> = ({ label, toDelete = false, all, onRename, onDelete, onClose }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [name, setName] = useState('');
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!label) {
      if (dialog.open) dialog.close();
      return;
    }
    setName(label.name);
    setAsked(false);
    if (!dialog.open) dialog.showModal();
    requestAnimationFrame(() => inputRef.current?.select());
  }, [label]);

  const deleting = toDelete || asked;
  const typed = name.trim().replace(/\s+/g, ' ');
  const key = typed.toLowerCase();
  const joins = label ? all.find((o) => o.id !== label.id && o.name.trim().toLowerCase() === key) : undefined;
  const kind = label?.kind ?? 'tag';
  const Icon = kind === 'tag' ? Tag : ListMusic;

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="label-modal-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,400px)]"
    >
      {label && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!typed) return;
            if (typed !== label.name) onRename(label, typed);
            onClose();
          }}
          className="flex flex-col gap-3 p-5"
        >
          <div className="flex items-center gap-2">
            <Icon className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
            <h1 id="label-modal-title" className="min-w-0 flex-1 text-sm font-semibold">
              {deleting ? 'Delete' : 'Rename or Delete'} {kind === 'tag' ? 'Tag' : 'Playlist'}
            </h1>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              title="Close"
              className="-my-2 -mr-2 flex h-9 w-9 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] pointer-coarse:h-11 pointer-coarse:w-11"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>

          {!deleting && (
            <>
              <input
                ref={inputRef}
                type="text"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={kind === 'tag' ? 40 : 60}
                aria-label={kind === 'tag' ? 'Tag name' : 'Playlist name'}
                aria-describedby="label-modal-note"
                enterKeyHint="done"
                autoComplete="off"
                className="min-h-11 rounded-xl bg-[var(--bg-elevated)] px-3 text-base outline-none focus:ring-2 focus:ring-[var(--accent)] sm:text-sm"
              />
              <p id="label-modal-note" aria-live="polite" className="text-xs text-[var(--text-muted)]">
                {joins
                  ? `You already have “${joins.name}”. The two become one.`
                  : label.count === 0
                    ? kind === 'tag'
                      ? 'No score has it.'
                      : 'No scores in it.'
                    : kind === 'tag'
                      ? `Changes on ${scoresIn(label.count)}.`
                      : `${scoresIn(label.count)} in it.`}
              </p>
            </>
          )}

          {deleting ? (
            <div role="group" aria-label="Delete?" className="flex flex-wrap items-center justify-end gap-2">
              <p className="min-w-0 flex-1 basis-full pb-1 text-sm">
                Delete “{label.name}”?{' '}
                {label.count > 0 &&
                  `${kind === 'tag' ? `It comes off ${scoresIn(label.count)}.` : `It has ${scoresIn(label.count)}.`} The scores stay in your library.`}
              </p>
              <button type="button" autoFocus onClick={toDelete ? onClose : () => setAsked(false)} className={`${BUTTON} hover:bg-[var(--bg-elevated)]`}>
                Keep It
              </button>
              <button
                type="button"
                onClick={() => {
                  onDelete(label);
                  onClose();
                }}
                className={`${BUTTON} bg-red-700 text-white hover:bg-red-800`}
              >
                Delete
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAsked(true)}
                className={`${BUTTON} mr-auto -ml-2 px-3 text-[light-dark(#b91c1c,#f87171)] hover:bg-[var(--bg-elevated)]`}
              >
                Delete…
              </button>
              <button type="button" onClick={onClose} className={`${BUTTON} hover:bg-[var(--bg-elevated)]`}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={!typed}
                className={`${BUTTON} bg-[var(--accent)] text-[var(--accent-fg)]`}
              >
                {joins ? 'Join Them' : 'Rename'}
              </button>
            </div>
          )}
        </form>
      )}
    </dialog>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { ListMusic, Pencil, Plus, Tag, Trash2, X } from 'lucide-react';
import type { LibraryLabel } from './LabelModal';

type LabelKind = LibraryLabel['kind'];

interface LabelsModalProps {
  /** Which list is shown; null closes the window. */
  kind: LabelKind | null;
  tags: readonly LibraryLabel[];
  playlists: readonly LibraryLabel[];
  onKind: (kind: LabelKind) => void;
  onCreate: (kind: LabelKind, name: string) => void | Promise<void>;
  onRename: (label: LibraryLabel) => void;
  onDelete: (label: LibraryLabel) => void;
  onClose: () => void;
}

const nameKey = (name: string) => name.trim().toLowerCase();
const ROW_BUTTON =
  'inline-flex min-h-11 items-center rounded-xl hover:bg-[var(--bg-elevated)] focus-visible:bg-[var(--bg-elevated)]';

/** Every tag and every playlist, to add, rename and delete. */
export const LabelsModal: React.FC<LabelsModalProps> = ({
  kind,
  tags,
  playlists,
  onKind,
  onCreate,
  onRename,
  onDelete,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const tabRef = useRef<HTMLButtonElement | null>(null);
  const [text, setText] = useState('');
  const [added, setAdded] = useState('');
  const open = kind !== null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!open) {
      if (dialog.open) dialog.close();
      return;
    }
    if (!dialog.open) dialog.showModal();
    // Type straight away with a keyboard; on touch, don't throw the on-screen keyboard up.
    if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    setText('');
    setAdded('');
  }, [kind]);

  const labels = kind === 'playlist' ? playlists : tags;
  const typed = text.trim().replace(/\s+/g, ' ');
  const key = nameKey(typed);
  // Typing also finds, as in the Tag and Playlist menus.
  const shown = key ? labels.filter((l) => nameKey(l.name).includes(key)) : labels;
  const exact = key ? labels.find((l) => nameKey(l.name) === key) : undefined;
  const noun = kind === 'playlist' ? 'playlist' : 'tag';

  // The one just added comes into view, wherever the list puts it.
  useEffect(() => {
    if (!added) return;
    const at = labels.findIndex((l) => nameKey(l.name) === nameKey(added));
    listRef.current?.children[at]?.scrollIntoView({ block: 'nearest' });
  }, [added, labels]);

  // The row that opened "Delete" is gone: the keyboard carries on from the top of the window.
  const count = useRef(labels.length);
  useEffect(() => {
    const fewer = labels.length < count.current;
    count.current = labels.length;
    if (!fewer || !open) return;
    const frame = requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body || at === dialogRef.current) tabRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [labels.length, open]);

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    if (!kind || !typed || exact) return;
    void onCreate(kind, typed);
    setAdded(typed);
    setText('');
  };

  const tab = (of: LabelKind, title: string, n: number) => (
    <button
      ref={kind === of ? tabRef : undefined}
      type="button"
      aria-pressed={kind === of}
      onClick={() => onKind(of)}
      className={`flex min-h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold pointer-coarse:min-h-11 ${
        kind === of ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : 'bg-[var(--bg-elevated)] hover:opacity-85'
      }`}
    >
      {of === 'tag' ? <Tag className="h-3.5 w-3.5" aria-hidden /> : <ListMusic className="h-3.5 w-3.5" aria-hidden />}
      {title} ({n})
    </button>
  );

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="labels-modal-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,440px)]"
    >
      {open && (
        // One height for both lists and any search: nothing moves under a finger.
        <div className="flex h-[min(85dvh,600px)] flex-col gap-3 p-5 pb-3">
          <div className="flex items-center gap-2">
            <h1 id="labels-modal-title" className="min-w-0 flex-1 text-base font-semibold">
              Tags & Playlists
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

          <div role="group" aria-label="What to edit" className="grid grid-cols-2 gap-2">
            {tab('tag', 'Tags', tags.length)}
            {tab('playlist', 'Playlists', playlists.length)}
          </div>

          <form onSubmit={add} className="flex gap-2">
            <input
              ref={inputRef}
              type="text"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setAdded('');
              }}
              maxLength={kind === 'tag' ? 40 : 60}
              placeholder={`New ${noun}`}
              aria-label={`New ${noun}`}
              aria-describedby="labels-modal-note"
              enterKeyHint="done"
              autoComplete="off"
              className="min-h-11 min-w-0 flex-1 rounded-xl bg-[var(--bg-elevated)] px-3 text-base outline-none placeholder:text-[var(--text-muted)] focus:ring-2 focus:ring-[var(--accent)] sm:text-sm"
            />
            <button
              type="submit"
              disabled={!typed || !!exact}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden /> Add
            </button>
          </form>
          <p id="labels-modal-note" aria-live="polite" className="min-h-8 text-xs text-[var(--text-muted)]">
            {exact
              ? `You already have “${exact.name}”.`
              : added
                ? `Added “${added}”. Now choose Select in the library and pick scores for it.`
                : kind === 'tag'
                  ? 'To put a tag on scores, choose Select in the library, or a score’s “…” menu.'
                  : 'To put scores in a playlist, choose Select in the library, or a score’s “…” menu.'}
          </p>

          <ul
            ref={listRef}
            aria-label={kind === 'tag' ? 'Your tags' : 'Your playlists'}
            className="-mx-2 min-h-24 flex-1 overflow-y-auto overscroll-contain"
          >
            {shown.map((label) => (
              <li key={label.id} className="flex items-center">
                <button
                  type="button"
                  onClick={() => onRename(label)}
                  title={`Rename this ${noun}`}
                  aria-label={`Rename the ${noun} ${label.name}, ${label.count === 1 ? '1 score' : `${label.count} scores`}`}
                  className={`${ROW_BUTTON} min-w-0 flex-1 gap-2 px-2 py-1.5 text-left`}
                >
                  <span className="min-w-0 flex-1 text-sm font-medium break-words">{label.name}</span>
                  <span className="shrink-0 text-xs text-[var(--text-muted)] tabular-nums">
                    {label.count === 0 ? 'No scores' : label.count === 1 ? '1 score' : `${label.count} scores`}
                  </span>
                  <Pencil className="mx-1 h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(label)}
                  title={`Delete this ${noun}`}
                  aria-label={`Delete the ${noun} ${label.name}`}
                  className={`${ROW_BUTTON} w-11 shrink-0 justify-center text-[light-dark(#b91c1c,#f87171)]`}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </li>
            ))}
            {shown.length === 0 && (
              <li className="px-2 py-6 text-center text-xs text-[var(--text-muted)]">
                {key ? `No ${noun} by that name yet.` : `No ${noun}s yet.`}
              </li>
            )}
          </ul>
        </div>
      )}
    </dialog>
  );
};

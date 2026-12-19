import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, Loader2, Send, Share2, Users, X } from 'lucide-react';
import type { ScoreRecord } from '../types/score';
import {
  exportScoresPackage,
  formatBackupBytes,
  type LibraryExportResult,
} from '../services/libraryBackup';
import {
  forwardTransfer,
  loadFriendNotes,
  sendPackageToFriend,
  TransferGoneError,
  type FriendView,
  type LocalIdentity,
  type TransferProgress,
  PRESENCE_DOT,
  PRESENCE_LABEL,
  presenceOf,
} from '../services/socialClient';
import { FriendListFooter, FriendSearchBox, friendRowStyle, useFriendList } from './FriendList';
import { canShareFileType, shareLabel, triggerDownload } from '../utils/shareSupport';

type Package = LibraryExportResult & { pageCount: number };

type SendState =
  | { status: 'sending'; done: number; total: number }
  | { status: 'sent' }
  | { status: 'error'; message: string };

interface BulkShareDialogProps {
  open: boolean;
  scores: ScoreRecord[];
  /** "Send your library" instead of "Share 12 scores". */
  wholeLibrary?: boolean;
  serverOnline: boolean;
  identity: LocalIdentity;
  friends: FriendView[];
  onOpenFriends: () => void;
  onToast: (message: string) => void;
  onClose: () => void;
}

/**
 * Where to send several scores at once: straight to a friend's Folio, the share sheet (where
 * the device can share the file), or one file to save. Always one package, never a file each.
 */
export const BulkShareDialog: React.FC<BulkShareDialogProps> = ({
  open,
  scores,
  wholeLibrary = false,
  serverOnline,
  identity,
  friends,
  onOpenFriends,
  onToast,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [packing, setPacking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sends, setSends] = useState<Record<string, SendState>>({});
  const aborts = useRef(new Map<string, AbortController>());
  // The package is built once per set of scores and reused for every way of sending it.
  const pkgRef = useRef<{ key: string; pkg: Promise<Package> } | null>(null);
  const [pkgInfo, setPkgInfo] = useState<Package | null>(null);
  // The scores are uploaded once. Friends chosen while that's under way wait for it (and show
  // its progress), then get a copy of it in a moment; so do friends chosen after.
  const uploadRef = useRef<{
    key: string;
    id: Promise<string>;
    progress: TransferProgress | null;
    watchers: Set<string>;
  } | null>(null);

  const key = useMemo(() => scores.map((s) => s.id).join(','), [scores]);
  const canShareSheet = useMemo(
    () => canShareFileType('scores.foliolib', 'application/octet-stream'),
    [],
  );
  const anySending = Object.values(sends).some((s) => s.status === 'sending');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setError(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // A different set of scores starts fresh (but never while something is still sending).
  useEffect(() => {
    if (!open || pkgRef.current?.key === key || anySending) return;
    pkgRef.current = null;
    uploadRef.current = null;
    setPkgInfo(null);
    setSends({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key]);

  const getPackage = (): Promise<Package> => {
    if (pkgRef.current?.key === key) return pkgRef.current.pkg;
    const pkg = exportScoresPackage(scores, setPacking)
      .then((p) => {
        setPkgInfo(p);
        return p;
      })
      .finally(() => setPacking(null));
    pkg.catch(() => {
      if (pkgRef.current?.pkg === pkg) pkgRef.current = null;
    });
    pkgRef.current = { key, pkg };
    return pkg;
  };

  const count = scores.length;
  const heading = wholeLibrary
    ? 'Send your library'
    : `Share ${count} score${count === 1 ? '' : 's'}`;
  const notes = useMemo(() => (open ? loadFriendNotes() : {}), [open]);
  const list = useFriendList(friends, open, notes);
  const friendName = (f: FriendView) => f.displayName.trim() || f.friendCode;

  /** Resolves when the signal is aborted (never rejects). */
  const whenAborted = (signal: AbortSignal) =>
    new Promise<'aborted'>((resolve) => {
      if (signal.aborted) resolve('aborted');
      else signal.addEventListener('abort', () => resolve('aborted'), { once: true });
    });

  /** Uploads the package for `friendId`, or gets them a copy of the upload already made. */
  const deliver = async (friendId: string, pkg: Package, signal: AbortSignal): Promise<void> => {
    const showProgress = (p: TransferProgress, ids: Iterable<string>) =>
      setSends((prev) => {
        const next = { ...prev };
        for (const id of ids) {
          if (next[id]?.status === 'sending') {
            next[id] = { status: 'sending', done: p.doneBytes, total: p.totalBytes };
          }
        }
        return next;
      });

    for (;;) {
      const up = uploadRef.current;
      if (!up || up.key !== key) break;
      up.watchers.add(friendId);
      if (up.progress) showProgress(up.progress, [friendId]);
      let sourceId: string | null = null;
      try {
        const got = await Promise.race([up.id, whenAborted(signal)]);
        if (got === 'aborted') throw new DOMException('Cancelled', 'AbortError');
        sourceId = got;
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError' && signal.aborted) throw err;
        // The first upload failed or was cancelled: try again (maybe with our own upload).
      } finally {
        up.watchers.delete(friendId);
      }
      if (sourceId) {
        try {
          await forwardTransfer(identity, sourceId, [friendId]);
          return;
        } catch (err) {
          if (!(err instanceof TransferGoneError)) throw err;
        }
      }
      if (uploadRef.current === up) uploadRef.current = null;
    }

    const mine = {
      key,
      id: Promise.resolve(''),
      progress: null as TransferProgress | null,
      watchers: new Set<string>(),
    };
    const upload = sendPackageToFriend(
      identity,
      friendId,
      pkg.blob,
      {
        scoreCount: pkg.scoreCount,
        pageCount: pkg.pageCount,
        title: wholeLibrary
          ? `${identity.displayName.trim() || 'A friend'}'s library`
          : pkg.scoreCount === 1
            ? scores[0].title
            : `${pkg.scoreCount} scores`,
      },
      (p) => {
        mine.progress = p;
        showProgress(p, [friendId, ...mine.watchers]);
      },
      signal,
    );
    mine.id = upload.then((m) => m.id);
    mine.id.catch(() => {
      if (uploadRef.current === mine) uploadRef.current = null;
    });
    uploadRef.current = mine;
    await upload;
  };

  const handleSendToFriend = async (friend: FriendView) => {
    setError(null);
    const abort = new AbortController();
    aborts.current.set(friend.userId, abort);
    setSends((prev) => ({ ...prev, [friend.userId]: { status: 'sending', done: 0, total: 0 } }));
    try {
      const pkg = await getPackage();
      setSends((prev) => ({
        ...prev,
        [friend.userId]: { status: 'sending', done: 0, total: pkg.totalBytes },
      }));
      await deliver(friend.userId, pkg, abort.signal);
      setSends((prev) => ({ ...prev, [friend.userId]: { status: 'sent' } }));
      onToast(
        `Sent ${pkg.scoreCount} score${pkg.scoreCount === 1 ? '' : 's'} to ${friendName(friend)}`,
      );
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') {
        setSends((prev) => {
          const next = { ...prev };
          delete next[friend.userId];
          return next;
        });
        return;
      }
      const message = err instanceof Error ? err.message : 'Could not send';
      setSends((prev) => ({ ...prev, [friend.userId]: { status: 'error', message } }));
      if (!dialogRef.current?.open) onToast(`Couldn't send to ${friendName(friend)}: ${message}`);
    } finally {
      aborts.current.delete(friend.userId);
    }
  };

  const handleShareSheet = async () => {
    setError(null);
    try {
      const pkg = await getPackage();
      const file = new File([pkg.blob], pkg.filename, { type: 'application/octet-stream' });
      await navigator.share({ title: heading, files: [file] });
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Could not open the share sheet');
    }
  };

  const handleSaveFile = async () => {
    setError(null);
    try {
      const pkg = await getPackage();
      triggerDownload(pkg.blob, pkg.filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not make the file');
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="bulk-share-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,480px)]"
    >
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
        <div className="flex items-center gap-2">
          <Share2 className="h-4 w-4 text-[var(--accent)]" />
          <h2 id="bulk-share-title" className="text-sm font-semibold">
            {heading}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex max-h-[76vh] flex-col gap-4 overflow-y-auto p-5">
        <p className="text-xs leading-relaxed text-[var(--text-muted)]">
          {wholeLibrary ? `All ${count} scores, with` : 'Includes'} your markings, jump buttons,
          page layout, tags and details. Your favourites, playlists and practice history stay
          private.
          {pkgInfo ? ` ${formatBackupBytes(pkgInfo.totalBytes)} in all.` : ''}
        </p>

        <section className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold">
            <Users className="h-3.5 w-3.5 text-[var(--accent)]" /> Send to a friend
          </h3>
          {!serverOnline ? (
            <p className="rounded-xl bg-[var(--bg-canvas)] px-3 py-2.5 text-[11px] text-[var(--text-muted)]">
              Folio&rsquo;s server can&rsquo;t be reached right now. You can still send a file below.
            </p>
          ) : friends.length === 0 ? (
            <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--bg-canvas)] px-3 py-2.5">
              <p className="text-[11px] text-[var(--text-muted)]">
                Add a friend with their friend code to send scores straight to their Folio.
              </p>
              <button
                type="button"
                onClick={onOpenFriends}
                className="shrink-0 rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px] font-semibold hover:opacity-85"
              >
                Open Friends
              </button>
            </div>
          ) : (
            <>
            <FriendSearchBox list={list} />
            <ul
              className={`flex flex-col gap-1.5 ${list.searchable ? 'max-h-[min(40vh,320px)] overflow-y-auto overscroll-contain' : ''}`}
              aria-label="Friends"
            >
              {list.shown.map((f) => {
                const state = sends[f.userId];
                const note = notes[f.userId];
                const sending = state?.status === 'sending';
                const pct =
                  sending && state.total > 0 ? Math.round((state.done / state.total) * 100) : 0;
                return (
                  <li
                    key={f.userId}
                    style={friendRowStyle}
                    className="flex shrink-0 flex-col gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${PRESENCE_DOT[presenceOf(f)]}`}
                          role="img"
                          aria-label={PRESENCE_LABEL[presenceOf(f)]}
                        />
                        <span className="truncate text-xs font-semibold">
                          {friendName(f)}
                          {note ? (
                            <span className="font-normal text-[var(--text-muted)]"> ({note})</span>
                          ) : null}
                        </span>
                      </div>
                      {sending ? (
                        <button
                          type="button"
                          onClick={() => aborts.current.get(f.userId)?.abort()}
                          aria-label={`Cancel sending to ${friendName(f)}`}
                          className="shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                        >
                          Cancel
                        </button>
                      ) : state?.status === 'sent' ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white">
                          <Check className="h-3.5 w-3.5" /> Sent
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={count === 0}
                          onClick={() => handleSendToFriend(f)}
                          aria-label={`${state?.status === 'error' ? 'Try again sending' : 'Send'} to ${friendName(f)}`}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-fg)] hover:opacity-90 active:scale-95 disabled:opacity-40"
                        >
                          <Send className="h-3.5 w-3.5" />
                          {state?.status === 'error' ? 'Try again' : 'Send'}
                        </button>
                      )}
                    </div>
                    {sending && (
                      <div className="flex flex-col gap-1">
                        <div
                          className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={pct}
                          aria-label={`Sending to ${friendName(f)}`}
                        >
                          <div
                            className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <p className="text-[10px] text-[var(--text-muted)]">
                          {state.total === 0
                            ? (packing ?? 'Getting ready…')
                            : `Sending ${formatBackupBytes(state.done)} of ${formatBackupBytes(state.total)}`}
                        </p>
                      </div>
                    )}
                    {state?.status === 'error' && (
                      <p className="text-[11px] text-red-500">{state.message}</p>
                    )}
                  </li>
                );
              })}
            </ul>
            <FriendListFooter list={list} />
            </>
          )}
          {anySending && (
            <p className="text-[10px] text-[var(--text-muted)]">
              You can close this; sending carries on while Folio is open.
            </p>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">Or send a file</h3>
          <div className="flex flex-wrap gap-2">
            {canShareSheet && (
              <button
                type="button"
                disabled={count === 0 || packing !== null}
                onClick={handleShareSheet}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-semibold hover:bg-[var(--bg-elevated)] disabled:opacity-40"
              >
                <Share2 className="h-3.5 w-3.5 text-[var(--accent)]" /> {shareLabel()}…
              </button>
            )}
            <button
              type="button"
              disabled={count === 0 || packing !== null}
              onClick={handleSaveFile}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-semibold hover:bg-[var(--bg-elevated)] disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5 text-[var(--accent)]" /> Save as one file
            </button>
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
            {canShareSheet ? 'Send' : 'Save'} one <code className="font-mono">.foliolib</code> file
            {canShareSheet ? '' : ', then send it by email, Drive or a USB stick'}. Your friend
            adds it with Import, or by dropping it on their library.
          </p>
          {packing && !anySending && (
            <p className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <Loader2 className="h-3 w-3 animate-spin" /> {packing}
            </p>
          )}
        </section>

        {error && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-xs text-red-500">
            {error}
          </div>
        )}
      </div>
    </dialog>
  );
};

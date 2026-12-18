import React, { useEffect, useRef, useState } from 'react';
import type { ImportStatus } from '../services/duplicates';
import {
  Check,
  Copy,
  Download,
  Inbox,
  Loader2,
  Music2,
  Pencil,
  StickyNote,
  UserPlus,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  addFriendByCode,
  dismissSharedScore,
  fetchSharedScore,
  loadFriendNotes,
  saveFriendNote,
  syncProfile,
  type FriendView,
  type LocalIdentity,
  type PlayingStatus,
  type SharedScoreMeta,
} from '../services/socialClient';
import { formatBackupBytes } from '../services/libraryBackup';

interface SocialModalProps {
  open: boolean;
  serverOnline: boolean;
  identity: LocalIdentity;
  friends: FriendView[];
  inbox: SharedScoreMeta[];
  onIdentityUpdated: (next: LocalIdentity) => void;
  onRefreshSocial: () => Promise<void>;
  onAcceptSharedScore: (meta: SharedScoreMeta, pdfBytes: Uint8Array) => Promise<ImportStatus>;
  /** Adds a set of scores sent together; resolves with a summary of what was added. */
  onAcceptPackage: (share: SharedScoreMeta, onProgress: (msg: string) => void) => Promise<string>;
  onClose: () => void;
}

/** What a friend's open copies of Folio are showing, for the line under their name. */
function presenceLines(f: FriendView): { playing: PlayingStatus[]; summary: string } {
  const sessions = f.sessions ?? (f.currentlyPlaying ? [f.currentlyPlaying] : []);
  const playing = sessions.filter((p): p is PlayingStatus => p !== null);
  if (sessions.length <= 1) {
    return { playing, summary: playing.length ? '' : f.online ? 'In Library' : 'Offline' };
  }
  const inLibrary = sessions.length - playing.length;
  return {
    playing,
    summary: `Open in ${sessions.length} tabs or devices${inLibrary > 0 ? ` · ${inLibrary} in the library` : ''}`,
  };
}

export const SocialModal: React.FC<SocialModalProps> = ({
  open,
  serverOnline,
  identity,
  friends,
  inbox,
  onIdentityUpdated,
  onRefreshSocial,
  onAcceptSharedScore,
  onAcceptPackage,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [name, setName] = useState(identity.displayName);
  const [instrument, setInstrument] = useState(identity.instrument);
  const [friendCodeInput, setFriendCodeInput] = useState('');
  const [shareCodeInput, setShareCodeInput] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const saveTimerRef = useRef<number | null>(null);
  const [friendNotes, setFriendNotes] = useState<Record<string, string>>(() => loadFriendNotes());
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const [dismissingId, setDismissingId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setName(identity.displayName);
      setInstrument(identity.instrument);
      setSaveState('idle');
      setFriendNotes(loadFriendNotes());
      setEditingNoteId(null);
      setNoteDraft('');
      setError(null);
      setStatusMsg(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, identity]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const hasProfileChanges =
    name.trim() !== identity.displayName.trim() ||
    instrument.trim() !== identity.instrument.trim();

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaveState('saving');
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    try {
      const updated = await syncProfile({
        ...identity,
        displayName: name.trim(),
        instrument: instrument.trim(),
        profileCustomized: true,
      });
      onIdentityUpdated({ ...updated, profileCustomized: true });
      setSaveState('saved');
      saveTimerRef.current = window.setTimeout(() => {
        setSaveState('idle');
        saveTimerRef.current = null;
      }, 2200);
    } catch (err) {
      setSaveState('idle');
      setError(err instanceof Error ? err.message : 'Failed to update profile');
    }
  };

  const handleStartEditNote = (friend: FriendView) => {
    setEditingNoteId(friend.userId);
    setNoteDraft(friendNotes[friend.userId] ?? '');
  };

  const handleSaveFriendNote = (friendUserId: string) => {
    const next = saveFriendNote(friendUserId, noteDraft);
    setFriendNotes(next);
    setEditingNoteId(null);
    setNoteDraft('');
  };

  const handleAddFriend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!friendCodeInput.trim()) return;
    setError(null);
    try {
      await addFriendByCode(identity.userId, friendCodeInput.trim());
      setFriendCodeInput('');
      await onRefreshSocial();
      setStatusMsg('Friend added!');
      window.setTimeout(() => setStatusMsg(null), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add friend');
    }
  };

  const [packageProgress, setPackageProgress] = useState<string | null>(null);

  const handleImportShare = async (shareId: string) => {
    const cleanId = shareId.trim();
    if (!cleanId) return;
    setBusyId(cleanId);
    setError(null);
    const pkg = inbox.find((item) => item.id === cleanId && item.kind === 'library');
    if (pkg) {
      try {
        const summary = await onAcceptPackage(pkg, setPackageProgress);
        setAddedIds((prev) => new Set(prev).add(cleanId));
        setStatusMsg(summary);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not add the scores');
      } finally {
        setBusyId(null);
        setPackageProgress(null);
      }
      return;
    }
    try {
      const { meta, pdfBytes } = await fetchSharedScore(cleanId);
      // Cancelled as a duplicate, or the copy already in the library was opened instead.
      if ((await onAcceptSharedScore(meta, pdfBytes)) !== 'imported') return;
      setShareCodeInput('');
      setAddedIds((prev) => new Set(prev).add(cleanId));
      setStatusMsg(`Added "${meta.title}" to library`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import shared score');
    } finally {
      setBusyId(null);
    }
  };

  const handleDismissInboxItem = async (shareId: string) => {
    setDismissingId(shareId);
    setError(null);
    try {
      await dismissSharedScore(shareId, identity.userId);
      await onRefreshSocial();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not dismiss inbox item');
    } finally {
      setDismissingId(null);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="social-dialog-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,620px)]"
    >
      <div className="flex max-h-[86vh] flex-col gap-5 overflow-y-auto p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[var(--accent)]" />
            <h1 id="social-dialog-title" className="text-base font-semibold">
              Friends & Shared Scores
            </h1>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                serverOnline
                  ? 'bg-emerald-500/15 text-emerald-500'
                  : 'bg-neutral-500/15 text-[var(--text-muted)]'
              }`}
            >
              {serverOnline ? (
                <>
                  <Wifi className="h-3 w-3" /> Live
                </>
              ) : (
                <>
                  <WifiOff className="h-3 w-3" /> Offline
                </>
              )}
            </span>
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

        {/* Profile & Friend Code */}
        <form
          onSubmit={handleSaveProfile}
          className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">Your Profile</span>
            {identity.friendCode && (
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(identity.friendCode).catch(() => undefined);
                  setCopiedCode(true);
                  window.setTimeout(() => setCopiedCode(false), 1500);
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)]/15 px-3 py-1 text-xs font-bold text-[var(--accent)]"
              >
                <span>{identity.friendCode}</span>
                {copiedCode ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (saveState === 'saved') setSaveState('idle');
              }}
              placeholder="Display Name (e.g. Alex)"
              aria-label="Display Name"
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs outline-none focus:border-[var(--accent)]"
            />
            <input
              type="text"
              value={instrument}
              onChange={(e) => {
                setInstrument(e.target.value);
                if (saveState === 'saved') setSaveState('idle');
              }}
              placeholder="Instrument (e.g. Piano, Violin)"
              aria-label="Instrument"
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={!serverOnline || saveState === 'saving'}
              className={`inline-flex min-w-[78px] items-center justify-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-all active:scale-95 disabled:opacity-40 ${
                saveState === 'saved'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : hasProfileChanges
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs hover:opacity-90'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
              }`}
            >
              {saveState === 'saving' ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Saving</span>
                </>
              ) : saveState === 'saved' ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Saved</span>
                </>
              ) : (
                <span>Save</span>
              )}
            </button>
          </div>
        </form>

        {/* Add Friend */}
        <form onSubmit={handleAddFriend} className="flex gap-2">
          <input
            type="text"
            value={friendCodeInput}
            onChange={(e) => setFriendCodeInput(e.target.value)}
            placeholder="Add friend by code (e.g. FOLIO-7K4M)"
            className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs uppercase outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={!serverOnline || !friendCodeInput.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-40"
          >
            <UserPlus className="h-3.5 w-3.5" /> Add Friend
          </button>
        </form>

        {error && (
          <div className="rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">
            {error}
          </div>
        )}
        {statusMsg && (
          <div className="rounded-xl bg-emerald-500/10 px-3 py-2 text-xs text-emerald-500">
            {statusMsg}
          </div>
        )}

        {/* Friends List & Live "Currently Playing" */}
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold text-[var(--text-muted)]">
            Friends ({friends.length})
          </h2>
          {friends.length === 0 ? (
            <p className="rounded-xl bg-[var(--bg-canvas)] px-4 py-4 text-center text-xs text-[var(--text-muted)]">
              Share your friend code above to see what friends are playing live and swap annotated scores.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {friends.map((f) => {
                const note = friendNotes[f.userId] ?? '';
                const isEditingNote = editingNoteId === f.userId;
                return (
                  <div
                    key={f.userId}
                    className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              f.online ? 'bg-emerald-500' : 'bg-neutral-500'
                            }`}
                          />
                          <span className="text-sm font-semibold">
                            {f.displayName.trim() || f.friendCode}
                          </span>
                          {f.instrument && (
                            <span className="text-[11px] text-[var(--text-muted)]">
                              · {f.instrument}
                            </span>
                          )}
                        </div>
                        {!isEditingNote && note && (
                          <button
                            type="button"
                            onClick={() => handleStartEditNote(f)}
                            title="Edit private note"
                            className="mt-1 inline-flex max-w-full items-center gap-1 rounded-md bg-[var(--bg-elevated)]/80 px-2 py-0.5 text-left text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          >
                            <StickyNote className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                            <span className="truncate">{note}</span>
                          </button>
                        )}
                        {(() => {
                          const { playing, summary } = presenceLines(f);
                          return (
                            <>
                              {playing.map((p, i) => (
                                <p
                                  key={i}
                                  className="mt-1 mr-1 inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--accent)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]"
                                >
                                  <Music2 className="h-3 w-3 shrink-0" />
                                  <span className="truncate">
                                    Playing: {p.scoreTitle} (p.{p.page}/{p.totalPages})
                                  </span>
                                </p>
                              ))}
                              {summary && (
                                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{summary}</p>
                              )}
                            </>
                          );
                        })()}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          {f.friendCode}
                        </span>
                        {!isEditingNote && (
                          <button
                            type="button"
                            onClick={() => handleStartEditNote(f)}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                            title={note ? 'Edit private note' : 'Add private note for this friend'}
                          >
                            <Pencil className="h-2.5 w-2.5" />
                            <span>{note ? 'Edit note' : 'Add note'}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {isEditingNote && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleSaveFriendNote(f.userId);
                        }}
                        className="flex items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2"
                      >
                        <input
                          type="text"
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          placeholder="Private note (only you see this, stays even if they rename)…"
                          autoFocus
                          maxLength={120}
                          className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs outline-none focus:border-[var(--accent)]"
                        />
                        <button
                          type="submit"
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-fg)] active:scale-95"
                        >
                          <Check className="h-3 w-3" /> Save
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteId(null);
                            setNoteDraft('');
                          }}
                          className="rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                          Cancel
                        </button>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Shared Scores Inbox + Import by Share ID */}
        <section className="flex flex-col gap-2">
          <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
            <Inbox className="h-3.5 w-3.5" /> Shared With You ({inbox.length})
          </h2>

          <div className="flex gap-2">
            <input
              type="text"
              value={shareCodeInput}
              onChange={(e) => setShareCodeInput(e.target.value)}
              placeholder="Paste a Share ID to import a score…"
              className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              disabled={!serverOnline || !shareCodeInput.trim() || Boolean(busyId)}
              onClick={() => handleImportShare(shareCodeInput)}
              className="rounded-xl bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold hover:opacity-85 disabled:opacity-40"
            >
              Fetch
            </button>
          </div>

          {inbox.map((item) => {
            const isAdded = addedIds.has(item.id);
            const isDismissing = dismissingId === item.id;
            return (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold">
                    {item.kind === 'library'
                      ? `${item.scoreCount ?? ''} score${item.scoreCount === 1 ? '' : 's'}${item.title && !/^\d+ scores$/.test(item.title) ? ` · ${item.title}` : ''}`
                      : item.title}
                  </p>
                  <p className="truncate text-[11px] text-[var(--text-muted)]" aria-live="polite">
                    {busyId === item.id && packageProgress ? (
                      packageProgress
                    ) : (
                      <>
                        From {item.fromDisplayName || 'Friend'}
                        {friendNotes[item.fromUserId] ? ` (${friendNotes[item.fromUserId]})` : ''} ·{' '}
                        {item.kind === 'library'
                          ? formatBackupBytes(item.totalBytes ?? 0)
                          : `${item.pageCount}p`}
                      </>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyId === item.id || isDismissing}
                    onClick={() => handleImportShare(item.id)}
                    className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold transition-all active:scale-95 disabled:opacity-40 ${
                      isAdded
                        ? 'bg-emerald-600 text-white'
                        : 'bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90'
                    }`}
                  >
                    {busyId === item.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : isAdded ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {busyId === item.id
                        ? 'Adding…'
                        : isAdded
                          ? 'Added'
                          : item.kind === 'library'
                            ? 'Add all'
                            : 'Add'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={isDismissing || busyId === item.id}
                    onClick={() => handleDismissInboxItem(item.id)}
                    title="Remove from inbox"
                    aria-label={`Dismiss ${item.title} from inbox`}
                    className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${
                      isAdded
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-red-500/15 hover:text-red-500'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-red-500'
                    }`}
                  >
                    {isDismissing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <X className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      </div>
    </dialog>
  );
};

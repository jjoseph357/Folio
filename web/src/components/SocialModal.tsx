import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import type { ImportStatus } from '../services/duplicates';
import {
  Camera,
  Check,
  Copy,
  QrCode,
  Share2,
  Download,
  Inbox,
  Loader2,
  Music2,
  Pencil,
  RefreshCw,
  StickyNote,
  UserMinus,
  UserPlus,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { WindowHeader } from './WindowHeader';
import {
  addFriendByCode,
  dismissSharedScore,
  fetchSharedScore,
  FRIEND_NOTES_MOVED,
  loadFriendNotes,
  removeFriend,
  saveFriendNote,
  requestNewFriendCode,
  syncProfile,
  type FriendView,
  type LocalIdentity,
  type PlayingStatus,
  type SharedScoreMeta,
  PRESENCE_DOT,
  PRESENCE_LABEL,
  presenceOf,
} from '../services/socialClient';
import { formatBackupBytes } from '../services/libraryBackup';
import { FriendListFooter, FriendSearchBox, friendRowStyle, useFriendList } from './FriendList';
import { canUseCamera, inviteLink, isIosSafariTab, parseFriendCode } from '../utils/friendInvite';

// Only loaded when used, so they cost nothing at startup.
const FriendQrCode = lazy(() => import('./FriendQrCode'));
const QrScannerDialog = lazy(() => import('./QrScannerDialog'));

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
  /** A friend code Folio was opened with (an invite link), waiting for the user to say yes. */
  pendingInvite?: string | null;
  onInviteHandled?: () => void;
  onClose: () => void;
}

/**
 * What a friend's copies of Folio on screen are showing, for the line under their name. Only
 * copies on screen count; one in the background just keeps them online.
 */
function presenceLines(f: FriendView): { playing: PlayingStatus[]; summary: string } {
  const sessions = f.sessions ?? (f.currentlyPlaying ? [f.currentlyPlaying] : []);
  const playing = sessions.filter((p): p is PlayingStatus => p !== null);
  const inLibrary = sessions.length - playing.length;
  if (!f.online) return { playing, summary: 'Offline' };
  if (sessions.length === 0) return { playing, summary: 'Away' };
  if (playing.length === 0) {
    return { playing, summary: inLibrary === 1 ? 'In Library' : `In Library on ${inLibrary} screens` };
  }
  if (inLibrary === 0) return { playing, summary: '' };
  return {
    playing,
    summary: inLibrary === 1 ? 'Also in the library on another screen' : `Also in the library on ${inLibrary} more screens`,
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
  pendingInvite = null,
  onInviteHandled,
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
  // Friends just removed, hidden at once while the list catches up.
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const shownFriends = useMemo(
    () => (removedIds.size === 0 ? friends : friends.filter((f) => !removedIds.has(f.userId))),
    [friends, removedIds],
  );
  // Once the list no longer has them, forget them, so adding them again later shows them.
  useEffect(() => {
    if (removedIds.size === 0) return;
    const still = [...removedIds].filter((id) => friends.some((f) => f.userId === id));
    if (still.length !== removedIds.size) setRemovedIds(new Set(still));
  }, [friends, removedIds]);
  const list = useFriendList(shownFriends, open, friendNotes);
  const [showQr, setShowQr] = useState(false);
  const [confirmNewCode, setConfirmNewCode] = useState(false);
  const [newCodeBusy, setNewCodeBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const statusTimerRef = useRef<number | null>(null);

  const flashStatus = (message: string) => {
    setStatusMsg(message);
    if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = window.setTimeout(() => setStatusMsg(null), 3500);
  };

  // Notes kept under old ids move once after the update; show them if this window is open then.
  useEffect(() => {
    if (!open) return;
    const reload = () => setFriendNotes(loadFriendNotes());
    window.addEventListener(FRIEND_NOTES_MOVED, reload);
    return () => window.removeEventListener(FRIEND_NOTES_MOVED, reload);
  }, [open]);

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
      setShowQr(false);
      setConfirmRemoveId(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, identity]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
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

  const handleNewCode = async () => {
    setError(null);
    setNewCodeBusy(true);
    try {
      const next = await requestNewFriendCode(identity);
      onIdentityUpdated(next);
      setConfirmNewCode(false);
      flashStatus(`Your new friend code is ${next.friendCode}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not make a new code');
    } finally {
      setNewCodeBusy(false);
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

  const handleRemoveFriend = async (friend: FriendView) => {
    const name = friend.displayName.trim() || friend.friendCode;
    setRemoveError(null);
    setRemovingId(friend.userId);
    try {
      await removeFriend(identity.userId, friend.userId);
      setRemovedIds((prev) => new Set(prev).add(friend.userId));
      setConfirmRemoveId(null);
      flashStatus(`Removed ${name} from your friends`);
      onRefreshSocial().catch(() => undefined);
    } catch {
      setRemoveError(`Couldn't remove ${name}. Check your connection and try again.`);
    } finally {
      setRemovingId(null);
    }
  };

  /** Adds a friend from a typed, pasted or scanned code or invite link. */
  const addFriend = async (text: string): Promise<boolean> => {
    setError(null);
    const code = parseFriendCode(text);
    if (!code) {
      setError("That doesn't look like a friend code. They look like 7K4MQ2.");
      return false;
    }
    if (code === identity.friendCode.toUpperCase()) {
      setError("That's your own friend code. Send it to a friend so they can add you.");
      return false;
    }
    const existing = shownFriends.find((f) => f.friendCode.toUpperCase() === code);
    if (existing) {
      setFriendCodeInput('');
      flashStatus(`You're already friends with ${existing.displayName.trim() || code}`);
      return true;
    }
    setAdding(true);
    try {
      const friend = await addFriendByCode(identity.userId, code);
      setRemovedIds((prev) => {
        if (!prev.has(friend.userId)) return prev;
        const next = new Set(prev);
        next.delete(friend.userId);
        return next;
      });
      setFriendCodeInput('');
      flashStatus(`Added ${friend.displayName.trim() || code} as a friend`);
      await onRefreshSocial();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add friend');
      return false;
    } finally {
      setAdding(false);
    }
  };

  const handleAddFriend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!friendCodeInput.trim() || adding) return;
    await addFriend(friendCodeInput);
  };

  const myInviteLink = identity.friendCode ? inviteLink(identity.friendCode) : '';
  const canShareLink = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const handleShareInvite = async () => {
    if (!myInviteLink) return;
    const name = identity.displayName.trim();
    if (canShareLink) {
      try {
        await navigator.share({
          title: 'Add me on Folio',
          text: `${name ? `${name} on Folio` : 'Add me on Folio'}: friend code ${identity.friendCode}`,
          url: myInviteLink,
        });
        return;
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return;
      }
    }
    navigator.clipboard?.writeText(myInviteLink).catch(() => undefined);
    setLinkCopied(true);
    window.setTimeout(() => setLinkCopied(false), 1800);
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
      {/* Drawn only while open, so friends coming and going don't redraw a hidden window. */}
      {open && (
      <div className="flex min-h-0 flex-col">
        <WindowHeader
          id="social-dialog-title"
          title="Friends & Shared Scores"
          icon={<Users className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />}
          onClose={onClose}
        >
          <span
            className={`mr-1 inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              serverOnline
                ? 'bg-emerald-500/15 text-emerald-500'
                : 'bg-neutral-500/15 text-[var(--text-muted)]'
            }`}
          >
            {serverOnline ? <Wifi className="h-3 w-3" aria-hidden /> : <WifiOff className="h-3 w-3" aria-hidden />}
            {serverOnline ? 'Live' : 'Offline'}
          </span>
        </WindowHeader>

        <div className="folio-window-body flex flex-col gap-5 px-5 pt-4 pb-5 sm:px-6 sm:pb-6">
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
            {identity.friendCode && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setShowQr((v) => !v)}
                  aria-expanded={showQr}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold hover:opacity-85"
                >
                  <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                  {showQr ? 'Hide QR code' : 'My QR code'}
                </button>
                <button
                  type="button"
                  onClick={handleShareInvite}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold hover:opacity-85"
                >
                  {linkCopied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Share2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                  )}
                  {linkCopied ? 'Link copied' : canShareLink ? 'Send invite link' : 'Copy invite link'}
                </button>
                <button
                  type="button"
                  disabled={!serverOnline}
                  onClick={() => setConfirmNewCode((v) => !v)}
                  aria-expanded={confirmNewCode}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold hover:opacity-85 disabled:opacity-40"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-[var(--accent)]" />
                  New code
                </button>
              </div>
            )}
            {confirmNewCode && (
              <div
                role="group"
                aria-label="Get a new friend code?"
                className="flex flex-col gap-2 rounded-xl bg-[var(--bg-surface)] p-3"
              >
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Get a new friend code? Use this if your code was shared with people you don&rsquo;t
                  know. Your current code, QR code and invite links stop working. Friends you already
                  have stay.
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={newCodeBusy}
                    onClick={handleNewCode}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-fg)] active:scale-95 disabled:opacity-60"
                  >
                    {newCodeBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                    Get new code
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmNewCode(false)}
                    className="rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {showQr && myInviteLink && (
              <div className="flex flex-col items-center gap-2 rounded-xl bg-[var(--bg-surface)] p-4">
                <Suspense
                  fallback={<div className="h-[196px] w-[196px] animate-pulse rounded-xl bg-white/80" />}
                >
                  <FriendQrCode value={myInviteLink} label={`QR code for friend code ${identity.friendCode}`} />
                </Suspense>
                <p className="max-w-[280px] text-center text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Your friend opens Folio › Friends › <strong>Scan</strong> and points their camera
                  here. They&rsquo;re added on both sides at once.
                </p>
              </div>
            )}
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
          {pendingInvite && (
            <div className="flex flex-col gap-2 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent)]/10 p-3.5">
              <p className="text-xs font-semibold">
                Add <span className="font-mono">{pendingInvite}</span> as a friend?
              </p>
              {isIosSafariTab() && (
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  This opened in Safari, which keeps a separate library from Folio on your Home
                  Screen. To add them there, open Folio from the Home Screen and tap Scan.
                </p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!serverOnline || adding}
                  onClick={async () => {
                    if (await addFriend(pendingInvite)) onInviteHandled?.();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-40"
                >
                  {adding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
                  Add friend
                </button>
                <button
                  type="button"
                  onClick={() => onInviteHandled?.()}
                  className="rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold hover:opacity-85"
                >
                  Not now
                </button>
              </div>
            </div>
          )}

          <form onSubmit={handleAddFriend} className="flex gap-2">
            <input
              type="text"
              value={friendCodeInput}
              onChange={(e) => setFriendCodeInput(e.target.value)}
              placeholder="Friend code or invite link"
              aria-label="Friend code or invite link"
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
              className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
            />
            {canUseCamera() && (
              <button
                type="button"
                disabled={!serverOnline}
                onClick={() => {
                  setError(null);
                  setScanning(true);
                }}
                aria-label="Scan a friend's QR code"
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold hover:opacity-85 disabled:opacity-40"
              >
                <Camera className="h-3.5 w-3.5 text-[var(--accent)]" /> Scan
              </button>
            )}
            <button
              type="submit"
              disabled={!serverOnline || !friendCodeInput.trim() || adding}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-40"
            >
              {adding && !pendingInvite ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <UserPlus className="h-3.5 w-3.5" />
              )}{' '}
              Add
            </button>
          </form>
          {scanning && (
            <Suspense fallback={null}>
              <QrScannerDialog
                onResult={(text) => {
                  if (!parseFriendCode(text)) return false;
                  setScanning(false);
                  addFriend(text);
                  return true;
                }}
                onClose={() => setScanning(false)}
              />
            </Suspense>
          )}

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
                    <p className="break-words text-[11px] text-[var(--text-muted)]" aria-live="polite">
                      {busyId === item.id && packageProgress ? (
                        packageProgress
                      ) : (
                        <>
                          From {item.fromDisplayName || 'Friend'}
                          {friendNotes[item.fromUserId] ? ` (${friendNotes[item.fromUserId]})` : ''} ·{' '}
                          {item.kind === 'library'
                            ? formatBackupBytes(item.totalBytes ?? 0)
                            : `${item.pageCount}p`}
                          {item.expiresAt && !isAdded
                            ? ` · Here until ${new Date(item.expiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
                            : ''}
                        </>
                      )}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busyId === item.id || isDismissing}
                      onClick={() => handleImportShare(item.id)}
                      aria-label={`${isAdded ? 'Added' : 'Add'} ${item.kind === 'library' ? `${item.scoreCount ?? ''} scores` : `“${item.title}”`} from ${item.fromDisplayName || 'a friend'} to your library`}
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

          {/* Friends List & Live "Currently Playing" */}
          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-semibold text-[var(--text-muted)]">
              Friends ({shownFriends.length}
              {list.onlineCount > 0 ? ` · ${list.onlineCount} online` : ''})
            </h2>
            <FriendSearchBox list={list} />
            {shownFriends.length === 0 ? (
              <p className="rounded-xl bg-[var(--bg-canvas)] px-4 py-4 text-center text-xs text-[var(--text-muted)]">
                Share your friend code above to see what friends are playing live and swap annotated scores.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {list.shown.map((f) => {
                  const note = friendNotes[f.userId] ?? '';
                  const isEditingNote = editingNoteId === f.userId;
                  const isConfirmingRemove = confirmRemoveId === f.userId;
                  const friendName = f.displayName.trim() || f.friendCode;
                  return (
                    <div
                      key={f.userId}
                      style={friendRowStyle}
                      className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${PRESENCE_DOT[presenceOf(f)]}`}
                              role="img"
                              aria-label={PRESENCE_LABEL[presenceOf(f)]}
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
                          {!isEditingNote && !isConfirmingRemove && (
                            <button
                              type="button"
                              onClick={() => {
                                setRemoveError(null);
                                setConfirmRemoveId(f.userId);
                              }}
                              aria-label={`Remove ${friendName} from friends`}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)] transition-colors hover:bg-red-500/10 hover:text-red-500"
                            >
                              <UserMinus className="h-2.5 w-2.5" />
                              <span>Remove</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {isConfirmingRemove && !isEditingNote && (
                        <div
                          role="group"
                          aria-label={`Remove ${friendName}?`}
                          className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-2"
                        >
                          <p className="text-[11px] text-[var(--text-muted)]">
                            Remove <span className="font-semibold text-[var(--text-primary)]">{friendName}</span>?
                            You'll leave each other's friends lists and can't send each other scores.
                            Anything they sent that you haven't added is cleared, and they can't add you
                            back with your code. You can still add them again.
                          </p>
                          {removeError && (
                            <p role="alert" className="text-[11px] font-medium text-red-500">
                              {removeError}
                            </p>
                          )}
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={removingId === f.userId}
                              onClick={() => handleRemoveFriend(f)}
                              className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white active:scale-95 disabled:opacity-60"
                            >
                              {removingId === f.userId ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <UserMinus className="h-3 w-3" />
                              )}
                              Remove
                            </button>
                            <button
                              type="button"
                              autoFocus
                              onClick={() => setConfirmRemoveId(null)}
                              className="rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}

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
                <FriendListFooter list={list} />
              </div>
            )}
          </section>
        </div>
      </div>
      )}
    </dialog>
  );
};

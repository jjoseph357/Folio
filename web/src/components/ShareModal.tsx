import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileDown,
  FileText,
  Link2,
  Loader2,
  Send,
  Share2,
  Users,
} from 'lucide-react';
import { WindowHeader } from './WindowHeader';
import {
  encodeFolioBundle,
  forwardTransfer,
  loadFriendNotes,
  shareScoreToServer,
  TransferGoneError,
  type FriendView,
  type LocalIdentity,
  type SharedScoreMeta,
  PRESENCE_DOT,
  PRESENCE_LABEL,
  presenceOf,
} from '../services/socialClient';
import { FriendListFooter, FriendSearchBox, friendRowStyle, useFriendList } from './FriendList';
import { exportAnnotatedPdf } from '../wasm/engine';
import { countPdfMarks } from '../services/duplicates';
import { afterPaint } from '../utils/afterPaint';
import type { ScoreRecord } from '../types/score';
import { canShareFileType, shareLabel } from '../utils/shareSupport';

interface ShareModalProps {
  open: boolean;
  score: ScoreRecord | null;
  pdfBytes: Uint8Array | null;
  serverOnline: boolean;
  identity: LocalIdentity;
  friends: FriendView[];
  onClose: () => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  open,
  score,
  pdfBytes,
  serverOnline,
  identity,
  friends,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [sendingToId, setSendingToId] = useState<string | null>(null);
  const [sentIds, setSentIds] = useState<Set<string>>(new Set());
  const [shareId, setShareId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [friendNotes, setFriendNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  // The score is uploaded once; every other friend (or Share ID) gets a copy of that upload.
  const sourceRef = useRef<Promise<string> | null>(null);
  const list = useFriendList(friends, open, friendNotes);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && score && !dialog.open) {
      setShareId(null);
      setSendingToId(null);
      setSentIds(new Set());
      setFriendNotes(loadFriendNotes());
      setError(null);
      setConfirmAll(false);
      sourceRef.current = null;
      dialog.showModal();
    } else if ((!open || !score) && dialog.open) {
      dialog.close();
    }
  }, [open, score]);

  const safeSlug = (title: string) =>
    title
      .replace(/[^a-zA-Z0-9 _-]/g, '')
      .trim()
      .replace(/\s+/g, '_') || 'score';

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  /** Sends to friends (or makes a Share ID, for null), uploading the score only the first time. */
  const sendTo = async (targets: Array<string | null>): Promise<SharedScoreMeta[]> => {
    if (!score || !pdfBytes) throw new Error('The score is still loading');
    const existing = sourceRef.current;
    if (existing) {
      let sourceId: string | null = null;
      try {
        sourceId = await existing;
      } catch {
        // That upload failed: upload again below.
      }
      if (sourceId) {
        try {
          return await forwardTransfer(identity, sourceId, targets);
        } catch (err) {
          if (!(err instanceof TransferGoneError)) throw err;
        }
      }
      if (sourceRef.current === existing) sourceRef.current = null;
    }
    const [first, ...rest] = targets;
    const upload = shareScoreToServer(identity, score, pdfBytes, first);
    const id = upload.then((meta) => meta.id);
    sourceRef.current = id;
    id.catch(() => {
      if (sourceRef.current === id) sourceRef.current = null;
    });
    const meta = await upload;
    return rest.length > 0 ? [meta, ...(await forwardTransfer(identity, meta.id, rest))] : [meta];
  };

  const handleSendToFriend = async (friend: FriendView) => {
    if (!score || !pdfBytes) return;
    setSendingToId(friend.userId);
    setError(null);
    try {
      await sendTo([friend.userId]);
      setSentIds((prev) => new Set(prev).add(friend.userId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Share failed');
    } finally {
      setSendingToId(null);
    }
  };

  const handleSendToAllFriends = async () => {
    if (!score || !pdfBytes || friends.length === 0) return;
    const pending = friends.filter((f) => !sentIds.has(f.userId));
    if (pending.length === 0) return;
    // Sending to a lot of people takes a second tap, so a slip doesn't fill many inboxes.
    if (pending.length > 5 && !confirmAll) {
      setConfirmAll(true);
      window.setTimeout(() => setConfirmAll(false), 4000);
      return;
    }
    setConfirmAll(false);
    setSendingToId('all');
    setError(null);
    try {
      await sendTo(pending.map((f) => f.userId));
      setSentIds((prev) => {
        const next = new Set(prev);
        for (const f of pending) next.add(f.userId);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Share failed');
    } finally {
      setSendingToId(null);
    }
  };

  const handleCreateCode = async () => {
    if (!score || !pdfBytes) return;
    setBusy(true);
    setError(null);
    try {
      const [created] = await sendTo([null]);
      setShareId(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create share code');
    } finally {
      setBusy(false);
    }
  };

  const handleAirDropFolioBundle = async () => {
    if (!score || !pdfBytes) return;
    setError(null);
    const blob = encodeFolioBundle(score, pdfBytes);
    const filename = `${safeSlug(score.title)}.folio`;
    const file = new File([blob], filename, { type: 'application/json' });

    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: score.title, files: [file] });
        return;
      }
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') return;
    }
    triggerDownload(blob, filename);
  };

  const handleAirDropAnnotatedPdf = async () => {
    if (!score || !pdfBytes) return;
    setBusy(true);
    setError(null);
    try {
      await afterPaint();
      let outBytes = pdfBytes;
      if (score.annotationsVisible && countPdfMarks(score) > 0) {
        try {
          outBytes = exportAnnotatedPdf(pdfBytes, score.annotations, {
            includeAnnotations: true,
            customPageOrder: null,
          });
        } catch {
          outBytes = pdfBytes;
        }
      }
      const copy = new Uint8Array(outBytes.byteLength);
      copy.set(outBytes);
      const blob = new Blob([copy.buffer], { type: 'application/pdf' });
      const filename = `${safeSlug(score.title)}.pdf`;
      const file = new File([blob], filename, { type: 'application/pdf' });

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: score.title, files: [file] });
      } else {
        triggerDownload(blob, filename);
      }
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Could not share PDF');
      }
    } finally {
      setBusy(false);
    }
  };

  // Checked per kind of file: Chrome on Windows shares PDFs but not .folio files.
  const canShareFolio = canShareFileType('score.folio', 'application/json');
  const canSharePdf = canShareFileType('score.pdf', 'application/pdf');

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="share-dialog-title"
      onClose={onClose}
      className="folio-dialog"
    >
      {score && (
        <div className="flex min-h-0 flex-col">
          <WindowHeader
            id="share-dialog-title"
            title={`Share "${score.title}"`}
            icon={<Share2 className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />}
            onClose={onClose}
          />

          <div className="folio-window-body flex flex-col gap-5 px-5 pt-4 pb-5 sm:px-6 sm:pb-6">
            <p className="text-xs text-[var(--text-muted)]">
              Send it straight to a friend, or {canShareFolio || canSharePdf ? 'share or save' : 'save'} a full
              editable <code>.folio</code> bundle (annotations, jump buttons, flip timeline, tags) or a
              universal annotated PDF.
            </p>

            {/* Direct Send to Friends (1-click per friend + Send to All) */}
            {serverOnline && friends.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--text-muted)]">
                    Send directly to a Friend
                  </span>
                  {friends.length > 1 && (
                    <button
                      type="button"
                      disabled={
                        busy ||
                        Boolean(sendingToId) ||
                        !pdfBytes ||
                        friends.every((f) => sentIds.has(f.userId))
                      }
                      onClick={handleSendToAllFriends}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-all active:scale-95 disabled:opacity-50 ${
                        friends.every((f) => sentIds.has(f.userId))
                          ? 'bg-emerald-600 text-white'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]'
                      }`}
                    >
                      {sendingToId === 'all' ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : friends.every((f) => sentIds.has(f.userId)) ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Users className="h-3 w-3" />
                      )}
                      <span>
                        {sendingToId === 'all'
                          ? 'Sending…'
                          : friends.every((f) => sentIds.has(f.userId))
                            ? 'Sent to All'
                            : confirmAll
                              ? `Tap again to send to ${friends.filter((f) => !sentIds.has(f.userId)).length}`
                              : `Send to All (${friends.length})`}
                      </span>
                    </button>
                  )}
                </div>
                <FriendSearchBox list={list} />
                <div
                  className={`flex flex-col gap-1.5 ${list.searchable ? 'max-h-[min(40dvh,320px)] overflow-y-auto overscroll-contain' : ''}`}
                >
                  {list.shown.map((f) => {
                    const note = friendNotes[f.userId];
                    const isSent = sentIds.has(f.userId);
                    const isSending =
                      sendingToId === f.userId || (sendingToId === 'all' && !isSent);
                    return (
                      <div
                        key={f.userId}
                        style={friendRowStyle}
                        className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${PRESENCE_DOT[presenceOf(f)]}`}
                            role="img"
                            aria-label={PRESENCE_LABEL[presenceOf(f)]}
                          />
                          <div className="min-w-0">
                            <span className="block truncate text-xs font-semibold">
                              {f.displayName.trim() || f.friendCode}
                              {f.instrument ? (
                                <span className="ml-1.5 font-normal text-[var(--text-muted)]">
                                  {f.instrument}
                                </span>
                              ) : null}
                            </span>
                            {note && (
                              <p className="truncate text-[11px] text-[var(--text-muted)]">
                                Note: {note}
                              </p>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy || Boolean(sendingToId) || !pdfBytes}
                          onClick={() => handleSendToFriend(f)}
                          aria-label={`${isSending ? 'Sending' : isSent ? 'Sent' : 'Send'} to ${f.displayName.trim() || f.friendCode}`}
                          className={`inline-flex min-w-[74px] shrink-0 items-center justify-center gap-1 rounded-lg px-3 py-1 text-xs font-semibold transition-all active:scale-95 disabled:opacity-40 ${
                            isSent
                              ? 'bg-emerald-600 text-white'
                              : 'bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90'
                          }`}
                        >
                          {isSending ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : isSent ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Send className="h-3 w-3" />
                          )}
                          <span>{isSending ? 'Sending' : isSent ? 'Sent' : 'Send'}</span>
                        </button>
                      </div>
                    );
                  })}
                  <FriendListFooter list={list} />
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">
                  A friend has 30 days to add it. After that it is removed from Folio’s server.
                </p>
              </div>
            )}

            {/* One-Tap AirDrop / Native Share + Share ID */}
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={busy || !pdfBytes}
                onClick={handleAirDropFolioBundle}
                className="flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
              >
                <FileDown className="h-4 w-4" />
                {canShareFolio
                  ? `${shareLabel()} .folio Bundle (Editable)`
                  : 'Download .folio Bundle (Editable)'}
              </button>

              <button
                type="button"
                disabled={busy || !pdfBytes}
                onClick={handleAirDropAnnotatedPdf}
                className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-2.5 text-xs font-semibold hover:border-[var(--accent)] disabled:opacity-40"
              >
                <FileText className="h-4 w-4 text-[var(--accent)]" />
                {canSharePdf
                  ? `${shareLabel()} Annotated PDF (Universal)`
                  : 'Download Annotated PDF (Universal)'}
              </button>

              {serverOnline && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold">Folio Share ID</p>
                    <p className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                      {shareId ?? 'Generate a code any Folio user can paste'}
                    </p>
                  </div>
                  {shareId ? (
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(shareId).catch(() => undefined);
                        setCopied(true);
                        window.setTimeout(() => setCopied(false), 1500);
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold"
                    >
                      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || !pdfBytes}
                      onClick={handleCreateCode}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold hover:opacity-85 disabled:opacity-40"
                    >
                      <Link2 className="h-3.5 w-3.5" /> Create ID
                    </button>
                  )}
                </div>
              )}
            </div>

            {error && (
              <div className="rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">
                {error}
              </div>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
};

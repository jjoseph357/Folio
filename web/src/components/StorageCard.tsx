import React, { useEffect, useState } from 'react';
import { Check, Eraser, Loader2 } from 'lucide-react';
import { formatBackupBytes } from '../services/libraryBackup';
import { clearSavedPictures, savedPicturesSize } from '../storage/db';

interface Space {
  /** Saved opening pages and page overview pictures. */
  pictures: number;
  /** Everything else, as the browser counts it (null: it doesn't say). */
  rest: number | null;
}

async function measure(): Promise<Space> {
  const [pictures, estimate] = await Promise.all([
    savedPicturesSize(),
    navigator.storage?.estimate?.().catch(() => null) ?? null,
  ]);
  return { pictures, rest: estimate?.usage ? Math.max(0, estimate.usage - pictures) : null };
}

/** How much space Folio takes on this device, and a button to clear what it can make again. */
export const StorageCard: React.FC<{ open: boolean }> = ({ open }) => {
  const [space, setSpace] = useState<Space | null>(null);
  const [failed, setFailed] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [cleared, setCleared] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let gone = false;
    setCleared(null);
    setFailed(false);
    measure().then(
      (s) => !gone && setSpace(s),
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
    };
  }, [open]);

  const clear = async () => {
    if (!space) return;
    setClearing(true);
    setFailed(false);
    try {
      await clearSavedPictures();
      setCleared(space.pictures);
      // The browser frees the space a little later, so its own count isn't asked again now.
      setSpace({ ...space, pictures: 0 });
    } catch {
      setFailed(true);
    } finally {
      setClearing(false);
    }
  };

  const size = (bytes: number | null | undefined) => (bytes == null ? '…' : formatBackupBytes(bytes));
  const row = 'flex items-baseline justify-between gap-3';

  return (
    <section
      aria-labelledby="storage-title"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4"
    >
      <h3 id="storage-title" className="text-xs font-semibold">
        Space on this device
      </h3>
      <dl className="mt-2 flex flex-col gap-1.5 text-xs">
        {(!space || space.rest !== null) && (
          <div className={row}>
            <dt className="text-[var(--text-muted)]">Scores, covers and the app</dt>
            <dd className="shrink-0 tabular-nums">{size(space?.rest)}</dd>
          </div>
        )}
        <div className={row}>
          <dt className="text-[var(--text-muted)]">Saved page pictures</dt>
          <dd className="shrink-0 tabular-nums">{size(space?.pictures)}</dd>
        </div>
        {(!space || space.rest !== null) && (
          <div className={`${row} border-t border-[var(--border-subtle)] pt-1.5 font-semibold`}>
            <dt>Total</dt>
            <dd className="shrink-0 tabular-nums">
              {size(space && space.rest !== null ? space.rest + space.pictures : null)}
            </dd>
          </div>
        )}
      </dl>
      <p className="mt-2 text-[11px] text-[var(--text-muted)]">
        The pictures let scores open at once. If you need the space, clear them: your scores and
        markings stay. Each score saves its pictures again when you next open it, which takes a
        moment longer that one time.
      </p>
      <p role="status" className="mt-2 flex items-center gap-1.5 text-xs font-medium empty:hidden">
        {cleared !== null ? (
          <>
            <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden />
            Cleared {formatBackupBytes(cleared)}
          </>
        ) : failed ? (
          'The saved pictures could not be read or cleared. Close Folio and open it again, then try once more.'
        ) : null}
      </p>
      <button
        type="button"
        disabled={clearing || !space || space.pictures === 0}
        onClick={() => void clear()}
        className="mt-3 inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-semibold hover:bg-[var(--bg-elevated)] disabled:opacity-40"
      >
        {clearing ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" aria-hidden />
        ) : (
          <Eraser className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden />
        )}
        <span>Clear Saved Pictures</span>
      </button>
    </section>
  );
};

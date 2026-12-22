import { useEffect, useState, useSyncExternalStore } from 'react';
import { AlertCircle, CheckCircle2, CloudAlert, Loader2, RefreshCw } from 'lucide-react';
import { googleSignInCanLast, hasLastingSignIn, type CloudProvider } from '../services/cloudStorage';
import { librarySync, type LibrarySyncState } from '../services/sync/librarySync';
import { FloatingPill } from './FloatingPill';

const LABEL: Record<CloudProvider, string> = {
  'google-drive': 'Google Drive',
  dropbox: 'Dropbox',
};

export function timeAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

export function syncStatusText(s: LibrarySyncState, now = Date.now()): string {
  switch (s.state) {
    case 'off':
      return 'Off';
    case 'syncing': {
      const p = s.progress;
      if (!p || p.phase === 'checking') return 'Checking for changes…';
      if (p.phase === 'finishing') return 'Finishing…';
      return p.total > 0 ? `Syncing ${p.done} of ${p.total}…` : 'Syncing…';
    }
    case 'idle': {
      const when = s.lastSyncAt ? `Up to date · ${timeAgo(s.lastSyncAt, now)}` : 'Up to date';
      return s.failed > 0
        ? `${when} · ${s.failed} score${s.failed === 1 ? '' : 's'} will be tried again`
        : when;
    }
    case 'signin':
      return `Paused: sign in to ${LABEL[s.provider]} again to keep syncing`;
    case 'error':
      return s.message;
  }
}

/** The floating status pill on the library: a big sync's progress, or a sign-in it needs. */
export function LibrarySyncPill({
  raised,
  pausedHidden,
  onHidePaused,
  onOpen,
}: {
  /** Sit higher, above the "update ready" button. */
  raised: boolean;
  /** "Sync paused" was put away (a big sync's progress still shows). */
  pausedHidden: boolean;
  onHidePaused: () => void;
  onOpen: (provider: CloudProvider) => void;
}) {
  const state = useSyncExternalStore(librarySync.subscribe, librarySync.getState);
  const show =
    (state.state === 'syncing' &&
      (state.progress?.total ?? 0) >= 10 &&
      state.progress?.phase !== 'checking') ||
    (state.state === 'signin' && !pausedHidden);
  if (!show) return null;
  return (
    <FloatingPill
      onClick={() => onOpen(state.provider)}
      onHide={state.state === 'signin' ? onHidePaused : undefined}
      hideLabel="Hide the Sync paused button"
      className={`right-4 ${
        raised
          ? 'bottom-[calc(8.5rem+env(safe-area-inset-bottom))]'
          : 'bottom-[calc(5rem+env(safe-area-inset-bottom))]'
      }`}
    >
      {state.state === 'syncing' ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" aria-hidden />
      ) : (
        <CloudAlert className="h-3.5 w-3.5 text-amber-500" aria-hidden />
      )}
      <span className="truncate">
        {state.state === 'signin' ? 'Sync paused · Sign in again' : syncStatusText(state)}
      </span>
    </FloatingPill>
  );
}

/** Sync is on, but waits for a sign-in. */
export const useSyncPaused = () =>
  useSyncExternalStore(librarySync.subscribe, () => librarySync.getState().state === 'signin');

/** A dot on the library's Cloud button while sync is paused. */
export function SyncPausedDot() {
  const paused = useSyncPaused();
  if (!paused) return null;
  return (
    <span
      role="img"
      aria-label="Sync paused"
      className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-[var(--bg-surface)]"
    />
  );
}

/** Turns library sync on or off for the provider shown in the cloud window, with its status. */
export function LibrarySyncCard({
  provider,
  pausedHidden,
  onPausedHidden,
}: {
  provider: CloudProvider;
  /** The library's "Sync paused" button was put away. */
  pausedHidden: boolean;
  onPausedHidden: (hidden: boolean) => void;
}) {
  const state = useSyncExternalStore(librarySync.subscribe, librarySync.getState);
  // Re-render the "2 min ago" once a minute while the card is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const label = LABEL[provider];
  const onHere = state.state !== 'off' && state.provider === provider;
  const onElsewhere = state.state !== 'off' && state.provider !== provider;
  const busy = state.state === 'syncing';
  // Dropbox sign-ins always last; Google's do once Folio's server is set up for it.
  const canLast = provider === 'dropbox' || googleSignInCanLast();
  const needsNewSignIn = onHere && canLast && !hasLastingSignIn(provider);

  return (
    <section
      aria-label="Library sync"
      className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold">Keep this library in sync</p>
          {onHere ? (
            <p
              role="status"
              className={`mt-0.5 flex items-center gap-1 text-[11px] ${
                state.state === 'error' || state.state === 'signin'
                  ? 'text-amber-600'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              {busy ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden />
              ) : state.state === 'idle' ? (
                <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" aria-hidden />
              ) : (
                <AlertCircle className="h-3 w-3 shrink-0" aria-hidden />
              )}
              <span>{syncStatusText(state, now)}</span>
            </p>
          ) : (
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              {onElsewhere
                ? `Sync is on with ${LABEL[state.provider]}.`
                : `Scores, markings, playlists and tags, the same on every device signed in to this ${label}.`}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onHere ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => librarySync.syncNow()}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-fg)] hover:opacity-90 active:scale-95 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} aria-hidden />
                Sync Now
              </button>
              <button
                type="button"
                onClick={() => librarySync.disable()}
                className="rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                Turn Off
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => librarySync.enable(provider)}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-fg)] hover:opacity-90 active:scale-95"
            >
              {onElsewhere ? `Sync with ${label} Instead` : 'Turn On Sync'}
            </button>
          )}
        </div>
      </div>
      <p className="text-[10.5px] leading-snug text-[var(--text-muted)]">
        Kept in a &ldquo;Folio Sync&rdquo; folder in your {label}; Folio&rsquo;s server stores
        none of it. Turn it on with the same account on each device.{' '}
        {canLast
          ? `${label} stays signed in, so sync keeps going on its own.`
          : 'Google sign-ins last an hour, so sync pauses until you sign in again. Dropbox stays signed in.'}
      </p>
      {needsNewSignIn && (
        <p className="text-[10.5px] leading-snug text-amber-600">
          This {label} sign-in is an older kind that runs out after{' '}
          {provider === 'dropbox' ? 'a few hours' : 'an hour'}. Sign out and in again so sync
          keeps going.
        </p>
      )}
      {onHere && <SyncPausedSwitch hidden={pausedHidden} onHidden={onPausedHidden} />}
    </section>
  );
}

/** Puts the library's "Sync paused" button away, or brings it back. */
export function SyncPausedSwitch({ hidden, onHidden }: { hidden: boolean; onHidden: (hidden: boolean) => void }) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center gap-2 text-[11px] pointer-coarse:min-h-11">
      <input
        type="checkbox"
        checked={!hidden}
        onChange={(e) => onHidden(!e.target.checked)}
        className="h-4 w-4 shrink-0 accent-[var(--accent)]"
      />
      Show a button in the library when sync is paused
    </label>
  );
}

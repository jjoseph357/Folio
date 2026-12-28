import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ExternalLink, Headphones, Minus, PictureInPicture2, Plus, Repeat, RotateCcw, WifiOff, X } from 'lucide-react';
import type { ScoreRecord, ScoreRecording } from '../types/score';
import { formatTime, parseTime, playerUrl, recordingName, watchUrl } from '../services/youtube';
import { YouTubePlayer, type PlayerState } from '../services/youtubePlayer';
import type { RecordingPlace } from '../engine/enginePool';
import { RecordingLinkField, useRecordingDraft } from './RecordingFields';

const ICON_BUTTON =
  'flex h-9 w-9 shrink-0 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] pointer-coarse:h-11 pointer-coarse:w-11';
const TOOL =
  'inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:min-w-11';
const SILENT: PlayerState = { ready: false, playing: false, title: '' };

const watchConnection = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
};
const isOnline = () => navigator.onLine !== false;

interface RecordingPanelProps {
  score: ScoreRecord;
  /** The one that plays, of those the score has. */
  recording: ScoreRecording | undefined;
  onChoose: (id: string) => void;
  dock: RecordingPlace['dock'];
  compact: RecordingPlace['compact'];
  /** Smaller or larger; not given where a small player would gain the pages nothing. */
  onResize?: () => void;
  /** Out of sight and paused, but kept, so it comes back where it was. */
  minimized: boolean;
  /** Pages are turned by sound: that rests while a recording plays. */
  micOn: boolean;
  onChange: (recordings: ScoreRecording[]) => void;
  onPlaying: (playing: boolean) => void;
  /** To name and remove recordings. */
  onOpenDetails: () => void;
  onMinimize: () => void;
  onClose: () => void;
}

/**
 * A recording of the score, played beside the pages, never over them. It is only there while it
 * is open: until then nothing is asked of YouTube, and closing it ends the sound. YouTube asks
 * for a player of at least 200 × 200 with nothing over it, and none that plays out of sight:
 * minimizing it pauses it.
 */
export const RecordingPanel: React.FC<RecordingPanelProps> = ({
  score,
  recording: rec,
  onChoose,
  dock,
  compact,
  onResize,
  minimized,
  micOn,
  onChange,
  onPlaying,
  onOpenDetails,
  onMinimize,
  onClose,
}) => {
  const recordings = useMemo(() => score.recordings ?? [], [score.recordings]);
  const [adding, setAdding] = useState(false);
  const draft = useRecordingDraft();
  const online = useSyncExternalStore(watchConnection, isOnline);

  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const playerRef = useRef<YouTubePlayer | null>(null);
  const takeKeysBack = useRef<() => void>(() => undefined);
  const [player, setPlayer] = useState<PlayerState>(SILENT);
  const { ready, playing, title } = player;
  // A recording already on its way plays on when the connection goes.
  const showPlayer = !!rec && (online || ready);
  const src = rec ? playerUrl(rec, window.location.origin) : '';

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const it = new YouTubePlayer(frame, setPlayer, () => takeKeysBack.current());
    playerRef.current = it;
    return () => {
      it.dispose();
      playerRef.current = null;
      setPlayer(SILENT);
    };
  }, [src, showPlayer]);

  // Also when it only starts to play after it was put away: it may still have been loading.
  useEffect(() => {
    if (minimized) playerRef.current?.pause();
  }, [minimized, playing]);

  const onPlayingRef = useRef(onPlaying);
  onPlayingRef.current = onPlaying;
  useEffect(() => {
    onPlayingRef.current(playing);
    return () => onPlayingRef.current(false);
  }, [playing]);

  // A press on the player leaves the keyboard with it, and a page-turning pedal is a keyboard.
  // So Folio takes it back once the player has done what was asked, unless Tab led there.
  const tabbedAt = useRef(-Infinity);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') tabbedAt.current = performance.now();
    };
    let byTab = false;
    const onBlur = () => {
      byTab = performance.now() - tabbedAt.current < 250;
    };
    const back = () => {
      if (!byTab && document.activeElement === frameRef.current) {
        frameRef.current?.blur();
        window.focus();
      }
    };
    takeKeysBack.current = back;
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    // On a computer, moving off the player is enough.
    document.addEventListener('pointerover', back);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('pointerover', back);
    };
  }, []);

  // The part to repeat. Its start may be marked before its end is.
  const [part, setPart] = useState<{ of: string; from: number | null; to: number | null }>({ of: '', from: null, to: null });
  const [repeating, setRepeating] = useState(false);
  if (rec && part.of !== rec.id) {
    setPart({ of: rec.id, from: rec.loopStart ?? null, to: rec.loopEnd ?? null });
    setRepeating(!!rec.repeat);
  }
  const { from, to } = part;
  const whole = from !== null && to !== null;
  const startSec = rec?.startSec ?? 0;
  useEffect(() => {
    playerRef.current?.setLoop(
      !repeating ? null : from !== null && to !== null ? { start: from, end: to } : { start: startSec, end: null },
    );
  }, [repeating, from, to, startSec, ready]);

  const update = (patch: Partial<ScoreRecording>) => {
    if (rec) onChange(recordings.map((r) => (r.id === rec.id ? { ...r, ...patch } : r)));
  };
  /** Kept with the recording, like the part, so it is as it was left the next time. */
  const repeat = (on: boolean) => {
    setRepeating(on);
    update({ repeat: on || undefined });
  };
  const markPart = (nextFrom: number | null, nextTo: number | null) => {
    if (!rec) return;
    const marked = nextFrom !== null && nextTo !== null;
    // Marking the end asks for the part to repeat, and without the part there is nothing to.
    const on = marked ? repeating || nextTo !== to : repeating && !whole;
    setPart({ of: rec.id, from: nextFrom, to: nextTo });
    setRepeating(on);
    if (marked) update({ loopStart: nextFrom, loopEnd: nextTo, repeat: on || undefined });
    else if (rec.loopEnd) update({ loopStart: undefined, loopEnd: undefined, repeat: on || undefined });
  };
  const tenth = (sec: number) => Math.round(sec * 10) / 10;
  const markStart = (sec: number) => markPart(tenth(sec), to !== null && to > sec ? to : null);
  const markEnd = (sec: number) => {
    const start = from ?? 0;
    if (tenth(sec) <= start) return;
    markPart(start, tenth(sec));
  };

  // YouTube's own title, for a recording nobody has named.
  useEffect(() => {
    if (rec && title && !rec.title) update({ title: title.slice(0, 200) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title]);

  const add = () => {
    const next = draft.take(recordings);
    if (!next) return;
    onChange([...recordings, next]);
    onChoose(next.id);
    setAdding(false);
  };

  const showForm = adding || !rec;
  const top = dock === 'top';
  // Above the pages, the player has its tools beside it where there is room.
  const split = top && !!rec;
  const name = rec ? recordingName(rec, recordings) : 'Recordings';
  const nameField =
    recordings.length > 1 ? (
      <select
        aria-label="Recording"
        value={rec?.id}
        onChange={(e) => {
          onChoose(e.target.value);
          setAdding(false);
        }}
        className={`h-9 min-w-0 truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs font-semibold pointer-coarse:h-11 ${compact ? 'w-full shrink-0' : 'flex-1'}`}
      >
        {recordings.map((r) => (
          <option key={r.id} value={r.id}>
            {recordingName(r, recordings)}
          </option>
        ))}
      </select>
    ) : (
      <h2 className={`min-w-0 text-xs font-semibold ${compact ? 'line-clamp-2 w-full shrink-0 px-1 py-0.5' : 'flex-1 truncate'}`} title={rec?.title}>
        {name}
      </h2>
    );
  const linkButton = rec && (
    <a
      href={watchUrl(rec)}
      target="_blank"
      rel="noopener"
      onClick={() => playerRef.current?.pause()}
      aria-label="Open in YouTube"
      title="Open in YouTube"
      className={ICON_BUTTON}
    >
      <ExternalLink className="h-4 w-4" aria-hidden />
    </a>
  );
  const addButton = rec && (
    <button
      type="button"
      onClick={() => setAdding((v) => !v)}
      aria-expanded={adding}
      aria-label="Add or edit recordings"
      title="Add or edit recordings"
      className={`${ICON_BUTTON} ${adding ? 'bg-[var(--bg-elevated)] ring-1 ring-[var(--accent)]' : ''}`}
    >
      <Plus className="h-4 w-4" aria-hidden />
    </button>
  );
  const sizeButton = onResize && (
    <button
      type="button"
      onClick={onResize}
      aria-label={compact ? 'Larger Player' : 'Smaller Player'}
      title={compact ? 'Larger player' : 'Smaller player: more room for the pages'}
      className={ICON_BUTTON}
    >
      <PictureInPicture2 className="h-4 w-4" aria-hidden />
    </button>
  );
  const repeatLabel = whole ? 'Repeat A–B' : 'Repeat All';
  // Beside the pages the small player is a narrow column, with a row for each of these.
  const wide = compact && !top ? 'basis-full' : compact ? 'flex-1' : '';
  // On a phone held upright they are icons.
  const words = top ? 'hidden sm:inline' : '';
  return (
    <aside
      aria-label="Recordings"
      onClick={(e) => e.stopPropagation()}
      className={`${minimized ? 'hidden' : 'flex'} shrink-0 ${
        top ? 'w-full px-2 pt-2 sm:px-3' : `${compact ? 'w-[214px]' : 'w-[372px]'} self-stretch pt-3 pr-3 pb-3`
      }`}
    >
      <div
        className={`grid w-full content-start overflow-x-hidden overflow-y-auto overscroll-contain rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] ${
          split && compact
            ? 'h-[202px] grid-cols-[200px_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]'
            : split
              ? 'grid-cols-[minmax(0,1fr)] sm:grid-cols-[356px_minmax(0,1fr)] sm:grid-rows-[auto_1fr]'
              : top
                ? 'grid-cols-[minmax(0,1fr)]'
                : 'max-h-full grid-cols-[minmax(0,1fr)] self-start'
        }`}
      >
        <div
          className={`flex items-center py-1 pr-1 pl-3 ${
            split && compact ? 'col-start-2 row-start-1' : split ? 'sm:col-start-2 sm:row-start-1' : ''
          }`}
        >
          <Headphones className={`mr-2 h-4 w-4 shrink-0 text-[var(--accent)] ${compact && top ? 'hidden' : ''}`} aria-hidden />
          {compact ? <span className="flex-1" /> : nameField}
          {compact ? (
            sizeButton
          ) : (
            <>
              {linkButton}
              {addButton}
            </>
          )}
          {rec && (
            <button
              type="button"
              onClick={onMinimize}
              aria-label="Minimize Recordings"
              title="Minimize: pauses, and keeps your place"
              className={ICON_BUTTON}
            >
              <Minus className="h-4 w-4" aria-hidden />
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="Close Recordings" title="Close" className={ICON_BUTTON}>
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {rec && (
          <div
            className={`h-[200px] bg-black ${
              split && compact ? 'col-start-1 row-span-2 row-start-1' : split ? 'sm:col-start-1 sm:row-span-2 sm:row-start-1' : ''
            }`}
          >
            {showPlayer ? (
              <iframe
                key={src}
                ref={frameRef}
                src={src}
                title={`YouTube player: ${name}`}
                allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
                allowFullScreen
                // YouTube turns away players that don't say where they are (error 153).
                referrerPolicy="strict-origin-when-cross-origin"
                className="block h-full w-full border-0"
              />
            ) : (
              <div
                role="status"
                className="flex h-full flex-col items-center justify-center gap-2 bg-[var(--bg-elevated)] px-6 text-center text-xs text-[var(--text-primary)]"
              >
                <WifiOff className="h-5 w-5" aria-hidden />
                You’re offline. Recordings play from YouTube, so they need the internet.
              </div>
            )}
          </div>
        )}

        <div
          // From its top again, however far the form was scrolled.
          key={showForm ? 'form' : 'tools'}
          className={`flex flex-col gap-2 ${compact ? 'p-2' : 'p-2.5'} ${
            split && compact
              ? 'col-start-2 row-start-2 overflow-y-auto overscroll-contain pt-0'
              : split
                ? 'sm:col-start-2 sm:row-start-2'
                : ''
          }`}
        >
          {compact && (!top || recordings.length > 1) && nameField}
          {showForm ? (
            <>
              {!rec && (
                <p className="text-xs text-[var(--text-muted)]">
                  Listen while you read: a performance, or something to play along with.
                </p>
              )}
              <RecordingLinkField draft={draft} onAdd={add} search={[score.title, score.composer]} autoFocus={adding} />
              {rec && (
                <button
                  type="button"
                  onClick={onOpenDetails}
                  className="min-h-9 self-start rounded-xl px-2.5 text-left text-xs font-medium text-[var(--text-muted)] underline-offset-2 hover:text-[var(--text-primary)] hover:underline pointer-coarse:min-h-11"
                >
                  Rename or remove recordings
                </button>
              )}
            </>
          ) : (
            // In one row on a phone held upright, where every line is taken from the pages.
            <div className={top && !compact ? 'flex flex-wrap gap-1 sm:flex-col sm:gap-2' : 'flex flex-col gap-2'}>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={!ready}
                  onClick={() => playerRef.current?.playFrom(repeating && whole ? from : startSec)}
                  aria-label="Start Over"
                  title={repeating && whole ? 'Play from A again' : 'Play from the beginning again'}
                  className={`${TOOL} ${wide} bg-[var(--bg-elevated)]`}
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className={words}>Start Over</span>
                </button>
                <button
                  type="button"
                  disabled={!ready}
                  onClick={() => repeat(!repeating)}
                  aria-pressed={repeating}
                  aria-label={repeatLabel}
                  title={whole ? 'Play from A to B over and over' : 'Play the whole recording over and over'}
                  className={`${TOOL} ${wide} ${repeating ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : 'bg-[var(--bg-elevated)]'}`}
                >
                  <Repeat className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className={words}>{repeatLabel}</span>
                </button>
                {!compact && sizeButton}
                {compact && top && addButton}
              </div>
              <div role="group" aria-label="Repeat a part" className="flex flex-wrap items-center gap-1">
                <Mark label="A" what="start" sec={from} ready={ready} now={() => playerRef.current?.now() ?? 0} onMark={markStart} />
                <Mark label="B" what="end" sec={to} ready={ready} now={() => playerRef.current?.now() ?? 0} onMark={markEnd} />
                {(from !== null || to !== null) && (
                  <button
                    type="button"
                    onClick={() => markPart(null, null)}
                    aria-label="Clear the part to repeat"
                    title="Clear"
                    className={`${ICON_BUTTON} text-[var(--text-muted)]`}
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                )}
              </div>
              {from === null && to === null && (
                <p className={`text-xs text-[var(--text-muted)] ${top && !compact ? 'hidden sm:block' : ''}`}>
                  Tap A, then B, to repeat a part.
                </p>
              )}
            </div>
          )}
          {compact && (
            <div className="flex items-center">
              {linkButton}
              {(!top || showForm) && addButton}
            </div>
          )}
          {/* On a phone the tools come first: there is room for little more. */}
          {compact && top && recordings.length === 1 && nameField}
          {micOn && playing && (
            <p role="status" className="text-xs text-[var(--text-muted)]">
              Turning by sound rests while this plays.
            </p>
          )}
        </div>
      </div>
    </aside>
  );
};

/** One end of the part to repeat: the button marks where the recording is now, the field sets it exactly. */
function Mark({
  label,
  what,
  sec,
  ready,
  now,
  onMark,
}: {
  label: 'A' | 'B';
  what: 'start' | 'end';
  sec: number | null;
  ready: boolean;
  now: () => number;
  onMark: (sec: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const keep = () => {
    const at = typed === null ? null : parseTime(typed);
    setTyped(null);
    if (at !== null && at !== sec) onMark(at);
  };
  return (
    <span className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
      <button
        type="button"
        disabled={!ready}
        onClick={() => onMark(now())}
        aria-label={`Set the ${what} (${label}) here`}
        title={`Set the ${what} here`}
        className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-xs font-bold hover:text-[var(--accent)] disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11"
      >
        {label}
      </button>
      <input
        type="text"
        value={typed ?? (sec === null ? '' : formatTime(sec))}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={keep}
        onKeyDown={(e) => {
          if (e.key === 'Enter') keep();
          else if (e.key === 'Escape') setTyped(null);
        }}
        placeholder="–:––"
        aria-label={`${what === 'start' ? 'Start' : 'End'} of the part to repeat`}
        className="h-9 w-13 rounded-full bg-transparent px-1 text-center text-xs font-semibold tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] pointer-coarse:h-11"
      />
    </span>
  );
}

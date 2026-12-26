import { useId, useState } from 'react';
import { ExternalLink, Plus, Search, Trash2 } from 'lucide-react';
import type { RecordingKind, ScoreRecording } from '../types/score';
import {
  newRecording,
  parseYouTubeUrl,
  RECORDING_KINDS,
  RECORDINGS_MAX,
  recordingName,
  searchUrl,
  watchUrl,
} from '../services/youtube';

const FIELD =
  'h-9 min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)] pointer-coarse:h-11';
const ICON_BUTTON =
  'flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] pointer-coarse:h-11 pointer-coarse:w-11';

/** A link being added: what is typed, and why it can't be used. */
export interface RecordingDraft {
  link: string;
  setLink: (link: string) => void;
  kind: RecordingKind;
  setKind: (kind: RecordingKind) => void;
  error: string | null;
  /** The recording it leads to, and the field is empty again. Null, with the reason shown, if it can't be used. */
  take: (have: readonly ScoreRecording[]) => ScoreRecording | null;
  reset: () => void;
}

export function useRecordingDraft(): RecordingDraft {
  const [link, setLinkText] = useState('');
  const [kind, setKind] = useState<RecordingKind>('reference');
  const [error, setError] = useState<string | null>(null);
  const setLink = (text: string) => {
    setLinkText(text);
    setError(null);
  };
  return {
    link,
    setLink,
    kind,
    setKind,
    error,
    take: (have) => {
      const video = parseYouTubeUrl(link);
      const problem = !video
        ? 'This isn’t a link to a YouTube video. In YouTube, choose Share, then Copy link.'
        : have.some((r) => r.youtubeId === video.youtubeId)
          ? 'This recording is already here.'
          : have.length >= RECORDINGS_MAX
            ? `A score can have ${RECORDINGS_MAX} recordings. Remove one first.`
            : null;
      if (!video || problem) {
        setError(problem);
        return null;
      }
      setLink('');
      return newRecording(video, kind);
    },
    reset: () => {
      setLink('');
      setKind('reference');
    },
  };
}

function KindSelect({
  value,
  onChange,
  label,
}: {
  value: RecordingKind;
  onChange: (kind: RecordingKind) => void;
  label: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value as RecordingKind)}
      className={`${FIELD} shrink-0 px-2`}
    >
      {RECORDING_KINDS.map((k) => (
        <option key={k.id} value={k.id}>
          {k.label}
        </option>
      ))}
    </select>
  );
}

/** Paste a link, say what it is, add it. Never a form of its own: it sits in one (Score Details). */
export function RecordingLinkField({
  draft,
  onAdd,
  search,
  autoFocus,
}: {
  draft: RecordingDraft;
  onAdd: () => void;
  /** What to look for on YouTube: the title and the composer. */
  search: string[];
  autoFocus?: boolean;
}) {
  const errorId = useId();
  return (
    <div className="flex flex-col gap-2">
      <input
        type="text"
        inputMode="url"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        autoFocus={autoFocus}
        value={draft.link}
        onChange={(e) => draft.setLink(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          onAdd();
        }}
        placeholder="Paste a YouTube link"
        aria-label="YouTube link"
        aria-invalid={draft.error !== null}
        aria-describedby={draft.error ? errorId : undefined}
        className={FIELD}
      />
      {draft.error && (
        <p id={errorId} role="alert" className="text-xs font-medium text-[var(--text-primary)]">
          {draft.error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <KindSelect value={draft.kind} onChange={draft.setKind} label="Kind of recording" />
        <button
          type="button"
          onClick={onAdd}
          className="inline-flex h-9 items-center gap-1 rounded-xl bg-[var(--bg-elevated)] px-3.5 text-xs font-semibold hover:opacity-85 pointer-coarse:h-11"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden /> Add
        </button>
        <a
          href={searchUrl(...search)}
          target="_blank"
          rel="noopener"
          className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-xl px-1.5 text-xs font-medium text-[var(--text-muted)] underline-offset-2 hover:text-[var(--text-primary)] hover:underline pointer-coarse:h-11"
        >
          <Search className="h-3.5 w-3.5" aria-hidden /> Search YouTube
        </a>
      </div>
    </div>
  );
}

/** A score's recordings, to name, sort by kind and remove (Score Details). */
export function RecordingList({
  recordings,
  onChange,
}: {
  recordings: ScoreRecording[];
  onChange: (next: ScoreRecording[]) => void;
}) {
  const change = (id: string, patch: Partial<ScoreRecording>) =>
    onChange(recordings.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  return (
    <ul className="flex flex-col gap-2">
      {recordings.map((rec) => {
        const name = recordingName(rec, recordings);
        return (
          <li key={rec.id} className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
            <input
              type="text"
              value={rec.title ?? ''}
              onChange={(e) => change(rec.id, { title: e.target.value || undefined })}
              placeholder={name}
              aria-label={`Name of ${name}`}
              className={`${FIELD} mr-1 flex-[1_1_12rem]`}
            />
            <KindSelect value={rec.kind} onChange={(kind) => change(rec.id, { kind })} label={`Kind of ${name}`} />
            <a
              href={watchUrl(rec)}
              target="_blank"
              rel="noopener"
              aria-label={`Open ${name} in YouTube`}
              title="Open in YouTube"
              className={ICON_BUTTON}
            >
              <ExternalLink className="h-4 w-4" aria-hidden />
            </a>
            <button
              type="button"
              onClick={() => onChange(recordings.filter((r) => r.id !== rec.id))}
              aria-label={`Remove ${name}`}
              title="Remove"
              className={ICON_BUTTON}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

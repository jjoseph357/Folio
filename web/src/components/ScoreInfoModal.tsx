import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Plus, Star, Tag, X } from 'lucide-react';
import type { PlaylistRecord, ScoreDetails, ScoreRecord } from '../types/score';
import {
  cleanDetails,
  countDetails,
  DETAIL_FIELDS,
  KEY_SUGGESTIONS,
  METRONOME_MARK_MAX,
  METRONOME_MARK_MIN,
} from '../services/scoreDetails';
import { rememberUserTags, removeSavedTag } from '../storage/tagLibrary';
import {
  formatFileSize,
  formatPageSize,
  formatResolution,
  getPdfFileInfo,
  type PdfFileInfo,
} from '../engine/pdfFileInfo';

interface ScoreInfoModalProps {
  open: boolean;
  score: ScoreRecord | null;
  playlists: PlaylistRecord[];
  availableTags: string[];
  onTagsChanged?: () => void;
  onSave: (updated: ScoreRecord) => void;
  onClose: () => void;
}

// Built once: toLocaleDateString makes a new formatter on every call, which is slow.
let dateFormat: Intl.DateTimeFormat | null = null;
function formatDate(ts: number): string {
  if (!ts) return '—';
  dateFormat ??= new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  return dateFormat.format(ts);
}

export const ScoreInfoModal: React.FC<ScoreInfoModalProps> = ({
  open,
  score,
  playlists,
  availableTags,
  onTagsChanged,
  onSave,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [title, setTitle] = useState('');
  const [composer, setComposer] = useState('');
  const [arranger, setArranger] = useState('');
  const [artist, setArtist] = useState('');
  const [instrumentation, setInstrumentation] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [favorite, setFavorite] = useState(false);
  const [playlistIds, setPlaylistIds] = useState<string[]>([]);
  // "More details": typed as text, the metronome mark included, and cleaned on save.
  const [details, setDetails] = useState<Record<string, string>>({});
  const [moreOpen, setMoreOpen] = useState(false);
  // Shown in the footer when you try to close with changes that aren't saved yet.
  const [confirmClose, setConfirmClose] = useState(false);
  const filledCount = countDetails(cleanDetails(details));
  // About the PDF itself, read in the background: null when it can't be read.
  // Kept with the score it describes, so another score's never shows for a moment.
  const [readFile, setReadFile] = useState<{ key: string; info: PdfFileInfo | null } | null>(
    null,
  );
  const scoreId = open ? score?.id : undefined;
  const pdfHash = score?.pdfHash;
  const fileKey = `${scoreId}:${pdfHash ?? ''}`;
  const fileInfo = readFile?.key === fileKey ? readFile.info : 'loading';
  useEffect(() => {
    if (!scoreId) return;
    let current = true;
    getPdfFileInfo(scoreId, pdfHash).then((info) => {
      if (current) setReadFile({ key: `${scoreId}:${pdfHash ?? ''}`, info });
    });
    return () => {
      current = false;
    };
  }, [scoreId, pdfHash]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && score && !dialog.open) {
      setTitle(score.title);
      setComposer(score.composer);
      setArranger(score.arranger);
      setArtist(score.artist);
      setInstrumentation(score.instrumentation);
      setTags(score.tags);
      setTagInput('');
      setFavorite(score.favorite);
      setPlaylistIds(score.playlistIds);
      const d: ScoreDetails = score.details ?? {};
      setDetails({
        ...Object.fromEntries(DETAIL_FIELDS.map((f) => [f.key, d[f.key] ?? ''])),
        metronomeMark: d.metronomeMark ? String(d.metronomeMark) : '',
      });
      setMoreOpen(countDetails(score.details) > 0);
      setConfirmClose(false);
      dialog.showModal();
    } else if ((!open || !score) && dialog.open) {
      dialog.close();
    }
  }, [open, score]);

  // When an on-screen keyboard takes the bottom of the screen, keep the whole window,
  // Save included, inside the part still visible. Listens only while open.
  const formRef = useRef<HTMLFormElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const showing = open && !!score;
  useEffect(() => {
    const vv = window.visualViewport;
    const dialog = dialogRef.current;
    if (!showing || !vv || !dialog) return;
    let frame = 0;
    let lastHeight = vv.height;
    let pinned = false;
    const unpin = () => {
      dialog.style.marginTop = '';
      dialog.style.marginBottom = '';
      if (formRef.current) formRef.current.style.maxHeight = '';
      pinned = false;
    };
    const fit = () => {
      frame = 0;
      const covered = vv.scale < 1.05 && window.innerHeight - vv.height > 80;
      if (!covered) {
        if (pinned) unpin();
        lastHeight = vv.height;
        return;
      }
      dialog.style.marginTop = `${Math.round(vv.offsetTop) + 8}px`;
      dialog.style.marginBottom = 'auto';
      if (formRef.current) {
        formRef.current.style.maxHeight = `${Math.max(160, Math.round(vv.height) - 16)}px`;
      }
      pinned = true;
      if (vv.height !== lastHeight) {
        lastHeight = vv.height;
        // The field being typed in stays in view in the shorter window
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && bodyRef.current?.contains(focused)) {
          focused.scrollIntoView({ block: 'nearest' });
        }
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(fit);
    };
    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    fit();
    return () => {
      vv.removeEventListener('resize', schedule);
      vv.removeEventListener('scroll', schedule);
      if (frame) cancelAnimationFrame(frame);
      unpin();
    };
  }, [showing]);

  const addTag = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    if (!tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setTags([...tags, clean]);
    }
    rememberUserTags([clean]);
    onTagsChanged?.();
    setTagInput('');
  };

  const removeTag = (tag: string) => {
    setTags(tags.filter((t) => t !== tag));
  };

  const togglePlaylist = (pid: string) => {
    setPlaylistIds((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid],
    );
  };

  /** The score as it would be saved now (a tag still being typed counts too). */
  const buildUpdated = (base: ScoreRecord): ScoreRecord => {
    const pending = tagInput.trim();
    const finalTags =
      pending && !tags.some((t) => t.toLowerCase() === pending.toLowerCase())
        ? [...tags, pending]
        : tags;
    return {
      ...base,
      title: title.trim() || base.title,
      composer: composer.trim(),
      arranger: arranger.trim(),
      artist: artist.trim(),
      instrumentation: instrumentation.trim(),
      details: cleanDetails(details),
      tags: finalTags,
      favorite,
      playlistIds,
    };
  };

  const editedFields = (r: ScoreRecord) =>
    JSON.stringify([
      r.title.trim(),
      r.composer.trim(),
      r.arranger.trim(),
      r.artist.trim(),
      r.instrumentation.trim(),
      cleanDetails(r.details) ?? null,
      r.tags,
      r.favorite,
      [...r.playlistIds].sort(),
    ]);
  const dirty = !!score && editedFields(buildUpdated(score)) !== editedFields(score);

  const save = () => {
    if (!score) return;
    const updated = buildUpdated(score);
    if (updated.tags.length > 0) {
      rememberUserTags(updated.tags);
      onTagsChanged?.();
    }
    onSave(updated);
    onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    save();
  };

  /** Close (X, Esc, a tap outside): asks first when there are unsaved changes. */
  const requestClose = () => {
    if (dirty) setConfirmClose(true);
    else onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="score-info-title"
      onCancel={(e) => {
        // Esc or a tap outside: keep the dialog open and ask, rather than lose edits
        if (dirty) {
          e.preventDefault();
          setConfirmClose(true);
        }
      }}
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,580px)]"
    >
      {score && (
        <form
          ref={formRef}
          onSubmit={handleSubmit}
          className="flex max-h-[88vh] min-h-0 flex-col"
        >
          {/* Save sits up here, always in view: an on-screen keyboard covers the bottom */}
          <div className="flex shrink-0 flex-col border-b border-[var(--border-subtle)]">
            <div className="flex items-center gap-1.5 py-3 pr-3 pl-6">
              <h1 id="score-info-title" className="min-w-0 flex-1 truncate text-base font-semibold">
                Score Details & Tags
              </h1>
              <button
                type="button"
                onClick={() => setFavorite((f) => !f)}
                title={favorite ? 'Remove from Favorites' : 'Add to Favorites'}
                aria-label={favorite ? 'Remove from Favorites' : 'Add to Favorites'}
                aria-pressed={favorite}
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors ${
                  favorite
                    ? 'bg-amber-500/15 text-amber-500'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]'
                }`}
              >
                <Star className={`h-4 w-4 ${favorite ? 'fill-current' : ''}`} />
              </button>
              <button
                type="submit"
                className="shrink-0 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold whitespace-nowrap text-[var(--accent-fg)] hover:opacity-90"
              >
                {confirmClose && dirty ? 'Save' : 'Save Details'}
              </button>
              <button
                type="button"
                onClick={requestClose}
                aria-label="Close"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {confirmClose && dirty ? (
              <div className="flex items-center gap-2 bg-amber-500/10 py-1.5 pr-3 pl-6">
                <span role="alert" className="mr-auto text-xs font-medium">
                  Save your changes?
                </span>
                <button
                  type="button"
                  onClick={() => setConfirmClose(false)}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]"
                >
                  Keep Editing
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-red-500 hover:bg-red-500/10"
                >
                  Discard
                </button>
              </div>
            ) : (
              dirty && (
                <span className="-mt-1.5 inline-flex items-center gap-1.5 pb-2 pl-6 text-[11px] font-medium text-amber-500">
                  <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
                  Unsaved changes
                </span>
              )
            )}
          </div>

          <div
            ref={bodyRef}
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-6 pt-4 pb-6"
          >

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)] sm:col-span-2">
              Title
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
              Composer
              <input
                type="text"
                value={composer}
                onChange={(e) => setComposer(e.target.value)}
                placeholder="e.g. Frédéric Chopin"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
              Arranger
              <input
                type="text"
                value={arranger}
                onChange={(e) => setArranger(e.target.value)}
                placeholder="e.g. Franz Liszt"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
              Artist / Performer
              <input
                type="text"
                value={artist}
                onChange={(e) => setArtist(e.target.value)}
                placeholder="e.g. Bill Evans"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
              Instrumentation
              <input
                type="text"
                value={instrumentation}
                onChange={(e) => setInstrumentation(e.target.value)}
                placeholder="e.g. Violin, Piano"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
              <span className="text-[11px] font-normal">Which instruments or voices play.</span>
            </label>
          </div>

          {/* Tags */}
          <div className="flex flex-col gap-2">
            <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)]">
              <Tag className="h-3.5 w-3.5" /> Tags
            </span>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <span
                  key={t}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)]/15 px-2.5 py-1 text-xs font-medium text-[var(--accent)]"
                >
                  {t}
                  <button
                    type="button"
                    onClick={() => removeTag(t)}
                    aria-label={`Remove ${t}`}
                    className="hover:text-red-500"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addTag(tagInput);
                  }
                }}
                placeholder="Create a new tag and press Enter…"
                className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs outline-none focus:border-[var(--accent)]"
              />
              <button
                type="button"
                onClick={() => addTag(tagInput)}
                className="inline-flex items-center gap-1 rounded-xl bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold hover:opacity-85"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>

            {(() => {
              const reusable = availableTags.filter(
                (st) => !tags.some((t) => t.toLowerCase() === st.toLowerCase()),
              );
              if (reusable.length === 0) {
                return (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {availableTags.length === 0
                      ? 'Tags you create will automatically appear here as 1-tap options for all your other scores.'
                      : 'All tags from your library are already added to this score.'}
                  </p>
                );
              }
              return (
                <div className="flex flex-col gap-1">
                  <span className="text-[10px] font-medium text-[var(--text-muted)]">
                    Your Tag Library
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {reusable.map((st) => (
                      <span
                        key={st}
                        className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--text-muted)]"
                      >
                        <button
                          type="button"
                          onClick={() => addTag(st)}
                          className="py-0.5 pr-1 pl-2.5 hover:text-[var(--text-primary)]"
                        >
                          + {st}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            removeSavedTag(st);
                            onTagsChanged?.();
                          }}
                          title={`Remove "${st}" from tag suggestions`}
                          aria-label={`Remove ${st} from tag suggestions`}
                          className="py-0.5 pr-1.5 pl-0.5 opacity-55 hover:text-red-500 hover:opacity-100"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Playlists */}
          {playlists.length > 0 && (
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-[var(--text-muted)]">
                Playlists / Setlists
              </span>
              <div className="flex flex-wrap gap-1.5">
                {playlists.map((pl) => {
                  const active = playlistIds.includes(pl.id);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => togglePlaylist(pl.id)}
                      className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                      }`}
                    >
                      {pl.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Less common details, tucked away until wanted. All of them are searchable. */}
          <div className="rounded-xl border border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              aria-expanded={moreOpen}
              className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <span>
                More details
                <span className="ml-1.5 font-normal opacity-75">
                  {filledCount > 0
                    ? `· ${filledCount} filled in`
                    : '· key, opus, tempo, publisher…'}
                </span>
              </span>
              <ChevronDown
                className={`h-4 w-4 transition-transform ${moreOpen ? 'rotate-180' : ''}`}
              />
            </button>
            {moreOpen && (
              <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] p-3.5 sm:grid-cols-2">
                {DETAIL_FIELDS.map((f) => (
                  <React.Fragment key={f.key}>
                    <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
                      {f.label}
                      <input
                        type="text"
                        value={details[f.key] ?? ''}
                        onChange={(e) => setDetails((d) => ({ ...d, [f.key]: e.target.value }))}
                        placeholder={f.placeholder}
                        list={f.key === 'key' ? 'score-key-suggestions' : undefined}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      {f.hint && <span className="text-[11px] font-normal">{f.hint}</span>}
                    </label>
                    {f.key === 'tempo' && (
                      <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
                        Metronome mark
                        <span className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 focus-within:border-[var(--accent)]">
                          <span className="text-sm text-[var(--text-primary)]" aria-hidden>
                            ♩ =
                          </span>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={METRONOME_MARK_MIN}
                            max={METRONOME_MARK_MAX}
                            value={details.metronomeMark ?? ''}
                            onChange={(e) =>
                              setDetails((d) => ({ ...d, metronomeMark: e.target.value }))
                            }
                            placeholder="e.g. 120"
                            aria-label="Metronome mark in beats per minute"
                            className="min-w-0 flex-1 bg-transparent py-2 text-sm text-[var(--text-primary)] outline-none"
                          />
                        </span>
                        <span className="text-[10px] font-normal">
                          {score.metronome
                            ? 'Your saved metronome setup for this score is kept.'
                            : "The metronome starts here until you change it."}
                        </span>
                      </label>
                    )}
                  </React.Fragment>
                ))}
                <datalist id="score-key-suggestions">
                  {KEY_SUGGESTIONS.map((k) => (
                    <option key={k} value={k} />
                  ))}
                </datalist>
              </div>
            )}
          </div>

          {/* Read-only dates & page stats */}
          <div className="flex flex-col gap-1 rounded-xl bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[11px] text-[var(--text-muted)]">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <span>Added: {formatDate(score.addedAt)}</span>
              <span>Last opened: {formatDate(score.lastOpenedAt)}</span>
              <span>{score.pageCount === 1 ? '1 page' : `${score.pageCount} pages`}</span>
            </div>
            {fileInfo === 'loading' ? (
              <span aria-live="polite">Reading the file…</span>
            ) : (
              fileInfo && (
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                  <span>File: {formatFileSize(fileInfo.bytes)}</span>
                  <span>
                    Page: {formatPageSize(fileInfo.pageWidthPt, fileInfo.pageHeightPt)}
                  </span>
                  <span>Resolution: {formatResolution(fileInfo)}</span>
                </div>
              )
            )}
          </div>
          </div>
        </form>
      )}
    </dialog>
  );
};

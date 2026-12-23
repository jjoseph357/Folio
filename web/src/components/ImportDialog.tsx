import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  FileArchive,
  FileText,
  Image as ImageIcon,
  Upload,
  X,
} from 'lucide-react';
import { WindowHeader } from './WindowHeader';
import { rememberUserTags } from '../storage/tagLibrary';
import { ShareSheetSetup } from './ShareSheetSetup';
import { lookupImslpFile, parseImslpFileName, titleFromFileName } from '../services/imslpFiles';

export interface BatchImportResult {
  importedCount: number;
  failures: string[];
}

interface ImportDialogProps {
  open: boolean;
  availableTags: string[];
  onTagsChanged?: () => void;
  onImportBatch: (
    files: File[],
    meta: {
      title: string;
      composer: string;
      arranger: string;
      artist: string;
      instrumentation: string;
      tags: string[];
    },
    onProgress: (msg: string) => void,
  ) => Promise<BatchImportResult>;
  onClose: () => void;
  /** Whether Folio's server is reachable (the share-sheet shortcut goes through it). */
  serverOnline?: boolean;
}

export const ImportDialog: React.FC<ImportDialogProps> = ({
  open,
  availableTags,
  onTagsChanged,
  onImportBatch,
  onClose,
  serverOnline = true,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [files, setFiles] = useState<File[]>([]);
  const [title, setTitle] = useState('');
  const [composer, setComposer] = useState('');
  const [arranger, setArranger] = useState('');
  const [artist, setArtist] = useState('');
  const [instrumentation, setInstrumentation] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** Filling in a file downloaded from IMSLP from its work page. */
  const [imslpState, setImslpState] = useState<'idle' | 'looking' | 'found' | 'none'>('idle');
  const lookupIdRef = useRef(0);
  /** Values Folio filled in for one file, cleared again if more files are added. */
  const autoFilledRef = useRef<Partial<Record<'title' | 'composer' | 'arranger' | 'instrumentation', string>>>({});

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setFiles([]);
      setTitle('');
      setComposer('');
      setArranger('');
      setArtist('');
      setInstrumentation('');
      setTags([]);
      setTagInput('');
      setProgress('');
      setError(null);
      setImslpState('idle');
      lookupIdRef.current++;
      autoFilledRef.current = {};
      dialog.showModal();
      // Its Add button is at the bottom, so it was left scrolled down there last time.
      dialog.querySelector('.folio-window-body')?.scrollTo(0, 0);
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleFilesSelected = (picked: FileList | null) => {
    if (!picked || picked.length === 0) return;
    const list = Array.from(picked);
    // Allow adding multiple batches before clicking Add to Library
    const merged = [...files, ...list];
    setFiles(merged);
    const lookupId = ++lookupIdRef.current;
    setImslpState('idle');
    if (merged.length > 1) {
      // The fields now apply to every file: drop what was filled in for the first one alone.
      const auto = autoFilledRef.current;
      const clear = (v: string, key: keyof typeof auto) => (auto[key] !== undefined && v === auto[key] ? '' : v);
      setTitle((v) => clear(v, 'title'));
      setComposer((v) => clear(v, 'composer'));
      setArranger((v) => clear(v, 'arranger'));
      setInstrumentation((v) => clear(v, 'instrumentation'));
      autoFilledRef.current = {};
    }
    if (!title && merged.length === 1) {
      const file = merged[0];
      const prefill = titleFromFileName(file.name);
      setTitle(prefill);
      autoFilledRef.current = { title: prefill };
      if (parseImslpFileName(file.name)) {
        setImslpState('looking');
        lookupImslpFile(file.name).then((found) => {
          if (lookupIdRef.current !== lookupId) return; // another file was picked since
          if (!found) {
            setImslpState('none');
            return;
          }
          setImslpState('found');
          // Only fill what the user hasn't typed themselves.
          const auto = autoFilledRef.current;
          setTitle((t) => {
            if (t !== prefill) return t;
            auto.title = found.title;
            return found.title;
          });
          const fill = (key: 'composer' | 'arranger' | 'instrumentation', value: string | undefined) =>
            (v: string) => {
              if (v || !value) return v;
              auto[key] = value;
              return value;
            };
          setComposer(fill('composer', found.composer));
          setInstrumentation(fill('instrumentation', found.meta.instrumentation));
          setArranger(fill('arranger', found.meta.arranger));
        });
      }
    }
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const pdfCount = files.filter(
    (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
  ).length;
  const imgCount = files.filter((f) => f.type.startsWith('image/')).length;
  const areOnlyImages = files.length > 0 && imgCount === files.length;

  const moveFile = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= files.length) return;
    const copy = [...files];
    [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
    setFiles(copy);
  };

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  };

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (files.length === 0) return;

    setBusy(true);
    setError(null);
    setProgress(`Importing ${files.length} file${files.length === 1 ? '' : 's'}…`);
    try {
      const result = await onImportBatch(
        files,
        {
          title: title.trim(),
          composer: composer.trim(),
          arranger: arranger.trim(),
          artist: artist.trim(),
          instrumentation: instrumentation.trim(),
          tags,
        },
        setProgress,
      );
      if (result.failures.length > 0) {
        setError(
          `Imported ${result.importedCount}, failed ${result.failures.length}: ${result.failures.join('; ')}`,
        );
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(false);
      setProgress('');
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="import-dialog-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,580px)]"
    >
      <form
        onSubmit={handleSubmit}
        className="flex min-h-0 flex-col"
      >
        <WindowHeader
          id="import-dialog-title"
          title="Import Sheet Music"
          onClose={onClose}
        />

        <div className="folio-window-body flex flex-col gap-4 px-5 pt-4 pb-5 sm:px-6 sm:pb-6">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="application/pdf,.pdf,image/png,image/jpeg,image/webp,.folio,.foliolib,.folio-backup,application/json"
            onChange={(e) => handleFilesSelected(e.target.files)}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-6 py-7 transition-colors hover:border-[var(--accent)]"
          >
            <Upload className="h-6 w-6 text-[var(--accent)]" />
            <span className="text-sm font-medium">
              {files.length === 0
                ? 'Select PDFs, Images, .folio Files, or a .foliolib Backup'
                : `${files.length} file${files.length === 1 ? '' : 's'} queued · Click to add more`}
            </span>
            <span className="text-xs text-[var(--text-muted)]">
              Multiple PDFs import as separate scores · Multiple images compile into one score
            </span>
          </button>

          {files.length > 0 && (
            <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto rounded-xl bg-[var(--bg-canvas)] p-2">
              {files.map((f, idx) => {
                const lower = f.name.toLowerCase();
                const isImg = f.type.startsWith('image/');
                const isFolio = /\.(folio|foliolib|folio-backup)$/.test(lower);
                return (
                  <div
                    key={`${f.name}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {isImg ? (
                        <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      ) : isFolio ? (
                        <FileArchive className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      )}
                      <span className="truncate">{f.name}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {areOnlyImages && files.length > 1 && (
                        <>
                          <button
                            type="button"
                            onClick={() => moveFile(idx, -1)}
                            disabled={idx === 0}
                            className="rounded p-0.5 hover:bg-[var(--bg-elevated)] disabled:opacity-25"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveFile(idx, 1)}
                            disabled={idx === files.length - 1}
                            className="rounded p-0.5 hover:bg-[var(--bg-elevated)] disabled:opacity-25"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => removeFile(idx)}
                        aria-label={`Remove ${f.name}`}
                        className="rounded p-0.5 text-[var(--text-muted)] hover:text-red-500"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Metadata (optional; applied to single score or shared across batch) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {pdfCount <= 1 && (
              <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)] sm:col-span-2">
                Title {files.length > 1 && areOnlyImages ? '(Combined Score)' : '(Optional)'}
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Auto-filled from filename"
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
                {imslpState !== 'idle' && (
                  <span className="text-[11px] font-normal" aria-live="polite">
                    {imslpState === 'looking'
                      ? 'Looking this file up on IMSLP…'
                      : imslpState === 'found'
                        ? 'Filled in from IMSLP, plus key, opus and publisher where IMSLP lists them.'
                        : 'Couldn’t find this file on IMSLP, so only its name was used.'}
                  </span>
                )}
              </label>
            )}
            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
              Composer
              <input
                type="text"
                value={composer}
                onChange={(e) => setComposer(e.target.value)}
                placeholder="e.g. Chopin"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
              Arranger / Artist
              <input
                type="text"
                value={arranger}
                onChange={(e) => setArranger(e.target.value)}
                placeholder="e.g. Bill Evans"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
              Instrumentation
              <input
                type="text"
                value={instrumentation}
                onChange={(e) => setInstrumentation(e.target.value)}
                placeholder="e.g. Violin + Piano"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
              Tags (Enter to add)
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
                placeholder="Type a tag and press Enter…"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>
          </div>

          {/* User's Reusable Tag Chips */}
          <div className="flex flex-wrap gap-1">
            {tags.map((t) => (
              <span
                key={t}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]"
              >
                {t}
                <button
                  type="button"
                  onClick={() => setTags(tags.filter((x) => x !== t))}
                  className="hover:text-red-500"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            {availableTags
              .filter((s) => !tags.some((t) => t.toLowerCase() === s.toLowerCase()))
              .map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => addTag(s)}
                  className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                >
                  + {s}
                </button>
              ))}
          </div>

          <ShareSheetSetup serverOnline={serverOnline} />

          {error && (
            <div className="rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-xs text-[var(--text-muted)]">{progress}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl px-4 py-2 text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || files.length === 0}
                className="rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
              >
                {busy
                  ? 'Importing…'
                  : pdfCount > 1
                    ? `Import ${pdfCount} Scores`
                    : 'Add to Library'}
              </button>
            </div>
          </div>
        </div>
      </form>
    </dialog>
  );
};

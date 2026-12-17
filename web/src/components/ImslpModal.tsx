import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  Download,
  ExternalLink,
  Library,
  Loader2,
  Search,
  Star,
  Upload,
  X,
} from 'lucide-react';
import {
  fetchImslpWorkFiles,
  searchImslp,
  type ImslpFileItem,
  type ImslpSearchItem,
} from '../services/imslpClient';

interface ImslpModalProps {
  open: boolean;
  onImportImslpPdf: (
    pdfBytes: Uint8Array,
    title: string,
    composer: string,
  ) => Promise<void>;
  onClose: () => void;
}

function formatDownloads(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

type EditionSort = 'best' | 'downloads' | 'rating';

export const ImslpModal: React.FC<ImslpModalProps> = ({
  open,
  onImportImslpPdf,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ImslpSearchItem[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [selectedWork, setSelectedWork] = useState<ImslpSearchItem | null>(null);
  const [files, setFiles] = useState<ImslpFileItem[]>([]);
  const [editionSort, setEditionSort] = useState<EditionSort>('best');
  const [loading, setLoading] = useState(false);

  const sortedFiles = useMemo(() => {
    if (editionSort === 'best') return files;
    return [...files].sort((a, b) => {
      if (editionSort === 'downloads') return b.downloads - a.downloads;
      const ra = a.rating ?? -1;
      const rb = b.rating ?? -1;
      if (rb !== ra) return rb - ra;
      return b.downloads - a.downloads;
    });
  }, [files, editionSort]);
  const [importingFile, setImportingFile] = useState(false);
  const [draggingPdf, setDraggingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setHasSearched(true);
    setError(null);
    setSelectedWork(null);
    setFiles([]);
    try {
      const items = await searchImslp(query.trim());
      setResults(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'IMSLP search failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSelectWork = async (work: ImslpSearchItem) => {
    setSelectedWork(work);
    setLoading(true);
    setError(null);
    setFiles([]);
    try {
      const list = await fetchImslpWorkFiles(work.pageTitle);
      setFiles(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load work files');
    } finally {
      setLoading(false);
    }
  };

  const handleLocalDownloadedPdf = async (file: File | undefined) => {
    if (!file || !selectedWork) return;
    setImportingFile(true);
    setError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await onImportImslpPdf(bytes, selectedWork.workTitle, selectedWork.composer);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import PDF');
    } finally {
      setImportingFile(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="imslp-dialog-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,660px)]"
    >
      <div className="flex max-h-[86vh] flex-col gap-4 p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Library className="h-4 w-4 text-[var(--accent)]" />
            <h1 id="imslp-dialog-title" className="text-base font-semibold">
              IMSLP Public Domain Catalog
            </h1>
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

        <form onSubmit={handleSearch} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search IMSLP by composer or work title…"
              autoFocus
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 pr-3 pl-10 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
          >
            Search
          </button>
        </form>

        {error && (
          <div className="rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">
            {error}
          </div>
        )}

        <div className="flex min-h-[260px] flex-1 flex-col gap-3 overflow-y-auto">
          {selectedWork ? (
            <>
              <div className="flex items-center justify-between rounded-xl bg-[var(--bg-canvas)] px-3 py-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedWork(null);
                    setFiles([]);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> Back to results
                </button>
                <a
                  href={selectedWork.pageUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  Work Page <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              <div className="px-1">
                <h2 className="text-sm font-semibold">{selectedWork.workTitle}</h2>
                {selectedWork.composer && (
                  <p className="text-xs text-[var(--text-muted)]">
                    {selectedWork.composer}
                  </p>
                )}
              </div>

              {/* Pre-filled 1-step dropzone for the PDF downloaded from IMSLP */}
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => handleLocalDownloadedPdf(e.target.files?.[0])}
                className="hidden"
              />
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDraggingPdf(true);
                }}
                onDragLeave={() => setDraggingPdf(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDraggingPdf(false);
                  handleLocalDownloadedPdf(e.dataTransfer.files?.[0]);
                }}
                className={`flex items-center justify-between gap-3 rounded-2xl border border-dashed px-4 py-3 transition-colors ${
                  draggingPdf
                    ? 'border-[var(--accent)] bg-[var(--accent)]/10'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold">
                    Step 1: Click an edition below to download on IMSLP · Step 2: Drop PDF here
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    IMSLP requires browser verification for downloads; dropping here auto-fills "{selectedWork.workTitle}" & composer.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={importingFile}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-[var(--accent-fg)]"
                >
                  {importingFile ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  Select PDF
                </button>
              </div>

              {loading ? (
                <div className="flex flex-1 items-center justify-center py-8 text-xs text-[var(--text-muted)]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading editions…
                </div>
              ) : files.length === 0 ? (
                <p className="py-6 text-center text-xs text-[var(--text-muted)]">
                  Open the IMSLP work page above to pick a score PDF, then drop it here.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {/* Edition Sort Pills */}
                  <div className="flex items-center justify-between gap-2 px-0.5">
                    <span className="text-[11px] font-medium text-[var(--text-muted)]">
                      {sortedFiles.length} PDF edition{sortedFiles.length === 1 ? '' : 's'}
                    </span>
                    <div className="flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] p-0.5 text-[11px]">
                      {(
                        [
                          ['best', 'Best'],
                          ['downloads', 'Downloads'],
                          ['rating', 'Rating'],
                        ] as [EditionSort, string][]
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setEditionSort(key)}
                          className={`rounded-full px-2.5 py-0.5 font-semibold ${
                            editionSort === key
                              ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {sortedFiles.map((f, idx) => (
                    <div
                      key={f.fileName}
                      className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {idx === 0 && editionSort === 'best' && f.downloads > 0 && (
                            <span className="shrink-0 rounded-full bg-[var(--accent)]/15 px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent)]">
                              Top Pick
                            </span>
                          )}
                          <p className="truncate text-xs font-semibold">
                            {f.displayName}
                          </p>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                          <span className="inline-flex items-center gap-1 font-medium text-[var(--text-primary)]">
                            <Download className="h-3 w-3 text-[var(--accent)]" />
                            {formatDownloads(f.downloads)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Star
                              className={`h-3 w-3 ${
                                f.rating
                                  ? 'fill-amber-400 text-amber-400'
                                  : 'text-[var(--text-muted)] opacity-50'
                              }`}
                            />
                            {f.rating
                              ? `${f.rating.toFixed(1)} (${f.ratingCount})`
                              : 'Unrated'}
                          </span>
                          {f.pagesLabel && <span>{f.pagesLabel}</span>}
                          {f.sizeLabel && <span>{f.sizeLabel}</span>}
                        </div>

                        <p className="mt-0.5 truncate text-[10px] text-[var(--text-muted)] opacity-75">
                          {f.fileName}
                        </p>
                      </div>
                      <a
                        href={f.directUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Download
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : loading ? (
            <div className="flex flex-1 items-center justify-center py-12 text-xs text-[var(--text-muted)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Searching IMSLP…
            </div>
          ) : results.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center text-xs text-[var(--text-muted)]">
              <p>
                {hasSearched
                  ? `No IMSLP works matched "${query}". Try searching by composer or work title.`
                  : 'Search tens of thousands of public-domain scores on IMSLP.'}
              </p>
              <div className="flex flex-wrap justify-center gap-1.5 pt-1">
                {['Nocturnes', 'Sonatas', 'Preludes'].map(
                  (sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => setQuery(sample)}
                      className="rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:opacity-85"
                    >
                      {sample}
                    </button>
                  ),
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {results.map((item) => (
                <button
                  key={item.pageTitle}
                  type="button"
                  onClick={() => handleSelectWork(item)}
                  className="flex flex-col items-start gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--accent)]"
                >
                  <span className="text-sm font-semibold">{item.workTitle}</span>
                  {item.composer && (
                    <span className="text-xs text-[var(--accent)]">
                      {item.composer}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
};

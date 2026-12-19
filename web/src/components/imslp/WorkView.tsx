import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  Download,
  ExternalLink,
  FileText,
  Layers,
  Loader2,
  Star,
  Play,
  Upload,
} from 'lucide-react';
import {
  fetchImslpWork,
  type ImslpFileItem,
  type ImslpWorkDetail,
  type ImslpWorkSummary,
} from '../../services/imslpClient';
import { editionTitle, formatCount, sortEditions, type EditionSort } from './format';
import { ScoreThumb } from './ScoreThumb';
import { EditionPreview } from './EditionPreview';

interface WorkViewProps {
  work: ImslpWorkSummary;
  onBack: () => void;
  /** Ask the modal to open the file picker; the edition (if any) labels the import. */
  onRequestImport: (edition: ImslpFileItem | null) => void;
  /** Try an edition's published pages in Folio's reader. */
  onPlayEdition: (edition: ImslpFileItem) => void;
}

type SectionFilter = 'scores' | 'arrangements' | 'all';

/** Editions drawn at first, and added each time you near the end: a work can have 200. */
const EDITIONS_STEP = 36;

const EDITION_SORTS: Array<[EditionSort, string]> = [
  ['best', 'Best'],
  ['downloads', 'Downloads'],
  ['rating', 'Rating'],
  ['pages', 'Shortest'],
];

export const WorkView: React.FC<WorkViewProps> = ({
  work,
  onBack,
  onRequestImport,
  onPlayEdition,
}) => {
  const [detail, setDetail] = useState<ImslpWorkDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<SectionFilter>('scores');
  const [sort, setSort] = useState<EditionSort>('best');
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [shownCount, setShownCount] = useState(EDITIONS_STEP);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDetail(null);
    setPreviewIndex(null);
    fetchImslpWork(work.pageTitle)
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
        const hasScores = d.files.some((f) => !f.isArrangement);
        setSection(hasScores ? 'scores' : 'all');
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load editions');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [work.pageTitle]);

  const info = detail?.work ?? work;
  const files = detail?.files ?? [];
  const scoreFiles = files.filter((f) => !f.isArrangement);
  const arrFiles = files.filter((f) => f.isArrangement);

  const visible = useMemo(() => {
    const base = section === 'scores' ? scoreFiles : section === 'arrangements' ? arrFiles : files;
    return sortEditions(base, sort);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, section, sort]);

  // A new list starts with its first few editions again.
  useEffect(() => setShownCount(EDITIONS_STEP), [visible]);
  const hasMore = shownCount < visible.length;
  // The next few are added well before you reach the end, so scrolling never waits.
  useEffect(() => {
    const target = moreRef.current;
    if (!hasMore || !target) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setShownCount((n) => n + EDITIONS_STEP);
      },
      { root: scrollerRef.current, rootMargin: '0px 0px 1200px 0px' },
    );
    io.observe(target);
    return () => io.disconnect();
  }, [hasMore, shownCount]);

  const facts: Array<[string, string | null]> = [
    ['Opus / Cat.', info.opus],
    ['Key', info.key],
    ['Composed', info.year],
    ['Period', info.period],
    ['Instrumentation', info.instrumentation],
    ['Movements', info.movements],
  ];

  const stats = detail?.stats;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scrollerRef} className="mb-4 min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-1">
        {/* Solid, not blurred: a blur behind a sticky bar is redone on every scroll frame. */}
        <div className="sticky -top-1 z-10 -mx-5 mb-3 flex items-center justify-between gap-2 bg-[var(--bg-surface)] px-5 py-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> Results
          </button>
          <div className="flex items-center gap-2">
            {visible[0]?.thumbUrl && (
              <button
                type="button"
                onClick={() => onPlayEdition(visible[0])}
                title={`Play ${editionTitle(visible[0])} in Folio`}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90"
              >
                <Play className="h-3.5 w-3.5 fill-current" /> Play top pick
              </button>
            )}
            <button
              type="button"
              onClick={() => onRequestImport(null)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold hover:opacity-85"
            >
              <Upload className="h-3.5 w-3.5" /> Import a PDF
            </button>
            <a
              href={info.pageUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              IMSLP page <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>

        {/* Work header */}
        <div className="flex gap-4">
          <ScoreThumb
            src={info.thumbUrl ?? work.thumbUrl}
            alt={`First page of ${info.workTitle}`}
            eager
            className="aspect-[3/4] w-28 shrink-0 rounded-xl border border-[var(--border-subtle)] sm:w-36"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 className="text-lg leading-tight font-semibold">{info.workTitle}</h2>
            {info.composer && <p className="text-sm text-[var(--accent)]">{info.composer}</p>}
            {info.alternativeTitle && (
              <p className="line-clamp-2 text-xs text-[var(--text-muted)] italic">
                {info.alternativeTitle}
              </p>
            )}
            <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
              {facts
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <React.Fragment key={k}>
                    <dt className="text-[var(--text-muted)]">{k}</dt>
                    <dd className="min-w-0 truncate">{v}</dd>
                  </React.Fragment>
                ))}
            </dl>
            {stats && (
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                <span className="inline-flex items-center gap-1 font-semibold">
                  <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
                  {formatCount(stats.totalDownloads)} downloads
                </span>
                {stats.rating !== null && (
                  <span className="inline-flex items-center gap-1">
                    <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                    {stats.rating.toFixed(1)}
                    <span className="text-[var(--text-muted)]">
                      ({stats.ratingCount.toLocaleString()})
                    </span>
                  </span>
                )}
                <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                  <Layers className="h-3.5 w-3.5" />
                  {files.length} PDFs
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Editions */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-0.5 rounded-full bg-[var(--bg-elevated)] p-0.5 text-xs">
            {(
              [
                ['scores', `Scores (${scoreFiles.length})`],
                ['arrangements', `Arrangements (${arrFiles.length})`],
                ['all', `All (${files.length})`],
              ] as Array<[SectionFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSection(key)}
                className={`rounded-full px-3 py-1 font-semibold ${
                  section === key
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-0.5 rounded-full bg-[var(--bg-elevated)] p-0.5 text-[11px]">
            {EDITION_SORTS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSort(key)}
                className={`rounded-full px-2.5 py-0.5 font-semibold ${
                  sort === key
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="mt-3 rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">{error}</div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-14 text-xs text-[var(--text-muted)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading editions…
          </div>
        ) : visible.length === 0 ? (
          <p className="py-10 text-center text-xs text-[var(--text-muted)]">
            No PDF editions in this section.{' '}
            <a href={info.pageUrl} target="_blank" rel="noreferrer" className="text-[var(--accent)]">
              Open the work on IMSLP
            </a>
          </p>
        ) : (
          <>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {visible.slice(0, shownCount).map((f, idx) => (
                <EditionCard
                  key={f.fileName}
                  file={f}
                  index={idx}
                  topPick={idx === 0 && sort === 'best' && f.downloads > 0}
                  onOpen={setPreviewIndex}
                />
              ))}
            </div>
            {hasMore && <div ref={moreRef} className="h-px" aria-hidden />}
          </>
        )}
      </div>

      {previewIndex !== null && visible[previewIndex] && (
        <EditionPreview
          file={visible[previewIndex]}
          workTitle={info.workTitle}
          position={previewIndex + 1}
          count={visible.length}
          onPrev={previewIndex > 0 ? () => setPreviewIndex(previewIndex - 1) : undefined}
          onNext={
            previewIndex < visible.length - 1 ? () => setPreviewIndex(previewIndex + 1) : undefined
          }
          onClose={() => setPreviewIndex(null)}
          onImport={() => onRequestImport(visible[previewIndex])}
          onPlay={() => onPlayEdition(visible[previewIndex])}
        />
      )}
    </div>
  );
};

interface EditionCardProps {
  file: ImslpFileItem;
  index: number;
  topPick: boolean;
  onOpen: (index: number) => void;
}

/**
 * Redrawn only when its own edition changes. Cards are added a few dozen at a time rather than
 * skipped while off screen: skipping made each card cost more as it scrolled into view.
 */
const EditionCard = React.memo(function EditionCard({
  file: f,
  index,
  topPick,
  onOpen,
}: EditionCardProps) {
  return (
    <button
      type="button"
      onClick={() => onOpen(index)}
      className="group flex flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-left transition-[border-color] hover:border-[var(--accent)] focus-visible:border-[var(--accent)] focus-visible:outline-none"
    >
      <div className="relative">
        <ScoreThumb
          src={f.thumbUrl}
          alt={`First page of ${f.displayName}`}
          className="aspect-[3/4] w-full border-b border-[var(--border-subtle)]"
        />
        {topPick && (
          <span className="absolute top-2 left-2 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] font-bold text-[var(--accent-fg)] shadow">
            Top pick
          </span>
        )}
        {f.pageCount && (
          <span className="absolute right-2 bottom-2 inline-flex items-center gap-0.5 rounded-full bg-black/65 px-1.5 py-0.5 text-[10px] font-semibold text-white">
            <FileText className="h-2.5 w-2.5" />
            {f.pageCount} pp.
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 p-2.5">
        <p className="line-clamp-2 text-xs leading-snug font-semibold">{editionTitle(f)}</p>
        {f.arrangement && (
          <p className="truncate text-[11px] text-[var(--accent)]">{f.arrangement}</p>
        )}
        {(f.publisher || f.editor) && (
          <p className="line-clamp-2 text-[11px] text-[var(--text-muted)]">
            {f.publisher ?? `Ed. ${f.editor}`}
          </p>
        )}
        <div className="mt-auto flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pt-1.5 text-[11px] text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
            <Download className="h-3 w-3 text-[var(--accent)]" />
            {formatCount(f.downloads)}
          </span>
          {f.rating !== null && f.ratingCount > 0 && (
            <span className="inline-flex items-center gap-1">
              <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
              {f.rating.toFixed(1)} ({f.ratingCount})
            </span>
          )}
          {f.publishedYear && <span>{f.publishedYear}</span>}
        </div>
      </div>
    </button>
  );
});

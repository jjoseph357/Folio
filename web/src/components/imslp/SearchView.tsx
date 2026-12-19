import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Flame, Layers, Loader2, Play, Search, Star, UserRound, X } from 'lucide-react';
import {
  fetchImslpStats,
  loadKnownImslpStats,
  searchImslp,
  type ImslpComposerMatch,
  type ImslpSearchBy,
  type ImslpWorkStats,
  type ImslpWorkSummary,
} from '../../services/imslpClient';
import {
  INSTRUMENTS,
  PERIODS,
  RESULT_SORTS,
  formatCount,
  sortWorks,
  workMetaLine,
  type ResultSort,
} from './format';
import { ScoreThumb } from './ScoreThumb';

interface SearchViewProps {
  onOpenWork: (work: ImslpWorkSummary) => void;
  /** Try the work in Folio's reader (its published page images) without importing. */
  onPlayWork: (work: ImslpWorkSummary) => void;
}

const MODES: Array<[ImslpSearchBy, string]> = [
  ['any', 'Anything'],
  ['title', 'Title'],
  ['composer', 'Composer'],
];

const PLACEHOLDERS: Record<ImslpSearchBy, string> = {
  any: 'Title, composer, opus, key, catalogue no.… e.g. "Chopin nocturne Op.9"',
  title: 'Work title, e.g. "Clair de lune" or "Cello Suite"',
  composer: 'Composer name, e.g. "Debussy" or "Clara Schumann"',
};

const SUGGESTIONS: Array<{ label: string; q: string; by: ImslpSearchBy }> = [
  { label: 'Chopin nocturnes', q: 'Chopin nocturne', by: 'any' },
  { label: 'Moonlight Sonata', q: 'Piano Sonata No.14 Beethoven', by: 'any' },
  { label: 'Bach cello suites', q: 'Bach cello suite', by: 'any' },
  { label: 'Clair de lune', q: 'Clair de lune Debussy', by: 'any' },
  { label: 'Gymnopédies', q: 'Gymnopédies', by: 'title' },
  { label: 'Mozart', q: 'Mozart', by: 'composer' },
  { label: 'Clara Schumann', q: 'Clara Schumann', by: 'composer' },
  { label: 'Scott Joplin', q: 'Joplin', by: 'composer' },
];

/**
 * How long a page may wait for download counts before it shows anyway. Counts this device or
 * the server already has arrive well inside it; the rest fill in on the cards as they come.
 */
const RANK_TIMEOUT_MS = 700;
/** A page shown before its counts were in is re-sorted once they are, unless you've started
 *  looking through it or it's been showing this long. */
const RESORT_GRACE_MS = 4000;

// IMSLP has no list of its most downloaded works, so "Popular" gathers the most-edited works
// of the composers people play most (IMSLP category names), then ranks them by their real
// download counts. With an instrument chosen, it's that instrument's works, starting with
// the composers who wrote most for it.
const POPULAR_COMPOSERS = [
  'Bach, Johann Sebastian',
  'Beethoven, Ludwig van',
  'Mozart, Wolfgang Amadeus',
  'Chopin, Frédéric',
  'Vivaldi, Antonio',
  'Debussy, Claude',
  'Tchaikovsky, Pyotr',
  'Handel, George Frideric',
  'Schubert, Franz',
  'Brahms, Johannes',
  'Haydn, Joseph',
  'Liszt, Franz',
  'Mendelssohn, Felix',
  'Schumann, Robert',
  'Rachmaninoff, Sergei',
  'Dvořák, Antonín',
  'Grieg, Edvard',
  'Satie, Erik',
  'Ravel, Maurice',
  'Saint-Saëns, Camille',
  'Fauré, Gabriel',
  'Telemann, Georg Philipp',
  'Elgar, Edward',
  'Joplin, Scott',
];
const POPULAR_FOR_INSTRUMENT: Record<string, string[]> = {
  piano: [
    'Scarlatti, Domenico',
    'Clementi, Muzio',
    'Burgmüller, Friedrich',
    'Scriabin, Aleksandr',
    'Albéniz, Isaac',
    'Schumann, Clara',
  ],
  violin: ['Paganini, Niccolò', 'Kreisler, Fritz', 'Sarasate, Pablo de', 'Wieniawski, Henryk', 'Corelli, Arcangelo'],
  viola: ['Stamitz, Carl'],
  cello: ['Popper, David', 'Boccherini, Luigi', 'Offenbach, Jacques', 'Romberg, Bernhard'],
  'double bass': ['Bottesini, Giovanni'],
  flute: ['Quantz, Johann Joachim', 'Kuhlau, Friedrich', 'Doppler, Franz', 'Devienne, François'],
  oboe: ['Albinoni, Tomaso'],
  clarinet: ['Weber, Carl Maria von', 'Crusell, Bernhard Henrik'],
  bassoon: ['Weissenborn, Julius'],
  trumpet: ['Arban, Jean-Baptiste'],
  guitar: [
    'Sor, Fernando',
    'Giuliani, Mauro',
    'Carcassi, Matteo',
    'Tárrega, Francisco',
    'Carulli, Ferdinando',
    'Aguado, Dionisio',
  ],
  organ: ['Buxtehude, Dietrich', 'Pachelbel, Johann', 'Widor, Charles-Marie', 'Franck, César'],
  harpsichord: ['Scarlatti, Domenico', 'Couperin, François', 'Rameau, Jean-Philippe'],
  voice: ['Verdi, Giuseppe', 'Puccini, Giacomo', 'Purcell, Henry'],
  choir: ['Palestrina, Giovanni Pierluigi da', 'Byrd, William', 'Monteverdi, Claudio'],
  orchestra: ['Wagner, Richard', 'Mahler, Gustav', 'Sibelius, Jean', 'Verdi, Giuseppe'],
};
/** Composers asked about for one list: fewer requests to IMSLP, less waiting, less battery. */
const POPULAR_COMPOSER_COUNT = 24;

function popularComposersFor(instrument: string): string[] {
  const list = [...new Set([...(POPULAR_FOR_INSTRUMENT[instrument] ?? []), ...POPULAR_COMPOSERS])];
  return list.slice(0, POPULAR_COMPOSER_COUNT);
}

/** Works taken from each composer per page of popular pieces. */
const POPULAR_PER_ROUND = 2;
const POPULAR_AT_ONCE = 6;
/** Popular pieces wait a little longer for their download counts: the ranking is the point. */
const POPULAR_RANK_TIMEOUT_MS = 1500;
/** Lists already gathered this visit, so switching back is instant and costs nothing. */
const popularCache = new Map<string, { at: number; lists: ImslpWorkSummary[][] }>();
const POPULAR_CACHE_MS = 30 * 60 * 1000;

/**
 * For pianists, piano pieces rather than every song or sonata with a piano part. Other
 * instruments keep everything IMSLP lists for them.
 */
function featuresInstrument(w: ImslpWorkSummary, instrument: string): boolean {
  if (instrument !== 'piano') return true;
  return /^(solo )?(piano|keyboard)\b/.test((w.instrumentation ?? '').toLowerCase().trim());
}

const selectClass =
  'h-8 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]';

export const SearchView: React.FC<SearchViewProps> = ({ onOpenWork, onPlayWork }) => {
  const [query, setQuery] = useState('');
  const [by, setBy] = useState<ImslpSearchBy>('any');
  const [instrument, setInstrument] = useState('');
  const [period, setPeriod] = useState('');
  const [sort, setSort] = useState<ResultSort>('popular');

  const [pages, setPages] = useState<ImslpWorkSummary[][]>([]);
  const [stats, setStats] = useState<Map<string, ImslpWorkStats | null>>(() => new Map());
  const [timedOutPages, setTimedOutPages] = useState<Set<number>>(() => new Set());
  /** Card order of pages shown before all their counts were in, so cards don't jump about. */
  const [orders, setOrders] = useState<Map<number, { order: string[]; final: boolean }>>(
    () => new Map(),
  );
  const revealedAt = useRef(new Map<number, number>());
  const lastInteraction = useRef(0);
  /** Words IMSLP had nothing for, left out of the search that found these. */
  const [dropped, setDropped] = useState<string[]>([]);
  const [composers, setComposers] = useState<ImslpComposerMatch[]>([]);
  const [composer, setComposer] = useState<ImslpComposerMatch | null>(null);
  const [within, setWithin] = useState('');
  const [total, setTotal] = useState<number | null>(null);
  const [next, setNext] = useState<{ q: string; offset: number } | null>(null);
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestId = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  /** Showing popular pieces rather than a search. */
  const [popular, setPopular] = useState(false);
  const [popularProgress, setPopularProgress] = useState(0);
  const [popularComposerCount, setPopularComposerCount] = useState(POPULAR_COMPOSER_COUNT);
  const popularPool = useRef<ImslpWorkSummary[][]>([]);
  const popularRound = useRef(0);
  const popularAbort = useRef<AbortController | null>(null);
  /** `popular` for callbacks made before the next render. */
  const popularRef = useRef(false);
  popularRef.current = popular;

  // Counts that arrive together are drawn together: one render per frame, not one per work.
  const statsBuffer = useRef(new Map<string, ImslpWorkStats | null>());
  const statsFrame = useRef<number | null>(null);
  const timers = useRef(new Set<number>());
  useEffect(
    () => () => {
      popularAbort.current?.abort();
      if (statsFrame.current !== null) cancelAnimationFrame(statsFrame.current);
      for (const t of timers.current) clearTimeout(t);
    },
    [],
  );
  const flushStats = useCallback(() => {
    statsFrame.current = null;
    const batch = statsBuffer.current;
    if (batch.size === 0) return;
    statsBuffer.current = new Map();
    setStats((prev) => {
      const m = new Map(prev);
      for (const [k, v] of batch) m.set(k, v);
      return m;
    });
  }, []);

  const loadStatsFor = useCallback(
    (works: ImslpWorkSummary[], pageIndex: number, rid: number) => {
      if (works.length === 0) return;
      const t = window.setTimeout(
        () => {
          timers.current.delete(t);
          if (requestId.current !== rid) return;
          setTimedOutPages((prev) => new Set(prev).add(pageIndex));
        },
        popularRef.current ? POPULAR_RANK_TIMEOUT_MS : RANK_TIMEOUT_MS,
      );
      timers.current.add(t);
      // One call for every count already known, then one by one only for the rest.
      void loadKnownImslpStats(works.map((w) => w.pageTitle)).then(() => {
        if (requestId.current !== rid) return;
        for (const w of works) {
          fetchImslpStats(w.pageTitle).then((s) => {
            if (requestId.current !== rid) return;
            statsBuffer.current.set(w.pageTitle, s);
            if (statsFrame.current === null) statsFrame.current = requestAnimationFrame(flushStats);
          });
        }
      });
    },
    [flushStats],
  );

  /** Forget the last search's pages: their indexes are about to mean other pages. */
  const resetPages = () => {
    setPages([]);
    setTimedOutPages(new Set());
    setOrders(new Map());
    revealedAt.current.clear();
    statsBuffer.current.clear();
    setDropped([]);
  };
  /** The next few works of every composer, skipping any already shown. */
  const takePopularRound = (shown: Set<string>): ImslpWorkSummary[] => {
    const r = popularRound.current++;
    const out: ImslpWorkSummary[] = [];
    for (const list of popularPool.current) {
      for (const w of list.slice(r * POPULAR_PER_ROUND, (r + 1) * POPULAR_PER_ROUND)) {
        if (shown.has(w.pageTitle)) continue;
        shown.add(w.pageTitle);
        out.push(w);
      }
    }
    return out;
  };
  const popularHasMore = () =>
    popularPool.current.some((list) => list.length > popularRound.current * POPULAR_PER_ROUND);

  const runPopular = async (opts: { instrument?: string; period?: string } = {}) => {
    const instr = opts.instrument ?? instrument;
    const per = opts.period ?? period;
    popularAbort.current?.abort();
    const abort = new AbortController();
    popularAbort.current = abort;
    const rid = ++requestId.current;
    setPopular(true);
    popularRef.current = true;
    setLoading(true);
    setError(null);
    resetPages();
    setNext(null);
    setSubmittedQuery('');
    setComposers([]);
    setComposer(null);
    setTotal(null);
    setPopularProgress(0);

    const names = popularComposersFor(instr);
    setPopularComposerCount(names.length);
    const cacheKey = `${instr}|${per}`;
    const cached = popularCache.get(cacheKey);
    let lists: ImslpWorkSummary[][];
    if (cached && Date.now() - cached.at < POPULAR_CACHE_MS) {
      lists = cached.lists;
    } else {
      lists = names.map(() => []);
      let nextIndex = 0;
      let done = 0;
      let reached = 0;
      const worker = async () => {
        while (nextIndex < names.length && !abort.signal.aborted) {
          const k = nextIndex++;
          try {
            const res = await searchImslp(
              {
                q: '',
                by: 'composer',
                composer: names[k],
                instrument: instr || null,
                period: per || null,
                order: 'popular',
              },
              abort.signal,
            );
            lists[k] = res.results.filter((w) => featuresInstrument(w, instr));
            reached++;
          } catch {
            // One composer missing still leaves the others.
          }
          done++;
          if (requestId.current === rid) setPopularProgress(done);
        }
      };
      await Promise.all(Array.from({ length: POPULAR_AT_ONCE }, worker));
      if (requestId.current !== rid) return;
      // Only a complete answer is kept: a dropped connection shouldn't stick for half an hour.
      if (reached === names.length) {
        if (popularCache.size >= 8) popularCache.delete(popularCache.keys().next().value!);
        popularCache.set(cacheKey, { at: Date.now(), lists });
      }
    }
    if (requestId.current !== rid) return;

    popularPool.current = lists;
    popularRound.current = 0;
    const first = takePopularRound(new Set());
    setPages(first.length > 0 ? [first] : []);
    setNext(popularHasMore() ? { q: '', offset: popularRound.current } : null);
    if (first.length === 0 && !instr && !per) {
      setError("Couldn't reach IMSLP just now. Try again in a moment.");
    }
    setLoading(false);
    loadStatsFor(first, 0, rid);
  };

  interface RunArgs {
    q?: string;
    by?: ImslpSearchBy;
    instrument?: string;
    period?: string;
    sort?: ResultSort;
    composer?: ImslpComposerMatch | null;
    within?: string;
  }

  const runSearch = useCallback(
    async (args: RunArgs = {}) => {
      const q = (args.q ?? query).trim();
      const mode = args.by ?? by;
      const comp = args.composer !== undefined ? args.composer : null;
      if (!q && !comp) return;
      popularAbort.current?.abort();
      setPopular(false);
      popularRef.current = false;
      const rid = ++requestId.current;
      setLoading(true);
      setError(null);
      resetPages();
      setNext(null);
      setSubmittedQuery(q);
      if (mode !== 'composer') {
        setComposers([]);
        setComposer(null);
        setTotal(null);
      }
      try {
        const res = await searchImslp({
          q,
          by: mode,
          instrument: (args.instrument ?? instrument) || null,
          period: (args.period ?? period) || null,
          composer: mode === 'composer' ? (comp?.category ?? null) : null,
          within: mode === 'composer' ? (args.within ?? within).trim() || null : null,
          order: (args.sort ?? sort) === 'az' ? 'az' : 'popular',
        });
        if (requestId.current !== rid) return;
        setPages(res.results.length > 0 ? [res.results] : []);
        setNext(res.next);
        setDropped(res.dropped ?? []);
        if (mode === 'composer') {
          if (res.composers) setComposers(res.composers);
          setComposer(res.composer ?? null);
          setTotal(res.total ?? null);
        }
        loadStatsFor(res.results, 0, rid);
      } catch (err) {
        if (requestId.current !== rid) return;
        setError(err instanceof Error ? err.message : 'IMSLP search failed');
      } finally {
        if (requestId.current === rid) setLoading(false);
      }
    },
    [query, by, instrument, period, sort, within, loadStatsFor],
  );

  const loadMore = async () => {
    if (!next || loadingMore) return;
    const rid = requestId.current;
    if (popular) {
      const fresh = takePopularRound(new Set(pages.flat().map((w) => w.pageTitle)));
      const pageIndex = pages.length;
      if (fresh.length > 0) setPages((prev) => [...prev, fresh]);
      setNext(popularHasMore() ? { q: '', offset: popularRound.current } : null);
      loadStatsFor(fresh, pageIndex, rid);
      return;
    }
    setLoadingMore(true);
    try {
      const res = await searchImslp({
        q: next.q,
        by,
        exact: by !== 'composer',
        offset: next.offset,
        instrument: instrument || null,
        period: period || null,
        composer: by === 'composer' ? (composer?.category ?? null) : null,
        within: by === 'composer' ? within.trim() || null : null,
        order: sort === 'az' ? 'az' : 'popular',
      });
      if (requestId.current !== rid) return;
      const seen = new Set(pages.flat().map((w) => w.pageTitle));
      const fresh = res.results.filter((w) => !seen.has(w.pageTitle));
      const pageIndex = pages.length;
      if (fresh.length > 0) setPages((prev) => [...prev, fresh]);
      setNext(res.next);
      loadStatsFor(fresh, pageIndex, rid);
    } catch (err) {
      if (requestId.current === rid) {
        setError(err instanceof Error ? err.message : 'Could not load more results');
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const hasSearched = submittedQuery.length > 0 || composer !== null || popular;

  // Re-run the server search when a filter or the search mode changes.
  const changeMode = (mode: ImslpSearchBy) => {
    setBy(mode);
    setWithin('');
    if (query.trim()) runSearch({ by: mode, within: '', composer: null });
    inputRef.current?.focus();
  };
  const changeInstrument = (v: string) => {
    setInstrument(v);
    if (popular) runPopular({ instrument: v });
    else if (hasSearched) runSearch({ instrument: v, composer });
  };
  const changePeriod = (v: string) => {
    setPeriod(v);
    if (popular) runPopular({ period: v });
    else if (hasSearched) runSearch({ period: v, composer });
  };
  const changeSort = (v: ResultSort) => {
    const serverOrderChanged = by === 'composer' && (v === 'az') !== (sort === 'az');
    setSort(v);
    setOrders(new Map());
    revealedAt.current.clear();
    if (serverOrderChanged && hasSearched) runSearch({ sort: v, composer });
  };

  const needsStats = sort === 'popular' || sort === 'rating';
  // In composer mode every result matches the composer; rank by the "within" words instead.
  const rankQuery = by === 'composer' ? within : submittedQuery;

  const rendered = useMemo(
    () =>
      pages.map((page, i) => {
        const pending = page.filter((w) => !stats.has(w.pageTitle)).length;
        const settled = pending === 0;
        const ready = !needsStats || settled || timedOutPages.has(i);
        const kept = orders.get(i);
        let works = page;
        if (ready && kept) {
          const byTitle = new Map(page.map((w) => [w.pageTitle, w]));
          works = kept.order.flatMap((t) => byTitle.get(t) ?? []);
        } else if (ready) {
          works = sortWorks(page, sort, stats, rankQuery);
        }
        return { ready, settled, pending, works };
      }),
    [pages, stats, sort, needsStats, timedOutPages, rankQuery, orders],
  );

  // A page shown before its counts were all in keeps its order, so nothing moves under a
  // finger. When the counts land soon after and nobody has touched the list, it's ranked
  // properly once.
  useEffect(() => {
    if (!needsStats) return;
    let changed: Map<number, { order: string[]; final: boolean }> | null = null;
    const now = performance.now();
    rendered.forEach((page, i) => {
      if (!page.ready) return;
      const kept = orders.get(i);
      if (!kept) {
        if (page.settled) return;
        changed ??= new Map(orders);
        changed.set(i, { order: page.works.map((w) => w.pageTitle), final: false });
        revealedAt.current.set(i, now);
      } else if (!kept.final && page.settled) {
        const shown = revealedAt.current.get(i) ?? 0;
        const untouched = lastInteraction.current < shown && now - shown < RESORT_GRACE_MS;
        changed ??= new Map(orders);
        changed.set(i, {
          order: untouched
            ? sortWorks(pages[i], sort, stats, rankQuery).map((w) => w.pageTitle)
            : kept.order,
          final: true,
        });
      }
    });
    if (changed) setOrders(changed);
  }, [rendered, orders, needsStats, pages, sort, stats, rankQuery]);

  const noteInteraction = useCallback(() => {
    lastInteraction.current = performance.now();
  }, []);
  // Cards get the same callbacks every render, so a new count redraws only its own card.
  const openRef = useRef(onOpenWork);
  openRef.current = onOpenWork;
  const playRef = useRef(onPlayWork);
  playRef.current = onPlayWork;
  const openWork = useCallback((w: ImslpWorkSummary) => openRef.current(w), []);
  const playWork = useCallback((w: ImslpWorkSummary) => playRef.current(w), []);

  const resultCount = pages.reduce((n, p) => n + p.length, 0);
  /** "pieces", "piano pieces", "violin pieces"… */
  const popularWhat = instrument ? `${instrument} pieces` : 'pieces';
  const rankingLabel = RESULT_SORTS.find(([k]) => k === sort)?.[1].toLowerCase() ?? '';

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Search controls */}
      <div className="flex flex-col gap-2.5 border-b border-[var(--border-subtle)] px-5 pb-3.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runSearch({ composer: null });
          }}
          className="flex gap-2"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={PLACEHOLDERS[by]}
              enterKeyHint="search"
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2.5 pr-3 pl-10 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <button
            type="submit"
            disabled={!query.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Search
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="radiogroup"
            aria-label="Search by"
            className="flex items-center gap-0.5 rounded-full bg-[var(--bg-elevated)] p-0.5 text-xs"
          >
            {MODES.map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={by === key}
                onClick={() => changeMode(key)}
                className={`rounded-full px-3 py-1 font-semibold transition-colors ${
                  by === key
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => runPopular()}
            aria-pressed={popular}
            title="The most downloaded pieces on IMSLP, or for the instrument you pick"
            className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs font-semibold transition-colors ${
              popular
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
            }`}
          >
            <Flame className="h-3.5 w-3.5" />
            Popular
          </button>

          <select
            aria-label="Instrument"
            value={instrument}
            onChange={(e) => changeInstrument(e.target.value)}
            className={selectClass}
          >
            <option value="">Any instrument</option>
            {INSTRUMENTS.map((i) => (
              <option key={i} value={i.toLowerCase()}>
                {i}
              </option>
            ))}
          </select>

          <select
            aria-label="Period"
            value={period}
            onChange={(e) => changePeriod(e.target.value)}
            className={selectClass}
          >
            <option value="">Any period</option>
            {PERIODS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <select
            aria-label="Sort results"
            value={sort}
            onChange={(e) => changeSort(e.target.value as ResultSort)}
            className={`${selectClass} ml-auto`}
          >
            {RESULT_SORTS.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>

        {by === 'composer' && composer && (
          <div className="flex flex-col gap-2">
            {composers.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {composers.map((c) => (
                  <button
                    key={c.category}
                    type="button"
                    onClick={() => {
                      setWithin('');
                      runSearch({ composer: c, within: '' });
                    }}
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      composer.category === c.category
                        ? 'border-[var(--accent)] bg-[var(--accent)]/12 text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <UserRound className="h-3 w-3" />
                    {c.name}
                    <span className="opacity-60">{formatCount(c.workCount)}</span>
                  </button>
                ))}
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runSearch({ composer });
              }}
              className="relative"
            >
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="search"
                value={within}
                onChange={(e) => setWithin(e.target.value)}
                placeholder={`Search within ${composer.name}'s works… e.g. "prelude"`}
                enterKeyHint="search"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1.5 pr-8 pl-8 text-xs outline-none focus:border-[var(--accent)]"
              />
              {within && (
                <button
                  type="button"
                  aria-label="Clear"
                  onClick={() => {
                    setWithin('');
                    runSearch({ composer, within: '' });
                  }}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </form>
          </div>
        )}
      </div>

      {/* Results */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
        onScroll={noteInteraction}
        onPointerDown={noteInteraction}
        onKeyDown={noteInteraction}
      >
        {error && (
          <div className="mb-3 rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">{error}</div>
        )}

        {loading ? (
          <ResultsSkeleton
            label={
              popular
                ? `Finding popular ${popularWhat}… ${popularProgress}/${popularComposerCount} composers`
                : 'Searching IMSLP…'
            }
          />
        ) : resultCount === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-14 text-center text-xs text-[var(--text-muted)]">
            <p className="max-w-sm">
              {popular
                ? `No popular ${popularWhat} found${period ? ` from the ${period} period` : ''}. Try another instrument or period.`
                : hasSearched
                ? by === 'composer' && !composer
                  ? `No composer on IMSLP matched "${submittedQuery}".`
                  : `No works matched "${submittedQuery}"${
                      instrument || period ? ' with these filters' : ''
                    }. Try fewer words, another mode, or clearing filters.`
                : 'Search over 200,000 public-domain works on IMSLP. Results are ranked by real downloads and ratings, with a preview of each score.'}
            </p>
            {!hasSearched && (
              <button
                type="button"
                onClick={() => runPopular()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 active:scale-95"
              >
                <Flame className="h-3.5 w-3.5" />
                Popular {popularWhat}
              </button>
            )}
            {!hasSearched && (
              <div className="flex max-w-md flex-wrap justify-center gap-1.5">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => {
                      setQuery(s.q);
                      setBy(s.by);
                      runSearch({ q: s.q, by: s.by, composer: null, within: '' });
                    }}
                    className="rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:opacity-85"
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <p className="mb-3 text-[11px] font-medium text-[var(--text-muted)]">
              {popular
                ? `Popular ${popularWhat}${period ? ` · ${period}` : ''} · ${resultCount} works by well-known composers`
                : by === 'composer' && composer
                ? `${composer.name} · ${formatCount(total ?? composer.workCount)} works${
                    within ? ` matching "${within}"` : ''
                  }`
                : `${resultCount}${next ? '+' : ''} works`}
              {` · ${rankingLabel}`}
            </p>
            {dropped.length > 0 && !popular && (
              <p className="mb-3 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-muted)]">
                Nothing on IMSLP matched {dropped.map((d) => `"${d}"`).join(' or ')}, so these
                match the rest of your search. IMSLP only has music that's out of copyright, so
                recent arrangements usually aren't there.
              </p>
            )}
            <div className="flex flex-col gap-4">
              {rendered.map((page, i) =>
                page.ready ? (
                  <div
                    key={i}
                    className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
                  >
                    {page.works.map((w) => (
                      <WorkCard
                        key={w.pageTitle}
                        work={w}
                        stats={stats.get(w.pageTitle)}
                        statsSettled={stats.has(w.pageTitle)}
                        onOpen={openWork}
                        onPlay={playWork}
                      />
                    ))}
                  </div>
                ) : (
                  <ResultsSkeleton
                    key={i}
                    count={page.works.length}
                    label={`Ranking by ${sort === 'rating' ? 'rating' : 'downloads'}… ${
                      page.works.length - page.pending
                    }/${page.works.length}`}
                  />
                ),
              )}
            </div>
            {next && (
              <div className="flex justify-center pt-5 pb-2">
                <button
                  type="button"
                  onClick={loadMore}
                  disabled={loadingMore}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold hover:opacity-85 disabled:opacity-50"
                >
                  {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Load more
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

const ResultsSkeleton: React.FC<{ count?: number; label: string }> = ({ count = 10, label }) => (
  <div className="flex flex-col gap-3">
    <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
      <Loader2 className="h-3 w-3 animate-spin" /> {label}
    </p>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
      {Array.from({ length: Math.min(count, 15) }, (_, i) => (
        <div
          key={i}
          className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
        >
          <div className="aspect-[3/4] animate-pulse bg-[var(--bg-elevated)]" />
          <div className="flex flex-col gap-1.5 p-2.5">
            <div className="h-3 w-4/5 animate-pulse rounded bg-[var(--bg-elevated)]" />
            <div className="h-2.5 w-1/2 animate-pulse rounded bg-[var(--bg-elevated)]" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

interface WorkCardProps {
  work: ImslpWorkSummary;
  stats: ImslpWorkStats | null | undefined;
  statsSettled: boolean;
  onOpen: (work: ImslpWorkSummary) => void;
  onPlay: (work: ImslpWorkSummary) => void;
}

const WorkCard = React.memo(function WorkCard({
  work,
  stats,
  statsSettled,
  onOpen,
  onPlay,
}: WorkCardProps) {
  const meta = workMetaLine(work);
  const editions = stats?.editionCount ?? work.scoreCount + work.arrangementCount;
  return (
    <div className="group relative flex transition-transform hover:-translate-y-0.5">
      {work.thumbUrl && (
        <button
          type="button"
          onClick={() => onPlay(work)}
          title="Play in Folio before importing"
          aria-label={`Play ${work.workTitle} in Folio`}
          className="absolute top-2 right-2 z-10 inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-fg)] shadow-md transition-opacity hover:opacity-90 focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
        >
          <Play className="h-3 w-3 fill-current" />
          Play
        </button>
      )}
      <button
        type="button"
        onClick={() => onOpen(work)}
        className="flex w-full flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-left transition-[border-color] hover:border-[var(--accent)] focus-visible:border-[var(--accent)] focus-visible:outline-none"
      >
        <ScoreThumb
          src={work.thumbUrl}
          alt={`First page of ${work.workTitle}`}
          className="aspect-[3/4] w-full border-b border-[var(--border-subtle)]"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 p-2.5">
          <p className="line-clamp-2 text-[13px] leading-snug font-semibold">{work.workTitle}</p>
          {work.composer && (
            <p className="truncate text-xs text-[var(--accent)]">{work.composer}</p>
          )}
          {meta && <p className="truncate text-[11px] text-[var(--text-muted)]">{meta}</p>}
          {work.instrumentation && (
            <p className="truncate text-[11px] text-[var(--text-muted)] capitalize">
              {work.instrumentation}
            </p>
          )}
          {work.matchNote && (
            <p
              className="line-clamp-2 text-[11px] leading-snug text-[var(--text-primary)] italic"
              title={work.matchNote}
            >
              {work.matchNote}
            </p>
          )}
          <div className="mt-auto flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pt-1.5 text-[11px] text-[var(--text-muted)]">
            {stats ? (
              <>
                <span
                  className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]"
                  title={`${stats.totalDownloads.toLocaleString()} total downloads`}
                >
                  <Download className="h-3 w-3 text-[var(--accent)]" />
                  {formatCount(stats.totalDownloads)}
                </span>
                {stats.rating !== null && (
                  <span
                    className="inline-flex items-center gap-1"
                    title={`${stats.rating.toFixed(1)} / 5 from ${stats.ratingCount} ratings`}
                  >
                    <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                    {stats.rating.toFixed(1)}
                  </span>
                )}
              </>
            ) : !statsSettled ? (
              <span className="h-2.5 w-14 animate-pulse rounded bg-[var(--bg-elevated)]" />
            ) : null}
            {editions > 0 && (
              <span className="inline-flex items-center gap-1" title="PDF editions on IMSLP">
                <Layers className="h-3 w-3" />
                {editions}
              </span>
            )}
          </div>
        </div>
      </button>
    </div>
  );
});

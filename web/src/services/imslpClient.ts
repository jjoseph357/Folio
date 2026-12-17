import { apiUrl } from './apiBase';

// Mirrors worker/src/imslp.ts and crates/folio-server/src/imslp.rs

export type ImslpSearchBy = 'any' | 'title' | 'composer';

export interface ImslpWorkSummary {
  pageTitle: string;
  workTitle: string;
  composer: string;
  pageUrl: string;
  alternativeTitle: string | null;
  opus: string | null;
  key: string | null;
  year: string | null;
  period: string | null;
  instrumentation: string | null;
  movements: string | null;
  scoreCount: number;
  arrangementCount: number;
  thumbUrl: string | null;
}

export interface ImslpComposerMatch {
  category: string;
  name: string;
  workCount: number;
}

export interface ImslpWorkStats {
  pageTitle: string;
  totalDownloads: number;
  topDownloads: number;
  rating: number | null;
  ratingCount: number;
  editionCount: number;
}

export interface ImslpFileItem {
  imslpId: string | null;
  fileName: string;
  displayName: string;
  sizeLabel: string | null;
  pagesLabel: string | null;
  pageCount: number | null;
  downloads: number;
  rating: number | null;
  ratingCount: number;
  directUrl: string;
  editionIndex: number;
  thumbUrl: string | null;
  previewUrl: string | null;
  section: string | null;
  group: string | null;
  arrangement: string | null;
  isArrangement: boolean;
  editor: string | null;
  arranger: string | null;
  publisher: string | null;
  publishedYear: string | null;
}

export interface ImslpWorkDetail {
  work: ImslpWorkSummary;
  stats: ImslpWorkStats;
  files: ImslpFileItem[];
}

export interface ImslpSearchOptions {
  q: string;
  by: ImslpSearchBy;
  instrument?: string | null;
  period?: string | null;
  /** Composer category to list, e.g. "Chopin, Frédéric". */
  composer?: string | null;
  /** Composer mode: only works whose title contains this text. */
  within?: string | null;
  order?: 'popular' | 'az';
  offset?: number;
  /** Continue an earlier page with the server's exact query. */
  exact?: boolean;
}

export interface ImslpSearchResponse {
  results: ImslpWorkSummary[];
  composers?: ImslpComposerMatch[];
  composer?: ImslpComposerMatch | null;
  total?: number;
  next: { q: string; offset: number } | null;
}

async function readJson<T>(res: Response, fallback: string): Promise<T> {
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // handled below
  }
  if (!res.ok || data === null) {
    const msg = (data as { error?: string } | null)?.error;
    throw new Error(msg || fallback);
  }
  return data as T;
}

export async function searchImslp(
  opts: ImslpSearchOptions,
  signal?: AbortSignal,
): Promise<ImslpSearchResponse> {
  const params = new URLSearchParams({ q: opts.q, by: opts.by });
  if (opts.instrument) params.set('instrument', opts.instrument);
  if (opts.period) params.set('period', opts.period);
  if (opts.composer) params.set('composer', opts.composer);
  if (opts.within) params.set('within', opts.within);
  if (opts.order) params.set('order', opts.order);
  if (opts.offset) params.set('offset', String(opts.offset));
  if (opts.exact) params.set('exact', '1');
  const res = await fetch(apiUrl(`/api/imslp/search?${params.toString()}`), { signal });
  const data = await readJson<ImslpSearchResponse>(res, 'IMSLP search failed');
  return { ...data, results: data.results ?? [], next: data.next ?? null };
}

// ── Work stats: fanned out with a small concurrency limit and memoized ─────────

const statsCache = new Map<string, Promise<ImslpWorkStats | null>>();
const statsQueue: Array<() => void> = [];
let statsInFlight = 0;
const STATS_CONCURRENCY = 6;

function runNextStats() {
  while (statsInFlight < STATS_CONCURRENCY && statsQueue.length > 0) {
    const job = statsQueue.shift();
    if (job) job();
  }
}

export function fetchImslpStats(pageTitle: string): Promise<ImslpWorkStats | null> {
  const cached = statsCache.get(pageTitle);
  if (cached) return cached;
  const promise = new Promise<ImslpWorkStats | null>((resolve) => {
    statsQueue.push(() => {
      statsInFlight++;
      fetch(apiUrl(`/api/imslp/stats?title=${encodeURIComponent(pageTitle)}`))
        .then((res) => (res.ok ? (res.json() as Promise<ImslpWorkStats>) : null))
        .catch(() => null)
        .then((stats) => {
          if (!stats) statsCache.delete(pageTitle); // allow a retry later
          resolve(stats);
        })
        .finally(() => {
          statsInFlight--;
          runNextStats();
        });
    });
    runNextStats();
  });
  statsCache.set(pageTitle, promise);
  return promise;
}

export async function fetchImslpWork(pageTitle: string): Promise<ImslpWorkDetail> {
  const res = await fetch(apiUrl(`/api/imslp/work?title=${encodeURIComponent(pageTitle)}`));
  const data = await readJson<ImslpWorkDetail>(res, 'Could not load IMSLP editions');
  // Seed the stats cache so the results grid shows the same numbers.
  if (data.stats) statsCache.set(data.work.pageTitle, Promise.resolve(data.stats));
  return { ...data, files: data.files ?? [] };
}

/** Bytes of an IMSLP page image (first-page thumbnail or sample page), via the API relay. */
export async function fetchImslpPageImage(url: string): Promise<Uint8Array> {
  const res = await fetch(apiUrl(`/api/imslp/image?url=${encodeURIComponent(url)}`));
  if (!res.ok) throw new Error(`IMSLP image unavailable (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

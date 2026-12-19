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
  /** Where the searched words appear when the title doesn't say (a movement, an arranger). */
  matchNote?: string | null;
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
  /** Words left out because nothing on IMSLP matched with them. */
  dropped?: string[];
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

// Searches already answered this visit: going back to one, or flipping a filter back, is instant.
const searchCache = new Map<string, { at: number; data: ImslpSearchResponse }>();
const SEARCH_CACHE_MS = 10 * 60 * 1000;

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
  const key = params.toString();
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < SEARCH_CACHE_MS) return hit.data;
  const res = await fetch(apiUrl(`/api/imslp/search?${key}`), { signal });
  const data = await readJson<ImslpSearchResponse>(res, 'IMSLP search failed');
  const out = { ...data, results: data.results ?? [], next: data.next ?? null };
  if (out.results.length > 0) {
    if (searchCache.size >= 40) searchCache.delete(searchCache.keys().next().value!);
    searchCache.set(key, { at: Date.now(), data: out });
  }
  return out;
}

// ── Work stats: kept on this device, then asked of the server in one go, then fetched ───
// one by one (a whole IMSLP page each) only for works nobody has looked at this week.

const statsCache = new Map<string, Promise<ImslpWorkStats | null>>();
const statsQueue: Array<() => void> = [];
let statsInFlight = 0;
const STATS_CONCURRENCY = 6;

const STORE_KEY = 'folio-imslp-stats-v1';
const STORE_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
const STORE_MAX = 3000;
type Stored = [downloads: number, top: number, rating: number | null, ratings: number, editions: number, at: number];
let store: Map<string, Stored> | null = null;
let storeTimer: number | null = null;

/** Download counts saved on this device, read once when IMSLP search is first used. */
function localStats(): Map<string, Stored> {
  if (store) return store;
  store = new Map();
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Record<string, Stored>;
    const now = Date.now();
    for (const [title, v] of Object.entries(raw)) {
      if (Array.isArray(v) && v.length === 6 && now - v[5] < STORE_FRESH_MS) store.set(title, v);
    }
  } catch {
    // Ignore storage errors and bad JSON
  }
  return store;
}

/** Saves a few seconds after the last change, in one write, newest kept. */
function remember(stats: ImslpWorkStats) {
  const s = localStats();
  s.delete(stats.pageTitle);
  s.set(stats.pageTitle, [
    stats.totalDownloads,
    stats.topDownloads,
    stats.rating,
    stats.ratingCount,
    stats.editionCount,
    Date.now(),
  ]);
  if (storeTimer !== null) return;
  storeTimer = window.setTimeout(() => {
    storeTimer = null;
    const all = [...localStats()];
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(all.slice(-STORE_MAX))));
    } catch {
      // Storage full: the counts are only a speed-up.
    }
  }, 3000);
}

function fromStore(title: string): ImslpWorkStats | null {
  const v = localStats().get(title);
  if (!v) return null;
  return {
    pageTitle: title,
    totalDownloads: v[0],
    topDownloads: v[1],
    rating: v[2],
    ratingCount: v[3],
    editionCount: v[4],
  };
}

/**
 * Fills in, at once, the counts this device or the server already knows for these works,
 * so only the rest wait on IMSLP. Never throws.
 */
export async function loadKnownImslpStats(titles: string[]): Promise<void> {
  const missing: string[] = [];
  for (const t of titles) {
    if (statsCache.has(t)) continue;
    const local = fromStore(t);
    if (local) statsCache.set(t, Promise.resolve(local));
    else missing.push(t);
  }
  if (missing.length === 0) return;
  try {
    const res = await fetch(apiUrl('/api/imslp/stats/known'), {
      method: 'POST',
      // Sent as plain text, which the server reads as JSON all the same: a JSON type would
      // make the browser ask the server's permission first, one more round trip each time.
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ titles: missing }),
    });
    if (!res.ok) return;
    const data = (await res.json()) as { stats?: Record<string, ImslpWorkStats> };
    for (const [title, stats] of Object.entries(data.stats ?? {})) {
      if (statsCache.has(title)) continue;
      statsCache.set(title, Promise.resolve(stats));
      remember({ ...stats, pageTitle: title });
    }
  } catch {
    // The one-by-one path still works.
  }
}

function runNextStats() {
  while (statsInFlight < STATS_CONCURRENCY && statsQueue.length > 0) {
    const job = statsQueue.shift();
    if (job) job();
  }
}

export function fetchImslpStats(pageTitle: string): Promise<ImslpWorkStats | null> {
  const cached = statsCache.get(pageTitle);
  if (cached) return cached;
  const local = fromStore(pageTitle);
  if (local) {
    const p = Promise.resolve(local);
    statsCache.set(pageTitle, p);
    return p;
  }
  const promise = new Promise<ImslpWorkStats | null>((resolve) => {
    statsQueue.push(() => {
      statsInFlight++;
      fetch(apiUrl(`/api/imslp/stats?title=${encodeURIComponent(pageTitle)}`))
        .then((res) => (res.ok ? (res.json() as Promise<ImslpWorkStats>) : null))
        .catch(() => null)
        .then((stats) => {
          if (!stats) statsCache.delete(pageTitle); // allow a retry later
          else remember({ ...stats, pageTitle });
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
  if (data.stats) {
    statsCache.set(data.work.pageTitle, Promise.resolve(data.stats));
    remember({ ...data.stats, pageTitle: data.work.pageTitle });
  }
  return { ...data, files: data.files ?? [] };
}

/** Bytes of an IMSLP page image (first-page thumbnail or sample page), via the API relay. */
export async function fetchImslpPageImage(url: string): Promise<Uint8Array> {
  const res = await fetch(apiUrl(`/api/imslp/image?url=${encodeURIComponent(url)}`));
  if (!res.ok) throw new Error(`IMSLP image unavailable (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

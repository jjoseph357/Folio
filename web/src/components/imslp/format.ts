import type { ImslpFileItem, ImslpWorkStats, ImslpWorkSummary } from '../../services/imslpClient';

export function formatCount(n: number): string {
  // Thresholds sit where rounding would reach the next unit, so 999,999 reads
  // "1.0M" (not "1000k") and 9,999 reads "10k" (not "10.0k").
  if (n >= 999_500) {
    const m = n / 1_000_000;
    return m >= 9.95 ? `${Math.round(m)}M` : `${m.toFixed(1)}M`;
  }
  if (n >= 9_950) return `${Math.round(n / 1_000)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export type ResultSort = 'popular' | 'rating' | 'editions' | 'relevance' | 'az';

export const RESULT_SORTS: Array<[ResultSort, string]> = [
  ['popular', 'Most downloaded'],
  ['rating', 'Top rated'],
  ['editions', 'Most editions'],
  ['relevance', 'Best match'],
  ['az', 'A–Z'],
];

export const INSTRUMENTS = [
  'Piano',
  'Violin',
  'Viola',
  'Cello',
  'Double bass',
  'Flute',
  'Oboe',
  'Clarinet',
  'Bassoon',
  'Horn',
  'Trumpet',
  'Trombone',
  'Guitar',
  'Harp',
  'Organ',
  'Harpsichord',
  'Voice',
  'Choir',
  'Orchestra',
];

export const PERIODS = [
  'Medieval',
  'Renaissance',
  'Baroque',
  'Classical',
  'Romantic',
  'Early 20th century',
  'Modern',
];

/** Bayesian-smoothed rating so 5★ from 2 votes doesn't beat 4.2★ from 300. */
export function smoothedRating(rating: number | null, count: number, prior = 3.0, weight = 25): number {
  if (rating === null || count <= 0) return prior - 0.5;
  return (rating * count + prior * weight) / (count + weight);
}

function fold(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

const STOP_WORDS = new Set(['op', 'no', 'in', 'the', 'and', 'for', 'of', 'de', 'la', 'le']);

/** Query words worth matching, e.g. "Chopin nocturne Op.9" → ["chopin", "nocturne", "9"]. */
export function queryTokens(query: string): string[] {
  return fold(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t && !STOP_WORDS.has(t) && (t.length >= 2 || /\d/.test(t)));
}

/** How many query words appear in the work's title, composer, opus or alternative title. */
function matchTier(w: ImslpWorkSummary, tokens: string[]): number {
  if (tokens.length === 0) return 0;
  const hay = fold(
    [w.workTitle, w.composer, w.opus, w.alternativeTitle, w.matchNote].filter(Boolean).join(' '),
  );
  return tokens.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
}

/**
 * Sorts one page of results. Works matching more of the query words come first
 * (so "Chopin nocturne" isn't topped by a popular Chopin waltz), then the chosen
 * ranking; works without stats keep their relevance order at the end.
 */
export function sortWorks(
  works: ImslpWorkSummary[],
  sort: ResultSort,
  stats: Map<string, ImslpWorkStats | null>,
  query = '',
): ImslpWorkSummary[] {
  if (sort === 'relevance') return works;
  const tokens = sort === 'az' ? [] : queryTokens(query);
  const indexed = works.map((w, i) => ({
    w,
    i,
    s: stats.get(w.pageTitle) ?? null,
    tier: matchTier(w, tokens),
  }));
  const cmp = (a: (typeof indexed)[number], b: (typeof indexed)[number]): number => {
    if (a.tier !== b.tier) return b.tier - a.tier;
    switch (sort) {
      case 'az':
        return a.w.workTitle.localeCompare(b.w.workTitle);
      case 'editions':
        return (
          b.w.scoreCount + b.w.arrangementCount - (a.w.scoreCount + a.w.arrangementCount) ||
          (b.s?.totalDownloads ?? -1) - (a.s?.totalDownloads ?? -1)
        );
      case 'rating':
        return (
          smoothedRating(b.s?.rating ?? null, b.s?.ratingCount ?? 0) -
            smoothedRating(a.s?.rating ?? null, a.s?.ratingCount ?? 0) ||
          (b.s?.totalDownloads ?? -1) - (a.s?.totalDownloads ?? -1)
        );
      case 'popular':
      default:
        return (b.s?.totalDownloads ?? -1) - (a.s?.totalDownloads ?? -1);
    }
  };
  return indexed.sort((a, b) => cmp(a, b) || a.i - b.i).map((x) => x.w);
}

export type EditionSort = 'best' | 'downloads' | 'rating' | 'pages';

export function sortEditions(files: ImslpFileItem[], sort: EditionSort): ImslpFileItem[] {
  if (sort === 'best') return files;
  return [...files].sort((a, b) => {
    if (sort === 'downloads') return b.downloads - a.downloads;
    if (sort === 'pages') {
      return (a.pageCount ?? 9999) - (b.pageCount ?? 9999) || b.downloads - a.downloads;
    }
    return (
      smoothedRating(b.rating, b.ratingCount, 3.0, 5) -
        smoothedRating(a.rating, a.ratingCount, 3.0, 5) || b.downloads - a.downloads
    );
  });
}

/** Short edition label: "Complete Score · Larghetto (No.1)". */
export function editionTitle(f: ImslpFileItem): string {
  const parts = [f.displayName];
  if (f.group && !/^complete$/i.test(f.group)) parts.push(f.group);
  return parts.join(' · ');
}

export function workMetaLine(w: ImslpWorkSummary): string {
  return [w.opus, w.key, w.year].filter(Boolean).join(' · ');
}

import { describe, expect, it } from 'vitest';
import type { ImslpFileItem, ImslpWorkStats, ImslpWorkSummary } from '../../services/imslpClient';
import {
  editionTitle,
  formatCount,
  queryTokens,
  smoothedRating,
  sortEditions,
  sortWorks,
  workMetaLine,
} from './format';

function work(pageTitle: string, over: Partial<ImslpWorkSummary> = {}): ImslpWorkSummary {
  return {
    pageTitle,
    workTitle: pageTitle,
    composer: '',
    pageUrl: '',
    alternativeTitle: null,
    opus: null,
    key: null,
    year: null,
    period: null,
    instrumentation: null,
    movements: null,
    scoreCount: 0,
    arrangementCount: 0,
    thumbUrl: null,
    ...over,
  };
}

function stats(pageTitle: string, totalDownloads: number, rating: number | null = null, ratingCount = 0) {
  return [
    pageTitle,
    { pageTitle, totalDownloads, topDownloads: 0, rating, ratingCount, editionCount: 1 },
  ] as [string, ImslpWorkStats];
}

function edition(over: Partial<ImslpFileItem>): ImslpFileItem {
  return {
    displayName: 'Complete Score',
    downloads: 0,
    rating: null,
    ratingCount: 0,
    pageCount: null,
    group: null,
    ...over,
  } as ImslpFileItem;
}

const titles = (list: { pageTitle?: string; displayName?: string }[]) =>
  list.map((w) => w.pageTitle ?? w.displayName);

describe('formatCount', () => {
  it('shortens large counts', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(999)).toBe('999');
    expect(formatCount(1000)).toBe('1.0k');
    expect(formatCount(1500)).toBe('1.5k');
    expect(formatCount(10_000)).toBe('10k');
    expect(formatCount(123_456)).toBe('123k');
    expect(formatCount(1_000_000)).toBe('1.0M');
    expect(formatCount(2_345_678)).toBe('2.3M');
    expect(formatCount(12_345_678)).toBe('12M');
  });

  // Bug: counts from 999,500 to 999,999 round up to "1000k" instead of "1.0M".
  it('never shows "1000k" or "10.0k"', () => {
    expect(formatCount(999_999)).toBe('1.0M');
    expect(formatCount(999_499)).toBe('999k');
    expect(formatCount(9_999)).toBe('10k');
    expect(formatCount(9_949)).toBe('9.9k');
    expect(formatCount(9_960_000)).toBe('10M');
  });
});

describe('smoothedRating', () => {
  it('ranks a few perfect votes below many good ones', () => {
    expect(smoothedRating(4.2, 300)).toBeGreaterThan(smoothedRating(5, 2));
  });

  it('puts unrated works below the prior', () => {
    expect(smoothedRating(null, 10)).toBe(2.5);
    expect(smoothedRating(5, 0)).toBe(2.5);
  });

  it('approaches the real rating as votes grow', () => {
    expect(smoothedRating(4.8, 100_000)).toBeCloseTo(4.8, 2);
  });
});

describe('queryTokens', () => {
  it('keeps meaningful words and numbers, folded', () => {
    expect(queryTokens('Chopin nocturne Op.9')).toEqual(['chopin', 'nocturne', '9']);
    expect(queryTokens('Dvořák: Symphony No. 9')).toEqual(['dvorak', 'symphony', '9']);
  });

  it('drops stop words and single letters', () => {
    expect(queryTokens('Étude in C')).toEqual(['etude']);
    expect(queryTokens('The Art of the Fugue')).toEqual(['art', 'fugue']);
    expect(queryTokens('')).toEqual([]);
    expect(queryTokens('  --  ')).toEqual([]);
  });
});

describe('sortWorks', () => {
  const waltz = work('Waltz', { composer: 'Chopin' });
  const nocturne = work('Nocturne', { composer: 'Chopin' });
  const unknown = work('Mazurka', { composer: 'Chopin' });
  const statMap = new Map([stats('Waltz', 90_000, 4.9, 3), stats('Nocturne', 1_000, 4.5, 400)]);

  it('keeps the server order for "Best match"', () => {
    const list = [waltz, nocturne];
    expect(sortWorks(list, 'relevance', statMap)).toBe(list);
  });

  it('sorts by downloads, with works lacking stats last in their original order', () => {
    const z = work('Zeta');
    expect(titles(sortWorks([unknown, z, nocturne, waltz], 'popular', statMap))).toEqual([
      'Waltz',
      'Nocturne',
      'Mazurka',
      'Zeta',
    ]);
  });

  it('puts works matching more query words first', () => {
    expect(titles(sortWorks([waltz, nocturne], 'popular', statMap, 'chopin nocturne'))).toEqual([
      'Nocturne',
      'Waltz',
    ]);
  });

  it('ranks by smoothed rating, not raw stars', () => {
    expect(titles(sortWorks([waltz, nocturne], 'rating', statMap))).toEqual(['Nocturne', 'Waltz']);
  });

  it('ranks by edition count, scores and arrangements together', () => {
    const many = work('Many', { scoreCount: 3, arrangementCount: 10 });
    const some = work('Some', { scoreCount: 8, arrangementCount: 0 });
    expect(titles(sortWorks([some, many], 'editions', new Map()))).toEqual(['Many', 'Some']);
  });

  it('sorts A–Z by title and ignores the query', () => {
    expect(
      titles(sortWorks([work('b'), work('Étude'), work('a')], 'az', statMap, 'b')),
    ).toEqual(['a', 'b', 'Étude']);
  });

  it('does not reorder the list it was given', () => {
    const list = [nocturne, waltz];
    sortWorks(list, 'popular', statMap);
    expect(titles(list)).toEqual(['Nocturne', 'Waltz']);
  });
});

describe('sortEditions', () => {
  const a = edition({ displayName: 'A', downloads: 10, pageCount: 20, rating: 5, ratingCount: 1 });
  const b = edition({ displayName: 'B', downloads: 500, pageCount: null, rating: 4, ratingCount: 50 });
  const c = edition({ displayName: 'C', downloads: 50, pageCount: 8 });

  it('keeps IMSLP order for "best" and does not touch the input', () => {
    const list = [a, b, c];
    expect(sortEditions(list, 'best')).toBe(list);
    sortEditions(list, 'downloads');
    expect(titles(list)).toEqual(['A', 'B', 'C']);
  });

  it('sorts by downloads, by fewest pages (unknown last), and by smoothed rating', () => {
    expect(titles(sortEditions([a, b, c], 'downloads'))).toEqual(['B', 'C', 'A']);
    expect(titles(sortEditions([a, b, c], 'pages'))).toEqual(['C', 'A', 'B']);
    expect(titles(sortEditions([a, b, c], 'rating'))).toEqual(['B', 'A', 'C']);
  });
});

describe('labels', () => {
  it('adds the group to an edition title unless it is "Complete"', () => {
    expect(editionTitle(edition({ group: 'Larghetto (No.1)' }))).toBe('Complete Score · Larghetto (No.1)');
    expect(editionTitle(edition({ group: 'complete' }))).toBe('Complete Score');
    expect(editionTitle(edition({ group: null }))).toBe('Complete Score');
  });

  it('joins only the work details that exist', () => {
    expect(workMetaLine(work('x', { opus: 'Op.9', year: '1832' }))).toBe('Op.9 · 1832');
    expect(workMetaLine(work('x'))).toBe('');
  });
});

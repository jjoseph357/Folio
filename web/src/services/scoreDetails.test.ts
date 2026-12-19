import { describe, expect, it } from 'vitest';
import { DEFAULT_METRONOME, type ScoreRecord } from '../types/score';
import {
  cleanDetails,
  countDetails,
  KEY_SUGGESTIONS,
  makeSearchMatcher,
  normalizeForSearch,
  pageCountQuery,
  scoreSearchText,
  startingMetronome,
} from './scoreDetails';

function score(over: Partial<ScoreRecord>): ScoreRecord {
  return {
    id: 'id',
    title: '',
    composer: '',
    arranger: '',
    artist: '',
    instrumentation: '',
    tags: [],
    ...over,
  } as ScoreRecord;
}

/** How the library runs a search: normalize the query, then test each score's text. */
const finds = (query: string, text: string) =>
  makeSearchMatcher(normalizeForSearch(query))(normalizeForSearch(text));

describe('cleanDetails', () => {
  it('returns undefined for anything that is not an object, or has nothing left', () => {
    expect(cleanDetails(null)).toBeUndefined();
    expect(cleanDetails('E major')).toBeUndefined();
    expect(cleanDetails({})).toBeUndefined();
    expect(cleanDetails({ key: '   ', tempo: '' })).toBeUndefined();
  });

  it('trims fields, drops empty and unknown ones', () => {
    expect(cleanDetails({ key: '  E♭ major ', tempo: '', bogus: 'x', year: 1839 })).toEqual({
      key: 'E♭ major',
    });
  });

  it('caps long text at 200 characters', () => {
    expect(cleanDetails({ publisher: 'x'.repeat(500) })?.publisher).toHaveLength(200);
  });

  it('keeps a metronome mark between 20 and 400, rounded, even from a string', () => {
    expect(cleanDetails({ metronomeMark: '120' })).toEqual({ metronomeMark: 120 });
    expect(cleanDetails({ metronomeMark: 20 })).toEqual({ metronomeMark: 20 });
    expect(cleanDetails({ metronomeMark: 399.6 })).toEqual({ metronomeMark: 400 });
    expect(cleanDetails({ metronomeMark: 19 })).toBeUndefined();
    expect(cleanDetails({ metronomeMark: 401 })).toBeUndefined();
    expect(cleanDetails({ metronomeMark: 'fast' })).toBeUndefined();
    expect(cleanDetails({ metronomeMark: Infinity })).toBeUndefined();
  });

  it('countDetails counts the kept fields', () => {
    expect(countDetails(undefined)).toBe(0);
    expect(countDetails(cleanDetails({ key: 'C major', year: '1900', metronomeMark: 60 }))).toBe(3);
  });
});

describe('KEY_SUGGESTIONS', () => {
  it('has a major and minor for each of the 14 spellings, without repeats', () => {
    expect(KEY_SUGGESTIONS).toHaveLength(28);
    expect(new Set(KEY_SUGGESTIONS).size).toBe(28);
    expect(KEY_SUGGESTIONS).toContain('F♯ minor');
  });
});

describe('normalizeForSearch', () => {
  it('drops accents and case', () => {
    expect(normalizeForSearch('Étude')).toBe('etude');
    expect(normalizeForSearch('Dvořák')).toBe('dvorak');
  });

  it('folds letters that keep their mark when accents are split off', () => {
    expect(normalizeForSearch('Łódź')).toBe('lodz');
    expect(normalizeForSearch('Straße')).toBe('strasse');
    expect(normalizeForSearch('Søren Œuvre')).toBe('soren oeuvre');
  });

  it('spells flats and sharps one way', () => {
    expect(normalizeForSearch('E♭ major')).toBe('eb major');
    expect(normalizeForSearch('E-flat major')).toBe('eb major');
    expect(normalizeForSearch('E flat Major')).toBe('eb major');
    expect(normalizeForSearch('C♯ minor')).toBe('c# minor');
    expect(normalizeForSearch('F sharp minor')).toBe('f# minor');
  });

  it('leaves words that only start with "flat" or "sharp" alone', () => {
    expect(normalizeForSearch('The Flatiron')).toBe('the flatiron');
  });

  it('handles empty and very long text', () => {
    expect(normalizeForSearch('')).toBe('');
    expect(normalizeForSearch('É'.repeat(10_000))).toBe('e'.repeat(10_000));
  });
});

describe('makeSearchMatcher', () => {
  it('needs every word to appear somewhere', () => {
    expect(finds('chopin e minor', 'Prelude\nChopin\nE minor')).toBe(true);
    expect(finds('chopin e minor', 'Etude\nChopin\nA minor')).toBe(false);
  });

  it('matches across accents and flat spellings', () => {
    expect(finds('dvorak', 'Antonín Dvořák')).toBe(true);
    expect(finds('etude', 'Étude Op. 10')).toBe(true);
    expect(finds('Eb', 'Nocturne in E♭ major')).toBe(true);
    expect(finds('e-flat', 'Nocturne in E♭ major')).toBe(true);
  });

  it('matches short words only as whole words', () => {
    expect(finds('c# minor', 'Prelude in C♯ minor')).toBe(true);
    expect(finds('c minor', 'Prelude in C♯ minor')).toBe(false);
    expect(finds('e major', 'Sonata in Eb major')).toBe(false);
  });

  it('lets the last word be half-typed', () => {
    expect(finds('bach go', 'Bach Goldberg Variations')).toBe(true);
    expect(finds('bach go', 'Bach Toccata in G')).toBe(false);
  });

  it('matches a phrase with punctuation', () => {
    expect(finds('op. 9', 'Nocturnes, Op. 9')).toBe(true);
    expect(finds('op. 9', 'Nocturnes, Op. 27')).toBe(false);
  });

  it('matches everything for an empty search', () => {
    expect(finds('', 'anything')).toBe(true);
    expect(finds('   ', 'anything')).toBe(true);
  });

  it('treats regex characters literally', () => {
    expect(() => makeSearchMatcher('( [ *')).not.toThrow();
    expect(finds('.', 'abc')).toBe(false);
    expect(finds('c++', 'Written in C++')).toBe(true);
  });
});

describe('scoreSearchText', () => {
  it('includes title, people, tags, details and a bpm mark', () => {
    const text = scoreSearchText(
      score({
        title: 'Étude Op. 10 No. 3',
        composer: 'Frédéric Chopin',
        tags: ['Recital', 'Hard'],
        details: { key: 'E major', publisher: 'Henle', metronomeMark: 100 },
      }),
    );
    expect(text).toContain('etude op. 10 no. 3');
    expect(text).toContain('frederic chopin');
    expect(text).toContain('recital');
    expect(text).toContain('henle');
    expect(text).toContain('100 bpm');
    expect(text.split('\n')).not.toContain('');
  });

  it('works with a score that has no details', () => {
    expect(scoreSearchText(score({ title: 'Solo' }))).toBe('solo');
  });
});

describe('pageCountQuery', () => {
  it('reads page-count searches in their usual spellings', () => {
    expect(pageCountQuery('12 pages')).toBe(12);
    expect(pageCountQuery('12pp')).toBe(12);
    expect(pageCountQuery(' 3P ')).toBe(3);
    expect(pageCountQuery('1 page')).toBe(1);
    expect(pageCountQuery('40 pgs')).toBe(40);
  });

  it('leaves bare numbers and other text to the text search', () => {
    expect(pageCountQuery('12')).toBeNull();
    expect(pageCountQuery('12 pagesx')).toBeNull();
    expect(pageCountQuery('12345 pages')).toBeNull();
    expect(pageCountQuery('page 12')).toBeNull();
    expect(pageCountQuery('')).toBeNull();
  });
});

describe('startingMetronome', () => {
  it("uses the score's saved metronome first", () => {
    const saved = { ...DEFAULT_METRONOME, bpm: 140 };
    expect(startingMetronome(score({ metronome: saved, details: { metronomeMark: 60 } }))).toBe(saved);
  });

  it('starts at the printed metronome mark, else the default', () => {
    expect(startingMetronome(score({ details: { metronomeMark: 72 } }))).toEqual({
      ...DEFAULT_METRONOME,
      bpm: 72,
    });
    expect(startingMetronome(score({}))).toBe(DEFAULT_METRONOME);
  });
});

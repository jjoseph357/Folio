import { describe, expect, it } from 'vitest';
import { coloringMarks, lastOpenedScoreId, marksOf, openedMarks } from './scoreMarks';

const score = (id: string, addedAt: number, lastOpenedAt: number) => ({ id, addedAt, lastOpenedAt });

describe('lastOpenedScoreId', () => {
  it('is the score opened most recently', () => {
    expect(lastOpenedScoreId([score('a', 1, 50), score('b', 1, 90), score('c', 1, 70)])).toBe('b');
  });

  it('is never one that was only imported, however new', () => {
    expect(lastOpenedScoreId([score('a', 1, 50), score('new', 100, 100)])).toBe('a');
    expect(lastOpenedScoreId([score('new', 100, 100), score('sent', 90, 0)])).toBeNull();
    expect(lastOpenedScoreId([])).toBeNull();
  });
});

describe('marks', () => {
  it('puts the last opened first, then favorite, then recent', () => {
    const opened = openedMarks('a', ['a', 'b']);
    expect(marksOf(opened.get('a'), true)).toBe('lfr');
    expect(marksOf(opened.get('a'), false)).toBe('lr');
    expect(marksOf(opened.get('b'), true)).toBe('fr');
    expect(marksOf(opened.get('b'), false)).toBe('r');
    expect(marksOf(opened.get('c'), true)).toBe('f');
    expect(marksOf(opened.get('c'), false)).toBe('');
  });

  it('colors a score with one or two of them, and never the last opened with recent', () => {
    expect(['', 'f', 'r', 'fr', 'l', 'lr', 'lf', 'lfr'].map(coloringMarks)).toEqual(['', 'f', 'r', 'fr', 'l', 'l', 'lf', 'lf']);
  });

  it('still marks the last opened with the shelf off', () => {
    const opened = openedMarks('a', []);
    expect([...opened]).toEqual([['a', 'l']]);
    expect(marksOf(opened.get('a'), true)).toBe('lf');
    expect(openedMarks(null, []).size).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import type { ScoreRecord } from '../types/score';
import { keepUnchangedScores } from './keepUnchanged';

function score(id: string, extra: Partial<ScoreRecord> = {}): ScoreRecord {
  return {
    id, title: id, composer: '', arranger: '', artist: '', instrumentation: '', tags: [],
    favorite: false, playlistIds: [], pageCount: 3, addedAt: 1, lastOpenedAt: 1, lastCursor: 0,
    layout: {} as ScoreRecord['layout'], annotations: { strokes: [] } as unknown as ScoreRecord['annotations'],
    jumpMarkers: [], annotationsVisible: true, practiceLog: [], sourceKind: 'pdf', updatedAt: 10,
    ...extra,
  };
}

describe('keepUnchangedScores', () => {
  it('gives back the same list when nothing changed', () => {
    const prev = [score('a'), score('b')];
    expect(keepUnchangedScores(prev, [score('a'), score('b')])).toBe(prev);
  });

  it('keeps unchanged scores and takes the changed one', () => {
    const prev = [score('a'), score('b')];
    const changed = score('b', { updatedAt: 11, lastOpenedAt: 5 });
    const out = keepUnchangedScores(prev, [changed, score('a')]);
    expect(out).not.toBe(prev);
    expect(out[0]).toBe(changed);
    expect(out[1]).toBe(prev[0]);
  });

  it('notices new ink even in the same millisecond, and new or removed scores', () => {
    const prev = [score('a')];
    const inked = score('a', { annotations: { strokes: [{}] } as unknown as ScoreRecord['annotations'] });
    expect(keepUnchangedScores(prev, [inked])[0]).toBe(inked);
    expect(keepUnchangedScores(prev, [score('a'), score('c')])).toHaveLength(2);
    expect(keepUnchangedScores(prev, [])).toEqual([]);
  });

  it('never keeps a score that has no save stamp', () => {
    const prev = [score('a', { updatedAt: undefined })];
    const next = [score('a', { updatedAt: undefined })];
    expect(keepUnchangedScores(prev, next)[0]).toBe(next[0]);
  });
});

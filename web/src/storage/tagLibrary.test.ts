import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScoreRecord } from '../types/score';
import { getUserTagLibrary, rememberUserTags, removeSavedTag } from './tagLibrary';

const KEY = 'folio-user-tags-v1';
let data: Map<string, string>;

beforeEach(() => {
  data = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  });
});

const withTags = (...tags: string[]) => ({ tags }) as ScoreRecord;

describe('getUserTagLibrary', () => {
  it('is empty with nothing saved and no scores', () => {
    expect(getUserTagLibrary()).toEqual([]);
  });

  it('merges saved tags and tags on scores, sorted, without case duplicates', () => {
    data.set(KEY, JSON.stringify(['Recital', 'jazz']));
    expect(getUserTagLibrary([withTags('Jazz', 'Baroque'), withTags(' recital ', 'Étude')])).toEqual([
      'Baroque',
      'Étude',
      'jazz',
      'Recital',
    ]);
  });

  it('keeps the first spelling it sees', () => {
    data.set(KEY, JSON.stringify(['sight reading']));
    expect(getUserTagLibrary([withTags('Sight Reading')])).toEqual(['sight reading']);
  });

  it('ignores corrupt or odd storage', () => {
    data.set(KEY, '{not json');
    expect(getUserTagLibrary([withTags('A')])).toEqual(['A']);
    data.set(KEY, JSON.stringify({ tags: ['x'] }));
    expect(getUserTagLibrary()).toEqual([]);
    data.set(KEY, JSON.stringify(['ok', 7, null, '   ', { a: 1 }]));
    expect(getUserTagLibrary()).toEqual(['ok']);
  });

  it('works when storage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(getUserTagLibrary([withTags('Pop')])).toEqual(['Pop']);
    expect(rememberUserTags(['Jazz'])).toEqual(['Jazz']);
  });
});

describe('rememberUserTags / removeSavedTag', () => {
  it('saves new tags so they show up next time', () => {
    expect(rememberUserTags(['Pop', ' Jazz ', ''])).toEqual(['Jazz', 'Pop']);
    expect(rememberUserTags(['pop', 'Chamber'])).toEqual(['Chamber', 'Jazz', 'Pop']);
    expect(JSON.parse(data.get(KEY)!)).toEqual(['Chamber', 'Jazz', 'Pop']);
    expect(getUserTagLibrary()).toEqual(['Chamber', 'Jazz', 'Pop']);
  });

  it('removes a saved tag whatever its case', () => {
    rememberUserTags(['Pop', 'Jazz']);
    expect(removeSavedTag(' POP ')).toEqual(['Jazz']);
    expect(getUserTagLibrary()).toEqual(['Jazz']);
    expect(removeSavedTag('missing')).toEqual(['Jazz']);
  });

  it('handles a large tag list', () => {
    const many = Array.from({ length: 2000 }, (_, i) => `tag ${String(i).padStart(4, '0')}`);
    const saved = rememberUserTags([...many, ...many.map((t) => t.toUpperCase())]);
    expect(saved).toHaveLength(2000);
    expect(saved[0]).toBe('tag 0000');
  });
});

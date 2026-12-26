import { describe, expect, it } from 'vitest';
import { scoreDoc } from './syncCore';
import { mergeById, mergeScoreDocs, mergeSet } from './syncMerge';
import { makeScore } from './syncTestKit';

const item = (id: string, v = 0) => ({ id, v });

describe('mergeById', () => {
  it('keeps additions from both sides, this side first', () => {
    const base = [item('a')];
    expect(mergeById(base, [item('a'), item('l')], [item('a'), item('r')], true)).toEqual([
      item('a'),
      item('l'),
      item('r'),
    ]);
  });
  it('a change on one side wins over no change', () => {
    expect(mergeById([item('a')], [item('a')], [item('a', 1)], true)).toEqual([item('a', 1)]);
    expect(mergeById([item('a')], [item('a', 2)], [item('a')], false)).toEqual([item('a', 2)]);
  });
  it('changed differently on both: the newer side', () => {
    expect(mergeById([item('a')], [item('a', 1)], [item('a', 2)], true)).toEqual([item('a', 1)]);
    expect(mergeById([item('a')], [item('a', 1)], [item('a', 2)], false)).toEqual([item('a', 2)]);
  });
  it('a delete sticks unless the other side changed the item', () => {
    expect(mergeById([item('a'), item('b')], [item('b')], [item('a'), item('b')], true)).toEqual([
      item('b'),
    ]);
    expect(mergeById([item('a')], [], [item('a', 3)], true)).toEqual([item('a', 3)]);
  });
  it('with no base, nothing is dropped', () => {
    expect(mergeById(null, [item('a')], [item('b')], true)).toEqual([item('a'), item('b')]);
  });
});

describe('mergeSet', () => {
  it('adds from both and keeps removals', () => {
    expect(mergeSet(['x', 'y'], ['x', 'y', 'l'], ['y', 'r'])).toEqual(['y', 'l', 'r']);
    expect(mergeSet(null, ['x'], ['y'])).toEqual(['x', 'y']);
  });
});

describe('mergeScoreDocs', () => {
  it('takes each field from the side that changed it, and keeps the PDF with its page count', () => {
    const base = scoreDoc(makeScore('a', 'T', { pdfHash: 'p1', pageCount: 4 }));
    const local = { ...base, composer: 'Chopin' };
    const remote = { ...base, pdfHash: 'p2', pageCount: 9, favorite: true };
    const m = mergeScoreDocs(base, local, remote, true);
    expect(m.composer).toBe('Chopin');
    expect(m.favorite).toBe(true);
    expect(m.pdfHash).toBe('p2');
    expect(m.pageCount).toBe(9);
    expect(m.id).toBe('a');
  });
  it('both changed one field: the newer side', () => {
    const base = scoreDoc(makeScore('a', 'T'));
    const m = mergeScoreDocs(base, { ...base, title: 'L' }, { ...base, title: 'R' }, false);
    expect(m.title).toBe('R');
  });
  it('keeps recordings added on both devices, a new name, and a removal', () => {
    const rec = (id: string, title?: string) => ({ id, youtubeId: 'dQw4w9WgXcQ', kind: 'reference' as const, addedAt: 1, title });
    const base = scoreDoc(makeScore('a', 'T', { recordings: [rec('gone'), rec('named')] }));
    const local = { ...base, recordings: [rec('named'), rec('here')] };
    const remote = { ...base, recordings: [rec('gone'), rec('named', 'Live'), rec('there')] };
    const ids = (d: typeof base) => d.recordings?.map((r) => [r.id, r.title]);
    expect(ids(mergeScoreDocs(base, local, remote, true))).toEqual([
      ['named', 'Live'],
      ['here', undefined],
      ['there', undefined],
    ]);
    // The first recording on either side, and the last one removed.
    const none = scoreDoc(makeScore('a', 'T'));
    expect(ids(mergeScoreDocs(none, { ...none, recordings: [rec('l')] }, { ...none, recordings: [rec('r')] }, true))).toHaveLength(2);
    expect('recordings' in mergeScoreDocs(base, none, base, true)).toBe(false);
  });
});

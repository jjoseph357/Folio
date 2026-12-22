import { describe, expect, it } from 'vitest';
import type { InkStroke } from '../types/score';
import { eraseAreaFromStrokes, samePiece } from './inkRenderer';

const stroke = (id: string, over: Partial<InkStroke> = {}): InkStroke => ({
  id,
  page: 1,
  tool: 'highlighter',
  color: '#fde047',
  width: 0.026,
  opacity: 0.36,
  layer: 'behind',
  points: Array.from({ length: 21 }, (_, i) => ({ x: 0.1 + i * 0.04, y: 0.5, pressure: 0.5 })),
  ...over,
});
const erase = (strokes: InkStroke[], x: number) =>
  eraseAreaFromStrokes(strokes, 1, x, 0.5, 0.02, 0.77).nextStrokes;

describe('what erasing leaves of a stroke', () => {
  it('stays one stroke for painting, also when cut again', () => {
    const [a, b] = erase([stroke('one')], 0.5);
    expect(a.id).toBe('one');
    expect(b.id).not.toBe('one');
    expect(samePiece(a, b)).toBe(true);
    const all = erase([a, b], 0.75);
    expect(all).toHaveLength(3);
    expect(all.every((s) => s.partOf === 'one')).toBe(true);
  });

  it('is not joined to other strokes', () => {
    const next = erase([stroke('one'), stroke('two')], 0.5);
    expect(next.map((s) => s.partOf)).toEqual(['one', 'one', 'two', 'two']);
    expect(samePiece(stroke('one'), stroke('two'))).toBe(false);
    expect(samePiece(undefined, undefined)).toBe(false);
  });

  it('adds nothing to a stroke only shortened, so its copy can be kept', () => {
    const [left, ...rest] = erase([stroke('one')], 0.1);
    expect(rest).toHaveLength(0);
    expect('partOf' in left).toBe(false);
  });
});

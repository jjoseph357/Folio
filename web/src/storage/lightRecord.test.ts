import { describe, expect, it } from 'vitest';
import type { InkStroke, ScoreRecord } from '../types/score';
import { fromLight, inStep, toLight, type LightRecord } from './lightRecord';

let seed = 1;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const stroke = (id: string, points: number, more: object = {}): InkStroke => ({
  id,
  page: 1 + Math.floor(random() * 5),
  tool: 'pen',
  color: '#e11d48',
  width: random() * 4,
  opacity: 1,
  layer: 'over',
  points: Array.from({ length: points }, () => ({ x: random(), y: random() * 1.3 - 0.1, pressure: random() })),
  ...more,
});
const score = (strokes: InkStroke[], more: object = {}) =>
  ({
    id: 's',
    title: 'Étude “新”',
    updatedAt: 5,
    annotations: { strokes, stickers: [{ id: 'k', page: 1, symbol: '𝄐', label: '', x: 0.1, y: 0.2 }], textLabels: [] },
    jumpMarkers: [],
    ...more,
  }) as unknown as ScoreRecord;
/** Through the database and back, as IndexedDB copies it. */
const stored = (l: LightRecord | null) => fromLight(structuredClone(l!));

describe('a compact copy of a score', () => {
  it('gives back every stroke and point exactly, whatever their number', () => {
    for (let n = 0; n < 60; n++) {
      const original = score(Array.from({ length: Math.floor(random() * 30) }, (_, i) => stroke(`st${i}`, Math.floor(random() * 90))));
      const before = JSON.stringify(original);
      const back = stored(toLight(original));
      expect(JSON.stringify(original)).toBe(before);
      expect(back).toEqual(original);
      expect(JSON.stringify(back)).toBe(before);
    }
  });

  it('keeps awkward numbers to the last digit', () => {
    const points = [
      { x: 0.1 + 0.2, y: -0, pressure: 5e-324 },
      { x: 1 / 3, y: Number.MAX_SAFE_INTEGER, pressure: -1e308 },
    ];
    const back = stored(toLight(score([stroke('a', 0, { points })])));
    expect(back.annotations.strokes[0].points).toStrictEqual(points);
  });

  it('builds the strokes only when asked, once, and shares them with copies', () => {
    const light = structuredClone(toLight(score([stroke('a', 3)]))!);
    const back = fromLight(light);
    const getter = () => Object.getOwnPropertyDescriptor(back.annotations, 'strokes')!.get;
    expect(getter()).toBeTypeOf('function');
    const copy = { ...back, favorite: true };
    expect(getter()).toBeTypeOf('function');
    const strokes = copy.annotations.strokes;
    expect(getter()).toBeUndefined();
    expect(back.annotations.strokes).toBe(strokes);
  });

  it('is seen whole by everything that copies or writes out a record', () => {
    const original = score([stroke('a', 4), stroke('b', 2)]);
    const fresh = () => stored(toLight(original));
    expect({ ...fresh().annotations }).toEqual(original.annotations);
    expect(structuredClone(fresh())).toEqual(original);
    expect(JSON.parse(JSON.stringify(fresh()))).toEqual(original);
    const edited = fresh();
    edited.annotations = { ...edited.annotations, strokes: [...edited.annotations.strokes, stroke('c', 1)] };
    expect(edited.annotations.strokes.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    const replaced = fresh();
    replaced.annotations.strokes = [];
    expect(replaced.annotations.strokes).toEqual([]);
  });

  it('leaves a record whole rather than lose anything it does not know', () => {
    const odd: InkStroke[] = [
      stroke('tilt', 0, { points: [{ x: 1, y: 1, pressure: 1, tilt: 3 }] }),
      stroke('bare', 0, { points: [{ x: 1, y: 1 }] }),
      stroke('nested', 2, { style: { dash: [1, 2] } }),
      stroke('nan', 2, { width: NaN }),
      stroke('gone', 2, { layer: undefined }),
    ];
    for (const s of odd) expect(toLight(score([stroke('ok', 2), s])), s.id).toBeNull();
  });
});

describe('inStep', () => {
  const copy = (id: string, updatedAt?: number) => ({ id, record: { updatedAt }, ink: null }) as unknown as LightRecord;

  it('is true for copies of the records as last saved, in any order', () => {
    expect(inStep([copy('b', 2), copy('a', 2), copy('c', 1)], ['c', 'a', 'b'])).toBe(true);
    expect(inStep([], [])).toBe(true);
  });

  it('is true when some records have no copy yet, or no time stamp', () => {
    expect(inStep([copy('a', 1), copy('x')], ['a', 'new'])).toBe(true);
  });

  it('is false once a record was saved without its copy', () => {
    // "a" was saved again, by something that knows nothing of copies: it is the latest now.
    expect(inStep([copy('a', 1), copy('b', 2)], ['b', 'a'])).toBe(false);
    expect(inStep([copy('a', 1), copy('b')], ['a', 'b'])).toBe(false);
  });
});

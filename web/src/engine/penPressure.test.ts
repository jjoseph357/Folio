import { describe, expect, it } from 'vitest';
import type { InkPoint } from '../types/score';
import { strokeSamples } from './inkRenderer';
import { NO_PRESSURE, PenPressure, simplifyInk } from './penPressure';

const straight = (pressures: number[]): InkPoint[] =>
  pressures.map((pressure, i) => ({ x: 0.2 + i * 0.01, y: 0.5, pressure }));
const radii = (points: InkPoint[]) => strokeSamples(points, 'pen', 0.003, 1600, 2000).filter((_, i) => i % 3 === 2);

describe('what a pen reports', () => {
  it('takes 0 from a pen that measures pressure as lifting, never as medium', () => {
    const pen = new PenPressure();
    expect([0.2, 0.3, 0].map((p) => pen.read(p))).toEqual([0.2, 0.3, 0.08]);
  });

  it('gives a pen that measures nothing one even pressure', () => {
    const pen = new PenPressure();
    expect([0, 0, 0].map((p) => pen.read(p))).toEqual([NO_PRESSURE, NO_PRESSURE, NO_PRESSURE]);
    expect(pen.ofDot).toBe(NO_PRESSURE);
  });

  it('makes a dot as thick as it was pressed', () => {
    const pen = new PenPressure();
    [0, 0.1, 0.6, 0.2, 0].forEach((p) => pen.read(p));
    expect(pen.ofDot).toBe(0.6);
  });
});

describe('the points a stroke keeps', () => {
  it('keeps the thickness along a straight stroke', () => {
    const drawn = straight([0.1, 0.3, 0.5, 0.7, 0.7, 0.7, 0.7, 0.5, 0.3, 0.1]);
    const kept = simplifyInk(drawn, 'pen', 0.003, 0.0004);
    expect(kept.length).toBeLessThan(drawn.length);
    expect(kept).toContainEqual(drawn[3]);
    expect(Math.max(...radii(kept))).toBeCloseTo(Math.max(...radii(drawn)));
  });

  it('keeps only the ends where nothing changes, and for a highlighter', () => {
    expect(simplifyInk(straight(Array(50).fill(NO_PRESSURE)), 'pen', 0.003, 0.0004)).toHaveLength(2);
    expect(simplifyInk(straight([0.1, 0.9, 0.2, 0.8]), 'highlighter', 0.026, 0.0018)).toHaveLength(2);
  });

  it('keeps corners', () => {
    const corner = [...straight([0.5, 0.5, 0.5]), { x: 0.22, y: 0.6, pressure: 0.5 }];
    expect(simplifyInk(corner, 'pen', 0.003, 0.0004)).toEqual([corner[0], corner[2], corner[3]]);
  });
});

describe('strokes saved by older versions', () => {
  it('have no bulbs where the pen landed and lifted', () => {
    const r = radii(straight([NO_PRESSURE, 0.2, 0.25, 0.2, NO_PRESSURE]));
    expect(r[0]).toBe(r[1]);
    expect(r.at(-1)).toBeCloseTo(radii(straight([0.2]))[0]);
    // Only the ends were kept of a straight one.
    expect(new Set(radii(straight([0.2, NO_PRESSURE])).map((x) => x.toFixed(4))).size).toBe(1);
  });

  it('stay as they are when drawn with a finger', () => {
    expect(radii(straight([NO_PRESSURE, NO_PRESSURE]))[0]).toBe(radii(straight([NO_PRESSURE]))[0]);
  });
});

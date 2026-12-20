import { describe, expect, it } from 'vitest';
import { DEFAULT_METRONOME, type MetronomeConfig, type TimeSignature } from '../types/score';
import {
  beatUnit,
  configForMeter,
  groupStarts,
  isCompound,
  meterCount,
  meterLabel,
  meterOf,
  subdivisionLabels,
  withCount,
} from './meter';

const ts = (top: number, bottom: number, count?: TimeSignature['count']): TimeSignature =>
  count ? { top, bottom, count } : { top, bottom };

describe('isCompound / meterCount', () => {
  it('recognises 6/8, 9/8, 12/8 and 6/16 as compound', () => {
    for (const sig of [ts(6, 8), ts(9, 8), ts(12, 8), ts(6, 16)]) expect(isCompound(sig)).toBe(true);
  });

  it('does not treat 3/8, 6/4, 4/8 or 5/8 as compound', () => {
    for (const sig of [ts(3, 8), ts(6, 4), ts(4, 8), ts(5, 8)]) expect(isCompound(sig)).toBe(false);
  });

  it('counts compound meters in dotted beats unless told otherwise', () => {
    expect(meterCount(ts(6, 8))).toBe('grouped');
    expect(meterCount(ts(6, 8, 'each'))).toBe('each');
    // A count on a simple meter means nothing.
    expect(meterCount(ts(4, 4, 'grouped'))).toBe('each');
  });
});

describe('groupStarts', () => {
  it('accents only the downbeat in x/2 and x/4', () => {
    expect(groupStarts(ts(4, 4))).toEqual([0]);
    expect(groupStarts(ts(7, 4))).toEqual([0]);
    expect(groupStarts(ts(3, 2))).toEqual([0]);
  });

  it('groups eighth meters in threes padded with twos', () => {
    expect(groupStarts(ts(3, 8))).toEqual([0]);
    expect(groupStarts(ts(5, 8))).toEqual([0, 3]); // 3+2
    expect(groupStarts(ts(6, 8))).toEqual([0, 3]); // 3+3
    expect(groupStarts(ts(7, 8))).toEqual([0, 3, 5]); // 3+2+2
    expect(groupStarts(ts(8, 8))).toEqual([0, 3, 6]); // 3+3+2
    expect(groupStarts(ts(4, 8))).toEqual([0, 2]); // 2+2
    expect(groupStarts(ts(11, 16))).toEqual([0, 3, 6, 9]); // 3+3+3+2
  });

  it('always covers the whole bar with groups of two or three', () => {
    for (let top = 4; top <= 16; top++) {
      const starts = groupStarts(ts(top, 8));
      const sizes = starts.map((s, i) => (starts[i + 1] ?? top) - s);
      expect(sizes.every((n) => n === 2 || n === 3)).toBe(true);
      expect(sizes.reduce((a, b) => a + b, 0)).toBe(top);
    }
  });
});

describe('configForMeter', () => {
  it('counts 6/8 in two dotted beats with triplet subdivision', () => {
    const c = configForMeter(DEFAULT_METRONOME, ts(6, 8));
    expect(c.timeSignature).toEqual({ top: 6, bottom: 8, count: 'grouped' });
    expect(c.beatsPerMeasure).toBe(2);
    expect(c.beatPattern).toEqual(['accent', 'normal']);
    expect(c.subdivision).toBe(3);
    expect(c.bpm).toBe(DEFAULT_METRONOME.bpm);
    expect(c.sound).toBe(DEFAULT_METRONOME.sound);
  });

  it('clicks every eighth of 7/8 with accents on each group', () => {
    const c = configForMeter({ ...DEFAULT_METRONOME, subdivision: 2 }, ts(7, 8, 'grouped'));
    expect(c.timeSignature).toEqual({ top: 7, bottom: 8 });
    expect(c.beatPattern).toEqual(['accent', 'normal', 'normal', 'accent', 'normal', 'accent', 'normal']);
    expect(c.subdivision).toBe(1);
  });

  it('keeps the chosen subdivision for quarter meters', () => {
    const c = configForMeter({ ...DEFAULT_METRONOME, subdivision: 2 }, ts(3, 4));
    expect(c.beatPattern).toEqual(['accent', 'normal', 'normal']);
    expect(c.subdivision).toBe(2);
  });

  it('drops the triplet left over from a compound meter, but keeps one the user chose', () => {
    const fromSixEight = configForMeter(DEFAULT_METRONOME, ts(6, 8));
    expect(configForMeter(fromSixEight, ts(4, 4)).subdivision).toBe(1);
    const chosen: MetronomeConfig = { ...DEFAULT_METRONOME, subdivision: 3, timeSignature: ts(4, 4) };
    expect(configForMeter(chosen, ts(3, 4)).subdivision).toBe(3);
  });

  it('clamps and rounds the top number to 1–16', () => {
    expect(configForMeter(DEFAULT_METRONOME, ts(40, 4)).beatsPerMeasure).toBe(16);
    expect(configForMeter(DEFAULT_METRONOME, ts(0, 4)).beatsPerMeasure).toBe(1);
    expect(configForMeter(DEFAULT_METRONOME, ts(2.6, 4)).beatsPerMeasure).toBe(3);
  });

  it('does not change the config it was given', () => {
    const base = { ...DEFAULT_METRONOME, beatPattern: [...DEFAULT_METRONOME.beatPattern] };
    const before = JSON.stringify(base);
    configForMeter(base, ts(12, 8));
    expect(JSON.stringify(base)).toBe(before);
  });
});

describe('withCount', () => {
  const sixEight = { ...configForMeter(DEFAULT_METRONOME, ts(6, 8)), bpm: 60 };

  it('switches between dotted beats and every note at the same musical speed', () => {
    const each = withCount(sixEight, 'each');
    expect(each.bpm).toBe(180);
    expect(each.beatsPerMeasure).toBe(6);
    expect(each.timeSignature?.count).toBe('each');
    const back = withCount(each, 'grouped');
    expect(back.bpm).toBe(60);
    expect(back.beatsPerMeasure).toBe(2);
  });

  it('keeps the bpm within 10–300', () => {
    expect(withCount({ ...sixEight, bpm: 120 }, 'each').bpm).toBe(300);
    const fastEach = withCount({ ...sixEight, bpm: 60 }, 'each');
    expect(withCount({ ...fastEach, bpm: 60 }, 'grouped').bpm).toBe(20);
    expect(withCount({ ...fastEach, bpm: 24 }, 'grouped').bpm).toBe(10);
  });

  it('returns the same config when nothing changes', () => {
    expect(withCount(sixEight, 'grouped')).toBe(sixEight);
    const fourFour = configForMeter(DEFAULT_METRONOME, ts(4, 4));
    expect(withCount(fourFour, 'each')).toBe(fourFour);
  });
});

describe('meterOf', () => {
  it('reads configs saved before time signatures existed', () => {
    expect(meterOf(DEFAULT_METRONOME)).toEqual({ top: 4, bottom: 4 });
    expect(meterOf({ ...DEFAULT_METRONOME, beatsPerMeasure: 3 })).toEqual({ top: 3, bottom: 4 });
    expect(meterOf({ ...DEFAULT_METRONOME, beatsPerMeasure: 0 })).toEqual({ top: 4, bottom: 4 });
  });

  it('recognises the old 6/8 preset by its accent on beat 4', () => {
    const old: MetronomeConfig = {
      ...DEFAULT_METRONOME,
      beatsPerMeasure: 6,
      beatPattern: ['accent', 'normal', 'normal', 'accent', 'normal', 'normal'],
    };
    expect(meterOf(old)).toEqual({ top: 6, bottom: 8, count: 'each' });
    expect(meterOf({ ...old, beatPattern: Array(6).fill('normal') })).toEqual({ top: 6, bottom: 4 });
  });
});

describe('labels', () => {
  it('names the note one click stands for', () => {
    expect(beatUnit(ts(6, 8)).name).toBe('dotted quarter');
    expect(beatUnit(ts(6, 16)).name).toBe('dotted eighth');
    expect(beatUnit(ts(6, 8, 'each')).name).toBe('eighth');
    expect(beatUnit(ts(2, 2)).name).toBe('half note');
    expect(beatUnit(ts(4, 4)).name).toBe('quarter');
    expect(beatUnit(ts(3, 16)).name).toBe('sixteenth');
  });

  it('labels subdivisions for the meter', () => {
    expect(subdivisionLabels(ts(12, 8))).toEqual(['1x', '2x', '8ths', '4x']);
    expect(subdivisionLabels(ts(4, 4))).toEqual(['1x', '8th', '3x', '16th']);
    expect(subdivisionLabels(ts(5, 8))).toEqual(['1x', '16th', '3x', '32nd']);
    expect(meterLabel(ts(7, 8))).toBe('7/8');
  });
});

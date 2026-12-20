import type { BeatAccent, MeterCount, MetronomeConfig, TimeSignature } from '../types/score';

export const METER_TOP_MIN = 1;
export const METER_TOP_MAX = 16;
export const METER_BOTTOMS = [2, 4, 8, 16] as const;
// Slow practice of slow music (a largo at half speed) goes well under 30.
export const MIN_BPM = 10;
export const MAX_BPM = 300;

/** 6/8, 9/8, 12/8, 6/16…: beats that split into three. */
export function isCompound(ts: TimeSignature): boolean {
  return ts.bottom >= 8 && ts.top > 3 && ts.top % 3 === 0;
}

/** How the clicks are counted: compound meters may click dotted beats or every note. */
export function meterCount(ts: TimeSignature): MeterCount {
  return isCompound(ts) ? (ts.count ?? 'grouped') : 'each';
}

/**
 * Indices (counting every bottom-note) where a group starts, for the accents.
 * x/2 and x/4 accent only the downbeat; x/8 and x/16 group into threes,
 * padding with twos (5 = 3+2, 7 = 3+2+2, 8 = 3+3+2).
 */
export function groupStarts(ts: TimeSignature): number[] {
  const n = ts.top;
  if (ts.bottom <= 4 || n <= 3) return [0];
  const twos = n % 3 === 0 ? 0 : n % 3 === 2 ? 1 : 2;
  const threes = (n - twos * 2) / 3;
  const sizes = [...Array(threes).fill(3), ...Array(twos).fill(2)] as number[];
  const starts: number[] = [];
  let at = 0;
  for (const size of sizes) {
    starts.push(at);
    at += size;
  }
  return starts;
}

/** Sets the beats, accents and clicks for a time signature. Tempo, sound and volume are kept. */
export function configForMeter(base: MetronomeConfig, ts: TimeSignature): MetronomeConfig {
  const top = Math.max(METER_TOP_MIN, Math.min(METER_TOP_MAX, Math.round(ts.top)));
  const sig: TimeSignature = { ...ts, top };
  if (isCompound(sig)) sig.count = sig.count ?? 'grouped';
  else delete sig.count;

  if (meterCount(sig) === 'grouped') {
    const beats = top / 3;
    return {
      ...base,
      timeSignature: sig,
      beatsPerMeasure: beats,
      beatPattern: Array.from({ length: beats }, (_, i) => (i === 0 ? 'accent' : 'normal')),
      subdivision: 3,
    };
  }

  const starts = new Set(groupStarts(sig));
  const pattern: BeatAccent[] = Array.from({ length: top }, (_, i) =>
    starts.has(i) ? 'accent' : 'normal',
  );
  // Eighth and sixteenth meters already click every note. Quarter and half meters keep the
  // chosen subdivision, unless it is the 3 left over from counting a compound meter in dotted beats.
  const leftoverTriplet = base.subdivision === 3 && isCompoundLeftover(base);
  return {
    ...base,
    timeSignature: sig,
    beatsPerMeasure: top,
    beatPattern: pattern,
    subdivision: sig.bottom >= 8 || leftoverTriplet ? 1 : base.subdivision,
  };
}

/** A subdivision of 3 left over from counting a compound meter in dotted beats. */
function isCompoundLeftover(base: MetronomeConfig): boolean {
  return !!base.timeSignature && meterCount(base.timeSignature) === 'grouped';
}

/** Switches a compound meter between dotted beats and every note, keeping the music's speed. */
export function withCount(config: MetronomeConfig, count: MeterCount): MetronomeConfig {
  const ts = meterOf(config);
  if (!isCompound(ts) || meterCount(ts) === count) return config;
  const bpm = count === 'each' ? config.bpm * 3 : config.bpm / 3;
  const next = configForMeter(config, { ...ts, count });
  return { ...next, bpm: Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(bpm))) };
}

/** The time signature a config plays, including configs saved before time signatures existed. */
export function meterOf(config: MetronomeConfig): TimeSignature {
  if (config.timeSignature) return config.timeSignature;
  const beats = Math.max(1, config.beatsPerMeasure || 4);
  // The old 6/8 preset: six beats with accents on 1 and 4.
  if (beats === 6 && config.beatPattern?.[3] === 'accent') return { top: 6, bottom: 8, count: 'each' };
  return { top: beats, bottom: 4 };
}

export function meterLabel(ts: TimeSignature): string {
  return `${ts.top}/${ts.bottom}`;
}

/** The note one click of the BPM stands for. */
export function beatUnit(ts: TimeSignature): { symbol: string; name: string } {
  if (meterCount(ts) === 'grouped') {
    return ts.bottom === 8
      ? { symbol: '♩.', name: 'dotted quarter' }
      : { symbol: '♪.', name: 'dotted eighth' };
  }
  switch (ts.bottom) {
    case 2:
      return { symbol: 'half', name: 'half note' };
    case 8:
      return { symbol: '♪', name: 'eighth' };
    case 16:
      return { symbol: '16th', name: 'sixteenth' };
    default:
      return { symbol: '♩', name: 'quarter' };
  }
}

/** Button labels for subdivisions 1–4 of the beat. */
export function subdivisionLabels(ts: TimeSignature): [string, string, string, string] {
  if (meterCount(ts) === 'grouped') {
    return ['1x', '2x', ts.bottom === 8 ? '8ths' : '16ths', '4x'];
  }
  switch (ts.bottom) {
    case 2:
      return ['1x', '4ths', '3x', '8ths'];
    case 8:
      return ['1x', '16th', '3x', '32nd'];
    case 16:
      return ['1x', '32nd', '3x', '4x'];
    default:
      return ['1x', '8th', '3x', '16th'];
  }
}

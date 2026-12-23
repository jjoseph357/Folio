/**
 * Recognizing a passage or a spoken cue by its sound, on the device. Plain sums on short lists
 * of numbers: no microphone here (micInput.ts), so it can be tested by itself.
 *
 * Sound is looked at 20 times a second. Each look is one frame: how strong each of the 12
 * notes of the octave is (music), or each of 16 pitch bands (speech). Frames say nothing about
 * loudness, so a quiet microphone (an iPad's, unprocessed) works like a loud one.
 */

/** Time between two frames. */
export const FRAME_MS = 50;

/** Quieter than its loudest pitch by this many decibels, a pitch doesn't count. */
const RANGE_DB = 70;

function normalized(vec: number[]): number[] {
  let sum = 0;
  for (const v of vec) sum += v * v;
  const norm = Math.sqrt(sum);
  return norm > 1e-6 ? vec.map((v) => Math.round((v / norm) * 1000) / 1000) : vec;
}

function loudest(db: Float32Array, from: number, to: number): number {
  let max = -Infinity;
  for (let i = from; i <= to; i++) if (db[i] > max) max = db[i];
  return max;
}

/** The 12 notes C to B, all octaves together, from a spectrum in decibels. */
export function chromaFrame(db: Float32Array, sampleRate: number, fftSize: number): number[] {
  const chroma = new Array<number>(12).fill(0);
  const binHz = sampleRate / fftSize;
  const from = Math.max(1, Math.floor(80 / binHz));
  const to = Math.min(db.length - 1, Math.ceil(2200 / binHz));
  const top = loudest(db, from, to);
  if (!Number.isFinite(top)) return chroma;
  for (let i = from; i <= to; i++) {
    const mag = 1 + (db[i] - top) / RANGE_DB;
    if (mag < 0.08) continue;
    const midi = 12 * Math.log2((i * binHz) / 440) + 69;
    chroma[((Math.round(midi) % 12) + 12) % 12] += mag * mag;
  }
  return normalized(chroma);
}

/** 16 bands from 120 to 4200 Hz, evenly spaced to the ear, from a spectrum in decibels. */
export function speechFrame(db: Float32Array, sampleRate: number, fftSize: number): number[] {
  const bands = 16;
  const binHz = sampleRate / fftSize;
  const ratio = Math.pow(4200 / 120, 1 / bands);
  const top = loudest(db, 1, Math.min(db.length - 1, Math.ceil(4200 / binHz)));
  const vec = new Array<number>(bands).fill(0);
  if (!Number.isFinite(top)) return vec;
  for (let b = 0; b < bands; b++) {
    const lo = Math.max(1, Math.floor((120 * Math.pow(ratio, b)) / binHz));
    const hi = Math.min(db.length - 1, Math.max(lo, Math.ceil((120 * Math.pow(ratio, b + 1)) / binHz)));
    let sum = 0;
    for (let i = lo; i <= hi; i++) {
      const mag = Math.max(0, 1 + (db[i] - top) / RANGE_DB);
      sum += mag * mag;
    }
    vec[b] = Math.sqrt(sum / Math.max(1, hi - lo + 1));
  }
  return normalized(vec);
}

export const isSilent = (frame: readonly number[]): boolean => frame.every((v) => v === 0);

/** What is left of a frame once its own average is taken away, at length 1 (zeros: silence). */
function shape(frame: readonly number[]): Float32Array {
  const out = new Float32Array(frame.length);
  let mean = 0;
  for (const v of frame) mean += v;
  mean /= frame.length;
  let sum = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = frame[i] - mean;
    sum += out[i] * out[i];
  }
  const norm = Math.sqrt(sum);
  if (norm > 1e-4) for (let i = 0; i < out.length; i++) out[i] /= norm;
  else out.fill(0);
  return out;
}

/**
 * Listens for one recording. Give it every frame as it comes; it answers how much like the
 * recording the sound that just ended is, from 0 to 1. Playing up to twice as slow or as fast,
 * or unevenly, still counts (dynamic time warping, one column a frame).
 */
export class PassageMatcher {
  private readonly target: Float32Array[];
  /** Whether each frame of the recording is silent. */
  private readonly quiet: boolean[];
  /** Cost of reaching each frame of the recording, now, one frame ago and two. */
  private now: Float64Array;
  private ago1: Float64Array;
  private ago2: Float64Array;
  private costAgo: Float64Array;
  private cost: Float64Array;

  constructor(recording: readonly (readonly number[])[]) {
    this.target = recording.map(shape);
    this.quiet = this.target.map((t) => t.every((v) => v === 0));
    const column = () => new Float64Array(recording.length).fill(Infinity);
    this.now = column();
    this.ago1 = column();
    this.ago2 = column();
    this.costAgo = column();
    this.cost = column();
  }

  reset(): void {
    this.now.fill(Infinity);
    this.ago1.fill(Infinity);
    this.costAgo.fill(Infinity);
  }

  push(frame: readonly number[]): number {
    const m = this.target.length;
    if (m === 0) return 0;
    const live = shape(frame);
    const silent = live.every((v) => v === 0);
    [this.ago2, this.ago1, this.now] = [this.ago1, this.now, this.ago2];
    [this.costAgo, this.cost] = [this.cost, this.costAgo];
    const { now, ago1, ago2, cost, costAgo, target, quiet } = this;
    for (let i = 0; i < m; i++) {
      let c: number;
      if (silent || quiet[i]) c = silent && quiet[i] ? 0.3 : 1;
      else {
        let dot = 0;
        const t = target[i];
        for (let d = 0; d < live.length; d++) dot += t[d] * live[d];
        c = 1 - Math.max(0, dot);
      }
      cost[i] = c;
      if (i === 0) {
        now[0] = c;
        continue;
      }
      // Both move one frame; the recording moves two (played faster); the playing moves two
      // (slower). Every frame of the recording is counted once, whichever way it goes.
      let best = ago1[i - 1] + c;
      if (i > 1) best = Math.min(best, ago1[i - 2] + cost[i - 1] + c);
      best = Math.min(best, ago2[i - 1] + (c + costAgo[i]) / 2);
      now[i] = best;
    }
    const total = now[m - 1];
    return Number.isFinite(total) ? Math.max(0, 1 - total / m) : 0;
  }
}

/** How sure Folio has to be before it turns: from strict (0.15) to easy (0.92). */
export const matchNeeded = (sensitivity: number): number => 0.9 - sensitivity * 0.25;

/** A recording without the silence at its ends. */
export function trimSilence(frames: readonly number[][]): number[][] {
  let from = 0;
  let to = frames.length;
  while (from < to && isSilent(frames[from])) from++;
  while (to > from && isSilent(frames[to - 1])) to--;
  return frames.slice(from, to);
}

/** Lengths tried for the end of a page, in frames: 3 to 8 seconds. */
const LENGTHS = [60, 90, 120, 160];
/** Shorter than this (a second and a half) says too little. */
const SHORTEST = 30;

export interface PickedPassage {
  frames: number[][];
  /** The same music comes earlier on the page too, so it can't be told apart. */
  repeats: boolean;
}

/**
 * The end of a page, from everything heard on it: as short as it can be while nothing earlier
 * on the page sounds like it. Null when too little was heard. `pause` runs between the tries,
 * so other work gets its turn.
 */
export async function pickPassage(
  heard: readonly number[][],
  pause: () => Promise<void> = async () => undefined,
): Promise<PickedPassage | null> {
  const frames = trimSilence(heard);
  if (frames.length < SHORTEST) return null;
  let picked: PickedPassage | null = null;
  for (const length of LENGTHS) {
    const end = trimSilence(frames.slice(-length));
    if (end.length < SHORTEST || end.filter((f) => !isSilent(f)).length < SHORTEST * 0.6) continue;
    if (picked && end.length <= picked.frames.length) break;
    const matcher = new PassageMatcher(end);
    let earlier = 0;
    // Up to where the ending itself starts to be recognized.
    const until = frames.length - Math.ceil(end.length / 2);
    for (let i = 0; i < until; i++) earlier = Math.max(earlier, matcher.push(frames[i]));
    picked = { frames: end, repeats: earlier >= matchNeeded(0.55) - 0.04 };
    if (!picked.repeats) return picked;
    await pause();
  }
  return picked;
}

/** Frames as short text (one byte a number), to keep in localStorage. */
export function packFrames(frames: readonly (readonly number[])[]): string {
  let bytes = '';
  for (const f of frames) for (const v of f) bytes += String.fromCharCode(Math.round(Math.max(0, Math.min(1, v)) * 255));
  return btoa(bytes);
}

export function unpackFrames(packed: string, size: number): number[][] {
  const bytes = atob(packed);
  const frames: number[][] = [];
  for (let at = 0; at + size <= bytes.length; at += size) {
    frames.push(Array.from({ length: size }, (_, i) => Math.round((bytes.charCodeAt(at + i) / 255) * 1000) / 1000));
  }
  return frames;
}

/** Decibels, where 0 is as loud as the microphone goes. */
export const toDb = (amplitude: number): number => 20 * Math.log10(Math.max(amplitude, 1e-7));

/** For the meters: -65 dB (a silent room) is empty, -5 dB full. */
export const meterOf = (db: number): number => Math.max(0, Math.min(1, (db + 65) / 60));

/**
 * How loud a tap or clap has to be: well above the sound around it, and never so quiet that a
 * page being touched counts.
 */
export const tapNeededDb = (sensitivity: number, aroundDb: number): number =>
  Math.max(-12 - 28 * sensitivity, aroundDb + 34 - 22 * sensitivity);

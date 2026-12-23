import { describe, expect, it } from 'vitest';
import {
  chromaFrame,
  isSilent,
  matchNeeded,
  packFrames,
  PassageMatcher,
  pickPassage,
  tapNeededDb,
  trimSilence,
  unpackFrames,
} from './listening';

const RATE = 48_000;
const FFT = 4096;

/** A spectrum with these notes in it, this loud. */
function spectrum(notes: number[], db: number): Float32Array {
  const out = new Float32Array(FFT / 2).fill(db - 75);
  for (const midi of notes) out[Math.round((440 * 2 ** ((midi - 69) / 12)) / (RATE / FFT))] = db;
  return out;
}

/** A made-up melody over a bass, a new note every 5 frames. */
function tune(seed: number, notes: number): number[][] {
  const frames: number[][] = [];
  let s = seed;
  const next = (n: number) => (s = (s * 48271) % 2147483647) % n;
  for (let i = 0; i < notes; i++) {
    const f = chromaFrame(spectrum([72 + next(12), 60 + next(12)], -20), RATE, FFT);
    for (let k = 0; k < 5; k++) frames.push(f);
  }
  return frames;
}

const best = (recording: number[][], live: number[][]) => {
  const m = new PassageMatcher(recording);
  return Math.max(...live.map((f) => m.push(f)));
};

describe('chromaFrame', () => {
  it('says which notes sound, whatever the octave and however quiet', () => {
    const loud = chromaFrame(spectrum([69], -10), RATE, FFT);
    expect(loud.indexOf(Math.max(...loud))).toBe(9);
    expect(chromaFrame(spectrum([69], -70), RATE, FFT)).toEqual(loud);
    expect(chromaFrame(spectrum([81], -10), RATE, FFT).indexOf(1)).toBe(9);
  });

  it('is silent for a microphone that gives nothing', () => {
    expect(isSilent(chromaFrame(new Float32Array(FFT / 2).fill(-Infinity), RATE, FFT))).toBe(true);
  });
});

describe('PassageMatcher', () => {
  const passage = tune(11, 20);
  const needed = matchNeeded(0.55);

  it('knows the passage again, also slower, faster, and after other music', () => {
    expect(best(passage, passage)).toBeGreaterThan(0.97);
    expect(best(passage, passage.flatMap((f, i) => (i % 5 === 0 ? [f, f] : [f])))).toBeGreaterThan(needed);
    expect(best(passage, passage.filter((_, i) => i % 5 !== 0))).toBeGreaterThan(needed);
    expect(best(passage, [...tune(5, 30), ...passage])).toBeGreaterThan(needed);
  });

  it('takes neither other music, half the passage, nor silence for it', () => {
    for (const seed of [1, 2, 3, 4]) expect(best(passage, tune(seed, 60))).toBeLessThan(needed);
    expect(best(passage, passage.slice(0, 50))).toBeLessThan(needed);
    expect(best(passage, Array.from({ length: 200 }, () => new Array<number>(12).fill(0)))).toBeLessThan(needed);
  });

  it('starts over after a reset', () => {
    const m = new PassageMatcher(passage);
    for (const f of passage.slice(0, 90)) m.push(f);
    m.reset();
    expect(Math.max(...passage.slice(90).map((f) => m.push(f)))).toBeLessThan(needed);
  });
});

describe('pickPassage', () => {
  it('keeps the last three seconds when they come only once', async () => {
    const page = [...tune(1, 40), ...tune(2, 12)];
    const picked = await pickPassage(page);
    expect(picked?.repeats).toBe(false);
    expect(picked?.frames).toEqual(page.slice(-60));
  });

  it('takes more of the page when its end comes earlier too, and says so when that is not enough', async () => {
    const end = tune(2, 12);
    const picked = await pickPassage([...tune(1, 20), ...end, ...tune(3, 20), ...tune(4, 12), ...end]);
    expect(picked?.repeats).toBe(false);
    expect(picked!.frames.length).toBeGreaterThan(60);
    const phrase = tune(7, 40);
    expect((await pickPassage([...phrase, ...phrase]))?.repeats).toBe(true);
  });

  it('answers nothing when too little was played', async () => {
    const quiet = Array.from({ length: 100 }, () => new Array<number>(12).fill(0));
    expect(await pickPassage(quiet)).toBeNull();
    expect(await pickPassage([...quiet, ...tune(1, 3), ...quiet])).toBeNull();
  });
});

it('trims the silence at the ends, and keeps recordings as short text', () => {
  const none = new Array<number>(12).fill(0);
  const music = tune(9, 8);
  expect(trimSilence([none, none, ...music, none])).toEqual(music);
  const back = unpackFrames(packFrames(music), 12);
  expect(back).toHaveLength(music.length);
  back.forEach((f, i) => f.forEach((v, d) => expect(v).toBeCloseTo(music[i][d], 2)));
});

it('a tap has to stand out from the sound around it, less so when set to be easy', () => {
  expect(tapNeededDb(0.55, -60)).toBeLessThan(-20);
  expect(tapNeededDb(0.55, -25)).toBeGreaterThan(-15);
  expect(tapNeededDb(0.9, -60)).toBeLessThan(tapNeededDb(0.2, -60));
});

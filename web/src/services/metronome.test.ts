import { describe, expect, it } from 'vitest';
import { LOOKAHEAD_SEC, nextWakeMs } from './metronome';

describe('when the metronome wakes up', () => {
  it('sleeps until the next note has to be handed over', () => {
    // 100 BPM: the next note is 0.6 s after the one just scheduled.
    const ms = nextWakeMs(10.6, 10, true);
    expect(ms).toBeGreaterThan(490);
    expect(ms).toBeLessThan(510);
    // On waking, that note is inside the lookahead, with almost all of it to spare.
    expect(10.6 - (10 + ms / 1000)).toBeLessThan(LOOKAHEAD_SEC);
    expect(10.6 - (10 + ms / 1000)).toBeGreaterThan(LOOKAHEAD_SEC - 0.01);
  });

  it('never wakes more often than it used to, however fast the notes', () => {
    expect(nextWakeMs(10.11, 10, true)).toBe(25);
    expect(nextWakeMs(9, 10, true)).toBe(25);
  });

  it('looks once a second at the slowest tempos, and often while the sound is interrupted', () => {
    expect(nextWakeMs(22, 10, true)).toBe(1000);
    expect(nextWakeMs(22, 10, false)).toBe(50);
  });
});

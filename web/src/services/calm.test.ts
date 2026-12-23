import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('waiting for the screen to be still', () => {
  const listeners = new Map<string, (e: unknown) => void>();
  let calm: typeof import('./calm');
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    listeners.clear();
    vi.stubGlobal('window', { addEventListener: (t: string, fn: (e: unknown) => void) => listeners.set(t, fn) });
    vi.stubGlobal('document', { addEventListener: (t: string, fn: (e: unknown) => void) => listeners.set(t, fn) });
    calm = await import('./calm');
    vi.advanceTimersByTime(5000);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const settledAfter = async (wait: Promise<void>, during: (ms: number) => void = () => {}) => {
    let done = false;
    void wait.then(() => (done = true));
    for (let ms = 0; ms <= 10_000; ms += 50) {
      await vi.advanceTimersByTimeAsync(0);
      if (done) return ms;
      during(ms);
      await vi.advanceTimersByTimeAsync(50);
    }
    return Infinity;
  };

  it('is at once when nothing moved', async () => {
    expect(calm.isCalm()).toBe(true);
    expect(await settledAfter(calm.whenCalm(400))).toBe(0);
  });

  it('is after the last scroll of a swipe', async () => {
    listeners.get('scroll')!({});
    expect(calm.isCalm()).toBe(false);
    const ms = await settledAfter(calm.whenCalm(400), (at) => {
      if (at < 1000) listeners.get('scroll')!({});
    });
    expect(ms).toBeGreaterThanOrEqual(1350);
    expect(ms).toBeLessThanOrEqual(1500);
  });

  it('is not while a finger rests on the screen', async () => {
    listeners.get('touchstart')!({ touches: [1] });
    const ms = await settledAfter(calm.whenCalm(400), (at) => {
      if (at === 2000) listeners.get('touchend')!({ touches: [] });
    });
    expect(ms).toBeGreaterThanOrEqual(2400);
  });

  it('gives up waiting when told to', async () => {
    listeners.get('scroll')!({});
    const ms = await settledAfter(calm.whenCalm(400, 3000), () => listeners.get('scroll')!({}));
    expect(ms).toBeGreaterThanOrEqual(3000);
    expect(ms).toBeLessThanOrEqual(3100);
  });
});

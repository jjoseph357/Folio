import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('checking in with the server', () => {
  let win: EventTarget;
  let doc: EventTarget & { hidden: boolean };
  let mod: typeof import('./checkIn');
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    win = new EventTarget();
    doc = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    mod = await import('./checkIn');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const hide = (hidden: boolean) => {
    doc.hidden = hidden;
    doc.dispatchEvent(new Event('visibilitychange'));
  };

  it('asks at its pace while Folio is in use', () => {
    const check = vi.fn();
    mod.checkInWhileUsed(check, () => 60_000);
    vi.advanceTimersByTime(5 * 60_000);
    expect(check).toHaveBeenCalledTimes(5);
  });

  it('has no timer while hidden, and starts again on coming back', () => {
    const check = vi.fn();
    mod.checkInWhileUsed(check, () => 60_000);
    hide(true);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60 * 60_000);
    expect(check).not.toHaveBeenCalled();
    hide(false);
    vi.advanceTimersByTime(60_000);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('stops when left alone, and asks at once at the next touch', () => {
    const check = vi.fn();
    mod.checkInWhileUsed(check, () => 60_000);
    vi.advanceTimersByTime(60 * 60_000);
    const before = check.mock.calls.length;
    expect(before).toBeLessThanOrEqual(10);
    expect(vi.getTimerCount()).toBe(0);
    expect(mod.inUse()).toBe(false);
    win.dispatchEvent(new Event('keydown'));
    expect(check).toHaveBeenCalledTimes(before + 1);
    expect(mod.inUse()).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(check).toHaveBeenCalledTimes(before + 2);
  });

  it('needs no timer while there is nothing to ask, and takes up a new pace at once', () => {
    const check = vi.fn();
    let pace: number | null = null;
    const checkIns = mod.checkInWhileUsed(check, () => pace);
    expect(vi.getTimerCount()).toBe(0);
    pace = 8_000;
    checkIns.again();
    vi.advanceTimersByTime(8_000);
    expect(check).toHaveBeenCalledTimes(1);
    checkIns.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

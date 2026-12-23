/**
 * The one timer that asks Folio's server for news (friends, shared scores, files from the
 * share sheet) while Folio is being used. Every request wakes the radio, so it is one timer
 * for everything, and it stops by itself:
 *  - while Folio is hidden;
 *  - when nothing has been touched for ten minutes (an iPad left on the stand). The next touch,
 *    key or page-turn pedal asks at once and starts it again.
 */
export const LEFT_ALONE_MS = 10 * 60_000;

let usedAt = Date.now();
const onReturn = new Set<() => void>();

function used(): void {
  const away = Date.now() - usedAt >= LEFT_ALONE_MS;
  usedAt = Date.now();
  if (away) for (const fn of [...onReturn]) fn();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  for (const type of ['pointerdown', 'keydown', 'wheel']) {
    window.addEventListener(type, used, { capture: true, passive: true });
  }
}

/** Whether Folio is on screen and has been touched in the last ten minutes. */
export function inUse(): boolean {
  return !document.hidden && Date.now() - usedAt < LEFT_ALONE_MS;
}

export interface CheckIns {
  /** Starts the wait again, after something that changes how long it should be. */
  again(): void;
  stop(): void;
}

/** Runs `check` every `delay()` ms while Folio is in use; no timer at all while that is null. */
export function checkInWhileUsed(check: () => void, delay: () => number | null): CheckIns {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const again = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const ms = document.hidden ? null : delay();
    if (ms === null) return;
    timer = setTimeout(() => {
      timer = null;
      if (!inUse()) return; // the next touch starts it again
      check();
      again();
    }, ms);
  };
  // Hiding stops the timer. Coming back counts as using Folio.
  const onVisibility = () => {
    if (!document.hidden) usedAt = Date.now();
    again();
  };
  const back = () => {
    check();
    again();
  };
  document.addEventListener('visibilitychange', onVisibility);
  onReturn.add(back);
  again();
  return {
    again,
    stop() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      document.removeEventListener('visibilitychange', onVisibility);
      onReturn.delete(back);
    },
  };
}

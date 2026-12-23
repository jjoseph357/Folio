/**
 * Whether someone is moving the screen right now: a finger down, or something scrolling (a
 * swipe goes on by itself after the finger lifts). Background work waits for it to end, so it
 * never shows up as a stutter. Safari has no requestIdleCallback to ask instead, and its timers
 * run in the middle of a swipe as readily as at any other time.
 *
 * Nothing here runs on its own: events note the time, and a wait sets one timer.
 */
let movedAt = -Infinity;
let fingers = 0;

const now = () => performance.now();

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const listen = (type: string, fn: (e: Event) => void) =>
    window.addEventListener(type, fn, { capture: true, passive: true });
  const moved = () => {
    movedAt = now();
  };
  // Captured: a box scrolling inside the page tells only itself otherwise.
  listen('scroll', moved);
  listen('wheel', moved);
  const touched = (e: Event) => {
    fingers = (e as TouchEvent).touches?.length ?? 0;
    moved();
  };
  for (const type of ['touchstart', 'touchend', 'touchcancel']) listen(type, touched);
  // A finger that was down as the app went away never says it lifted.
  document.addEventListener('visibilitychange', () => {
    fingers = 0;
  });
}

/** Whether nothing has been touched or scrolled for this long. */
export function isCalm(quietMs = 400): boolean {
  return fingers === 0 && now() - movedAt >= quietMs;
}

/**
 * Settles at once if the screen has been still for `quietMs`, else once it has. After
 * `longestMs` it settles anyway, for work that must get done (a sync).
 */
export async function whenCalm(quietMs = 400, longestMs = Infinity): Promise<void> {
  const until = now() + longestMs;
  while (!isCalm(quietMs) && now() < until) {
    const wait = fingers > 0 ? quietMs : quietMs - (now() - movedAt);
    await new Promise((resolve) => setTimeout(resolve, Math.max(16, Math.min(wait, until - now()))));
  }
}

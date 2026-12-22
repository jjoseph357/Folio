import { useSyncExternalStore } from 'react';

// Getting new versions of Folio to people promptly, without ever interrupting them.
//
// The service worker keeps Folio working offline: the copy it saved opens at once, and a new
// version downloads in the background and takes over (skipWaiting + clientsClaim). The open page
// is still the old version until it reloads, so on its own an update showed only on the launch
// after the one that found it. And iPadOS mostly resumes a Home Screen app instead of launching
// it, which never checks for updates at all.
//
// Here Folio checks whenever it's opened or comes back to the front, and when a new version has
// taken over it reloads straight away if that can't disturb anything: it was just opened or
// resumed, nothing has been touched since, no score is open, no window is open and nothing is
// being sent or received. Otherwise "Update ready" waits quietly in the library, and the update
// is applied the next time Folio goes to the background while it's idle.

const CHECK_THROTTLE_MS = 30_000;
const HOURLY_MS = 60 * 60 * 1000;
/** How long after opening or resuming an update may still reload by itself. */
const FRESH_WINDOW_MS = 20_000;

let ready = false;
/** The "New version ready" button was put away; the update still applies by itself (above). */
let dismissed = false;
const listeners = new Set<() => void>();
let busyCount = 0;
let isIdle: () => boolean = () => true;
let wokeAt = Date.now();
let touchedSinceWake = false;
let lastCheck = 0;
let registration: ServiceWorkerRegistration | null = null;

const notify = () => listeners.forEach((l) => l());

/** Holds updates off while something that a reload would break is under way. */
export function holdUpdates(): () => void {
  busyCount++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    busyCount--;
  };
}

/** The app says when it's idle (no score open, and so on). */
export function setUpdateIdleCheck(check: () => boolean): void {
  isIdle = check;
}

const quiet = () =>
  busyCount === 0 && !document.querySelector('dialog[open]') && isIdle();

export function applyUpdate(): void {
  window.location.reload();
}

function maybeApply(reason: 'found' | 'wake' | 'hidden'): void {
  if (!ready || !quiet()) return;
  if (reason === 'hidden') {
    applyUpdate();
    return;
  }
  if (!touchedSinceWake && Date.now() - wokeAt < FRESH_WINDOW_MS) applyUpdate();
}

function checkForUpdate(force = false): void {
  if (!registration || document.hidden) return;
  const now = Date.now();
  if (!force && now - lastCheck < CHECK_THROTTLE_MS) return;
  lastCheck = now;
  registration.update().catch(() => undefined);
}

export function startAppUpdates(): void {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  const sw = navigator.serviceWorker;
  // On a first visit the worker takes control too, but that's not an update.
  const hadController = Boolean(sw.controller);
  let reloading = false;

  sw.addEventListener('controllerchange', () => {
    if (!hadController || reloading || ready) return;
    ready = true;
    notify();
    maybeApply('found');
  });

  const markTouched = () => {
    touchedSinceWake = true;
  };
  window.addEventListener('pointerdown', markTouched, { passive: true, capture: true });
  window.addEventListener('keydown', markTouched, { capture: true });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      maybeApply('hidden');
      return;
    }
    wokeAt = Date.now();
    touchedSinceWake = false;
    if (ready) maybeApply('wake');
    else checkForUpdate();
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      wokeAt = Date.now();
      touchedSinceWake = false;
      checkForUpdate();
    }
  });
  window.setInterval(() => checkForUpdate(), HOURLY_MS);

  // A part of the old version that's no longer on the server (Folio was updated while open):
  // load the new version rather than fail. At most once a minute, so it can never loop.
  window.addEventListener('vite:preloadError', (event) => {
    const key = 'folio-preload-reload-at';
    const last = Number(sessionStorage.getItem(key) || 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem(key, String(Date.now()));
    event.preventDefault();
    reloading = true;
    window.location.reload();
  });

  const register = () => {
    const base = import.meta.env.BASE_URL || '/';
    sw.register(`${base}sw.js`, { scope: base })
      .then((reg) => {
        registration = reg;
        // The browser also checks when the page loads; this covers pages restored from memory.
        lastCheck = Date.now();
      })
      .catch(() => undefined);
  };
  // Registering waits until the page has loaded, so it never slows the first paint.
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True once a new version is ready and waiting for a reload, until its button is put away. */
export function useUpdateReady(): boolean {
  return useSyncExternalStore(subscribe, () => ready && !dismissed);
}

/** Puts the button away for this version. */
export function dismissUpdate(): void {
  dismissed = true;
  notify();
}

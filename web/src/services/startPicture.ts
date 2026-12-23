/**
 * The library as you last saw it, kept so the next start shows it on its very first paint,
 * before any of the app's code has run. The live library is built underneath and takes over
 * once its covers are drawn, in the same place, so nothing moves.
 *
 * The script in index.html puts the picture on screen; this file takes it and takes it away.
 * It is the page's own markup, with the covers inside, and never leaves this device.
 */

import type { ScoreRecord } from '../types/score';
import { whenCalm } from './calm';
import { libraryScrollTop } from './libraryScroll';

/** One per screen size (an iPad held upright and sideways). Keep in step with index.html. */
const KEY = 'folio-start:';
const MAX_KEPT = 2;
/** The library's own settings that change its order (LibraryView). */
const SORT_KEYS = ['folio-library-sort-v1', 'folio-library-sort-reversed-v1'];
/** A picture bigger than this isn't worth its room in localStorage. */
const MAX_CHARS = 1_500_000;
/** Longest the picture waits for the live covers. */
const MAX_WAIT = 700;

interface StartPicture {
  /** The version of the app that made it: its styles must match. */
  v: string;
  dpr: number;
  /** The page's width. */
  width: number;
  /** <html>'s theme: data-theme and style. */
  theme: string;
  style: string;
  /** Its scene, if the theme has one: kept once, in themeScene.ts's own entry. */
  scene: string;
  /** What it was made from (see librarySignature). */
  from: string;
  html: string;
  at: number;
}

const appVersion = () =>
  document.querySelector<HTMLScriptElement>('script[type=module][src]')?.getAttribute('src') ?? '';
const screenKey = () => `${KEY}${window.innerWidth}x${window.innerHeight}`;

const onScreen = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
};

/** The cards on screen, first to last. They run down the page in order: past the first one
    below the screen there is no need to look (a big library has over a thousand). */
function cardsOnScreen(library: ParentNode): HTMLElement[] {
  const seen: HTMLElement[] = [];
  for (const card of library.querySelectorAll<HTMLElement>('article[data-score-id]')) {
    if (card.getBoundingClientRect().top >= window.innerHeight) break;
    if (onScreen(card)) seen.push(card);
  }
  return seen;
}

/**
 * Covers for the picture, by cover and width: at exactly the size they are shown (so just as
 * sharp), as JPEG, which is the quickest to draw. The first paint waits for them.
 */
const smallCovers = new Map<string, string>();

function coverFor(img: HTMLImageElement): string {
  const box = img.getBoundingClientRect();
  if (!img.complete || !img.naturalWidth || box.width === 0) return img.src;
  // Enough pixels both ways, whichever way the cover is cropped to its frame.
  const dpr = window.devicePixelRatio || 1;
  const scale = Math.min(1, Math.max((box.width * dpr) / img.naturalWidth, (box.height * dpr) / img.naturalHeight));
  const width = Math.ceil(img.naturalWidth * scale);
  const key = `${width}:${img.src}`;
  let small = smallCovers.get(key);
  if (!small) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.ceil(img.naturalHeight * scale);
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return img.src;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // As the browser itself shrinks a cover on its card.
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    small = canvas.toDataURL('image/jpeg', 0.85);
    smallCovers.set(key, small);
    if (smallCovers.size > 60) smallCovers.delete(smallCovers.keys().next().value!);
  }
  return small;
}

/** Canvases (your markings on a cover, the overview) as pictures, made ahead one at a time. */
const canvasPictures = new Map<HTMLCanvasElement, string>();
const pictureOf = (canvas: HTMLCanvasElement) => canvas.toDataURL('image/webp', 0.9);

/**
 * The library as a still picture: what is on screen, and nothing that acts. Built in a
 * document of its own, where copied covers aren't loaded, and cards below the screen are
 * left out rather than copied and thrown away: this runs beside the live library.
 */
function stillLibrary(library: HTMLElement): string {
  const paper = document.implementation.createHTMLDocument('');
  let belowScreen = false;
  const still = (from: Node): Node | null => {
    if (!(from instanceof Element)) return paper.importNode(from, false);
    if (from.matches('dialog, script, [popover], [role=status], [role=alert]')) return null;
    if (from instanceof HTMLCanvasElement) {
      if (from.width === 0 || !onScreen(from)) return null;
      // Your markings on a cover: a copied canvas is empty, so its picture goes in.
      const img = paper.createElement('img');
      img.setAttribute('src', canvasPictures.get(from) ?? pictureOf(from));
      img.className = from.className;
      img.style.cssText = from.style.cssText;
      // Its size on the page: pictures are otherwise held to the width around them.
      img.style.maxWidth = 'none';
      img.style.width = `${from.clientWidth}px`;
      img.style.height = `${from.clientHeight}px`;
      img.alt = '';
      return img;
    }
    const scoreId = from.matches('article[data-score-id]') ? from.getAttribute('data-score-id') : null;
    if (scoreId !== null) {
      belowScreen ||= from.getBoundingClientRect().top >= window.innerHeight;
      if (belowScreen) return null;
    }
    const to = paper.importNode(from, false);
    if (scoreId !== null) {
      to.setAttribute('data-start-score', scoreId);
      to.removeAttribute('data-score-id');
    }
    if (from instanceof HTMLImageElement) {
      if (!onScreen(from)) to.removeAttribute('src');
      else {
        to.setAttribute('src', coverFor(from));
        // Drawn with the first paint, not a moment after it.
        to.setAttribute('decoding', 'sync');
        to.setAttribute('loading', 'eager');
      }
    }
    // A menu shows the choice made, not the one its markup starts with.
    if (from instanceof HTMLOptionElement) to.toggleAttribute('selected', from.selected);
    for (const child of from.childNodes) {
      const copy = still(child);
      if (copy) to.appendChild(copy);
    }
    return to;
  };
  const copy = still(library) as HTMLElement;
  copy.setAttribute('inert', '');
  return copy.outerHTML;
}

/** What the last picture was made from: it is only taken again once some of that changes. */
let savedFor = '';

/** Short text that changes whenever the library would look different. */
export function librarySignature(scores: readonly ScoreRecord[], rest: string): string {
  let hash = 5381;
  const add = (text: string) => {
    for (let i = 0; i < text.length; i++) hash = (hash * 33 + text.charCodeAt(i)) | 0;
  };
  for (const s of scores) add(`${s.id}${s.title}${s.composer}${s.lastOpenedAt}${s.updatedAt}${s.favorite}${s.pageCount}|`);
  add(rest);
  return `${scores.length}:${hash >>> 0}`;
}

/** The above, and what the library itself remembers and the screen it is on. */
function pictureSignature(from: string): string {
  const root = document.documentElement;
  const look = [root.getAttribute('data-theme'), root.getAttribute('style'), root.getAttribute('data-scene'), appVersion(), window.devicePixelRatio];
  const banner = String(document.querySelector('.folio-library [data-install-banner]') !== null);
  return [from, banner, screenKey(), ...SORT_KEYS.map((k) => localStorage.getItem(k)), ...look].join('~');
}

/** Whether the picture kept for this screen is still how the library looks. */
function isKept(signature: string): boolean {
  if (signature === savedFor) return true;
  try {
    const kept = JSON.parse(localStorage.getItem(screenKey()) ?? 'null') as StartPicture | null;
    if (kept?.from !== signature) return false;
    savedFor = signature;
    return true;
  } catch {
    return false;
  }
}

/**
 * Takes the picture a bit at a time while nobody is touching or scrolling: all at once it held
 * the library up for a moment, in the middle of a swipe that passed the top.
 */
export async function saveStartPictureSoon(from: string): Promise<void> {
  const library = document.querySelector('.folio-library[data-start-view]');
  if (!library || libraryScrollTop() > 2 || isKept(pictureSignature(from))) return;
  const step = async () => {
    await new Promise((r) => window.setTimeout(r, 30));
    await whenCalm(600);
  };
  try {
    await whenCalm(600);
    for (const img of [...library.querySelectorAll('img')].filter(onScreen)) {
      coverFor(img);
      await step();
    }
    for (const canvas of [...library.querySelectorAll('canvas')].filter((c) => c.width > 0 && onScreen(c))) {
      canvasPictures.set(canvas, pictureOf(canvas));
      await step();
    }
    if (!document.hidden) saveStartPicture(from);
  } finally {
    canvasPictures.clear();
  }
}

/**
 * Saves how the library looks now, if it looks the way it will at the next start: at the top,
 * nothing searched, filtered or selected, and nothing open over it. `from` is the
 * librarySignature: the same as last time, and the picture is left as it is.
 */
export function saveStartPicture(from: string): void {
  try {
    const signature = pictureSignature(from);
    if (isKept(signature)) return;
    const library = document.querySelector<HTMLElement>('.folio-library[data-start-view]');
    if (!library || libraryScrollTop() > 2) return;
    if (document.documentElement.classList.contains('folio-reading')) return;
    if (document.getElementById('start-picture') || document.querySelector('dialog[open]')) return;
    // Every cover on screen has to be in it (a cover still being read isn't there yet).
    const cards = cardsOnScreen(library);
    if (cards.length === 0) return;
    if (cards.some((card) => !card.querySelector('img')?.src.startsWith('data:'))) return;
    const html = stillLibrary(library);
    if (html.length > MAX_CHARS) return;
    const root = document.documentElement;
    const picture: StartPicture = {
      v: appVersion(),
      dpr: window.devicePixelRatio,
      width: root.clientWidth,
      theme: root.getAttribute('data-theme') ?? '',
      style: root.getAttribute('style') ?? '',
      scene: root.getAttribute('data-scene') ?? '',
      from: signature,
      html,
      at: Date.now(),
    };
    makeRoom();
    localStorage.setItem(screenKey(), JSON.stringify(picture));
    savedFor = signature;
  } catch {
    // No room, or storage is off: the next start shows the library a moment later
    forgetStartPictures();
  }
}

function keptKeys(): string[] {
  return Object.keys(localStorage).filter((k) => k.startsWith(KEY));
}

function makeRoom(): void {
  const age = (k: string) => {
    try {
      return (JSON.parse(localStorage.getItem(k)!) as StartPicture).at;
    } catch {
      return 0;
    }
  };
  const others = keptKeys().filter((k) => k !== screenKey());
  if (others.length < MAX_KEPT) return;
  others.sort((a, b) => age(a) - age(b));
  for (const k of others.slice(0, others.length - MAX_KEPT + 1)) localStorage.removeItem(k);
}

/** After scores are deleted: none of them may show at the next start. */
export function forgetStartPictures(): void {
  savedFor = '';
  try {
    for (const k of keptKeys()) localStorage.removeItem(k);
  } catch {
    // Storage is off: there are none
  }
}

/** The score tapped on the picture before the app was ready, once. */
export function takeEarlyTap(): string | null {
  const w = window as unknown as { __folioTap?: string };
  const id = w.__folioTap ?? null;
  delete w.__folioTap;
  return id;
}

/** The live library is there: taps go to it now, and the picture leaves once it looks the same. */
export function handOverStartPicture(at: 'covers' | 'now'): void {
  const picture = document.getElementById('start-picture');
  if (!picture) return;
  if (at === 'now') {
    picture.remove();
    return;
  }
  picture.style.pointerEvents = 'none';
  const started = performance.now();
  const look = () => {
    if (!picture.isConnected) return;
    const waited = performance.now() - started;
    const library = document.querySelector('.folio-library:not([inert])');
    const covers = library ? cardsOnScreen(library).map((card) => card.querySelector('img')) : [];
    const drawn = covers.length > 0 && covers.every((img) => img?.complete && img.naturalWidth > 0);
    if (drawn || waited > MAX_WAIT) {
      // Decoded first, so the cover underneath is there in the frame the picture goes.
      const ready = Promise.all(covers.map((img) => img?.decode().catch(() => undefined)));
      const leave = () => picture.remove();
      void Promise.race([ready, new Promise((r) => window.setTimeout(r, 200))]).then(leave);
      return;
    }
    requestAnimationFrame(look);
  };
  look();
}

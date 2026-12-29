import { getScorePdf, savedPageKeys } from '../storage/db';
import { whenCalm } from '../services/calm';
import { clampFlipStep, type LayoutConfig, type ScoreRecord } from '../types/score';
import { stepForward, visibleSpread } from '../wasm/engine';
import { computeFitCssWidth, PdfRenderEngine, type PageRoom } from './pdfRenderer';

interface PoolEntry {
  scoreId: string;
  engine: PdfRenderEngine;
  pdfBytes: Uint8Array | null;
  bytesPromise: Promise<Uint8Array | null> | null;
  lastUsed: number;
}

const MAX_WARM_ENGINES = 4;
const pool = new Map<string, PoolEntry>();
let pinnedScoreId: string | null = null;

function evictIfNeeded(): void {
  if (pool.size <= MAX_WARM_ENGINES) return;
  const victims = [...pool.values()]
    .filter((e) => e.scoreId !== pinnedScoreId)
    .sort((a, b) => a.lastUsed - b.lastUsed);
  for (const v of victims) {
    if (pool.size <= MAX_WARM_ENGINES) break;
    v.engine.destroy();
    pool.delete(v.scoreId);
  }
}

/**
 * The score prepareOpeningPages is drawing right now. A score about to open (a press, a
 * hover, a tap) takes its engine over with the pages already drawn or half drawn, rather
 * than starting them again.
 */
let beingSaved: { scoreId: string; engine: PdfRenderEngine; bytes: Uint8Array; handOver(): void } | null = null;

/** Stops a background save's engine; nothing can take it over any more. */
function stopSaving(engine: PdfRenderEngine | null): void {
  if (beingSaved?.engine === engine) beingSaved = null;
  engine?.destroy();
}

function getOrCreateEntry(scoreId: string): PoolEntry {
  let entry = pool.get(scoreId);
  if (!entry) {
    const saving = beingSaved?.scoreId === scoreId ? beingSaved : null;
    if (saving) {
      beingSaved = null;
      saving.handOver();
    }
    entry = {
      scoreId,
      engine: saving?.engine ?? new PdfRenderEngine(scoreId),
      pdfBytes: saving?.bytes ?? null,
      bytesPromise: null,
      lastUsed: performance.now(),
    };
    pool.set(scoreId, entry);
    evictIfNeeded();
  } else {
    entry.lastUsed = performance.now();
  }
  return entry;
}

/**
 * Synchronously returns a pooled (warm) PdfRenderEngine for this score so ReaderView
 * can mount and paint cached GPU bitmaps on Frame 1 with 0ms wait.
 */
export function acquireScoreEngine(scoreId: string): PdfRenderEngine {
  pinnedScoreId = scoreId;
  return getOrCreateEntry(scoreId).engine;
}

export function releasePinnedScore(scoreId: string): void {
  if (pinnedScoreId === scoreId) {
    pinnedScoreId = null;
  }
  pool.get(scoreId)?.engine.rest();
}

/**
 * Hands PDF bytes for a score that isn't in the library (an IMSLP preview) straight to
 * the pool, so ReaderView opens it without looking it up in IndexedDB.
 */
export function seedScoreBytes(scoreId: string, bytes: Uint8Array): void {
  getOrCreateEntry(scoreId).pdfBytes = bytes;
}

export function getCachedPdfBytes(scoreId: string): Uint8Array | null {
  return pool.get(scoreId)?.pdfBytes ?? null;
}

/** Lets waiting taps and frames go first. Unlike a timer it is never held back. */
const nextTask = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });

/**
 * Loads PDF bytes (from RAM pool or IndexedDB) and parses the PDF in PDF.js once.
 * Subsequent opens of the same score resolve immediately from RAM.
 */
export async function ensureScoreLoaded(scoreId: string): Promise<{
  engine: PdfRenderEngine;
  pdfBytes: Uint8Array;
}> {
  const entry = getOrCreateEntry(scoreId);
  let bytes = entry.pdfBytes;
  if (!bytes) {
    if (!entry.bytesPromise) {
      entry.bytesPromise = getScorePdf(scoreId)
        .then(async (loaded) => {
          if (loaded) entry.pdfBytes = loaded;
          // Unpacking a large file and then copying it for the workers: a frame gets in between.
          await nextTask();
          return loaded;
        })
        .finally(() => {
          entry.bytesPromise = null;
        });
    }
    bytes = await entry.bytesPromise;
    if (!bytes) {
      throw new Error('PDF file not found in local library');
    }
  }
  await entry.engine.ensureLoaded(bytes);
  return { engine: entry.engine, pdfBytes: bytes };
}

let stage: { width: number; height: number; screen: string } | null = null;

/** The room the reader has for pages on this screen, before it is there to be measured. */
export function readerStage(): { width: number; height: number } {
  const screen = `${window.innerWidth}x${window.innerHeight}`;
  if (stage?.screen !== screen) {
    // The status bar of an installed iPad app ("24px", or "calc(24px + 26px)").
    const top =
      typeof getComputedStyle === 'function'
        ? getComputedStyle(document.documentElement).getPropertyValue('--safe-top')
        : '';
    const safeTop = (top.match(/[\d.]+(?=px)/g) ?? []).reduce((sum, px) => sum + Number(px), 0);
    stage = {
      screen,
      width: Math.max(320, window.innerWidth || 1024),
      height: Math.max(320, Math.floor((window.innerHeight || 768) - 52 - safeTop)),
    };
  }
  return stage;
}

/** Space kept free of pages, at the top of the stage and at both its sides. */
export interface ClearEdge {
  top: number;
  side: number;
}
const NO_CLEAR_EDGE: ClearEdge = { top: 0, side: 0 };

/**
 * The space each page gets on the reader's stage. The reader lays its pages out by this, and
 * pages drawn before it opens are drawn by it, so they are the right size to the pixel.
 */
export function pageRoom(
  stageSize: { width: number; height: number },
  pagesOnScreen: number,
  orientation: LayoutConfig['orientation'],
  fullScreen: boolean,
  clear: ClearEdge = NO_CLEAR_EDGE,
): PageRoom {
  const count = Math.max(1, pagesOnScreen);
  const padX = fullScreen ? Math.max(8, clear.side) : count > 1 ? 16 : 24;
  const padY = fullScreen ? (clear.top > 0 ? clear.top + 8 : 12) : 132;
  const width = Math.max(240, stageSize.width - padX * 2);
  const height = Math.max(240, stageSize.height - padY);
  return {
    width: orientation === 'horizontal' ? Math.floor(width / count) : width,
    maxHeight: orientation === 'vertical' ? Math.floor(height / count) : height,
  };
}

/** The corner the button that ends full screen takes, with a little space around it. */
const EXIT_CORNER = 36;

/**
 * What the pages leave free in full screen, so the button that ends it never covers a note:
 * the top of the stage or its sides, whichever keeps the pages larger. Often that costs
 * nothing, as there is room left over anyway. `aspect` is the shape of one page.
 */
export function clearOfExit(
  stageSize: { width: number; height: number },
  pagesOnScreen: number,
  orientation: LayoutConfig['orientation'],
  aspect: number,
): ClearEdge {
  const pageWidth = (clear: ClearEdge) => {
    const room = pageRoom(stageSize, pagesOnScreen, orientation, true, clear);
    return computeFitCssWidth(room.width, room.maxHeight, aspect);
  };
  const side = { top: 0, side: EXIT_CORNER };
  const top = { top: EXIT_CORNER, side: 0 };
  return pageWidth(side) >= pageWidth(top) ? side : top;
}

/** The recording's player: its width beside the pages, and about its height above them. */
export const RECORDING_SIDE = 372;
export const RECORDING_SIDE_SMALL = 214;
const RECORDING_TOP = 212;
const RECORDING_TOP_NARROW = 312;

export interface RecordingPlace {
  /** Beside the pages, or above them. */
  dock: 'side' | 'top';
  /** The small player, with its tools stacked. Never where it would gain the pages nothing. */
  compact: boolean;
}

/**
 * Where the recording's player goes: beside the pages or above them, whichever keeps the pages
 * larger. `screen` is what the pages and the player share. The player can't be lower than 200
 * points, so above the pages of a wide screen a small one leaves them no more room.
 */
export function recordingPlace(
  screen: { width: number; height: number },
  pagesOnScreen: number,
  orientation: LayoutConfig['orientation'],
  fullScreen: boolean,
  aspect: number,
  small: boolean,
): RecordingPlace {
  const pageWidth = (width: number, height: number) => {
    // Not through pageRoom: its smallest sizes would hide that a small screen has no room.
    const count = Math.max(1, pagesOnScreen);
    const margins = fullScreen ? 16 : count > 1 ? 32 : 48;
    const w = (width - margins) / (orientation === 'horizontal' ? count : 1);
    const h = (height - (fullScreen ? 12 : 132)) / (orientation === 'vertical' ? count : 1);
    return Math.min(w, h * aspect);
  };
  const narrow = screen.width < 640;
  const side = pageWidth(screen.width - (small ? RECORDING_SIDE_SMALL : RECORDING_SIDE), screen.height);
  const top = pageWidth(screen.width, screen.height - (narrow && !small ? RECORDING_TOP_NARROW : RECORDING_TOP));
  const dock = side >= top ? 'side' : 'top';
  return { dock, compact: small && (dock === 'side' || narrow) };
}

/**
 * The pages a score opens on: the spread at its cursor, then the spread after it, so
 * the first page turn after opening is ready too.
 */
export function landingPagesFor(pageCount: number, layout: LayoutConfig, cursor: number): number[] {
  const safeLayout = { ...layout, flipStep: clampFlipStep(layout.pagesPerView, layout.flipStep) };
  const shown = visibleSpread(pageCount, safeLayout, cursor);
  const next = visibleSpread(pageCount, safeLayout, stepForward(pageCount, safeLayout, shown.cursor));
  return [...new Set([...shown.slots, ...next.slots].map((s) => s.pageNumber))];
}

/**
 * Pre-warms a score's EXACT landing pages (based on `score.lastCursor` and `score.layout`):
 * 1. Hydrates the last-viewed spread from IndexedDB disk cache into GPU ImageBitmaps (~3-8ms).
 * 2. Loads PDF.js and rasterizes any uncached landing pages so clicking opens instantaneously.
 */
export function warmScore(score: ScoreRecord, renderIfUncached = true): void {
  const entry = getOrCreateEntry(score.id);
  const safeLayout = {
    ...score.layout,
    flipStep: clampFlipStep(score.layout.pagesPerView, score.layout.flipStep),
  };
  const spread = visibleSpread(score.pageCount, safeLayout, score.lastCursor);
  const landingPages = [...new Set(spread.slots.map((s) => s.pageNumber))];
  const room = pageRoom(readerStage(), landingPages.length, score.layout.orientation, false);

  // Read by as many drawing workers as pages will be on screen, so they draw side by side.
  entry.engine.setParallelPages(landingPages.length);
  // Step 1: Instant disk-cache hydration (~3-8ms, zero PDF.js parsing needed)
  entry.engine.hydratePagesFromDisk(landingPages).catch(() => undefined);
  entry.engine.setLandingPages(landingPagesFor(score.pageCount, score.layout, score.lastCursor));

  // Step 2: Background PDF.js load + landing spread render (if not already cached)
  if (renderIfUncached) {
    ensureScoreLoaded(score.id)
      .then(({ engine }) =>
        Promise.all(
          landingPages.map((p) => engine.renderPage(p, room).catch(() => undefined)),
        ),
      )
      .catch(() => undefined);
  }
}

export function evictScoreEngine(scoreId: string): void {
  const entry = pool.get(scoreId);
  if (entry) {
    entry.engine.destroy();
    pool.delete(scoreId);
  }
  if (pinnedScoreId === scoreId) {
    pinnedScoreId = null;
  }
}

const preparedThisVisit = new Set<string>();

/** A moment for the library to settle first: short for a card on screen (a search result). */
function idlePause(short: boolean): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(
      () => {
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(() => resolve(), { timeout: short ? 300 : 2000 });
        } else {
          resolve();
        }
      },
      short ? 50 : 400,
    );
  });
}

/** Pages a background save draws at once: the reader keeps the other drawing workers. */
const SAVE_PAGES_AT_ONCE = 2;

export interface OpeningPagesSaver {
  /**
   * The order may have changed (the library scrolled, a search, scores came or went): look
   * again. A score being drawn whose card has gone from the screen is dropped for now.
   */
  refresh(): void;
  /** A score is opening, or the library is gone: stop, mid-page if need be. */
  stop(): void;
}

/**
 * Draws and saves the opening pages of scores that have none saved: ones that came by
 * sync or from a library backup, or whose saved pages are from an older version. Done
 * once per score, one score at a time while the app sits idle on the library, so the
 * first open of each is as instant as every later one.
 *
 * `order` gives the scores most likely to be opened next, first; it is asked again after
 * each score. `near` gives the scores whose cards are on screen or just below: the score
 * being drawn is dropped when its card goes (a search that doesn't find it, a scroll away),
 * so the cards that came instead start at once.
 */
export function prepareOpeningPages(
  order: () => ScoreRecord[],
  near: () => ReadonlySet<string>,
): OpeningPagesSaver {
  let stopped = false;
  let running = false;
  /** The score being drawn: dropped (its card went) or handed over (it is opening). */
  let current: { scoreId: string; engine: PdfRenderEngine | null; dropped: boolean; handedOver: boolean } | null = null;

  const isUnchecked = (s: ScoreRecord) =>
    !preparedThisVisit.has(s.id) && !pool.has(s.id) && s.pageCount >= 1;

  const nextScore = async (): Promise<{ score: ScoreRecord; pages: number[] } | null> => {
    const unchecked = order().filter(isUnchecked);
    if (unchecked.length === 0) return null;
    const saved = await savedPageKeys();
    if (stopped) return null;
    for (const score of unchecked) {
      if (!isUnchecked(score)) continue;
      preparedThisVisit.add(score.id);
      const pages = landingPagesFor(score.pageCount, score.layout, score.lastCursor);
      if (!pages.every((p) => saved.has(`${score.id}:${p}`))) return { score, pages };
    }
    return null;
  };

  /** Whether a score on screen or just below still needs its opening pages saved. */
  const nearScoreUnsaved = async (nearIds: ReadonlySet<string>): Promise<boolean> => {
    const unchecked = order().filter((s) => nearIds.has(s.id) && isUnchecked(s));
    if (unchecked.length === 0) return false;
    const saved = await savedPageKeys();
    return unchecked.some((s) =>
      landingPagesFor(s.pageCount, s.layout, s.lastCursor).some((p) => !saved.has(`${s.id}:${p}`)),
    );
  };

  const run = async () => {
    running = true;
    try {
      while (!stopped && !document.hidden) {
        const next = await nextScore();
        if (!next) return;
        const { score, pages } = next;
        const job: NonNullable<typeof current> = { scoreId: score.id, engine: null, dropped: false, handedOver: false };
        current = job;
        const goOn = () => !stopped && !job.dropped && !job.handedOver;
        try {
          await idlePause(near().has(score.id));
          // Reading a big PDF and drawing it takes from the device what a smooth swipe needs.
          await whenCalm();
          if (!goOn() || document.hidden) continue;
          const bytes = await getScorePdf(score.id).catch(() => null);
          if (!bytes || !goOn() || pool.has(score.id)) continue;
          const safeLayout = {
            ...score.layout,
            flipStep: clampFlipStep(score.layout.pagesPerView, score.layout.flipStep),
          };
          const shown = visibleSpread(score.pageCount, safeLayout, score.lastCursor).slots.map((s) => s.pageNumber);
          const room = pageRoom(readerStage(), new Set(shown).size, score.layout.orientation, false);
          const engine = new PdfRenderEngine(score.id);
          // Waits behind every page the reader wants, in the shared drawing workers.
          engine.background = true;
          job.engine = engine;
          beingSaved = {
            scoreId: score.id,
            engine,
            bytes,
            handOver: () => {
              job.handedOver = true;
              engine.takeOverForReader(shown, room);
            },
          };
          await engine.ensureLoaded(bytes);
          // Opening already: the reader decides its pages now.
          if (!goOn()) continue;
          engine.setLandingPages(pages);
          const left = [...pages];
          await Promise.all(
            Array.from({ length: Math.min(SAVE_PAGES_AT_ONCE, left.length) }, async () => {
              for (let p = left.shift(); p !== undefined && goOn(); p = left.shift()) {
                await whenCalm();
                if (!goOn()) return;
                await engine.renderPage(p, room, 'prefetch');
              }
            }),
          );
          await whenCalm();
          if (goOn()) await engine.saveLandingPages();
        } catch {
          // Left for the reader to draw when the score is opened, or for later
        } finally {
          if (job.engine && beingSaved?.engine === job.engine) beingSaved = null;
          current = null;
          // Handed over: the reader's engine now, and it saves its own opening pages.
          if (!job.handedOver) {
            stopSaving(job.engine);
            // Not done: tried again when its card is back, the app is back, or next time round.
            if (stopped || job.dropped || document.hidden) preparedThisVisit.delete(score.id);
          }
        }
      }
    } finally {
      running = false;
    }
  };

  void run();
  return {
    refresh: () => {
      if (stopped) return;
      if (!running) {
        void run();
        return;
      }
      const job = current;
      if (!job || job.handedOver) return;
      const nearIds = near();
      if (nearIds.has(job.scoreId)) return;
      // Its card has gone: dropped if a card now on screen has no opening pages saved.
      void nearScoreUnsaved(nearIds).then((waiting) => {
        if (!waiting || current !== job || job.handedOver || stopped) return;
        job.dropped = true;
        stopSaving(job.engine);
      });
    },
    stop: () => {
      stopped = true;
      // A score is opening: stop this page mid-draw so it has the drawing workers to itself.
      if (current && !current.handedOver) stopSaving(current.engine);
    },
  };
}

import { getScorePdf } from '../storage/db';
import { clampFlipStep, type ScoreRecord } from '../types/score';
import { visibleSpread } from '../wasm/engine';
import { computeFitCssWidth, PdfRenderEngine } from './pdfRenderer';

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

function getOrCreateEntry(scoreId: string): PoolEntry {
  let entry = pool.get(scoreId);
  if (!entry) {
    entry = {
      scoreId,
      engine: new PdfRenderEngine(scoreId),
      pdfBytes: null,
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
        .then((loaded) => {
          if (loaded) entry.pdfBytes = loaded;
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

/**
 * Estimates the exact page fitted CSS width for the current viewport so pre-warmed
 * pages hit the exact same cache key when ReaderView opens.
 */
function estimateStageFitWidth(score: ScoreRecord, visibleCount: number): number {
  const vw = Math.max(320, window.innerWidth || 1024);
  const vh = Math.max(320, (window.innerHeight || 768) - 52);
  const availW = Math.max(240, vw - 48);
  const availH = Math.max(240, vh - 132);
  const gapPx = 14;
  const count = Math.max(1, visibleCount);
  const targetW =
    score.layout.orientation === 'horizontal'
      ? Math.floor((availW - gapPx * (count - 1)) / count)
      : availW;
  const maxH =
    score.layout.orientation === 'vertical'
      ? Math.floor((availH - gapPx * (count - 1)) / count)
      : availH;
  return computeFitCssWidth(targetW, maxH, 612 / 792);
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
  const fitW = estimateStageFitWidth(score, landingPages.length);

  // Step 1: Instant disk-cache hydration (~3-8ms, zero PDF.js parsing needed)
  entry.engine.hydratePagesFromDisk(landingPages).catch(() => undefined);

  // Step 2: Background PDF.js load + landing spread render (if not already cached)
  if (renderIfUncached) {
    ensureScoreLoaded(score.id)
      .then(({ engine }) =>
        Promise.all(
          landingPages.map((p) => engine.renderPage(p, fitW).catch(() => undefined)),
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

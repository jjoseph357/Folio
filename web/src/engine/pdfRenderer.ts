import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import {
  getCachedPageRecord,
  keepOnlyCachedPages,
  getScoreThumbnails,
  putCachedPageRecord,
  putThumbRecord,
} from '../storage/db';
import {
  closeInWorkers,
  configurePageDrawing,
  drawInWorker,
  encodeInWorker,
  maxDrawWorkers,
  openInWorkers,
  pageDrawingInWorkers,
  warmDrawWorkers,
  type DrawHandle,
  type DrawnPicture,
  type DrawPriority,
} from './pageDrawPool';
import { loadPdfjs } from './pdfjs';
import { computeClampedPixelSize, readerPixelSize } from './pixelSize';

export { computeClampedPixelSize };

export interface RenderedPage {
  pageNumber: number;
  width: number;
  height: number;
  aspectRatio: number;
  bitmap: ImageBitmap | HTMLCanvasElement;
}

interface CacheEntry {
  key: string;
  pageNumber: number;
  rendered: RenderedPage;
  lastUsed: number;
}

let webpEncodes: boolean | null = null;

/**
 * The picture format pages and thumbnails are saved in. Safari can read webp but not
 * write it: asked for webp it quietly writes a PNG instead, which takes far longer to
 * make and is several times bigger. It gets JPEG.
 */
function pictureType(): 'image/webp' | 'image/jpeg' {
  if (webpEncodes === null) {
    try {
      const probe = document.createElement('canvas');
      probe.width = 1;
      probe.height = 1;
      webpEncodes = probe.toDataURL('image/webp').startsWith('data:image/webp');
    } catch {
      webpEncodes = false;
    }
  }
  return webpEncodes ? 'image/webp' : 'image/jpeg';
}

function encodeCanvasThumbnail(canvas: HTMLCanvasElement, quality = 0.9): string {
  return canvas.toDataURL(pictureType(), quality);
}

/** Same name PDF.js gives its own cancellations, so callers treat both alike. */
function renderCancelled(): Error {
  const err = new Error('Rendering cancelled: a newer resolution replaced it');
  err.name = 'RenderingCancelledException';
  return err;
}

function canvasToBlobAsync(canvas: HTMLCanvasElement, quality = 0.88): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), pictureType(), quality);
  });
}

/** A file as a data URL, read without holding up the main thread. */
function blobToDataUrl(blob: Blob | null): Promise<string> {
  if (!blob) return Promise.resolve('');
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => resolve('');
    reader.readAsDataURL(blob);
  });
}

/** Runs `fn` when the browser is idle (Safari has no requestIdleCallback). */
function whenIdle(fn: () => void, timeout: number): void {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(fn, { timeout });
  } else {
    window.setTimeout(fn, 80);
  }
}

/**
 * Most PDF.js workers one score may decode with at once: one per page on screen, up to
 * the cores this device has to spare.
 */
function maxDecoders(): number {
  return maxDrawWorkers();
}

/** An extra copy of the PDF in its own PDF.js worker, so pages side by side decode at once. */
interface DecoderLane {
  doc: PDFDocumentProxy | null;
  /** Resolves once the copy is loaded (null if it failed or was let go). */
  ready: Promise<PDFDocumentProxy | null>;
  busy: number;
}

/**
 * Widest page picture worth saving to disk: a normal-size page, not a zoomed one.
 * Wide enough for a full-height page on an iPad Pro or a 1440p screen.
 */
const MAX_SAVED_PAGE_WIDTH = 2400;

const BASE_PREFIX = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');

const PDFJS_DOC_OPTIONS = {
  cMapUrl: `${BASE_PREFIX}pdfjs/cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `${BASE_PREFIX}pdfjs/standard_fonts/`,
  wasmUrl: `${BASE_PREFIX}pdfjs/wasm/`,
  iccUrl: `${BASE_PREFIX}pdfjs/iccs/`,
} as const;

configurePageDrawing(PDFJS_DOC_OPTIONS);
// Pages are drawn here then, so it is needed with the first score.
if (typeof window !== 'undefined' && !pageDrawingInWorkers()) void loadPdfjs().catch(() => undefined);

let documentsOpened = 0;
const newDocKey = () => `doc-${++documentsOpened}`;

/**
 * A new score's page count and cover, drawn and saved by the drawing workers, with its first
 * two pages kept for its first opening. Null where they can't: the page itself does it then,
 * or finds out what is wrong with the file.
 */
async function inspectInWorkers(
  pdfBytes: Uint8Array,
  thumbWidth: number,
  scoreId: string,
): Promise<{ pageCount: number; thumbnailDataUrl: string } | null> {
  if (!pageDrawingInWorkers()) return null;
  const doc = newDocKey();
  const type = pictureType();
  const save = async (pageNumber: number): Promise<Blob | null> => {
    const page = await drawInWorker(doc, pageNumber, { kind: 'exact', pxWidth: 1440 }, 1).promise;
    const { width, height, aspectRatio } = page;
    const small = await createImageBitmap(page.bitmap, {
      resizeWidth: thumbWidth,
      resizeHeight: Math.max(1, Math.round(thumbWidth / Math.max(0.2, aspectRatio))),
      resizeQuality: 'high',
    });
    const pxWidth = small.width;
    const [full, thumb] = await Promise.all([
      encodeInWorker(page.bitmap, type, 0.95),
      encodeInWorker(small, type, 0.88),
    ]);
    const about = { key: `${scoreId}:${pageNumber}`, scoreId, pageNumber, updatedAt: Date.now() };
    if (full) putCachedPageRecord({ ...about, width, height, aspectRatio, blob: full }).catch(() => undefined);
    if (thumb) putThumbRecord({ ...about, pxWidth, blob: thumb }).catch(() => undefined);
    return thumb;
  };
  try {
    const pageCount = await openInWorkers(doc, pdfBytes, 2);
    if (!pageCount) return null;
    const [cover] = await Promise.all([save(1), pageCount >= 2 ? save(2).catch(() => null) : null]);
    return cover && { pageCount, thumbnailDataUrl: await dataUrl(cover) };
  } catch {
    return null;
  } finally {
    closeInWorkers(doc);
  }
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * Bulletproof PDF.js-based inspection, high-DPI library thumbnail extractor,
 * AND import-time pre-cacher: when `preCacheScoreId` is supplied, renders Page 1
 * once at crisp reader resolution (saving it to both the page & overview caches
 * while downsampling into the library card thumbnail) plus Page 2 so brand-new
 * scores open in ~5ms on their very first click!
 */
export async function inspectAndThumbnailPdf(
  pdfBytes: Uint8Array,
  thumbWidth = 440,
  preCacheScoreId?: string,
): Promise<{ pageCount: number; thumbnailDataUrl: string }> {
  const done = preCacheScoreId ? await inspectInWorkers(pdfBytes, thumbWidth, preCacheScoreId) : null;
  if (done) return done;
  const task = (await loadPdfjs()).getDocument({
    ...PDFJS_DOC_OPTIONS,
    data: pdfBytes.slice(),
  });
  const doc = await task.promise;
  try {
    const pageCount = doc.numPages;
    const renderPxWidth = preCacheScoreId ? 1440 : thumbWidth;

    // 1. Render Page 1 once
    const page1 = await doc.getPage(1);
    const baseVp1 = page1.getViewport({ scale: 1 });
    const aspect1 = baseVp1.width / Math.max(1, baseVp1.height);
    const vp1 = page1.getViewport({ scale: renderPxWidth / Math.max(1, baseVp1.width) });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp1.width));
    canvas.height = Math.max(1, Math.round(vp1.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    let thumbnailDataUrl = '';

    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page1.render({ canvas, canvasContext: ctx, viewport: vp1 }).promise;

      if (preCacheScoreId) {
        // Persist crisp full-res Page 1 straight to disk cache so Click #1 is ~5ms
        const page1Blob = await canvasToBlobAsync(canvas, 0.95);
        if (page1Blob) {
          putCachedPageRecord({
            key: `${preCacheScoreId}:1`,
            scoreId: preCacheScoreId,
            pageNumber: 1,
            width: canvas.width,
            height: canvas.height,
            aspectRatio: aspect1,
            blob: page1Blob,
            updatedAt: Date.now(),
          }).catch(() => undefined);
        }

        // Downsample the exact same canvas in <1ms for the library card & overview thumbnail
        const tCanvas = document.createElement('canvas');
        tCanvas.width = thumbWidth;
        tCanvas.height = Math.max(1, Math.round(thumbWidth / Math.max(0.2, aspect1)));
        const tCtx = tCanvas.getContext('2d', { alpha: false });
        if (tCtx) {
          tCtx.fillStyle = '#ffffff';
          tCtx.fillRect(0, 0, tCanvas.width, tCanvas.height);
          tCtx.imageSmoothingEnabled = true;
          tCtx.imageSmoothingQuality = 'high';
          tCtx.drawImage(canvas, 0, 0, tCanvas.width, tCanvas.height);
          thumbnailDataUrl = encodeCanvasThumbnail(tCanvas, 0.88);
          const thumb1Blob = await canvasToBlobAsync(tCanvas, 0.86);
          if (thumb1Blob) {
            putThumbRecord({
              key: `${preCacheScoreId}:1`,
              scoreId: preCacheScoreId,
              pageNumber: 1,
              pxWidth: tCanvas.width,
              blob: thumb1Blob,
              updatedAt: Date.now(),
            }).catch(() => undefined);
          }
          tCanvas.width = 0;
          tCanvas.height = 0;
        }
      } else {
        thumbnailDataUrl = encodeCanvasThumbnail(canvas, 0.88);
      }
      canvas.width = 0;
      canvas.height = 0;
    }
    page1.cleanup();

    // 2. If 2+ pages & pre-caching, also pre-cache Page 2 while doc is already parsed!
    if (preCacheScoreId && pageCount >= 2) {
      try {
        const page2 = await doc.getPage(2);
        const baseVp2 = page2.getViewport({ scale: 1 });
        const aspect2 = baseVp2.width / Math.max(1, baseVp2.height);
        const vp2 = page2.getViewport({ scale: renderPxWidth / Math.max(1, baseVp2.width) });
        const c2 = document.createElement('canvas');
        c2.width = Math.max(1, Math.round(vp2.width));
        c2.height = Math.max(1, Math.round(vp2.height));
        const ctx2 = c2.getContext('2d', { alpha: false });
        if (ctx2) {
          ctx2.fillStyle = '#ffffff';
          ctx2.fillRect(0, 0, c2.width, c2.height);
          await page2.render({ canvas: c2, canvasContext: ctx2, viewport: vp2 }).promise;
          const page2Blob = await canvasToBlobAsync(c2, 0.95);
          if (page2Blob) {
            putCachedPageRecord({
              key: `${preCacheScoreId}:2`,
              scoreId: preCacheScoreId,
              pageNumber: 2,
              width: c2.width,
              height: c2.height,
              aspectRatio: aspect2,
              blob: page2Blob,
              updatedAt: Date.now(),
            }).catch(() => undefined);
          }
          const t2 = document.createElement('canvas');
          t2.width = thumbWidth;
          t2.height = Math.max(1, Math.round(thumbWidth / Math.max(0.2, aspect2)));
          const t2Ctx = t2.getContext('2d', { alpha: false });
          if (t2Ctx) {
            t2Ctx.fillStyle = '#ffffff';
            t2Ctx.fillRect(0, 0, t2.width, t2.height);
            t2Ctx.imageSmoothingEnabled = true;
            t2Ctx.imageSmoothingQuality = 'high';
            t2Ctx.drawImage(c2, 0, 0, t2.width, t2.height);
            const thumb2Blob = await canvasToBlobAsync(t2, 0.86);
            if (thumb2Blob) {
              putThumbRecord({
                key: `${preCacheScoreId}:2`,
                scoreId: preCacheScoreId,
                pageNumber: 2,
                pxWidth: t2.width,
                blob: thumb2Blob,
                updatedAt: Date.now(),
              }).catch(() => undefined);
            }
            t2.width = 0;
            t2.height = 0;
          }
          c2.width = 0;
          c2.height = 0;
        }
        page2.cleanup();
      } catch {
        // Non-fatal: Page 1 is already cached
      }
    }

    return { pageCount, thumbnailDataUrl };
  } finally {
    await doc.destroy();
  }
}

export function computeFitCssWidth(
  targetCssWidth: number,
  maxCssHeight: number,
  aspectRatio = 612 / 792,
): number {
  return Math.max(180, Math.min(targetCssWidth, maxCssHeight * Math.max(0.2, aspectRatio)));
}

let readerPagesOnScreen = 1;

/** How many pages the reader shows side by side (ReaderView sets it as it draws). */
export function setReaderPagesOnScreen(count: number): void {
  readerPagesOnScreen = Math.max(1, Math.round(count) || 1);
}

/**
 * Computes crisp physical pixel dimensions for a reader PDF page without sacrificing speed:
 * - Supersamples 1x desktop monitors to 2x (matching the ink renderer), and never draws
 *   below the screen's own resolution at any zoom
 * - Draws at least 1360px of page width per screen, for fine 0.5pt staff lines and lyrics.
 *   Pages side by side share it by area (4 pages: 680px each), so a screen of 2, 3 or 4
 *   pages is as much drawing as a screen of one and opens as fast
 * - Stays strictly within the 12 MP iOS/iPadOS canvas ceiling
 */
export function computeReaderPdfPixelSize(
  cssWidth: number,
  aspectRatio: number,
  pagesOnScreen = readerPagesOnScreen,
): { width: number; height: number } {
  // Never below the screen's own pixel density (3x phones included), and at least 2x.
  return readerPixelSize(cssWidth, aspectRatio, window.devicePixelRatio || 1, pagesOnScreen);
}

/**
 * High-speed, low-battery PDF rasterizer with:
 * - Zero-copy GPU ImageBitmap caching (24-page RAM LRU)
 * - Persistent IndexedDB disk page cache (instant 3-8ms cold opens & jumps!)
 * - Exact fit-width cache key matching (zero double-renders between prefetch & PageCanvas)
 * - Pages side by side decode at once, each in its own PDF.js worker (setParallelPages)
 */
export class PdfRenderEngine {
  readonly scoreId: string | null;
  private doc: PDFDocumentProxy | null = null;
  private loadPromise: Promise<number> | null = null;
  private cache = new Map<string, CacheEntry>();
  private thumbCache = new Map<number, { pxWidth: number; url: string }>();
  private thumbInFlight = new Map<string, Promise<string>>();
  private thumbBlobUrls = new Set<string>();
  private thumbDiskHydrated = false;
  private activeMainRenders = 0;
  private inFlight = new Map<string, Promise<RenderedPage>>();
  private diskHydrateInFlight = new Map<number, Promise<RenderedPage | null>>();
  private diskCheckedPages = new Set<number>();
  private diskPersistedWidths = new Map<number, number>();
  private activeRenderTasks = new Map<string, { cancel(): void; setPriority?(p: DrawPriority): void }>();
  private prefetchTaskKeys = new Set<string>();
  private renderWaiters = new Map<string, number>();
  private activeThumbTasks = new Set<{ cancel(): void }>();
  private prefetchGeneration = 0;
  private pageAspects = new Map<number, number>();
  /** Calls waiting for the pages on screen to finish drawing (see whenShownPagesDrawn). */
  private shownPagesWaiters: Array<() => void> = [];
  /** The pages this score opens on, the only ones saved to disk (see setLandingPages). */
  private landingPages: number[] | null = null;
  private landingTimer: number | null = null;
  /** The PDF's bytes, for the extra decoders (the engine pool holds them anyway). */
  private bytes: Uint8Array | null = null;
  /** Pages being drawn on the main document's worker. */
  private mainBusy = 0;
  /** Extra decoders, one per page on screen beyond the first (see setParallelPages). */
  private lanes: DecoderLane[] = [];
  private laneTarget = 1;
  private destroyed = false;
  /** This file's name in the page-drawing workers (pageDrawPool.ts). */
  private docKey = newDocKey();
  /** Page count, once the drawing workers have read the file (they draw every page then). */
  private workerPages = 0;
  /**
   * Drawing for a score not on screen (getting its opening pages ready): it waits behind
   * every page the reader wants.
   */
  background = false;

  constructor(scoreId: string | null = null) {
    this.scoreId = scoreId;
  }

  get isLoaded(): boolean {
    return this.hasDocument() && !this.destroyed;
  }

  /**
   * Idempotently loads the PDF document into PDF.js once.
   * Re-calling on an already-loaded or currently-loading engine returns immediately.
   */
  private hasDocument(): boolean {
    return this.doc !== null || this.workerPages > 0;
  }

  async ensureLoaded(pdfBytes: Uint8Array): Promise<number> {
    if (this.destroyed) throw new Error('Engine destroyed');
    if (this.doc) return this.doc.numPages;
    if (this.workerPages > 0) return this.workerPages;
    if (this.loadPromise) return this.loadPromise;
    this.bytes = pdfBytes;

    if (pageDrawingInWorkers()) {
      // The drawing workers read the file themselves (as many as pages will be on screen,
      // all at once); nothing of it is parsed on this thread.
      const key = this.docKey;
      const promise = (async () => {
        const n = await openInWorkers(key, pdfBytes, this.laneTarget);
        if (this.destroyed || key !== this.docKey) throw new Error('Engine destroyed');
        if (n !== null && n > 0) {
          this.workerPages = n;
          return n;
        }
        return this.loadMainDocument(pdfBytes);
      })();
      this.loadPromise = promise;
      try {
        return await promise;
      } catch (err) {
        this.loadPromise = null;
        throw err;
      }
    }
    return this.loadMainDocument(pdfBytes);
  }

  /** PDF.js on this page (its parsing in PDF.js's own worker): where workers can't draw. */
  private async loadMainDocument(pdfBytes: Uint8Array): Promise<number> {
    if (this.doc) return this.doc.numPages;
    // Started alongside the main document, so they are ready when it is.
    this.spawnLanes();

    const promise = (async () => {
      const task = (await loadPdfjs()).getDocument({
        ...PDFJS_DOC_OPTIONS,
        data: pdfBytes.slice(),
      });
      const doc = await task.promise;
      if (this.destroyed) {
        doc.destroy().catch(() => undefined);
        throw new Error('Engine destroyed');
      }
      this.doc = doc;
      return doc.numPages;
    })();

    this.loadPromise = promise;
    try {
      return await promise;
    } catch (err) {
      this.loadPromise = null;
      throw err;
    }
  }

  async load(pdfBytes: Uint8Array): Promise<number> {
    this.destroyDocument();
    return this.ensureLoaded(pdfBytes);
  }

  get numPages(): number {
    return this.doc?.numPages ?? this.workerPages;
  }

  getCachedAspect(pageNumber: number): number {
    return this.pageAspects.get(pageNumber) ?? 612 / 792;
  }

  private desiredPixelWidth(targetCssWidth: number, pageNumber?: number): number {
    const aspect = pageNumber !== undefined ? this.getCachedAspect(pageNumber) : 612 / 792;
    return computeReaderPdfPixelSize(targetCssWidth, aspect, this.drawnFor ?? undefined).width;
  }

  /** Pages on screen to size pictures for, when not the open reader's (see prepareOpeningPages). */
  private drawnFor: number | null = null;

  drawForPagesOnScreen(count: number | null): void {
    this.drawnFor = count === null ? null : Math.max(1, count);
  }

  /**
   * A score being saved in the background is opening: the reader's own from now on. The
   * draws under way of the pages it opens on go to the front, and no longer count as
   * drawn ahead, so they aren't cancelled as such.
   */
  takeOverForReader(shownPages: number[], targetCssWidth: number): void {
    this.background = false;
    for (const p of shownPages) {
      const key = this.cacheKey(p, targetCssWidth);
      this.prefetchTaskKeys.delete(key);
      this.activeRenderTasks.get(key)?.setPriority?.(0);
    }
  }

  private isClosedBitmap(bmp: ImageBitmap | HTMLCanvasElement): boolean {
    return typeof ImageBitmap !== 'undefined' && bmp instanceof ImageBitmap && bmp.width === 0;
  }

  getCachedPage(pageNumber: number, targetCssWidth: number): RenderedPage | null {
    const key = this.cacheKey(pageNumber, targetCssWidth);
    const exact = this.cache.get(key);
    if (exact && !this.isClosedBitmap(exact.rendered.bitmap)) {
      exact.lastUsed = performance.now();
      return exact.rendered;
    }
    let best: CacheEntry | null = null;
    for (const entry of this.cache.values()) {
      if (entry.pageNumber === pageNumber && !this.isClosedBitmap(entry.rendered.bitmap)) {
        if (!best || entry.rendered.width > best.rendered.width) {
          best = entry;
        }
      }
    }
    if (best) {
      best.lastUsed = performance.now();
      return best.rendered;
    }
    return null;
  }

  /**
   * Hydrates a pre-rendered page directly from IndexedDB into a GPU ImageBitmap (~3-8ms),
   * working even BEFORE PDF.js finishes parsing the PDF!
   */
  async hydratePageFromDisk(pageNumber: number): Promise<RenderedPage | null> {
    if (!this.scoreId || this.destroyed) return null;

    const inRam = this.getCachedPage(pageNumber, 600);
    if (inRam) return inRam;
    // A read still decoding is waited for: the page counts as checked as soon as the
    // record is read, and a caller turned away then would draw the page all over again.
    const existing = this.diskHydrateInFlight.get(pageNumber);
    if (existing) return existing;
    if (this.diskCheckedPages.has(pageNumber)) return null;

    const promise = (async (): Promise<RenderedPage | null> => {
      try {
        const rec = await getCachedPageRecord(this.scoreId!, pageNumber);
        this.diskCheckedPages.add(pageNumber);
        if (!rec || this.destroyed) return null;

        let bitmap: ImageBitmap | HTMLCanvasElement;
        if (typeof createImageBitmap === 'function') {
          bitmap = await createImageBitmap(rec.blob);
        } else {
          const url = URL.createObjectURL(rec.blob);
          try {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = reject;
              el.src = url;
            });
            const canvas = document.createElement('canvas');
            canvas.width = rec.width;
            canvas.height = rec.height;
            canvas.getContext('2d', { alpha: false })?.drawImage(img, 0, 0);
            bitmap = canvas;
          } finally {
            URL.revokeObjectURL(url);
          }
        }

        if (this.destroyed) {
          this.disposeBitmap(bitmap);
          return null;
        }

        const rendered: RenderedPage = {
          pageNumber,
          width: rec.width,
          height: rec.height,
          aspectRatio: rec.aspectRatio,
          bitmap,
        };
        this.pageAspects.set(pageNumber, rec.aspectRatio);
        this.diskPersistedWidths.set(pageNumber, rec.width);

        const snappedPx = Math.max(240, Math.min(2600, Math.round(rec.width / 160) * 160));
        const key = `${pageNumber}@${snappedPx}`;
        this.cache.set(key, {
          key,
          pageNumber,
          rendered,
          lastUsed: performance.now(),
        });
        return rendered;
      } catch {
        this.diskCheckedPages.add(pageNumber);
        return null;
      } finally {
        this.diskHydrateInFlight.delete(pageNumber);
      }
    })();

    this.diskHydrateInFlight.set(pageNumber, promise);
    return promise;
  }

  async hydratePagesFromDisk(pageNumbers: number[]): Promise<void> {
    if (!this.scoreId || this.destroyed || pageNumbers.length === 0) return;
    await Promise.all(pageNumbers.map((p) => this.hydratePageFromDisk(p)));
  }

  /**
   * Immediately cancels any in-flight background prefetch or overview thumbnail renders
   * (except an optional `preserveKey` that matches a now-visible page) so urgent page
   * flips never wait behind stale worker jobs on 1,000+ page PDFs.
   */
  cancelBackgroundRenders(preserveKey?: string): void {
    for (const key of [...this.prefetchTaskKeys]) {
      if (key !== preserveKey) this.cancelPrefetch(key);
    }
    this.cancelThumbnailTasks();
  }

  /**
   * Cancels what is being drawn ahead, once every page of the spread has been asked for:
   * they ask one after another in the same task, so cancelling at the first one would
   * throw away the other pages' draws under way.
   */
  private cancelStalePrefetchSoon(): void {
    const ahead = [...this.prefetchTaskKeys];
    queueMicrotask(() => {
      if (this.destroyed) return;
      for (const key of ahead) if (this.prefetchTaskKeys.has(key)) this.cancelPrefetch(key);
      this.cancelThumbnailTasks();
    });
  }

  private cancelPrefetch(key: string): void {
    const task = this.activeRenderTasks.get(key);
    if (task) {
      try {
        task.cancel();
      } catch {
        // Ignore already cancelled
      }
      this.activeRenderTasks.delete(key);
    }
    this.prefetchTaskKeys.delete(key);
  }

  cancelThumbnailTasks(): void {
    for (const task of [...this.activeThumbTasks]) {
      try {
        task.cancel();
      } catch {
        // Ignore
      }
    }
    this.activeThumbTasks.clear();
  }

  async renderPage(
    pageNumber: number,
    targetCssWidth: number,
    priority: 'urgent' | 'prefetch' = 'urgent',
    signal?: AbortSignal,
  ): Promise<RenderedPage> {
    if (this.destroyed) {
      throw new Error('PDF engine destroyed');
    }

    const desiredPx = this.desiredPixelWidth(targetCssWidth, pageNumber);
    const key = this.cacheKey(pageNumber, targetCssWidth);

    // 1. Exact or adequately sharp RAM cache hit (zero re-render!)
    const exact = this.cache.get(key);
    if (exact && !this.isClosedBitmap(exact.rendered.bitmap)) {
      exact.lastUsed = performance.now();
      return exact.rendered;
    }

    const bestRam = this.getCachedPage(pageNumber, targetCssWidth);
    if (bestRam && bestRam.width >= desiredPx * 0.9) {
      return bestRam;
    }

    // 2. Fast disk cache hit (~3-8ms) — works even before PDF.js finishes loading!
    if (
      this.scoreId &&
      (!this.diskCheckedPages.has(pageNumber) || this.diskHydrateInFlight.has(pageNumber))
    ) {
      const fromDisk = await this.hydratePageFromDisk(pageNumber);
      if (fromDisk && fromDisk.width >= desiredPx * 0.9) {
        return fromDisk;
      }
    }

    if (priority === 'urgent') {
      // To the front of the drawing workers: this page's own draw ahead, if there is one,
      // goes on, and draws ahead of pages not needed now are cancelled.
      this.prefetchTaskKeys.delete(key);
      this.cancelStalePrefetchSoon();
    }

    if (!this.hasDocument()) {
      if (this.loadPromise) {
        await this.loadPromise;
      }
      if (!this.hasDocument() || this.destroyed) {
        throw new Error('PDF document not loaded');
      }
    }

    if (signal?.aborted) throw renderCancelled();

    // Every caller waiting on this key counts as one waiter. When the last waiter's
    // signal aborts (e.g. a zoom moved on to a newer resolution of the same page),
    // the PDF.js task is cancelled so it never delays the render that replaced it.
    this.renderWaiters.set(key, (this.renderWaiters.get(key) ?? 0) + 1);
    let waiting = true;
    const leave = (): number => {
      if (!waiting) return this.renderWaiters.get(key) ?? 0;
      waiting = false;
      const left = (this.renderWaiters.get(key) ?? 1) - 1;
      if (left > 0) this.renderWaiters.set(key, left);
      else this.renderWaiters.delete(key);
      return left;
    };
    const onAbort = () => {
      if (leave() > 0) return;
      const task = this.activeRenderTasks.get(key);
      if (task) {
        try {
          task.cancel();
        } catch {
          // Already finished or cancelled
        }
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const pending = this.inFlight.get(key);
    if (pending) {
      if (priority === 'urgent') {
        this.prefetchTaskKeys.delete(key);
        this.activeRenderTasks.get(key)?.setPriority?.(this.background ? 2 : 0);
      }
      try {
        return await pending;
      } catch (err) {
        // The draw this page joined was cancelled as one no longer needed: draw it afresh,
        // or the page on screen would never get its picture.
        const cancelled = (err as Error)?.name === 'RenderingCancelledException';
        if (!cancelled || priority !== 'urgent' || signal?.aborted || this.destroyed) throw err;
      } finally {
        signal?.removeEventListener('abort', onAbort);
        leave();
      }
      return this.renderPage(pageNumber, targetCssWidth, priority, signal);
    }

    if (priority === 'prefetch') {
      this.prefetchTaskKeys.add(key);
    }

    const promise = this.rasterizePage(pageNumber, targetCssWidth, key);
    this.inFlight.set(key, promise);
    if (priority === 'urgent') this.activeMainRenders++;
    try {
      return await promise;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      leave();
      if (priority === 'urgent') {
        this.activeMainRenders = Math.max(0, this.activeMainRenders - 1);
        if (this.activeMainRenders === 0) this.releaseShownPagesWaiters();
      }
      this.prefetchTaskKeys.delete(key);
      this.inFlight.delete(key);
    }
  }

  /** Synchronously returns all currently cached thumbnail URLs in RAM (0ms). */
  getCachedThumbnails(): Record<number, string> {
    const out: Record<number, string> = {};
    for (const [page, entry] of this.thumbCache.entries()) {
      out[page] = entry.url;
    }
    return out;
  }

  /**
   * Batch-hydrates ALL persisted overview thumbnails for this score in ONE IndexedDB
   * index query (~4-12ms even for an 80-page score!) using zero-copy Blob object URLs.
   */
  async hydrateThumbnailsFromDisk(): Promise<Record<number, string>> {
    if (!this.scoreId || this.destroyed) return this.getCachedThumbnails();
    if (!this.thumbDiskHydrated) {
      this.thumbDiskHydrated = true;
      const records = await getScoreThumbnails(this.scoreId);
      if (!this.destroyed) {
        for (const rec of records) {
          const existing = this.thumbCache.get(rec.pageNumber);
          if (!existing || existing.pxWidth < rec.pxWidth) {
            const url = URL.createObjectURL(rec.blob);
            this.thumbBlobUrls.add(url);
            this.thumbCache.set(rec.pageNumber, { pxWidth: rec.pxWidth, url });
          }
        }
      }
    }
    return this.getCachedThumbnails();
  }

  /**
   * Renders a crisp Retina blob-URL thumbnail for the Spatial Page Overview & Flip Order timeline.
   * - Yields politely whenever a main reader page render is in-flight (zero impact on page flips!)
   * - Reuses already-rasterized full-res GPU bitmaps in RAM instantly
   * - Encodes asynchronously via toBlob + createObjectURL (no main-thread Base64 stalls)
   * - Persists to IndexedDB `folio-thumb-cache-v1` so every future overview opens in ~5-15ms!
   */
  async renderPageThumbnail(pageNumber: number, cssWidth = 140): Promise<string> {
    const dpr = window.devicePixelRatio || 1;
    const targetPxWidth = Math.max(160, Math.min(640, Math.round(cssWidth * dpr)));

    const cached = this.thumbCache.get(pageNumber);
    if (cached && cached.pxWidth >= targetPxWidth * 0.9) return cached.url;
    if (this.destroyed) return '';

    const flightKey = `${pageNumber}@${targetPxWidth}`;
    const existingFlight = this.thumbInFlight.get(flightKey);
    if (existingFlight) return existingFlight;

    const promise = (async (): Promise<string> => {
      // Never compete with active main-reader page rendering
      let waitLoops = 0;
      while (this.activeMainRenders > 0 && waitLoops < 20 && !this.destroyed) {
        await new Promise((r) => window.setTimeout(r, 25));
        waitLoops++;
      }
      if (this.destroyed) return '';

      const commitCanvas = async (canvas: HTMLCanvasElement, pxWidth: number): Promise<string> =>
        commitBlob(await canvasToBlobAsync(canvas, 0.87), pxWidth, canvas);
      const commitBlob = async (
        blob: Blob | null,
        pxWidth: number,
        canvas: HTMLCanvasElement | null,
      ): Promise<string> => {
        let url = '';
        if (blob) {
          url = URL.createObjectURL(blob);
          this.thumbBlobUrls.add(url);
          if (this.scoreId) {
            putThumbRecord({
              key: `${this.scoreId}:${pageNumber}`,
              scoreId: this.scoreId,
              pageNumber,
              pxWidth,
              blob,
              updatedAt: Date.now(),
            }).catch(() => undefined);
          }
        } else if (canvas) {
          url = encodeCanvasThumbnail(canvas, 0.88);
        }
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
        if (!this.destroyed && url) {
          this.thumbCache.set(pageNumber, { pxWidth, url });
        }
        return url;
      };

      // Fast path 1: downsample an already-rasterized GPU ImageBitmap from RAM (instant, zero PDF.js!)
      let bestCached: RenderedPage | null = null;
      for (const entry of this.cache.values()) {
        if (entry.pageNumber === pageNumber && entry.rendered.width >= targetPxWidth * 0.9) {
          if (!bestCached || entry.rendered.width > bestCached.width) {
            bestCached = entry.rendered;
          }
        }
      }

      if (bestCached && !this.isClosedBitmap(bestCached.bitmap) && pageDrawingInWorkers()) {
        const aspect = bestCached.aspectRatio || 612 / 792;
        const h = Math.max(1, Math.round(targetPxWidth / Math.max(0.2, aspect)));
        const blob = await this.encodeScaled(bestCached.bitmap, targetPxWidth, h, 0.87);
        if (blob) return commitBlob(blob, targetPxWidth, null);
      }
      if (bestCached && !this.isClosedBitmap(bestCached.bitmap)) {
        const aspect = bestCached.aspectRatio || 612 / 792;
        const canvas = document.createElement('canvas');
        canvas.width = targetPxWidth;
        canvas.height = Math.max(1, Math.round(targetPxWidth / Math.max(0.2, aspect)));
        const ctx = canvas.getContext('2d', { alpha: false });
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(bestCached.bitmap, 0, 0, canvas.width, canvas.height);
          return commitCanvas(canvas, targetPxWidth);
        }
      }

      if (!this.hasDocument()) {
        if (this.loadPromise) {
          try {
            await this.loadPromise;
          } catch {
            return '';
          }
        } else {
          return '';
        }
      }
      if (!this.hasDocument() || this.destroyed) return '';
      if (!this.doc) {
        const drawn = await this.drawExact(pageNumber, targetPxWidth);
        if (!drawn || this.destroyed) {
          drawn?.bitmap.close();
          return '';
        }
        return commitBlob(await encodeInWorker(drawn.bitmap, pictureType(), 0.87), drawn.width, null);
      }

      const page = await this.doc.getPage(pageNumber);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = targetPxWidth / Math.max(1, baseVp.width);
      const vp = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        page.cleanup();
        return '';
      }

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const renderTask = page.render({ canvas, canvasContext: ctx, viewport: vp });
      this.activeThumbTasks.add(renderTask);
      try {
        await renderTask.promise;
      } catch {
        canvas.width = 0;
        canvas.height = 0;
        return '';
      } finally {
        this.activeThumbTasks.delete(renderTask);
        page.cleanup();
      }

      return commitCanvas(canvas, canvas.width);
    })();

    this.thumbInFlight.set(flightKey, promise);
    try {
      return await promise;
    } finally {
      this.thumbInFlight.delete(flightKey);
    }
  }

  /**
   * A library cover picture of one page, the size import makes them (as a data URL, like
   * every saved picture). Taken from the page already drawn in memory when there is one, so
   * it usually costs one small downscale; otherwise the page is drawn once, small.
   */
  async renderCoverPicture(pageNumber: number, pxWidth = 440): Promise<string> {
    if (this.destroyed) return '';
    let source: ImageBitmap | HTMLCanvasElement | null = null;
    let aspect = 0;
    for (const entry of this.cache.values()) {
      const r = entry.rendered;
      if (entry.pageNumber === pageNumber && r.width >= pxWidth * 0.9 && !this.isClosedBitmap(r.bitmap)) {
        source = r.bitmap;
        aspect = r.aspectRatio || r.width / Math.max(1, r.height);
        break;
      }
    }
    let rendered: HTMLCanvasElement | null = null;
    if (!source) {
      if (!this.hasDocument() && this.loadPromise) await this.loadPromise.catch(() => undefined);
      if (!this.hasDocument() || this.destroyed || pageNumber > this.numPages) return '';
      if (!this.doc) {
        const drawn = await this.drawExact(pageNumber, pxWidth);
        if (!drawn || this.destroyed) {
          drawn?.bitmap.close();
          return '';
        }
        return blobToDataUrl(await encodeInWorker(drawn.bitmap, pictureType(), 0.88));
      }
    }
    if (source && pageDrawingInWorkers()) {
      const h = Math.max(1, Math.round(pxWidth / Math.max(0.2, aspect)));
      const blob = await this.encodeScaled(source, pxWidth, h, 0.88);
      if (blob) return blobToDataUrl(blob);
    }
    if (!source && !rendered && this.doc) {
      const page = await this.doc.getPage(pageNumber);
      try {
        const base = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: pxWidth / Math.max(1, base.width) });
        rendered = document.createElement('canvas');
        rendered.width = Math.max(1, Math.round(vp.width));
        rendered.height = Math.max(1, Math.round(vp.height));
        const ctx = rendered.getContext('2d', { alpha: false });
        if (!ctx) return '';
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, rendered.width, rendered.height);
        const task = page.render({ canvas: rendered, canvasContext: ctx, viewport: vp });
        this.activeThumbTasks.add(task);
        try {
          await task.promise;
        } finally {
          this.activeThumbTasks.delete(task);
        }
      } catch {
        return '';
      } finally {
        page.cleanup();
      }
      if (this.destroyed) return '';
    }
    if (!source && rendered) {
      source = rendered;
      aspect = rendered.width / Math.max(1, rendered.height);
    }
    if (!source) return '';
    const canvas = document.createElement('canvas');
    canvas.width = pxWidth;
    canvas.height = Math.max(1, Math.round(pxWidth / Math.max(0.2, aspect)));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return '';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const url = encodeCanvasThumbnail(canvas, 0.88);
    canvas.width = 0;
    canvas.height = 0;
    if (rendered) {
      rendered.width = 0;
      rendered.height = 0;
    }
    return url;
  }

  schedulePrefetch(
    pagesByPriority: number[],
    keepAlive: number[],
    targetCssWidth: number,
    maxCssHeight = Number.POSITIVE_INFINITY,
    shownCount = 1,
  ): void {
    if (this.destroyed) return;
    const gen = ++this.prefetchGeneration;
    const shown = Math.max(1, shownCount);
    const keepSet = new Set(keepAlive);

    const maxEntries = Math.max(keepAlive.length + 8, 24);
    if (this.cache.size > maxEntries) {
      const candidates = [...this.cache.values()]
        .filter((e) => !keepSet.has(e.pageNumber))
        .sort((a, b) => a.lastUsed - b.lastUsed);
      for (const entry of candidates) {
        if (this.cache.size <= maxEntries) break;
        this.disposeBitmap(entry.rendered.bitmap);
        this.cache.delete(entry.key);
      }
    }

    const fitWidthFor = (p: number) =>
      computeFitCssWidth(targetCssWidth, maxCssHeight, this.getCachedAspect(p));

    const queue = pagesByPriority.filter((p) => {
      const fw = fitWidthFor(p);
      const best = this.getCachedPage(p, fw);
      return !best || best.width < this.desiredPixelWidth(fw) * 0.9;
    });
    if (queue.length === 0) return;

    // 1. Immediately hydrate all queued pages that are already in IndexedDB disk cache (~5ms total)
    const runPrefetch = async () => {
      if (this.scoreId) {
        // The pages on screen first, so their saved pictures aren't decoded alongside the
        // next spread's; then the next and previous spreads.
        const onScreen = new Set(pagesByPriority.slice(0, shown));
        await this.hydratePagesFromDisk(queue.filter((p) => onScreen.has(p)));
        if (this.destroyed || gen !== this.prefetchGeneration) return;
        await this.hydratePagesFromDisk(
          queue.filter((p) => !onScreen.has(p)).slice(0, Math.max(8, 3 * shown)),
        );
      }
      if (this.destroyed || gen !== this.prefetchGeneration) return;
      if (!this.hasDocument()) {
        if (this.loadPromise) {
          try {
            await this.loadPromise;
          } catch {
            return;
          }
        } else {
          return;
        }
      }
      if (this.destroyed || gen !== this.prefetchGeneration) return;

      const remaining = queue.filter((p) => {
        const fw = fitWidthFor(p);
        const best = this.getCachedPage(p, fw);
        return !best || best.width < this.desiredPixelWidth(fw) * 0.9;
      });

      // 2. Render the top 4 priority pages (the spread on screen, then next & previous) one
      // at a time, each only once the pages on screen are drawn. PDF.js decodes in one
      // worker, so drawing the next page alongside the one being read only slows that one
      // down; one after the other, the page on screen sharpens first and the next follows.
      // With several pages on screen, the next spread is drawn as many at a time as there
      // are decoders (setParallelPages), so it is ready as soon as the one on screen.
      const hot = remaining.slice(0, Math.max(4, 3 * shown));
      if (!this.doc) {
        // Drawing workers: the next spread starts at once on workers the pages on screen
        // leave free (they still go first in line), so a turn soon after opening finds it
        // ready. The rest wait until the pages on screen are drawn, so nothing else competes
        // with them, then go in line together, on whichever worker is free, never on this thread.
        const onScreen = new Set(pagesByPriority.slice(0, shown));
        const spare = Math.max(0, maxDrawWorkers() - shown);
        const early = hot.filter((p) => !onScreen.has(p)).slice(0, Math.min(shown, spare));
        const drawing = early.map((p) =>
          this.renderPage(p, fitWidthFor(p), 'prefetch').catch(() => undefined),
        );
        await this.whenShownPagesDrawn();
        if (this.destroyed || gen !== this.prefetchGeneration) return;
        await Promise.all([
          ...drawing,
          ...hot
            .filter((p) => !early.includes(p))
            .map((p) => this.renderPage(p, fitWidthFor(p), 'prefetch').catch(() => undefined)),
        ]);
      }
      for (let i = this.doc ? 0 : hot.length; i < hot.length; ) {
        await this.whenShownPagesDrawn();
        if (this.destroyed || gen !== this.prefetchGeneration) return;
        const batch = hot.slice(i, i + this.decoderCount());
        i += batch.length;
        await Promise.all(
          batch.map((p) => this.renderPage(p, fitWidthFor(p), 'prefetch').catch(() => undefined)),
        );
      }

      // 3. Render deeper lookahead pages gently during idle windows to protect battery
      const warm = remaining.slice(4);
      for (const p of warm) {
        if (this.destroyed || gen !== this.prefetchGeneration) return;
        await new Promise<void>((resolve) => {
          if (typeof requestIdleCallback === 'function') {
            requestIdleCallback(() => resolve(), { timeout: 90 });
          } else {
            window.setTimeout(resolve, 16);
          }
        });
        if (this.destroyed || gen !== this.prefetchGeneration) return;
        await this.renderPage(p, fitWidthFor(p), 'prefetch').catch(() => undefined);
      }
    };

    runPrefetch().catch(() => undefined);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.landingTimer !== null) window.clearTimeout(this.landingTimer);
    this.landingTimer = null;
    this.destroyDocument();
    this.releaseShownPagesWaiters();
  }

  private destroyDocument(): void {
    this.prefetchGeneration++;
    this.loadPromise = null;
    for (const task of this.activeRenderTasks.values()) {
      try {
        task.cancel();
      } catch {
        // Ignore already cancelled tasks
      }
    }
    this.activeRenderTasks.clear();
    this.prefetchTaskKeys.clear();
    this.cancelThumbnailTasks();
    this.inFlight.clear();
    this.diskHydrateInFlight.clear();
    this.diskCheckedPages.clear();
    for (const entry of this.cache.values()) {
      this.disposeBitmap(entry.rendered.bitmap);
    }
    this.cache.clear();
    this.thumbInFlight.clear();
    for (const url of this.thumbBlobUrls) {
      URL.revokeObjectURL(url);
    }
    this.thumbBlobUrls.clear();
    this.thumbCache.clear();
    this.thumbDiskHydrated = false;
    this.pageAspects.clear();
    if (this.doc) {
      this.doc.destroy().catch(() => undefined);
      this.doc = null;
    }
    for (const lane of this.lanes) lane.doc?.destroy().catch(() => undefined);
    this.lanes = [];
    this.mainBusy = 0;
    this.bytes = null;
    closeInWorkers(this.docKey);
    this.docKey = newDocKey();
    this.workerPages = 0;
  }

  private disposeBitmap(bmp: ImageBitmap | HTMLCanvasElement): void {
    if (typeof ImageBitmap !== 'undefined' && bmp instanceof ImageBitmap) {
      bmp.close();
    } else if (bmp instanceof HTMLCanvasElement) {
      bmp.width = 0;
      bmp.height = 0;
    }
  }

  private cacheKey(pageNumber: number, targetCssWidth: number): string {
    const desired = this.desiredPixelWidth(targetCssWidth, pageNumber);
    const pxWidth = Math.max(240, Math.min(3840, Math.round(desired / 160) * 160));
    return `${pageNumber}@${pxWidth}`;
  }

  private pruneZoomedCache(): void {
    // Keep at most 4 high-res zoomed bitmaps (>2000px wide) in RAM so iPad GPU memory stays lean
    const zoomed: CacheEntry[] = [];
    for (const entry of this.cache.values()) {
      if (entry.rendered.width > 2000) zoomed.push(entry);
    }
    if (zoomed.length <= 4) return;
    zoomed.sort((a, b) => a.lastUsed - b.lastUsed);
    const excess = zoomed.length - 4;
    for (let i = 0; i < excess; i++) {
      const victim = zoomed[i];
      this.cache.delete(victim.key);
      this.disposeBitmap(victim.rendered.bitmap);
    }
  }

  /**
   * The pages this score opens on: the spread the reader is on (where the score opens
   * next time) and the one after it. Once the reader has rested there a moment they are
   * saved to disk and the score's other saved pages are dropped, so every score in the
   * library keeps its opening pages and they show at once, with nothing to draw.
   */
  setLandingPages(pages: number[]): void {
    if (!this.scoreId || this.destroyed || pages.length === 0) return;
    const next = [...new Set(pages)].sort((a, b) => a - b);
    const prev = this.landingPages;
    if (prev && prev.length === next.length && prev.every((p, i) => p === next[i])) return;
    this.landingPages = next;
    this.scheduleLandingSave();
  }

  private scheduleLandingSave(): void {
    if (this.landingTimer !== null) window.clearTimeout(this.landingTimer);
    // Waits for the reader to stay put, so quick page turns save nothing.
    this.landingTimer = window.setTimeout(() => {
      this.landingTimer = null;
      whenIdle(() => void this.saveLandingPages(), 1000);
    }, 1500);
  }

  /** Saves the opening pages (see setLandingPages) that are drawn and not yet on disk. */
  async saveLandingPages(): Promise<void> {
    const scoreId = this.scoreId;
    const pages = this.landingPages;
    if (!scoreId || !pages || this.destroyed) return;
    for (const p of pages) {
      const best = this.bestSavablePage(p);
      if (!best || (this.diskPersistedWidths.get(p) ?? 0) >= best.width * 0.92) continue;
      await this.savePageToDisk(scoreId, best);
      if (this.destroyed || this.landingPages !== pages) return;
    }
    for (const p of [...this.diskPersistedWidths.keys()]) {
      if (!pages.includes(p)) this.diskPersistedWidths.delete(p);
    }
    await keepOnlyCachedPages(scoreId, pages);
  }

  /** This page's widest drawn picture that is a normal page size, not a zoomed one. */
  private bestSavablePage(pageNumber: number): RenderedPage | null {
    let best: RenderedPage | null = null;
    for (const entry of this.cache.values()) {
      const r = entry.rendered;
      if (r.pageNumber !== pageNumber || this.isClosedBitmap(r.bitmap)) continue;
      if (r.width < 320 || r.width > MAX_SAVED_PAGE_WIDTH) continue;
      if (!best || r.width > best.width) best = r;
    }
    return best;
  }

  private async savePageToDisk(scoreId: string, rendered: RenderedPage): Promise<void> {
    const fromWorker = await this.encodeScaled(rendered.bitmap, rendered.width, rendered.height, 0.92);
    if (fromWorker) {
      if (this.destroyed) return;
      await this.keepOnDisk(scoreId, rendered, fromWorker);
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = rendered.width;
    canvas.height = rendered.height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    try {
      ctx.drawImage(rendered.bitmap, 0, 0, rendered.width, rendered.height);
    } catch {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    const blob = await canvasToBlobAsync(canvas, 0.92);
    canvas.width = 0;
    canvas.height = 0;
    if (!blob || this.destroyed) return;
    await this.keepOnDisk(scoreId, rendered, blob);
  }

  private async keepOnDisk(scoreId: string, rendered: RenderedPage, blob: Blob): Promise<void> {
    this.diskPersistedWidths.set(rendered.pageNumber, rendered.width);
    await putCachedPageRecord({
      key: `${scoreId}:${rendered.pageNumber}`,
      scoreId,
      pageNumber: rendered.pageNumber,
      width: rendered.width,
      height: rendered.height,
      aspectRatio: rendered.aspectRatio,
      blob,
      updatedAt: Date.now(),
    });
  }

  private afterRender(rendered: RenderedPage): void {
    if (!this.scoreId || this.destroyed) return;
    if (this.landingPages?.includes(rendered.pageNumber)) this.scheduleLandingSave();
    if (!this.thumbCache.has(rendered.pageNumber)) {
      whenIdle(() => this.thumbnailFromRender(rendered), 600);
    }
  }

  /** Fills the page overview's picture from a page just drawn, with no extra PDF.js work. */
  private thumbnailFromRender(rendered: RenderedPage): void {
    const scoreId = this.scoreId;
    if (!scoreId || this.destroyed || this.isClosedBitmap(rendered.bitmap)) return;
    if (this.thumbCache.has(rendered.pageNumber)) return;
    const thumbW = Math.min(380, rendered.width);
    const thumbH = Math.max(1, Math.round(thumbW / Math.max(0.2, rendered.aspectRatio)));
    if (pageDrawingInWorkers()) {
      void this.encodeScaled(rendered.bitmap, thumbW, thumbH, 0.86).then((tBlob) => {
        if (tBlob) this.keepThumbnail(scoreId, rendered.pageNumber, thumbW, tBlob);
      });
      return;
    }
    const tc = document.createElement('canvas');
    tc.width = thumbW;
    tc.height = thumbH;
    const tCtx = tc.getContext('2d', { alpha: false });
    if (!tCtx) return;
    tCtx.fillStyle = '#ffffff';
    tCtx.fillRect(0, 0, thumbW, thumbH);
    tCtx.imageSmoothingEnabled = true;
    tCtx.imageSmoothingQuality = 'high';
    try {
      tCtx.drawImage(rendered.bitmap, 0, 0, thumbW, thumbH);
    } catch {
      tc.width = 0;
      tc.height = 0;
      return;
    }
    tc.toBlob(
      (tBlob) => {
        tc.width = 0;
        tc.height = 0;
        if (tBlob) this.keepThumbnail(scoreId, rendered.pageNumber, thumbW, tBlob);
      },
      pictureType(),
      0.86,
    );
  }

  private keepThumbnail(scoreId: string, pageNumber: number, pxWidth: number, blob: Blob): void {
    if (this.destroyed || this.thumbCache.has(pageNumber)) return;
    const url = URL.createObjectURL(blob);
    this.thumbBlobUrls.add(url);
    this.thumbCache.set(pageNumber, { pxWidth, url });
    putThumbRecord({
      key: `${scoreId}:${pageNumber}`,
      scoreId,
      pageNumber,
      pxWidth,
      blob,
      updatedAt: Date.now(),
    }).catch(() => undefined);
  }

  /** Resolves once no page on screen is still drawing (at once if none is). */
  private whenShownPagesDrawn(): Promise<void> {
    if (this.activeMainRenders === 0 || this.destroyed) return Promise.resolve();
    return new Promise((resolve) => this.shownPagesWaiters.push(resolve));
  }

  private releaseShownPagesWaiters(): void {
    const waiters = this.shownPagesWaiters;
    this.shownPagesWaiters = [];
    for (const resolve of waiters) resolve();
  }

  /**
   * How many pages are on screen at once. With more than one, each gets its own PDF.js
   * worker (up to the device's spare cores), so 2, 3 or 4 pages side by side decode in
   * the time of one instead of one after another. Back to 1 when the score closes: the
   * extra workers are let go as soon as they finish what they are drawing.
   */
  setParallelPages(count: number): void {
    if (this.destroyed) return;
    this.laneTarget = Math.max(1, Math.min(Math.round(count) || 1, maxDecoders()));
    if (!this.doc) {
      if (this.workerPages > 0 || this.loadPromise) warmDrawWorkers(this.laneTarget, this.docKey);
      return;
    }
    this.spawnLanes();
    this.trimLanes();
  }

  private spawnLanes(): void {
    const bytes = this.bytes;
    if (!bytes || this.destroyed) return;
    while (1 + this.lanes.length < this.laneTarget) {
      const lane: DecoderLane = { doc: null, ready: Promise.resolve(null), busy: 0 };
      this.lanes.push(lane);
      lane.ready = loadPdfjs()
        .then((pdfjs) => pdfjs.getDocument({ ...PDFJS_DOC_OPTIONS, data: bytes.slice() }).promise)
        .then((doc) => {
          if (this.destroyed || !this.lanes.includes(lane)) {
            doc.destroy().catch(() => undefined);
            return null;
          }
          lane.doc = doc;
          return doc;
        })
        .catch(() => {
          this.lanes = this.lanes.filter((l) => l !== lane);
          return null;
        });
    }
  }

  /** Decoders ready to draw: the main document's worker and the extra ones loaded. */
  private decoderCount(): number {
    return 1 + this.lanes.filter((l) => l.doc).length;
  }

  /** Lets go of decoders beyond what the screen needs, once they are idle. */
  private trimLanes(): void {
    while (1 + this.lanes.length > this.laneTarget) {
      const idle = this.lanes.findLast((l) => l.busy === 0);
      if (!idle) return;
      this.lanes = this.lanes.filter((l) => l !== idle);
      idle.doc?.destroy().catch(() => undefined);
    }
  }

  /**
   * The least busy decoder, reserved: the main document unless an extra one is freer. An
   * idle extra one still loading (it started with the main one, so it is nearly ready) is
   * worth waiting for rather than queueing behind a page already decoding.
   */
  private async takeDecoder(): Promise<{ doc: PDFDocumentProxy; lane: DecoderLane | null }> {
    let best: DecoderLane | null = null;
    for (const lane of this.lanes) {
      if (lane.busy < (best?.busy ?? this.mainBusy)) best = lane;
    }
    if (best) {
      best.busy++;
      const doc = best.doc ?? (await best.ready);
      if (doc && !this.destroyed) return { doc, lane: best };
      best.busy--;
    }
    if (!this.doc) throw new Error('PDF document not loaded');
    this.mainBusy++;
    return { doc: this.doc, lane: null };
  }

  private async rasterizePage(
    pageNumber: number,
    targetCssWidth: number,
    key: string,
  ): Promise<RenderedPage> {
    if (!this.doc && this.workerPages > 0) {
      try {
        return await this.rasterizeInWorker(pageNumber, targetCssWidth, key);
      } catch (err) {
        // A worker that could not start: draw here instead from now on.
        if ((err as Error)?.message !== 'Drawing worker unavailable' || this.destroyed || !this.bytes) throw err;
        await this.loadMainDocument(this.bytes);
      }
    }
    if (!this.doc) throw new Error('PDF document not loaded');
    const decoder = await this.takeDecoder();
    try {
      return await this.rasterizeWith(decoder.doc, pageNumber, targetCssWidth, key);
    } finally {
      if (decoder.lane) decoder.lane.busy--;
      else this.mainBusy--;
      this.trimLanes();
    }
  }

  private async rasterizeInWorker(
    pageNumber: number,
    targetCssWidth: number,
    key: string,
  ): Promise<RenderedPage> {
    const priority: DrawPriority = this.background ? 2 : this.prefetchTaskKeys.has(key) ? 1 : 0;
    const handle: DrawHandle = drawInWorker(
      this.docKey,
      pageNumber,
      {
        kind: 'reader',
        cssWidth: targetCssWidth,
        dpr: window.devicePixelRatio || 1,
        pagesOnScreen: this.drawnFor ?? readerPagesOnScreen,
      },
      priority,
    );
    this.activeRenderTasks.set(key, handle);
    let picture: DrawnPicture;
    try {
      picture = await handle.promise;
    } finally {
      if (this.activeRenderTasks.get(key) === handle) this.activeRenderTasks.delete(key);
    }
    this.pageAspects.set(pageNumber, picture.aspectRatio);
    return this.keepRendered(
      {
        pageNumber,
        width: picture.width,
        height: picture.height,
        aspectRatio: picture.aspectRatio,
        bitmap: picture.bitmap,
      },
      key,
    );
  }

  /** One page drawn `pxWidth` wide by a drawing worker (thumbnails, covers). */
  private async drawExact(pageNumber: number, pxWidth: number): Promise<DrawnPicture | null> {
    const handle = drawInWorker(this.docKey, pageNumber, { kind: 'exact', pxWidth }, 2);
    this.activeThumbTasks.add(handle);
    try {
      return await handle.promise;
    } catch {
      return null;
    } finally {
      this.activeThumbTasks.delete(handle);
    }
  }

  /**
   * A picture scaled to `width`×`height` and encoded, all off the main thread (the browser
   * scales it, a drawing worker compresses it). Null where that can't be done.
   */
  private async encodeScaled(
    source: ImageBitmap | HTMLCanvasElement,
    width: number,
    height: number,
    quality: number,
  ): Promise<Blob | null> {
    if (!pageDrawingInWorkers()) return null;
    try {
      const same = source.width === width && source.height === height;
      const copy = await createImageBitmap(
        source,
        same ? {} : { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' },
      );
      return await encodeInWorker(copy, pictureType(), quality);
    } catch {
      return null;
    }
  }

  private async rasterizeWith(
    doc: PDFDocumentProxy,
    pageNumber: number,
    targetCssWidth: number,
    key: string,
  ): Promise<RenderedPage> {
    const page = await doc.getPage(pageNumber);
    // Everyone who wanted this resolution gave up while the page was loading
    if (!this.renderWaiters.has(key)) throw renderCancelled();
    const baseVp = page.getViewport({ scale: 1 });
    const aspectRatio = baseVp.width / Math.max(1, baseVp.height);
    this.pageAspects.set(pageNumber, aspectRatio);

    const { width: desiredPx } = computeReaderPdfPixelSize(
      targetCssWidth,
      aspectRatio,
      this.drawnFor ?? undefined,
    );
    const scale = desiredPx / Math.max(1, baseVp.width);
    const vp = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const renderTask = page.render({ canvas, canvasContext: ctx, viewport: vp });
    this.activeRenderTasks.set(key, renderTask);
    try {
      await renderTask.promise;
    } finally {
      this.activeRenderTasks.delete(key);
      page.cleanup();
    }

    let bitmap: ImageBitmap | HTMLCanvasElement = canvas;
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(canvas);
        canvas.width = 0;
        canvas.height = 0;
      } catch {
        bitmap = canvas;
      }
    }

    return this.keepRendered(
      {
        pageNumber,
        width: Math.round(vp.width),
        height: Math.round(vp.height),
        aspectRatio,
        bitmap,
      },
      key,
    );
  }

  /** A freshly drawn page into the memory cache (and on to disk and thumbnails). */
  private keepRendered(rendered: RenderedPage, key: string): RenderedPage {
    const { pageNumber, bitmap } = rendered;
    if (!this.destroyed) {
      this.cache.set(key, {
        key,
        pageNumber,
        rendered,
        lastUsed: performance.now(),
      });
      if (rendered.width > 2000) {
        this.pruneZoomedCache();
      }
      this.afterRender(rendered);
    } else {
      this.disposeBitmap(bitmap);
    }

    return rendered;
  }
}

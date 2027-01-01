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
  isPageEmpty,
  maxDrawWorkers,
  openInWorkers,
  prepareInWorkers,
  pageDrawingInWorkers,
  replaceDrawWorkers,
  warmDrawWorkers,
  type DrawHandle,
  type DrawnPicture,
  type DrawPriority,
  type EncodedPicture,
} from './pageDrawPool';
import type { PagePart } from './pagePart';
import { loadPdfjs } from './pdfjs';
import {
  checkPictures,
  findEmpty,
  isSmallForPicture,
  PICTURE_CHECK,
  returnCount,
  watchPictures,
  type Picture,
} from './pictureCheck';
import {
  computeClampedPixelSize,
  computeFitCssWidth,
  isSharpFor,
  readerPicture,
  type PictureSize,
} from './pixelSize';

export { computeClampedPixelSize, computeFitCssWidth };

export interface RenderedPage {
  pageNumber: number;
  width: number;
  height: number;
  /** How wide the page was drawn before it was shrunk to `width` (see readerPicture). */
  drawnWidth: number;
  aspectRatio: number;
  bitmap: ImageBitmap | HTMLCanvasElement;
}

interface CacheEntry {
  key: string;
  pageNumber: number;
  rendered: RenderedPage;
  lastUsed: number;
}

/**
 * The picture format pages and thumbnails are saved in. JPEG, not WebP: a page takes 28 ms of
 * processor time to write instead of 338, and 14 ms to show again instead of 45. (Safari can't
 * write WebP at all: asked for it, it makes a PNG.) A page is about 0.7 MB instead of 0.4.
 */
const PICTURE_TYPE = 'image/jpeg';

function encodeCanvasThumbnail(canvas: HTMLCanvasElement, quality = 0.9): string {
  return canvas.toDataURL(PICTURE_TYPE, quality);
}

/** Same name PDF.js gives its own cancellations, so callers treat both alike. */
function renderCancelled(): Error {
  const err = new Error('Rendering cancelled: a newer resolution replaced it');
  err.name = 'RenderingCancelledException';
  return err;
}

/** Null for a canvas with nothing on it: what was drawn there may be lost (pictureCheck.ts). */
function canvasToBlobAsync(canvas: HTMLCanvasElement, quality = 0.88): Promise<Blob | null> {
  if (findEmpty([canvas])?.has(canvas)) return Promise.resolve(null);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), PICTURE_TYPE, quality);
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
  const type = PICTURE_TYPE;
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
    if ((full?.empty || thumb?.empty) && !(await isPageEmpty(doc, pageNumber))) throw new Error('Picture lost');
    const about = { key: `${scoreId}:${pageNumber}`, scoreId, pageNumber, updatedAt: Date.now(), checked: PICTURE_CHECK };
    if (full) putCachedPageRecord({ ...about, width, height, aspectRatio, blob: full.blob }).catch(() => undefined);
    if (thumb) putThumbRecord({ ...about, pxWidth, blob: thumb.blob }).catch(() => undefined);
    return thumb && thumb.blob;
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
            checked: PICTURE_CHECK,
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
              checked: PICTURE_CHECK,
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
              checked: PICTURE_CHECK,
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
                checked: PICTURE_CHECK,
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

/** Whether nothing is on a saved picture. */
async function isEmptyFile(blob: Blob): Promise<boolean> {
  try {
    const bitmap = await createImageBitmap(blob);
    const empty = findEmpty([bitmap])?.has(bitmap) ?? false;
    bitmap.close();
    return empty;
  } catch {
    return true;
  }
}

/** The space a page is given: it is drawn as wide as its shape allows inside it. */
export interface PageRoom {
  width: number;
  maxHeight: number;
}

/** The picture of a reader page on this screen (see readerPicture). */
export function readerPictureHere(cssWidth: number, aspectRatio: number): PictureSize {
  return readerPicture(cssWidth, aspectRatio, window.devicePixelRatio || 1);
}

/**
 * How much the page pictures in memory may take, all open scores together (bytes). iPadOS closes
 * a page that takes too much, and may freeze first. A page for an iPad is 14 to 22 MB. Browsers
 * that say the device has plenty get more (Safari never says).
 */
const PICTURE_BUDGET =
  typeof navigator !== 'undefined' && ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0) >= 8
    ? 512_000_000
    : 256_000_000;

const pictureBytes = (p: { width: number; height: number }) => p.width * p.height * 4;

/** Every engine there is: they share the budget. */
const engines = new Set<PdfRenderEngine>();

/** How good a picture is, across sizes: its width, unless it was drawn too coarsely for that. */
const pictureWorth = (p: { width: number; drawnWidth: number }) => Math.min(p.width, p.drawnWidth / 1.6);

/**
 * High-speed, low-battery PDF rasterizer with:
 * - Zero-copy GPU ImageBitmap caching (the pages around the one being read, within PICTURE_BUDGET)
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
  /** Reading the thumbnails saved on earlier visits, once asked for. */
  private thumbsFromDisk: Promise<void> | null = null;
  private activeMainRenders = 0;
  private inFlight = new Map<string, Promise<RenderedPage>>();
  private diskHydrateInFlight = new Map<number, Promise<RenderedPage | null>>();
  private diskCheckedPages = new Set<number>();
  /** How good the saved picture of each page is (see pictureWorth). */
  private savedWorth = new Map<number, number>();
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
  /** The pages the open score needs now, on screen and next to it, and their space. */
  private keep: { pages: Set<number>; room: PageRoom } | null = null;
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
  /** Pages of the file with nothing on them: their empty pictures are right. */
  private emptyPages = new Set<number>();
  /** Told when pictures in memory were lost, so the pages ahead are drawn again. */
  onPicturesLost: (() => void) | null = null;
  private stopWatching: () => void;

  constructor(scoreId: string | null = null) {
    this.scoreId = scoreId;
    engines.add(this);
    this.stopWatching = watchPictures({
      held: () =>
        [...this.cache.values()]
          .filter((e) => !this.emptyPages.has(e.pageNumber) && !this.isClosedBitmap(e.rendered.bitmap))
          .map((e) => e.rendered.bitmap),
      lost: (empty) => this.dropLost(empty),
    });
  }

  /** Lets go of pictures that have been emptied: their pages come from disk, or are drawn again. */
  private dropLost(empty: ReadonlySet<Picture>): void {
    for (const entry of [...this.cache.values()]) {
      if (!empty.has(entry.rendered.bitmap)) continue;
      this.cache.delete(entry.key);
      this.disposeBitmap(entry.rendered.bitmap);
      this.diskCheckedPages.delete(entry.pageNumber);
    }
    replaceDrawWorkers();
    this.onPicturesLost?.();
  }

  /** Whether the page itself has nothing on it, so an empty picture of it is right. */
  private async isPageEmpty(pageNumber: number): Promise<boolean> {
    if (this.emptyPages.has(pageNumber)) return true;
    if (this.destroyed || this.workerPages === 0) return false;
    const empty = await isPageEmpty(this.docKey, pageNumber);
    if (empty) this.emptyPages.add(pageNumber);
    return empty;
  }

  /** An encoded picture's file, or null if it is empty and its page isn't: never keep those. */
  private async realPicture(pageNumber: number, made: EncodedPicture | null): Promise<Blob | null> {
    if (!made) return null;
    if (!made.empty || (await this.isPageEmpty(pageNumber))) return made.blob;
    checkPictures();
    return null;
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

  private wantedPicture(pageNumber: number, room: PageRoom): PictureSize {
    const aspect = this.getCachedAspect(pageNumber);
    return readerPictureHere(computeFitCssWidth(room.width, room.maxHeight, aspect), aspect);
  }

  /** Whether this page's picture is as sharp as the screen shows it in this space. */
  isSharp(page: RenderedPage | null, room: PageRoom): boolean {
    return !!page && isSharpFor(page, this.wantedPicture(page.pageNumber, room));
  }

  /**
   * A score being saved in the background is opening: the reader's own from now on. The
   * draws under way of the pages it opens on go to the front, and no longer count as
   * drawn ahead, so they aren't cancelled as such.
   */
  takeOverForReader(shownPages: number[], room: PageRoom): void {
    this.background = false;
    for (const p of shownPages) {
      const key = this.cacheKey(p, room);
      this.prefetchTaskKeys.delete(key);
      this.activeRenderTasks.get(key)?.setPriority?.(0);
    }
  }

  private isClosedBitmap(bmp: ImageBitmap | HTMLCanvasElement): boolean {
    return typeof ImageBitmap !== 'undefined' && bmp instanceof ImageBitmap && bmp.width === 0;
  }

  /** This page's best picture in memory for this space: the one of that size, or the finest. */
  getCachedPage(pageNumber: number, room: PageRoom): RenderedPage | null {
    const key = this.cacheKey(pageNumber, room);
    const exact = this.cache.get(key);
    if (exact && !this.isClosedBitmap(exact.rendered.bitmap)) {
      exact.lastUsed = performance.now();
      return exact.rendered;
    }
    let best: CacheEntry | null = null;
    for (const entry of this.cache.values()) {
      if (entry.pageNumber === pageNumber && !this.isClosedBitmap(entry.rendered.bitmap)) {
        if (!best || pictureWorth(entry.rendered) > pictureWorth(best.rendered)) {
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

    const inRam = this.getCachedPage(pageNumber, { width: 600, maxHeight: Infinity });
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

        // Saved white by an older version (see pictureCheck.ts): drawn and saved again.
        const maybeEmpty = rec.checked !== PICTURE_CHECK && isSmallForPicture(rec.blob.size, rec.width * rec.height);
        if (this.destroyed || (maybeEmpty && (findEmpty([bitmap])?.has(bitmap) ?? true))) {
          this.disposeBitmap(bitmap);
          return null;
        }

        const rendered: RenderedPage = {
          pageNumber,
          width: rec.width,
          height: rec.height,
          drawnWidth: rec.drawnWidth ?? rec.width,
          aspectRatio: rec.aspectRatio,
          bitmap,
        };
        this.pageAspects.set(pageNumber, rec.aspectRatio);
        this.savedWorth.set(pageNumber, pictureWorth(rendered));

        this.keepInMemory(rendered);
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
    room: PageRoom,
    priority: 'urgent' | 'prefetch' = 'urgent',
    signal?: AbortSignal,
  ): Promise<RenderedPage> {
    if (this.destroyed) {
      throw new Error('PDF engine destroyed');
    }

    const key = this.cacheKey(pageNumber, room);

    // 1. Exact or adequately sharp RAM cache hit (zero re-render!)
    const exact = this.cache.get(key);
    if (exact && !this.isClosedBitmap(exact.rendered.bitmap)) {
      exact.lastUsed = performance.now();
      return exact.rendered;
    }

    const bestRam = this.getCachedPage(pageNumber, room);
    if (bestRam && this.isSharp(bestRam, room)) {
      return bestRam;
    }

    // 2. Fast disk cache hit (~3-8ms) — works even before PDF.js finishes loading!
    if (
      this.scoreId &&
      (!this.diskCheckedPages.has(pageNumber) || this.diskHydrateInFlight.has(pageNumber))
    ) {
      const fromDisk = await this.hydratePageFromDisk(pageNumber);
      if (fromDisk && this.isSharp(fromDisk, room)) {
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
      return this.renderPage(pageNumber, room, priority, signal);
    }

    if (priority === 'prefetch') {
      this.prefetchTaskKeys.add(key);
    }

    const promise = this.rasterizePage(pageNumber, room, key);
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
    this.thumbsFromDisk ??= getScoreThumbnails(this.scoreId).then(async (records) => {
      for (const rec of records) {
        const maybeEmpty = rec.checked !== PICTURE_CHECK && isSmallForPicture(rec.blob.size, 1.3 * rec.pxWidth ** 2);
        if (maybeEmpty && (await isEmptyFile(rec.blob))) continue;
        if (this.destroyed) return;
        const existing = this.thumbCache.get(rec.pageNumber);
        if (!existing || existing.pxWidth < rec.pxWidth) {
          const url = URL.createObjectURL(rec.blob);
          this.thumbBlobUrls.add(url);
          this.thumbCache.set(rec.pageNumber, { pxWidth: rec.pxWidth, url });
        }
      }
    });
    await this.thumbsFromDisk;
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
              checked: PICTURE_CHECK,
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
        const made = await this.encodeScaled(bestCached.bitmap, targetPxWidth, h, 0.87);
        const blob = await this.realPicture(pageNumber, made);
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
        const made = await encodeInWorker(drawn.bitmap, PICTURE_TYPE, 0.87);
        return commitBlob(await this.realPicture(pageNumber, made), drawn.width, null);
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
        const made = await encodeInWorker(drawn.bitmap, PICTURE_TYPE, 0.88);
        return blobToDataUrl(await this.realPicture(pageNumber, made));
      }
    }
    if (source && pageDrawingInWorkers()) {
      const h = Math.max(1, Math.round(pxWidth / Math.max(0.2, aspect)));
      const made = await this.encodeScaled(source, pxWidth, h, 0.88);
      const blob = await this.realPicture(pageNumber, made);
      if (blob) return blobToDataUrl(blob);
      if (made) return '';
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
    room: PageRoom,
    shownCount = 1,
  ): void {
    if (this.destroyed) return;
    const gen = ++this.prefetchGeneration;
    const shown = Math.max(1, shownCount);

    // As many as there is memory for, but always the spreads before and after this one. No more
    // are drawn ahead: they would push each other out, and be drawn again at every turn.
    const ahead: number[] = [];
    let bytes = 0;
    for (const p of pagesByPriority) {
      bytes += pictureBytes(this.wantedPicture(p, room));
      if (bytes > PICTURE_BUDGET && ahead.length >= 3 * shown) break;
      ahead.push(p);
    }
    this.keep = { pages: new Set(ahead), room };
    this.trimPictures();

    const wanted = (p: number) => !this.isSharp(this.getCachedPage(p, room), room);
    const queue = ahead.filter(wanted);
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

      const remaining = queue.filter(wanted);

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
          this.renderPage(p, room, 'prefetch').catch(() => undefined),
        );
        await this.whenShownPagesDrawn();
        if (this.destroyed || gen !== this.prefetchGeneration) return;
        await Promise.all([
          ...drawing,
          ...hot
            .filter((p) => !early.includes(p))
            .map((p) => this.renderPage(p, room, 'prefetch').catch(() => undefined)),
        ]);
      }
      for (let i = this.doc ? 0 : hot.length; i < hot.length; ) {
        await this.whenShownPagesDrawn();
        if (this.destroyed || gen !== this.prefetchGeneration) return;
        const batch = hot.slice(i, i + this.decoderCount());
        i += batch.length;
        await Promise.all(
          batch.map((p) => this.renderPage(p, room, 'prefetch').catch(() => undefined)),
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
        await this.renderPage(p, room, 'prefetch').catch(() => undefined);
      }
    };

    runPrefetch().catch(() => undefined);
  }

  /** The score was closed: only the pages it opens on stay in memory, so it opens at once again. */
  rest(): void {
    this.prefetchGeneration++;
    this.keep = null;
    if (!this.landingPages) return;
    const best = new Set(this.landingPages.map((p) => this.finestPicture(p)));
    for (const entry of [...this.cache.values()]) {
      if (!best.has(entry.rendered.bitmap)) this.forgetPicture(entry);
    }
  }

  /** Lets go of a picture. If its page is on disk, it is read from there next time. */
  private forgetPicture(entry: CacheEntry): void {
    this.cache.delete(entry.key);
    this.disposeBitmap(entry.rendered.bitmap);
    this.diskCheckedPages.delete(entry.pageNumber);
  }

  private keepInMemory(rendered: RenderedPage): void {
    const key = this.pictureKey(rendered);
    const entry = { key, pageNumber: rendered.pageNumber, rendered, lastUsed: performance.now() };
    this.cache.set(key, entry);
    this.trimPictures(entry);
  }

  /** Whether the open score needs this picture: a page it keeps, not at a size no longer shown. */
  private isNeeded({ key, pageNumber }: CacheEntry): boolean {
    if (!this.keep?.pages.has(pageNumber)) return false;
    const now = this.cacheKey(pageNumber, this.keep.room);
    return key === now || !this.cache.has(now);
  }

  /**
   * Brings the pictures of all scores within PICTURE_BUDGET, those not used for longest first.
   * What the open score needs now stays, and so does `added`, which has only just come.
   */
  private trimPictures(added?: CacheEntry): void {
    let bytes = 0;
    const others: Array<{ engine: PdfRenderEngine; entry: CacheEntry }> = [];
    for (const engine of engines) {
      for (const entry of engine.cache.values()) {
        bytes += pictureBytes(entry.rendered);
        if (entry !== added && !engine.isNeeded(entry)) others.push({ engine, entry });
      }
    }
    if (bytes <= PICTURE_BUDGET) return;
    others.sort((a, b) => a.entry.lastUsed - b.entry.lastUsed);
    for (const { engine, entry } of others) {
      if (bytes <= PICTURE_BUDGET) return;
      bytes -= pictureBytes(entry.rendered);
      engine.forgetPicture(entry);
    }
  }

  destroy(): void {
    this.destroyed = true;
    engines.delete(this);
    this.stopWatching();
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
    this.keep = null;
    this.thumbInFlight.clear();
    for (const url of this.thumbBlobUrls) {
      URL.revokeObjectURL(url);
    }
    this.thumbBlobUrls.clear();
    this.thumbCache.clear();
    this.thumbsFromDisk = null;
    this.pageAspects.clear();
    this.emptyPages.clear();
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

  private cacheKey(pageNumber: number, room: PageRoom): string {
    return this.pictureKey({ pageNumber, ...this.wantedPicture(pageNumber, room) });
  }

  private pictureKey(p: { pageNumber: number; width: number; drawnWidth: number }): string {
    return `${p.pageNumber}@${p.width}/${p.drawnWidth}`;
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
      if (!best || (this.savedWorth.get(p) ?? 0) >= pictureWorth(best) * 0.92) continue;
      await this.savePageToDisk(scoreId, best);
      if (this.destroyed || this.landingPages !== pages) return;
    }
    for (const p of [...this.savedWorth.keys()]) {
      if (!pages.includes(p)) this.savedWorth.delete(p);
    }
    await keepOnlyCachedPages(scoreId, pages);
  }

  /** This page's best drawn picture that is a normal page size, not a zoomed one. */
  private bestSavablePage(pageNumber: number): RenderedPage | null {
    let best: RenderedPage | null = null;
    for (const entry of this.cache.values()) {
      const r = entry.rendered;
      if (r.pageNumber !== pageNumber || this.isClosedBitmap(r.bitmap)) continue;
      if (r.width < 320 || r.width > MAX_SAVED_PAGE_WIDTH) continue;
      if (!best || pictureWorth(r) > pictureWorth(best)) best = r;
    }
    return best;
  }

  private async savePageToDisk(scoreId: string, rendered: RenderedPage): Promise<void> {
    const made = await this.encodeScaled(rendered.bitmap, rendered.width, rendered.height, 0.92);
    if (made) {
      const fromWorker = await this.realPicture(rendered.pageNumber, made);
      if (fromWorker && !this.destroyed) await this.keepOnDisk(scoreId, rendered, fromWorker);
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
    this.savedWorth.set(rendered.pageNumber, pictureWorth(rendered));
    await putCachedPageRecord({
      key: `${scoreId}:${rendered.pageNumber}`,
      scoreId,
      pageNumber: rendered.pageNumber,
      width: rendered.width,
      height: rendered.height,
      drawnWidth: rendered.drawnWidth,
      aspectRatio: rendered.aspectRatio,
      blob,
      updatedAt: Date.now(),
      checked: PICTURE_CHECK,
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
    // Made on an earlier visit, perhaps: then it isn't made again.
    void this.hydrateThumbnailsFromDisk()
      .catch(() => undefined)
      // The read may end in the middle of a page turn: wait for a quiet moment again.
      .then(() => {
        if (!this.thumbCache.has(rendered.pageNumber)) whenIdle(() => this.makeThumbnail(scoreId, rendered), 600);
      });
  }

  private makeThumbnail(scoreId: string, rendered: RenderedPage): void {
    if (this.destroyed || this.isClosedBitmap(rendered.bitmap) || this.thumbCache.has(rendered.pageNumber)) return;
    const thumbW = Math.min(380, rendered.width);
    const thumbH = Math.max(1, Math.round(thumbW / Math.max(0.2, rendered.aspectRatio)));
    if (pageDrawingInWorkers()) {
      void this.encodeScaled(rendered.bitmap, thumbW, thumbH, 0.86).then(async (made) => {
        const tBlob = await this.realPicture(rendered.pageNumber, made);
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
    void canvasToBlobAsync(tc, 0.86).then((tBlob) => {
      tc.width = 0;
      tc.height = 0;
      if (tBlob) this.keepThumbnail(scoreId, rendered.pageNumber, thumbW, tBlob);
    });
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
      checked: PICTURE_CHECK,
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
    room: PageRoom,
    key: string,
  ): Promise<RenderedPage> {
    if (!this.doc && this.workerPages > 0) {
      try {
        return await this.rasterizeInWorker(pageNumber, room, key);
      } catch (err) {
        // A worker that could not start: draw here instead from now on.
        if ((err as Error)?.message !== 'Drawing worker unavailable' || this.destroyed || !this.bytes) throw err;
        await this.loadMainDocument(this.bytes);
      }
    }
    if (!this.doc) throw new Error('PDF document not loaded');
    const decoder = await this.takeDecoder();
    try {
      return await this.rasterizeWith(decoder.doc, pageNumber, room, key);
    } finally {
      if (decoder.lane) decoder.lane.busy--;
      else this.mainBusy--;
      this.trimLanes();
    }
  }

  private async rasterizeInWorker(
    pageNumber: number,
    room: PageRoom,
    key: string,
    again = false,
  ): Promise<RenderedPage> {
    const returnsBefore = returnCount();
    const priority: DrawPriority = this.background ? 2 : this.prefetchTaskKeys.has(key) ? 1 : 0;
    const handle: DrawHandle = drawInWorker(
      this.docKey,
      pageNumber,
      {
        kind: 'reader',
        cssWidth: room.width,
        maxCssHeight: room.maxHeight,
        dpr: window.devicePixelRatio || 1,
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
    // Folio was away while it was drawn: it may have been emptied half way.
    if (!again && returnCount() !== returnsBefore && findEmpty([picture.bitmap])?.size) {
      picture.bitmap.close();
      replaceDrawWorkers();
      return this.rasterizeInWorker(pageNumber, room, key, true);
    }
    return this.keepRendered(
      {
        pageNumber,
        width: picture.width,
        height: picture.height,
        drawnWidth: picture.drawnWidth,
        aspectRatio: picture.aspectRatio,
        bitmap: picture.bitmap,
      },
    );
  }

  /** Whether parts of zoomed pages can be drawn: only the drawing workers do that. */
  get drawsParts(): boolean {
    return pageDrawingInWorkers() && !this.doc;
  }

  /**
   * These pages are about to be zoomed: the workers read them while the fingers still move, so
   * that only painting them is left when they lift.
   */
  prepareZoom(pages: number[]): void {
    if (this.drawsParts && this.hasDocument() && !this.destroyed) prepareInWorkers(this.docKey, pages);
  }

  /** The finest picture of a page in memory, to stand in while a part of it is drawn. */
  finestPicture(pageNumber: number): ImageBitmap | HTMLCanvasElement | null {
    let best: RenderedPage | null = null;
    for (const { rendered } of this.cache.values()) {
      if (rendered.pageNumber !== pageNumber || this.isClosedBitmap(rendered.bitmap)) continue;
      if (!best || pictureWorth(rendered) > pictureWorth(best)) best = rendered;
    }
    return best?.bitmap ?? null;
  }

  /** A part of a zoomed page, in the screen's own pixels. The caller closes the picture. */
  async drawPart(pageNumber: number, part: PagePart, signal: AbortSignal): Promise<ImageBitmap> {
    if (!this.hasDocument()) await this.loadPromise;
    if (!this.drawsParts || this.destroyed) throw new Error('Parts of pages cannot be drawn');
    if (signal.aborted) throw renderCancelled();
    const { pageWidth, x, y, width, height } = part;
    const handle = drawInWorker(this.docKey, pageNumber, { kind: 'part', pageWidth, x, y, width, height }, 0);
    signal.addEventListener('abort', handle.cancel, { once: true });
    this.activeMainRenders++;
    try {
      return (await handle.promise).bitmap;
    } finally {
      signal.removeEventListener('abort', handle.cancel);
      this.activeMainRenders = Math.max(0, this.activeMainRenders - 1);
      if (this.activeMainRenders === 0) this.releaseShownPagesWaiters();
    }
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
  ): Promise<EncodedPicture | null> {
    if (!pageDrawingInWorkers()) return null;
    try {
      const same = source.width === width && source.height === height;
      const copy = await createImageBitmap(
        source,
        same ? {} : { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' },
      );
      return await encodeInWorker(copy, PICTURE_TYPE, quality);
    } catch {
      return null;
    }
  }

  private async rasterizeWith(
    doc: PDFDocumentProxy,
    pageNumber: number,
    room: PageRoom,
    key: string,
  ): Promise<RenderedPage> {
    const page = await doc.getPage(pageNumber);
    // Everyone who wanted this resolution gave up while the page was loading
    if (!this.renderWaiters.has(key)) throw renderCancelled();
    const baseVp = page.getViewport({ scale: 1 });
    const aspectRatio = baseVp.width / Math.max(1, baseVp.height);
    this.pageAspects.set(pageNumber, aspectRatio);

    const wanted = this.wantedPicture(pageNumber, room);
    const { width, height, drawnWidth } = wanted;
    const shrink = drawnWidth / width;
    const vp = page.getViewport({ scale: drawnWidth / Math.max(1, baseVp.width) });

    let canvas = document.createElement('canvas');
    canvas.width = width * shrink;
    canvas.height = height * shrink;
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

    if (shrink > 1) {
      const small = document.createElement('canvas');
      small.width = width;
      small.height = height;
      const smallCtx = small.getContext('2d', { alpha: false });
      if (!smallCtx) throw new Error('Canvas 2D context unavailable');
      smallCtx.imageSmoothingQuality = 'high';
      smallCtx.drawImage(canvas, 0, 0, width, height);
      canvas.width = 0;
      canvas.height = 0;
      canvas = small;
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
        width,
        height,
        drawnWidth,
        aspectRatio,
        bitmap,
      },
    );
  }

  /** A freshly drawn page into the memory cache (and on to disk and thumbnails). */
  private keepRendered(rendered: RenderedPage): RenderedPage {
    if (!this.destroyed) {
      this.keepInMemory(rendered);
      this.afterRender(rendered);
    } else {
      this.disposeBitmap(rendered.bitmap);
    }

    return rendered;
  }
}

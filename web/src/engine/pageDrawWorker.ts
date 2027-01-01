/// <reference lib="webworker" />
/**
 * Draws score pages off the main thread. PDF.js runs whole inside this worker (reading the
 * file and painting it onto an OffscreenCanvas), so a page being drawn never holds up a
 * frame, a tap or a page turn, and several workers draw pages side by side at once.
 * The finished picture goes back as an ImageBitmap, handed over without a copy.
 */
import { drawsLargeScans, takeLargeScans } from './largeScans';
import { isOneColor, isSmallForPicture } from './pictureCheck';
import { computeFitCssWidth, readerPicture } from './pixelSize';

type PdfjsModule = typeof import('pdfjs-dist');
type PdfDoc = Awaited<ReturnType<PdfjsModule['getDocument']>['promise']>;

export type DrawSize =
  /** As wide as fits `cssWidth` × `maxCssHeight`: the page's shape is only known here. */
  | { kind: 'reader'; cssWidth: number; maxCssHeight: number; dpr: number }
  | { kind: 'exact'; pxWidth: number }
  /** Only this part of a page that is `pageWidth` wide (see pagePart.ts). */
  | { kind: 'part'; pageWidth: number; x: number; y: number; width: number; height: number };

export type ToDrawWorker =
  | { t: 'init'; options: Record<string, unknown>; workerSrc: string }
  | { t: 'open'; doc: string; bytes: Uint8Array }
  | { t: 'draw'; req: number; doc: string; page: number; size: DrawSize }
  /** Reads a page that is about to be drawn, and keeps it ready. */
  | { t: 'prepare'; doc: string; page: number }
  | { t: 'encode'; req: number; bitmap: ImageBitmap; type: string; quality: number }
  | { t: 'picture'; req: number; file: Blob; maxPixels: number }
  | { t: 'isEmpty'; req: number; doc: string; page: number }
  | { t: 'cancel'; req: number }
  | { t: 'close'; doc: string };

export type FromDrawWorker =
  | { t: 'ready'; ok: boolean }
  | { t: 'opened'; doc: string; numPages: number }
  | { t: 'openFailed'; doc: string; message: string }
  | {
      t: 'drawn';
      req: number;
      bitmap: ImageBitmap;
      width: number;
      height: number;
      /** How wide it was drawn before it was shrunk (see readerPicture). */
      drawnWidth: number;
      aspectRatio: number;
    }
  /** `empty`: nothing at all is on the picture. */
  | { t: 'encoded'; req: number; blob: Blob | null; empty: boolean }
  | { t: 'looked'; req: number; empty: boolean }
  | { t: 'failed'; req: number; cancelled: boolean; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const realPostMessage = scope.postMessage.bind(scope);
const post = (msg: FromDrawWorker, transfer: Transferable[] = []) => realPostMessage(msg, transfer);

let pdfjs: PdfjsModule | null = null;
let docOptions: Record<string, unknown> = {};
const docs = new Map<string, Promise<PdfDoc>>();
const cancelled = new Set<number>();
/** Draws begun and not yet answered (a cancel for any other is too late, and is dropped). */
const live = new Set<number>();
const running = new Map<number, { cancel(): void }>();

/** A canvas maker for PDF.js's own scratch canvases (patterns, masks), with no document. */
class OffscreenCanvasFactory {
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
    return { canvas, context: drawsLargeScans(canvas.getContext('2d', { willReadFrequently: true })) };
  }
  reset(pair: { canvas: OffscreenCanvas }, width: number, height: number) {
    pair.canvas.width = Math.max(1, width);
    pair.canvas.height = Math.max(1, height);
  }
  destroy(pair: { canvas: OffscreenCanvas | null; context: unknown }) {
    if (pair.canvas) {
      pair.canvas.width = 0;
      pair.canvas.height = 0;
    }
    pair.canvas = null;
    pair.context = null;
  }
}

/** PDF.js's no-op filter maker (transfer maps need SVG filters, which a worker has not). */
class NoFilterFactory {
  addFilter() {
    return 'none';
  }
  addHCMFilter() {
    return 'none';
  }
  addAlphaFilter() {
    return 'none';
  }
  addLuminosityFilter() {
    return 'none';
  }
  addHighlightHCMFilter() {
    return 'none';
  }
  destroy() {}
}

async function init(options: Record<string, unknown>, workerSrc: string): Promise<boolean> {
  if (typeof OffscreenCanvas === 'undefined') return false;
  const probe = new OffscreenCanvas(1, 1).getContext('2d');
  if (!probe) return false;
  if (typeof Worker === 'undefined') {
    // No workers inside workers here: PDF.js's reading half runs on this thread. Imported
    // with postMessage hidden, or it would take over this worker's messages as its own.
    // (On a worker's global object postMessage is its own property: put back, not deleted.)
    const own = scope as unknown as { postMessage?: unknown };
    const realPost = own.postMessage;
    own.postMessage = undefined;
    try {
      // @ts-expect-error -- PDF.js ships no types for its worker build
      await import('pdfjs-dist/build/pdf.worker.min.mjs');
    } finally {
      own.postMessage = realPost;
    }
  }
  pdfjs = await import('pdfjs-dist');
  // Otherwise it reads in a worker of its own, as on the page: the next part of a page is
  // read while this thread paints the last, rather than one after the other.
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  const fonts = (scope as unknown as { fonts?: FontFaceSet }).fonts;
  docOptions = {
    ...options,
    useWorkerFetch: true,
    // Decoded scans stay plain pixels in memory, ready for the in-memory canvas below. (As
    // pictures on the graphics chip, every one would have to be read back to be drawn.)
    isOffscreenCanvasSupported: false,
    CanvasFactory: OffscreenCanvasFactory,
    FilterFactory: NoFilterFactory,
    // Embedded fonts load into this worker's own font set; without one, glyphs are drawn
    // as outlines, which looks the same.
    ...(fonts ? { ownerDocument: { fonts } } : { disableFontFace: true }),
  };
  return true;
}

let ready: Promise<boolean> = Promise.resolve(false);

type PdfPage = Awaited<ReturnType<PdfDoc['getPage']>>;

/**
 * The page being zoomed, kept as PDF.js read it: its drawing commands and unpacked scans. Every
 * step of the zoom, and every part moved to, is then only painted, not read all over again.
 */
let kept: { doc: string; page: PdfPage; timer: number } | null = null;
/** Let go of this long after it was last drawn. */
const KEEP_MS = 60_000;
/** The most its scans may take (a phone photo is 36 MB). Larger ones go as soon as they are drawn. */
const KEEP_BYTES = 40_000_000;
/** A larger one that was read for a zoom that never came. */
const KEEP_LARGE_MS = 5_000;

function scanBytes(page: PdfPage): number {
  let bytes = 0;
  for (const [, object] of page.objs as Iterable<[string, { data?: ArrayLike<number> & { byteLength?: number } } | null]>) {
    bytes += object?.data?.byteLength ?? 0;
  }
  return bytes;
}

function letGo(): void {
  if (!kept) return;
  clearTimeout(kept.timer);
  const { page } = kept;
  kept = null;
  page.cleanup();
}

/** Keeps this page from now on, in place of the one before. */
function keep(doc: string, page: PdfPage, ms = KEEP_MS): void {
  if (kept?.page !== page) letGo();
  if (kept) clearTimeout(kept.timer);
  kept = { doc, page, timer: scope.setTimeout(letGo, ms) };
}

/** A page is done with for now: what was read of it goes, unless it is the one kept. */
function doneWith(doc: string, page: PdfPage): void {
  if (kept?.page !== page) page.cleanup();
  else if (scanBytes(page) > KEEP_BYTES) letGo();
  else keep(doc, page);
}

async function prepare(docId: string, pageNumber: number): Promise<void> {
  const doc = await docs.get(docId);
  const page = await doc?.getPage(pageNumber);
  if (!page || !docs.has(docId)) return;
  keep(docId, page);
  takeLargeScans(page, pdfjs!.OPS);
  // PDF.js reads a page only to draw it: this draws nothing, and leaves it read.
  const canvas = new OffscreenCanvas(1, 1);
  await page.render({
    canvas: canvas as unknown as HTMLCanvasElement,
    canvasContext: canvas.getContext('2d') as unknown as CanvasRenderingContext2D,
    viewport: page.getViewport({ scale: 0.001 }),
    operationsFilter: () => false,
  }).promise;
  if (kept?.page === page && scanBytes(page) > KEEP_BYTES) keep(docId, page, KEEP_LARGE_MS);
}

async function draw(req: number, docId: string, pageNumber: number, size: DrawSize): Promise<void> {
  const doc = await docs.get(docId);
  if (!doc) throw new Error('Document not open');
  if (cancelled.has(req)) throw cancelError();
  const page = await doc.getPage(pageNumber);
  if (size.kind === 'part') keep(docId, page);
  try {
    if (cancelled.has(req)) throw cancelError();
    const base = page.getViewport({ scale: 1 });
    const aspectRatio = base.width / Math.max(1, base.height);
    let drawnWidth: number;
    let shrink = 1;
    let height: number;
    let partWidth: number | null = null;
    if (size.kind === 'part') {
      drawnWidth = size.pageWidth;
      partWidth = size.width;
      height = size.height;
    } else if (size.kind === 'exact') {
      // A very long page narrower, so its picture stays one an iPad can hold.
      drawnWidth = Math.min(size.pxWidth, Math.floor(Math.sqrt(12_000_000 * aspectRatio)));
      height = Math.max(1, Math.round(drawnWidth / aspectRatio));
    } else {
      const fit = computeFitCssWidth(size.cssWidth, size.maxCssHeight, aspectRatio);
      const picture = readerPicture(fit, aspectRatio, size.dpr);
      drawnWidth = picture.drawnWidth;
      shrink = picture.drawnWidth / picture.width;
      height = picture.height;
    }
    const vp = page.getViewport({
      scale: drawnWidth / Math.max(1, base.width),
      ...(size.kind === 'part' ? { offsetX: -size.x, offsetY: -size.y } : {}),
    });
    const width = partWidth ?? Math.max(1, Math.round(drawnWidth / shrink));
    const canvas = new OffscreenCanvas(width * shrink, height * shrink);
    // Drawn on the graphics chip, like a page canvas: scans are shrunk there, and the
    // finished picture stays there, ready for the screen with no copy.
    const ctx = drawsLargeScans(canvas.getContext('2d', { alpha: false }));
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    takeLargeScans(page, pdfjs!.OPS);
    // For scans, which PDF.js shrinks on to the page.
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const task = page.render({
      canvas: canvas as unknown as HTMLCanvasElement,
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport: vp,
    });
    running.set(req, task);
    try {
      await task.promise;
    } finally {
      running.delete(req);
    }
    let done = canvas;
    if (shrink > 1) {
      done = new OffscreenCanvas(width, height);
      const small = done.getContext('2d', { alpha: false });
      if (!small) throw new Error('Canvas 2D context unavailable');
      small.imageSmoothingQuality = 'high';
      small.drawImage(canvas, 0, 0, width, height);
      canvas.width = 0;
      canvas.height = 0;
    }
    const bitmap = done.transferToImageBitmap();
    post(
      { t: 'drawn', req, bitmap, width, height, drawnWidth, aspectRatio },
      [bitmap],
    );
  } finally {
    doneWith(docId, page);
  }
}

/** A picture to a file (a page to save, a thumbnail): the encoding off the main thread. */
async function encode(req: number, bitmap: ImageBitmap, type: string, quality: number): Promise<void> {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    // On paper: a see-through picture would come out black as a JPEG.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type, quality });
    // The file's size says it for nearly every page; only the few others are looked through.
    const empty =
      isSmallForPicture(blob.size, canvas.width * canvas.height) &&
      isOneColor(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
    canvas.width = 0;
    canvas.height = 0;
    post({ t: 'encoded', req, blob, empty });
  } catch {
    bitmap.close();
    post({ t: 'encoded', req, blob: null, empty: false });
  }
}

/**
 * Whether a page really has nothing on it, for when its picture hasn't. Drawn small and in
 * ordinary memory, which can't be emptied like the graphics chip's.
 */
async function isPageEmpty(docId: string, pageNumber: number): Promise<boolean> {
  const page = await (await docs.get(docId))!.getPage(pageNumber);
  try {
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: Math.min(400 / base.width, 2000 / base.height) });
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(vp.width)), Math.max(1, Math.round(vp.height)));
    const ctx = drawsLargeScans(canvas.getContext('2d', { alpha: false, willReadFrequently: true }))!;
    takeLargeScans(page, pdfjs!.OPS);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      canvas: canvas as unknown as HTMLCanvasElement,
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport: vp,
    }).promise;
    return isOneColor(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
  } finally {
    doneWith(docId, page);
  }
}

/** A picture file of any kind as a JPEG on white, the right way up, no bigger than asked. */
async function pictureToJpeg(req: number, file: Blob, maxPixels: number): Promise<void> {
  try {
    const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, Math.sqrt(maxPixels / (picture.width * picture.height)));
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.floor(picture.width * scale)),
      Math.max(1, Math.floor(picture.height * scale)),
    );
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    post({ t: 'encoded', req, blob: await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 }), empty: false });
  } catch {
    post({ t: 'encoded', req, blob: null, empty: false });
  }
}

function cancelError(): Error {
  const err = new Error('Rendering cancelled');
  err.name = 'RenderingCancelledException';
  return err;
}

scope.onmessage = (event: MessageEvent<ToDrawWorker>) => {
  const msg = event.data;
  // PDF.js's own messages (it shares this thread) are not ours.
  if (!msg || typeof msg !== 'object' || !('t' in msg)) return;
  switch (msg.t) {
    case 'init':
      ready = init(msg.options, msg.workerSrc).catch(() => false);
      ready.then((ok) => post({ t: 'ready', ok }));
      return;
    case 'open': {
      const opening = ready.then((ok) => {
        if (!ok || !pdfjs) throw new Error('Drawing worker unavailable');
        return pdfjs.getDocument({ ...docOptions, data: msg.bytes }).promise;
      });
      docs.set(msg.doc, opening);
      opening.then(
        (doc) => post({ t: 'opened', doc: msg.doc, numPages: doc.numPages }),
        (err: unknown) => {
          docs.delete(msg.doc);
          post({ t: 'openFailed', doc: msg.doc, message: String((err as Error)?.message ?? err) });
        },
      );
      return;
    }
    case 'draw':
      live.add(msg.req);
      draw(msg.req, msg.doc, msg.page, msg.size).catch((err: unknown) => {
        const e = err as Error;
        // What went wrong may be in what was read of the page: the next draw starts afresh.
        if (e?.name !== 'RenderingCancelledException') letGo();
        post({
          t: 'failed',
          req: msg.req,
          cancelled: cancelled.has(msg.req) || e?.name === 'RenderingCancelledException',
          message: String(e?.message ?? err),
        });
      }).finally(() => {
        live.delete(msg.req);
        cancelled.delete(msg.req);
      });
      return;
    case 'prepare':
      // Nothing waits for it. If the page can't be read, the draw tries again, and says so.
      prepare(msg.doc, msg.page).catch(letGo);
      return;
    case 'encode':
      void encode(msg.req, msg.bitmap, msg.type, msg.quality);
      return;
    case 'picture':
      void pictureToJpeg(msg.req, msg.file, msg.maxPixels);
      return;
    case 'isEmpty':
      isPageEmpty(msg.doc, msg.page)
        .catch(() => false)
        .then((empty) => post({ t: 'looked', req: msg.req, empty }));
      return;
    case 'cancel':
      if (!live.has(msg.req)) return;
      cancelled.add(msg.req);
      running.get(msg.req)?.cancel();
      return;
    case 'close': {
      const doc = docs.get(msg.doc);
      docs.delete(msg.doc);
      if (kept?.doc === msg.doc) letGo();
      doc?.then((d) => d.destroy()).catch(() => undefined);
      return;
    }
  }
};

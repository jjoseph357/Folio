/**
 * The page-drawing workers (pageDrawWorker.ts): up to one per spare core, shared by every
 * open score. Pages wait here, the ones on screen first, and go to whichever worker is
 * free, so pages side by side draw at once and the main thread only shows the results.
 *
 * Workers start when first needed and stop after a minute with nothing to draw, so a
 * resting app holds no extra threads or file copies. While a score is open, one for each page
 * on screen stays: starting one and reading the file again costs more than the page it draws,
 * and a slow page can last longer than a minute. A waiting worker uses no processor time.
 */
import type { DrawSize, FromDrawWorker, ToDrawWorker } from './pageDrawWorker';

export interface DrawnPicture {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  drawnWidth: number;
  aspectRatio: number;
}

/** Lower draws first: 0 = on screen now, 1 = the reader's next pages, 2 = background. */
export type DrawPriority = 0 | 1 | 2;

interface Job {
  req: number;
  /** The score file it needs (a draw), or null (an encode). */
  doc: string | null;
  /** The page it draws. */
  page?: number;
  /** Whether the worker keeps that page ready afterwards, as it will be drawn again. */
  keeps?: boolean;
  priority: DrawPriority;
  seq: number;
  message: () => { msg: ToDrawWorker; transfer: Transferable[] };
  settle: (msg: FromDrawWorker) => void;
  reject: (e: Error) => void;
  worker: DrawWorker | null;
}

interface DrawWorker {
  worker: Worker;
  ok: Promise<boolean>;
  /** Documents this worker has been sent, each resolving with its page count once read (null if it could not). */
  opened: Map<string, Promise<number | null>>;
  openDone: Map<string, (n: number | null) => void>;
  job: Job | null;
  /** The page it was last told to keep ready, being zoomed (see pageKey). */
  kept: string | null;
}

const IDLE_STOP_MS = 60_000;
/** A score left open on the stand, untouched for this long, lets go of its workers too. */
const READER_STOP_MS = 600_000;
/** PDF.js's reading worker, for each drawing worker to start one of its own. */
const PDFJS_WORKER_SRC = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;

let supported: boolean | null = null;
let workers: DrawWorker[] = [];
let queue: Job[] = [];
const byReq = new Map<number, Job>();
const docBytes = new Map<string, Uint8Array>();
let nextReq = 1;
let nextSeq = 1;
let idleTimer: number | null = null;
let options: Record<string, unknown> = {};
/** Pages on screen in the open score; 0 in the library. */
let readerPages = 0;
/** The file drawn from last. */
let lastDoc: string | null = null;

/** Can this browser draw pages in workers? (OffscreenCanvas with 2D: Safari 16.4+, Chrome.) */
export function pageDrawingInWorkers(): boolean {
  if (supported === null) {
    supported =
      typeof Worker !== 'undefined' &&
      typeof OffscreenCanvas !== 'undefined' &&
      typeof OffscreenCanvas.prototype.transferToImageBitmap === 'function' &&
      (() => {
        try {
          return !!new OffscreenCanvas(1, 1).getContext('2d');
        } catch {
          return false;
        }
      })();
  }
  return supported;
}

/** PDF.js options the workers load documents with (absolute URLs: a worker has no page base). */
export function configurePageDrawing(docOptions: Record<string, string | boolean>): void {
  const abs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(docOptions)) {
    abs[k] = typeof v === 'string' && v.endsWith('/') ? new URL(v, location.href).href : v;
  }
  options = abs;
}

export function maxDrawWorkers(): number {
  const cores = navigator.hardwareConcurrency || 4;
  return Math.max(1, Math.min(4, cores - 1));
}

/** Tells the workers how many pages the open score shows at once (0: none is open). */
export function setReaderPages(count: number): void {
  readerPages = count;
  if (count > 0) document.addEventListener('visibilitychange', stopSoonIfHidden);
  pump();
}

/** Behind another app, waiting workers go after the usual minute, whatever is open. */
function stopSoonIfHidden(): void {
  if (!document.hidden || idleTimer === null) return;
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => stopIdleWorkers(0), IDLE_STOP_MS);
}

/**
 * How many workers may run for this. Pages on screen get as many as there are; pages drawn
 * ahead make do with one for each page on screen and one for each page after it, as every
 * worker more has to start PDF.js and read the whole file for itself.
 */
function workersFor(priority: DrawPriority): number {
  return priority === 0 ? maxDrawWorkers() : Math.min(maxDrawWorkers(), Math.max(2, 2 * readerPages));
}

function spawn(): DrawWorker {
  const worker = new Worker(new URL('./pageDrawWorker.ts', import.meta.url), { type: 'module' });
  let ready!: (ok: boolean) => void;
  const w: DrawWorker = { worker, ok: new Promise((r) => (ready = r)), opened: new Map(), openDone: new Map(), job: null, kept: null };
  worker.onmessage = (event: MessageEvent<FromDrawWorker>) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || !('t' in msg)) return;
    if (msg.t === 'ready') {
      ready(msg.ok);
      if (!msg.ok) {
        supported = false;
        failEverything(w);
      }
      return;
    }
    if (msg.t === 'opened' || msg.t === 'openFailed') {
      w.openDone.get(msg.doc)?.(msg.t === 'opened' ? msg.numPages : null);
      w.openDone.delete(msg.doc);
      if (msg.t === 'openFailed') w.opened.delete(msg.doc);
      stopIfReplaced(w);
      return;
    }
    const job = byReq.get(msg.req);
    byReq.delete(msg.req);
    if (w.job?.req === msg.req) w.job = null;
    if (job) {
      job.settle(msg);
    } else if (msg.t === 'drawn') {
      msg.bitmap.close();
    }
    stopIfReplaced(w);
    pump();
  };
  worker.onerror = () => {
    ready(false);
    supported = false;
    failEverything(w);
  };
  const init: ToDrawWorker = { t: 'init', options, workerSrc: PDFJS_WORKER_SRC };
  worker.postMessage(init);
  workers.push(w);
  return w;
}

/** A worker that could not start: its work, and everything waiting, is refused (callers draw on the main thread). */
function failEverything(w: DrawWorker): void {
  w.worker.terminate();
  workers = workers.filter((x) => x !== w);
  const jobs = [...queue, ...(w.job ? [w.job] : [])];
  queue = [];
  w.job = null;
  for (const job of jobs) {
    byReq.delete(job.req);
    job.reject(new Error('Drawing worker unavailable'));
  }
  settleOpens(w);
}

function settleOpens(w: DrawWorker): void {
  for (const done of w.openDone.values()) done(null);
  w.openDone.clear();
  w.opened.clear();
}

function cancelError(): Error {
  const err = new Error('Rendering cancelled: a newer resolution replaced it');
  err.name = 'RenderingCancelledException';
  return err;
}

function send(w: DrawWorker, msg: ToDrawWorker, transfer: Transferable[] = []): void {
  w.worker.postMessage(msg, transfer);
}

function ensureDocIn(w: DrawWorker, doc: string): Promise<number | null> | null {
  const had = w.opened.get(doc);
  if (had) return had;
  const bytes = docBytes.get(doc);
  if (!bytes) return null;
  const copy = bytes.slice();
  send(w, { t: 'open', doc, bytes: copy }, [copy.buffer]);
  const opened = new Promise<number | null>((resolve) => w.openDone.set(doc, resolve));
  w.opened.set(doc, opened);
  return opened;
}

const pageKey = (doc: string, page: number) => `${page} ${doc}`;

/**
 * The free worker to give this to: the one that has the page ready; else one that has the score,
 * leaving alone those that keep a page ready for a zoom, if there are others.
 */
function freeWorker(doc: string | null, page?: number): DrawWorker | undefined {
  const key = doc !== null && page !== undefined ? pageKey(doc, page) : null;
  const worth = (w: DrawWorker) =>
    (key !== null && w.kept === key ? 4 : 0) + (doc !== null && w.opened.has(doc) ? 2 : 0) + (w.kept === null ? 1 : 0);
  let best: DrawWorker | undefined;
  for (const w of workers) if (!w.job && (!best || worth(w) > worth(best))) best = w;
  return best;
}

/**
 * These pages are about to be zoomed: each is read now, by a worker of its own, which then has it
 * ready to be drawn at any size.
 */
export function prepareInWorkers(doc: string, pages: number[]): void {
  if (!pageDrawingInWorkers() || !docBytes.has(doc)) return;
  const keys = new Set(pages.map((p) => pageKey(doc, p)));
  for (const w of workers) if (w.kept !== null && !keys.has(w.kept)) w.kept = null;
  for (const page of pages) {
    const key = pageKey(doc, page);
    let w = workers.find((x) => x.kept === key) ?? freeWorker(doc, page);
    // One that keeps another of these pages is not free for this one.
    if (!w || (w.kept !== null && w.kept !== key)) w = workers.length < maxDrawWorkers() ? spawn() : undefined;
    if (!w || !ensureDocIn(w, doc)) continue;
    w.kept = key;
    send(w, { t: 'prepare', doc, page });
  }
  pump();
}

function pump(): void {
  if (idleTimer !== null) {
    window.clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (!pageDrawingInWorkers()) return;
  queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
  while (queue.length) {
    const job = queue[0];
    let w = freeWorker(job.doc, job.page) ?? (workers.length < workersFor(job.priority) ? spawn() : null);
    if (!w) break;
    queue.shift();
    if (job.doc !== null && !ensureDocIn(w, job.doc)) {
      byReq.delete(job.req);
      job.reject(new Error('PDF document not loaded'));
      continue;
    }
    if (job.doc !== null) lastDoc = job.doc;
    if (job.keeps) w.kept = pageKey(job.doc!, job.page!);
    w.job = job;
    job.worker = w;
    const { msg, transfer } = job.message();
    send(w, msg, transfer);
    w = null;
  }
  if (!queue.length && workers.every((x) => !x.job)) {
    idleTimer = window.setTimeout(() => stopIdleWorkers(document.hidden ? 0 : readerPages), IDLE_STOP_MS);
  }
}

function stopIdleWorkers(keep: number): void {
  idleTimer = null;
  if (queue.length || workers.some((x) => x.job)) return;
  // Those that have read the open score stay.
  const has = (w: DrawWorker) => Number(lastDoc !== null && w.opened.has(lastDoc));
  workers.sort((a, b) => has(b) - has(a));
  for (const w of workers.splice(keep)) {
    w.worker.terminate();
    settleOpens(w);
  }
  if (workers.length) idleTimer = window.setTimeout(() => stopIdleWorkers(0), READER_STOP_MS);
}

/** A worker no longer in line for work goes once it has finished what it was doing. */
function stopIfReplaced(w: DrawWorker): void {
  if (!workers.includes(w) && !w.job && w.openDone.size === 0) w.worker.terminate();
}

/**
 * The graphics chip has lost its pictures: what the workers keep there may be gone too, so
 * the next pages are drawn by new ones.
 */
export function replaceDrawWorkers(): void {
  const old = workers;
  workers = [];
  old.forEach(stopIfReplaced);
  pump();
}

/**
 * Hands a score's file to the workers and starts up to `parallel` of them reading it, so
 * its first pages draw without waiting to read the file. Resolves with its page count
 * (null if the workers could not read it).
 */
export function openInWorkers(doc: string, bytes: Uint8Array, parallel = 1): Promise<number | null> {
  docBytes.set(doc, bytes);
  if (!pageDrawingInWorkers()) return Promise.resolve(null);
  const want = Math.max(1, Math.min(parallel, maxDrawWorkers()));
  while (workers.length < want) spawn();
  // The workers that will draw it: those idle first, so a busy one is not made to wait.
  const chosen = [...workers].sort((x, y) => Number(!!x.job) - Number(!!y.job)).slice(0, want);
  const pending = chosen.map((w) => ensureDocIn(w, doc)).filter((p): p is Promise<number | null> => p !== null);
  pump();
  if (!pending.length) return Promise.resolve(null);
  // The first worker to finish reading gives the page count.
  return new Promise((resolve) => {
    let left = pending.length;
    for (const p of pending) {
      p.then((n) => {
        if (n !== null) resolve(n);
        else if (--left === 0) resolve(null);
      });
    }
  });
}

/** Starts up to `count` workers ahead of need (the reader shows that many pages at once). */
export function warmDrawWorkers(count: number, doc?: string): void {
  if (!pageDrawingInWorkers()) return;
  const want = Math.max(1, Math.min(count, maxDrawWorkers()));
  while (workers.length < want) spawn();
  if (doc && docBytes.has(doc)) {
    for (const w of workers.slice(0, want)) ensureDocIn(w, doc);
  }
  pump();
}

/** Lets go of a score's file in every worker. */
export function closeInWorkers(doc: string): void {
  docBytes.delete(doc);
  queue = queue.filter((job) => {
    if (job.doc !== doc) return true;
    byReq.delete(job.req);
    job.reject(cancelError());
    return false;
  });
  for (const w of workers) {
    if (!w.opened.delete(doc)) continue;
    w.kept = null;
    w.openDone.get(doc)?.(null);
    w.openDone.delete(doc);
    if (w.job?.doc === doc) send(w, { t: 'cancel', req: w.job.req });
    send(w, { t: 'close', doc });
  }
}

export interface DrawHandle {
  promise: Promise<DrawnPicture>;
  cancel(): void;
  /** Moves a waiting draw up or down the line. */
  setPriority(priority: DrawPriority): void;
}

function enqueue(job: Job): void {
  byReq.set(job.req, job);
  queue.push(job);
  pump();
}

export function drawInWorker(doc: string, page: number, size: DrawSize, priority: DrawPriority): DrawHandle {
  const req = nextReq++;
  let job!: Job;
  const promise = new Promise<DrawnPicture>((resolve, reject) => {
    job = {
      req,
      doc,
      page,
      keeps: size.kind === 'part',
      priority,
      seq: nextSeq++,
      message: () => ({ msg: { t: 'draw', req, doc, page, size }, transfer: [] }),
      settle: (msg) => {
        if (msg.t === 'drawn') {
          const { bitmap, width, height, drawnWidth, aspectRatio } = msg;
          resolve({ bitmap, width, height, drawnWidth, aspectRatio });
        } else if (msg.t === 'failed') {
          reject(msg.cancelled ? cancelError() : new Error(msg.message));
        }
      },
      reject,
      worker: null,
    };
  });
  enqueue(job);
  return {
    promise,
    cancel() {
      if (!byReq.has(req)) return;
      if (job.worker) {
        send(job.worker, { t: 'cancel', req });
        return;
      }
      queue = queue.filter((j) => j !== job);
      byReq.delete(req);
      job.reject(cancelError());
    },
    setPriority(p: DrawPriority) {
      if (job.worker || !byReq.has(req)) return;
      job.priority = p;
      job.seq = p === 0 ? -nextSeq++ : job.seq;
      pump();
    },
  };
}

export interface EncodedPicture {
  blob: Blob;
  /** Nothing is on it: an empty page, or a picture that was lost (see pictureCheck.ts). */
  empty: boolean;
}

/**
 * Encodes a picture to a file in a drawing worker, so the main thread never waits for the
 * pixels to be read and compressed. Takes the bitmap (it is closed). Null if it failed.
 */
export function encodeInWorker(bitmap: ImageBitmap, type: string, quality: number): Promise<EncodedPicture | null> {
  if (!pageDrawingInWorkers()) {
    bitmap.close();
    return Promise.resolve(null);
  }
  const req = nextReq++;
  return new Promise<EncodedPicture | null>((resolve) => {
    enqueue({
      req,
      doc: null,
      priority: 2,
      seq: nextSeq++,
      message: () => ({ msg: { t: 'encode', req, bitmap, type, quality }, transfer: [bitmap] }),
      settle: (msg) => resolve(msg.t === 'encoded' && msg.blob ? { blob: msg.blob, empty: msg.empty } : null),
      reject: () => {
        bitmap.close();
        resolve(null);
      },
      worker: null,
    });
  });
}

/** Whether nothing is on this page of the file itself (false if that can't be told). */
export function isPageEmpty(doc: string, page: number): Promise<boolean> {
  if (!pageDrawingInWorkers()) return Promise.resolve(false);
  const req = nextReq++;
  return new Promise<boolean>((resolve) => {
    enqueue({
      req,
      doc,
      priority: 2,
      seq: nextSeq++,
      message: () => ({ msg: { t: 'isEmpty', req, doc, page }, transfer: [] }),
      settle: (msg) => resolve(msg.t === 'looked' && msg.empty),
      reject: () => resolve(false),
      worker: null,
    });
  });
}

/** A picture file as a JPEG for a score (see pictureToJpeg in the worker). Null if it failed. */
export function pictureInWorker(file: Blob, maxPixels: number): Promise<Blob | null> {
  if (!pageDrawingInWorkers()) return Promise.resolve(null);
  if (workers.length === 0) spawn();
  const req = nextReq++;
  return new Promise<Blob | null>((resolve) => {
    enqueue({
      req,
      doc: null,
      priority: 1,
      seq: nextSeq++,
      message: () => ({ msg: { t: 'picture', req, file, maxPixels }, transfer: [] }),
      settle: (msg) => resolve(msg.t === 'encoded' ? msg.blob : null),
      reject: () => resolve(null),
      worker: null,
    });
  });
}

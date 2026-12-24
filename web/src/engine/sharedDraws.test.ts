// Pages asked for while they are already being drawn ahead (prefetch, or saving a score's
// opening pages): the draw under way must be used, and no page may be left undrawn.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScoreRecord } from '../types/score';

interface FakeDraw {
  page: number;
  cssWidth: number;
  priority: number;
  cancelled: boolean;
  finish(): void;
}
const draws = vi.hoisted(() => [] as FakeDraw[]);

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: vi.fn() }));
vi.mock('../wasm/engine', () => ({
  visibleSpread: (_count: number, _layout: unknown, cursor: number) => ({
    cursor,
    slots: [{ pageNumber: cursor }, { pageNumber: cursor + 1 }],
  }),
  stepForward: (_count: number, _layout: unknown, cursor: number) => cursor + 2,
}));
vi.mock('../storage/db', () => ({
  getCachedPageRecord: async () => undefined,
  savedPageKeys: async () => new Set<string>(),
  keepOnlyCachedPages: async () => undefined,
  getScoreThumbnails: async () => ({}),
  putCachedPageRecord: async () => undefined,
  putThumbRecord: async () => undefined,
  getScorePdf: async () => new Uint8Array([1]),
}));
vi.mock('./pageDrawPool', () => ({
  closeInWorkers: () => undefined,
  configurePageDrawing: () => undefined,
  encodeInWorker: async () => null,
  maxDrawWorkers: () => 4,
  openInWorkers: async () => 8,
  pageDrawingInWorkers: () => true,
  warmDrawWorkers: () => undefined,
  drawInWorker: (_doc: string, page: number, size: { cssWidth: number }, priority: number) => {
    let resolve!: (v: unknown) => void;
    let reject!: (e: Error) => void;
    const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
    const draw: FakeDraw = {
      page,
      cssWidth: size.cssWidth,
      priority,
      cancelled: false,
      finish: () => resolve({ width: 788, height: 1020, drawnWidth: 1576, aspectRatio: 612 / 792, bitmap: { width: 788, close() {} } }),
    };
    draws.push(draw);
    return {
      promise,
      cancel: () => {
        draw.cancelled = true;
        reject(Object.assign(new Error('Rendering cancelled'), { name: 'RenderingCancelledException' }));
      },
      setPriority: (p: number) => (draw.priority = p),
    };
  },
}));

const ROOM = { width: 394, maxHeight: 996 };
const settle = () => new Promise((r) => setTimeout(r, 20));
const live = () => draws.filter((d) => !d.cancelled);

beforeEach(() => {
  vi.resetModules();
  draws.length = 0;
  const listeners = { addEventListener: () => undefined, removeEventListener: () => undefined };
  vi.stubGlobal('window', {
    devicePixelRatio: 2,
    innerWidth: 820,
    innerHeight: 1180,
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (t: never) => clearTimeout(t),
    ...listeners,
  });
  vi.stubGlobal('document', { hidden: false, ...listeners });
  vi.stubGlobal('HTMLCanvasElement', class {});
});

describe('pages drawn ahead, then needed on screen', () => {
  it('uses the draws under way for every page of the spread', async () => {
    const { PdfRenderEngine } = await import('./pdfRenderer');
    const engine = new PdfRenderEngine(null);
    await engine.ensureLoaded(new Uint8Array([1]));
    for (const p of [3, 4, 5]) engine.renderPage(p, ROOM, 'prefetch').catch(() => undefined);
    await settle();
    const shown = Promise.all([engine.renderPage(3, ROOM), engine.renderPage(4, ROOM)]);
    shown.catch(() => undefined);
    await settle();
    // Page 5 isn't needed now; 3 and 4 go on, ahead of everything else, and are drawn once.
    expect(draws.map((d) => [d.page, d.priority, d.cancelled])).toEqual([[3, 0, false], [4, 0, false], [5, 1, true]]);
    for (const d of live()) d.finish();
    expect((await shown).map((r) => r.pageNumber)).toEqual([3, 4]);
  });

  it('draws a page again when the draw it joined is cancelled', async () => {
    const { PdfRenderEngine } = await import('./pdfRenderer');
    const engine = new PdfRenderEngine(null);
    await engine.ensureLoaded(new Uint8Array([1]));
    engine.renderPage(4, ROOM, 'prefetch').catch(() => undefined);
    await settle();
    engine.cancelBackgroundRenders();
    const page = engine.renderPage(4, ROOM);
    page.catch(() => undefined);
    await settle();
    for (const d of live()) d.finish();
    expect((await page).pageNumber).toBe(4);
  });
});

describe('a score opened while its opening pages are being saved', () => {
  const score = {
    id: 's1',
    pageCount: 8,
    lastCursor: 1,
    layout: { pagesPerView: 2, flipStep: 2, orientation: 'horizontal' },
  } as unknown as ScoreRecord;

  it('takes over both pages half drawn, at the same size, and draws nothing twice', async () => {
    const pool = await import('./enginePool');
    const saver = pool.prepareOpeningPages(() => [score], () => new Set(['s1']));
    await vi.waitFor(() => expect(draws).toHaveLength(2), 2000);
    expect(draws.map((d) => d.priority)).toEqual([2, 2]);
    pool.warmScore(score);
    await settle();
    // The library closes as the reader opens.
    saver.stop();
    await settle();
    expect(draws.map((d) => [d.page, d.cssWidth, d.priority, d.cancelled])).toEqual([
      [1, 394, 0, false],
      [2, 394, 0, false],
    ]);
  });

  it('drops a score whose card has gone for one now on screen, and comes back to it later', async () => {
    const pool = await import('./enginePool');
    const other = { ...score, id: 's2', lastCursor: 5 } as ScoreRecord;
    let onScreen = 's1';
    const saver = pool.prepareOpeningPages(
      () => (onScreen === 's1' ? [score, other] : [other, score]),
      () => new Set([onScreen]),
    );
    await vi.waitFor(() => expect(draws).toHaveLength(2), 2000);
    onScreen = 's2';
    saver.refresh();
    await vi.waitFor(() => expect(live().map((d) => d.page)).toEqual([5, 6]), 2000);
    // Both spreads of the one on screen, then the dropped one from its first page.
    for (let i = 0; i < 4; i++) {
      await settle();
      for (const d of live()) d.finish();
    }
    await vi.waitFor(() => expect(live().map((d) => d.page)).toEqual([5, 6, 7, 8, 1, 2]), 2000);
    saver.stop();
  });

  it('never gets an engine the saver has already stopped', async () => {
    const pool = await import('./enginePool');
    const saver = pool.prepareOpeningPages(() => [score], () => new Set(['s1']));
    await vi.waitFor(() => expect(draws).toHaveLength(2), 2000);
    saver.stop();
    const engine = pool.acquireScoreEngine(score.id);
    await expect(engine.ensureLoaded(new Uint8Array([1]))).resolves.toBe(8);
  });
});

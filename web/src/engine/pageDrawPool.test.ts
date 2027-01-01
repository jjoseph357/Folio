// Which drawing worker gets what: a page being zoomed stays with the worker that has read it,
// and other work goes elsewhere, so that zooming never waits for the page to be read again.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToDrawWorker } from './pageDrawWorker';

class FakeWorker {
  static all: FakeWorker[] = [];
  got: ToDrawWorker[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: unknown = null;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(msg: ToDrawWorker) {
    this.got.push(msg);
  }
  terminate() {}
  /** Says that what it is drawing is done. */
  finish() {
    for (const msg of this.got) if (msg.t === 'draw') this.onmessage?.({ data: { t: 'drawn', req: msg.req, bitmap: { close() {} } } });
  }
  readonly asked = (t: string) => this.got.flatMap((m) => (m.t === t && 'page' in m ? [m.page] : []));
}

const PART = { kind: 'part', pageWidth: 4000, x: 0, y: 0, width: 800, height: 800 } as const;
const READER = { kind: 'reader', cssWidth: 800, maxCssHeight: 1000, dpr: 2 } as const;

let pool: typeof import('./pageDrawPool');
beforeEach(async () => {
  vi.resetModules();
  FakeWorker.all = [];
  const listeners = { addEventListener: () => undefined, removeEventListener: () => undefined };
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('OffscreenCanvas', class {
    getContext = () => ({});
    transferToImageBitmap() {}
  });
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 });
  vi.stubGlobal('window', { setTimeout: () => 1, clearTimeout: () => undefined, ...listeners });
  vi.stubGlobal('document', { hidden: false, ...listeners });
  pool = await import('./pageDrawPool');
  pool.setReaderPages(2);
  void pool.openInWorkers('score', new Uint8Array([1]), 2);
});

describe('a page being zoomed', () => {
  it('is read by a worker of its own, which then draws it every time', async () => {
    pool.prepareInWorkers('score', [3, 4]);
    const [a, b] = FakeWorker.all;
    expect([a.asked('prepare'), b.asked('prepare')]).toEqual([[3], [4]]);
    for (let i = 0; i < 3; i++) {
      // In the other order, too.
      void pool.drawInWorker('score', 4, PART, 0);
      void pool.drawInWorker('score', 3, PART, 0);
      a.finish();
      b.finish();
    }
    expect([a.asked('draw'), b.asked('draw')]).toEqual([[3, 3, 3], [4, 4, 4]]);
  });

  it('is left alone by work that another worker can do', () => {
    pool.prepareInWorkers('score', [3]);
    const [a, b] = FakeWorker.all;
    void pool.drawInWorker('score', 5, READER, 1);
    void pool.encodeInWorker({ close() {} } as ImageBitmap, 'image/jpeg', 0.9);
    expect(a.asked('draw')).toEqual([]);
    expect(b.asked('draw')).toEqual([5]);
  });

  it('gives way to the pages zoomed after it', () => {
    pool.prepareInWorkers('score', [3, 4]);
    pool.prepareInWorkers('score', [5, 6]);
    expect(FakeWorker.all.slice(0, 2).map((w) => w.asked('prepare')).sort()).toEqual([[3, 5], [4, 6]]);
    expect(FakeWorker.all).toHaveLength(2);
  });
});

// iPadOS can empty every picture an app holds on the graphics chip while the iPad is off or
// Folio is behind other apps, and it doesn't say so. The music must be there again on return,
// and an empty picture must never be kept as a page's saved one.
import { expect, test, type Page } from '@playwright/test';
import { blockOutside, importAndOpen, line, openFirstScore, pageBox, penStroke, setLayout } from './fixtures';

/**
 * Adds `window.sleep()`: hides Folio, empties its canvases and every picture in memory (they
 * keep their size and draw nothing, as on an iPad), and brings Folio back.
 */
async function canLosePictures(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let lost = false;
    let hidden = false;
    let alive = new WeakSet<ImageBitmap>();
    const empty = (b: unknown) => lost && b instanceof ImageBitmap && !alive.has(b);
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      if (!empty(args[0])) (draw as (...a: unknown[]) => void).apply(this, args);
    } as typeof draw;
    const make = window.createImageBitmap.bind(window) as (...a: unknown[]) => Promise<ImageBitmap>;
    window.createImageBitmap = (async (...args: unknown[]) => {
      const src = args[0];
      if (empty(src)) args[0] = new OffscreenCanvas((src as ImageBitmap).width, (src as ImageBitmap).height);
      if (args[0] instanceof OffscreenCanvas) args[0].getContext('2d');
      const made = await make(...args);
      alive.add(made);
      return made;
    }) as typeof window.createImageBitmap;
    const RealWorker = window.Worker;
    window.Worker = class extends RealWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('message', (e) => {
          if (e.data?.bitmap instanceof ImageBitmap) alive.add(e.data.bitmap);
        });
      }
    };
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') });
    const show = (now: boolean) => {
      hidden = !now;
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    };
    (window as unknown as { sleep: () => void }).sleep = () => {
      show(false);
      lost = true;
      alive = new WeakSet();
      for (const c of document.querySelectorAll('canvas')) {
        const size = c.width;
        c.width = 0;
        c.width = size;
      }
      show(true);
    };
  });
}

const sleep = (page: Page) => page.evaluate(() => (window as unknown as { sleep: () => void }).sleep());

/** How much of the page on screen is dark: its notes and staves. 0 for an empty one. */
const inkOn = (page: Page, n: number) =>
  page.locator(`[data-page="${n}"] canvas`).first().evaluate((c: HTMLCanvasElement) => {
    const small = new OffscreenCanvas(c.width, c.height).getContext('2d')!;
    small.drawImage(c, 0, 0);
    const { data } = small.getImageData(0, 0, c.width, c.height);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0 && data[i] < 100) dark++;
    // An emptied canvas may read as all black.
    return dark === data.length / 4 ? 0 : dark;
  });

const expectMusic = (page: Page, n: number) =>
  expect.poll(() => inkOn(page, n), { message: `the music on page ${n}`, timeout: 5000 }).toBeGreaterThan(1000);

type Store = 'pageCache' | 'thumbCache';

/** The saved pictures of the score's pages, and whether each has anything on it. */
const savedPictures = (page: Page, store: Store = 'pageCache', change?: 'empty') =>
  page.evaluate(
    async ({ store, change }) => {
      const db = await new Promise<IDBDatabase>((ok, no) => {
        const r = indexedDB.open(store === 'pageCache' ? 'folio-page-cache-v1' : 'folio-thumb-cache-v1');
        r.onsuccess = () => ok(r.result);
        r.onerror = () => no(r.error);
      });
      const all = await new Promise<Array<{ pageNumber: number; blob: Blob; checked?: boolean }>>((ok) => {
        const r = db.transaction(store).objectStore(store).getAll();
        r.onsuccess = () => ok(r.result);
      });
      const out: Record<number, boolean> = {};
      for (const rec of all) {
        const picture = await createImageBitmap(rec.blob);
        const c = new OffscreenCanvas(picture.width, picture.height);
        const ctx = c.getContext('2d')!;
        if (change === 'empty') {
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, c.width, c.height);
          const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
          const older = { ...rec, blob };
          delete older.checked;
          await new Promise((ok) => {
            const tx = db.transaction(store, 'readwrite');
            tx.objectStore(store).put(older);
            tx.oncomplete = ok;
          });
          out[rec.pageNumber] = false;
          continue;
        }
        ctx.drawImage(picture, 0, 0);
        const { data } = ctx.getImageData(0, 0, c.width, c.height);
        out[rec.pageNumber] = data.some((v, i) => i % 4 === 0 && v < 200);
      }
      db.close();
      return out;
    },
    { store, change },
  );

test.describe('coming back after the iPad was off', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await blockOutside(page);
    await canLosePictures(page);
  });

  test('a page zoomed in far has its music and its ink again', async ({ page }) => {
    await importAndOpen(page, 4);
    await setLayout(page, 1);
    await expectMusic(page, 1);
    await page.getByRole('button', { name: 'Highlighter', exact: true }).click();
    const box = await pageBox(page, 1);
    const y = box.y + box.height * ((792 - 287) / 792);
    const cdp = await page.context().newCDPSession(page);
    await penStroke(cdp, line([box.x + 60, y], [box.x + 300, y]));
    await page.mouse.move(box.x + 180, y);
    await page.keyboard.down('Control');
    for (let i = 0; i < 9; i++) {
      await page.mouse.wheel(0, -50);
      await page.waitForTimeout(30);
    }
    await page.keyboard.up('Control');
    /** The part on the screen: how dark its notes are, and how much of it is highlighted. */
    const part = () =>
      page.evaluate(() => {
        const [notes, ink] = ['canvas[data-picture]', 'canvas[data-picture] ~ canvas[data-ink]'].map((sel) => {
          const c = document.querySelector<HTMLCanvasElement>(sel);
          if (!c) return 0;
          const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
          let n = 0;
          for (let i = 0; i < data.length; i += 4) if (sel.endsWith('[data-picture]') ? data[i] < 100 : data[i + 3] > 40) n++;
          return n === data.length / 4 ? 0 : n;
        });
        return notes > 2000 && ink > 2000;
      });
    await expect.poll(part).toBe(true);
    await sleep(page);
    await expect.poll(part, { timeout: 5000 }).toBe(true);
  });

  test('the page on screen has its music again, and so do the pages turned to', async ({ page }) => {
    await importAndOpen(page, 8);
    await expectMusic(page, 1);
    // The next pages are drawn ahead, and so are in memory.
    await page.waitForTimeout(1500);
    await sleep(page);
    await expectMusic(page, 1);
    for (const n of [2, 3, 4]) {
      await page.keyboard.press('ArrowRight');
      await expect(page.locator(`[data-page="${n}"]`)).toBeVisible();
      await expectMusic(page, n);
    }
  });

  test('an empty picture is never saved as a page', async ({ page }) => {
    await importAndOpen(page, 8);
    await expectMusic(page, 1);
    await expect.poll(() => savedPictures(page), { timeout: 8000 }).toEqual({ 1: true, 2: true });
    await page.keyboard.press('ArrowRight');
    await expectMusic(page, 2);
    await page.waitForTimeout(700);
    // Off before the page is saved, 1.5 s after the turn.
    await sleep(page);
    await expect.poll(async () => Object.keys(await savedPictures(page)), { timeout: 8000 }).toEqual(['2', '3']);
    expect(await savedPictures(page)).toEqual({ 2: true, 3: true });
    expect(Object.values(await savedPictures(page, 'thumbCache'))).not.toContain(false);
  });

  test('a page saved empty by an older version is drawn again on opening, and saved right', async ({ page }) => {
    await importAndOpen(page, 8);
    await expectMusic(page, 1);
    for (const store of ['pageCache', 'thumbCache'] as const) {
      await expect.poll(async () => (await savedPictures(page, store))[2], { timeout: 8000 }).toBe(true);
    }
    // Nothing more is being saved once the reader has rested on the page.
    await page.waitForTimeout(3000);
    await savedPictures(page, 'pageCache', 'empty');
    await savedPictures(page, 'thumbCache', 'empty');
    expect(await savedPictures(page)).toEqual({ 1: false, 2: false });
    await page.goto('./');
    await openFirstScore(page);
    await expectMusic(page, 1);
    await expect.poll(() => savedPictures(page), { timeout: 8000 }).toEqual({ 1: true, 2: true });
    await expect.poll(async () => (await savedPictures(page, 'thumbCache'))[1], { timeout: 8000 }).toBe(true);
  });

  test('a page with nothing on it is kept like any other', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await importAndOpen(page, 4, 'Blank Verso', [2]);
    await expectMusic(page, 1);
    await expect.poll(() => savedPictures(page), { timeout: 8000 }).toEqual({ 1: true, 2: false });
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-page="2"]')).toBeVisible();
    await sleep(page);
    await page.keyboard.press('ArrowRight');
    await expectMusic(page, 3);
    await expect.poll(() => savedPictures(page), { timeout: 8000 }).toEqual({ 3: true, 4: true });
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => savedPictures(page), { timeout: 8000 }).toEqual({ 2: false, 3: true });
    expect(errors).toEqual([]);
  });
});

// How much picture memory Folio holds. An iPad closes a page that takes too much, and may freeze
// first: these keep it far below that, whatever is opened and however far in it is zoomed.
import { expect, test, type CDPSession, type Page } from './base';
import { blockOutside, importAndOpen, importScores, line, openScore, pageBox, penStroke, savedStrokes, setLayout } from './fixtures';

// A 13-inch iPad held upright: the largest pages there are.
test.use({ viewport: { width: 1024, height: 1366 }, deviceScaleFactor: 2, hasTouch: true });

interface Watch {
  pictures: Set<WeakRef<ImageBitmap>>;
  canvases: Set<WeakRef<HTMLCanvasElement>>;
  /** The most there was since it was last asked, in megabytes and megapixels. */
  most: { pictures: number; canvases: number; largest: number };
}

test.beforeEach(async ({ page }) => {
  await blockOutside(page);
  await page.addInitScript(() => {
    // Safari doesn't say how much memory there is.
    Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => undefined });
    const watch: Watch = { pictures: new Set(), canvases: new Set(), most: { pictures: 0, canvases: 0, largest: 0 } };
    (window as unknown as { watch: Watch }).watch = watch;
    const add = <T>(b: T): T => {
      if (b instanceof ImageBitmap) watch.pictures.add(new WeakRef(b));
      return b;
    };
    const make = window.createImageBitmap.bind(window) as (...a: unknown[]) => Promise<ImageBitmap>;
    window.createImageBitmap = ((...a: unknown[]) => make(...a).then(add)) as typeof window.createImageBitmap;
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('message', (e: MessageEvent<{ bitmap?: unknown }>) => add(e.data?.bitmap));
      }
    };
    const create = document.createElement.bind(document) as (tag: string, o?: ElementCreationOptions) => HTMLElement;
    document.createElement = ((tag: string, o?: ElementCreationOptions) => {
      const el = create(tag, o);
      if (el instanceof HTMLCanvasElement) watch.canvases.add(new WeakRef(el));
      return el;
    }) as typeof document.createElement;
    const look = () => {
      const { most } = watch;
      const total = (all: Set<WeakRef<ImageBitmap | HTMLCanvasElement>>, seen?: (pixels: number) => void) => {
        let bytes = 0;
        for (const ref of all) {
          const p = ref.deref();
          if (!p) all.delete(ref);
          else {
            bytes += p.width * p.height * 4;
            seen?.(p.width * p.height);
          }
        }
        return bytes / 1e6;
      };
      most.pictures = Math.max(most.pictures, total(watch.pictures));
      most.canvases = Math.max(most.canvases, total(watch.canvases, (px) => (most.largest = Math.max(most.largest, px / 1e6))));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
});

const mostHeld = (page: Page) =>
  page.evaluate(() => {
    const { watch } = window as unknown as { watch: Watch };
    const most = watch.most;
    watch.most = { pictures: 0, canvases: 0, largest: 0 };
    return most;
  });

test('reading through several scores keeps the pictures of the pages around you, not of them all', async ({ page }) => {
  await importScores(page, { One: 30, Two: 30, Three: 30 });
  for (const title of ['One', 'Two', 'Three']) {
    await openScore(page, title);
    if (title === 'One') await setLayout(page, 1);
    for (let i = 0; i < 18; i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(80);
    }
    await expect(page.locator('[data-page="19"]')).toBeVisible();
    // The limit, and a page or two that has just come.
    expect((await mostHeld(page)).pictures).toBeLessThan(300);
    await page.getByRole('button', { name: 'Back to Library' }).first().click();
    await expect(page.locator('[data-page]')).toHaveCount(0);
    // Closed, a score keeps only the pages it opens on.
    await page.waitForTimeout(100);
    await mostHeld(page);
    await expect.poll(async () => (await mostHeld(page)).pictures).toBeLessThan(150);
  }
});

const zoom = (page: Page) =>
  page.evaluate(() => parseInt(document.querySelector('[aria-label="Reset Zoom"]')!.textContent!, 10));

async function farIn(page: Page): Promise<void> {
  await page.mouse.move(500, 600);
  await page.keyboard.down('Control');
  for (let i = 0; i < 60 && (await zoom(page)) < 1500; i++) {
    await page.mouse.wheel(0, -60);
    await page.waitForTimeout(16);
  }
  await page.keyboard.up('Control');
  await expect(page.locator('canvas[data-picture]').first()).toBeAttached();
  await page.waitForTimeout(300);
}

/** Two pages up, zoomed in far, with a pen stroke made there. */
async function drawFarIn(page: Page): Promise<CDPSession> {
  // So large a screen takes a computer without a graphics chip, such as GitHub's, a while.
  test.slow();
  await importAndOpen(page, 6);
  await setLayout(page, 2);
  const cdp = await page.context().newCDPSession(page);
  await page.getByRole('button', { name: 'Pen', exact: true }).click();
  await farIn(page);
  expect((await pageBox(page, 1)).width).toBeGreaterThan(6000);
  await penStroke(cdp, line([300, 500], [600, 560], 30));
  await expect.poll(async () => (await savedStrokes(page)).length).toBe(1);
  return cdp;
}

test('zoomed in far with the pen, pinching out takes no more than a screen or two of pixels', async ({ page }) => {
  const cdp = await drawFarIn(page);

  // Nothing that paints is laid out much larger than the screen (4 × 2 of them): an iPad may paint
  // the whole of it.
  const widest = await page.evaluate(() =>
    Math.max(
      ...[...document.querySelectorAll<HTMLElement>('[data-page], [data-page] *')]
        .filter((el) => {
          const s = getComputedStyle(el);
          return (
            el.clientWidth > 0 &&
            (el instanceof HTMLCanvasElement ||
              s.backgroundColor !== 'rgba(0, 0, 0, 0)' ||
              s.boxShadow !== 'none' ||
              s.overflow !== 'visible' ||
              s.mixBlendMode !== 'normal') &&
            // The line between two pages is a pixel wide.
            el.clientWidth > 2
          );
        })
        .map((el) => (el.clientWidth * el.clientHeight) / (innerWidth * innerHeight)),
    ),
  );
  expect(widest).toBeLessThan(3);

  await mostHeld(page);
  const at = (d: number) =>
    [1, 2].map((id) => ({ x: 512 + (id === 1 ? -d : d), y: 600, radiusX: 6, radiusY: 6, force: 0.5, id }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(480) });
  for (let i = 1; i <= 40; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(480 * 0.05 ** (i / 40)) });
    await page.waitForTimeout(8);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => zoom(page)).toBeLessThan(400);
  await page.waitForTimeout(300);
  const most = await mostHeld(page);
  expect(most.largest).toBeLessThan(12);
  expect(most.canvases).toBeLessThan(260);
});

test('zooming in far and Reset, again and again, gives back what each zoom needed', async ({ page }) => {
  await drawFarIn(page);
  await page.locator('button[title="Reset to 100%"]').click();
  await mostHeld(page);
  for (let i = 0; i < 2; i++) {
    await farIn(page);
    await page.locator('button[title="Reset to 100%"]').click();
    await expect.poll(() => zoom(page)).toBe(100);
  }
  const most = await mostHeld(page);
  expect(most.largest).toBeLessThan(12);
  expect(most.canvases).toBeLessThan(260);
});

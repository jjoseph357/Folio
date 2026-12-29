// The reader in a real Chrome: page turns, half-page turns, ink and auto-scroll.
// Touch and pen input go through Chrome's own input pipeline (DevTools protocol), so the app
// sees real pointer events with pointerType "touch" or "pen". This is emulation on a desktop
// Chrome, not an iPad: Safari's own quirks are not covered here.
import { expect, test, type Page } from './base';
import {
  closeLayout,
  blockOutside,
  expectPages,
  fingerDrag,
  importAndOpen,
  line,
  makeScorePdf,
  openFirstScore,
  pageBox,
  penStroke,
  savedStrokes,
  setLayout,
  shown,
} from './fixtures';

const PAGES = 8;
let pageErrors: string[] = [];

test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await blockOutside(page);
});

test.afterEach(() => {
  expect(pageErrors, 'errors thrown in the page').toEqual([]);
});

/** Keys go to the window: make sure no button has focus (Space would press it). */
async function key(page: Page, k: string, times = 1) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < times; i++) await page.keyboard.press(k);
}

/** Painted ink pixels on a page (the committed ink layers, not the PDF or the live layer). */
function inkPixels(page: Page, n: number): Promise<number> {
  return page.evaluate((n) => {
    const canvases = [...document.querySelectorAll<HTMLCanvasElement>(`[data-page="${n}"] canvas`)].slice(1);
    let count = 0;
    for (const c of canvases) {
      if (c.classList.contains('ink-surface') || c.width === 0) continue;
      const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) count++;
    }
    return count;
  }, n);
}

test.describe('page turns', () => {
  test.beforeEach(async ({ page }) => {
    await importAndOpen(page, PAGES);
    await setLayout(page, 1);
  });

  test('arrow keys, Page Down/Up and Space turn; nothing goes past either end', async ({ page }) => {
    await expectPages(page, [1]);
    await key(page, 'ArrowRight');
    await expectPages(page, [2]);
    await key(page, 'PageDown');
    await expectPages(page, [3]);
    await key(page, ' ');
    await expectPages(page, [4]);
    await key(page, 'ArrowLeft');
    await expectPages(page, [3]);
    await key(page, 'PageUp');
    await expectPages(page, [2]);
    await key(page, 'ArrowLeft', 5);
    await expectPages(page, [1]);
    await expect(page.getByLabel('Previous spread')).toHaveCount(0);
    await key(page, 'ArrowRight', PAGES + 3);
    await expectPages(page, [PAGES]);
    await expect(page.getByLabel('Next spread')).toHaveCount(0);
  });

  test('a click on the right half turns forward, on the left half back; so do the side buttons', async ({ page }) => {
    const vp = page.viewportSize()!;
    await page.mouse.click(vp.width * 0.75, vp.height * 0.35);
    await expectPages(page, [2]);
    await page.mouse.click(vp.width * 0.2, vp.height * 0.35);
    await expectPages(page, [1]);
    // The screen splits half and half: just right of the middle turns forward, just left back.
    await page.mouse.click(vp.width * 0.54, vp.height * 0.35);
    await expectPages(page, [2]);
    await page.mouse.click(vp.width * 0.46, vp.height * 0.35);
    await expectPages(page, [1]);
    await page.getByLabel('Next spread').click();
    await expectPages(page, [2]);
    await page.getByLabel('Previous spread').click();
    await expectPages(page, [1]);
  });

  test('two pages side by side turn by the flip step and stop at the last spread', async ({ page }) => {
    await setLayout(page, 2, 1);
    await expectPages(page, [1, 2]);
    await key(page, 'ArrowRight');
    await expectPages(page, [2, 3]);
    await key(page, 'ArrowLeft', 3);
    await setLayout(page, 2, 2);
    await expectPages(page, [1, 2]);
    await key(page, 'ArrowRight');
    await expectPages(page, [3, 4]);
    await key(page, 'ArrowRight', PAGES);
    await expectPages(page, [PAGES - 1, PAGES]);
  });

  test('every page is drawn in the screen\'s own pixels, so nothing resizes it on its way there', async ({ browser }) => {
    // iPad sizes, held upright and on its side; and a Windows screen at 150%.
    for (const [width, height, deviceScaleFactor] of [[820, 1180, 2], [1180, 820, 2], [1280, 800, 1.5]]) {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor, serviceWorkers: 'block' });
      const page = await context.newPage();
      await blockOutside(page);
      await importAndOpen(page, PAGES);
      for (const count of [1, 2, 3] as const) {
        await setLayout(page, count);
        await expectPages(page, Array.from({ length: count }, (_, i) => i + 1));
        const sizes = await page.locator('[data-page] > div:first-child > canvas:first-child').evaluateAll((els) =>
          (els as HTMLCanvasElement[]).map((c) => {
            const r = c.getBoundingClientRect();
            return [c.width - r.width * devicePixelRatio, c.height - r.height * devicePixelRatio];
          }),
        );
        for (const off of sizes.flat()) expect(Math.abs(off), `${width}x${height}, ${count} pages`).toBeLessThan(0.02);
      }
      await context.close();
    }
  });

  test('the page the reader rests on, and the one after, are what the score keeps saved', async ({ page }) => {
    await key(page, 'ArrowRight', 4);
    await expectPages(page, [5]);
    const savedPages = () =>
      page.evaluate(
        () =>
          new Promise<number[]>((resolve) => {
            const open = indexedDB.open('folio-page-cache-v1');
            open.onsuccess = () => {
              const db = open.result;
              const all = db.transaction('pageCache').objectStore('pageCache').getAll();
              all.onsuccess = () => {
                db.close();
                resolve((all.result as { pageNumber: number }[]).map((r) => r.pageNumber).sort((a, b) => a - b));
              };
            };
          }),
      );
    // Saved once the reader has stayed put for a moment; the opening pages it had are dropped.
    await expect.poll(savedPages, { timeout: 10_000 }).toEqual([5, 6]);
  });
});

test.describe('half-page turns', () => {
  test('a turn shows the next page\'s top half over this page\'s bottom half first', async ({ page }) => {
    await importAndOpen(page, PAGES);
    await setLayout(page, 1);
    await page.getByRole('button', { name: 'Page Layout & Visual Flip Timeline' }).click();
    await page.locator('dialog[open]').getByRole('button', { name: 'Half Page' }).click();
    await closeLayout(page);

    await key(page, 'ArrowRight');
    await expect.poll(() => shown(page)).toEqual({ pages: expect.any(Array), top: 2, bottom: 1 });
    await key(page, 'ArrowRight');
    await expect.poll(() => shown(page)).toEqual({ pages: [2], top: null, bottom: null });
    await key(page, 'ArrowLeft');
    await expect.poll(() => shown(page)).toEqual({ pages: expect.any(Array), top: 2, bottom: 1 });
    await key(page, 'ArrowLeft');
    await expect.poll(() => shown(page)).toEqual({ pages: [1], top: null, bottom: null });
    // Four quick turns are two whole pages.
    await key(page, 'ArrowRight', 4);
    await expect.poll(() => shown(page)).toEqual({ pages: [3], top: null, bottom: null });
    // The last page never splits.
    await key(page, 'ArrowRight', 2 * PAGES);
    await expect.poll(() => shown(page)).toEqual({ pages: [PAGES], top: null, bottom: null });

    // Two pages on screen: no half-page turns.
    await page.getByRole('button', { name: 'Page Layout & Visual Flip Timeline' }).click();
    const dialog = page.locator('dialog[open]');
    await dialog.getByRole('button', { name: '2', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Half Page' })).toBeDisabled();
  });
});

test.describe('touch (iPad-sized, touch screen emulated)', () => {
  test.use({ hasTouch: true });

  test('a swipe turns the page, a tap on either side too, and a slow drag does not', async ({ page }) => {
    await importAndOpen(page, PAGES);
    await setLayout(page, 1);
    const cdp = await page.context().newCDPSession(page);
    const vp = page.viewportSize()!;
    const y = vp.height * 0.4;
    await fingerDrag(cdp, line([vp.width * 0.7, y], [vp.width * 0.35, y], 8));
    await expectPages(page, [2]);
    await fingerDrag(cdp, line([vp.width * 0.35, y], [vp.width * 0.7, y], 8));
    await expectPages(page, [1]);
    await fingerDrag(cdp, [[vp.width * 0.8, y]]);
    await expectPages(page, [2]);
    await fingerDrag(cdp, [[vp.width * 0.15, y]]);
    await expectPages(page, [1]);
    // Mostly vertical: a scroll gesture, not a turn.
    await fingerDrag(cdp, line([vp.width * 0.6, y], [vp.width * 0.55, y + 200], 8));
    await page.waitForTimeout(300);
    await expectPages(page, [1]);
  });

  test('with Pencil Only on, a finger never draws but the pen does, and a finger tap still turns', async ({ page }) => {
    await importAndOpen(page, PAGES);
    await setLayout(page, 1);
    const cdp = await page.context().newCDPSession(page);
    await page.getByRole('button', { name: 'Pen', exact: true }).click();
    await page.getByLabel('Draw with Finger & Pencil (Tap for Pencil Only)').click();
    await expect(page.getByLabel('Apple Pencil Only (Palm Rejection On)')).toHaveAttribute('aria-pressed', 'true');

    const box = await pageBox(page, 1);
    const y = box.y + box.height * 0.3;
    // A resting palm / finger dragging across the page.
    await fingerDrag(cdp, line([box.x + box.width * 0.2, y], [box.x + box.width * 0.5, y + 4], 10), {
      radius: 24,
    });
    await page.waitForTimeout(400);
    expect(await savedStrokes(page)).toHaveLength(0);

    await penStroke(cdp, line([box.x + box.width * 0.2, y], [box.x + box.width * 0.6, y + 10]));
    await expect.poll(async () => (await savedStrokes(page)).length).toBe(1);

    // Pen just lifted: a finger tap right away is a palm, later it turns the page.
    await page.waitForTimeout(450);
    await fingerDrag(cdp, [[page.viewportSize()!.width * 0.85, y]]);
    await expectPages(page, [2]);
    expect(await savedStrokes(page)).toHaveLength(1);
  });
});

test.describe('full screen', () => {
  const screens = {
    'iPad on its side': [1180, 820],
    'iPad upright': [820, 1180],
    'iPad mini on its side': [1133, 744],
    'large iPad on its side': [1366, 1024],
    computer: [1920, 1080],
    phone: [390, 844],
  } as const;
  for (const [name, [width, height]] of Object.entries(screens)) {
    test(`the button that ends it never covers a page: ${name}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await importAndOpen(page, PAGES);
      // Installed on an iPad, Folio keeps clear of the status bar.
      const installed = name.includes('iPad');
      if (installed) await page.addStyleTag({ content: ':root:root { --safe-top: 50px !important; }' });
      for (const pages of name === 'phone' ? [1] : [1, 2, 3]) {
        await setLayout(page, pages);
        await page.getByRole('button', { name: 'Enter Focus Mode' }).click();
        const exit = page.getByRole('button', { name: 'Exit Focus Mode' });
        await expect(exit).toBeVisible();
        for (const turned of [false, true]) {
          if (turned) await key(page, 'ArrowRight');
          await expect(page.locator('[data-page]')).toHaveCount(pages);
          await page.waitForTimeout(150);
          const seen = await page.evaluate(() => {
            const rect = (el: Element) => {
              const { left, top, right, bottom } = el.getBoundingClientRect();
              return { left, top, right, bottom };
            };
            const button = document.querySelector('[aria-label="Exit Focus Mode"]')!;
            return {
              hit: rect(button),
              disc: rect(button.firstElementChild!),
              pages: [...document.querySelectorAll('[data-page]')].map(rect),
            };
          });
          const { disc, hit } = seen;
          expect(hit.right - hit.left).toBeGreaterThanOrEqual(44);
          expect(disc.right).toBeLessThanOrEqual(width);
          if (installed) expect(disc.top).toBeGreaterThanOrEqual(50);
          for (const p of seen.pages) {
            const covered = p.left < disc.right && p.right > disc.left && p.top < disc.bottom && p.bottom > disc.top;
            expect(covered, `${pages} up: ${JSON.stringify({ disc, p })}`).toBe(false);
            expect(p.bottom).toBeLessThanOrEqual(height);
            expect(p.left).toBeGreaterThanOrEqual(0);
          }
        }
        await exit.click();
        await expect(page.getByRole('button', { name: 'Enter Focus Mode' })).toBeVisible();
      }
    });
  }
});

test.describe('ink', () => {
  test('a pen stroke is drawn, saved, and still there after reloading', async ({ page }) => {
    await importAndOpen(page, PAGES);
    await setLayout(page, 1);
    const cdp = await page.context().newCDPSession(page);
    await page.getByRole('button', { name: 'Pen', exact: true }).click();
    const box = await pageBox(page, 1);
    const y = box.y + box.height * 0.3;
    // A wave (a straight line is saved as just its two ends).
    const wave = line([box.x + box.width * 0.2, y], [box.x + box.width * 0.7, y], 30).map(
      ([x, yy], i): [number, number] => [x, yy + 18 * Math.sin(i / 3)],
    );
    await penStroke(cdp, wave);

    await expect.poll(async () => (await savedStrokes(page)).length).toBe(1);
    const [stroke] = await savedStrokes(page);
    expect(stroke.page).toBe(1);
    expect(stroke.points.length).toBeGreaterThan(3);
    await expect.poll(() => inkPixels(page, 1)).toBeGreaterThan(200);

    await page.reload();
    if (!(await page.locator('[data-page]').first().isVisible().catch(() => false))) {
      await page.locator('[data-score-id], [data-page]').first().waitFor({ timeout: 30_000 });
      if (await page.locator('[data-score-id]').count()) await openFirstScore(page);
    }
    await expect.poll(async () => (await savedStrokes(page)).length).toBe(1);
    await expect.poll(() => inkPixels(page, 1)).toBeGreaterThan(200);
  });

  test('a pen stroke keeps its thickness when the pen lifts', async ({ page }) => {
    await importAndOpen(page, PAGES);
    await setLayout(page, 1);
    const cdp = await page.context().newCDPSession(page);
    await page.getByRole('button', { name: 'Pen', exact: true }).click();
    const box = await pageBox(page, 1);

    /** How thick the ink is along a level stroke, in canvas pixels: at its start, on the way and at its end. */
    const thickness = (live: boolean) =>
      page.evaluate((live) => {
        const all = [...document.querySelectorAll<HTMLCanvasElement>('[data-page="1"] canvas')].slice(1);
        const c = all.find((c) => c.classList.contains('ink-surface') === live)!;
        const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
        return [0.205, 0.25, 0.4, 0.55, 0.595].map((x) => {
          let sum = 0;
          for (let y = 0; y < c.height; y++) sum += data[(y * c.width + Math.round(x * c.width)) * 4 + 3];
          return sum / 255;
        });
      }, live);

    // Light, then harder in the middle; the Pencil reports 0 as it lands and as it lifts.
    const points = line([box.x + box.width * 0.2, box.y + box.height * 0.3], [box.x + box.width * 0.6, box.y + box.height * 0.3], 40);
    const force = points.map((_, i) => 0.2 + 0.4 * Math.sin((i / (points.length - 1)) * Math.PI));
    force[0] = 0;
    force[force.length - 1] = 0;
    let drawing: number[] = [];
    await penStroke(cdp, points, force, async () => {
      await page.waitForTimeout(100);
      drawing = await thickness(true);
    });
    await expect.poll(() => inkPixels(page, 1)).toBeGreaterThan(200);
    const kept = await thickness(false);

    // What stays is what was under the pen, to a quarter of a pixel on each side.
    for (const [i, t] of kept.entries()) expect(Math.abs(t - drawing[i]), `${kept} was ${drawing}`).toBeLessThan(0.5);
    // Thickest where it was pressed hardest, and no thicker at the ends than next to them.
    expect(kept[2]).toBeGreaterThan(kept[1] + 0.5);
    expect(kept[0]).toBeLessThan(kept[1] + 0.1);
    expect(kept[4]).toBeLessThan(kept[3] + 0.1);
  });

  test('the eraser removes what it passes over and leaves the rest', async ({ page }) => {
    await importAndOpen(page, PAGES);
    await setLayout(page, 1);
    const cdp = await page.context().newCDPSession(page);
    await page.getByRole('button', { name: 'Pen', exact: true }).click();
    const box = await pageBox(page, 1);
    const x0 = box.x + box.width * 0.25;
    const x1 = box.x + box.width * 0.65;
    const yTop = box.y + box.height * 0.25;
    const yLow = box.y + box.height * 0.7;
    await penStroke(cdp, line([x0, yTop], [x1, yTop]));
    await penStroke(cdp, line([x0, yLow], [x1, yLow]));
    await expect.poll(async () => (await savedStrokes(page)).length).toBe(2);

    await page.getByRole('button', { name: 'Eraser', exact: true }).click();
    await penStroke(cdp, line([x0 - 30, yTop], [x1 + 30, yTop], 40));

    await expect
      .poll(async () => {
        const strokes = (await savedStrokes(page)) as Array<{ points: Array<{ y: number }> }>;
        return strokes.map((s) => s.points.every((p) => p.y > 0.5));
      })
      .toEqual([true]);
  });

  test('the smallest eraser takes a speck out of a line, shows its true size, and is remembered', async ({ page }) => {
    // Quick-tap sizes from before there were small ones.
    await page.addInitScript(() => {
      if (!localStorage.getItem('folio-fav-sizes-v1'))
        localStorage.setItem('folio-fav-sizes-v1', JSON.stringify({ eraser: [0.014, 0.024, 0.042] }));
    });
    await importAndOpen(page, PAGES);
    await setLayout(page, 1);
    const cdp = await page.context().newCDPSession(page);
    await page.getByRole('button', { name: 'Pen', exact: true }).click();
    const box = await pageBox(page, 1);
    const y = box.y + box.height * 0.4;
    await penStroke(cdp, line([box.x + box.width * 0.2, y], [box.x + box.width * 0.8, y], 30));
    await expect.poll(async () => (await savedStrokes(page)).length).toBe(1);

    await page.getByRole('button', { name: 'Eraser', exact: true }).click();
    // One of the quick-tap sizes is small, also for someone who had the old ones.
    await expect(page.getByRole('button', { name: 'Select size preset' })).toHaveCount(4);
    const slider = page.getByRole('slider', { name: 'eraser size' });
    await slider.press('Home');
    await expect(slider).toHaveAttribute('aria-valuetext', 'Size 0.4');
    const x = box.x + box.width * 0.5;
    await penStroke(cdp, line([x, y - 12], [x, y + 12], 12), 0.6, async () => {
      const ring = await page.locator('[data-eraser]').boundingBox();
      expect(ring!.width).toBeLessThan(4);
    });
    // Two pieces, with a gap no wider than a notehead's third.
    await expect.poll(async () => (await savedStrokes(page)).length).toBe(2);
    const [a, b] = (await savedStrokes(page)) as Array<{ points: Array<{ x: number }> }>;
    const xs = [a, b].map((s) => s.points.map((p) => p.x)).sort((p, q) => p[0] - q[0]);
    const gap = Math.min(...xs[1]) - Math.max(...xs[0]);
    expect(gap).toBeGreaterThan(0);
    expect(gap * box.width).toBeLessThan(6);

    // Each step of the slider is finer where the sizes are.
    for (let i = 0; i < 10; i++) await slider.press('ArrowRight');
    expect(Number((await slider.getAttribute('aria-valuetext'))!.slice(5))).toBeLessThan(1);
    await slider.press('End');
    await expect(slider).toHaveAttribute('aria-valuetext', 'Size 60');
  });
});

test.describe('ink that crosses itself', () => {
  /** Paints a line of more than 256 points in pieces, as Safari on iPad does (WebKit bug 223799). */
  const paintLongLinesInPieces = (page: Page) =>
    page.addInitScript(() => {
      const proto = CanvasRenderingContext2D.prototype;
      const { beginPath, moveTo, lineTo, stroke } = proto;
      const paths = new WeakMap<CanvasRenderingContext2D, Array<[number, number]>>();
      proto.beginPath = function () {
        paths.set(this, []);
        beginPath.call(this);
      };
      proto.moveTo = function (x, y) {
        paths.get(this)?.push([x, y]);
        moveTo.call(this, x, y);
      };
      proto.lineTo = function (x, y) {
        paths.get(this)?.push([x, y]);
        lineTo.call(this, x, y);
      };
      proto.stroke = function (...args: []) {
        const pts = paths.get(this) ?? [];
        if (pts.length <= 256) return stroke.apply(this, args);
        const w = window as unknown as { linesInPieces?: number };
        w.linesInPieces = (w.linesInPieces ?? 0) + 1;
        for (let from = 0; from < pts.length - 1; from += 255) {
          beginPath.call(this);
          moveTo.call(this, ...pts[from]);
          for (const p of pts.slice(from + 1, from + 256)) lineTo.call(this, ...p);
          stroke.call(this);
        }
      };
    });

  /** The strongest ink on a page's finished ink layers, 0-255, and how many pixels have ink. */
  const strongestInk = (page: Page) =>
    page.evaluate(() => {
      let strongest = 0;
      let inked = 0;
      for (const c of [...document.querySelectorAll<HTMLCanvasElement>('[data-page="1"] canvas')].slice(1)) {
        if (c.classList.contains('ink-surface') || c.width === 0) continue;
        const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] > 0) inked++;
          if (data[i] > strongest) strongest = data[i];
        }
      }
      return { strongest, inked };
    });

  // The strongest one layer can be: the tool's opacity, and for the pencil also its grain's.
  for (const [tool, oneLayer] of [
    ['Highlighter', 0.36 * 255],
    ['Pencil', 0.88 * 0.88 * 255],
  ] as const) {
    test(`${tool.toLowerCase()}: going back and forth without lifting the pen stays one even layer`, async ({ page }) => {
      await paintLongLinesInPieces(page);
      await importAndOpen(page, PAGES);
      await setLayout(page, 1);
      const cdp = await page.context().newCDPSession(page);
      await page.getByRole('button', { name: tool, exact: true }).click();
      const box = await pageBox(page, 1);
      // Loops over the same spot, again and again.
      const loops = Array.from({ length: 700 }, (_, i): [number, number] => [
        box.x + box.width * (0.45 + 0.12 * Math.cos(i / 6) + 0.0001 * i),
        box.y + box.height * (0.4 + 0.05 * Math.sin(i / 6)),
      ]);
      await penStroke(cdp, loops);
      await expect.poll(async () => (await savedStrokes(page)).length).toBe(1);
      await expect.poll(async () => (await strongestInk(page)).inked).toBeGreaterThan(2000);
      const whole = await strongestInk(page);
      expect(whole.strongest).toBeLessThanOrEqual(oneLayer + 2);
      expect(await page.evaluate(() => (window as unknown as { linesInPieces?: number }).linesInPieces)).toBeGreaterThan(0);

      // Erasing repaints only the part that changed: still one layer, and less ink.
      await page.getByRole('button', { name: 'Eraser', exact: true }).click();
      const x = box.x + box.width * 0.57;
      await penStroke(cdp, line([x, box.y + box.height * 0.38], [x, box.y + box.height * 0.42]));
      await expect.poll(async () => (await strongestInk(page)).inked).toBeLessThan(whole.inked);
      expect((await strongestInk(page)).strongest).toBeLessThanOrEqual(oneLayer + 2);
    });
  }
});

test.describe('auto-scroll', () => {
  test('turns at its pace, pauses, restarts its count after a manual turn, and stops at the end', async ({ page }) => {
    await page.clock.install();
    await importAndOpen(page, 6);
    await setLayout(page, 1);
    await page.getByLabel('Auto-Scroll').click();
    const pill = page.getByRole('group', { name: 'Auto-scroll' });
    await expect(pill).toBeVisible();
    await expect(pill.locator('[aria-live]')).toHaveText('30 s / page');
    const faster = page.getByLabel('Faster');
    while (await faster.isEnabled()) await faster.click();
    await expect(pill.locator('[aria-live]')).toHaveText('3 s / page');

    await page.clock.pauseAt(Date.now() + 1000);
    await page.getByLabel('Start auto-scroll').click();
    await page.clock.runFor(2800);
    await expectPages(page, [1]);
    await page.clock.runFor(300);
    await expectPages(page, [2]);
    await page.clock.runFor(3000);
    await expectPages(page, [3]);

    await page.getByLabel('Pause auto-scroll').click();
    await page.clock.runFor(10_000);
    await expectPages(page, [3]);

    await page.getByLabel('Start auto-scroll').click();
    await page.clock.runFor(2000);
    await key(page, 'ArrowRight');
    await expectPages(page, [4]);
    await page.clock.runFor(2000);
    await expectPages(page, [4]); // the count started again at the manual turn
    await page.clock.runFor(1100);
    await expectPages(page, [5]);

    await page.clock.runFor(3100);
    await expectPages(page, [6]);
    await expect(page.getByLabel('Start auto-scroll')).toBeVisible(); // stopped by itself
    await page.getByLabel('Close auto-scroll').click();
    await expect(pill).toHaveCount(0);
  });

  test('stops when the app is hidden (screen locked, another app)', async ({ page }) => {
    await page.clock.install();
    await importAndOpen(page, 6);
    await setLayout(page, 1);
    await page.getByLabel('Auto-Scroll').click();
    const faster = page.getByLabel('Faster');
    while (await faster.isEnabled()) await faster.click();
    await page.clock.pauseAt(Date.now() + 1000);
    await page.getByLabel('Start auto-scroll').click();
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByLabel('Start auto-scroll')).toBeVisible();
    await page.clock.runFor(20_000);
    await expectPages(page, [1]);
  });

  test('with half-page turns it moves half a page per step', async ({ page }) => {
    await page.clock.install();
    await importAndOpen(page, 6);
    await setLayout(page, 1);
    await page.getByRole('button', { name: 'Page Layout & Visual Flip Timeline' }).click();
    await page.locator('dialog[open]').getByRole('button', { name: 'Half Page' }).click();
    await closeLayout(page);
    await page.getByLabel('Auto-Scroll').click();
    const faster = page.getByLabel('Faster');
    while (await faster.isEnabled()) await faster.click();
    await page.clock.pauseAt(Date.now() + 1000);
    await page.getByLabel('Start auto-scroll').click();
    await page.clock.runFor(1600);
    await expect.poll(() => shown(page)).toEqual({ pages: expect.any(Array), top: 2, bottom: 1 });
    await page.clock.runFor(1500);
    await expect.poll(() => shown(page)).toEqual({ pages: [2], top: null, bottom: null });
  });
});

test.describe('the library under the reader', () => {
  test.use({ viewport: { width: 760, height: 520 } });

  test('a score opens at the top with the library scrolled down, the search box let go, and back finds the same spot', async ({ page }) => {
    await page.goto('./');
    const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
    await page.getByRole('button', { name: 'Import PDFs or Images' }).or(dialog).first().waitFor();
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
    await dialog.locator('input[type=file]').setInputFiles(
      Array.from({ length: 14 }, (_, i) => ({
        name: `Etude ${String(i + 1).padStart(2, '0')}.pdf`,
        mimeType: 'application/pdf',
        buffer: makeScorePdf(3),
      })),
    );
    await dialog.getByRole('button', { name: 'Import 14 Scores' }).click();
    await expect(page.locator('article[data-score-id]')).toHaveCount(14, { timeout: 60_000 });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close()));

    const box = page.locator('.library-scroll');
    const libraryY = await box.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    expect(libraryY).toBeGreaterThan(200);
    const search = page.locator('input[aria-label="Search library"]:visible').first();
    await search.focus();

    // As on iPad Safari, the tap leaves focus (and the keyboard) on the search box.
    await page.locator('article[data-score-id]').last().locator('> button').first().dispatchEvent('click');
    await page.locator('[data-page]').first().waitFor();
    const reader = await page.evaluate(() => ({
      y: window.scrollY,
      typing: document.activeElement instanceof HTMLInputElement,
      backTop: document.querySelector('[aria-label="Back to Library"]')!.getBoundingClientRect().top,
    }));
    expect(reader).toEqual({ y: 0, typing: false, backTop: expect.any(Number) });
    expect(reader.backTop).toBeGreaterThanOrEqual(0);
    expect(reader.backTop).toBeLessThan(80);

    await page.locator('[aria-label="Back to Library"]').click();
    await page.locator('[data-page]').first().waitFor({ state: 'detached' });
    expect(Math.abs((await box.evaluate((el) => el.scrollTop)) - libraryY)).toBeLessThanOrEqual(2);
  });
});

test.describe('back and forward on a computer', () => {
  test("the mouse's back button leaves the score, forward goes back into it, and the page never leaves Folio", async ({ page }) => {
    // A page before Folio, so a Back the app let through would leave it.
    await page.goto('about:blank');
    await importAndOpen(page, PAGES);
    await setLayout(page, 1);
    const app = page.url();
    const cdp = await page.context().newCDPSession(page);
    const box = await pageBox(page);
    const click = async (button: 'back' | 'forward') => {
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button, buttons: button === 'back' ? 8 : 16, clickCount: 1, ...at });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button, buttons: 0, clickCount: 1, ...at });
    };
    await key(page, 'ArrowRight');
    await expectPages(page, [2]);

    // Back closes an open window first, as Esc does, and stays in the score.
    await page.getByRole('button', { name: 'Page Layout & Visual Flip Timeline' }).click();
    await expect(page.locator('dialog[open]')).toBeVisible();
    await click('back');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expectPages(page, [2]);

    await click('back');
    await page.locator('[data-page]').first().waitFor({ state: 'detached' });
    await expect(page.locator('article[data-score-id]').first()).toBeVisible();
    expect(page.url()).toBe(app);

    await click('forward');
    await expectPages(page, [2]);
    expect(page.url()).toBe(app);

    // So do Alt+← and Alt+→, which don't turn pages.
    await key(page, 'Alt+ArrowLeft');
    await page.locator('[data-page]').first().waitFor({ state: 'detached' });
    await key(page, 'Alt+ArrowRight');
    await expectPages(page, [2]);
    expect(page.url()).toBe(app);
  });
});

test.describe('opening from search', () => {
  test.use({ viewport: { width: 760, height: 520 } });

  /** Saved opening pages of one score, straight from the app's page store. */
  const savedPages = (page: Page, scoreId: string) =>
    page.evaluate(
      (id) =>
        new Promise<number>((resolve, reject) => {
          const req = indexedDB.open('folio-page-cache-v1');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('pageCache')) return (db.close(), resolve(0));
            const keys = db.transaction('pageCache').objectStore('pageCache').getAllKeys();
            keys.onsuccess = () => {
              db.close();
              resolve(keys.result.filter((k) => String(k).startsWith(`${id}:`)).length);
            };
            keys.onerror = () => reject(keys.error);
          };
        }),
      scoreId,
    );

  test('a score found by search gets its first pages saved at once, before the library would start on its own', async ({ page }) => {
    await page.goto('./');
    const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
    await page.getByRole('button', { name: 'Import PDFs or Images' }).or(dialog).first().waitFor();
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
    const titles = ['Alpha Prelude', 'Beta Etude', 'Gamma Nocturne', 'Gavotte in D', 'Epsilon March', 'Zeta Minuet'];
    await dialog.locator('input[type=file]').setInputFiles(
      titles.map((t) => ({ name: `${t}.pdf`, mimeType: 'application/pdf', buffer: makeScorePdf(4) })),
    );
    await dialog.getByRole('button', { name: `Import ${titles.length} Scores` }).click();
    await expect(page.locator('article[data-score-id]')).toHaveCount(titles.length, { timeout: 60_000 });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close()));
    const card = (title: string) => page.locator('article[data-score-id]', { has: page.locator('h2', { hasText: title }) });
    const gamma = (await card('Gamma Nocturne').getAttribute('data-score-id'))!;

    // Two others opened lately, so the library would warm those first by itself.
    for (const t of ['Alpha Prelude', 'Beta Etude']) {
      await card(t).locator('> button').first().click();
      await page.locator('[data-page]').first().waitFor();
      await page.locator('[aria-label="Back to Library"]').click();
      await page.locator('[data-page]').first().waitFor({ state: 'detached' });
    }
    // As if every score came by sync: nothing saved.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('folio-page-cache-v1');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const tx = req.result.transaction('pageCache', 'readwrite');
            tx.objectStore('pageCache').clear();
            tx.oncomplete = () => (req.result.close(), resolve());
            tx.onerror = () => reject(tx.error);
          };
        }),
    );
    await page.reload();
    await page.locator('article[data-score-id]').first().waitFor();

    // The library starts saving by itself 3 s after it shows; typing starts it at once, also
    // when the last letter is the one that changes the results.
    const search = page.locator('input[aria-label="Search library"]:visible').first();
    await search.pressSequentially('gam', { delay: 120 });
    await expect(page.locator('article[data-score-id]')).toHaveCount(1);
    await expect.poll(() => savedPages(page, gamma), { timeout: 2000 }).toBeGreaterThan(0);

    await card('Gamma Nocturne').locator('> button').first().click();
    await expectPages(page, [1]);
  });
});

test.describe('starting the app', () => {
  const importTwo = async (page: Page) => {
    await page.goto('./');
    const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
    await page.getByRole('button', { name: 'Import PDFs or Images' }).or(dialog).first().waitFor();
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
    await dialog.locator('input[type=file]').setInputFiles(
      ['Alpha Prelude', 'Beta Etude'].map((t) => ({ name: `${t}.pdf`, mimeType: 'application/pdf', buffer: makeScorePdf(4) })),
    );
    await dialog.getByRole('button', { name: 'Import 2 Scores' }).click();
    await expect(page.locator('article[data-score-id]')).toHaveCount(2, { timeout: 60_000 });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close()));
  };
  const kept = (page: Page) =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('folio-start:'));
      return key ? (JSON.parse(localStorage.getItem(key)!) as { html: string }).html : null;
    });
  /** Holds the app's code back, as a slow device would. */
  const holdApp = async (page: Page) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route('**/assets/index-*.js', async (route) => {
      await held;
      await route.continue();
    });
    return release;
  };

  test('shows the library as it was before any code has run, and a score tapped then opens', async ({ page }) => {
    await importTwo(page);
    await expect.poll(() => kept(page), { timeout: 15_000 }).toContain('Beta Etude');
    const place = () => page.locator('article', { hasText: 'Beta Etude' }).first().boundingBox();
    const before = await place();

    const release = await holdApp(page);
    await page.reload({ waitUntil: 'commit' });
    const picture = page.locator('#start-picture');
    await expect(picture.locator('[data-start-score]')).toHaveCount(2);
    // Where it was, with its cover.
    expect(await place()).toEqual(before);
    expect(await picture.locator('[data-start-score] img').first().evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(100);
    const box = (await place())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 3);
    release();
    await page.locator('[data-page]').first().waitFor();
    await expect(picture).toHaveCount(0);
    expect(await page.title()).toContain('Folio');
    await expect(page.locator('body')).toContainText('Beta Etude');
  });

  test('the live library takes over in the same place, and works', async ({ page }) => {
    await importTwo(page);
    await expect.poll(() => kept(page), { timeout: 15_000 }).toContain('Alpha Prelude');
    const card = page.locator('article[data-score-id]', { hasText: 'Alpha Prelude' });
    const before = await card.boundingBox();
    await page.reload();
    await expect(page.locator('#start-picture')).toHaveCount(0);
    expect(await card.boundingBox()).toEqual(before);
    await card.locator('> button').first().click();
    await page.locator('[data-page]').first().waitFor();
  });

  test('leaving from inside a score, the next start already has it as the last opened', async ({ page }) => {
    await importTwo(page);
    await page.evaluate(() => localStorage.setItem('folio-library-sort-v1', 'lastOpened'));
    await page.reload();
    const first = () => page.locator('article[data-score-id]').first();
    const last = (await page.locator('article[data-score-id]').last().locator('h2').textContent())!;
    await page.waitForTimeout(500);
    await page.locator('article[data-score-id]').last().locator('> button').first().click();
    await page.locator('[data-page]').first().waitFor();
    // Another app comes to the front.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const firstTitle = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html!, 'text/html');
      return doc.querySelector('[data-start-score] h2')?.textContent;
    }, await kept(page));
    expect(firstTitle).toBe(last);
    // The open score is still there, and going back works as before.
    await expect(page.locator('html')).toHaveClass(/folio-reading/);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.locator('[aria-label="Back to Library"]').click();
    await expect(first().locator('h2')).toHaveText(last);
  });

  test('a deleted score is not in the next start', async ({ page }) => {
    await importTwo(page);
    await expect.poll(() => kept(page), { timeout: 15_000 }).toContain('Beta Etude');
    const id = await page.locator('article[data-score-id]', { hasText: 'Beta Etude' }).getAttribute('data-score-id');
    // As sync does when it was deleted on another device: gone from the library.
    await page.evaluate(
      (id) =>
        new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('folio-sheet-music-v1');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const tx = req.result.transaction('scores', 'readwrite');
            tx.objectStore('scores').delete(id!);
            tx.oncomplete = () => (req.result.close(), resolve());
          };
        }),
      id,
    );
    await page.reload();
    await expect(page.locator('article[data-score-id]')).toHaveCount(1);
    await expect.poll(() => kept(page), { timeout: 15_000 }).not.toContain('Beta Etude');
  });
});

// iPad Safari's own drawing can't be run here. These hold the page to what it needs (WebKit's
// LocalFrameView::fixedContainerEdges and RenderLayerCompositor::requiresCompositingForPosition).
test.describe('the bars at the top, on iPad', () => {
  /** The bar iPadOS takes the status bar's color from: the topmost one, 4px from the top. */
  const topmost = (page: Page) =>
    page.evaluate(() => {
      const style = document.createElement('style');
      // It looks past pointer-events, and the band is only there on iPad.
      style.textContent = '.ios-top-band{display:block!important}*{pointer-events:auto!important}';
      document.head.append(style);
      const el = document.elementFromPoint(innerWidth / 2, 4);
      style.remove();
      return el?.className ?? null;
    });

  test('the status bar takes its color from the band that never goes away', async ({ page }) => {
    await importAndOpen(page, 2);
    expect(await topmost(page)).toBe('ios-top-band');
    await page.locator('[aria-label="Back to Library"]').click();
    expect(await topmost(page)).toBe('ios-top-band');
    // Also under the picture of the library a start shows first.
    await page.evaluate(() => {
      const picture = document.createElement('div');
      picture.id = 'start-picture';
      picture.style.cssText = 'position:fixed;inset:0;z-index:60';
      document.body.append(picture);
    });
    expect(await topmost(page)).toBe('ios-top-band');
  });

  test('the page never scrolls: the library does, under a header nothing can move or get behind', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 700 });
    await page.goto('./');
    const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
    await page.getByRole('button', { name: 'Import PDFs or Images' }).or(dialog).first().waitFor();
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
    await dialog.locator('input[type=file]').setInputFiles(
      Array.from({ length: 24 }, (_, i) => ({ name: `Etude ${i + 1}.pdf`, mimeType: 'application/pdf', buffer: makeScorePdf(1) })),
    );
    await dialog.getByRole('button', { name: 'Import 24 Scores' }).click();
    await expect(page.locator('article[data-score-id]')).toHaveCount(24, { timeout: 60_000 });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close()));
    const look = () =>
      page.evaluate(() => {
        const header = document.querySelector('.folio-library > header')!;
        const box = document.querySelector('.library-scroll')!;
        const bar = document.querySelector('.library-bar')!.getBoundingClientRect();
        return {
          page: [scrollY, document.documentElement.scrollHeight - innerHeight, document.body.scrollTop],
          headerIs: getComputedStyle(header).position,
          headerTop: header.getBoundingClientRect().top,
          gap: box.getBoundingClientRect().top - header.getBoundingClientRect().bottom,
          scrolled: box.scrollTop > 0,
          barStuck: Math.abs(bar.top - box.getBoundingClientRect().top) < 1,
        };
      });
    const still = { page: [0, 0, 0], headerIs: 'relative', headerTop: 0, gap: 0 };
    expect(await look()).toEqual({ ...still, scrolled: false, barStuck: false });
    await page.mouse.move(400, 400);
    for (const dy of [600, 3000, -900, 5000]) {
      await page.mouse.wheel(0, dy);
      await expect.poll(look).toEqual({ ...still, scrolled: true, barStuck: true });
    }
    // The keys that scroll a page scroll the library, with nothing clicked first.
    await page.reload();
    await page.locator('article[data-score-id]').first().waitFor();
    await expect(page.locator('#start-picture')).toHaveCount(0);
    await page.keyboard.press('PageDown');
    await expect.poll(async () => (await look()).scrolled).toBe(true);
    expect((await look()).page).toEqual([0, 0, 0]);
  });

  test('the library keeps its bars tied to the screen while a score is open', async ({ page }) => {
    await importAndOpen(page, 2);
    await expect(page.locator('html')).toHaveClass(/folio-reading/);
    const bars = await page.evaluate(() =>
      ['.library-bar'].map((selector) => {
        const bar = document.querySelector<HTMLElement>(selector)!;
        const tiedTo: string[] = [];
        for (let el = bar.parentElement; el; el = el.parentElement) {
          const s = getComputedStyle(el);
          if (s.contentVisibility !== 'visible' || s.contain !== 'none' || s.transform !== 'none') tiedTo.push(el.className);
        }
        return { tiedTo, skipped: !bar.checkVisibility(), inert: bar.inert };
      }),
    );
    expect(bars).toEqual([
      { tiedTo: [], skipped: false, inert: true },
    ]);
    // The cards aren't worked on meanwhile, and the score is what you see and reach.
    expect(await page.locator('article[data-score-id]').first().evaluate((el) => el.checkVisibility())).toBe(false);
    const inReader = (x: number, y: number) =>
      page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.folio-library') === null, [x, y]);
    for (const y of [5, 30, 90, 400, 800]) expect(await inReader(590, y), `at ${y}`).toBe(true);
    await page.locator('[aria-label="Back to Library"]').click();
    await expect(page.locator('.folio-library > header')).not.toHaveAttribute('inert');
  });
});

test('a browser whose workers cannot draw (Safari before 16.4) still opens and turns pages', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as unknown as { OffscreenCanvas?: unknown }).OffscreenCanvas;
  });
  await importAndOpen(page);
  await setLayout(page, 1);
  const painted = (n: number) =>
    page.evaluate((n) => {
      const c = [...document.querySelectorAll<HTMLCanvasElement>(`[data-page="${n}"] canvas`)][0];
      if (!c?.width) return false;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 80 && d[i + 3] > 200) return true;
      return false;
    }, n);
  await expect.poll(() => painted(1)).toBe(true);
  await key(page, 'ArrowRight');
  await expectPages(page, [2]);
  await expect.poll(() => painted(2)).toBe(true);
});

test('no score ever opens on a page that stays blank (a slow device, nothing saved yet)', async ({ page }) => {
  test.slow();
  await page.goto('./');
  const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
  await page.getByRole('button', { name: 'Import PDFs or Images' }).or(dialog).first().waitFor();
  if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
  const count = 16;
  await dialog.locator('input[type=file]').setInputFiles(
    Array.from({ length: count }, (_, i) => ({ name: `Study ${i + 10}.pdf`, mimeType: 'application/pdf', buffer: makeScorePdf(3 + (i % 5)) })),
  );
  await dialog.getByRole('button', { name: `Import ${count} Scores` }).click();
  await expect(page.locator('article[data-score-id]')).toHaveCount(count, { timeout: 60_000 });
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close()));
  const ids = await page.locator('article[data-score-id]').evaluateAll((cards) => cards.map((c) => (c as HTMLElement).dataset.scoreId!));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  // Its page drawn while the reader is being built, in every order the two can finish.
  for (const id of ids) {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const req = indexedDB.open('folio-page-cache-v1');
          req.onsuccess = () => {
            const tx = req.result.transaction('pageCache', 'readwrite');
            tx.objectStore('pageCache').clear();
            tx.oncomplete = () => (req.result.close(), resolve());
          };
        }),
    );
    await page.locator(`article[data-score-id="${id}"] > button`).first().dispatchEvent('click');
    const drawn = () =>
      page.evaluate(() => {
        const pages = [...document.querySelectorAll('[data-page]')];
        return (
          pages.length > 0 &&
          pages.every((p) => {
            const c = p.querySelector('canvas');
            if (!c?.width) return false;
            const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
            for (let i = 0; i < d.length; i += 40) if (d[i] < 90) return true;
            return false;
          })
        );
      });
    await expect.poll(drawn, { message: `score ${id} is on screen` }).toBe(true);
    await page.locator('[aria-label="Back to Library"]').dispatchEvent('click');
    await page.locator('[data-page]').first().waitFor({ state: 'detached' });
  }
});

test.describe('adding files', () => {
  const add = async (page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) => {
    const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
    // The big button of an empty library, or the one in the bar at the top.
    const button = page.getByRole('button', { name: /^Import( PDFs or Images)?$/ }).first();
    await button.or(dialog).first().waitFor();
    if (!(await dialog.isVisible())) await button.click();
    await dialog.locator('input[type=file]').setInputFiles(files);
    await dialog.locator('button[type=submit]').click();
    return dialog;
  };
  const pdf = (title: string) => ({ name: `${title}.pdf`, mimeType: 'application/pdf', buffer: makeScorePdf(2) });

  test('a photo taken with the iPad turned comes in upright, and no bigger than the photo', async ({ page }) => {
    await page.goto('./');
    // A wide picture, dark on its left, marked "turn me a quarter to the right" as a camera does.
    const bytes = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 1200;
      c.height = 900;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, 1200, 900);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 200, 900);
      const jpeg = new Uint8Array(await (await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg'))).arrayBuffer());
      const exif = [0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
      return [...jpeg.slice(0, 2), ...exif, ...jpeg.slice(2)];
    });
    await add(page, [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(bytes) }]);
    await page.locator('article[data-score-id]').first().waitFor({ timeout: 30_000 });
    const kept = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const req = indexedDB.open('folio-sheet-music-v1');
          req.onsuccess = () => {
            const all = req.result.transaction('pdfs').objectStore('pdfs').getAll();
            all.onsuccess = () => (req.result.close(), resolve((all.result[0] as ArrayBuffer).byteLength));
          };
        }),
    );
    expect(kept).toBeLessThan(bytes.length + 1500);
    await openFirstScore(page);
    // Taller than wide now, with the dark side at the top.
    const look = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>('[data-page] canvas')!;
        const dark = (x: number, y: number) => c.getContext('2d')!.getImageData(c.width * x, c.height * y, 1, 1).data[0] < 90;
        return { tall: c.height > c.width, top: dark(0.5, 0.05), bottom: dark(0.5, 0.95), left: dark(0.05, 0.5) };
      });
    await expect.poll(look).toEqual({ tall: true, top: true, bottom: false, left: false });
  });

  test('a file it cannot use is named, with what to do, and the others still come in', async ({ page }) => {
    await page.goto('./');
    const dialog = await add(page, [
      pdf('Good One'),
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
      { name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf at all') },
    ]);
    await expect(dialog).toContainText("notes.txt: Folio can't open this kind of file.");
    await expect(dialog).toContainText("broken.pdf: This file is damaged or isn't really a PDF.");
    await expect(page.locator('article[data-score-id]')).toHaveCount(1);
  });

  test('a score added in one tab is there in another after coming back from a score', async ({ page, context }) => {
    await page.goto('./');
    await add(page, [pdf('First Score')]);
    await page.locator('article[data-score-id]').first().waitFor({ timeout: 30_000 });
    const other = await context.newPage();
    await blockOutside(other);
    await other.goto('./');
    await expect(other.locator('article[data-score-id]')).toHaveCount(1);
    await page.bringToFront();
    await add(page, [pdf('Second Score')]);
    await expect(page.locator('article[data-score-id]')).toHaveCount(2, { timeout: 30_000 });
    await other.bringToFront();
    await other.locator('article[data-score-id] > button').first().click();
    await other.locator('[data-page]').first().waitFor();
    await other.locator('[aria-label="Back to Library"]').click();
    await expect(other.locator('article[data-score-id]')).toHaveCount(2);
  });
});

test.describe('the compact copies the library starts from', () => {
  type Raw = { id: string; title: string; updatedAt: number; annotations: { strokes: { points: unknown[] }[] } };
  /** Straight from the database: the records, and which have a compact copy. */
  const stores = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<{ scores: Raw[]; light: string[] }>((resolve, reject) => {
          const req = indexedDB.open('folio-sheet-music-v1');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const tx = req.result.transaction(['scores', 'light']);
            const scores = tx.objectStore('scores').getAll();
            const light = tx.objectStore('light').getAllKeys();
            tx.oncomplete = () => (req.result.close(), resolve({ scores: scores.result, light: light.result as string[] }));
          };
        }),
    );
  /** Saves a record as an older version of Folio would: knowing nothing of copies. */
  const saveAsOldVersion = (page: Page, title: string, change: { title?: string; strokes?: number }) =>
    page.evaluate(
      ([title, change]) =>
        new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('folio-sheet-music-v1');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const tx = req.result.transaction('scores', 'readwrite');
            const all = tx.objectStore('scores').getAll();
            all.onsuccess = () => {
              const s = all.result.find((r: { title: string }) => r.title === title);
              s.updatedAt = Date.now();
              if (change.title) s.title = change.title;
              s.annotations.strokes = Array.from({ length: change.strokes ?? 0 }, (_, i) => ({
                id: `old-${i}`,
                page: 1,
                tool: 'pen',
                color: '#e11d48',
                width: 6,
                opacity: 1,
                layer: 'over',
                points: Array.from({ length: 30 }, (_, k) => ({ x: 0.2 + k * 0.02, y: 0.3 + i * 0.1, pressure: 0.6 })),
              }));
              tx.objectStore('scores').put(s);
            };
            tx.oncomplete = () => (req.result.close(), resolve());
            tx.onerror = () => reject(tx.error);
          };
        }),
      [title, change] as const,
    );

  test('markings and changes are never lost to an out-of-date copy', async ({ page }) => {
    await page.goto('./');
    const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
    await page.getByRole('button', { name: 'Import PDFs or Images' }).or(dialog).first().waitFor();
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
    await dialog.locator('input[type=file]').setInputFiles(
      ['One', 'Two', 'Three'].map((t) => ({ name: `${t}.pdf`, mimeType: 'application/pdf', buffer: makeScorePdf(2) })),
    );
    await dialog.getByRole('button', { name: 'Import 3 Scores' }).click();
    await expect(page.locator('article[data-score-id]')).toHaveCount(3, { timeout: 60_000 });
    expect((await stores(page)).light).toHaveLength(3);
    const titles = () => page.locator('article[data-score-id] h2').allTextContents();

    // The one saved last, saved again: its place in the order gives nothing away.
    const last = (await stores(page)).scores.sort((a, b) => b.updatedAt - a.updatedAt)[0].title;
    await saveAsOldVersion(page, last, { title: 'Latest changed', strokes: 2 });
    await page.reload();
    await expect.poll(titles).toContain('Latest changed');

    // Then another one, which moves in the order.
    const other = (await stores(page)).scores.find((s) => s.title !== 'Latest changed')!.title;
    await saveAsOldVersion(page, other, { title: 'Other changed', strokes: 3 });
    await page.reload();
    await expect.poll(titles).toContain('Other changed');
    await expect.poll(titles).toContain('Latest changed');

    // The copies are made anew by themselves, and the markings are on the page and still whole
    // after a change that has nothing to do with them.
    await page.waitForTimeout(6000);
    await page.reload();
    const card = page.locator('article[data-score-id]', { hasText: 'Other changed' });
    await card.locator('> button').first().click();
    await page.locator('[data-page]').first().waitFor();
    await expect.poll(() => inkPixels(page, 1)).toBeGreaterThan(500);
    await page.locator('[aria-label="Back to Library"]').click();
    await page.waitForTimeout(1500);
    const after = await stores(page);
    expect(after.light).toHaveLength(3);
    const saved = after.scores.find((s) => s.title === 'Other changed')!;
    expect(saved.annotations.strokes.map((s) => s.points.length)).toEqual([30, 30, 30]);
  });
});

test.describe('the overview beside the library', () => {
  type Mark = 'favorite' | 'recent' | 'last-opened';
  /** How many pixels of the map are the theme's color for a mark; or of its part for the shelf. */
  const marked = (page: Page, mark: Mark, shelfOnly = false) =>
    page.evaluate(([mark, shelfOnly]) => {
      const c = document.querySelector<HTMLCanvasElement>('[role=scrollbar][aria-label^="Library overview"] canvas');
      if (!c) return -1;
      const hex = getComputedStyle(document.documentElement).getPropertyValue(`--${mark}`).trim();
      const want = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
      let end = data.length;
      if (shelfOnly) {
        const shelf = document.querySelector('[data-recent-id]')?.parentElement!.getBoundingClientRect();
        if (!shelf) return 0;
        const last = [...document.querySelectorAll('article[data-score-id]')].at(-1)!.getBoundingClientRect().bottom;
        end = Math.round((c.height * shelf.height) / (last - shelf.top)) * c.width * 4;
      }
      let count = 0;
      for (let i = 0; i < end; i += 4)
        if (data[i + 3] > 200 && want.every((v, k) => Math.abs(data[i + k] - v) < 12)) count++;
      return count;
    }, [mark, shelfOnly] as const);
  /** The color a card's border has, as one of the marks; both, for one split corner to corner. */
  const border = (page: Page, selector: string) =>
    page.locator(selector).first().evaluate((el) => {
      const probe = document.createElement('i');
      document.body.append(probe);
      const own = getComputedStyle(el);
      const seen = own.backgroundImage.includes('gradient') ? own.backgroundImage : own.borderTopColor;
      const found = ['favorite', 'recent', 'last-opened']
        .map((m) => {
          probe.style.color = `var(--${m})`;
          return [m, seen.indexOf(getComputedStyle(probe).color)] as const;
        })
        .filter(([, at]) => at >= 0)
        .sort((a, b) => a[1] - b[1]);
      probe.remove();
      return found.map(([m]) => m).join('+') || 'plain';
    });

  const importEighteen = async (page: Page) => {
    await page.goto('./');
    const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
    await page.getByRole('button', { name: 'Import PDFs or Images' }).or(dialog).first().waitFor();
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
    await dialog.locator('input[type=file]').setInputFiles(
      Array.from({ length: 18 }, (_, i) => ({
        name: `Etude ${String(i + 1).padStart(2, '0')}.pdf`,
        mimeType: 'application/pdf',
        buffer: makeScorePdf(2),
      })),
    );
    await dialog.getByRole('button', { name: 'Import 18 Scores' }).click();
    const cards = page.locator('article[data-score-id]');
    await expect(cards).toHaveCount(18, { timeout: 60_000 });
  };

  test('it shows favourites and the Recently Played shelf, and a press goes where it points', async ({ page }) => {
    await importEighteen(page);
    const cards = page.locator('article[data-score-id]');
    // Scores just added are on the shelf too: six, as it is set at first.
    const shelf = page.locator('[data-recent-id]');
    await expect(shelf).toHaveCount(6);
    const map = page.getByRole('scrollbar', { name: /Library overview/ });
    await expect(map).toBeVisible();
    expect(await marked(page, 'favorite')).toBe(0);
    expect(await marked(page, 'recent')).toBeGreaterThan(20);
    // Added, but not opened yet.
    expect(await marked(page, 'last-opened')).toBe(0);

    const id = await shelf.first().getAttribute('data-recent-id');
    const card = page.locator(`article[data-score-id="${id}"]`);
    await card.hover();
    await card.locator('button[title="Favorite"]').click();
    await expect.poll(() => marked(page, 'favorite')).toBeGreaterThan(20);
    // On the shelf too. That they are recent goes without saying there: only the grid marks it.
    await expect.poll(() => marked(page, 'favorite', true)).toBeGreaterThan(5);
    expect(await marked(page, 'recent', true)).toBe(0);

    // Without the shelf, only the card in the grid is left.
    const count = page.getByLabel('Recently played count');
    await count.selectOption('0');
    await expect(shelf).toHaveCount(0);
    // As many recents as the shelf holds: none now.
    await expect.poll(() => marked(page, 'recent')).toBe(0);
    expect(await marked(page, 'favorite')).toBeGreaterThan(20);
    await count.selectOption('6');
    await expect.poll(() => marked(page, 'favorite', true)).toBeGreaterThan(5);
    expect(await marked(page, 'recent')).toBeGreaterThan(20);

    const box = (await map.boundingBox())!;
    const press = (y: number) => page.mouse.click(box.x + box.width / 2, box.y + y);
    await press(box.height - 4);
    await expect(cards.last()).toBeInViewport();
    await press(3);
    await expect(shelf.first()).toBeInViewport();
    expect(await page.locator('.library-scroll').evaluate((el) => el.scrollTop)).toBe(0);
    // Pressing a card's place brings that card to the middle: the ninth, by where it is on the page.
    const ninth = cards.nth(8);
    const place = await ninth.evaluate((el) => {
      const mid = (r: DOMRect) => r.top + r.height / 2;
      const shelf = document.querySelector('[data-recent-id]')!.parentElement!.getBoundingClientRect().top;
      const last = [...document.querySelectorAll('article[data-score-id]')].at(-1)!.getBoundingClientRect().bottom;
      return (mid(el.getBoundingClientRect()) - shelf) / (last - shelf);
    });
    await press(box.height * place);
    await expect(ninth).toBeInViewport({ ratio: 0.9 });
  });

  test('a press on it always counts, also after one whose end was never told', async ({ page }) => {
    await importEighteen(page);
    const map = page.getByRole('scrollbar', { name: /Library overview/ });
    await expect(map).toBeVisible();
    const box = (await map.boundingBox())!;
    const scrolled = () => page.locator('.library-scroll').evaluate((el) => el.scrollTop);
    // iPadOS takes the finger for a gesture of its own, and says nothing.
    await map.evaluate((el) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, pointerId: 77, pointerType: 'touch', clientX: r.x + 20, clientY: r.y + r.height / 2 }),
      );
    });
    await expect.poll(scrolled).toBeGreaterThan(0);
    await page.mouse.click(box.x + box.width / 2, box.y + 3);
    await expect.poll(scrolled).toBe(0);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4);
    await expect(page.locator('article[data-score-id]').last()).toBeInViewport();
  });

  test('on a phone every recent score is in view, in rows, with nothing off to the side', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await importEighteen(page);
    await page.getByLabel('Recently played count').selectOption('20');
    const shelf = page.locator('[data-recent-id]');
    await expect(shelf).toHaveCount(18);
    const boxes = await shelf.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
    for (const b of boxes) {
      expect(b.left).toBeGreaterThanOrEqual(0);
      expect(b.right).toBeLessThanOrEqual(390);
      expect(b.width).toBeGreaterThan(88);
    }
    // offsetTop: a card the mouse rests on is lifted a little, which is not a row of its own.
    const tops = await shelf.evaluateAll((els) => els.map((el) => (el as HTMLElement).offsetTop));
    expect(new Set(tops).size).toBe(6);
    expect(await page.locator('.library-scroll').evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('cards and overview mark the same scores, and the Themes window switches that off', async ({ page }) => {
    await importEighteen(page);
    const card = page.locator('article[data-score-id]').nth(2);
    const id = (await card.getAttribute('data-score-id'))!;
    const at = `article[data-score-id="${id}"]`;
    await card.locator('> button').first().click();
    await page.locator('[data-page]').first().waitFor();
    await page.locator('[aria-label="Back to Library"]').click();
    // The score just read: on its card, in words too, and on the map. Not on the shelf, where
    // everything is recent and the first one is the last opened.
    await expect(page.locator(at)).toContainText('Last opened');
    expect(await border(page, at)).toBe('last-opened');
    for (const el of await page.locator('[data-recent-id]').all())
      expect(await border(page, `[data-recent-id="${await el.getAttribute('data-recent-id')}"]`)).toBe('plain');
    await expect(page.locator('[data-recent-id]').first()).not.toContainText('Last opened');
    await expect.poll(() => marked(page, 'last-opened')).toBeGreaterThan(20);
    // The other recents say so with a clock.
    const other = await page.locator(`[data-recent-id]:not([data-recent-id="${id}"])`).first().getAttribute('data-recent-id');
    const recent = `article[data-score-id="${other}"]`;
    expect(await border(page, recent)).toBe('recent');
    await expect(page.locator(recent).getByLabel('Recently played')).toBeVisible();
    // A favorite that is recent too is both, on the card and on the map.
    await page.locator(recent).hover();
    await page.locator(recent).locator('button[title="Favorite"]').click();
    await expect.poll(() => border(page, recent)).toBe('favorite+recent');
    expect(await border(page, `[data-recent-id="${other}"]`)).toBe('favorite');
    await expect(page.locator('article[data-score-id]').nth(17)).toBeAttached();

    await page.getByRole('button', { name: 'Browse & choose color theme' }).click();
    const themes = page.getByRole('dialog', { name: 'Themes' });
    await themes.getByText('Score highlights').click();
    const flip = (name: string) => themes.getByRole('switch', { name: new RegExp(`^${name}`) }).press('Space');
    await flip('Last opened');
    await flip('Favorites');
    await flip('Recently played');
    // Off on the cards; the star is a button and stays, and the overview has its own switch.
    for (const el of [at, recent]) expect(await border(page, el)).toBe('plain');
    await expect(page.locator(at)).not.toContainText('Last opened');
    await expect(page.locator(recent).locator('button[title="Unfavorite"]')).toHaveCount(1);
    expect(await marked(page, 'last-opened')).toBeGreaterThan(20);
    expect(await marked(page, 'favorite')).toBeGreaterThan(20);
    await flip('Show them on the overview');
    await expect.poll(() => marked(page, 'last-opened')).toBe(0);
    expect(await marked(page, 'favorite')).toBe(0);
    // Remembered.
    await page.reload();
    await page.locator(at).waitFor();
    expect(await border(page, at)).toBe('plain');
  });

  test('a highlight can have a color of your own, seen on every theme and given back in one press', async ({ page }) => {
    await importEighteen(page);
    const card = page.locator('article[data-score-id]').nth(17);
    const at = `article[data-score-id="${await card.getAttribute('data-score-id')}"]`;
    await card.scrollIntoViewIfNeeded();
    await card.hover();
    await card.locator('button[title="Favorite"]').click();
    const color = () =>
      page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--favorite').trim());
    const theirs = await color();

    await page.getByRole('button', { name: 'Browse & choose color theme' }).click();
    const themes = page.getByRole('dialog', { name: 'Themes' });
    await themes.getByText('Score highlights').click();
    const picker = themes.getByLabel('Favorite color');
    await expect(themes.getByRole('button', { name: "Use the theme's colors" })).toHaveCount(0);
    await picker.fill('#ff7ac8');
    await expect.poll(color).toBe('#ff7ac8');
    expect(await border(page, at)).toMatch(/^favorite/);
    // Too dark to see on black: the same color, lighter.
    await picker.fill('#101060');
    await expect.poll(color).not.toBe('#ff7ac8');
    expect(await color()).not.toBe('#101060');
    await picker.fill('#ff7ac8');
    // Kept for the next visit and the next theme.
    await expect.poll(color).toBe('#ff7ac8');
    await themes.getByRole('button', { name: /Midnight Sapphire|Midnight/ }).first().click();
    expect(await color()).toBe('#ff7ac8');
    await page.reload();
    await page.locator('article[data-score-id]').first().waitFor();
    expect(await color()).toBe('#ff7ac8');
    await page.getByRole('button', { name: 'Browse & choose color theme' }).click();
    await themes.getByText('Score highlights').click();
    await themes.getByRole('button', { name: "Use the theme's colors" }).click();
    await expect.poll(color).not.toBe('#ff7ac8');
    expect(theirs).toMatch(/^#[0-9a-f]{6}$/);
  });
});

test.describe('playlists and tags', () => {
  /** What is saved: each score's tags and playlists, and the playlists. */
  const saved = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<{ tags: string[][]; lists: string[][]; playlists: { id: string; name: string }[] }>((resolve) => {
          const open = indexedDB.open('folio-sheet-music-v1');
          open.onsuccess = () => {
            const tx = open.result.transaction(['scores', 'playlists']);
            const scores = tx.objectStore('scores').getAll();
            const playlists = tx.objectStore('playlists').getAll();
            tx.oncomplete = () => {
              open.result.close();
              const all = scores.result as { title: string; tags: string[]; playlistIds: string[] }[];
              all.sort((a, b) => a.title.localeCompare(b.title));
              resolve({
                tags: all.map((s) => [...s.tags].sort()),
                lists: all.map((s) => s.playlistIds),
                playlists: (playlists.result as { id: string; name: string }[]).map(({ id, name }) => ({ id, name })),
              });
            };
          };
        }),
    );

  test('both can be renamed, joined with another and deleted, from their chips', async ({ page }) => {
    await page.goto('./');
    const importing = page.getByRole('dialog', { name: 'Import Sheet Music' });
    await page.getByRole('button', { name: 'Import PDFs or Images' }).or(importing).first().waitFor();
    if (!(await importing.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
    await importing.locator('input[type=file]').setInputFiles(
      [1, 2, 3].map((i) => ({ name: `Etude ${i}.pdf`, mimeType: 'application/pdf', buffer: makeScorePdf(1) })),
    );
    await importing.getByRole('button', { name: 'Import 3 Scores' }).click();
    const cards = page.locator('article[data-score-id]');
    await expect(cards).toHaveCount(3, { timeout: 60_000 });

    /** Gives the first `n` scores a tag or puts them in a playlist. */
    const give = async (kind: 'Tag' | 'Playlist', name: string, n: number) => {
      await page.getByRole('button', { name: 'Select scores', exact: true }).click();
      for (let i = 0; i < n; i++) await cards.nth(i).getByRole('button', { name: /^Select / }).first().click();
      await page.getByRole('button', { name: new RegExp(`^${kind}`) }).last().click();
      await page.getByRole('textbox', { name: `${kind} name` }).fill(name);
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: 'Done selecting' }).first().click();
    };
    await give('Tag', 'Recitel', 2);
    await give('Tag', 'Spring', 1);
    await give('Playlist', 'Sunday', 2);
    await give('Playlist', 'Weddings', 3);

    const tags = page.getByRole('group', { name: 'Filter by tag' });
    const dialog = page.getByRole('dialog', { name: /^(Rename or )?Delete/ });
    const rename = async (to: string) => {
      await dialog.getByRole('textbox').fill(to);
      await page.keyboard.press('Enter');
      await expect(dialog).toBeHidden();
    };

    // A tag, by right-click: every score with it changes.
    await tags.getByRole('button', { name: /Recitel/ }).click({ button: 'right' });
    await expect(dialog).toContainText('Changes on 2 scores.');
    await rename('Recital');
    await expect(tags.getByRole('button', { name: /Recital/ })).toBeVisible();
    await expect(tags).not.toContainText('Recitel');
    await expect.poll(async () => (await saved(page)).tags).toEqual([['Recital', 'Spring'], ['Recital'], []]);

    // The tag being looked through stays chosen under its new name; this one joins another.
    await tags.getByRole('button', { name: /Spring/ }).click();
    await expect(cards).toHaveCount(1);
    // One Edit button for all of them, not another in the chosen chip.
    await expect(page.getByRole('button', { name: /Rename or delete|^Edit tags/ })).toHaveCount(1);
    await tags.getByRole('button', { name: /Spring/ }).click({ button: 'right' });
    await dialog.getByRole('textbox').fill('recital');
    await expect(dialog).toContainText('You already have “Recital”');
    await dialog.getByRole('button', { name: 'Join Them' }).click();
    await expect(cards).toHaveCount(2);
    await expect.poll(async () => (await saved(page)).tags).toEqual([['Recital'], ['Recital'], []]);
    await tags.getByRole('button', { name: 'Recital', exact: true }).click();
    await expect(cards).toHaveCount(3);

    // A playlist keeps its scores and its id.
    const before = (await saved(page)).playlists.find((p) => p.name === 'Sunday')!;
    await page.getByRole('button', { name: /^Sunday \(2\)/ }).click();
    await page.getByRole('button', { name: /^Sunday \(2\)/ }).click({ button: 'right' });
    await rename('Sunday Service');
    await expect(page.getByRole('button', { name: /^Sunday Service \(2\)/ })).toBeVisible();
    await expect(cards).toHaveCount(2);
    await expect.poll(async () => (await saved(page)).playlists).toContainEqual({ id: before.id, name: 'Sunday Service' });

    // Joining: each score is in the other one once, and that one is shown.
    await page.getByRole('button', { name: /^Sunday Service \(2\)/ }).click({ button: 'right' });
    await dialog.getByRole('textbox').fill('weddings');
    await dialog.getByRole('button', { name: 'Join Them' }).click();
    await expect(page.getByRole('button', { name: /^Weddings \(3\)/ })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await saved(page)).playlists.map((p) => p.name)).toEqual(['Weddings']);
    expect((await saved(page)).lists.map((l) => l.length)).toEqual([1, 1, 1]);

    // Deleting asks first, and leaves the scores.
    await page.getByRole('button', { name: /^Weddings \(3\)/ }).click({ button: 'right' });
    await dialog.getByRole('button', { name: 'Delete…' }).click();
    await expect(dialog).toContainText('The scores stay in your library.');
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Weddings/ })).toHaveCount(0);
    await expect(cards).toHaveCount(3);
    await expect.poll(async () => (await saved(page)).playlists).toEqual([]);
  });

  test('several tags at once narrow the library down, and only tags that lead somewhere are offered', async ({ page }) => {
    await page.goto('./');
    const importing = page.getByRole('dialog', { name: 'Import Sheet Music' });
    await page.getByRole('button', { name: 'Import PDFs or Images' }).or(importing).first().waitFor();
    if (!(await importing.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
    await importing.locator('input[type=file]').setInputFiles(
      [1, 2, 3, 4].map((i) => ({ name: `Etude ${i}.pdf`, mimeType: 'application/pdf', buffer: makeScorePdf(1) })),
    );
    await importing.getByRole('button', { name: 'Import 4 Scores' }).click();
    const cards = page.locator('article[data-score-id]');
    await expect(cards).toHaveCount(4, { timeout: 60_000 });
    const give = async (name: string, which: number[]) => {
      await page.getByRole('button', { name: 'Select scores', exact: true }).click();
      for (const i of which) await cards.nth(i).getByRole('button', { name: /^Select / }).first().click();
      await page.getByRole('button', { name: /^Tag/ }).last().click();
      await page.getByRole('textbox', { name: 'Tag name' }).fill(name);
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: 'Done selecting' }).first().click();
    };
    await give('Christmas', [0, 1, 2]);
    await give('Duet', [1, 2]);
    await give('Jazz', [3]);

    const tags = page.getByRole('group', { name: 'Filter by tag' });
    const chip = (name: string) => tags.getByRole('button', { name: new RegExp(`^${name}`) });
    await chip('Christmas').click();
    await expect(cards).toHaveCount(3);
    // No score is both Christmas and Jazz.
    await expect(chip('Jazz')).toHaveCount(0);
    await expect(chip('Duet')).toHaveText('Duet2');
    await chip('Duet').click();
    await expect(cards).toHaveCount(2);
    await expect(tags.locator('[aria-pressed=true]')).toHaveText(['Christmas', 'Duet']);

    // Kept while a score is read, and each comes off by itself.
    await cards.first().locator('> button').first().click();
    await page.locator('[data-page]').first().waitFor();
    await page.locator('[aria-label="Back to Library"]').click();
    await expect(cards).toHaveCount(2);
    await chip('Christmas').click();
    await expect(tags.locator('[aria-pressed=true]')).toHaveText(['Duet']);
    await expect(cards).toHaveCount(2);
    await chip('Christmas').click();
    await tags.getByRole('button', { name: 'Clear' }).click();
    await expect(cards).toHaveCount(4);

    // A tab without tagged scores says so, rather than offering tags that find nothing.
    await page.getByRole('button', { name: /^Favorites/ }).first().click();
    await expect(tags).toContainText('No tags on these scores');
  });

  test('every tag is in view in rows, from A to Z, with nothing off to the side', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await importAndOpen(page, 1);
    await page.locator('[aria-label="Back to Library"]').click();
    await page.getByRole('button', { name: 'Select scores', exact: true }).click();
    await page.locator('article[data-score-id]').first().getByRole('button', { name: /^Select / }).first().click();
    const names = ['Winter', 'Duet', 'Étude', 'Church', 'Romantic', 'Jazz', 'Baroque', 'Recital 2026', 'Sight Reading', 'Lessons'];
    await page.getByRole('button', { name: /^Tag/ }).last().click();
    const field = page.getByRole('textbox', { name: 'Tag name' });
    for (const name of names) {
      await field.fill(name);
      await page.keyboard.press('Enter');
      await expect(field).toHaveValue('');
    }
    await page.getByRole('button', { name: 'Done selecting' }).first().click();

    const tags = page.getByRole('group', { name: 'Filter by tag' });
    const shownNames = () => tags.locator('button .truncate').allTextContents();
    await expect.poll(async () => (await shownNames()).length).toBe(6);
    await tags.getByRole('button', { name: 'Show All 10' }).click();
    await expect
      .poll(shownNames)
      .toEqual(['Baroque', 'Church', 'Duet', 'Étude', 'Jazz', 'Lessons', 'Recital 2026', 'Romantic', 'Sight Reading', 'Winter']);
    // Wrapped, not scrolled: the row is no wider than its place, and every chip is inside the screen.
    const fits = () =>
      tags.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          [...el.querySelectorAll('button')].every((b) => b.getBoundingClientRect().right <= window.innerWidth),
      );
    expect(await fits()).toBe(true);

    // It stays that way, and a chosen tag always shows, with the one Edit button.
    await page.reload();
    await expect(tags.getByRole('button', { name: 'Show Fewer' })).toBeVisible();
    await tags.getByRole('button', { name: /^Winter/ }).click();
    await tags.getByRole('button', { name: 'Show Fewer' }).click();
    await expect(tags.locator('[aria-pressed=true]')).toHaveText(['Winter']);
    await expect(tags.getByRole('button', { name: /edit|rename/i })).toHaveCount(1);
    expect(await fits()).toBe(true);
  });

  test('one window adds, renames and deletes tags and playlists', async ({ page }) => {
    await importAndOpen(page, 1);
    await page.locator('[aria-label="Back to Library"]').click();
    const cards = page.locator('article[data-score-id]');
    const all = page.getByRole('dialog', { name: 'Tags & Playlists' });
    const one = page.getByRole('dialog', { name: /^(Rename or )?Delete/ });
    const add = async (kind: 'tag' | 'playlist', name: string) => {
      await all.getByRole('textbox', { name: `New ${kind}` }).fill(name);
      await page.keyboard.press('Enter');
      await expect(all.getByRole('button', { name: `Rename the ${kind} ${name}, 0 scores` })).toBeVisible();
    };

    // Tags no score has yet: the row in the library doesn't offer them, the window does.
    await page.getByRole('button', { name: 'Edit tags and playlists' }).click();
    await expect(all.getByRole('button', { name: 'Tags (0)' })).toHaveAttribute('aria-pressed', 'true');
    await add('tag', 'Recital');
    await add('tag', 'Jazz');
    await all.getByRole('textbox').fill('jazz');
    await expect(all).toContainText('You already have “Jazz”.');
    await expect(all.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    await all.getByRole('textbox').fill('');
    await all.getByRole('button', { name: /^Rename the tag Jazz/ }).click();
    await one.getByRole('textbox').fill('Swing');
    await page.keyboard.press('Enter');
    await expect(one).toBeHidden();
    await expect(all.getByRole('button', { name: /^Rename the tag/ })).toHaveText(['RecitalNo scores', 'SwingNo scores']);

    // The bin asks first. Esc closes only the question, and the keyboard is never lost.
    await all.getByRole('button', { name: 'Delete the tag Swing' }).click();
    await expect(one).toContainText('Delete “Swing”?');
    await expect(one.getByRole('textbox')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(one).toBeHidden();
    await expect(all.getByRole('button', { name: 'Delete the tag Swing' })).toBeFocused();
    await page.keyboard.press('Enter');
    await one.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(all.getByRole('button', { name: /^Rename the tag/ })).toHaveCount(1);
    await expect(all.getByRole('button', { name: 'Tags (1)' })).toBeFocused();

    await all.getByRole('button', { name: 'Playlists (0)' }).click();
    await add('playlist', 'Sunday');
    await page.keyboard.press('Escape');
    await expect(all).toBeHidden();
    await expect(page.getByRole('button', { name: /^Sunday \(0\)/ })).toBeVisible();

    // Deleting a tag takes it off its scores, and they stay.
    await page.getByRole('button', { name: 'Select scores', exact: true }).click();
    await cards.first().getByRole('button', { name: /^Select / }).first().click();
    await page.getByRole('button', { name: /^Tag/ }).last().click();
    await page.getByRole('textbox', { name: 'Tag name' }).fill('Recital');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Done selecting' }).first().click();
    await expect.poll(async () => (await saved(page)).tags).toEqual([['Recital']]);
    await page.getByRole('button', { name: 'Edit playlists and tags' }).click();
    await expect(all.getByRole('button', { name: 'Playlists (1)' })).toHaveAttribute('aria-pressed', 'true');
    await all.getByRole('button', { name: 'Tags (1)' }).click();
    await expect(all.getByRole('button', { name: 'Rename the tag Recital, 1 score' })).toBeVisible();
    await all.getByRole('button', { name: 'Delete the tag Recital' }).click();
    await expect(one).toContainText('It comes off 1 score. The scores stay in your library.');
    await one.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(async () => (await saved(page)).tags).toEqual([[]]);
    await page.keyboard.press('Escape');
    await expect(cards).toHaveCount(1);
  });

  test('holding a chip with a finger opens it, without choosing it', async ({ page }) => {
    await importAndOpen(page, 1);
    await page.locator('[aria-label="Back to Library"]').click();
    await page.getByRole('button', { name: 'Playlist', exact: true }).click();
    await page.getByPlaceholder('Playlist name…').fill('Recital');
    await page.keyboard.press('Enter');
    const chip = page.getByRole('button', { name: /^Recital \(0\)/ });
    const box = (await chip.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const at = [{ x: box.x + 20, y: box.y + box.height / 2 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
    await expect(page.getByRole('dialog', { name: 'Rename or Delete Playlist' })).toBeVisible();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.keyboard.press('Escape');
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
  });
});

test.describe('dropping files on the library', () => {
  /** A drag event as the browser sends one, with a file or only some text. */
  const drag = (page: Page, type: string, what: 'file' | 'text', on = 'header') =>
    page.locator(`.folio-library ${on}`).first().evaluate(
      (el, [type, what]) => {
        const data = new DataTransfer();
        if (what === 'file') data.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' }));
        else data.setData('text/plain', 'Etude');
        const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data });
        el.dispatchEvent(event);
        return event.defaultPrevented;
      },
      [type, what] as const,
    );

  test('the "drop" screen shows for files only, and never stays behind', async ({ page }) => {
    await importAndOpen(page, 1);
    await page.locator('[aria-label="Back to Library"]').click();
    const screen = page.getByText('Drop PDFs, Sheet Music Images');

    // Selected text, which an iPad lets you drag, is not for the library.
    await drag(page, 'dragenter', 'text');
    expect(await drag(page, 'dragover', 'text')).toBe(false);
    await expect(screen).toHaveCount(0);

    // Nor is something from this very page, even where it is offered as a file.
    await drag(page, 'dragstart', 'file');
    await drag(page, 'dragover', 'file');
    await expect(screen).toHaveCount(0);
    await drag(page, 'dragend', 'file');

    const start = async () => {
      await drag(page, 'dragenter', 'file');
      expect(await drag(page, 'dragover', 'file')).toBe(true);
      await expect(screen).toBeVisible();
    };
    // On to something else inside: still there. Out of what it was on last: gone.
    await start();
    await drag(page, 'dragenter', 'file', 'main, .library-scroll');
    await drag(page, 'dragleave', 'file', 'header');
    await expect(screen).toBeVisible();
    await drag(page, 'dragleave', 'file', 'main, .library-scroll');
    await expect(screen).toHaveCount(0);

    // A drag that ends without a word: any touch ends it, and it goes by itself too.
    await start();
    await page.locator('.folio-library header').click({ position: { x: 300, y: 30 }, force: true });
    await expect(screen).toHaveCount(0);
    await start();
    await expect(screen).toHaveCount(0, { timeout: 4000 });
  });

  test('a finger resting on the library selects no text, and fields still can', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
    const page = await context.newPage();
    await importAndOpen(page, 1);
    await page.locator('[aria-label="Back to Library"]').click();
    const select = (what: string) => page.locator(what).first().evaluate((el) => getComputedStyle(el).userSelect);
    expect(await select('article[data-score-id] h2')).toBe('none');
    expect(await select('.folio-library input[type=search]')).toBe('text');
    await context.close();
  });
});

test.describe('scenic themes', () => {
  test('one shows behind the library, is there from the first paint, and never behind the music', async ({ page }) => {
    await importAndOpen(page, 2);
    await page.locator('[aria-label="Back to Library"]').click();
    const scene = page.locator('.folio-library .folio-scene').first();
    await expect(scene).toBeHidden();
    await page.getByRole('button', { name: 'Browse & choose color theme' }).click();
    const themes = page.getByRole('dialog', { name: 'Themes' });
    await themes.getByRole('button', { name: 'Sky & Space' }).click();
    const aurora = themes.getByRole('button', { name: /Northern Lights/ });
    // Its swatch shows the real drawing.
    await expect.poll(() => aurora.locator('> div').first().evaluate((el) => el.style.backgroundImage.length)).toBeGreaterThan(1000);
    await aurora.click();
    await expect(aurora).toHaveAttribute('aria-pressed', 'true');
    await themes.getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-scene', 'aurora');
    await expect(scene).toBeVisible();
    const drawing = () => scene.evaluate((el) => getComputedStyle(el).backgroundImage.length);
    expect(await drawing()).toBeGreaterThan(1000);

    // The next start has it without loading the drawings again.
    const loaded: string[] = [];
    page.on('request', (r) => loaded.push(r.url()));
    await page.reload();
    await page.locator('article[data-score-id]').first().waitFor();
    await expect(page.locator('html')).toHaveAttribute('data-scene', 'aurora');
    expect(await drawing()).toBeGreaterThan(1000);
    expect(loaded.filter((u) => /assets\/scenes-/.test(u))).toEqual([]);

    await page.locator('article[data-score-id] > button').first().click();
    await page.locator('[data-page]').first().waitFor();
    // The reader covers all of it with its own plain color.
    const cover = await page.locator('[data-page]').first().evaluate((el) => {
      let e: Element | null = el;
      while (e && !e.matches('.fixed.inset-0.z-40')) e = e.parentElement;
      const r = e!.getBoundingClientRect();
      const p = document.querySelector('.folio-library > .folio-scene')!.getBoundingClientRect();
      return { gaps: [r.left - p.left, r.top - p.top, p.right - r.right, p.bottom - r.bottom], color: getComputedStyle(e!).backgroundColor };
    });
    for (const gap of cover.gaps) expect(gap).toBeLessThanOrEqual(0);
    expect(cover.color).toMatch(/^rgb\(/);
    await page.locator('[aria-label="Back to Library"]').click();
    // And a plain theme takes it away.
    await page.getByRole('button', { name: 'Browse & choose color theme' }).click();
    await themes.getByRole('button', { name: 'Plain Colors' }).click();
    await themes.getByRole('button', { name: /Stage OLED/ }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-scene');
    await expect(scene).toBeHidden();
  });
});

test.describe('buttons that can wait', () => {
  test('"Sync paused" can be put away, stays away, and comes back from the cloud window', async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem('folio-sync-config-v1', JSON.stringify({ enabled: true, provider: 'dropbox' })),
    );
    await page.goto('./');
    const pill = page.getByRole('button', { name: /^Sync paused/ });
    await expect(pill).toBeVisible();
    await page.getByRole('button', { name: 'Hide the Sync paused button' }).click();
    await expect(pill).toHaveCount(0);
    // Still said, quietly.
    const cloud = page.getByRole('button', { name: 'Cloud Sources' });
    await expect(cloud.getByLabel('Sync paused')).toBeVisible();
    await page.reload();
    await expect(cloud.getByLabel('Sync paused')).toBeVisible();
    await expect(pill).toHaveCount(0);
    await cloud.click();
    await page.getByRole('button', { name: 'Dropbox', exact: true }).click();
    await page.getByLabel('Show a button in the library when sync is paused').check();
    await page.keyboard.press('Escape');
    await expect(pill).toBeVisible();
  });

  test('"New version ready" can be put away until the update applies by itself', async ({ page }) => {
    // A service worker in name only: one page controlled by an old version, then a new one.
    await page.addInitScript(() => {
      const sw = Object.assign(new EventTarget(), {
        controller: {},
        register: () => Promise.resolve({ update: () => Promise.resolve() }),
      });
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, get: () => sw });
    });
    await page.goto('./');
    await page.getByRole('button', { name: 'Import PDFs or Images' }).or(page.getByRole('dialog')).first().waitFor();
    await page.mouse.click(5, 400);
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')));
    const pill = page.getByRole('button', { name: /^New version ready/ });
    await expect(pill).toBeVisible();
    await page.getByRole('button', { name: 'Hide the New version button' }).click();
    await expect(pill).toHaveCount(0);
    await expect(page.locator('.folio-library')).toContainText('starts by itself');
  });
});

test.describe('cards in the library', () => {
  const importOne = async (page: Page) => {
    await page.goto('./');
    const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
    await page.getByRole('button', { name: 'Import PDFs or Images' }).or(dialog).first().waitFor();
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
    await dialog.locator('input[type=file]').setInputFiles({ name: 'Card Study.pdf', mimeType: 'application/pdf', buffer: makeScorePdf(2) });
    await dialog.getByRole('button', { name: 'Add to Library' }).click();
    await page.locator('article[data-score-id]').first().waitFor({ timeout: 30_000 });
    await page.mouse.move(2, 2);
  };
  const share = (page: Page) => page.getByRole('button', { name: 'Share Card Study' });
  const favorite = (page: Page) => page.getByRole('button', { name: /avorite Card Study/ });

  test('the hover buttons come with the mouse, and the star stays on a favourite', async ({ page }) => {
    await importOne(page);
    await expect(share(page)).toHaveCount(0);
    await page.locator('article[data-score-id]').first().hover();
    await expect(share(page)).toBeVisible();
    await favorite(page).click();
    await page.mouse.move(2, 2);
    await expect(page.getByRole('button', { name: 'Unfavorite Card Study' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Unfavorite Card Study' })).toBeVisible();
  });

  test('the keyboard reaches them too', async ({ page }) => {
    await importOne(page);
    await page.locator('article[data-score-id] > button').first().focus();
    const reached: string[] = [];
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      reached.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''));
    }
    expect(reached).toEqual(expect.arrayContaining(['More actions for Card Study', 'Favorite Card Study', 'Select Card Study', 'Share Card Study']));
  });
});

// Zoomed in: the pages are sharp however far in, and ink lands where the pen is.
import { expect, test, type CDPSession, type Page } from './base';
import { blockOutside, expectPages, importAndOpen, line, pageBox, penStroke, savedStrokes, setLayout } from './fixtures';

// An iPad held upright.
test.use({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, hasTouch: true });

let pageErrors: string[] = [];
test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await blockOutside(page);
});
test.afterEach(() => {
  expect(pageErrors, 'errors thrown in the page').toEqual([]);
});

const MIDDLE: [number, number] = [410, 520];

const zoomNow = (page: Page) =>
  page.evaluate(() => parseInt(document.querySelector('[aria-label="Reset Zoom"]')!.textContent!, 10));

/** Two fingers moving apart about a point, until the pages are `times` larger. They rest there before they lift, or not. */
async function pinch(cdp: CDPSession, [x, y]: [number, number], times: number, rest = true): Promise<void> {
  const from = 40;
  const at = (d: number) => [
    { x: x - d, y, radiusX: 6, radiusY: 6, force: 0.5, id: 1 },
    { x: x + d, y, radiusX: 6, radiusY: 6, force: 0.5, id: 2 },
  ];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from) });
  for (let i = 1; i <= 20; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(from * times ** (i / 20)) });
  }
  // The pages follow the fingers smoothly: resting lets them catch up.
  for (let i = 0; rest && i < 20; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(from * times + (i % 2)) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** Zooms in about a point with the wheel, as a trackpad does. */
async function zoomTo(page: Page, percent: number, at: [number, number] = MIDDLE): Promise<void> {
  await page.mouse.move(...at);
  await page.keyboard.down('Control');
  for (let i = 0, now = 100; i < 80 && now < percent * 0.98; i++) {
    await page.mouse.wheel(0, -Math.min(60, Math.log(percent / now) / 0.004));
    await page.waitForTimeout(20);
    now = await zoomNow(page);
  }
  await page.keyboard.up('Control');
}

/**
 * The picture of the page at a point of the screen: its pixels for each of the screen's, and how
 * many of those around the point are neither ink nor paper. A picture that is stretched has soft
 * edges, so many are in between.
 */
const pictureAt = (page: Page, [x, y]: [number, number]) =>
  page.evaluate(
    ([x, y]) => {
      let top: HTMLCanvasElement | null = null;
      for (const c of document.querySelectorAll<HTMLCanvasElement>('[data-page] > div:first-child > canvas:first-child, canvas[data-picture]')) {
        const r = c.getBoundingClientRect();
        if (r.left <= x && r.right >= x && r.top <= y && r.bottom >= y) top = c;
      }
      if (!top) return null;
      const r = top.getBoundingClientRect();
      const k = top.width / r.width;
      const { data } = top
        .getContext('2d')!
        .getImageData(Math.round((x - r.left) * k) - 300, Math.round((y - r.top) * k) - 300, 600, 600);
      let dark = 0;
      let between = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 40) dark++;
        else if (data[i] < 215) between++;
      }
      return { perPixel: k / devicePixelRatio, dark, between: between / Math.max(1, dark) };
    },
    [x, y],
  );

async function expectSharp(page: Page, at: [number, number] = MIDDLE): Promise<void> {
  await expect.poll(async () => (await pictureAt(page, at))?.perPixel).toBeCloseTo(1, 2);
  await expect.poll(async () => (await pictureAt(page, at))?.dark).toBeGreaterThan(500);
  await expect.poll(async () => (await pictureAt(page, at))?.between).toBeLessThan(0.2);
}

/** Finished ink on the screen at a point, on the layers that are shown there (0-255). */
const inkAt = (page: Page, [x, y]: [number, number]) =>
  page.evaluate(
    ([x, y]) => {
      const box = [...document.querySelectorAll('[data-page]')].find((p) => {
        const r = p.getBoundingClientRect();
        return r.left <= x && r.right >= x && r.top <= y && r.bottom >= y;
      })!;
      const all = [...box.querySelectorAll<HTMLCanvasElement>('canvas')];
      // Whatever lies under the sharp part doesn't show.
      const shown = all.slice(all.findIndex((c) => c.dataset.picture) + 1).filter((c) => c.dataset.ink);
      let strongest = 0;
      for (const c of shown) {
        const r = c.getBoundingClientRect();
        const k = c.width / r.width;
        const { data } = c.getContext('2d')!.getImageData(Math.round((x - r.left) * k) - 4, Math.round((y - r.top) * k) - 4, 8, 8);
        for (let i = 3; i < data.length; i += 4) strongest = Math.max(strongest, data[i]);
      }
      return strongest;
    },
    [x, y],
  );

test('pages are read while the fingers still pinch, and drawn the moment they lift', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { asked: Array<{ t: string; page: number; size?: string; worker: number; lifted: boolean }> };
    w.asked = [];
    let lifted = false;
    const ids = new Map<Worker, number>();
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, msg: { t?: string; page: number; size?: { kind: string } }, ...rest: never[]) {
      if (!ids.has(this)) ids.set(this, ids.size);
      if (msg?.t === 'draw' || msg?.t === 'prepare') {
        w.asked.push({ t: msg.t, page: msg.page, size: msg.size?.kind, worker: ids.get(this)!, lifted });
      }
      return post.call(this, msg, ...rest);
    } as typeof post;
    window.addEventListener('pointerdown', (e) => e.isPrimary && (w.asked = []), true);
    // Only what is asked for before the next task counts: nothing may wait for a timer.
    window.addEventListener('pointerup', () => {
      lifted = true;
      setTimeout(() => (lifted = false), 0);
    }, true);
  });
  const asked = () => page.evaluate(() => (window as unknown as { asked: Array<{ t: string; page: number; size?: string; worker: number; lifted: boolean }> }).asked);
  await importAndOpen(page, 4);
  await setLayout(page, 2);
  await expectPages(page, [1, 2]);
  await page.waitForTimeout(1500);
  const cdp = await page.context().newCDPSession(page);

  // The fingers never rest: where they do for a moment, the pages are drawn before they lift.
  await pinch(cdp, MIDDLE, 7, false);
  const first = await asked();
  const readBy = new Map(first.filter((m) => m.t === 'prepare' && !m.lifted).map((m) => [m.page, m.worker]));
  expect([...readBy.keys()].sort()).toEqual([1, 2]);
  // Each by a worker of its own, which then draws that page, in and out again.
  expect(new Set(readBy.values()).size).toBe(Math.min(2, await page.evaluate(() => Math.max(1, navigator.hardwareConcurrency - 1))));
  for (const times of [1, 0.6, 1.5]) {
    if (times !== 1) await pinch(cdp, MIDDLE, times, false);
    const draws = (await asked()).filter((m) => m.size === 'part');
    expect(draws.some((m) => m.lifted), `a part drawn as the fingers lift (× ${times})`).toBe(true);
    for (const m of draws) expect(m.worker).toBe(readBy.get(m.page));
    await expectSharp(page);
    await page.waitForTimeout(300);
  }
});

test('with two pages up, a pinch goes as close to the music as with one, and it is sharp', async ({ page }) => {
  await importAndOpen(page, 4);
  const cdp = await page.context().newCDPSession(page);
  const widest: number[] = [];
  for (const count of [1, 2]) {
    await setLayout(page, count);
    await expectPages(page, Array.from({ length: count }, (_, i) => i + 1));
    const box = await pageBox(page, 1);
    const on: [number, number] = [box.x + box.width * 0.6, box.y + box.height * 0.45];
    for (let i = 0; i < 4; i++) await pinch(cdp, on, 3);
    widest.push((await pageBox(page, 1)).width);
    expect(await zoomNow(page)).toBeGreaterThanOrEqual(790 * count * 0.95);
    await page.getByRole('button', { name: 'Reset Zoom' }).first().click();
    await expect.poll(() => zoomNow(page)).toBe(100);
  }
  expect(Math.abs(widest[0] / widest[1] - 1)).toBeLessThan(0.03);
});

test('the notes are sharp at every zoom, and stay so while the page is moved', async ({ page }) => {
  await importAndOpen(page, 4);
  await setLayout(page, 2);
  await expectPages(page, [1, 2]);
  const box = await pageBox(page, 1);
  // The corner of the fourth staff: lines end there, so there is always something to see.
  const corner: [number, number] = [box.x + box.width * (60 / 612), box.y + box.height * ((792 - 287) / 792)];
  for (const percent of [180, 350, 700, 1500]) {
    await zoomTo(page, percent, corner);
    await expectSharp(page, corner);
  }
  // No picture ever gets larger than an iPad can hold.
  const largest = await page.evaluate(() => Math.max(...[...document.querySelectorAll('canvas')].map((c) => c.width * c.height)));
  expect(largest).toBeLessThan(12_000_000);

  // The line between the two pages lies over all of that.
  const line = page.locator('[data-page="2"] > div[aria-hidden]');
  expect(await line.evaluate((el) => [...el.parentElement!.querySelectorAll('canvas')].every((c) => c.compareDocumentPosition(el) & 4))).toBe(true);

  // Moved by more than a screen's worth, in two goes; the lines are followed to the right.
  for (const [dx, dy] of [[-350, 30], [-350, -60]]) {
    await page.mouse.move(600, 500);
    await page.mouse.down();
    await page.mouse.move(600 + dx, 500 + dy, { steps: 20 });
    await page.mouse.up();
  }
  await expectSharp(page, [corner[0] + 50, corner[1] - 30]);
});

test('ink written far in lands under the pen, fine, and shows at every zoom', async ({ page }) => {
  await importAndOpen(page, 4);
  await setLayout(page, 2);
  await expectPages(page, [1, 2]);
  const cdp = await page.context().newCDPSession(page);
  await page.getByRole('button', { name: 'Pen', exact: true }).click();
  await zoomTo(page, 900, [210, 480]);
  await page.waitForTimeout(300);

  // A small wave, 200 px wide on the screen: less than a fifteenth of the page.
  const wave = line([200, 500], [400, 500], 50).map(([x, y], i): [number, number] => [x, y + 20 * Math.sin(i / 4)]);
  await penStroke(cdp, wave);
  await expect.poll(async () => (await savedStrokes(page)).length).toBe(1);
  const box = await pageBox(page, 1);
  const [stroke] = (await savedStrokes(page)) as Array<{ page: number; points: Array<{ x: number; y: number }> }>;
  expect(stroke.page).toBe(1);
  // It follows the pen within a pixel and a half of the screen, not only roughly.
  expect(stroke.points.length).toBeGreaterThan(12);
  for (const [x, y] of wave) {
    const near = Math.min(
      ...stroke.points.slice(1).map((b, i) => {
        const a = stroke.points[i];
        const [ax, ay, bx, by] = [box.x + a.x * box.width, box.y + a.y * box.height, box.x + b.x * box.width, box.y + b.y * box.height];
        const len = (bx - ax) ** 2 + (by - ay) ** 2;
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len));
        return Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y);
      }),
    );
    expect(near).toBeLessThan(1.5);
  }
  await expect.poll(() => inkAt(page, wave[10])).toBeGreaterThan(200);
  await expect.poll(() => inkAt(page, wave[40])).toBeGreaterThan(200);
  expect(await inkAt(page, [300, 640])).toBe(0);

  // The same ink after moving the page, and on the page at its ordinary size.
  await page.mouse.move(600, 640);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(500, 700, { steps: 12 });
  await page.mouse.up({ button: 'middle' });
  const moved = await pageBox(page, 1);
  const shift = [moved.x - box.x, moved.y - box.y];
  expect(shift[0]).toBeLessThan(-80);
  await expect.poll(() => inkAt(page, [wave[10][0] + shift[0], wave[10][1] + shift[1]])).toBeGreaterThan(200);

  // Rubbed out there, it is gone at once.
  await page.getByRole('button', { name: 'Eraser', exact: true }).click();
  await penStroke(cdp, line([wave[0][0] + shift[0], 500 + shift[1]], [wave[25][0] + shift[0], 500 + shift[1]], 30));
  await expect.poll(() => inkAt(page, [wave[10][0] + shift[0], wave[10][1] + shift[1]])).toBe(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => inkAt(page, [wave[10][0] + shift[0], wave[10][1] + shift[1]])).toBeGreaterThan(200);

  await page.getByRole('button', { name: 'Reset Zoom' }).first().click();
  await expect.poll(() => zoomNow(page)).toBe(100);
  const small = await pageBox(page, 1);
  const p = stroke.points[5];
  await expect.poll(() => inkAt(page, [small.x + p.x * small.width, small.y + p.y * small.height])).toBeGreaterThan(100);
});

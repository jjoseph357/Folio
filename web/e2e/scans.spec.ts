// Scans too large for an iPad's canvas. An iPad allows 16.8 million pixels in a canvas (67 since
// iPadOS 18). Anything larger draws nothing and gives no error, so a page scanned at 1,200 dpi,
// 154 million pixels, was white. Chrome on a computer has room for it, so its limit is set here.
import { expect, test, type Page } from './base';
import { blockOutside, importFileAndOpen, makeScanPdf, openFirstScore, setLayout } from './fixtures';

/** Makes canvases larger than an older iPad's draw nothing, here and in the drawing workers. */
const smallCanvases = `{
  const LIMIT = 4096 * 4096;
  const tooLarge = (c) => c && c.width * c.height > LIMIT;
  const kinds = [globalThis.OffscreenCanvasRenderingContext2D, globalThis.CanvasRenderingContext2D];
  for (const kind of kinds.filter(Boolean)) {
    for (const name of ['drawImage', 'putImageData', 'fillRect', 'fill', 'stroke']) {
      const real = kind.prototype[name];
      kind.prototype[name] = function (...args) {
        if (!tooLarge(this.canvas) && !(name === 'drawImage' && tooLarge(args[0]))) return real.apply(this, args);
      };
    }
  }
}
`;

async function likeAnIPad(page: Page): Promise<void> {
  await page.setViewportSize({ width: 820, height: 1180 });
  await blockOutside(page);
  await page.addInitScript(smallCanvases);
  await page.route('**/assets/pageDrawWorker-*.js', async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, body: smallCanvases + (await answer.text()) });
  });
}

/** Dark pixels along a line down the page, as runs: how many separate black things it crosses. */
const crossed = (page: Page, n: number, across: number, selector = 'canvas') =>
  page.locator(`[data-page="${n}"] ${selector}`).first().evaluate((c: HTMLCanvasElement, across) => {
    const copy = new OffscreenCanvas(1, c.height).getContext('2d')!;
    copy.drawImage(c, Math.round(c.width * across), 0, 1, c.height, 0, 0, 1, c.height);
    const { data } = copy.getImageData(0, 0, 1, c.height);
    const runs: { y: number; color: number[] }[] = [];
    for (let y = 0, on = false; y < c.height; y++) {
      const dark = data[y * 4 + 3] > 0 && data[y * 4 + 1] < 140;
      if (dark && !on) runs.push({ y: y / c.height, color: [...data.slice(y * 4, y * 4 + 3)] });
      on = dark;
    }
    return runs;
  }, across);

for (const [kind, mask] of [['a picture', false], ['a mask', true]] as const) {
  test(`a page scanned at 1,200 dpi, stored as ${kind}, shows its music`, async ({ page }) => {
    await likeAnIPad(page);
    await importFileAndOpen(page, makeScanPdf(3, 10_200, mask));
    await setLayout(page, 1);
    for (const n of [1, 2, 3]) {
      if (n > 1) await page.keyboard.press('ArrowRight');
      await expect(page.locator(`[data-page="${n}"]`)).toBeVisible();
      // Six staves of five lines, each where it belongs.
      await expect.poll(async () => (await crossed(page, n, 0.5)).length, { timeout: 15_000 }).toBe(30);
      const lines = await crossed(page, n, 0.5);
      expect(Math.abs(lines[0].y - 2.51 / 11)).toBeLessThan(0.003);
      expect(Math.abs(lines[29].y - (2.5 + 6 + 0.49) / 11)).toBeLessThan(0.003);
      // The square that tells the page's number.
      expect(await crossed(page, n, (1.2 + (n - 1) * 0.6) / 8.5)).toHaveLength(31);
      if (mask) expect((await crossed(page, n, 1.2 / 8.5))[0].color[0]).toBeGreaterThan(30);
    }
  });
}

test('a mask is sharp when zoomed in far, though the page is larger than a canvas may be', async ({ page }) => {
  await likeAnIPad(page);
  await importFileAndOpen(page, makeScanPdf(1, 2_550, true));
  await expect.poll(async () => (await crossed(page, 1, 0.5)).length, { timeout: 15_000 }).toBe(30);
  await page.mouse.move(410, 500);
  await page.keyboard.down('Control');
  for (let i = 0; i < 16; i++) {
    await page.mouse.wheel(0, -50);
    await page.waitForTimeout(30);
  }
  await page.keyboard.up('Control');
  const part = page.locator('canvas[data-picture]');
  await expect(part).toBeVisible();
  await expect
    .poll(
      () =>
        part.evaluate((c: HTMLCanvasElement) => {
          const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
          let dark = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0 && data[i + 1] < 60) dark++;
          return dark;
        }),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(5000);
});

test('pages an earlier version saved white are drawn again', async ({ page }) => {
  await likeAnIPad(page);
  await importFileAndOpen(page, makeScanPdf(2, 10_200));
  await expect.poll(async () => (await crossed(page, 1, 0.5)).length, { timeout: 15_000 }).toBe(30);
  // Nothing more is being saved once the reader has rested on the page.
  await page.waitForTimeout(3000);
  const saved = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => {
      const r = indexedDB.open('folio-page-cache-v1');
      r.onsuccess = () => ok(r.result);
    });
    const store = () => db.transaction('pageCache', 'readwrite').objectStore('pageCache');
    const all = await new Promise<Array<{ width: number; height: number }>>((ok) => {
      const r = store().getAll();
      r.onsuccess = () => ok(r.result);
    });
    for (const rec of all) {
      const c = new OffscreenCanvas(rec.width, rec.height);
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
      // What that version wrote: it had looked at the page, and found it as white as the picture.
      store().put({ ...rec, blob, checked: true });
    }
    db.close();
    return all.length;
  });
  expect(saved).toBeGreaterThan(0);
  await page.goto('./');
  await openFirstScore(page);
  await expect.poll(async () => (await crossed(page, 1, 0.5)).length, { timeout: 15_000 }).toBe(30);
});

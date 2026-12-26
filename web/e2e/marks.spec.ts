// Everything that can be put on a page besides ink itself: undo and redo, stamps, text, jump
// buttons, hiding marks, and the PDF that is made with them.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from './base';
import { blockOutside, expectPages, importAndOpen, line, openScore, pageBox, penStroke, savedScores, savedStrokes, setLayout } from './fixtures';

let pageErrors: string[] = [];
test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await blockOutside(page);
  await importAndOpen(page, 6);
  await setLayout(page, 1);
  await expectPages(page, [1]);
});
test.afterEach(() => {
  expect(pageErrors, 'errors thrown in the page').toEqual([]);
});

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });

/** A point on the page: 0–1 across and down. */
async function on(page: Page, x: number, y: number): Promise<[number, number]> {
  const box = await pageBox(page);
  return [box.x + box.width * x, box.y + box.height * y];
}

async function draw(page: Page, y: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await penStroke(cdp, line(await on(page, 0.2, y), await on(page, 0.7, y)));
}

test('undo and redo go back and forth through strokes, by button and by key', async ({ page }) => {
  await button(page, 'Pen').click();
  for (const [n, y] of [0.3, 0.4, 0.5].entries()) {
    await draw(page, y);
    await expect.poll(async () => (await savedStrokes(page)).length).toBe(n + 1);
  }
  const strokes = async () => (await savedStrokes(page)).length;
  await button(page, 'Undo').click();
  await expect.poll(strokes).toBe(2);
  await page.keyboard.press('Control+z');
  await expect.poll(strokes).toBe(1);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(strokes).toBe(2);
  await button(page, 'Redo').click();
  await expect.poll(strokes).toBe(3);
  await expect(button(page, 'Redo')).toBeDisabled();
  // Drawing after an undo leaves nothing to redo.
  await button(page, 'Undo').click();
  await draw(page, 0.6);
  await expect(button(page, 'Redo')).toBeDisabled();
  await expect.poll(strokes).toBe(3);
});

test('a stamp goes where it is put, can be undone, and is there after a restart', async ({ page }) => {
  await button(page, 'Music Stickers').click();
  await page.getByRole('button', { name: 'mf', exact: true }).click();
  await page.mouse.click(...(await on(page, 0.4, 0.3)));
  const stamps = async () => (await savedScores(page))[0].annotations.stickers;
  await expect.poll(async () => (await stamps()).length).toBe(1);
  const [stamp] = await stamps();
  expect(stamp).toMatchObject({ symbol: 'mf', page: 1 });
  expect(stamp.x).toBeCloseTo(0.4, 1);
  expect(stamp.y).toBeCloseTo(0.3, 1);
  await button(page, 'Undo').click();
  await expect.poll(async () => (await stamps()).length).toBe(0);
  await button(page, 'Redo').click();
  await expect.poll(async () => (await stamps()).length).toBe(1);
  await page.reload();
  await page.locator('article h2').first().click();
  await expect(page.locator('[data-page="1"]')).toContainText('mf');
});

test('a text label is placed, shown and kept', async ({ page }) => {
  await button(page, 'Text Labels').click();
  await page.mouse.click(...(await on(page, 0.5, 0.25)));
  const window = page.getByRole('dialog', { name: 'Add Text Label' });
  await window.getByLabel('Label Text').fill('Watch the conductor');
  await window.getByRole('button', { name: 'Place Label' }).click();
  await expect(page.locator('[data-page="1"]')).toContainText('Watch the conductor');
  await expect
    .poll(async () => (await savedScores(page))[0].annotations.textLabels?.map((t) => [t.text, t.page]))
    .toEqual([['Watch the conductor', 1]]);
});

test('a jump button goes to its page, and the music goes on from there', async ({ page }) => {
  await button(page, 'Place Jump Button (D.S. / Coda)').click();
  await page.mouse.click(...(await on(page, 0.5, 0.3)));
  const window = page.getByRole('dialog', { name: 'Place Jump Button' });
  await window.getByLabel('Label', { exact: true }).fill('To the Coda');
  await window.getByLabel('Target Page', { exact: true }).fill('5');
  await window.getByRole('button', { name: 'Save Jump' }).click();
  await expect(window).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('[data-page="1"]').getByRole('button', { name: /To the Coda/ }).click();
  await expectPages(page, [5]);
  expect((await savedScores(page))[0].jumpMarkers).toMatchObject([{ label: 'To the Coda', sourcePage: 1, targetPage: 5 }]);
  // A jump turns on from where it lands.
  await page.keyboard.press('ArrowRight');
  await expectPages(page, [6]);
});

test('marks can be hidden and shown again; they are never lost', async ({ page }) => {
  await button(page, 'Pen').click();
  await draw(page, 0.4);
  await expect.poll(async () => (await savedStrokes(page)).length).toBe(1);
  await button(page, 'Done Annotating').click();
  /** Whether anything darker than paper is painted on the layers for ink. */
  const inkShows = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLCanvasElement>('[data-page="1"] canvas[data-ink]')].some((c) => {
        if (!c.width || !c.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0);
      }),
    );
  await expect.poll(inkShows).toBe(true);
  await button(page, /^Hide Annotations/).click();
  await expect.poll(inkShows).toBe(false);
  // The button (and H) go round: everything, then without some, then everything again.
  for (let i = 0; i < 3 && !(await inkShows()); i++) {
    await page.keyboard.press('h');
    await page.waitForTimeout(150);
  }
  await expect.poll(inkShows).toBe(true);
  expect(await savedStrokes(page)).toHaveLength(1);
});

test('the downloaded PDF has every page, and the marks only when asked for', async ({ page }) => {
  await button(page, 'Pen').click();
  await draw(page, 0.4);
  await expect.poll(async () => (await savedStrokes(page)).length).toBe(1);
  await button(page, 'Done Annotating').click();
  const download = async (marks: boolean) => {
    await page.locator('header').getByRole('button', { name: 'Download PDF' }).click();
    const window = page.getByRole('dialog', { name: 'Download PDF' });
    await window.getByRole('checkbox', { name: /Bake in Annotations/ }).setChecked(marks);
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      window.getByRole('button', { name: 'Download PDF' }).click(),
    ]);
    if (await window.isVisible()) await window.getByRole('button', { name: 'Close' }).click();
    const bytes = readFileSync(await file.path());
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(file.suggestedFilename()).toMatch(/\.pdf$/);
    return bytes;
  };
  const plain = await download(false);
  const marked = await download(true);
  const pagesIn = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length;
  expect([pagesIn(plain), pagesIn(marked)]).toEqual([6, 6]);
  expect(marked.length).toBeGreaterThan(plain.length);
});

/** Puts a text label on the page, 0–1 across and down, in the given style. */
async function label(page: Page, at: [number, number], text: string, style: { font?: string; shape?: string } = {}) {
  await page.mouse.click(...(await on(page, ...at)));
  const window = page.getByRole('dialog', { name: 'Add Text Label' });
  await window.getByLabel('Label Text').fill(text);
  if (style.font) await window.getByRole('button', { name: style.font, exact: true }).click();
  // The text outline has a None too, before the one of the shapes.
  if (style.shape) await window.getByRole('button', { name: style.shape, exact: true }).nth(style.shape === 'None' ? 1 : 0).click();
  await window.getByRole('button', { name: 'Place Label' }).click();
  await expect(window).toBeHidden();
}

/** Browsers put letters on whole pixels, each in its own way: how far apart they may be. */
const MOST_SHIFT = 1.5;

/**
 * How much two pictures of the same size differ, 0 (not at all) to 255, with the second one moved
 * to where it fits best, by at most `most` pixels.
 */
function difference(page: Page, a: Buffer, b: Buffer, most = 0): Promise<{ by: number; moved: string }> {
  return page.evaluate(
    async ([pngs, most]) => {
      const [one, two] = await Promise.all(
        pngs.map(async (png) => createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob())),
      );
      const best = { by: 255, moved: '' };
      if (one.width !== two.width || one.height !== two.height) return best;
      // At a quarter of the size: how the edges of letters are smoothed doesn't count.
      const edge = Math.round(most * devicePixelRatio);
      const [sw, sh] = [one.width - edge * 2, one.height - edge * 2];
      const w = Math.round(sw / (4 * devicePixelRatio));
      const h = Math.round(sh / (4 * devicePixelRatio));
      const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
      ctx.imageSmoothingQuality = 'high';
      const pixels = (image: ImageBitmap, x: number, y: number) => {
        ctx.drawImage(image, edge + x, edge + y, sw, sh, 0, 0, w, h);
        return ctx.getImageData(0, 0, w, h).data;
      };
      const still = pixels(one, 0, 0);
      for (let y = -edge; y <= edge; y++) {
        for (let x = -edge; x <= edge; x++) {
          const moved = pixels(two, x, y);
          let sum = 0;
          for (let i = 0; i < still.length; i++) sum += Math.abs(still[i] - moved[i]);
          const by = sum / (still.length * 0.75);
          if (by < best.by) Object.assign(best, { by, moved: `${x / devicePixelRatio}, ${y / devicePixelRatio}` });
        }
      }
      return best;
    },
    [[a.toString('base64'), b.toString('base64')], most] as const,
  );
}

/**
 * Puts marks on page 1 with `mark`, downloads the PDF, opens it as a score of its own and compares
 * it with the page, in each spot: left, top, right and bottom, 0–1 across and down. At most `share`
 * of what a mark changes may differ (1 is a mark that isn't there).
 */
async function expectSameInPdf(page: Page, spots: number[][], marks: number, share: number, mark: () => Promise<void>) {
  const pictures = async () => {
    await page.mouse.move(2, 2);
    await page.waitForTimeout(1500); // the page is sharpened
    const box = await pageBox(page);
    const shots: Buffer[] = [];
    for (const [x0, y0, x1, y1] of spots) {
      const clip = {
        x: Math.round(box.x + box.width * x0),
        y: Math.round(box.y + box.height * y0),
        width: Math.round(box.width * (x1 - x0)),
        height: Math.round(box.height * (y1 - y0)),
      };
      shots.push(await page.screenshot({ clip }));
    }
    return shots;
  };
  const without = await pictures();
  await mark();
  await button(page, 'Done Annotating').click();
  const onPage = await pictures();

  await page.locator('header').getByRole('button', { name: 'Download PDF' }).click();
  const window = page.getByRole('dialog', { name: 'Download PDF' });
  await expect(window).toContainText(`${marks} marks`);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    window.getByRole('button', { name: 'Download PDF' }).click(),
  ]);
  const pdf = readFileSync(await file.path());

  // The PDF as a score of its own, with no marks but what is printed on its pages.
  await page.goto('./');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
  await dialog.locator('input[type=file]').setInputFiles({ name: 'Printed.pdf', mimeType: 'application/pdf', buffer: pdf });
  await dialog.getByRole('button', { name: 'Add to Library' }).click();
  await expect(page.locator('article')).toHaveCount(2, { timeout: 30_000 });
  await openScore(page, 'Printed');
  await setLayout(page, 1);
  await expectPages(page, [1]);
  const inPdf = await pictures();
  for (const [i, png] of inPdf.entries()) {
    const seen = (await difference(page, onPage[i], without[i])).by;
    const { by, moved } = await difference(page, onPage[i], png, MOST_SHIFT);
    // The thinnest signs are little more than edges, which Windows sharpens: a least allowance.
    const what = `mark ${i + 1}, which changes the page by ${seen.toFixed(2)}, moved by ${moved} px`;
    expect.soft(by, what).toBeLessThan(Math.max(share * seen, 0.7));
  }
}

test.describe('on a screen like an iPad', () => {
  // On a small or coarse page the browser fits small letters and signs to its pixels, so they differ.
  test.use({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2 });

  test('text labels look the same in the downloaded PDF as on the page', async ({ page }) => {
    const spots = [[0.1, 0.17, 0.7, 0.23], [0.45, 0.3, 0.99, 0.5], [0.1, 0.56, 0.7, 0.64], [0.2, 0.7, 0.6, 0.8]];
    await expectSameInPdf(page, spots, 4, 0.35, async () => {
      await button(page, 'Text Labels').click();
      await label(page, [0.4, 0.2], 'Watch the conductor');
      // Too long for the space that is left of the page's edge: it goes on in new lines.
      await label(page, [0.7, 0.4], 'Take time here, then a tempo with the cello', { font: 'Classical Serif' });
      // Letters that the fonts built into PDF readers don't have.
      await label(page, [0.4, 0.6], 'Más F♯ ♭ 静かに', { font: 'Typewriter', shape: 'Pill' });
      await label(page, [0.4, 0.75], 'dolce\nriten.', { font: 'Handwritten', shape: 'None' });
    });
  });

  test('stamps look the same in the downloaded PDF as on the page', async ({ page }) => {
    // One of every kind, on the paper between the staves. "a tempo" is close to the edge, where it
    // has to stay on one line.
    const stamps: Array<[symbol: string, x: number, y: number]> = [
      ['𝄋', 0.2, 0.369], ['⌖', 0.4, 0.369], ['𝄐', 0.6, 0.369], ['∨', 0.8, 0.369],
      ['∏', 0.2, 0.476], ['♯', 0.4, 0.476], ['♭', 0.6, 0.476], ['♮', 0.8, 0.476],
      ['mf', 0.2, 0.583], ['sfz', 0.4, 0.583], ['4', 0.6, 0.583], ['a tempo', 0.94, 0.583],
    ];
    const spots = stamps.map(([, x, y]) => [x - 0.05, y - 0.025, x + 0.05, y + 0.025]);
    await expectSameInPdf(page, spots, stamps.length, 0.25, async () => {
      await button(page, 'Music Stickers').click();
      for (const [symbol, x, y] of stamps) {
        await page.getByRole('button', { name: symbol, exact: true }).first().click();
        await page.mouse.click(...(await on(page, x, y)));
      }
      await expect
        .poll(async () => (await savedScores(page))[0].annotations.stickers.map((s) => s.symbol))
        .toEqual(stamps.map(([symbol]) => symbol));
    });
  });
});

test('a score with only a text label is shared with it', async ({ page }) => {
  await button(page, 'Text Labels').click();
  await label(page, [0.5, 0.25], 'Solo');
  await button(page, 'Done Annotating').click();
  await page.evaluate(() => (navigator.canShare = () => false)); // no window of the system
  await page.locator('header').getByRole('button', { name: /^Share/ }).click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('dialog', { name: /^Share/ }).getByRole('button', { name: /Annotated PDF/ }).click(),
  ]);
  expect(readFileSync(await file.path()).includes('/FolioMark0')).toBe(true);
});

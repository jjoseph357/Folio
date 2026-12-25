// Everything that can be put on a page besides ink itself: undo and redo, stamps, text, jump
// buttons, hiding marks, and the PDF that is made with them.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from './base';
import { blockOutside, expectPages, importAndOpen, line, pageBox, penStroke, savedScores, savedStrokes, setLayout } from './fixtures';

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

// Known gap: text labels are counted as marks in the window, but not drawn into the PDF.
// When that works, this test says so by passing: then remove `.fail`.
test.fail('text labels are in the downloaded PDF too', async ({ page }) => {
  await button(page, 'Text Labels').click();
  await page.mouse.click(...(await on(page, 0.5, 0.25)));
  const label = page.getByRole('dialog', { name: 'Add Text Label' });
  await label.getByLabel('Label Text').fill('Watch the conductor');
  await label.getByRole('button', { name: 'Place Label' }).click();
  await expect(page.locator('[data-page="1"]')).toContainText('Watch the conductor');
  await page.keyboard.press('Escape');
  await page.locator('header').getByRole('button', { name: 'Download PDF' }).click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('dialog', { name: 'Download PDF' }).getByRole('button', { name: 'Download PDF' }).click(),
  ]);
  const pdf = readFileSync(await file.path());
  const fonts = (bytes: Buffer) => (bytes.toString('latin1').match(/FolioFont/g) ?? []).length;
  expect(fonts(pdf)).toBeGreaterThan(0);
});

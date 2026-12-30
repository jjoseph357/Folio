// The library: finding, ordering, describing, choosing and deleting scores.
import { expect, test } from './base';
import { blockOutside, cardTitles, importScores, makeScorePdf, openScore, savedScores } from './fixtures';

let pageErrors: string[] = [];
test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await blockOutside(page);
  await importScores(page, { 'Étude Op 10': 3, 'Moonlight Sonata': 5, Arabesque: 2 });
});
test.afterEach(() => {
  expect(pageErrors, 'errors thrown in the page').toEqual([]);
});

test('search finds by title and composer, without accents, as the letters are typed', async ({ page }) => {
  const search = page.getByRole('searchbox', { name: 'Search library' });
  for (const [typed, found] of [
    ['etude', ['Étude Op 10']],
    ['son moon', ['Moonlight Sonata']],
    ['a', ['Arabesque', 'Moonlight Sonata']],
    ['zzz', []],
  ] as Array<[string, string[]]>) {
    await search.fill(typed);
    if (typed === 'a') await expect.poll(() => cardTitles(page), typed).toContain('Arabesque');
    else await expect.poll(() => cardTitles(page), typed).toEqual(found);
  }
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect.poll(() => cardTitles(page)).toHaveLength(3);
  // "/" goes to the search box, from anywhere in the library.
  await page.locator('h2').first().hover();
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
});

test('sorts by title, length and date added, either way round, and remembers it', async ({ page }) => {
  const sort = page.getByRole('combobox', { name: 'Sort scores' });
  await sort.selectOption({ label: 'Sort: Title' });
  await expect.poll(() => cardTitles(page)).toEqual(['Arabesque', 'Étude Op 10', 'Moonlight Sonata']);
  await page.getByRole('button', { name: /^Sort order/ }).click();
  await expect.poll(() => cardTitles(page)).toEqual(['Moonlight Sonata', 'Étude Op 10', 'Arabesque']);
  await sort.selectOption({ label: 'Sort: Length' });
  const byLength = await cardTitles(page);
  expect([byLength, [...byLength].reverse()]).toContainEqual(['Arabesque', 'Étude Op 10', 'Moonlight Sonata']);
  await page.getByRole('button', { name: /^Sort order/ }).click();
  await expect.poll(() => cardTitles(page)).toEqual([...byLength].reverse());
  await page.reload();
  await expect.poll(() => cardTitles(page)).toEqual([...byLength].reverse());
});

test('details typed in are saved, searchable, and there after a restart', async ({ page }) => {
  await page.locator('article', { hasText: 'Moonlight Sonata' }).hover();
  await page.getByRole('button', { name: 'Edit details for Moonlight Sonata' }).click();
  const window = page.getByRole('dialog', { name: 'Score Details & Tags' });
  await window.getByLabel('Title', { exact: true }).fill('Sonata No. 14');
  await window.getByLabel('Composer', { exact: true }).fill('Ludwig van Beethoven');
  await window.getByLabel('Instrumentation').fill('Piano');
  await window.getByPlaceholder('Create a new tag and press Enter…').fill('Recital');
  await page.keyboard.press('Enter');
  await window.getByRole('button', { name: 'Save Details' }).click();
  if (await window.isVisible()) await window.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('searchbox', { name: 'Search library' }).fill('beethoven');
  await expect.poll(() => cardTitles(page)).toEqual(['Sonata No. 14']);
  await page.reload();
  await expect(page.locator('article', { hasText: 'Ludwig van Beethoven' })).toHaveCount(1);
  const saved = (await savedScores(page)).find((s) => s.title === 'Sonata No. 14');
  expect(saved).toMatchObject({ composer: 'Ludwig van Beethoven', instrumentation: 'Piano', tags: ['Recital'] });
});

test('favorites: the star marks one, the chip shows only those', async ({ page }) => {
  await page.locator('article', { hasText: 'Arabesque' }).hover();
  await page.getByRole('button', { name: 'Favorite Arabesque' }).click();
  await page.getByRole('button', { name: 'Favorites (1)' }).click();
  await expect.poll(() => cardTitles(page)).toEqual(['Arabesque']);
  await page.getByRole('button', { name: 'All (3)' }).click();
  await expect.poll(() => cardTitles(page)).toHaveLength(3);
});

test('several scores at once: chosen, tagged and made favorites together', async ({ page }) => {
  await page.getByRole('button', { name: 'Select scores', exact: true }).click();
  // A press chooses a score now, instead of opening it.
  await page.locator('article h2', { hasText: 'Arabesque' }).click();
  await page.locator('article h2', { hasText: 'Étude' }).click();
  await expect(page.getByText('2 selected')).toBeVisible();
  await expect(page.locator('[data-page]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Favorite', exact: true }).last().click();
  await page.getByRole('button', { name: 'Tag', exact: true }).last().click();
  await page.getByRole('combobox', { name: 'Tag name' }).or(page.getByRole('textbox', { name: 'Tag name' })).first().fill('Exam');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await savedScores(page)).map((s) => [s.title, s.favorite, s.tags]).sort())
    .toEqual([
      ['Arabesque', true, ['Exam']],
      ['Moonlight Sonata', false, []],
      ['Étude Op 10', true, ['Exam']],
    ]);
});

test('deleting asks first, removes only that score, and it stays gone', async ({ page }) => {
  const remove = async () => {
    await page.locator('article', { hasText: 'Moonlight Sonata' }).hover();
    await page.getByRole('button', { name: 'Delete Moonlight Sonata' }).click();
  };
  await remove();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect(await cardTitles(page)).toHaveLength(3);
  await remove();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete Score' }).click();
  await expect.poll(() => cardTitles(page)).toEqual(['Arabesque', 'Étude Op 10']);
  await page.reload();
  await expect.poll(() => cardTitles(page)).toEqual(['Arabesque', 'Étude Op 10']);
  expect((await savedScores(page)).map((s) => s.title).sort()).toEqual(['Arabesque', 'Étude Op 10']);
});

test('the same file under the same name is asked about; under another name it is a score of its own', async ({ page }) => {
  const add = async (name: string) => {
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
    await dialog
      .locator('input[type=file]')
      .setInputFiles({ name: `${name}.pdf`, mimeType: 'application/pdf', buffer: makeScorePdf(5) });
    await dialog.getByRole('button', { name: 'Add to Library' }).click();
  };
  await add('Moonlight Sonata');
  const question = page.locator('dialog[open]', { hasText: 'already' });
  await expect(question).toContainText('Moonlight Sonata');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]', { hasText: 'already' })).toHaveCount(0);
  expect(await savedScores(page)).toHaveLength(3);

  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close()));
  await add('Moonlight for the recital');
  await expect.poll(() => cardTitles(page)).toContain('Moonlight for the recital');
  expect(await savedScores(page)).toHaveLength(4);
});

test('the space Folio takes is shown, and clearing the saved pictures frees it until a score is opened', async ({ page }) => {
  /** The scores that have opening pages saved. */
  const saved = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const req = indexedDB.open('folio-page-cache-v1');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const get = req.result.transaction('pageCache').objectStore('pageCache').index('by-score').getAllKeys();
            get.onsuccess = () => {
              req.result.close();
              resolve(new Set(get.result.map((k) => String(k).split(':')[0])).size);
            };
          };
        }),
    );
  await expect.poll(saved, { timeout: 30_000 }).toBe(3);
  await page.getByRole('button', { name: 'Backup, Transfer and Storage' }).click();
  const space = page.getByRole('region', { name: 'Space on this device' });
  const pictures = space.getByRole('definition').nth(1);
  await expect(pictures).toHaveText(/[1-9]/);
  await expect(space.getByRole('definition').last()).toHaveText(/[KM]B$/);
  await space.getByRole('button', { name: 'Clear Saved Pictures' }).click();
  await expect(space.getByRole('status')).toHaveText(/^Cleared .*[1-9].* [KM]?B$/);
  await expect(pictures).toHaveText('0 B');
  expect(await saved()).toBe(0);

  // Not drawn again behind the player's back (only the score played last is got ready as
  // Folio starts), but by opening a score.
  await page.reload();
  await expect(page.locator('article[data-score-id]')).toHaveCount(3);
  await page.waitForTimeout(6000);
  expect(await saved()).toBeLessThanOrEqual(1);
  for (const title of ['Arabesque', 'Moonlight Sonata']) {
    await openScore(page, title);
    await page.getByRole('button', { name: 'Back to Library' }).click();
  }
  await expect.poll(saved, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
});

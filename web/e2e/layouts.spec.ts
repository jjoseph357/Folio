// How the pages are laid out and in which order they turn, and the ways around a score.
import { expect, test } from './base';
import { blockOutside, closeLayout, expectPages, importAndOpen, openFirstScore, setLayout, buttonsBeside } from './fixtures';

let pageErrors: string[] = [];
test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await blockOutside(page);
  await importAndOpen(page, 8);
});
test.afterEach(() => {
  expect(pageErrors, 'errors thrown in the page').toEqual([]);
});

const openLayout = async (page: import('./base').Page) => {
  await page.getByRole('button', { name: 'Page Layout & Visual Flip Timeline' }).click();
  return page.getByRole('dialog', { name: 'Page Layout & Visual Flip Timeline' });
};

for (const count of [3, 4]) {
  test(`${count} pages at once: all in view, none cut off, and they turn together`, async ({ page }) => {
    await setLayout(page, count, count);
    const pages = (from: number) => Array.from({ length: count }, (_, i) => from + i).filter((n) => n <= 8);
    await expectPages(page, pages(1));
    const size = page.viewportSize()!;
    for (const n of pages(1)) {
      const box = (await page.locator(`[data-page="${n}"]`).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height + 1);
      expect(box.width).toBeGreaterThan(100);
    }
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.locator(`[data-page="${count + 1}"]`).count()).toBe(1);
    await page.keyboard.press('ArrowLeft');
    await expectPages(page, pages(1));
  });
}

for (const [name, viewport] of [
  ['an iPad held upright', { width: 820, height: 1180 }],
  ['an iPad on its side', { width: 1180, height: 820 }],
  ['a phone held upright', { width: 390, height: 844 }],
  ['a computer', { width: 1600, height: 900 }],
] as const) {
  test(`the buttons beside the pages cover none of them: ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    for (const count of viewport.width > 700 ? [1, 2, 3] : [1]) {
      await setLayout(page, count, count);
      await page.getByRole('button', { name: 'Next spread' }).click();
      const all = ['Previous spread', 'Next spread', 'Enter Focus Mode'].map((name) => ({ name, covers: false, easyToHit: true }));
      await expect.poll(() => buttonsBeside(page), { message: `${count} up` }).toEqual(all);
      await page.getByRole('button', { name: 'Previous spread' }).click();
      await expect(page.getByRole('button', { name: 'Previous spread' })).toHaveCount(0);
    }
  });
}

test('stacked: the second page is under the first', async ({ page }) => {
  await setLayout(page, 2);
  const window = await openLayout(page);
  await window.getByRole('button', { name: 'Stack' }).click();
  await closeLayout(page);
  const at = async (n: number) => (await page.locator(`[data-page="${n}"]`).boundingBox())!;
  await expect.poll(async () => (await at(2)).y - (await at(1)).y).toBeGreaterThan(100);
  expect(Math.abs((await at(2)).x - (await at(1)).x)).toBeLessThan(2);
});

test('a repeat in the page order is played as written, and kept for the next time', async ({ page }) => {
  await setLayout(page, 1);
  const window = await openLayout(page);
  // Page 1 twice: 1, 1, 2, 3…
  await window.getByRole('button', { name: 'Duplicate page 1' }).first().click();
  await closeLayout(page);
  const order: number[] = [];
  const shownNow = () => page.locator('[data-page]').first().getAttribute('data-page').then(Number);
  await expect(page.locator('header p', { hasText: 'Page' })).toBeVisible();
  for (let i = 0; i < 4; i++) {
    order.push(await shownNow());
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(150);
  }
  expect(order).toEqual([1, 1, 2, 3]);
  await page.getByRole('button', { name: 'Back to Library' }).click();
  await page.reload();
  await openFirstScore(page);
  await expect(await openLayout(page)).toContainText('9 pages');
});

test('the keys: G shows all pages, F hides everything but the music, Escape comes back', async ({ page }) => {
  await setLayout(page, 1);
  await page.keyboard.press('g');
  const overview = page.locator('dialog[open]');
  await expect(overview).toBeVisible();
  await overview.getByRole('button', { name: /6/ }).first().click();
  await expectPages(page, [6]);
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  await page.keyboard.press('f');
  await expect(page.getByRole('button', { name: 'Exit Focus Mode' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hands-Free Turning' })).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Hands-Free Turning' })).toBeVisible();
});

test('a score opens where it was left, in the layout it had', async ({ page }) => {
  await setLayout(page, 1);
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await expectPages(page, [5]);
  await page.getByRole('button', { name: 'Back to Library' }).click();
  await expect(page.locator('article')).toHaveCount(1);
  await page.reload();
  await openFirstScore(page);
  await expectPages(page, [5]);
});

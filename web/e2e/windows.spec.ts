// Every window can be closed on a phone in its browser, where the address bar and toolbar take
// part of the screen: its X is in view, big enough for a finger, and stays there however far the
// window is scrolled.
import { expect, test, type Page } from './base';
import { blockOutside, importAndOpen } from './fixtures';

/**
 * Makes `vh` mean what it means there: the height with the browser's bars tucked away, about 15%
 * more than there is. Chrome without bars can't show that by itself. `dvh` is left alone.
 */
async function likeAPhoneBrowser(page: Page): Promise<void> {
  await page.route('**/*.css', async (route) => {
    const res = await route.fetch();
    const css = (await res.text()).replace(/(?<![\w.])(\d*\.?\d+)vh\b/g, (_, n) => `${(Number(n) * 1.15).toFixed(2)}dvh`);
    await route.fulfill({ response: res, body: css });
  });
}

/** Where the X of the window on top is, and what a finger there would hit. */
function closeButton(page: Page) {
  return page.evaluate(() => {
    const dialog = [...document.querySelectorAll<HTMLElement>('dialog[open], aside[aria-label]')].at(-1);
    const button = dialog?.querySelector<HTMLElement>('button[aria-label^="Close"]');
    if (!dialog || !button) return null;
    const r = button.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      inView: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
      onTop: !!at && button.contains(at),
      size: Math.round(Math.min(r.width, r.height)),
    };
  });
}

/** Buttons and fields a screen reader could only call "button" or "text field". */
const nameless = (page: Page, inside: string) =>
  page.evaluate((inside) => {
    const words = (e: Element | null) => (e?.textContent ?? '').trim();
    const root = [...document.querySelectorAll(inside)].at(-1);
    return [...(root?.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden]), select, textarea') ?? [])]
      .filter((e) => e.checkVisibility() && !e.closest('[aria-hidden=true]'))
      .filter((e) => {
        const labels = [...((e as HTMLInputElement).labels ?? [])].map(words).join('');
        const by = (e.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => words(document.getElementById(id))).join('');
        const own = e.matches('button, a') ? words(e) : '';
        return !(e.getAttribute('aria-label') || by || labels || own || e.title || (e as HTMLInputElement).placeholder);
      })
      .map((e) => e.outerHTML.slice(0, 160));
  }, inside);

const REACHABLE = { inView: true, onTop: true, size: 44 };

/** Checks the window just opened, at the top and scrolled to its end, then closes it by its X. */
async function checkWindow(page: Page, name: string): Promise<void> {
  const open = page.locator('dialog[open], aside[aria-label^="Metronome"]');
  await expect(open, name).toHaveCount(1);
  await expect.soft.poll(() => closeButton(page), { message: `${name}: opened`, timeout: 2000 }).toEqual(REACHABLE);
  expect.soft(await nameless(page, 'dialog[open], aside[aria-label^="Metronome"]'), `${name}: controls without a name`).toEqual([]);
  await open.evaluate((dialog) => {
    for (const el of [dialog, ...dialog.querySelectorAll('*')]) el.scrollTop = el.scrollHeight;
  });
  await expect.soft.poll(() => closeButton(page), { message: `${name}: scrolled down`, timeout: 2000 }).toEqual(REACHABLE);
  // Nothing of the window itself is past the edges of the screen either.
  const box = await open.boundingBox();
  const size = page.viewportSize()!;
  expect.soft(box!.y, `${name}: top edge`).toBeGreaterThanOrEqual(0);
  expect.soft(box!.y + box!.height, `${name}: bottom edge`).toBeLessThanOrEqual(size.height);
  await open.evaluate((dialog) => dialog.querySelector<HTMLElement>('button[aria-label^="Close"]')!.click());
  await expect(open, `${name}: closed`).toHaveCount(0);
}

for (const [held, viewport] of [
  ['upright', { width: 375, height: 600 }],
  ['on its side', { width: 740, height: 320 }],
] as const) {
  test.describe(`a phone held ${held}`, () => {
    test.use({ viewport, hasTouch: true, isMobile: true, actionTimeout: 5000 });

    test('every window of the library can be closed by its X', async ({ page }) => {
      await blockOutside(page);
      await likeAPhoneBrowser(page);
      await importAndOpen(page, 3);
      await page.getByRole('button', { name: 'Back to Library' }).click();
      const button = (name: string | RegExp) => page.getByRole('button', { name }).first();

      for (const name of [
        'IMSLP Catalog',
        'Cloud Sources',
        'Backup, Transfer and Storage',
        'Friends & Shared Scores',
        'Browse & choose color theme',
        /^Import$/,
        /^More actions for/,
      ]) {
        await button(name).click();
        await checkWindow(page, String(name));
      }
      for (const [item, name] of [
        ['Details & Tags', 'Score details'],
        ['Share / AirDrop', 'Share'],
        ['Download PDF', 'Download'],
      ]) {
        await button(/^More actions for/).click();
        await page.locator('dialog[open]').getByRole('button', { name: item }).click();
        await expect(page.locator('dialog[open]').getByText('Share / AirDrop')).toHaveCount(0);
        await checkWindow(page, name);
      }
    });

    test('every window of the reader can be closed by its X', async ({ page }) => {
      await blockOutside(page);
      await likeAPhoneBrowser(page);
      await importAndOpen(page, 30);
      for (const name of [
        'Score Details & Tags',
        'All Pages Overview',
        'Page Layout & Visual Flip Timeline',
        'Metronome & Practice Progress',
        'Hands-Free Turning',
        'Open Themes',
        'Download PDF',
      ]) {
        await page.getByRole('button', { name, exact: true }).first().click();
        await checkWindow(page, name);
      }
    });
  });
}

test.describe('typing on a phone', () => {
  test.use({ viewport: { width: 375, height: 600 }, hasTouch: true, isMobile: true, actionTimeout: 5000 });

  test('with the keyboard up, the window and its X stay in the part still visible, and grow back after', async ({ page }) => {
    // Chrome without a screen has no keyboard, so the page is told of one: half the height.
    await page.addInitScript(() => {
      const vv = window.visualViewport!;
      let height: number | null = null;
      Object.defineProperty(vv, 'height', { get: () => height ?? window.innerHeight });
      (window as unknown as { keyboard: (h: number | null) => void }).keyboard = (h) => {
        height = h;
        vv.dispatchEvent(new Event('resize'));
      };
    });
    const keyboard = (h: number | null) =>
      page.evaluate((v) => (window as unknown as { keyboard: (h: number | null) => void }).keyboard(v), h);
    await blockOutside(page);
    await importAndOpen(page, 3);
    for (const [name, field] of [
      ['Hands-Free Turning', null],
      ['Score Details & Tags', 'Title'],
    ] as const) {
      await page.getByRole('button', { name, exact: true }).first().click();
      const dialog = page.locator('dialog[open]');
      const before = (await dialog.boundingBox())!;
      if (field) await dialog.getByLabel(field, { exact: true }).focus();
      await keyboard(300);
      await expect.poll(async () => {
        const box = (await dialog.boundingBox())!;
        return box.y >= 0 && box.y + box.height <= 300;
      }, { message: name }).toBe(true);
      expect(await closeButton(page), name).toEqual(REACHABLE);
      await keyboard(null);
      await expect.poll(async () => (await dialog.boundingBox())!.height, { message: `${name}: grows back` }).toBe(before.height);
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toHaveCount(0);
    }
  });

  test('the text label and jump button windows can be closed by their X', async ({ page }) => {
    await blockOutside(page);
    await likeAPhoneBrowser(page);
    await importAndOpen(page, 3);
    for (const tool of ['Text Labels', 'Place Jump Button (D.S. / Coda)']) {
      const button = page.getByRole('button', { name: tool });
      if (!(await button.isVisible())) await page.getByRole('button', { name: /annotat/i }).first().click();
      await button.click();
      await page.touchscreen.tap(187, 250);
      await checkWindow(page, tool);
    }
  });
});

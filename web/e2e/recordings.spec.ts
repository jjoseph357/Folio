// Recordings of a score on YouTube: adding them, playing them beside the pages, repeating a part.
import { expect, test, type Page } from './base';
import { addFirstRecording, fakeYouTube, player, recordings, titleOf } from './fakeYouTube';
import { blockOutside, expectPages, importAndOpen, savedScores, setLayout, buttonsBeside } from './fixtures';

const ONE = 'dQw4w9WgXcQ';
const TWO = 'abcdefghi_-';

const saved = async (page: Page) => (await savedScores(page))[0].recordings ?? [];

/** Closes Folio and opens it again, with the score, whether it opens on it by itself or on the library. */
const startAgain = async (page: Page) => {
  await page.reload();
  await expect(async () => {
    if (!(await page.locator('[data-page]').count())) await page.locator('[data-score-id]').first().click({ timeout: 1000 });
    await expect(page.locator('[data-page]').first()).toBeVisible({ timeout: 2000 });
  }).toPass();
};

/** How much of the pages lies under the player: it must never be any. */
const covered = (page: Page) =>
  page.evaluate(() => {
    const card = document.querySelector('aside[aria-label="Recordings"] > div')!.getBoundingClientRect();
    return [...document.querySelectorAll('[data-page]')].reduce((sum, el) => {
      const p = el.getBoundingClientRect();
      const w = Math.min(card.right, p.right) - Math.max(card.left, p.left);
      const h = Math.min(card.bottom, p.bottom) - Math.max(card.top, p.top);
      return sum + Math.max(0, w) * Math.max(0, h);
    }, 0);
  });

/** What is on top at the corners and the middle of the player: only the player itself. */
const playerIsClear = (page: Page) =>
  page.evaluate(() => {
    const frame = document.querySelector('aside[aria-label="Recordings"] iframe')!;
    const r = frame.getBoundingClientRect();
    const spots = [
      [r.left + 8, r.top + 8],
      [r.right - 8, r.top + 8],
      [r.left + 8, r.bottom - 8],
      [r.right - 8, r.bottom - 8],
      [r.left + r.width / 2, r.top + r.height / 2],
    ];
    return {
      clear: spots.every(([x, y]) => document.elementFromPoint(x, y) === frame),
      bigEnough: r.width >= 200 && r.height >= 200,
    };
  });

test('a recording is added beside the score, asks nothing of YouTube until then, and is there next time', async ({ page }) => {
  await blockOutside(page);
  const asked = await fakeYouTube(page);
  await importAndOpen(page, 4);
  const panel = recordings(page);
  await page.getByRole('button', { name: 'Recordings', exact: true }).click();
  await panel.getByRole('textbox', { name: 'YouTube link' }).fill('https://example.com/watch?v=1');
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('isn’t a link to a YouTube video');
  expect(asked).toEqual([]);

  await panel.getByRole('textbox', { name: 'YouTube link' }).fill(`https://youtu.be/${ONE}?si=x&t=1m5s`);
  await panel.getByRole('combobox', { name: 'Kind of recording' }).selectOption('Play-along');
  await panel.getByRole('textbox', { name: 'YouTube link' }).press('Enter');
  await expect(player(page).getByRole('button', { name: 'Play' })).toBeVisible();
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatch(new RegExp(`^https://www\\.youtube-nocookie\\.com/embed/${ONE}\\?.*start=65`));
  await expect(panel.locator('iframe')).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  await expect(panel.getByRole('link', { name: 'Open in YouTube' })).toHaveAttribute(
    'href',
    `https://www.youtube.com/watch?v=${ONE}&t=65s`,
  );
  // Nobody named it, so it gets the name YouTube has for it.
  await expect(panel.getByRole('heading')).toHaveText(titleOf(ONE));
  await expect.poll(() => saved(page)).toEqual([
    expect.objectContaining({ youtubeId: ONE, kind: 'play-along', startSec: 65, title: titleOf(ONE) }),
  ]);

  // Closed, the player is gone, and so is its sound.
  await panel.getByRole('button', { name: 'Close Recordings' }).click();
  await expect(page.locator('iframe')).toHaveCount(0);

  await startAgain(page);
  await page.locator('[data-page]').first().waitFor();
  expect(asked).toHaveLength(1);
  await page.getByRole('button', { name: 'Recordings', exact: true }).click();
  await expect(player(page).getByRole('button', { name: 'Play' })).toBeVisible();
});

test('a second recording is chosen from the list, and both are named and removed in Score Details', async ({ page }) => {
  await blockOutside(page);
  await fakeYouTube(page);
  await importAndOpen(page, 2);
  await addFirstRecording(page, `https://www.youtube.com/watch?v=${ONE}`);
  const panel = recordings(page);
  await panel.getByRole('button', { name: 'Add or edit recordings' }).click();
  await panel.getByRole('textbox', { name: 'YouTube link' }).fill(`https://youtu.be/${ONE}`);
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(panel.getByRole('alert')).toHaveText('This recording is already here.');
  await panel.getByRole('textbox', { name: 'YouTube link' }).fill(`https://youtu.be/${TWO}`);
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(panel.locator('iframe')).toHaveAttribute('src', new RegExp(`/embed/${TWO}\\?`));
  await expect.poll(async () => (await saved(page)).map((r) => r.title)).toEqual([titleOf(ONE), titleOf(TWO)]);
  await panel.getByRole('combobox', { name: 'Recording', exact: true }).selectOption(titleOf(ONE));
  await expect(panel.locator('iframe')).toHaveAttribute('src', new RegExp(`/embed/${ONE}\\?`));

  await panel.getByRole('button', { name: 'Add or edit recordings' }).click();
  await panel.getByRole('button', { name: 'Rename or remove recordings' }).click();
  const details = page.getByRole('dialog', { name: 'Score Details & Tags' });
  await details.getByRole('textbox', { name: `Name of ${titleOf(ONE)}` }).fill('Slow version');
  await details.getByRole('button', { name: `Remove ${titleOf(TWO)}` }).click();
  // Nothing is lost by closing without saving.
  await details.getByRole('button', { name: 'Close' }).click();
  await expect(details.getByRole('alert')).toHaveText('Save your changes?');
  // A link that leads nowhere holds the window open; a good one still in its field counts.
  await details.getByRole('textbox', { name: 'YouTube link' }).fill('nonsense');
  await details.getByRole('button', { name: /^Save/ }).click();
  await expect(details.getByText('isn’t a link to a YouTube video')).toBeVisible();
  await details.getByRole('textbox', { name: 'YouTube link' }).fill(`https://youtu.be/${'x'.repeat(11)}`);
  await details.getByRole('button', { name: /^Save/ }).click();
  await expect(details).toHaveCount(0);
  await expect
    .poll(async () => (await saved(page)).map((r) => [r.youtubeId, r.title]))
    .toEqual([[ONE, 'Slow version'], ['x'.repeat(11), undefined]]);
});

test('a part is repeated from A to B, and remembered', async ({ page }) => {
  await blockOutside(page);
  await fakeYouTube(page);
  await importAndOpen(page, 2);
  await addFirstRecording(page, `https://youtu.be/${ONE}?t=10`);
  const panel = recordings(page);
  const at = async () => Number(await player(page).locator('output').textContent());
  const jumps = () => player(page).locator('body').evaluate(() => (window as unknown as { jumps?: number }).jumps ?? 0);
  await player(page).getByRole('button', { name: 'Play' }).click();
  await expect.poll(at).toBeGreaterThan(10.5);
  await panel.getByRole('button', { name: 'Set the start (A) here' }).click();
  const from = (await panel.getByRole('textbox', { name: 'Start of the part to repeat' }).inputValue()).replace('0:', '');
  expect(Number(from)).toBeGreaterThan(10.3);
  await page.waitForTimeout(700);
  await panel.getByRole('button', { name: 'Set the end (B) here' }).click();
  await expect(panel.getByRole('button', { name: 'Repeat A–B' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(jumps).toBeGreaterThanOrEqual(3);
  const [kept] = await saved(page);
  expect(kept.loopStart).toBeCloseTo(Number(from), 1);
  expect(kept.loopEnd! - kept.loopStart!).toBeGreaterThan(0.5);
  for (let i = 0; i < 8; i++) {
    const now = await at();
    expect(now).toBeGreaterThanOrEqual(kept.loopStart! - 0.11);
    expect(now).toBeLessThanOrEqual(kept.loopEnd! + 0.25);
    await page.waitForTimeout(90);
  }

  // An exact time can be typed; page turns by key are not for the field.
  await panel.getByRole('textbox', { name: 'End of the part to repeat' }).fill('1:02.5');
  await panel.getByRole('textbox', { name: 'End of the part to repeat' }).press('Enter');
  await expect.poll(async () => (await saved(page))[0].loopEnd).toBe(62.5);
  // Off again, it plays on past the end.
  await panel.getByRole('textbox', { name: 'End of the part to repeat' }).fill('0:13');
  await panel.getByRole('textbox', { name: 'End of the part to repeat' }).press('Enter');
  await panel.getByRole('button', { name: 'Repeat A–B' }).click();
  await expect.poll(at).toBeGreaterThan(13.5);

  await panel.getByRole('button', { name: 'Clear the part to repeat' }).click();
  await expect.poll(async () => (await saved(page))[0].loopEnd).toBeUndefined();
});

/** Where the stand-in's clock is, and putting it elsewhere, as dragging YouTube's own bar would. */
const clock = (page: Page) => ({
  at: async () => Number(await player(page).locator('output').textContent()),
  put: (sec: number) => player(page).locator('body').evaluate((_, s) => (0, eval)(`at = ${s}`), sec),
});

test('a recording starts over with one tap, and the whole of it repeats', async ({ page }) => {
  await blockOutside(page);
  await fakeYouTube(page);
  await importAndOpen(page, 2);
  await addFirstRecording(page, `https://youtu.be/${ONE}?t=10`);
  const panel = recordings(page);
  const { at, put } = clock(page);
  const startOver = panel.getByRole('button', { name: 'Start Over' });
  const playing = player(page).getByRole('button', { name: 'Pause' });
  await player(page).getByRole('button', { name: 'Play' }).click();
  await expect(playing).toBeVisible();
  await put(300);
  await expect.poll(at).toBeGreaterThan(300);
  await startOver.click();
  // From where the link starts, not from the first second of the video.
  await expect.poll(at).toBeLessThan(12);
  expect(await at()).toBeGreaterThanOrEqual(10);
  // It plays, also when it stood still.
  await playing.click();
  await startOver.click();
  await expect(playing).toBeVisible();

  // Without repeating, the end is the end.
  await put(599.5);
  await expect(player(page).getByRole('button', { name: 'Play' })).toBeVisible();
  expect(await at()).toBeGreaterThanOrEqual(599.9);
  // Asked to repeat once it is over, it begins again at once, and again after every end.
  await panel.getByRole('button', { name: 'Repeat All' }).click();
  await expect(panel.getByRole('button', { name: 'Repeat All' })).toHaveAttribute('aria-pressed', 'true');
  for (let i = 0; i < 2; i++) {
    await expect.poll(at).toBeLessThan(13);
    await expect(playing).toBeVisible();
    await put(599.5);
  }
  await expect.poll(at).toBeLessThan(13);

  // Marking A leaves that as it is; with B, the part repeats, and starting over goes to A.
  await panel.getByRole('textbox', { name: 'Start of the part to repeat' }).fill('1:00');
  await panel.getByRole('textbox', { name: 'Start of the part to repeat' }).press('Enter');
  await expect(panel.getByRole('button', { name: 'Repeat All' })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('textbox', { name: 'End of the part to repeat' }).fill('9:59.9');
  await panel.getByRole('textbox', { name: 'End of the part to repeat' }).press('Enter');
  await expect(panel.getByRole('button', { name: 'Repeat A–B' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(at).toBeGreaterThanOrEqual(60);
  await put(200);
  await startOver.click();
  await expect.poll(at).toBeLessThan(62);
  expect(await at()).toBeGreaterThanOrEqual(60);
  // A part that ends past the end of the video still repeats.
  await panel.getByRole('textbox', { name: 'End of the part to repeat' }).fill('10:05');
  await panel.getByRole('textbox', { name: 'End of the part to repeat' }).press('Enter');
  await put(599.5);
  await expect.poll(at).toBeLessThan(62);
  await expect(playing).toBeVisible();
});

test('Repeat is as it was left when the recordings are opened again, and plays nothing by itself', async ({ page }) => {
  await blockOutside(page);
  await fakeYouTube(page);
  await importAndOpen(page, 2);
  await addFirstRecording(page, `https://youtu.be/${ONE}?t=10`);
  const panel = recordings(page);
  const { at, put } = clock(page);
  const play = player(page).getByRole('button', { name: 'Play' });
  const pressed = (name: string, on: boolean) =>
    expect(panel.getByRole('button', { name })).toHaveAttribute('aria-pressed', String(on));
  const openAgain = async () => {
    await panel.getByRole('button', { name: 'Close Recordings' }).click();
    await page.getByRole('button', { name: 'Recordings', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Start Over' })).toBeEnabled();
  };
  await panel.getByRole('button', { name: 'Repeat All' }).click();
  await openAgain();
  await pressed('Repeat All', true);
  await expect.poll(async () => (await saved(page))[0].repeat).toBe(true);
  await startAgain(page);
  await page.getByRole('button', { name: 'Recordings', exact: true }).click();
  await pressed('Repeat All', true);
  await play.click();
  await put(599.5);
  await expect.poll(at).toBeLessThan(13);

  // With a part, too. It waits to be played, and then begins at A.
  await panel.getByRole('textbox', { name: 'Start of the part to repeat' }).fill('0:30');
  await panel.getByRole('textbox', { name: 'Start of the part to repeat' }).press('Enter');
  await panel.getByRole('textbox', { name: 'End of the part to repeat' }).fill('0:31');
  await panel.getByRole('textbox', { name: 'End of the part to repeat' }).press('Enter');
  await openAgain();
  await pressed('Repeat A–B', true);
  await page.waitForTimeout(400);
  await expect(play).toBeVisible();
  expect(await at()).toBe(10);
  await play.click();
  await expect.poll(at).toBeGreaterThanOrEqual(30);
  await page.waitForTimeout(1500);
  expect(await at()).toBeLessThan(31.3);

  // Off stays off, and without the part there is nothing left on.
  await panel.getByRole('button', { name: 'Repeat A–B' }).click();
  await openAgain();
  await pressed('Repeat A–B', false);
  await panel.getByRole('button', { name: 'Repeat A–B' }).click();
  await panel.getByRole('button', { name: 'Clear the part to repeat' }).click();
  await openAgain();
  await pressed('Repeat All', false);
  await expect.poll(async () => (await saved(page))[0].repeat).toBeUndefined();
});

test('a band to play with gets a small player, a performance a large one, and each choice is kept', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await blockOutside(page);
  const asked = await fakeYouTube(page);
  await importAndOpen(page, 4);
  await setLayout(page, 2, 2);
  const panel = recordings(page);
  const width = (what: string) => page.locator(what).first().evaluate((el) => el.getBoundingClientRect().width);
  const alone = await width('[data-page]');
  await page.getByRole('button', { name: 'Recordings', exact: true }).click();
  await panel.getByRole('textbox', { name: 'YouTube link' }).fill(`https://youtu.be/${ONE}`);
  await panel.getByRole('combobox', { name: 'Kind of recording' }).selectOption('Backing track');
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(player(page).getByRole('button', { name: 'Play' })).toBeVisible();
  // YouTube's smallest, and the pages keep nearly all of their size.
  expect(await width('aside iframe')).toBe(200);
  await expect.poll(async () => (await width('[data-page]')) / alone).toBeGreaterThan(0.93);

  // Another size is the same player: what plays goes on.
  await player(page).getByRole('button', { name: 'Play' }).click();
  await panel.getByRole('button', { name: 'Larger Player' }).click();
  await expect.poll(() => width('aside iframe')).toBeGreaterThan(340);
  await expect(player(page).getByRole('button', { name: 'Pause' })).toBeVisible();
  expect(asked).toHaveLength(1);
  await panel.getByRole('button', { name: 'Smaller Player' }).click();
  await expect.poll(() => width('aside iframe')).toBe(200);

  // A performance is for looking at too.
  await panel.getByRole('button', { name: 'Add or edit recordings' }).click();
  await panel.getByRole('textbox', { name: 'YouTube link' }).fill(`https://youtu.be/${TWO}`);
  await panel.getByRole('combobox', { name: 'Kind of recording' }).selectOption('Performance');
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await expect.poll(() => width('aside iframe')).toBeGreaterThan(340);
  await panel.getByRole('button', { name: 'Smaller Player' }).click();
  await expect.poll(() => width('aside iframe')).toBe(200);
  await expect.poll(async () => (await saved(page)).length).toBe(2);
  await startAgain(page);
  await page.getByRole('button', { name: 'Recordings', exact: true }).click();
  await expect.poll(() => width('aside iframe')).toBe(200);
  await panel.getByRole('combobox', { name: 'Recording', exact: true }).selectOption({ index: 1 });
  await expect(panel.locator('iframe')).toHaveAttribute('src', new RegExp(`/embed/${TWO}\\?`));
  expect(await width('aside iframe')).toBe(200);

  // On a phone it lies above the page, which keeps its whole width, and nothing in it is squeezed.
  await setLayout(page, 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => width('[data-page]')).toBeGreaterThan(330);
  const chooser = await panel.getByRole('combobox', { name: 'Recording', exact: true }).boundingBox();
  expect(chooser!.height).toBeGreaterThanOrEqual(36);
});

test('page-turning keys and pedals still work after a press on the player', async ({ page }) => {
  await blockOutside(page);
  await fakeYouTube(page);
  await importAndOpen(page, 4);
  await setLayout(page, 1);
  await addFirstRecording(page, `https://youtu.be/${ONE}`);
  await player(page).getByRole('button', { name: 'Play' }).click();
  await expect(player(page).getByRole('button', { name: 'Pause' })).toBeVisible();
  await page.keyboard.press('PageDown');
  await expectPages(page, [2]);
  // Going elsewhere in the video changes nothing about that.
  await player(page).getByRole('button', { name: 'Skip ahead' }).click();
  await page.waitForTimeout(300);
  await page.keyboard.press('PageDown');
  await expectPages(page, [3]);
  await expect(player(page).getByRole('button', { name: 'Pause' })).toBeVisible();
});

test('minimized, the video pauses and gives the pages its room, and comes back where it was', async ({ page }) => {
  await blockOutside(page);
  const asked = await fakeYouTube(page);
  await importAndOpen(page, 4);
  await setLayout(page, 2, 2);
  await addFirstRecording(page, `https://youtu.be/${ONE}?t=10`);
  const video = page.frameLocator('iframe');
  const at = async () => Number(await video.locator('output').textContent());
  const pageWidth = () => page.locator('[data-page]').first().evaluate((el) => el.getBoundingClientRect().width);
  await page.getByRole('button', { name: 'Enter Focus Mode' }).click();
  await player(page).getByRole('button', { name: 'Play' }).click();
  await expect.poll(at).toBeGreaterThan(10.5);
  const beside = await pageWidth();

  await recordings(page).getByRole('button', { name: 'Minimize Recordings' }).click();
  await expect(recordings(page)).toHaveCount(0);
  await expect.poll(pageWidth).toBeGreaterThan(beside);
  await expect(video.locator('#play')).toHaveText('Play');
  const left = await at();
  await page.waitForTimeout(400);
  expect(await at()).toBe(left);
  // Nothing may play out of sight, also when the player only gets round to it now.
  await video.locator('#play').evaluate((b) => (b as HTMLButtonElement).click());
  await expect(video.locator('#play')).toHaveText('Play');
  const stood = await at();
  // The keys turn pages, as always.
  await page.keyboard.press('PageDown');
  await expectPages(page, [3, 4]);

  await page.getByRole('button', { name: 'Show Recordings' }).click();
  await expect(player(page).getByRole('button', { name: 'Play' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show Recordings' })).toHaveCount(0);
  await expect.poll(pageWidth).toBeCloseTo(beside, 0);
  expect(await at()).toBe(stood);
  // It is the same player, never loaded again.
  expect(asked).toHaveLength(1);

  // With the toolbar there, its own button brings it back.
  await recordings(page).getByRole('button', { name: 'Minimize Recordings' }).click();
  await page.getByRole('button', { name: 'Exit Focus Mode' }).click();
  await expect(page.getByRole('button', { name: 'Show Recordings' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Recordings', exact: true }).click();
  await expect(player(page).getByRole('button', { name: 'Play' })).toBeVisible();
  expect(await at()).toBe(stood);
  await recordings(page).getByRole('button', { name: 'Close Recordings' }).click();
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(asked).toHaveLength(1);
});

test('without a connection it says so, and comes back by itself', async ({ page, context }) => {
  await blockOutside(page);
  await fakeYouTube(page);
  await importAndOpen(page, 2);
  await addFirstRecording(page, `https://youtu.be/${ONE}`);
  await recordings(page).getByRole('button', { name: 'Close Recordings' }).click();
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Recordings', exact: true }).click();
  await expect(recordings(page).getByRole('status')).toContainText('You’re offline');
  await expect(page.locator('iframe')).toHaveCount(0);
  await context.setOffline(false);
  await expect(player(page).getByRole('button', { name: 'Play' })).toBeVisible();
});

for (const [name, viewport, touch] of [
  ['an iPad held upright', { width: 820, height: 1180 }, true],
  ['an iPad on its side', { width: 1180, height: 820 }, true],
  ['a computer', { width: 1600, height: 900 }, false],
  ['a phone held upright', { width: 390, height: 844 }, true],
] as const) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch: touch });

    test('the player covers no page, nothing covers the player, and every button can be hit', async ({ page }) => {
      await blockOutside(page);
      await fakeYouTube(page);
      await importAndOpen(page, 6);
      await addFirstRecording(page, `https://youtu.be/${ONE}`);
      const panel = recordings(page);
      for (const pages of viewport.width > 700 ? [1, 2] : [1]) {
        await setLayout(page, pages);
        for (const [fullScreen, small] of [[false, false], [false, true], [true, false], [true, true]]) {
          if (fullScreen) await page.getByRole('button', { name: 'Enter Focus Mode' }).click();
          // Where a small one gains the pages nothing, there is no choice.
          const resize = panel.getByRole('button', { name: small ? 'Smaller Player' : 'Larger Player' });
          if (await resize.count()) await resize.click();
          const what = `${pages} up${fullScreen ? ', full screen' : ''}${small ? ', small' : ''}`;
          await expect.poll(() => covered(page), { message: what }).toBeLessThan(1);
          await expect.poll(() => playerIsClear(page), { message: what }).toEqual({ clear: true, bigEnough: true });
          // Nor do the buttons beside a page cover it, however little room the player leaves beside it.
          const beside = fullScreen ? [] : ['Next spread', 'Enter Focus Mode'].map((name) => ({ name, covers: false, easyToHit: true }));
          await expect.poll(() => buttonsBeside(page), { message: what }).toEqual(beside);
          // However long the video's name is, its buttons stay on the card.
          const outside = await panel.locator('button, a').evaluateAll((all) => {
            const card = all[0].closest('aside')!.firstElementChild!.getBoundingClientRect();
            return all.filter((b) => b.getBoundingClientRect().right > card.right).map((b) => b.getAttribute('aria-label'));
          });
          expect(outside, what).toEqual([]);
          if (!fullScreen) continue;
          // Put away, its button is over no page either, and clear of the one beside it.
          await panel.getByRole('button', { name: 'Minimize Recordings' }).click();
          await expect(page.getByRole('button', { name: 'Show Recordings' })).toBeVisible();
          await page.waitForTimeout(150);
          const seen = await page.evaluate(() => {
            const button = (name: string) => document.querySelector(`[aria-label="${name}"]`)!;
            const over = (a: Element, b: Element) => {
              const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
              return Math.min(p.right, q.right) - Math.max(p.left, q.left) > 0.5 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 0.5;
            };
            const show = button('Show Recordings');
            const r = show.getBoundingClientRect();
            return {
              overPage: [...document.querySelectorAll('[data-page]')].some((p) => over(show.firstElementChild!, p)),
              overExit: over(show, button('Exit Focus Mode')),
              size: Math.min(r.width, r.height),
            };
          });
          expect(seen, what).toEqual({ overPage: false, overExit: false, size: 44 });
          await page.getByRole('button', { name: 'Show Recordings' }).click();
          await page.getByRole('button', { name: 'Exit Focus Mode' }).click();
        }
      }
      if (!touch) return;
      const small = await panel.locator('button:visible, a:visible').evaluateAll((all) =>
        all
          .map((b) => ({ name: b.getAttribute('aria-label') ?? b.textContent, r: b.getBoundingClientRect() }))
          .filter(({ r }) => r.width < 44 || r.height < 44)
          .map((b) => b.name),
      );
      expect(small).toEqual([]);
    });
  });
}

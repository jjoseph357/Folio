// On stage there may be no network: everything already on the device works without one.
import { expect, test } from './base';
import { expectPages, importScores, openScore, setLayout } from './fixtures';

// The app's own offline copy is what is tested here, so it is allowed to run.
test.use({ serviceWorkers: 'allow' });

test('with no network at all, the app starts, opens a score never opened before, and turns its pages', async ({ page, context }) => {
  await importScores(page, { Nocturne: 6, Waltz: 2 });
  // The offline copy is complete once its worker is in charge.
  await page.evaluate(async () => {
    const { active } = await navigator.serviceWorker.ready;
    if (active!.state !== 'activated') await new Promise((r) => active!.addEventListener('statechange', r));
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('article')).toHaveCount(2);
  await openScore(page, 'Nocturne');
  await setLayout(page, 1);
  for (const n of [2, 3, 4]) {
    await page.keyboard.press('ArrowRight');
    await expectPages(page, [n]);
  }
  /** Whether the page on screen has ink on it: the picture is there, not a blank sheet. */
  const drawn = () =>
    page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('[data-page="4"] canvas');
      if (!c?.width) return false;
      const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200 && data[i] < 100) return true;
      return false;
    });
  await expect.poll(drawn).toBe(true);
  // The windows that are loaded when first opened are there too.
  await page.getByRole('button', { name: 'Metronome & Practice Progress' }).click();
  await expect(page.getByRole('button', { name: 'Start Metronome' })).toBeVisible();
});

// Nothing stays on that isn't needed: the sound, the camera and the microphone.
import { expect, test, type Page } from '@playwright/test';
import { blockOutside, importAndOpen } from './fixtures';

test.use({
  permissions: ['camera', 'microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

test.beforeEach(async ({ page }) => {
  await blockOutside(page);
  await page.addInitScript(() => {
    const w = window as unknown as { audio: AudioContext[]; tracks: MediaStreamTrack[]; AudioContext: typeof AudioContext };
    w.audio = [];
    w.tracks = [];
    const Real = w.AudioContext;
    w.AudioContext = class extends Real {
      constructor(options?: AudioContextOptions) {
        super(options);
        w.audio.push(this);
      }
    };
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const stream = await ask(c);
      w.tracks.push(...stream.getTracks());
      return stream;
    };
  });
});

/** What is on: running sound, and live camera and microphone tracks. */
const on = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { audio: AudioContext[]; tracks: MediaStreamTrack[] };
    return {
      sound: w.audio.filter((c) => c.state === 'running').length,
      media: w.tracks.filter((t) => t.readyState === 'live').length,
    };
  });

const hide = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { value: h, configurable: true });
    Object.defineProperty(document, 'visibilityState', { value: h ? 'hidden' : 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

test('the sound goes to sleep when the metronome stops, and wakes for the next start', async ({ page }) => {
  await importAndOpen(page, 2);
  await page.getByLabel('Metronome & Practice Progress').click();
  const panel = page.locator('aside');
  const start = panel.getByRole('button', { name: /^Start/ }).first();
  const stop = panel.getByRole('button', { name: /^Stop/ }).first();
  await start.click();
  await expect.poll(async () => (await on(page)).sound).toBe(1);
  await stop.click();
  await expect.poll(async () => (await on(page)).sound).toBe(0);
  // Stopped and started again straight away, it must not fall asleep while playing.
  await start.click();
  await stop.click();
  await start.click();
  await page.waitForTimeout(900);
  expect((await on(page)).sound).toBe(1);

  // The polyrhythm trainer plays after the metronome has (a stop meant for it earlier is over).
  await panel.getByRole('button', { name: 'Polyrhythm', exact: true }).click();
  await panel.getByRole('button', { name: /^Start \d/ }).click();
  await expect(panel.getByText(/^Cycle #[2-9]/)).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Stop Polyrhythm' })).toBeVisible();
});

for (const [kind, nth, label] of [
  ['camera', 0, 'Active'],
  ['microphone', 1, 'Listening'],
] as const) {
  test(`the ${kind} is off while Folio is hidden, and back on after`, async ({ page }) => {
    await importAndOpen(page, 2);
    await page.getByLabel('Hands-Free Turning').click();
    const dialog = page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Enable', exact: true }).nth(nth).click();
    await expect(dialog.getByRole('button', { name: label, exact: true })).toBeVisible();
    expect((await on(page)).media).toBe(1);

    await hide(page, true);
    await expect.poll(() => on(page)).toEqual({ sound: 0, media: 0 });
    await hide(page, false);
    await expect.poll(async () => (await on(page)).media).toBe(1);
    // Quick back and forth leaves exactly one on.
    await hide(page, true);
    await hide(page, false);
    await hide(page, true);
    await hide(page, false);
    await page.waitForTimeout(800);
    expect((await on(page)).media).toBe(1);

    await dialog.getByRole('button', { name: label, exact: true }).click();
    await expect.poll(() => on(page)).toEqual({ sound: 0, media: 0 });
  });
}

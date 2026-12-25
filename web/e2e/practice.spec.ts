// Practice: the metronome keeps time, and the notes about each run are kept.
import { expect, test, type Page } from './base';
import { blockOutside, importAndOpen, savedScores } from './fixtures';

test.beforeEach(async ({ page }) => {
  await blockOutside(page);
  // Writes down when each sound is due, on the sound card's own clock.
  await page.addInitScript(() => {
    const w = window as unknown as { due: number[] };
    w.due = [];
    for (const kind of [AudioBufferSourceNode, OscillatorNode]) {
      const start = kind.prototype.start as (this: AudioScheduledSourceNode, when?: number, ...rest: number[]) => void;
      kind.prototype.start = function (this: AudioScheduledSourceNode, when = 0, ...rest: number[]) {
        if (when > 0) w.due.push(when);
        return start.call(this, when, ...rest);
      } as never;
    }
  });
  await importAndOpen(page, 3);
  await page.getByRole('button', { name: 'Metronome & Practice Progress' }).click();
});

const panel = (page: Page) => page.getByRole('complementary', { name: 'Metronome and Practice Progress' });

/** The gaps between the sounds due, sounds of one and the same beat counted once. */
async function gaps(page: Page, beats: number): Promise<number[]> {
  const due = () => page.evaluate(() => [...new Set((window as unknown as { due: number[] }).due.map((t) => +t.toFixed(3)))].sort((a, b) => a - b));
  await page.evaluate(() => ((window as unknown as { due: number[] }).due = []));
  const beatsDue = async () => (await due()).filter((t, i, all) => i === 0 || t - all[i - 1] > 0.03);
  await expect.poll(async () => (await beatsDue()).length, { timeout: 15_000 }).toBeGreaterThan(beats);
  const at = (await beatsDue()).slice(0, beats + 1);
  return at.slice(1).map((t, i) => t - at[i]);
}

test('beats are exactly as far apart as the tempo says, also after changing it', async ({ page }) => {
  await panel(page).getByRole('slider', { name: 'Tempo BPM' }).fill('150');
  await panel(page).getByRole('button', { name: 'Start Metronome' }).click();
  for (const gap of await gaps(page, 6)) expect(gap).toBeCloseTo(60 / 150, 2);
  await panel(page).getByRole('slider', { name: 'Tempo BPM' }).fill('200');
  await page.waitForTimeout(800);
  for (const gap of await gaps(page, 6)) expect(gap).toBeCloseTo(60 / 200, 2);
  await panel(page).getByRole('button', { name: /^(Stop|Pause)/ }).click();
  await page.waitForTimeout(400);
  await page.evaluate(() => ((window as unknown as { due: number[] }).due = []));
  await page.waitForTimeout(900);
  expect(await page.evaluate(() => (window as unknown as { due: number[] }).due)).toEqual([]);
});

test('the tempo and time signature stay with the score', async ({ page }) => {
  const p = panel(page);
  await p.getByRole('button', { name: '+5', exact: true }).click();
  await p.getByRole('button', { name: 'Increase BPM by 1' }).click();
  await p.getByRole('button', { name: '3/4' }).click();
  await expect(p.getByRole('button', { name: '3/4' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await savedScores(page))[0].metronome).toMatchObject({ bpm: 94, beatsPerMeasure: 3 });
  await page.reload();
  await page.locator('article h2').first().click();
  await expect(page.getByRole('button', { name: 'Metronome & Practice Progress' })).toContainText('94');
});

test('each run is written down with its tempo, and can be removed', async ({ page }) => {
  const p = panel(page);
  await p.getByRole('button', { name: 'Nailed It!' }).click();
  await p.getByRole('button', { name: '-5', exact: true }).click();
  await p.getByRole('button', { name: 'Missed / Slipped' }).click();
  await p.getByPlaceholder(/Which bar/).fill('m. 24');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await savedScores(page))[0].practiceLog.map((a) => [a.bpm, a.success, a.troubleMeasure]).sort())
    .toEqual([
      [83, false, 'm. 24'],
      [88, true, undefined],
    ]);
  await p.getByRole('button', { name: 'Progress (2)' }).click();
  await p.getByRole('button', { name: 'Remove attempt' }).first().click();
  await expect.poll(async () => (await savedScores(page))[0].practiceLog.length).toBe(1);
});

test('three against two: both hands sound, evenly, and meet once a cycle', async ({ page }) => {
  const p = panel(page);
  await p.getByRole('button', { name: 'Polyrhythm' }).click();
  await p.getByLabel('Right hand polyrhythm notes').fill('3').catch(() => p.getByLabel('Right hand polyrhythm notes').selectOption('3'));
  await p.getByLabel('Left hand polyrhythm notes').fill('2').catch(() => p.getByLabel('Left hand polyrhythm notes').selectOption('2'));
  await p.getByRole('button', { name: /^(Start|Play)/ }).click();
  const found = await gaps(page, 8);
  // 3 against 2 sounds at 0, 2, 3, 4 of every 6: gaps of 2, 1, 1, 2.
  const cycle = found.slice(0, 4).reduce((a, b) => a + b, 0);
  const sixths = found.map((g) => Math.round((g / cycle) * 6));
  expect(sixths.slice(0, 4).sort()).toEqual([1, 1, 2, 2]);
  expect(sixths.slice(4)).toEqual(sixths.slice(0, 4));
});

// Turning pages by sound, with a microphone that follows Safari's rules: it is ended when
// Folio is set to "playback", and a second one silences the first.
import { expect, test, type Page } from './base';
import { addFirstRecording, fakeYouTube, player, recordings } from './fakeYouTube';
import { blockOutside, expectPages, importAndOpen, setLayout } from './fixtures';

declare global {
  interface Window {
    mic: { asked: number; live: () => number; mute: () => void; play: (tune: number, seconds: number, gain: number) => Promise<void> };
  }
}

// Sound is started and heard in real time.
test.describe.configure({ timeout: 120_000 });
test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

test.beforeEach(async ({ page }) => {
  await blockOutside(page);
  await page.addInitScript(() => {
    const session = { type: 'auto' };
    Object.defineProperty(navigator, 'audioSession', { value: session, configurable: true });
    const Ctx = window.AudioContext;
    let room: AudioContext | null = null;
    let out: GainNode | null = null;
    let tracks: MediaStreamTrack[] = [];
    window.mic = {
      asked: 0,
      live: () => tracks.filter((t) => t.readyState === 'live').length,
      mute: () => tracks.forEach((t) => (t.enabled = false)),
      // A made-up tune, its own for each number: two voices, like a simple piano piece.
      play: (tune, seconds, gain) =>
        new Promise((done) => {
          const ctx = room!;
          let seed = tune * 7919 + 17;
          const next = (n: number) => {
            seed = (seed * 48271) % 2147483647;
            return seed % n;
          };
          const scale = [0, 2, 4, 5, 7, 9, 11];
          const start = ctx.currentTime + 0.05;
          for (let t = 0; t < seconds; t += 0.25) {
            const notes = [72 + scale[next(7)]];
            if (t % 0.5 === 0) notes.push(48 + scale[next(7)], 55 + scale[next(7)]);
            for (const midi of notes) {
              const osc = ctx.createOscillator();
              osc.type = 'triangle';
              osc.frequency.value = 440 * 2 ** ((midi + tune - 69) / 12);
              const loud = ctx.createGain();
              loud.gain.setValueAtTime(gain, start + t);
              loud.gain.exponentialRampToValueAtTime(gain / 20, start + t + 0.45);
              osc.connect(loud).connect(out!);
              osc.start(start + t);
              osc.stop(start + t + 0.45);
            }
          }
          setTimeout(done, seconds * 1000);
        }),
    };
    navigator.mediaDevices.getUserMedia = async () => {
      window.mic.asked++;
      if (session.type !== 'auto' && session.type !== 'play-and-record') throw new DOMException('', 'InvalidStateError');
      for (const t of tracks) t.enabled = false;
      room = new Ctx();
      await room.resume();
      out = room.createGain();
      const to = room.createMediaStreamDestination();
      out.connect(to);
      // The room itself is never quite silent.
      const hiss = room.createBufferSource();
      hiss.buffer = room.createBuffer(1, room.sampleRate, room.sampleRate);
      const samples = hiss.buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() - 0.5) * 0.0004;
      hiss.loop = true;
      hiss.connect(to);
      hiss.start();
      tracks.push(...to.stream.getTracks());
      return to.stream;
    };
  });
});

const play = (page: Page, tune: number, seconds: number, gain = 0.02) =>
  page.evaluate(([t, s, g]) => window.mic.play(t, s, g), [tune, seconds, gain]);

test('Folio learns the turns while the piece is played, then makes them, even with a quiet microphone', async ({ page }) => {
  await importAndOpen(page, 3);
  await setLayout(page, 1);
  // The metronome sets the iPad to "playback", which used to end the microphone at once.
  await page.getByLabel('Metronome & Practice Progress').click();
  const panel = page.locator('aside');
  await panel.getByRole('button', { name: /^Start/ }).first().click();
  await panel.getByRole('button', { name: /^Stop/ }).first().click();
  await page.getByLabel('Metronome & Practice Progress').click();

  // Two taps, and it listens.
  await page.getByLabel('Hands-Free Turning').click();
  await page.getByRole('button', { name: 'Learn My Turns While I Play' }).click();
  const bar = page.getByRole('group', { name: 'Learning page turns' });
  await expect(bar).toContainText('Play page 1, then turn it as usual.');
  await play(page, 1, 5);
  await page.keyboard.press('ArrowRight');
  await expect(bar).toContainText('Page 1 learned.');
  await play(page, 2, 5);
  await page.keyboard.press('ArrowRight');
  await expect(bar).toContainText('Page 2 learned.');
  await expect(bar).toContainText('Last page. Tap Done.');
  await bar.getByRole('button', { name: 'Done' }).click();
  await expect(bar).toHaveCount(0);

  await page.keyboard.press('ArrowLeft');
  await expectPages(page, [2]);
  await page.keyboard.press('ArrowLeft');
  await expectPages(page, [1]);
  // Other music, and the end of another page, turn nothing.
  await play(page, 3, 4);
  await play(page, 2, 4);
  await expectPages(page, [1]);
  await play(page, 1, 5.5);
  await expectPages(page, [2]);
  await play(page, 2, 5.5);
  await expectPages(page, [3]);
  expect(await page.evaluate(() => window.mic.live())).toBe(1);

  // Kept with the score, and each can be forgotten.
  await page.reload();
  await page.locator('[data-page], [data-score-id]').first().waitFor();
  if ((await page.locator('[data-page]').count()) === 0) await page.locator('[data-score-id]').first().click();
  await page.getByLabel('Hands-Free Turning').click();
  const dialog = page.locator('dialog[open]');
  await expect(dialog.getByRole('list', { name: 'Pages Folio turns' }).getByRole('listitem')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Forget page 1' }).click();
  await expect(dialog.getByText('Knows the end of 1 page')).toBeVisible();
  await dialog.getByRole('button', { name: 'Forget All' }).click();
  await expect(dialog.getByRole('list', { name: 'Pages Folio turns' })).toHaveCount(0);
});

test('a recording Folio plays turns no pages, and turning by sound comes back after it', async ({ page }) => {
  await fakeYouTube(page);
  await importAndOpen(page, 3);
  await setLayout(page, 1);
  await page.getByLabel('Hands-Free Turning').click();
  await page.getByRole('button', { name: 'Learn My Turns While I Play' }).click();
  const bar = page.getByRole('group', { name: 'Learning page turns' });
  await play(page, 1, 5);
  await page.keyboard.press('ArrowRight');
  await expect(bar).toContainText('Page 1 learned.');
  await bar.getByRole('button', { name: 'Done' }).click();
  await page.keyboard.press('ArrowLeft');
  await expectPages(page, [1]);

  await addFirstRecording(page, 'https://youtu.be/dQw4w9WgXcQ');
  await player(page).getByRole('button', { name: 'Play' }).click();
  await expect(recordings(page).getByRole('status')).toHaveText('Turning by sound rests while this plays.');
  await play(page, 1, 5.5);
  await expectPages(page, [1]);
  await player(page).getByRole('button', { name: 'Pause' }).click();
  await expect(recordings(page).getByRole('status')).toHaveCount(0);
  await play(page, 1, 5.5);
  await expectPages(page, [2]);
});

test('one microphone serves both listening and recording, and a silent one is pointed out', async ({ page }) => {
  await importAndOpen(page, 2);
  await page.getByLabel('Hands-Free Turning').click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('button', { name: 'Enable', exact: true }).nth(1).click();
  await expect(dialog.getByRole('button', { name: 'Listening', exact: true })).toBeVisible();
  await dialog.getByText('Record one passage yourself').click();
  await dialog.getByRole('button', { name: 'Record Passage' }).click();
  await play(page, 4, 5.5);
  await expect(dialog.getByRole('button', { name: /^Delete / })).toHaveCount(1);
  expect(await page.evaluate(() => [window.mic.asked, window.mic.live()])).toEqual([1, 1]);
  await page.evaluate(() => window.mic.mute());
  await expect(dialog.getByText(/nothing comes from it/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Listening', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.mic.live())).toBe(0);
});

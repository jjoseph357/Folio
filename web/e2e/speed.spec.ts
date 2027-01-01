// The time budgets of docs/SPEED_AND_UI_STANDARD.md, as tests: a change that makes Folio slow
// fails here like any other bug. Each action is done several times and its best time counts, so
// a computer that is busy for a moment fails nothing, while something slow every time does.
//
// These run by themselves, after all other tests (see playwright.config.ts). GitHub's machines
// are slower and draw without a graphics chip, so there the limits are three times as wide.
// perf/bench.mjs stays the way to measure: it uses a real library, and shows trends.
import { expect, test, type Page } from './base';
import { addFirstRecording, fakeYouTube, recordings } from './fakeYouTube';
import { bigLibrary, blockOutside, expectPages, importFileAndOpen, importScores, makeScanPdf, openScore, setLayout } from './fixtures';

const SLACK = process.env.CI ? 3 : 1;
/** Nothing may keep the page from answering for longer than this. */
const LONG_TASK = 50;
/** Two frames of a 60 Hz screen: one dropped frame, never two. */
const FRAME = 34;
const SCORES = 100;

test.use({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2 });

/** The best times, in ms. On GitHub they are put on the run's page, to see how much room is left. */
const times: string[] = [];
test.afterAll(() => {
  if (process.env.CI && times.length) console.log(`\n::notice title=Speed (ms)::${times.join('; ')}`);
});

interface Timing {
  /** From the press until it shows, in ms. */
  shown: number;
  /** The longest wait between two frames, from the press until 250 ms after it showed. */
  frame: number;
  /** The longest stretch of work that kept the page from answering (0: none over 50 ms). */
  busy: number;
}

/**
 * Does something in the page and times it until `shown` is true, both given as code. `before`
 * brings the page back to where it starts, untimed.
 */
async function timed(page: Page, act: string, shown: string, before?: () => Promise<unknown>, rounds = 5) {
  const all: Timing[] = [];
  for (let i = 0; i < rounds; i++) {
    await before?.();
    await page.waitForTimeout(350);
    all.push(
      await page.evaluate(
        ([act, shown]) =>
          new Promise<Timing>((resolve, reject) => {
            const doIt = new Function(act);
            const isShown = new Function(`return (${shown})`);
            const long: number[] = [];
            const watch = new PerformanceObserver((l) => l.getEntries().forEach((e) => long.push(e.duration)));
            watch.observe({ type: 'longtask' });
            requestAnimationFrame(() => {
              const start = performance.now();
              const out: Timing = { shown: -1, frame: 0, busy: 0 };
              let last = start;
              doIt();
              const frame = () => {
                const now = performance.now();
                out.frame = Math.max(out.frame, now - last);
                last = now;
                if (out.shown < 0 && isShown()) out.shown = now - start;
                if (now - start > 10_000) return reject(new Error(`never shown: ${shown}`));
                if (out.shown < 0 || now - start < out.shown + 250) return requestAnimationFrame(frame);
                setTimeout(() => {
                  watch.disconnect();
                  out.busy = Math.max(0, ...long);
                  resolve(out);
                }, 60);
              };
              requestAnimationFrame(frame);
            });
          }),
        [act, shown],
      ),
    );
  }
  const best = (k: keyof Timing) => Math.round(Math.min(...all.map((t) => t[k])));
  const out = { shown: best('shown'), frame: best('frame'), busy: best('busy') };
  times.push(`${test.info().title}: ${out.shown} (frame ${out.frame}, busy ${out.busy})`);
  if (process.env.SHOW_TIMES) console.log(test.info().title, all.map((t) => `${t.shown.toFixed(0)}/${t.frame.toFixed(0)}/${t.busy.toFixed(0)}`).join('  '));
  return out;
}

function within(got: Timing, limits: Partial<Timing>): void {
  for (const [what, limit] of Object.entries({ busy: LONG_TASK, ...limits }) as Array<[keyof Timing, number]>) {
    expect.soft(got[what], `${what} (ms)`).toBeLessThanOrEqual(limit * SLACK);
  }
}

const LIBRARY_SHOWN = `!document.querySelector('[aria-label="Back to Library"]') && document.querySelector('article h2')`;
/** Every page on screen has its picture (kept, or drawn). */
const PAGES_SHOWN = `document.querySelector('[data-page]') && [...document.querySelectorAll('[data-page]')].every((p) =>
  [...p.querySelectorAll('canvas')].some((c) => c.width > 300) || p.querySelector('img')?.complete)`;
const press = (label: string) => `document.querySelector('[aria-label="${label}"]').click()`;
const key = (k: string) => `window.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }))`;
const closeWindows = (page: Page) =>
  page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close()));

test.describe('reading', () => {
  test.beforeEach(async ({ page }) => {
    await blockOutside(page);
    await importScores(page, { Nocturne: 16 });
    await openScore(page, 'Nocturne');
  });

  for (const count of [1, 2]) {
    test(`turning a page, ${count} on screen`, async ({ page }) => {
      await setLayout(page, count, count);
      await expectPages(page, count === 1 ? [1] : [1, 2]);
      // Once through, as someone reading would have before the pages come round again.
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(120);
      }
      const turned = `document.querySelector('[data-page]').dataset.page !== window.wasPage && ${PAGES_SHOWN}`;
      const before = () => page.evaluate(() => ((window as never as { wasPage?: string }).wasPage = document.querySelector<HTMLElement>('[data-page]')!.dataset.page));
      within(await timed(page, key('ArrowLeft'), turned, before), { shown: FRAME, frame: FRAME });
    });
  }

  test('opening a menu window over the music', async ({ page }) => {
    for (const label of ['Page Layout & Visual Flip Timeline', 'All Pages Overview', 'Score Details & Tags']) {
      within(await timed(page, press(label), `document.querySelector('dialog[open]')`, () => closeWindows(page), 3), { shown: 50 });
    }
  });

  test('opening recordings beside the music, and turning a page with one there', async ({ page }) => {
    await fakeYouTube(page);
    await addFirstRecording(page, 'https://youtu.be/dQw4w9WgXcQ');
    const shut = async () => {
      await recordings(page).getByRole('button', { name: 'Close Recordings' }).click();
      await expect(recordings(page)).toHaveCount(0);
    };
    // The player's place is there at once, and the pages beside it, whatever YouTube takes to answer.
    within(await timed(page, press('Recordings'), `document.querySelector('iframe') && ${PAGES_SHOWN}`, shut), { shown: 50 });
    // Put away and brought back, the pages are there with it.
    const back = () => page.getByRole('button', { name: 'Recordings', exact: true }).click();
    within(await timed(page, press('Minimize Recordings'), `!document.querySelector('iframe').offsetWidth && ${PAGES_SHOWN}`, async () => {
      if (!(await recordings(page).count())) await back();
      await expect(recordings(page)).toBeVisible();
    }), { shown: 50 });
    await back();
    // The small player gives the pages room at once, and what plays goes on.
    within(await timed(page, press('Smaller Player'), `document.querySelector('aside iframe').offsetWidth === 200 && ${PAGES_SHOWN}`, async () => {
      const large = recordings(page).getByRole('button', { name: 'Larger Player' });
      if (await large.count()) await large.click();
      await expect(recordings(page).getByRole('button', { name: 'Smaller Player' })).toBeVisible();
    }), { shown: 50 });
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(120);
    }
    const turned = `document.querySelector('[data-page]').dataset.page !== window.wasPage && ${PAGES_SHOWN}`;
    const before = () => page.evaluate(() => ((window as never as { wasPage?: string }).wasPage = document.querySelector<HTMLElement>('[data-page]')!.dataset.page));
    within(await timed(page, key('ArrowLeft'), turned, before), { shown: FRAME, frame: FRAME });
  });
});

test('zooming a page scanned at 600 dpi: sharp again in a blink, in and out', async ({ page }) => {
  // A picture put on a page in its own pixels, neither stretched nor shrunk, is a sharp one.
  await page.addInitScript(() => {
    const w = window as unknown as { sharp: number };
    w.sharp = 0;
    const draw = CanvasRenderingContext2D.prototype.drawImage as (...args: unknown[]) => void;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      const [picture, , , width] = args as [unknown, number, number, number?];
      if (picture instanceof ImageBitmap && this.canvas.closest('[data-page]') && this.getTransform().a === 1) {
        if (width === undefined || width === picture.width) w.sharp++;
      }
      return draw.apply(this, args);
    } as never;
  });
  await blockOutside(page);
  await importFileAndOpen(page, makeScanPdf(1, 5_100));
  await setLayout(page, 1);
  await expectPages(page, [1]);
  await page.waitForTimeout(1500);
  const sharp = `window.sharp > window.was`;
  const note = (k: string) => `window.was = window.sharp; ${key(k)}`;
  // Each step in is to a size not drawn before, and the steps out are from parts of the page.
  within(await timed(page, note('+'), sharp, undefined, 7), { shown: 70 });
  within(await timed(page, note('-'), sharp, undefined, 3), { shown: 70 });
});

test('at rest nothing runs: no frames, no requests, hardly a timer', async ({ page }) => {
  await blockOutside(page);
  // From before the app's first line, so that nothing it starts goes unseen.
  await page.addInitScript(() => {
    const w = window as unknown as { ran: { frames: number; timers: number } };
    w.ran = { frames: 0, timers: 0 };
    type Timer = (f: TimerHandler, ms?: number, ...args: unknown[]) => number;
    const counted = (f: TimerHandler) =>
      function (this: unknown, ...args: unknown[]) {
        w.ran.timers++;
        return typeof f === 'function' ? f.apply(this, args) : undefined;
      };
    const { requestAnimationFrame: frame, setTimeout: later, setInterval: every } = window as never as {
      requestAnimationFrame: typeof requestAnimationFrame;
      setTimeout: Timer;
      setInterval: Timer;
    };
    window.requestAnimationFrame = (f) => frame((t) => (w.ran.frames++, f(t)));
    window.setTimeout = ((f: TimerHandler, ms?: number, ...args: unknown[]) => later(counted(f), ms, ...args)) as never;
    window.setInterval = ((f: TimerHandler, ms?: number, ...args: unknown[]) => every(counted(f), ms, ...args)) as never;
  });
  await importScores(page, { Nocturne: 16 });
  await openScore(page, 'Nocturne');
  let requests = 0;
  page.on('request', () => requests++);
  // What follows an opening (keeping pages ready, saving them) comes to an end by itself.
  const inFourSeconds = async () => {
    requests = 0;
    await page.evaluate(() => ((window as never as { ran: object }).ran = { frames: 0, timers: 0 }));
    await page.waitForTimeout(4000);
    const ran = await page.evaluate(() => (window as unknown as { ran: Record<string, number> }).ran);
    return ran.frames + ran.timers + requests;
  };
  await expect.poll(inFourSeconds, { timeout: 40_000, intervals: [100] }).toBeLessThanOrEqual(2);
});

test.describe(`a library of ${SCORES} scores`, () => {
  test.beforeEach(async ({ page }) => bigLibrary(page, SCORES));

  test('opening a score opened before, and going back', async ({ page }) => {
    await openScore(page, 'Étude 1');
    await page.waitForTimeout(1800);
    const back = async () => {
      if (await page.getByRole('button', { name: 'Back to Library' }).count()) {
        await page.getByRole('button', { name: 'Back to Library' }).click();
        await expect(page.locator('[data-page]')).toHaveCount(0);
      }
    };
    const open = await timed(page, `[...document.querySelectorAll('article h2')].find((h) => h.textContent === 'Étude 1').closest('button').click()`, PAGES_SHOWN, back);
    within(open, { shown: 100 });
    const forward = async () => {
      if (!(await page.locator('[data-page]').count())) await openScore(page, 'Étude 1');
    };
    within(await timed(page, press('Back to Library'), LIBRARY_SHOWN, forward), { shown: 50 });
  });

  test('typing in search', async ({ page }) => {
    const type = (text: string) =>
      `const box = [...document.querySelectorAll('input[type=search]')].find((b) => b.checkVisibility());
       Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, '${text}');
       box.dispatchEvent(new Event('input', { bubbles: true }));`;
    const only = (word: string) =>
      `(() => { const t = [...document.querySelectorAll('article h2')].map((h) => h.textContent); return t.length > 0 && t.every((x) => x.includes('${word}')); })()`;
    const clear = () => page.evaluate((code) => new Function(code)(), type(''));
    within(await timed(page, type('waltz'), only('Waltz'), clear), { shown: 50 });
    within(await timed(page, type(''), `document.querySelector('article h2') && !${only('Waltz')}`, () => page.evaluate((code) => new Function(code)(), type('waltz'))), { shown: 50 });
  });

  test('opening the windows of the library', async ({ page }) => {
    for (const label of ['Backup, Transfer and Storage', 'Edit playlists and tags', 'Import', 'Browse & choose color theme']) {
      within(await timed(page, press(label), `document.querySelector('dialog[open]')`, () => closeWindows(page), 3), { shown: 50 });
    }
  });

  test('scrolling from top to bottom', async ({ page }) => {
    const scroll = await timed(
      page,
      `const box = document.querySelector('.library-scroll') ?? document.scrollingElement;
       window.atEnd = false;
       const step = () => { const was = box.scrollTop; box.scrollTop += 120; if (box.scrollTop > was) requestAnimationFrame(step); else window.atEnd = true; };
       step();`,
      'window.atEnd',
      () => page.evaluate(() => ((document.querySelector('.library-scroll') ?? document.scrollingElement)!.scrollTop = 0)),
      3,
    );
    within(scroll, { frame: 50 });
  });

  test('starting the app', async ({ page }) => {
    const starts: number[] = [];
    for (let i = 0; i < 3; i++) {
      await page.waitForTimeout(1800);
      await page.reload();
      starts.push(
        await page.evaluate(
          () =>
            new Promise<number>((resolve) => {
              const look = () => {
                const [paint] = performance.getEntriesByName('first-contentful-paint');
                const cards = document.querySelector('[data-start-score], article h2');
                if (paint && cards) resolve(paint.startTime);
                else requestAnimationFrame(look);
              };
              look();
            }),
        ),
      );
    }
    if (process.env.SHOW_TIMES) console.log('start', starts.map((s) => s.toFixed(0)).join(' '));
    times.push(`first paint: ${Math.min(...starts).toFixed(0)}`);
    // The library's picture is up before the app itself has loaded.
    expect(Math.min(...starts)).toBeLessThanOrEqual(150 * SLACK);
  });
});

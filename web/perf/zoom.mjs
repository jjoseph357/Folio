// Zooming in and moving about, at iPad size: how sharp the page gets, how soon, whether
// frames are held up, and how many pixels Folio holds for it.
//
//   node perf/zoom.mjs <file.pdf>
//
// The app must be a build whose server is https://folio-api.test (see perf/README.md).
// Settings: APP (http://localhost:4173/), THROTTLE (1), ZOOMS (3.5,8), PAGES (1,2).
import { chromium } from '@playwright/test';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node perf/zoom.mjs <file.pdf>');
  process.exit(2);
}
const APP = process.env.APP ?? 'http://localhost:4173/';
const THROTTLE = Number(process.env.THROTTLE ?? 1);
const ZOOMS = (process.env.ZOOMS ?? '3.5,8').split(',').map(Number);
const PAGES = (process.env.PAGES ?? '1,2').split(',').map(Number);

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({
  viewport: { width: 820, height: 1180 },
  deviceScaleFactor: 2,
  hasTouch: true,
  serviceWorkers: 'block',
});
await ctx.route('**/*', (r) =>
  ['localhost', '127.0.0.1'].includes(new URL(r.request().url()).hostname) ? r.continue() : r.abort(),
);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

await page.addInitScript(() => {
  const w = window;
  w.__frames = [];
  w.__long = [];
  new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push([e.startTime, e.duration]))).observe({ type: 'longtask' });
  let last = 0;
  const frame = (t) => {
    if (last) w.__frames.push([t, t - last]);
    last = t;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  /** The topmost page picture (not ink) under a point, and its pixels per screen pixel there. */
  w.__at = (x, y) => {
    let best = null;
    for (const c of document.querySelectorAll('[data-page] canvas')) {
      const box = c.closest('[data-page]');
      if (c !== box.querySelector('canvas') && !c.dataset.picture) continue;
      const r = c.getBoundingClientRect();
      if (c.width && r.left <= x && r.right >= x && r.top <= y && r.bottom >= y) best = { c, r };
    }
    return best && { c: best.c, r: best.r, sharp: best.c.width / (best.r.width * devicePixelRatio) };
  };
  /** A small patch of the picture, to tell when it last changed. */
  w.__patch = (x, y) => {
    const at = w.__at(x, y);
    if (!at) return '';
    const k = at.c.width / at.r.width;
    const d = at.c.getContext('2d').getImageData(Math.round((x - at.r.left) * k) - 60, Math.round((y - at.r.top) * k) - 60, 120, 120).data;
    let h = at.c.width;
    for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i]) | 0;
    return h;
  };
  /** Milliseconds until the picture at the middle stops changing (looked at for 1.5 s, or longer). */
  w.__settles = async (x, y, ms = 1500) => {
    const t0 = performance.now();
    let was = null;
    let at = 0;
    while (performance.now() - t0 < Math.max(ms, at + 900)) {
      await new Promise((r) => setTimeout(r, 15));
      const now = w.__patch(x, y);
      if (now !== was) at = performance.now() - t0;
      was = now;
    }
    return Math.round(at);
  };
});

const cdp = await ctx.newCDPSession(page);
const rows = [];
const mid = [410, 520];
try {
  await page.goto(APP);
  const input = page.locator('input[type=file][accept*=".foliolib"]').first();
  await input.waitFor({ state: 'attached' });
  if (!(await input.evaluate((e) => e.closest('dialog').open))) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
  await input.setInputFiles(file);
  await page.getByRole('button', { name: /^(Add to Library|Import \d+ Scores)$/ }).click();
  await page.locator('article[data-score-id]').first().waitFor();
  await page.waitForTimeout(4000);
  await page.locator('article[data-score-id] > button').first().click();
  await page.locator('[data-page]').first().waitFor();
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  const zoomNow = () => page.evaluate(() => parseInt(document.querySelector('[aria-label="Reset Zoom"]').textContent, 10) / 100);
  /** Turns the wheel, as a trackpad pinch does, until the zoom is there (or goes no further). */
  const zoomTo = async (to) => {
    await page.mouse.move(...mid);
    await page.keyboard.down('Control');
    for (let i = 0, now = 1, stuck = 0; i < 60 && now < to * 0.995 && stuck < 3; i++) {
      await page.mouse.wheel(0, -Math.min(45, Math.log(to / now) / 0.004));
      await page.waitForTimeout(24);
      const next = await zoomNow();
      stuck = next === now ? stuck + 1 : 0;
      now = next;
    }
    await page.keyboard.up('Control');
  };
  const during = async (fn) => {
    const t0 = await page.evaluate(() => performance.now());
    const out = await fn();
    const m = await page.evaluate((t0) => ({
      frame: Math.round(Math.max(0, ...window.__frames.filter(([t]) => t > t0 + 5).map(([, d]) => d))),
      long: window.__long.filter(([t]) => t > t0).map(([, d]) => Math.round(d)),
    }), t0);
    return { ...m, out };
  };
  for (const count of PAGES) {
    await page.getByRole('button', { name: 'Page Layout & Visual Flip Timeline' }).click();
    await page.locator('dialog[open]').getByRole('button', { name: String(count), exact: true }).click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1500);
    for (const zoom of ZOOMS) {
      const pan = async () => {
        await page.mouse.down();
        for (let i = 1; i <= 40; i++) {
          await page.mouse.move(mid[0] - i * 8, mid[1] - i * 8);
          await page.waitForTimeout(8);
        }
        await page.mouse.up();
      };
      // Once for the frames alone: reading a canvas back makes the browser move it off the
      // graphics chip, and everything painted on it after that is slower.
      const zoomed = await during(() => zoomTo(zoom));
      await page.waitForTimeout(800);
      const panned = await during(pan);
      await page.getByLabel('Reset Zoom').click();
      await page.waitForTimeout(500);
      // And once to see when the picture is finished.
      await zoomTo(zoom);
      const settle = await page.evaluate(([x, y]) => window.__settles(x, y), mid);
      await pan();
      const after = await page.evaluate(([x, y]) => window.__settles(x, y), mid);
      const end = await page.evaluate(([x, y]) => ({
        label: document.querySelector('[aria-label="Reset Zoom"]')?.textContent,
        sharp: +(window.__at(x, y)?.sharp ?? 0).toFixed(2),
        mp: +([...document.querySelectorAll('[data-page] canvas')].reduce((s, c) => s + c.width * c.height, 0) / 1e6).toFixed(1),
      }), mid);
      rows.push({
        pages: count,
        zoom: end.label,
        'canvas px per screen px': end.sharp,
        'canvas MP': end.mp,
        'zoom frame': zoomed.frame,
        'zoom long': zoomed.long.join(' ') || '-',
        'sharp ms': settle,
        'pan frame': panned.frame,
        'pan long': panned.long.join(' ') || '-',
        'sharp after pan ms': after,
      });
      await page.getByLabel('Reset Zoom').click();
      await page.waitForTimeout(500);
    }
  }
} finally {
  console.table(rows);
  if (errors.length) console.log(`ERRORS: ${[...new Set(errors)].slice(0, 3).join(' | ')}`);
  await browser.close();
}

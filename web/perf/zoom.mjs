// Pinching in and out, and moving about, at iPad size: how soon after the fingers lift every page
// on the screen is sharp, whether frames are held up, and how many pixels Folio holds for it.
//
//   node perf/zoom.mjs <file.pdf> [more.pdf ...]
//
// Settings: DIST (dist: the build to test, which this serves itself), THROTTLE (1), PAGES (1,2),
// ZOOMS (2,5,2.5,1.5,1: pinched to one after another), ROUNDS (3), START (1: the page).
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('Usage: node perf/zoom.mjs <file.pdf> [more.pdf ...]');
  process.exit(2);
}
const DIST = resolve(process.env.DIST ?? 'dist');
const THROTTLE = Number(process.env.THROTTLE ?? 1);
const PAGES = (process.env.PAGES ?? '1,2').split(',').map(Number);
const ZOOMS = (process.env.ZOOMS ?? '2,5,2.5,1.5,1').split(',').map(Number);
const ROUNDS = Number(process.env.ROUNDS ?? 3);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try {
    const file = join(DIST, path.endsWith('/') ? `${path}index.html` : path);
    if (!file.startsWith(DIST)) throw new Error('outside');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const APP = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];
const rows = [];
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function measure(file) {
  const ctx = await browser.newContext({
    viewport: { width: 820, height: 1180 },
    deviceScaleFactor: 2,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  await ctx.route('**/*', (r) =>
    ['localhost', '127.0.0.1'].includes(new URL(r.request().url()).hostname) && !r.request().url().includes(':8787')
      ? r.continue()
      : r.abort(),
  );
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window;
    w.__frames = [];
    w.__long = [];
    w.__sharp = []; // [time, page]: a picture put up pixel for pixel
    w.__asked = []; // draws the workers were asked for: [time, ms until drawn]
    new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push([e.startTime, e.duration]))).observe({ type: 'longtask' });
    let last = 0;
    const frame = (t) => {
      if (last) w.__frames.push([t, t - last]);
      last = t;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (src, ...a) {
      const on = this.canvas.isConnected && src instanceof ImageBitmap && this.canvas.closest('[data-page]');
      if (on) {
        const k = this.getTransform().a;
        const wide = a.length === 8 ? a[6] / a[2] : a.length === 4 ? a[2] / src.width : 1;
        if (Math.abs(wide * k - 1) < 0.002) w.__sharp.push([performance.now(), on.dataset.page]);
      }
      return drawImage.call(this, src, ...a);
    };
    const waiting = new WeakMap();
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (msg, ...rest) {
      if (msg?.t === 'draw') {
        if (!waiting.has(this)) {
          waiting.set(this, new Map());
          this.addEventListener('message', (e) => {
            const asked = waiting.get(this).get(e.data?.req);
            if (asked && e.data.t === 'drawn') asked[1] = performance.now() - asked[0];
          });
        }
        const asked = [performance.now(), -1, msg.size.kind];
        w.__asked.push(asked);
        waiting.get(this).set(msg.req, asked);
      }
      return post.call(this, msg, ...rest);
    };
    addEventListener('touchend', (e) => { if (!e.touches.length) w.__lifted = performance.now(); }, true);
  });

  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pts) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 6, radiusY: 6, force: 0.5 })) });
  const zoomNow = () => page.evaluate(() => parseInt(document.querySelector('[aria-label="Reset Zoom"]')?.textContent ?? '100', 10) / 100);

  /** Two fingers about the middle, until the pages are `to` large; then both lift. */
  const pinchTo = async (to) => {
    const now = await zoomNow();
    const times = to / now;
    const from = times > 1 ? 340 / Math.max(4, times) : 340;
    const at = (d) => [[410 - d, 560], [410 + d, 560]];
    await touch('touchStart', at(from));
    for (let i = 1; i <= 24; i++) {
      await touch('touchMove', at(from * times ** (i / 24)));
      await page.waitForTimeout(6);
    }
    // The pages follow the fingers a little late.
    for (let i = 0; i < 8; i++) await touch('touchMove', at(from * times + (i % 2)));
    await touch('touchEnd', []);
  };
  const pan = async () => {
    await touch('touchStart', [[600, 700]]);
    for (let i = 1; i <= 30; i++) {
      await touch('touchMove', [[600 - i * 12, 700 - i * 14]]);
      await page.waitForTimeout(6);
    }
    await touch('touchEnd', []);
  };
  const step = async (fn) => {
    const t0 = await page.evaluate(() => performance.now());
    await fn();
    await page.waitForTimeout(THROTTLE > 1 ? 1600 : 1000);
    return page.evaluate((t0) => {
      const lifted = window.__lifted;
      const after = (list) => list.filter(([t]) => t > t0);
      return {
        sharp: Math.max(0, Math.round(Math.max(0, ...after(window.__sharp).map(([t]) => t)) - lifted)),
        asked: after(window.__asked).map(([t, ms, kind]) => `${kind[0]}${Math.round(t - lifted)}+${Math.round(ms)}`),
        frame: Math.round(Math.max(0, ...window.__frames.filter(([t]) => t > t0 + 5).map(([, d]) => d))),
        long: after(window.__long).map(([, d]) => Math.round(d)),
        mp: +([...document.querySelectorAll('[data-page] canvas')].reduce((s, c) => s + c.width * c.height, 0) / 1e6).toFixed(1),
      };
    }, t0);
  };

  try {
    await page.goto(APP);
    const input = page.locator('input[type=file][accept*=".foliolib"]').first();
    await input.waitFor({ state: 'attached' });
    if (!(await input.evaluate((e) => e.closest('dialog').open))) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
    await input.setInputFiles(file);
    await page.getByRole('button', { name: /^(Add to Library|Import \d+ Scores)$/ }).click();
    await page.locator('article[data-score-id]').first().waitFor();
    await page.waitForTimeout(3000);
    await page.locator('article[data-score-id] > button').first().click();
    await page.locator('[data-page]').first().waitFor();
    for (let i = 1; i < Number(process.env.START ?? 1); i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(300);
    }
    for (const count of PAGES) {
      await page.getByRole('button', { name: 'Page Layout & Visual Flip Timeline' }).click();
      await page.locator('dialog[open]').getByRole('button', { name: String(count), exact: true }).click();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(2000);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
      const got = new Map();
      const keep = (name, r) => got.set(name, [...(got.get(name) ?? []), r]);
      for (let n = 0; n < ROUNDS; n++) {
        let was = 1;
        for (const [i, zoom] of ZOOMS.entries()) {
          // A little different every time, as by hand: no picture of that very size is kept.
          const to = zoom === 1 ? 0.9 : zoom * (1 + n * 0.035);
          const name = `${i + 1}. ${zoom > was ? 'in' : 'out'} to ${zoom * 100}%`;
          keep(name, await step(() => pinchTo(to)));
          if (zoom >= 4) keep(`${i + 1}b. moved`, await step(pan));
          was = zoom;
        }
      }
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      for (const [name, rs] of got) {
        rows.push({
          file: file.split(/[\\/]/).pop().slice(0, 18),
          pages: count,
          step: name,
          'sharp ms': median(rs.map((r) => r.sharp)),
          all: rs.map((r) => r.sharp).join(' '),
          'asked+drawn': rs.at(-1).asked.join(' '),
          frame: Math.max(...rs.map((r) => r.frame)),
          long: rs.flatMap((r) => r.long).join(' ') || '-',
          MP: Math.max(...rs.map((r) => r.mp)),
        });
      }
    }
  } finally {
    await ctx.close();
  }
}

try {
  for (const file of files) await measure(file);
} finally {
  console.table(rows);
  if (errors.length) console.log(`ERRORS: ${[...new Set(errors)].slice(0, 3).join(' | ')}`);
  await browser.close();
  server.close();
}

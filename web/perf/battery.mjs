// What Folio does by itself, minute by minute: timers, network requests, processor time,
// frames, and whether the sound, camera and microphone are off when they aren't needed.
//
//   node perf/battery.mjs <file.pdf> [more.pdf ...]
//
// The first file is read, so it needs 14 pages or more for the lines about turning pages.
//
// The app must be a build whose server is https://folio-api.test, which this script answers
// itself, so nothing leaves the machine (see perf/README.md). Settings: APP (the app to test,
// by default http://localhost:4173/), SECS (seconds measured for each line, 60), ONLY (part of
// a line's name: measures just those lines).
import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';

const files = process.argv.slice(2);
if (files.length === 0 || !files.every((f) => existsSync(f))) {
  console.error('Usage: node perf/battery.mjs <file.pdf> [more.pdf ...]');
  process.exit(2);
}
const APP = process.env.APP ?? 'http://localhost:4173/';
const SECS = Number(process.env.SECS ?? 60);
const ONLY = (process.env.ONLY ?? '').toLowerCase();

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
// A private window: its library lives in memory and goes with it.
const ctx = await browser.newContext({
  viewport: { width: 820, height: 1180 },
  deviceScaleFactor: 2,
  hasTouch: true,
  serviceWorkers: 'block',
  permissions: ['camera', 'microphone'],
});

let requests = 0;
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
await ctx.route('**/*', (r) => {
  const req = r.request();
  const u = new URL(req.url());
  if (['localhost', '127.0.0.1'].includes(u.hostname)) return r.continue();
  if (u.hostname !== 'folio-api.test') return r.abort();
  if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
  requests++;
  const json = (body) => r.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
  if (u.pathname === '/api/profile') {
    const b = JSON.parse(req.postData() ?? '{}');
    return json({ userId: b.userId, displayName: '', instrument: '', friendCode: 'TEST-0000', lastSeenAt: 0 });
  }
  if (u.pathname === '/api/friends') {
    if (u.searchParams.get('v')) return r.fulfill({ status: 204, headers: cors });
    return json({ friends: [], inbox: [], version: 'v1' });
  }
  if (u.pathname.startsWith('/api/drop/')) return json({ drops: [] });
  return json({});
});

await ctx.addInitScript(() => {
  const w = window;
  w.__timers = 0;
  const { setTimeout: st, setInterval: si } = w;
  w.setTimeout = (fn, ms, ...a) => st(typeof fn === 'function' ? (...x) => (w.__timers++, fn(...x)) : fn, ms, ...a);
  w.setInterval = (fn, ms, ...a) => si((...x) => (w.__timers++, fn(...x)), ms, ...a);
  w.__audio = [];
  const Real = w.AudioContext;
  w.AudioContext = class extends Real {
    constructor(...a) {
      super(...a);
      w.__audio.push(this);
    }
  };
  w.__tracks = [];
  const md = navigator.mediaDevices;
  if (md) {
    const gum = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => {
      const s = await gum(c);
      w.__tracks.push(...s.getTracks());
      return s;
    };
  }
  // A page can't really be hidden in a headless Chrome, so the page is told that it is.
  w.__hide = (hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  };
});

const page = await ctx.newPage();
page.setDefaultTimeout(10_000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send('Performance.enable');
const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

// Processor time of the whole browser: the page, its workers, drawing, sound and camera.
const whole = await browser.newBrowserCDPSession();
const cpuSeconds = async () =>
  (await whole.send('SystemInfo.getProcessInfo')).processInfo.reduce((sum, p) => sum + p.cpuTime, 0);

const rows = [];
/** Leaves the app alone for a while and says what it did, per minute. */
async function measure(name, secs = SECS) {
  if (ONLY && !name.toLowerCase().includes(ONLY)) return;
  await page.waitForTimeout(500);
  const cpu0 = await cpuSeconds();
  const a = await metrics();
  const t0 = await page.evaluate(() => window.__timers);
  const r0 = requests;
  await page.waitForTimeout(secs * 1000);
  const b = await metrics();
  const cpu1 = await cpuSeconds();
  const t1 = await page.evaluate(() => window.__timers);
  const on = await page.evaluate(() => ({
    audio: window.__audio.filter((c) => c.state === 'running').length,
    media: window.__tracks.filter((t) => t.readyState === 'live').map((t) => t.kind),
  }));
  const perMin = (n) => (n * 60) / secs;
  rows.push({
    what: name,
    'requests/min': +perMin(requests - r0).toFixed(1),
    'timers/min': Math.round(perMin(t1 - t0)),
    'main thread ms/min': Math.round(perMin((b.TaskDuration - a.TaskDuration) * 1000)),
    'whole browser ms/min': Math.round(perMin((cpu1 - cpu0) * 1000)),
    'style+layout/min': Math.round(perMin(b.RecalcStyleCount - a.RecalcStyleCount + b.LayoutCount - a.LayoutCount)),
    'still on': [on.audio ? 'sound' : '', ...on.media].filter(Boolean).join(', ') || '-',
  });
  console.error(`${name}: done`);
}
/** Does something and says what it cost: the whole browser's processor time, each time it is done. */
async function cost(name, times, each, settle = 3000) {
  if (ONLY && !name.toLowerCase().includes(ONLY)) return;
  await page.waitForTimeout(1500);
  const a = await metrics();
  const cpu0 = await cpuSeconds();
  for (let i = 0; i < times; i++) await each(i);
  await page.waitForTimeout(settle);
  const b = await metrics();
  const cpu1 = await cpuSeconds();
  uses.push({
    what: name,
    times,
    'main thread ms each': Math.round(((b.TaskDuration - a.TaskDuration) * 1000) / times),
    'whole browser ms each': Math.round(((cpu1 - cpu0) * 1000) / times),
  });
  console.error(`${name}: done`);
}
const uses = [];
const want = (...names) => !ONLY || names.some((n) => n.includes(ONLY));

try {
  await page.goto(APP);
  const input = page.locator('input[type=file][accept*=".foliolib"]').first();
  await input.waitFor({ state: 'attached' });
  if (!(await input.evaluate((e) => e.closest('dialog').open))) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
  await input.setInputFiles(files);
  await page.getByRole('button', { name: /^(Add to Library|Import \d+ Scores)$/ }).click();
  await page.waitForFunction((n) => document.querySelectorAll('article[data-score-id]').length >= n, files.length, { timeout: 120_000 });
  // The Import window closes by itself; the first pages of every score are saved meanwhile.
  await page.waitForTimeout(8000 + 4000 * files.length);
  // Folio tidies titles up, so a score is found by the first long word of its file's name.
  const title = (files[0].split(/[\\/]/).pop().match(/[A-Za-z]{6,}/) ?? [''])[0];

  await measure('library, on screen');
  if (want('library, hidden')) {
    await page.evaluate(() => window.__hide(true));
    await measure('library, hidden', Math.max(SECS, 60));
    await page.evaluate(() => window.__hide(false));
  }

  const openScore = async (i) => {
    await page.locator('article[data-score-id]').nth(i).locator('> button').first().click();
    await page.locator('[data-page]').first().waitFor();
  };
  const back = () => page.getByLabel('Back to Library').click();
  await cost('everyday: look at a score for 4 s and go back', files.length, async (i) => {
    await openScore(i);
    await page.waitForTimeout(4000);
    await back();
    await page.waitForTimeout(500);
  });
  await cost('everyday: scroll the library', 10, async (i) => {
    await page.mouse.move(400, 700);
    for (let k = 0; k < 20; k++) {
      await page.mouse.wheel(0, i % 2 ? -60 : 60);
      await page.waitForTimeout(16);
    }
  });

  const first = page.locator('article[data-score-id]', { hasText: title }).first();
  await first.locator('> button').first().click();
  await page.locator('[data-page]').first().waitFor();
  await page.waitForTimeout(6000);
  await cost('everyday: turn a page, 2.5 s apart', 12, async () => {
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(2500);
  });
  // Longer than the drawing workers wait with nothing to do.
  await cost('slow pages: turn a page after 65 s', 2, async () => {
    await page.waitForTimeout(65_000);
    await page.keyboard.press('ArrowRight');
  });
  await cost('everyday: leaf through, 0.25 s apart', 11, async () => {
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(250);
  });
  await measure('reading, nothing touched');

  if (want('metronome on', 'metronome stopped', 'polyrhythm on')) {
    await page.getByLabel('Metronome & Practice Progress').click();
    const panel = page.locator('aside');
    const tab = (name) => panel.getByRole('button', { name }).first().click();
    await tab(/polyrhythm/i);
    await panel.getByRole('button', { name: /^Start \d/ }).click();
    await measure('polyrhythm on', SECS / 2);
    await panel.getByRole('button', { name: /^Stop/ }).first().click();
    await tab(/^Beat$/);
    await panel.getByRole('button', { name: /^Start/ }).first().click();
    await measure('metronome on', SECS / 2);
    await panel.getByRole('button', { name: /^Stop/ }).first().click();
    await page.waitForTimeout(2000);
    await measure('metronome stopped', SECS / 4);
    await page.getByLabel('Metronome & Practice Progress').click();
  }

  if (want('auto-scroll on')) {
    await page.getByLabel('Auto-Scroll', { exact: true }).click();
    await page.getByLabel('Start auto-scroll').click();
    await measure('auto-scroll on', 15);
    await page.getByLabel('Close auto-scroll').click();
  }

  for (const [kind, nth] of [['camera', 0], ['microphone', 1]]) {
    if (!want(`${kind} turning pages`, `${kind}, app hidden`)) continue;
    await page.getByLabel('Hands-Free Turning').click();
    const dialog = page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Enable', exact: true }).nth(nth).click();
    await dialog.getByRole('button', { name: kind === 'camera' ? 'Active' : 'Listening', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await measure(`${kind} turning pages`, SECS / 2);
    await page.evaluate(() => window.__hide(true));
    await page.waitForTimeout(500);
    await measure(`${kind}, app hidden`, SECS / 4);
    await page.evaluate(() => window.__hide(false));
    await page.waitForTimeout(1500);
    await page.getByLabel('Hands-Free Turning').click();
    await dialog.getByRole('button', { name: kind === 'camera' ? 'Active' : 'Listening', exact: true }).click();
    await page.keyboard.press('Escape');
  }
} finally {
  if (rows.length) console.table(rows);
  if (uses.length) console.table(uses);
  if (errors.length) console.log(`ERRORS: ${[...new Set(errors)].slice(0, 3).join(' | ')}`);
  await browser.close();
}

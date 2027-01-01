// Folio with libraries of every size and scores of every kind: importing, starting, searching,
// scrolling, sorting, opening, turning pages, going back, memory, and work done while idle.
//
//   node perf/stress.mjs library <file.foliolib>...     each in a new, empty profile
//   node perf/stress.mjs files <pdf or image>...        each imported, opened and leafed through
//
// Make the files with perf/make-library.py. Settings: APP (the app to test, by default
// http://localhost:4173/), THROTTLE (CPU slowdown), IDLE (seconds of idling measured, 10),
// SHOTS (a folder for a screenshot of each score's first page). See perf/README.md.
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const [mode, ...files] = process.argv.slice(2);
if (!['library', 'files'].includes(mode) || !files.length || !files.every((f) => existsSync(f))) {
  console.error('Usage: node perf/stress.mjs library|files <file>...');
  process.exit(2);
}
const APP = process.env.APP ?? 'http://localhost:4173/';
const THROTTLE = Number(process.env.THROTTLE ?? 1);
const IDLE = Number(process.env.IDLE ?? 10);
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const FILE_INPUT = 'input[type=file][accept*=".foliolib"]';

async function withApp(run) {
  const profile = mkdtempSync(join(tmpdir(), 'folio-bench-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chrome',
    headless: true,
    viewport: { width: 820, height: 1180 },
    deviceScaleFactor: 2,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    // Nothing leaves this machine: no Folio server, no IMSLP.
    await ctx.route('**/*', (r) => {
      const u = new URL(r.request().url());
      return ['localhost', '127.0.0.1'].includes(u.hostname) && !u.pathname.includes('/api/') ? r.continue() : r.abort();
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('crash', () => errors.push('THE PAGE CRASHED'));
    await page.addInitScript(() => {
      window.__long = [];
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) window.__long.push(Math.round(e.duration));
      }).observe({ type: 'longtask', buffered: true });
      window.__draws = [];
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (src, ...rest) {
        const host = this.canvas?.closest?.('[data-page]');
        if (host && this.canvas.matches('[data-page] > div:first-child > canvas:first-child'))
          window.__draws.push({ page: host.dataset.page, t: performance.now(), src: src.width, dst: this.canvas.width, h: this.canvas.height });
        return draw.call(this, src, ...rest);
      };
      /** Runs `act`, then says when `done` first holds, the longest frame and the long tasks. */
      window.__measure = (act, done, limit = 15000) =>
        new Promise((resolve) => {
          window.__long = [];
          const t0 = performance.now();
          let last = t0;
          let longest = 0;
          act();
          const tick = () => {
            const now = performance.now();
            longest = Math.max(longest, now - last);
            last = now;
            const ok = done(t0);
            if (ok || now - t0 > limit)
              return setTimeout(() => resolve({ ms: ok ? Math.round(now - t0) : -1, frame: Math.round(longest), long: Math.max(0, ...window.__long) }), 60);
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      window.__sharp = (t0) => {
        const pages = [...document.querySelectorAll('[data-page]')];
        return pages.length > 0 && pages.every((p) => window.__draws.some((d) => d.t >= t0 && d.page === p.dataset.page && d.src >= d.dst * 0.9));
      };
    });
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Performance.enable');
    const cpu = async (rate) => cdp.send('Emulation.setCPUThrottlingRate', { rate });
    const metric = async (name) => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === name)?.value ?? 0;
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      return Math.round((await metric('JSHeapUsedSize')) / 1e6);
    };
    await page.goto(APP);
    await page.locator(FILE_INPUT).first().waitFor({ state: 'attached' });
    await run({ page, cpu, metric, heap, errors, cdp });
    if (errors.length) console.log(`  ERRORS: ${[...new Set(errors)].slice(0, 3).join(' | ')}`);
  } finally {
    await Promise.race([ctx.close(), new Promise((r) => setTimeout(r, 15000))]);
    for (let i = 0; i < 40 && existsSync(profile); i++) {
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
}

/** Picks the file in the Import window and adds it. Null, or what the window says went wrong. */
async function importFile(page, file) {
  if (!(await page.evaluate((sel) => document.querySelector(sel).closest('dialog').open, FILE_INPUT)))
    await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
  await page.locator(FILE_INPUT).first().setInputFiles(file);
  await page.evaluate(() => (window.__long = []));
  const started = Date.now();
  await page.evaluate((sel) => document.querySelector(sel).closest('dialog').querySelector('button[type=submit]').click(), FILE_INPUT);
  const end = await page.waitForFunction(
    (sel) => {
      const d = document.querySelector(sel).closest('dialog');
      if (!d.open) return 'ok';
      const busy = d.querySelector('button[type=submit]').disabled;
      const text = [...d.querySelectorAll('p, div')].map((e) => e.textContent).find((t) => /^Imported \d+, failed/.test(t ?? ''));
      return !busy && text ? text : null;
    },
    FILE_INPUT,
    { timeout: 900_000, polling: 100 },
  );
  const said = await end.jsonValue();
  return { ms: Date.now() - started, long: await page.evaluate(() => Math.max(0, ...window.__long)), error: said === 'ok' ? null : said };
}

const show = (r) => `${r.ms} ms${r.frame > 33 ? ` (frame ${r.frame})` : ''}${r.long ? ` [task ${r.long}]` : ''}`;
const closeWindows = (page) => page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));

async function openAndLeaf(page, id, turns = 5) {
  // A wheel turn first: until someone scrolls, the library holds the spot you came back to.
  await page.evaluate((id) => {
    window.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    document.querySelector(`article[data-score-id="${id}"]`).scrollIntoView({ block: 'center' });
  }, id);
  await page.waitForFunction((id) => document.querySelector(`article[data-score-id="${id}"] > button`), id);
  await page.waitForTimeout(500);
  const open = await page.evaluate(
    (id) => window.__measure(() => document.querySelector(`article[data-score-id="${id}"] > button`).click(), (t0) => window.__sharp(t0)),
    id,
  );
  await page.waitForTimeout(800);
  const at = await page.evaluate(() => {
    const p = document.querySelector('[data-page]');
    if (!p) return null;
    const r = p.getBoundingClientRect();
    const d = window.__draws.filter((x) => x.page === p.dataset.page).at(-1);
    return { css: `${Math.round(r.width)}x${Math.round(r.height)}`, px: d ? `${d.dst}x${d.h}` : 'none', perCss: d ? +(d.dst / r.width).toFixed(2) : 0 };
  });
  const flips = [];
  for (let i = 0; i < turns; i++) {
    const f = await page.evaluate(() => {
      const next = document.querySelector('[aria-label="Next spread"]');
      if (!next || next.disabled) return null;
      const before = [...document.querySelectorAll('[data-page]')].map((p) => p.dataset.page).join();
      return window.__measure(
        () => next.click(),
        () => {
          const pages = [...document.querySelectorAll('[data-page]')];
          return pages.map((p) => p.dataset.page).join() !== before && pages.every((p) => window.__draws.some((d) => d.page === p.dataset.page && d.src >= d.dst * 0.9));
        },
      );
    });
    if (!f) break;
    flips.push(f);
    await page.waitForTimeout(700);
  }
  return { open, at, flips };
}

const goBack = (page) =>
  page.evaluate(() =>
    window.__measure(
      () => document.querySelector('[aria-label="Back to Library"]').click(),
      () => !document.querySelector('[aria-label="Back to Library"]') && document.querySelector('article[data-score-id]')?.getBoundingClientRect().height > 0,
    ),
  );

async function library(file) {
  await withApp(async ({ page, cpu, metric, heap }) => {
    console.log(`\n${basename(file)}`);
    const imported = await importFile(page, file);
    console.log(`  import             ${(imported.ms / 1000).toFixed(1)} s, longest task ${imported.long} ms ${imported.error ?? ''}`);
    await closeWindows(page);
    await page.waitForTimeout(6000);
    await cpu(THROTTLE);
    await page.reload();
    const start = await page.evaluate(() => window.__measure(() => {}, () => document.querySelector('article[data-score-id] img')?.complete));
    const live = await page.evaluate(() => Math.round(performance.now()));
    await page.waitForTimeout(4000);
    const paint = await page.evaluate(() => Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? -1));
    console.log(`  start              first paint ${paint} ms, live covers by about ${live} ms, longest task ${Math.max(start.long, await page.evaluate(() => Math.max(0, ...window.__long)))} ms`);
    const cards = await page.evaluate(() => document.querySelectorAll('article[data-score-id]').length);
    console.log(`  cards ${cards}, elements ${await page.evaluate(() => document.querySelectorAll('*').length)}, memory ${await heap()} MB`);
    if (cards === 0) return;

    // Typing: the results after each letter.
    if (cards > 5) {
      const type = (text) =>
        page.evaluate((text) => {
          const box = document.querySelector('input[type=search][placeholder*="( / )"]');
          const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          const signature = () => document.querySelector('.folio-library main')?.textContent.length;
          const was = signature();
          return window.__measure(() => { set.call(box, text); box.dispatchEvent(new Event('input', { bubbles: true })); }, () => signature() !== was, 1500);
        }, text);
      const typed = [];
      for (const t of ['s', 'so', 'son', 'sona', '']) {
        typed.push(await type(t));
        await page.waitForTimeout(350);
      }
      console.log(`  search s,so,son,sona,clear: ${typed.map(show).join(' | ')}`);
      const sort = async (value) => {
        const r = await page.evaluate((value) => {
          const sel = [...document.querySelectorAll('.folio-library select')].find((s) => [...s.options].some((o) => o.value === 'title'));
          const first = () => document.querySelector('main article[data-score-id]')?.dataset.scoreId;
          return window.__measure(() => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, value); sel.dispatchEvent(new Event('change', { bubbles: true })); }, () => first() && sel.value === value, 3000);
        }, value);
        await page.waitForTimeout(1200);
        return r;
      };
      console.log(`  sort title, composer, last opened: ${show(await sort('title'))} | ${show(await sort('composer'))} | ${show(await sort('lastOpened'))}`);
      // A long, fast scroll to the end and back.
      const scroll = await page.evaluate(async () => {
        window.__long = [];
        const box = document.querySelector('#root .library-scroll');
        const end = box.scrollHeight - box.clientHeight;
        const frames = [];
        let blank = 0;
        for (const dir of [1, -1]) {
          const steps = 90;
          for (let i = 0; i <= steps; i++) {
            const t = performance.now();
            box.scrollTop = dir === 1 ? (end * i) / steps : end * (1 - i / steps);
            await new Promise((r) => requestAnimationFrame(r));
            frames.push(performance.now() - t);
            const seen = document.elementsFromPoint(innerWidth / 2, innerHeight / 2).find((e) => e.matches?.('article[data-score-id]'));
            if (seen && !seen.querySelector('h2')) blank++;
          }
        }
        frames.sort((a, b) => b - a);
        return { worst: Math.round(frames[0]), p95: Math.round(frames[Math.floor(frames.length * 0.05)]), blank, long: Math.max(0, ...window.__long) };
      });
      console.log(`  scroll end to end  worst frame ${scroll.worst} ms, 95% under ${scroll.p95} ms, cards not built when seen ${scroll.blank}, longest task ${scroll.long} ms`);
      await page.waitForTimeout(1500);
    }

    const ids = await page.evaluate(() => {
      const all = [...document.querySelectorAll('article[data-score-id]')].map((a) => a.dataset.scoreId);
      return [...new Set([0, 0.3, 0.6, 0.95].map((f) => all[Math.floor(all.length * f)]))];
    });
    for (const id of ids) {
      const r = await openAndLeaf(page, id, 3);
      const back = await goBack(page);
      console.log(`  open ${show(r.open)}, turns ${r.flips.map(show).join(' | ') || 'none'}, back ${show(back)}`);
      await page.waitForTimeout(1500);
    }
    await page.evaluate(() => document.querySelector('#root .library-scroll').scrollTo(0, 0));

    // Preparing the opening pages, then nothing left to do.
    const saved = () =>
      page.evaluate(
        () =>
          new Promise((done) => {
            const q = indexedDB.open('folio-page-cache-v1');
            q.onsuccess = () => {
              const c = q.result.transaction('pageCache').objectStore('pageCache').count();
              c.onsuccess = () => (q.result.close(), done(c.result));
            };
          }),
      );
    await cpu(1);
    const from = Date.now();
    let n = await saved();
    let still = 0;
    while (still < 6 && Date.now() - from < Number(process.env.PREPARE ?? 400) * 1000) {
      await page.waitForTimeout(3000);
      const now = await saved();
      still = now === n ? still + 1 : 0;
      n = now;
    }
    console.log(`  prepared           ${n} pages saved, still after ${Math.round((Date.now() - from) / 1000 - 18)} s`);
    await page.waitForTimeout(65_000 - 18_000);
    const busy = await metric('TaskDuration');
    const scripts = await metric('ScriptDuration');
    await page.waitForTimeout(IDLE * 1000);
    console.log(`  idle for ${IDLE} s      ${(((await metric('TaskDuration')) - busy) * 1000).toFixed(0)} ms of work (${(((await metric('ScriptDuration')) - scripts) * 1000).toFixed(0)} ms script), workers ${page.workers().length}, memory ${await heap()} MB`);
  });
}

async function scores() {
  for (const file of files) {
    await withApp(async ({ page, cpu, heap }) => {
      const name = basename(file);
      const imported = await importFile(page, file);
      const said = imported.error;
      await closeWindows(page);
      const got = await page.locator('article[data-score-id]').count();
      console.log(`\n${name}\n  import ${(imported.ms / 1000).toFixed(1)} s, longest task ${imported.long} ms${said ? `\n  says: ${said}` : ''}`);
      if (!got) return console.log(said ? '  refused' : '  NOTHING IMPORTED AND NOTHING SAID');
      await page.waitForTimeout(3500);
      await cpu(THROTTLE);
      const id = await page.locator('article[data-score-id]').first().getAttribute('data-score-id');
      const r = await openAndLeaf(page, id);
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
      console.log(`  open ${show(r.open)}, page ${r.at?.css} drawn ${r.at?.px} (${r.at?.perCss} px per point)`);
      if (r.flips.length) console.log(`  turns ${r.flips.map(show).join(' | ')}`);
      // To the last page, as with the page overview or a jump.
      const last = await page.evaluate(() => window.__measure(() => { document.activeElement?.blur(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', bubbles: true })); }, (t0) => window.__sharp(t0), 4000));
      if (last.ms >= 0) console.log(`  last page ${show(last)}`);
      const back = await goBack(page);
      const kept = await page.evaluate(
        () =>
          new Promise((done) => {
            const q = indexedDB.open('folio-sheet-music-v1');
            q.onsuccess = () => {
              const c = q.result.transaction('pdfs').objectStore('pdfs').getAll();
              c.onsuccess = () => (q.result.close(), done(c.result.reduce((n, x) => n + (x.byteLength ?? x.bytes?.byteLength ?? x.size ?? x.data?.byteLength ?? 0), 0)));
              c.onerror = () => done(-1);
            };
          }).catch(() => -1),
      );
      console.log(`  back ${show(back)}, memory ${await heap()} MB, kept as ${(kept / 1e6).toFixed(1)} MB`);
    });
  }
}

if (mode === 'files') await scores();
else for (const f of files) await library(f);

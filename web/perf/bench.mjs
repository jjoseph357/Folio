// Folio speed benchmark: opening scores, turning pages and going back, in a real library.
//
//   npx vite build
//   npx vite preview --port 4173 --strictPort      (in another terminal)
//   node perf/bench.mjs <library.foliolib>      (or: node perf/bench.mjs <score.pdf> <score.pdf> ...)
//
// The library is a Folio backup file (Library > Backup), or PDFs to import as scores. It is
// imported into a new, empty Chrome profile in the system temp folder, and that profile is
// deleted at the end, so your own browser and its data are never touched. See perf/README.md for what the numbers mean.
//
// Settings (environment variables):
//   APP=http://localhost:4173/  the app to test
//   THROTTLE=4                  slow the CPU down this many times (a slow iPad: 4)
//   COUNT=8                     how many scores to open
//   WAIT=0                      seconds on the library first, while Folio saves opening pages
//   UNSAVED=1                   start with no opening pages saved, as after a sync or a restore
//   WARMUP=0                    skip the first, separately counted open (one-time costs)
//   REOPEN=1                    also open each score again (saved pages), then after a reload
//   SEARCH=1                    open each score from a search instead: scores from further down
//                               the library, found by typing part of the title, then tapped
//   PAUSE=800                   with SEARCH: milliseconds between the last letter and the tap
//   START=5                     only measure starting the app, this many times
//   PAGES=2                     show this many pages at once in every score (default: 1)
//   LANDSCAPE=1                 the iPad on its side (1180 x 820)
//   TRACE=open:2 | back:2       save a DevTools trace of opening / going back from score #2
//   CHROME=<path>               Chrome or Chromium to use
//   PORT=9381                   the DevTools port for that Chrome
import { spawn, execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// A library backup, or PDFs (imported as scores).
const files = process.argv.slice(2);
if (!files.length || !files.every((f) => existsSync(f))) {
  console.error('Usage: node perf/bench.mjs <library.foliolib> | <score.pdf>...');
  process.exit(2);
}
const APP = process.env.APP ?? 'http://localhost:4173/';
const PORT = Number(process.env.PORT ?? 9381);
const COUNT = Number(process.env.COUNT ?? 8);
const THROTTLE = Number(process.env.THROTTLE ?? 1);
const PAGES = Number(process.env.PAGES ?? 1);
const [WIDTH, HEIGHT] = process.env.LANDSCAPE ? [1180, 820] : [820, 1180];
const [traceWhat, traceAt] = (process.env.TRACE ?? '').split(':');
const CHROME =
  process.env.CHROME ??
  [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((p) => existsSync(p));
if (!CHROME) {
  console.error('Chrome not found: set CHROME to its path.');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Profiles an earlier run couldn't delete in time (Chrome's GPU process can hold them a while).
for (const old of readdirSync(tmpdir()).filter((n) => n.startsWith('folio-bench-'))) {
  try {
    rmSync(join(tmpdir(), old), { recursive: true, force: true });
  } catch {}
}
const PROFILE = mkdtempSync(join(tmpdir(), 'folio-bench-'));
const chrome = spawn(
  CHROME,
  ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--no-first-run', `--window-size=${WIDTH},${HEIGHT}`, 'about:blank'],
  { stdio: 'ignore' },
);
const out = [];
const log = (line) => {
  out.push(line);
  console.log(line);
};
let ws;
let send = null;
const exited = new Promise((r) => chrome.once('exit', r));

try {
  let list;
  for (let i = 0; i < 50 && !list; i++) {
    try {
      list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    } catch {
      await sleep(200);
    }
  }
  if (!list) throw new Error(`Chrome didn't open its DevTools port ${PORT}`);
  ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  const handlers = new Set();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method) for (const h of handlers) h(m);
  });
  send = (method, params = {}) =>
    new Promise((res) => {
      const i = ++id;
      pending.set(i, res);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: `(async () => (${expr}))()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  const waitFor = async (expr, ms = 15000) => {
    const t = Date.now();
    while (Date.now() - t < ms) {
      if (await ev(expr).catch(() => false)) return true;
      await sleep(100);
    }
    return false;
  };
  const idbCount = (dbName, store) =>
    ev(`(async () => { const db = await new Promise((r) => { const q = indexedDB.open('${dbName}'); q.onsuccess = () => r(q.result); });
      if (!db.objectStoreNames.contains('${store}')) { db.close(); return 0; }
      const n = await new Promise((r) => { const q = db.transaction('${store}').objectStore('${store}').count(); q.onsuccess = () => r(q.result); });
      db.close(); return n; })()`);
  const trace = async (name, run) => {
    const events = [];
    let finished;
    const done = new Promise((r) => (finished = r));
    const h = (m) => {
      if (m.method === 'Tracing.dataCollected') events.push(...m.params.value);
      if (m.method === 'Tracing.tracingComplete') finished();
    };
    handlers.add(h);
    await send('Tracing.start', {
      categories: 'devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.frame,v8.execute,toplevel,blink,gpu,disabled-by-default-v8.cpu_profiler',
      transferMode: 'ReportEvents',
    });
    await sleep(100);
    const result = await run();
    await send('Tracing.end');
    await done;
    handlers.delete(h);
    const file = resolve(tmpdir(), `folio-trace-${name}-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify({ traceEvents: events }));
    log(`         trace saved (open it in Chrome DevTools > Performance): ${file}`);
    return result;
  };

  // A page that can't reach the internet: no API, no IMSLP, no service worker.
  await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Network.setBlockedURLs', { urls: ['*workers.dev*', '*imslp.org*', '*127.0.0.1:8787*', '*dropboxapi.com*', '*googleapis.com*'] });
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Page.enable');
  await send('Runtime.enable');
  // Every picture drawn onto a page canvas: when, and how many source pixels for how many canvas
  // pixels, so a page counts as sharp only once it is drawn at full size.
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => { window.__draws = []; const d = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (src, ...rest) { const c = this.canvas; const host = c && c.closest && c.closest('[data-page]');
        if (host && c.matches('[data-page] > div:first-child > canvas:first-child')) window.__draws.push({ page: host.dataset.page, t: performance.now(), src: src.width, dst: c.width, c });
        return d.call(this, src, ...rest); }; })();`,
  });
  const pageErrors = [];
  handlers.add((m) => {
    if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
  });

  // Import the library.
  await send('Page.navigate', { url: APP });
  const fileInput = 'input[type=file][accept*=".foliolib"]';
  if (!(await waitFor(`!!document.querySelector('${fileInput}')`, 20000))) {
    const seen = await ev(`location.href + ' (' + document.readyState + ', ' + document.querySelectorAll('input[type=file]').length + ' file inputs)'`).catch((e) => e.message);
    throw new Error(`Folio didn't load at ${APP}: ${seen} ${pageErrors.join(' | ')}`);
  }
  const doc = await send('DOM.getDocument');
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: fileInput });
  await send('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: files.map((f) => resolve(f)) });
  await sleep(800);
  await ev(`document.querySelector('${fileInput}').closest('dialog').querySelector('button[type=submit]').click()`);
  if (!(await waitFor(`!!document.querySelector('[data-score-id]')`, 300000))) throw new Error('import failed ' + pageErrors.join(' | '));
  let scores = -1;
  for (let t = 0, same = 0; t < 400 && same < 5; t++) {
    const n = await idbCount('folio-sheet-music-v1', 'scores');
    same = n === scores ? same + 1 : 0;
    scores = n;
    await sleep(1000);
  }
  await ev(`(document.querySelectorAll('dialog[open]').forEach((d) => d.close()), localStorage.setItem('folio-library-sort-v1', 'title'), 1)`);
  if (PAGES !== 1)
    await ev(`new Promise((done) => { const q = indexedDB.open('folio-sheet-music-v1'); q.onsuccess = () => {
      const tx = q.result.transaction('scores', 'readwrite'); const all = tx.objectStore('scores').openCursor();
      all.onsuccess = () => { const c = all.result; if (!c) return; c.update({ ...c.value, layout: { ...c.value.layout, pagesPerView: ${PAGES}, flipStep: ${PAGES} } }); c.continue(); };
      tx.oncomplete = () => (q.result.close(), done(1)); }; })`);
  // As if every score came by sync or a backup: no opening pages saved yet.
  // Pages saved for one page at a time would be the wrong size with more: start those afresh too.
  if (process.env.UNSAVED || PAGES !== 1)
    await ev(`new Promise((done) => { const q = indexedDB.open('folio-page-cache-v1'); q.onsuccess = () => {
      const tx = q.result.transaction('pageCache', 'readwrite'); tx.objectStore('pageCache').clear(); tx.oncomplete = () => (q.result.close(), done(1)); }; })`);
  await send('Page.reload');
  await waitFor(`document.querySelectorAll('article[data-score-id]').length > 0`, 30000);
  await sleep(4000);
  // Folio saves each score's opening pages in the background; WAIT gives it time to, so opens
  // measure a library in everyday use rather than one just imported.
  await sleep(Number(process.env.WAIT ?? 0) * 1000);
  if (THROTTLE !== 1) await send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  log(`${scores} scores, ${await idbCount('folio-page-cache-v1', 'pageCache')} saved pages, CPU slowed ${THROTTLE}x, ${PAGES} page(s) at once, ${WIDTH} x ${HEIGHT}`);

  // Starting the app: from asking for the page to something drawn, the first cards, and every
  // cover on screen.
  if (process.env.START) {
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => { const s = (window.__start = { look: -1, cards: -1, covers: -1, long: [] });
        new PerformanceObserver((l) => { for (const e of l.getEntries()) s.long.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true });
        const tick = () => { const now = Math.round(performance.now());
          const cards = [...document.querySelectorAll('article[data-score-id], [data-start-score]')].filter((a) => { const r = a.getBoundingClientRect(); return r.height > 0 && r.top < innerHeight && r.bottom > 0; });
          if (s.look < 0 && cards.length) s.look = now;
          const real = cards.some((c) => Object.keys(c).some((k) => k.startsWith('__react')));
          if (s.cards < 0 && real) s.cards = now;
          if (s.covers < 0 && cards.length && cards.every((a) => { const i = a.querySelector('img'); return i && i.complete && i.naturalWidth; })) s.covers = now;
          if (s.covers < 0 || s.cards < 0) requestAnimationFrame(tick); };
        requestAnimationFrame(tick); })();`,
    });
    const runs = [];
    for (let i = 0; i < Number(process.env.START); i++) {
      await send('Page.reload');
      await sleep(300);
      await waitFor(`window.__start?.covers >= 0 && window.__start?.cards >= 0`, 20000);
      // Long enough for Folio to keep its picture of the library for the next start.
      await sleep(4500);
      const r = await ev(`({ ...window.__start, paint: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? -1) })`);
      runs.push(r);
      log(`  start ${i + 1}: first paint ${r.paint}, cards seen ${r.look}, live ${r.cards}, covers ${r.covers} ms, long tasks ${JSON.stringify(r.long)}`);
    }
    const mid = (k) => runs.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(runs.length / 2)];
    log(`median start: first paint ${mid('paint')}, cards seen ${mid('look')}, live ${mid('cards')}, covers ${mid('covers')} ms`);
    throw null;
  }

  const HELPERS = `(() => {
    const sharpOn = (p, t0) => window.__draws.some((d) => d.t >= t0 && d.page === p.dataset.page && d.src >= d.dst * 0.9);
    const pageState = (p) => { const img = p.querySelector('img'); const cv = p.querySelector(':scope > div:first-child > canvas:first-child');
      const ds = window.__draws.filter((d) => d.c === cv && d.page === p.dataset.page);
      return { pic: !!(img?.complete && img.naturalWidth) || ds.length > 0, sharp: ds.some((d) => d.src >= d.dst * 0.9) }; };
    const shownPages = () => [...document.querySelectorAll('[data-page]')];
    // Tap a score's card. Times from the tap: the reader on screen, a picture of every page, every page sharp.
    window.__open = (id) => new Promise((done) => {
      const t0 = performance.now(); const r = { shown: -1, picture: -1, sharp: -1 };
      document.querySelector('article[data-score-id="' + id + '"] > button').click();
      const tick = () => {
        const t = Math.round(performance.now() - t0); const pages = shownPages();
        if (r.shown < 0 && pages.length) r.shown = t;
        if (r.picture < 0 && pages.length && pages.every((p) => p.querySelector('img')?.complete || window.__draws.some((d) => d.t >= t0 && d.page === p.dataset.page))) r.picture = t;
        if (r.sharp < 0 && pages.length && pages.every((p) => sharpOn(p, t0))) r.sharp = t;
        if (r.sharp >= 0 || t > 15000) return setTimeout(() => done(r), 0);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    // n page turns, one every gap ms. Per turn: pages moved, pictures shown, sharp, and the longest frame.
    window.__flips = (n, gap) => new Promise((done) => {
      const res = []; let i = 0;
      const one = () => {
        const before = shownPages().map((p) => p.dataset.page).join();
        const btn = document.querySelector('[aria-label="Next spread"]'); if (!btn || btn.disabled) return done(res);
        const t0 = performance.now(); const r = { moved: -1, pic: -1, sharp: -1, longest: 0 }; let last = t0;
        btn.click();
        const tick = () => {
          const now = performance.now(); r.longest = Math.max(r.longest, Math.round(now - last)); last = now;
          const t = Math.round(now - t0); const pages = shownPages();
          const moved = pages.map((p) => p.dataset.page).join() !== before;
          if (moved && r.moved < 0) r.moved = t;
          if (moved && r.pic < 0 && pages.every((p) => pageState(p).pic)) r.pic = t;
          if (moved && r.sharp < 0 && pages.every((p) => pageState(p).sharp)) r.sharp = t;
          const next = (r.sharp >= 0 && t >= gap) || t > 8000 || (gap < 200 && t >= gap && r.pic >= 0);
          if (next) { res.push(r); return ++i >= n ? done(res) : setTimeout(one, 0); }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      };
      one();
    });
    // Back to the library: when it is on screen, the first frames, and any long tasks.
    window.__back = () => new Promise((done) => {
      const t0 = performance.now(); const r = { gone: -1, frames: [], longtasks: [] }; let last = t0;
      const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) r.longtasks.push(Math.round(e.duration)); }); po.observe({ entryTypes: ['longtask'] });
      document.querySelector('[aria-label="Back to Library"]').click();
      const tick = () => {
        const now = performance.now(); r.frames.push(Math.round(now - last)); last = now;
        const t = Math.round(now - t0);
        if (r.gone < 0 && !document.querySelector('[aria-label="Back to Library"]') && document.querySelector('article[data-score-id]')?.getBoundingClientRect().height > 0) r.gone = t;
        if (t > 1500) { po.disconnect(); r.frames = r.frames.slice(0, 8); return done(r); }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return 1; })()`;
  await ev(HELPERS);
  const SEARCH = !!process.env.SEARCH;
  const PAUSE = Number(process.env.PAUSE ?? 800);
  // From a search: scores spread through the rest of the library, past the first two screens,
  // so their cards were never on screen. Otherwise the first COUNT cards.
  const ids = await ev(`(() => { const all = [...document.querySelectorAll('article[data-score-id]')].map((a) => a.dataset.scoreId);
    if (!${SEARCH}) return all.slice(0, ${COUNT});
    const from = Math.min(24, Math.floor(all.length / 4)), to = all.length - 1, step = Math.max(1, Math.floor((to - from) / ${COUNT}));
    return Array.from({ length: ${COUNT} }, (_, i) => all[from + i * step]).filter(Boolean); })()`);
  // Types into the library's search box the way React sees typing: one input event a letter.
  const typeSearch = (text) =>
    ev(`(async () => { const box = document.querySelector('input[type=search][placeholder*="( / )"]');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; box.focus();
      const text = ${JSON.stringify(text)};
      for (let i = text ? 1 : 0; i <= text.length; i++) { set.call(box, text.slice(0, i)); box.dispatchEvent(new Event('input', { bubbles: true }));
        if (text) await new Promise((r) => setTimeout(r, 90)); }
      return 1; })()`);
  const scrollTo = (sid) => ev(`((box) => { box.scrollTop += document.querySelector('article[data-score-id="${sid}"]').getBoundingClientRect().top - 300; })(document.querySelector('#root .library-scroll') ?? document.scrollingElement)`);

  // The first open of a visit also pays one-time costs: the reader's code running for the first
  // time, and the GPU setting up its first page drawing (a browser keeps that between visits,
  // this new profile doesn't). It opens the library's last score, so that cost is counted
  // apart from everyday opening. WARMUP=0 leaves it out.
  if (process.env.WARMUP !== '0') {
    const other = await ev(`[...document.querySelectorAll('article[data-score-id]')].slice(-1)[0]?.dataset.scoreId ?? null`);
    if (other && !ids.includes(other)) {
      await scrollTo(other);
      await sleep(800);
      const w = await ev(`__open('${other}')`);
      log(`  first open of the visit (one-time costs): on screen ${w.shown}, picture ${w.picture}, sharp ${w.sharp} ms`);
      await sleep(1500);
      await ev(`document.querySelector('[aria-label="Back to Library"]').click()`);
      await sleep(2500);
    }
  }

  const rows = [];
  for (const [i, sid] of ids.entries()) {
    // After a search is cleared, the cards come back over a few frames.
    await waitFor(`!!document.querySelector('article[data-score-id="${sid}"] h2')`);
    const title = await ev(`document.querySelector('article[data-score-id="${sid}"] h2').textContent.trim().slice(0, 26)`);
    if (SEARCH) {
      await ev(`((document.querySelector('#root .library-scroll') ?? document.scrollingElement).scrollTo(0, 0), 1)`);
      const card = `document.querySelector('article[data-score-id="${sid}"] > button')`;
      await typeSearch(title.slice(0, 14).toLowerCase());
      if (!(await ev(`!!${card}`))) await typeSearch(title.split(/\s+/)[0].toLowerCase());
      if (!(await ev(`!!${card}`))) {
        log(`  ${title.padEnd(27)} not found by searching: skipped`);
        await typeSearch('');
        continue;
      }
      await sleep(PAUSE);
      // A finger on the card, the way a tap starts, a moment before the tap itself.
      await ev(`(document.querySelector('article[data-score-id="${sid}"] > button').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', isPrimary: true })), 1)`);
      await sleep(90);
      await ev(`(document.querySelector('article[data-score-id="${sid}"] > button').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', isPrimary: true })), 1)`);
    } else {
      await scrollTo(sid);
      await sleep(800);
    }
    const open = () => ev(`__open('${sid}')`);
    const r = traceWhat === 'open' && Number(traceAt) === i ? await trace(`open-${i}`, open) : await open();
    const slow = await ev(`__flips(6, 700)`);
    const fast = await ev(`__flips(6, 120)`);
    await sleep(1500);
    if (i === 0) log(`     pages at once: ${await ev(`document.querySelectorAll('[data-page]').length`)}`);
    const back = () => ev(`__back()`);
    const b = traceWhat === 'back' && Number(traceAt) === i ? await trace(`back-${i}`, back) : await back();
    const list = (rs, k) => rs.map((x) => x[k]).join(' ');
    rows.push({
      picture: r.picture,
      sharp: r.sharp,
      flipPic: Math.max(...slow.map((x) => x.pic)),
      flipLongest: Math.max(...slow.map((x) => x.longest), ...fast.map((x) => x.longest)),
      back: b.gone,
      backLong: Math.max(0, ...b.longtasks),
    });
    log(`  ${String(title).padEnd(27)} open: on screen ${r.shown}, picture ${r.picture}, sharp ${r.sharp} ms`);
    log(`     turns every 0.7 s:  moved ${list(slow, 'moved')} | picture ${list(slow, 'pic')} | sharp ${list(slow, 'sharp')} | longest frame ${list(slow, 'longest')}`);
    log(`     turns every 0.12 s: moved ${list(fast, 'moved')} | picture ${list(fast, 'pic')} | longest frame ${list(fast, 'longest')}`);
    log(`     back: library on screen ${b.gone} ms, frames ${b.frames.join(' ')}, long tasks ${JSON.stringify(b.longtasks)}`);
    if (SEARCH) await typeSearch('');
    await sleep(1500);
  }

  if (process.env.REOPEN) {
    for (const pass of ['again, same visit', 'after a reload']) {
      if (pass === 'after a reload') {
        await send('Emulation.setCPUThrottlingRate', { rate: 1 });
        await send('Page.reload');
        await waitFor(`document.querySelectorAll('article[data-score-id]').length > 0`, 30000);
        await sleep(4000);
        if (THROTTLE !== 1) await send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
        await ev(HELPERS);
      }
      for (const sid of ids) {
        await scrollTo(sid);
        await sleep(800);
        const r = await ev(`__open('${sid}')`);
        log(`  ${pass.padEnd(27)} on screen ${String(r.shown).padStart(5)}   picture ${String(r.picture).padStart(5)}   sharp ${String(r.sharp).padStart(5)} ms`);
        await sleep(1500);
        await ev(`document.querySelector('[aria-label="Back to Library"]').click()`);
        await sleep(1500);
      }
    }
  }

  const med = (k) => {
    const a = rows.map((r) => r[k]).sort((x, y) => x - y);
    return a[Math.floor(a.length / 2)];
  };
  const worst = (k) => Math.max(...rows.map((r) => r[k]));
  log('');
  log(`median: open picture ${med('picture')}, open sharp ${med('sharp')}, turn picture ${med('flipPic')}, back ${med('back')} ms`);
  log(`worst:  longest frame while turning ${worst('flipLongest')} ms, back ${worst('back')} ms, longest task on back ${worst('backLong')} ms`);
  log(`page-drawing workers used: ${await ev(`performance.getEntriesByType('resource').some((e) => e.name.includes('pageDrawWorker'))`)}`);
  if (pageErrors.length) log('page errors: ' + pageErrors.slice(0, 3).join(' | '));
} catch (e) {
  // null: done early, on purpose (START).
  if (e) {
    console.error('FAIL ' + e.message);
    process.exitCode = 1;
  }
} finally {
  // Always stop this Chrome (and its child processes) and delete its profile: ask it to close,
  // and kill it only if it hasn't within 5 s.
  const timeout = (ms) => new Promise((r) => setTimeout(() => r('timeout'), ms));
  if (send) await Promise.race([send('Browser.close'), timeout(2000)]);
  if ((await Promise.race([exited, timeout(5000)])) === 'timeout') {
    try {
      if (process.platform === 'win32') execSync(`taskkill /PID ${chrome.pid} /T /F`, { stdio: 'ignore' });
      else chrome.kill('SIGKILL');
    } catch {}
    await Promise.race([exited, timeout(5000)]);
  }
  try {
    ws?.close();
  } catch {}
  // Chrome's GPU process lets go of the profile a few seconds after Chrome stops.
  for (let i = 0; i < 60 && existsSync(PROFILE); i++) {
    await sleep(500);
    try {
      rmSync(PROFILE, { recursive: true, force: true });
    } catch {}
  }
  if (existsSync(PROFILE)) console.error(`Chrome still holds ${PROFILE}: the next run deletes it.`);
}
process.exit(process.exitCode ?? 0);

// Shared helpers for the reader tests: a generated score, a page that can't reach the
// internet, and small readers of what is on screen and what is saved.
import { deflateSync } from 'node:zlib';
import { expect, type CDPSession, type Page } from '@playwright/test';
import type { ScoreRecord } from '../src/types/score';

/**
 * A small PDF made here, so the tests never depend on a real score: `pages` US Letter pages,
 * each with five-line staves and its number in large type. `empty` pages have nothing on them.
 */
export function makeScorePdf(pages: number, empty: number[] = []): Buffer {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const kids: number[] = [];
  for (let n = 1; n <= pages; n++) {
    let ops = `BT /F1 72 Tf 220 640 Td (Page ${n}) Tj ET\n2 w\n`;
    for (let staff = 0; staff < 6; staff++) {
      const top = 560 - staff * 85;
      for (let line = 0; line < 5; line++) {
        const y = top - line * 9;
        ops += `60 ${y} m 552 ${y} l S\n`;
      }
    }
    if (empty.includes(n)) ops = '';
    const content = add(`<< /Length ${ops.length} >>\nstream\n${ops}endstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${pages} >>`;
  return pdfFile(objects, catalog);
}

/** A PDF of these objects, numbered from 1. */
function pdfFile(objects: string[], catalog: number): Buffer {
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/**
 * A scanned score: each US Letter page one black-and-white picture, `width` pixels wide, with
 * staves whose lines are `dpi / 100` pixels thick, and as many black squares as its number.
 * As a `mask`, as scanners often store them, the black is painted in the page's color.
 */
export function makeScanPdf(pages: number, width: number, mask = false): Buffer {
  const height = Math.round((width * 11) / 8.5);
  const stride = (width + 7) >> 3;
  const inch = width / 8.5;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
  const kids: number[] = [];
  for (let n = 1; n <= pages; n++) {
    // White; a mask paints where the bit is 0, so black is 0 in both.
    const bits = Buffer.alloc(stride * height, 0xff);
    const black = (x: number, y: number, w: number, h: number) => {
      const from = Math.round((x * inch) / 8);
      const to = Math.round(((x + w) * inch) / 8);
      for (let row = Math.round(y * inch); row < Math.round((y + h) * inch); row++) {
        bits.fill(0, row * stride + from, row * stride + to);
      }
    };
    for (let i = 0; i < n; i++) black(1 + i * 0.6, 1, 0.4, 0.4);
    for (let staff = 0; staff < 6; staff++) {
      for (let line = 0; line < 5; line++) black(0.8, 2.5 + staff * 1.2 + line * 0.12, 6.9, 0.02);
    }
    const data = deflateSync(bits, { level: 1 }).toString('latin1');
    const about = mask ? '/ImageMask true' : '/ColorSpace /DeviceGray';
    objects.push(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 1 ${about} /Filter /FlateDecode /Length ${data.length} >>\nstream\n${data}\nendstream`,
    );
    const ops = 'q 0.2 0 0 rg 612 0 0 792 0 0 cm /Im Do Q';
    objects.push(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
    kids.push(
      objects.push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im ${objects.length - 1} 0 R >> >> /Contents ${objects.length} 0 R >>`,
      ),
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${pages} >>`;
  return pdfFile(objects, 1);
}

/** Lets the page reach only the local test server: no Folio server, no IMSLP, nothing else. */
export async function blockOutside(page: Page): Promise<string[]> {
  const blocked: string[] = [];
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    // The app's own server calls (friends, IMSLP) have no server behind them here.
    if (local && !url.pathname.includes('/api/')) return route.continue();
    blocked.push(url.origin);
    return route.abort('blockedbyclient');
  });
  return blocked;
}

/** Imports a generated score into an empty library and opens it in the reader. */
export async function importAndOpen(page: Page, pages = 8, title = 'Test Etude', empty: number[] = []): Promise<void> {
  await importFileAndOpen(page, makeScorePdf(pages, empty), title);
}

/** Imports this PDF into an empty library and opens it in the reader. */
export async function importFileAndOpen(page: Page, buffer: Buffer, title = 'Test Etude'): Promise<void> {
  await page.goto('./');
  const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
  // An empty library may open the Import window by itself.
  await page.getByRole('button', { name: 'Import PDFs or Images' }).or(dialog).first().waitFor();
  if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
  await dialog.locator('input[type=file]').setInputFiles({
    name: `${title}.pdf`,
    mimeType: 'application/pdf',
    buffer,
  });
  await dialog.getByRole('button', { name: 'Add to Library' }).click();
  await page.locator('[data-score-id]').first().waitFor({ timeout: 30_000 });
  await openFirstScore(page);
}

/** Adds generated scores (title and pages) to the library through the Import window, and stays there. */
export async function importScores(page: Page, scores: Record<string, number>): Promise<void> {
  await page.goto('./');
  const dialog = page.getByRole('dialog', { name: 'Import Sheet Music' });
  await page.getByRole('button', { name: 'Import PDFs or Images' }).or(dialog).first().waitFor();
  if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Import PDFs or Images' }).click();
  await dialog.locator('input[type=file]').setInputFiles(
    Object.entries(scores).map(([title, pages]) => ({
      name: `${title}.pdf`,
      mimeType: 'application/pdf',
      buffer: makeScorePdf(pages),
    })),
  );
  await dialog.getByRole('button', { name: /^(Add to Library|Import \d+ Scores)$/ }).click();
  await expect(page.locator('article')).toHaveCount(Object.keys(scores).length, { timeout: 30_000 });
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}

/** A library of many scores, all copies of one that was really imported. */
export async function bigLibrary(page: Page, scores: number): Promise<void> {
  await blockOutside(page);
  await importScores(page, { 'Étude 1': 8 });
  await page.evaluate(
    (count) =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('folio-sheet-music-v1');
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['scores', 'pdfs'], 'readwrite');
          const scores = tx.objectStore('scores');
          const pdfs = tx.objectStore('pdfs');
          scores.getAll().onsuccess = (e) => {
            const [first] = (e.target as IDBRequest).result;
            pdfs.get(first.id).onsuccess = (p) => {
              const kinds = ['Waltz', 'Nocturne', 'Prelude', 'Étude', 'Sonata'];
              const people = ['Chopin', 'Bach', 'Brahms', 'Debussy'];
              for (let i = 2; i <= count; i++) {
                const id = `copy-${i}`;
                scores.put({
                  ...first,
                  id,
                  title: `${kinds[i % 5]} ${i}`,
                  composer: people[i % 4],
                  tags: [`Tag ${i % 7}`],
                  addedAt: first.addedAt - i * 1000,
                  lastOpenedAt: 0,
                });
                pdfs.put((p.target as IDBRequest).result, id);
              }
            };
          };
          tx.oncomplete = () => (db.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
    scores,
  );
  await page.reload();
  // The live library, not the still picture shown while it starts.
  await expect(page.locator('[data-start-score]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: `All (${scores})` })).toBeVisible();
}

/** The titles of the cards in the library, in order. */
export const cardTitles = (page: Page): Promise<string[]> => page.locator('article h2').allTextContents();

/** Opens the score with this title and waits for its pages. */
export async function openScore(page: Page, title: string): Promise<void> {
  const card = page.locator('article h2').getByText(title, { exact: true });
  await card.scrollIntoViewIfNeeded();
  // Cards take no presses for 150 ms after a scroll, so one that ends it opens nothing.
  await page.waitForTimeout(200);
  await card.click();
  await page.locator('[data-page]').first().waitFor({ timeout: 30_000 });
}

/** Every saved score, straight from the app's database. */
export function savedScores(page: Page): Promise<ScoreRecord[]> {
  return page.evaluate(
    () =>
      new Promise<ScoreRecord[]>((resolve, reject) => {
        const req = indexedDB.open('folio-sheet-music-v1');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const get = req.result.transaction('scores').objectStore('scores').getAll();
          get.onsuccess = () => {
            req.result.close();
            resolve(get.result);
          };
          get.onerror = () => reject(get.error);
        };
      }),
  );
}

/** From the library, opens the first score and waits for its pages. */
export async function openFirstScore(page: Page): Promise<void> {
  // An empty library opens the Import window by itself; it may still be closing.
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close()));
  await page.locator('[data-score-id]').first().click();
  await page.locator('[data-page]').first().waitFor({ timeout: 30_000 });
}

/** Page numbers on screen, and which pages fill the top and bottom halves of a half-page turn. */
export async function shown(page: Page): Promise<{ pages: number[]; top: number | null; bottom: number | null }> {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('[data-page]')];
    const clip = (prefix: string) => {
      const el = els.find((e) => e.parentElement?.style.clipPath.startsWith(prefix));
      return el ? Number(el.dataset.page) : null;
    };
    return { pages: els.map((e) => Number(e.dataset.page)), top: clip('inset(0'), bottom: clip('inset(50%') };
  });
}

export async function expectPages(page: Page, pages: number[]): Promise<void> {
  await expect.poll(async () => (await shown(page)).pages).toEqual(pages);
}

/** Opens the layout window and picks how many pages are on screen (and optionally the flip step). */
export async function setLayout(page: Page, pagesPerView: number, flipStep?: number): Promise<void> {
  await page.getByRole('button', { name: 'Page Layout & Visual Flip Timeline' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('button', { name: String(pagesPerView), exact: true }).click();
  if (flipStep) await dialog.getByRole('button', { name: `+${flipStep}`, exact: true }).click();
  await closeLayout(page);
}

/** Closes the layout window, and waits until it is really gone: until then keys are its own. */
export async function closeLayout(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

/** The strokes saved for the first score, straight from the app's database. */
export function savedStrokes(page: Page): Promise<Array<{ id: string; page: number; points: unknown[] }>> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('folio-sheet-music-v1');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const get = db.transaction('scores').objectStore('scores').getAll();
          get.onsuccess = () => {
            db.close();
            const score = get.result[0];
            resolve(score ? score.annotations.strokes : []);
          };
          get.onerror = () => reject(get.error);
        };
      }),
  );
}

/** Centre of the first page on screen, and its size. */
export async function pageBox(page: Page, n?: number) {
  const sel = n ? `[data-page="${n}"]` : '[data-page]';
  const box = await page.locator(sel).first().boundingBox();
  if (!box) throw new Error('page not on screen');
  return box;
}

/**
 * Draws with a pen (as an Apple Pencil would arrive: pointerType "pen", with pressure),
 * through Chrome's input pipeline rather than synthetic DOM events. `force` may be given for
 * each point: an Apple Pencil often reports 0 as it lands and as it lifts.
 */
export async function penStroke(
  cdp: CDPSession,
  points: Array<[number, number]>,
  force: number | number[] = 0.6,
  beforeLift?: () => Promise<void>,
): Promise<void> {
  const forceAt = (i: number) => (typeof force === 'number' ? force : force[Math.min(i, force.length - 1)]);
  const send = (type: string, x: number, y: number, force: number) =>
    cdp.send('Input.dispatchMouseEvent', {
      type: type as 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: type === 'mouseMoved' ? 0 : 1,
      pointerType: 'pen',
      force,
    });
  const [first, ...rest] = points;
  await send('mouseMoved', first[0], first[1], forceAt(0));
  await send('mousePressed', first[0], first[1], forceAt(0));
  for (const [i, [x, y]] of rest.entries()) await send('mouseMoved', x, y, forceAt(i + 1));
  await beforeLift?.();
  const last = points[points.length - 1];
  await send('mouseReleased', last[0], last[1], 0);
}

/** A one-finger drag (or tap, with one point) through Chrome's touch input. */
export async function fingerDrag(
  cdp: CDPSession,
  points: Array<[number, number]>,
  opts: { radius?: number; stepMs?: number } = {},
): Promise<void> {
  const r = opts.radius ?? 6;
  const touch = (x: number, y: number) => [{ x, y, radiusX: r, radiusY: r, force: 0.5, id: 1 }];
  const [first, ...rest] = points;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(...first) });
  for (const [x, y] of rest) {
    if (opts.stepMs) await new Promise((res) => setTimeout(res, opts.stepMs));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(x, y) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** Points along a straight line. */
export function line(from: [number, number], to: [number, number], steps = 16): Array<[number, number]> {
  return Array.from({ length: steps + 1 }, (_, i) => [
    from[0] + ((to[0] - from[0]) * i) / steps,
    from[1] + ((to[1] - from[1]) * i) / steps,
  ]);
}

/** The buttons beside the pages: which are there, whether what is seen of each covers a page, and whether it is easy to hit. */
export const buttonsBeside = (page: Page) =>
  page.evaluate(() =>
    ['Previous spread', 'Next spread', 'Enter Focus Mode'].flatMap((name) => {
      const button = document.querySelector(`[aria-label="${name}"]`);
      if (!button) return [];
      const a = button.firstElementChild!.getBoundingClientRect();
      const target = button.getBoundingClientRect();
      const finger = matchMedia('(pointer: coarse)').matches ? 44 : 36;
      const covered = [...document.querySelectorAll('[data-page]')].map((el) => {
        const p = el.getBoundingClientRect();
        return Math.min(a.right, p.right) - Math.max(a.left, p.left);
      });
      return [{ name, covers: Math.max(0, ...covered) > 0.5, easyToHit: Math.min(target.width, target.height) >= finger && a.width >= 12 }];
    }),
  );

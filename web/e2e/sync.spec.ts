// Sync between two devices through the player's own Dropbox: a stand-in for it, in memory.
import { expect, test, type Page } from './base';
import { FakeDropbox } from '../src/services/sync/fakeClouds';
import { blockOutside, cardTitles, importScores, line, openScore, pageBox, penStroke, savedScores } from './fixtures';

/** Signs the page in to the stand-in, which is all it can reach. */
async function signIn(page: Page, dropbox: FakeDropbox): Promise<void> {
  await blockOutside(page);
  await page.route(/https:\/\/(api|content)\.dropboxapi\.com\//, async (route) => {
    const request = route.request();
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*, Authorization, Content-Type, Dropbox-API-Arg',
      'Access-Control-Expose-Headers': '*',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = request.postDataBuffer();
    const res = dropbox.handle({
      method: request.method(),
      url: request.url(),
      headers: request.headers(),
      body: body ? new Uint8Array(body) : null,
    });
    if (!res) return route.abort();
    await route.fulfill({ status: res.status, headers: { ...res.headers, ...cors }, body: Buffer.from(res.body) });
  });
  await page.addInitScript(() =>
    localStorage.setItem(
      'folio-oauth-token-v2-dropbox',
      JSON.stringify({ token: 'dbx-token', expiresAt: Date.now() + 10 * 3_600_000 }),
    ),
  );
}

/** In the cloud window: turns sync on, or runs it now, and waits until it is done. */
async function sync(page: Page, how: 'Turn On Sync' | 'Sync Now'): Promise<void> {
  await page.getByRole('button', { name: 'Cloud Sources' }).click();
  const window = page.getByRole('dialog', { name: 'Google Drive & Dropbox' });
  await window.getByRole('button', { name: 'Dropbox', exact: true }).first().click();
  await window.getByRole('button', { name: how }).click();
  await expect(window.getByRole('region', { name: 'Library sync' })).toContainText('Up to date', { timeout: 20_000 });
  await window.getByRole('button', { name: 'Close' }).click();
}

test('scores, marks and deletions go from one device to the other', async ({ page: tablet, browser }) => {
  const dropbox = new FakeDropbox();
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const phone = await context.newPage();
  await signIn(tablet, dropbox);
  await signIn(phone, dropbox);
  await Promise.all([importScores(tablet, { Nocturne: 3, Waltz: 2 }), importScores(phone, { Etude: 1 })]);

  await sync(tablet, 'Turn On Sync');
  await sync(phone, 'Turn On Sync');
  await expect.poll(async () => (await cardTitles(phone)).sort()).toEqual(['Etude', 'Nocturne', 'Waltz']);
  await sync(tablet, 'Sync Now');
  await expect.poll(async () => (await cardTitles(tablet)).sort()).toEqual(['Etude', 'Nocturne', 'Waltz']);

  // A mark made on the phone shows on the tablet.
  await openScore(phone, 'Nocturne');
  await phone.getByRole('button', { name: 'Pen', exact: true }).click();
  const box = await pageBox(phone);
  await penStroke(
    await context.newCDPSession(phone),
    line([box.x + box.width * 0.2, box.y + box.height * 0.4], [box.x + box.width * 0.7, box.y + box.height * 0.4]),
  );
  const strokes = async (p: Page) =>
    (await savedScores(p)).find((s) => s.title === 'Nocturne')!.annotations.strokes.map((s) => s.id);
  await expect.poll(async () => (await strokes(phone)).length).toBe(1);
  await phone.getByRole('button', { name: 'Done Annotating' }).click();
  await phone.getByRole('button', { name: 'Back to Library' }).click();
  await sync(phone, 'Sync Now');
  await sync(tablet, 'Sync Now');
  await expect.poll(() => strokes(tablet)).toEqual(await strokes(phone));

  // What is deleted on one is gone from the other.
  await tablet.locator('article', { hasText: 'Waltz' }).hover();
  await tablet.getByRole('button', { name: 'Delete Waltz' }).click();
  await tablet.getByRole('button', { name: 'Delete Score' }).click();
  await sync(tablet, 'Sync Now');
  await sync(phone, 'Sync Now');
  await expect.poll(async () => (await cardTitles(phone)).sort()).toEqual(['Etude', 'Nocturne']);
  await context.close();
});

test('a score with an empty PDF on this device gets it back from the cloud', async ({ page }) => {
  await signIn(page, new FakeDropbox());
  await importScores(page, { Nocturne: 2 });
  await sync(page, 'Turn On Sync');
  /** The size of the one PDF kept on the device; with `empty`, leaves it empty first. */
  const pdfSize = (empty: boolean) =>
    page.evaluate(
      (empty) =>
        new Promise<number>((resolve, reject) => {
          const req = indexedDB.open('folio-sheet-music-v1');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('pdfs', 'readwrite');
            const store = tx.objectStore('pdfs');
            let size = -1;
            store.openCursor().onsuccess = (e) => {
              const cursor = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
              if (!cursor) return;
              if (empty) cursor.update(new ArrayBuffer(0));
              size = empty ? 0 : (cursor.value as ArrayBuffer).byteLength;
            };
            tx.oncomplete = () => {
              db.close();
              resolve(size);
            };
          };
        }),
      empty,
    );
  const before = await pdfSize(false);
  expect(before).toBeGreaterThan(0);
  await pdfSize(true);
  await page.reload();
  // The card itself, not the picture of the library shown while Folio starts.
  await page.locator('article[data-score-id]', { hasText: 'Nocturne' }).click();
  await expect.poll(() => pdfSize(false), { timeout: 20_000 }).toBe(before);
});

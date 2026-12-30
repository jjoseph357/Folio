// Friends, sending scores and moving a library, between two devices. The server is Folio's own
// code with its database in memory (server/memoryServer.ts): no live service is involved.
import { expect, test, type Page } from './base';
import { memoryServer, type MemoryServer } from '../server/memoryServer';
import { addFirstRecording, fakeYouTube, player, recordings } from './fakeYouTube';
import { blockOutside, cardTitles, importScores, line, openScore, pageBox, penStroke, savedScores } from './fixtures';

let server: MemoryServer;
test.beforeEach(() => {
  server = memoryServer();
});

/** Lets a page talk to the server in memory, and to nothing else. */
async function connect(page: Page): Promise<void> {
  await blockOutside(page);
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.includes('/imslp/')) return route.abort();
    const path = url.pathname.slice(url.pathname.indexOf('/api/')) + url.search;
    const body = request.postDataBuffer();
    const res = await server.fetch(
      new Request(`https://folio.test${path}`, {
        method: request.method(),
        headers: { 'Content-Type': request.headers()['content-type'] ?? 'text/plain' },
        body: body ? new Uint8Array(body) : undefined,
      }),
    );
    await route.fulfill({
      status: res.status,
      headers: Object.fromEntries(res.headers),
      body: Buffer.from(await res.arrayBuffer()),
    });
  });
}

const friendsWindow = (page: Page) => page.getByRole('dialog', { name: 'Friends & Shared Scores' });

/** Opens Friends, gives the player a name, and reads the friend code there. */
async function join(page: Page, name: string): Promise<string> {
  await page.getByRole('button', { name: 'Friends & Shared Scores' }).click();
  const window = friendsWindow(page);
  await window.getByRole('textbox', { name: 'Display Name' }).fill(name);
  await window.getByRole('button', { name: 'Save', exact: true }).click();
  const code = () => server.rows(`SELECT friend_code FROM profiles WHERE display_name = '${name}'`)[0]?.friend_code;
  await expect.poll(code).toBeTruthy();
  await expect(window).toContainText(String(code()).slice(0, 3));
  return String(code());
}

async function drawOn(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Pen', exact: true }).click();
  const box = await pageBox(page);
  const cdp = await page.context().newCDPSession(page);
  await penStroke(
    cdp,
    line([box.x + box.width * 0.2, box.y + box.height * 0.4], [box.x + box.width * 0.7, box.y + box.height * 0.4]),
  );
  await expect.poll(async () => (await savedScores(page)).some((s) => s.annotations.strokes.length === 1)).toBe(true);
  await page.getByRole('button', { name: 'Done Annotating' }).click();
}

test('two people become friends by code, and a score sent arrives with its marks', async ({ page: ana, browser }) => {
  const benDevice = await browser.newContext({ serviceWorkers: 'block' });
  const ben = await benDevice.newPage();
  await connect(ana);
  await connect(ben);
  await Promise.all([importScores(ana, { Nocturne: 3 }), importScores(ben, { 'Something else': 1 })]);
  const code = await join(ben, 'Ben');
  await join(ana, 'Ana');
  await friendsWindow(ana).getByRole('textbox', { name: 'Friend code or invite link' }).fill(code.toLowerCase());
  await friendsWindow(ana).getByRole('button', { name: 'Add', exact: true }).click();
  await expect(friendsWindow(ana)).toContainText('Friends (1');
  await expect(friendsWindow(ana)).toContainText('Ben');
  await friendsWindow(ana).getByRole('button', { name: 'Close' }).click();

  await openScore(ana, 'Nocturne');
  await drawOn(ana);
  await fakeYouTube(ana);
  await addFirstRecording(ana, 'https://youtu.be/dQw4w9WgXcQ');
  await expect.poll(async () => (await savedScores(ana))[0].recordings?.[0].title).toBeTruthy();
  await recordings(ana).getByRole('button', { name: 'Close Recordings' }).click();
  await ana.getByRole('button', { name: 'Share Score' }).click();
  await ana.getByRole('button', { name: 'Send to Ben' }).click();
  await expect(ana.getByRole('button', { name: 'Sent to Ben' })).toBeVisible();

  // Ben closes and opens the window: his inbox is asked for again.
  await friendsWindow(ben).getByRole('button', { name: 'Close' }).click();
  await ben.getByRole('button', { name: /^Friends & Shared Scores/ }).click();
  // How long it waits for him.
  await expect(friendsWindow(ben)).toContainText(/3p · Here until \w/);
  await friendsWindow(ben).getByRole('button', { name: /^Add “Nocturne” from Ana/ }).click();
  await expect.poll(async () => (await savedScores(ben)).map((s) => s.title).sort()).toEqual(['Nocturne', 'Something else']);
  const got = (await savedScores(ben)).find((s) => s.title === 'Nocturne')!;
  const sent = (await savedScores(ana))[0];
  expect(got.pageCount).toBe(3);
  expect(got.annotations.strokes).toEqual(sent.annotations.strokes);
  expect(got.recordings).toEqual(sent.recordings);
  expect(got.annotations).not.toHaveProperty('recordings');
  // Nothing private comes along.
  expect(got.practiceLog).toEqual([]);
  expect(got.playlistIds).toEqual([]);
  await benDevice.close();
});

test('a wrong code says so, in words', async ({ page }) => {
  await connect(page);
  await importScores(page, { Nocturne: 1 });
  await join(page, 'Ana');
  await friendsWindow(page).getByRole('textbox', { name: 'Friend code or invite link' }).fill('ZZZZZZ');
  await friendsWindow(page).getByRole('button', { name: 'Add', exact: true }).click();
  await expect(friendsWindow(page)).toContainText('No musician found with code ZZZZZZ');
});

test('without a connection the friends window says so, and the library still works', async ({ page }) => {
  await blockOutside(page);
  await importScores(page, { Nocturne: 1 });
  await page.getByRole('button', { name: 'Friends & Shared Scores' }).click();
  await expect(friendsWindow(page)).toContainText('Offline');
  await friendsWindow(page).getByRole('button', { name: 'Close' }).click();
  await openScore(page, 'Nocturne');
});

test('a backup file brings a whole library, marks and favorites included, to another device', async ({ page, browser }, info) => {
  await blockOutside(page);
  await importScores(page, { Nocturne: 3, Waltz: 2 });
  await page.locator('article', { hasText: 'Waltz' }).hover();
  await page.getByRole('button', { name: 'Favorite Waltz' }).click();
  await openScore(page, 'Nocturne');
  await drawOn(page);
  await page.getByRole('button', { name: 'Back to Library' }).click();
  const open = (p: Page) => p.getByRole('button', { name: 'Backup, Transfer and Storage' }).click();
  await open(page);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /^Download All/ }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/\.foliolib$/);
  const backup = info.outputPath('library.foliolib');
  await file.saveAs(backup);

  const other = await browser.newContext({ serviceWorkers: 'block' });
  const device = await other.newPage();
  await blockOutside(device);
  await importScores(device, { 'Already here': 1 });
  await open(device);
  await device.locator('dialog[open] input[type=file]').setInputFiles(backup);
  await expect.poll(async () => (await savedScores(device)).length).toBe(3);
  const restored = await savedScores(device);
  const before = await savedScores(page);
  const by = (list: typeof before, title: string) => list.find((s) => s.title === title)!;
  expect(by(restored, 'Waltz').favorite).toBe(true);
  expect(by(restored, 'Nocturne').annotations.strokes).toEqual(by(before, 'Nocturne').annotations.strokes);
  // The pages came along, not only their descriptions.
  await device.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close()));
  await expect.poll(() => cardTitles(device)).toContain('Nocturne');
  await openScore(device, 'Nocturne');
  // Restoring the same file again adds nothing twice.
  await device.getByRole('button', { name: 'Back to Library' }).click();
  await open(device);
  await device.locator('dialog[open] input[type=file]').setInputFiles(backup);
  await expect(device.locator('dialog[open]')).toContainText(/already|skipped|duplicate/i);
  expect(await savedScores(device)).toHaveLength(3);
  await other.close();
});

test('importing a backup again brings the recordings added since to scores already there, and leaves the rest alone', async ({ page, browser }, info) => {
  await blockOutside(page);
  await fakeYouTube(page);
  await importScores(page, { Nocturne: 3, Waltz: 2 });
  const openBackup = (p: Page) => p.getByRole('button', { name: 'Backup, Transfer and Storage' }).click();
  const closeWindows = (p: Page) =>
    p.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close()));
  const backUp = async (name: string) => {
    await openBackup(page);
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /^Download All/ }).click(),
    ]);
    await file.saveAs(info.outputPath(name));
    await closeWindows(page);
    return info.outputPath(name);
  };
  const first = await backUp('first.foliolib');
  await openScore(page, 'Nocturne');
  await addFirstRecording(page, 'https://youtu.be/dQw4w9WgXcQ');
  await page.getByRole('button', { name: 'Back to Library' }).click();
  const second = await backUp('second.foliolib');

  const other = await browser.newContext({ serviceWorkers: 'block' });
  const device = await other.newPage();
  await blockOutside(device);
  await fakeYouTube(device);
  await device.goto('./');
  const restore = async (file: string, says: RegExp) => {
    await openBackup(device);
    await device.locator('dialog[open] input[type=file]').setInputFiles(file);
    await expect(device.locator('dialog[open]')).toContainText(says);
    await closeWindows(device);
  };
  await restore(first, /2 added/);
  await openScore(device, 'Nocturne');
  await drawOn(device);
  await device.getByRole('button', { name: 'Back to Library' }).click();
  const nocturne = async () => (await savedScores(device)).find((s) => s.title === 'Nocturne')!;
  await expect.poll(async () => (await nocturne()).annotations.strokes.length).toBe(1);
  const before = await nocturne();

  await restore(second, /Recordings added to 1 score, 1 already on this device/);
  const { recordings: links, updatedAt, ...rest } = await nocturne();
  const { recordings: none, updatedAt: earlier, ...restBefore } = before;
  expect(none ?? []).toEqual([]);
  expect(links?.map((r) => r.youtubeId)).toEqual(['dQw4w9WgXcQ']);
  expect(rest).toEqual(restBefore);
  // Sync sees a change by its time.
  expect(updatedAt).toBeGreaterThan(earlier!);
  expect(await savedScores(device)).toHaveLength(2);

  // In the open library at once, and after a restart.
  await openScore(device, 'Nocturne');
  await device.getByRole('button', { name: 'Recordings', exact: true }).click();
  await expect(player(device).getByRole('button', { name: 'Play' })).toBeVisible();
  await device.goto('./');
  await openScore(device, 'Nocturne');
  await device.getByRole('button', { name: 'Recordings', exact: true }).click();
  await expect(player(device).getByRole('button', { name: 'Play' })).toBeVisible();
  await device.goto('./');
  await restore(second, /Nothing new: all 2 are already on this device/);
  await other.close();
});

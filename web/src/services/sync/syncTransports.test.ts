import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDrive, FakeDropbox, fakeFetch } from './fakeClouds';
import { emptyManifest, MANIFEST_VERSION, scoreFileName } from './syncCore';
import { runSync, SyncAuthError, SyncConflictError } from './syncEngine';
import { Device } from './syncTestKit';
import { dropboxTransport, googleDriveTransport } from './syncTransports';

// cloudStorage keeps sign-ins in localStorage; Node has none, so each test gets its own.
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

function signIn(provider: 'dropbox' | 'google-drive', token: string, refresh?: string) {
  localStorage.setItem(
    `folio-oauth-token-v2-${provider}`,
    JSON.stringify({ token, expiresAt: Date.now() + 3_600_000 }),
  );
  if (refresh) {
    localStorage.setItem(
      `folio-oauth-refresh-v1-${provider}`,
      JSON.stringify({ token: refresh, clientId: 'test-app' }),
    );
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('navigator', { onLine: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function twoDevices(makeTransport: () => ReturnType<typeof dropboxTransport>) {
  const ipad = new Device();
  const laptop = new Device();
  ipad.add('a', 'Berceuse', [1, 2, 3]);
  ipad.add('b', 'Cello Sonata', [4, 5, 6]);
  ipad.add('c', 'Rhapsody', [7, 8, 9]);
  ipad.playlists.set('p1', { id: 'p1', name: 'Recital', color: '#f00', createdAt: 1 });
  ipad.tags.push('Romantic');

  const first = await runSync(makeTransport(), ipad, ipad.baseIo);
  expect(first.sent).toBe(3);
  const got = await runSync(makeTransport(), laptop, laptop.baseIo);
  expect(got.received).toBe(3);
  expect(laptop.titles()).toEqual(['Berceuse', 'Cello Sonata', 'Rhapsody']);
  expect([...laptop.playlists.values()].map((p) => p.name)).toEqual(['Recital']);
  expect(laptop.tags).toContain('Romantic');
  expect(laptop.pdfBytes.get('b')).toEqual(new Uint8Array([4, 5, 6]));

  laptop.edit('b', { title: 'Cello Sonata in G minor' }, 5000);
  await laptop.deleteScore('c');
  await runSync(makeTransport(), laptop, laptop.baseIo);
  const back = await runSync(makeTransport(), ipad, ipad.baseIo);
  expect(back.received).toBe(1);
  expect(back.deletedHere).toBe(1);
  expect(ipad.titles()).toEqual(['Berceuse', 'Cello Sonata in G minor']);

  // Nothing changed: a quiet sync only reads the manifest.
  const quiet = await runSync(makeTransport(), ipad, ipad.baseIo);
  expect(quiet).toMatchObject({ sent: 0, received: 0, failed: 0 });
}

describe('Dropbox transport', () => {
  let dbx: FakeDropbox;
  beforeEach(() => {
    dbx = new FakeDropbox();
    vi.stubGlobal('fetch', fakeFetch(dbx));
    signIn('dropbox', 'dbx-token', 'dbx-refresh');
  });

  it('syncs two devices through the Folio Sync folder', async () => {
    await twoDevices(() => dropboxTransport());
    expect(dbx.names()).toContain('/Folio Sync/manifest.json');
    expect(dbx.names().filter((n) => n.startsWith('/Folio Sync/scores/'))).toHaveLength(2);
    expect(dbx.names().filter((n) => n.startsWith('/Folio Sync/pdfs/')).length).toBeGreaterThan(0);
  });

  it('a quiet sync is a single request', async () => {
    const d = new Device();
    d.add('a', 'Berceuse', [1]);
    await runSync(dropboxTransport(), d, d.baseIo);
    dbx.requests = [];
    await runSync(dropboxTransport(), d, d.baseIo);
    expect(dbx.requests).toEqual(['POST /2/files/download']);
  });

  it('a check with nothing changed is one small request', async () => {
    const d = new Device();
    d.add('a', 'Berceuse', [1]);
    const first = await runSync(dropboxTransport(), d, d.baseIo);
    expect(first.rev).toBeTruthy();
    dbx.requests = [];
    const quiet = await runSync(dropboxTransport(), d, d.baseIo, { quickCheckRev: first.rev! });
    expect(quiet.unchanged).toBe(true);
    expect(dbx.requests).toEqual(['POST /2/files/get_metadata']);
    // Another device moved the manifest on: a proper sync follows.
    const other = new Device();
    await runSync(dropboxTransport(), other, other.baseIo);
    other.edit('a', { title: 'Berceuse, Op. 57' }, 9000);
    await runSync(dropboxTransport(), other, other.baseIo);
    const got = await runSync(dropboxTransport(), d, d.baseIo, { quickCheckRev: first.rev! });
    expect(got.received).toBe(1);
  });

  it('an edit to a score sends the score and the manifest, not its PDF again', async () => {
    const d = new Device();
    d.add('a', 'Berceuse', [1]);
    await runSync(dropboxTransport(), d, d.baseIo);
    d.edit('a', { favorite: true }, 2000);
    dbx.requests = [];
    const r = await runSync(dropboxTransport(), d, d.baseIo);
    expect(r.sent).toBe(1);
    expect(dbx.requests).toEqual([
      'POST /2/files/download',
      'POST /2/files/upload',
      'POST /2/files/upload',
    ]);
  });

  it('refuses to overwrite a manifest another device changed', async () => {
    const t = dropboxTransport();
    expect(await t.readManifest()).toBeNull();
    const rev = await t.writeManifest(emptyManifest(), null);
    await expect(t.writeManifest(emptyManifest(), null)).rejects.toBeInstanceOf(SyncConflictError);
    const rev2 = await t.writeManifest(emptyManifest(), rev);
    await expect(t.writeManifest(emptyManifest(), rev)).rejects.toBeInstanceOf(SyncConflictError);
    expect((await t.readManifest())?.rev).toBe(rev2);
  });

  it('renews an expired sign-in with the refresh token, once', async () => {
    dbx.tokens.clear();
    const t = dropboxTransport();
    expect(await t.readManifest()).toBeNull();
    expect(dbx.requests).toContain('POST /oauth2/token');
    const stored = JSON.parse(localStorage.getItem('folio-oauth-token-v2-dropbox')!);
    expect(dbx.tokens.has(stored.token)).toBe(true);
  });

  it('asks to sign in again when the refresh token was revoked', async () => {
    dbx.tokens.clear();
    dbx.refreshTokens.clear();
    await expect(dropboxTransport().readManifest()).rejects.toBeInstanceOf(SyncAuthError);
    expect(localStorage.getItem('folio-oauth-refresh-v1-dropbox')).toBeNull();
  });

  it('lists every PDF across pages', async () => {
    dbx.pageSize = 2;
    const t = dropboxTransport();
    for (let i = 0; i < 5; i++) await t.writePdf(`fp:${i}`, new Uint8Array([i]));
    const list = await t.listPdfs();
    expect(list.size).toBe(5);
    expect(await t.readPdf('fp:3')).toEqual(new Uint8Array([3]));
    await t.deletePdf([...list.keys()][0]);
    await t.deletePdf('pdf-gone.pdf'); // already gone: fine
    expect((await t.listPdfs()).size).toBe(4);
  });

  it('reads a missing score as null and deletes quietly', async () => {
    const t = dropboxTransport();
    expect(await t.readScore('nope')).toBeNull();
    await t.deleteScore('nope');
    expect(await t.listPdfs()).toEqual(new Map());
  });
});

describe('Google Drive transport', () => {
  let drive: FakeDrive;
  beforeEach(() => {
    drive = new FakeDrive();
    vi.stubGlobal('fetch', fakeFetch(drive));
    signIn('google-drive', 'drive-token');
  });

  it('syncs two devices through one Folio Sync folder', async () => {
    await twoDevices(() => googleDriveTransport());
    const folders = [...drive.files.values()].filter((f) => f.name === 'Folio Sync');
    expect(folders).toHaveLength(1);
    const inFolder = [...drive.files.values()].filter((f) => f.parents.includes(folders[0].id));
    expect(inFolder.map((f) => f.name)).toContain('manifest.json');
  });

  it('refuses to overwrite a manifest another device changed', async () => {
    const mine = googleDriveTransport();
    const theirs = googleDriveTransport();
    const rev = await mine.writeManifest(emptyManifest(), null);
    await expect(theirs.writeManifest(emptyManifest(), null)).rejects.toBeInstanceOf(
      SyncConflictError,
    );
    const read = await theirs.readManifest();
    expect(read?.rev).toBe(rev);
    await theirs.writeManifest(emptyManifest(), rev);
    await expect(mine.writeManifest(emptyManifest(), rev)).rejects.toBeInstanceOf(SyncConflictError);
  });

  it('a check with nothing changed asks about one file', async () => {
    const d = new Device();
    d.add('a', 'Berceuse', [1]);
    const first = await runSync(googleDriveTransport(), d, d.baseIo);
    expect(first.rev).toBeTruthy();
    drive.requests = [];
    const quiet = await runSync(googleDriveTransport(), d, d.baseIo, {
      quickCheckRev: first.rev!,
    });
    expect(quiet.unchanged).toBe(true);
    expect(drive.requests).toHaveLength(1);
    expect(drive.requests[0]).toMatch(/^GET \/drive\/v3\/files\/f\d+$/);
    // Another device moved the manifest on: a proper sync follows.
    const other = new Device();
    await runSync(googleDriveTransport(), other, other.baseIo);
    other.edit('a', { title: 'Berceuse, Op. 57' }, 9000);
    await runSync(googleDriveTransport(), other, other.baseIo);
    const got = await runSync(googleDriveTransport(), d, d.baseIo, { quickCheckRev: first.rev! });
    expect(got.received).toBe(1);
    // The manifest moved out of the folder: the check can't vouch for it.
    const manifest = [...drive.files.values()].find((f) => f.name === 'manifest.json')!;
    manifest.parents = ['elsewhere'];
    expect(await googleDriveTransport().manifestRev!()).toBeNull();
  });

  it('asks to sign in again when the hour is up', async () => {
    drive.tokens.clear();
    await expect(googleDriveTransport().readManifest()).rejects.toBeInstanceOf(SyncAuthError);
    localStorage.removeItem('folio-oauth-token-v2-google-drive');
    await expect(googleDriveTransport().readManifest()).rejects.toBeInstanceOf(SyncAuthError);
  });

  it('reads the folder across pages', async () => {
    drive.pageSize = 2;
    const t = googleDriveTransport();
    for (let i = 0; i < 5; i++) await t.writePdf(`fp:${i}`, new Uint8Array([i]));
    const fresh = googleDriveTransport();
    expect((await fresh.listPdfs()).size).toBe(5);
    expect(await fresh.readPdf('fp:4')).toEqual(new Uint8Array([4]));
  });

  it('a PDF whose upload was cut off is sent again, and never saved as a blank score', async () => {
    const ipad = new Device();
    ipad.add('a', 'Berceuse', [1, 2, 3]);
    drive.dropUpload = (name) => name.startsWith('pdf-');
    expect(await runSync(googleDriveTransport(), ipad, ipad.baseIo)).toMatchObject({ sent: 0, failed: 1 });
    drive.dropUpload = null;
    expect(await runSync(googleDriveTransport(), ipad, ipad.baseIo)).toMatchObject({ sent: 1, failed: 0 });
    const laptop = new Device();
    await runSync(googleDriveTransport(), laptop, laptop.baseIo);
    expect(laptop.pdfBytes.get('a')).toEqual(new Uint8Array([1, 2, 3]));
    // Into the file that was left empty, not a second one beside it.
    expect(drive.names().filter((n) => n.startsWith('pdf-'))).toHaveLength(1);
  });

  it('sync goes on after the very first list of scores was cut off', async () => {
    const ipad = new Device();
    ipad.add('a', 'Berceuse', [1, 2, 3]);
    ipad.tags.push('Romantic');
    drive.dropUpload = (name) => name === 'manifest.json';
    await expect(runSync(googleDriveTransport(), ipad, ipad.baseIo)).rejects.toThrow();
    drive.dropUpload = null;
    expect(await runSync(googleDriveTransport(), ipad, ipad.baseIo)).toMatchObject({ sent: 1, failed: 0 });
    const laptop = new Device();
    await runSync(googleDriveTransport(), laptop, laptop.baseIo);
    expect(laptop.titles()).toEqual(['Berceuse']);
    expect(laptop.tags).toEqual(['Romantic']);
    expect(drive.names().filter((n) => n === 'manifest.json')).toHaveLength(1);
  });

  it('a file with content is used before an empty one of the same name', async () => {
    const t = googleDriveTransport();
    await t.writePdf('fp:1', new Uint8Array([1]));
    const full = [...drive.files.values()].find((f) => f.name.startsWith('pdf-'))!;
    drive.files.set('older', { ...full, id: 'older', bytes: new Uint8Array(), createdTime: 0 });
    expect(await googleDriveTransport().readPdf('fp:1')).toEqual(new Uint8Array([1]));
  });

  it('finds a file another device wrote after this run read the folder', async () => {
    const reader = googleDriveTransport();
    expect(await reader.readScore('x')).toBeNull(); // reads the folder
    const writer = googleDriveTransport();
    await writer.writeScore('x', {
      v: MANIFEST_VERSION,
      doc: { title: 'Late' } as never,
      t: 1,
    });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 10_000);
    expect((await reader.readScore('x'))?.doc.title).toBe('Late');
    expect(drive.names()).toContain(scoreFileName('x'));
  });
});

// The sync controller: when it syncs, and that a check with nothing to do stays one small
// request. The device's database is an in-memory stand-in that stamps and announces saves
// the way storage/db does; the cloud is the fake Dropbox.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaylistRecord, ScoreRecord } from '../../types/score';
import { FakeDropbox, fakeFetch } from './fakeClouds';
import { makeScore } from './syncTestKit';

const mem = vi.hoisted(() => ({
  scores: new Map<string, ScoreRecord>(),
  pdfs: new Map<string, Uint8Array>(),
  playlists: new Map<string, PlaylistRecord>(),
  listeners: new Set<(c: { scoreIds?: string[]; playlists?: boolean }) => void>(),
  emptyPdf: new Set<(id: string) => void>(),
  listed: 0,
}));

vi.mock('../../storage/db', () => {
  const announce = (fromSync: boolean | undefined, c: { scoreIds?: string[]; playlists?: boolean }) => {
    if (!fromSync) for (const fn of mem.listeners) fn(c);
  };
  const put = (s: ScoreRecord, fromSync?: boolean) => {
    const { thumbnailDataUrl: _t, ...rest } = s;
    mem.scores.set(s.id, structuredClone(fromSync ? rest : { ...rest, updatedAt: Date.now() }));
  };
  return {
    listScores: async () => {
      mem.listed++;
      return [...mem.scores.values()].map((s) => structuredClone(s));
    },
    getScore: async (id: string) => structuredClone(mem.scores.get(id)),
    getScorePdf: async (id: string) => {
      const pdf = mem.pdfs.get(id)?.slice() ?? null;
      if (pdf?.length !== 0) return pdf;
      for (const fn of mem.emptyPdf) fn(id);
      return null;
    },
    onEmptyPdf: (fn: (id: string) => void) => {
      mem.emptyPdf.add(fn);
      return () => mem.emptyPdf.delete(fn);
    },
    loadThumbnail: async () => null,
    saveScoreWithPdf: async (s: ScoreRecord, pdf: Uint8Array, o?: { fromSync?: boolean }) => {
      put(s, o?.fromSync);
      mem.pdfs.set(s.id, pdf.slice());
      announce(o?.fromSync, { scoreIds: [s.id] });
    },
    updateScoreMeta: async (s: ScoreRecord, o?: { fromSync?: boolean }) => {
      put(s, o?.fromSync);
      announce(o?.fromSync, { scoreIds: [s.id] });
    },
    deleteScore: async (id: string, o?: { fromSync?: boolean }) => {
      mem.scores.delete(id);
      mem.pdfs.delete(id);
      announce(o?.fromSync, { scoreIds: [id] });
    },
    setScorePdfHash: async (id: string, h: string) => {
      const s = mem.scores.get(id);
      if (s) s.pdfHash = h;
    },
    listPlaylists: async () => [...mem.playlists.values()].map((p) => ({ ...p })),
    savePlaylist: async (p: PlaylistRecord, o?: { fromSync?: boolean }) => {
      mem.playlists.set(p.id, { ...p });
      announce(o?.fromSync, { playlists: true });
    },
    deletePlaylist: async (id: string, o?: { fromSync?: boolean }) => {
      mem.playlists.delete(id);
      announce(o?.fromSync, { playlists: true });
    },
    onLocalLibraryChange: (fn: (c: { scoreIds?: string[]; playlists?: boolean }) => void) => {
      mem.listeners.add(fn);
      return () => mem.listeners.delete(fn);
    },
  };
});

vi.mock('idb', () => {
  const store = new Map<string, unknown>();
  const db = {
    get: async (_s: string, k: string) => store.get(k),
    delete: async () => undefined,
    transaction: () => {
      const tx = {
        store: {
          put: async (v: unknown, k: string) => void store.set(k, v),
          delete: async (k: string) => void store.delete(k),
        },
        done: Promise.resolve(),
      };
      return tx;
    },
  };
  return { openDB: async () => db };
});

vi.mock('../duplicates', () => ({
  fingerprintPdf: async (b: Uint8Array) => `fp:${Array.from(b).join('.')}`,
}));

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

let dbx: FakeDropbox;
const docListeners = new Map<string, () => void>();
const page = { visibilityState: 'visible' as 'visible' | 'hidden' };

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 5, 1) });
  vi.resetModules();
  mem.scores.clear();
  mem.pdfs.clear();
  mem.playlists.clear();
  mem.listeners.clear();
  mem.emptyPdf.clear();
  mem.listed = 0;
  docListeners.clear();
  page.visibilityState = 'visible';
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
  vi.stubGlobal('document', {
    get visibilityState() {
      return page.visibilityState;
    },
    addEventListener: (t: string, fn: () => void) => docListeners.set(t, fn),
    removeEventListener: (t: string) => docListeners.delete(t),
  });
  dbx = new FakeDropbox();
  vi.stubGlobal('fetch', fakeFetch(dbx));
  localStorage.setItem(
    'folio-oauth-token-v2-dropbox',
    JSON.stringify({ token: 'dbx-token', expiresAt: Date.now() + 10 * 3_600_000 }),
  );
  mem.scores.set('a', makeScore('a', 'Berceuse', { updatedAt: Date.now() - 60_000 }));
  mem.pdfs.set('a', new Uint8Array([1, 2]));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A fresh controller, as when the app opens. */
async function openApp() {
  const { librarySync } = await import('./librarySync');
  librarySync.start(() => undefined);
  return librarySync;
}

async function settle(sync: Awaited<ReturnType<typeof openApp>>) {
  for (let i = 0; i < 200; i++) {
    await vi.advanceTimersByTimeAsync(100);
    if (sync.getState().state !== 'syncing') break;
  }
  await vi.advanceTimersByTimeAsync(100);
}

describe('library sync controller', () => {
  it('after a sync, a check with nothing changed is one request and reads nothing here', async () => {
    let sync = await openApp();
    sync.enable('dropbox');
    await settle(sync);
    expect(sync.getState()).toMatchObject({ state: 'idle', failed: 0 });
    expect(dbx.names()).toContain('/Folio Sync/manifest.json');
    sync.dispose();

    // The app opens again later.
    dbx.requests = [];
    mem.listed = 0;
    sync = await openApp();
    await vi.advanceTimersByTimeAsync(2_000);
    await settle(sync);
    expect(dbx.requests).toEqual(['POST /2/files/get_metadata']);
    expect(mem.listed).toBe(0);
    expect(sync.getState()).toMatchObject({ state: 'idle' });
    sync.dispose();
  });

  it('turning a page costs no request; an edit syncs; an edit left unsent survives a restart', async () => {
    let sync = await openApp();
    sync.enable('dropbox');
    await settle(sync);
    const { updateScoreMeta } = await import('../../storage/db');

    // A page turn saves the score, but nothing sync carries changed.
    dbx.requests = [];
    await updateScoreMeta({ ...mem.scores.get('a')!, lastCursor: 3 });
    await vi.advanceTimersByTimeAsync(10_000);
    await settle(sync);
    expect(dbx.requests).toEqual([]);

    // A real edit is sent a few seconds later.
    await updateScoreMeta({ ...mem.scores.get('a')!, favorite: true });
    await vi.advanceTimersByTimeAsync(10_000);
    await settle(sync);
    expect(dbx.requests).toContain('POST /2/files/upload');

    // An edit, then the app closes before sync ran: the next start syncs properly.
    await updateScoreMeta({ ...mem.scores.get('a')!, title: 'Berceuse, Op. 57' });
    sync.dispose();
    dbx.requests = [];
    sync = await openApp();
    await vi.advanceTimersByTimeAsync(2_000);
    await settle(sync);
    expect(dbx.requests).toContain('POST /2/files/upload');
    expect(dbx.requests).not.toContain('POST /2/files/get_metadata');
    sync.dispose();
  });

  it('a score whose PDF is empty on this device gets it from the cloud', async () => {
    const sync = await openApp();
    sync.enable('dropbox');
    await settle(sync);
    mem.pdfs.set('a', new Uint8Array());
    const { getScorePdf } = await import('../../storage/db');
    expect(await getScorePdf('a')).toBeNull(); // as opening the score does
    await vi.advanceTimersByTimeAsync(100);
    await settle(sync);
    expect(mem.pdfs.get('a')).toEqual(new Uint8Array([1, 2]));
    expect(sync.getState()).toMatchObject({ state: 'idle', failed: 0 });
    sync.dispose();
  });

  it('Sync now pressed during a check still syncs properly afterwards', async () => {
    const sync = await openApp();
    sync.enable('dropbox');
    await settle(sync);
    dbx.requests = [];
    sync.syncNow();
    sync.syncNow();
    await settle(sync);
    expect(dbx.requests.filter((r) => r === 'POST /2/files/download')).toHaveLength(2);
    sync.dispose();
  });

  it('a new tag makes the next check a proper sync', async () => {
    let sync = await openApp();
    sync.enable('dropbox');
    await settle(sync);
    sync.dispose();
    const { rememberUserTags } = await import('../../storage/tagLibrary');
    rememberUserTags(['Romantic']);
    dbx.requests = [];
    sync = await openApp();
    await vi.advanceTimersByTimeAsync(2_000);
    await settle(sync);
    expect(dbx.requests).toContain('POST /2/files/upload');
    sync.dispose();
  });

  it('checks every 5 minutes only while on screen and while sync is on', async () => {
    const sync = await openApp();
    sync.enable('dropbox');
    await settle(sync);
    dbx.requests = [];
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 100);
    await settle(sync);
    expect(dbx.requests).toEqual(['POST /2/files/get_metadata']);

    page.visibilityState = 'hidden';
    docListeners.get('visibilitychange')?.();
    dbx.requests = [];
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(dbx.requests).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    page.visibilityState = 'visible';
    docListeners.get('visibilitychange')?.();
    sync.disable();
    expect(vi.getTimerCount()).toBe(0);
    sync.dispose();
  });
});

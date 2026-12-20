// Keeps this device's library in step with a "Folio Sync" folder in the user's Dropbox or
// Google Drive. Decides when to sync and keeps it cheap:
//   - shortly after the app opens, and when it comes back to the front (at most once a minute)
//   - a few seconds after an edit, but only when the edit changed something sync carries
//     (turning a page saves the score too, and that alone never costs a network call)
//   - every 5 minutes while the app is on screen, and when the device comes back online
// Only one tab syncs at a time (Web Locks), and nothing runs while the app is hidden.

import {
  deletePlaylist,
  deleteScore,
  getScore,
  getScorePdf,
  listPlaylists,
  listScores,
  loadThumbnail,
  onLocalLibraryChange,
  saveScoreWithPdf,
  savePlaylist,
  setScorePdfHash,
  updateScoreMeta,
} from '../../storage/db';
import { openDB, type IDBPDatabase } from 'idb';
import { getUserTagLibrary, rememberUserTags } from '../../storage/tagLibrary';
import { isCloudConnected, type CloudProvider } from '../cloudStorage';
import { fingerprintPdf } from '../duplicates';
import { emptyBase, scoreHash, type SyncBase, type SyncScoreDoc } from './syncCore';
import {
  SyncAuthError,
  runSync,
  type BaseIo,
  type LocalStore,
  type SyncProgress,
  type SyncResult,
} from './syncEngine';
import { syncTransportFor } from './syncTransports';

const CONFIG_KEY = 'folio-sync-config-v1';
const BASE_PREFIX = 'folio-sync-base-v1:';
const LOCK_NAME = 'folio-library-sync';

const START_DELAY_MS = 1_500;
const EDIT_DELAY_MS = 6_000;
const VISIBLE_RECHECK_MS = 60_000;
const INTERVAL_MS = 5 * 60_000;
const GC_EVERY_MS = 24 * 60 * 60_000;
const GC_AGE_MS = 2 * 24 * 60 * 60_000;

export type LibrarySyncState =
  | { state: 'off' }
  | { state: 'idle'; provider: CloudProvider; lastSyncAt: number | null; failed: number }
  | { state: 'syncing'; provider: CloudProvider; progress: SyncProgress | null; lastSyncAt: number | null }
  | { state: 'signin'; provider: CloudProvider; lastSyncAt: number | null }
  | { state: 'error'; provider: CloudProvider; message: string; lastSyncAt: number | null };

interface SyncConfig {
  provider: CloudProvider;
  lastSyncAt?: number;
  lastGcAt?: number;
}

function readConfig(): SyncConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SyncConfig;
    return parsed.provider === 'dropbox' || parsed.provider === 'google-drive' ? parsed : null;
  } catch {
    return null;
  }
}

function writeConfig(config: SyncConfig | null): void {
  try {
    if (config) localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    else localStorage.removeItem(CONFIG_KEY);
  } catch {
    // Ignore
  }
}

// Each score as of the last sync, so a score edited on two devices merges item by item.
// Its own small database, keyed `${provider}:${score id}`; read only when merging.
let baseDocsDb: Promise<IDBPDatabase> | null = null;
function getBaseDocsDb(): Promise<IDBPDatabase> {
  baseDocsDb ??= openDB('folio-sync-base', 1, {
    upgrade(db) {
      db.createObjectStore('docs');
    },
  });
  return baseDocsDb;
}

/** Forgets the remembered versions for one provider. */
async function clearBaseDocs(provider: CloudProvider): Promise<void> {
  try {
    const db = await getBaseDocsDb();
    await db.delete('docs', IDBKeyRange.bound(`${provider}:`, `${provider}:\uffff`));
  } catch {
    // Ignore: a stale copy is never used (its fingerprint won't match the base).
  }
}

function baseIoFor(provider: CloudProvider): BaseIo {
  const key = `${BASE_PREFIX}${provider}`;
  return {
    async loadDoc(id: string): Promise<SyncScoreDoc | null> {
      const db = await getBaseDocsDb();
      return ((await db.get('docs', `${provider}:${id}`)) as SyncScoreDoc | undefined) ?? null;
    },
    async saveDocs(docs: Map<string, SyncScoreDoc | null>): Promise<void> {
      const db = await getBaseDocsDb();
      const tx = db.transaction('docs', 'readwrite');
      for (const [id, doc] of docs) {
        if (doc) void tx.store.put(doc, `${provider}:${id}`);
        else void tx.store.delete(`${provider}:${id}`);
      }
      await tx.done;
    },
    load(): SyncBase {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw) as SyncBase;
          if (parsed && parsed.scores && parsed.playlists) return parsed;
        }
      } catch {
        // Ignore
      }
      return emptyBase();
    },
    save(base: SyncBase): void {
      try {
        localStorage.setItem(key, JSON.stringify(base));
      } catch {
        // Ignore: the next sync redoes the work, it doesn't lose any.
      }
    },
  };
}

/** The app's library, as sync sees it. Saves made here don't announce themselves. */
export const deviceLibrary: LocalStore = {
  listScores,
  getPdf: getScorePdf,
  getThumb: loadThumbnail,
  saveScore: (score, pdf) =>
    pdf
      ? saveScoreWithPdf(score, pdf, { fromSync: true })
      : updateScoreMeta(score, { fromSync: true }),
  deleteScore: (id) => deleteScore(id, { fromSync: true }),
  setPdfHash: setScorePdfHash,
  fingerprint: fingerprintPdf,
  listPlaylists,
  savePlaylist: (p) => savePlaylist(p, { fromSync: true }),
  deletePlaylist: (id) => deletePlaylist(id, { fromSync: true }),
  getTags: () => getUserTagLibrary([]),
  addTags: (tags) => {
    rememberUserTags(tags);
  },
};

type Listener = () => void;

class LibrarySync {
  private status: LibrarySyncState;
  private listeners = new Set<Listener>();
  private onLibraryChanged: (() => void) | null = null;
  private started = false;
  private running = false;
  private again = false;
  private abort: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private lastCheckAt = 0;
  private dirtyScores = new Set<string>();
  private dirtyPlaylists = false;
  private stopListening: (() => void) | null = null;

  constructor() {
    const config = readConfig();
    this.status = config
      ? { state: 'idle', provider: config.provider, lastSyncAt: config.lastSyncAt ?? null, failed: 0 }
      : { state: 'off' };
  }

  getState = (): LibrarySyncState => this.status;

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private set(next: LibrarySyncState): void {
    this.status = next;
    for (const fn of this.listeners) fn();
  }

  /** Starts watching for changes once the library has loaded. */
  start(onLibraryChanged: () => void): () => void {
    this.onLibraryChanged = onLibraryChanged;
    if (!this.started) {
      this.started = true;
      this.stopListening = onLocalLibraryChange((change) => {
        if (!readConfig()) return;
        for (const id of change.scoreIds ?? []) this.dirtyScores.add(id);
        if (change.playlists) this.dirtyPlaylists = true;
        this.schedule(EDIT_DELAY_MS, 'edit');
      });
      document.addEventListener('visibilitychange', this.onVisibility);
      window.addEventListener('online', this.onOnline);
      window.addEventListener('folio-cloud-signin', this.onSignIn);
      this.interval = setInterval(() => {
        if (document.visibilityState === 'visible') this.request('timer');
      }, INTERVAL_MS);
      if (readConfig()) this.schedule(START_DELAY_MS, 'start');
    }
    return () => {
      if (this.onLibraryChanged === onLibraryChanged) this.onLibraryChanged = null;
    };
  }

  /** Stops everything (tests). */
  dispose(): void {
    this.stopListening?.();
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('folio-cloud-signin', this.onSignIn);
    if (this.interval) clearInterval(this.interval);
    if (this.timer) clearTimeout(this.timer);
    this.abort?.abort();
    this.started = false;
  }

  private onVisibility = () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - this.lastCheckAt > VISIBLE_RECHECK_MS) this.request('visible');
  };

  private onOnline = () => this.request('online');

  private onSignIn = () => this.request('signin');

  private schedule(ms: number, why: 'start' | 'edit'): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.request(why);
    }, ms);
  }

  /** Turns sync on with this provider and syncs straight away. */
  enable(provider: CloudProvider): void {
    const current = readConfig();
    if (current?.provider !== provider) {
      this.abort?.abort();
      if (current) {
        localStorage.removeItem(`${BASE_PREFIX}${current.provider}`);
        void clearBaseDocs(current.provider);
      }
      void clearBaseDocs(provider);
    }
    writeConfig({ provider, lastSyncAt: current?.provider === provider ? current.lastSyncAt : undefined });
    this.set({ state: 'idle', provider, lastSyncAt: null, failed: 0 });
    void this.request('manual');
  }

  /**
   * Turns sync off. What sync knew is forgotten, so turning it on again later matches the
   * libraries up afresh: nothing is deleted because of changes made while it was off.
   */
  disable(): void {
    const current = readConfig();
    this.abort?.abort();
    if (current) {
      localStorage.removeItem(`${BASE_PREFIX}${current.provider}`);
      void clearBaseDocs(current.provider);
    }
    writeConfig(null);
    this.dirtyScores.clear();
    this.dirtyPlaylists = false;
    this.set({ state: 'off' });
  }

  syncNow(): void {
    void this.request('manual');
  }

  /** True when the edits since the last sync changed anything sync carries. */
  private async editsMatter(provider: CloudProvider): Promise<boolean> {
    if (this.dirtyPlaylists) return true;
    const base = baseIoFor(provider).load();
    for (const id of this.dirtyScores) {
      const score = await getScore(id);
      const known = base.scores[id];
      if (!score) {
        if (known !== undefined) return true;
        continue;
      }
      if (known === undefined || scoreHash(score) !== known) return true;
    }
    return false;
  }

  private async request(
    why: 'start' | 'edit' | 'visible' | 'timer' | 'online' | 'signin' | 'manual',
  ): Promise<void> {
    const config = readConfig();
    if (!config) return;
    if (this.running) {
      this.again = true;
      return;
    }
    if (why !== 'manual' && typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!isCloudConnected(config.provider)) {
      this.set({ state: 'signin', provider: config.provider, lastSyncAt: config.lastSyncAt ?? null });
      return;
    }
    if (why === 'edit') {
      const dirty = new Set(this.dirtyScores);
      const matters = await this.editsMatter(config.provider);
      if (!matters) {
        for (const id of dirty) this.dirtyScores.delete(id);
        return;
      }
    }
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks) {
      await locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
        // Another tab is syncing this library right now.
        if (lock) await this.run(config);
      });
    } else {
      await this.run(config);
    }
    if (this.again) {
      this.again = false;
      this.schedule(500, 'edit');
    }
  }

  private async run(config: SyncConfig): Promise<void> {
    const { provider } = config;
    this.running = true;
    this.lastCheckAt = Date.now();
    this.dirtyScores.clear();
    this.dirtyPlaylists = false;
    const abort = new AbortController();
    this.abort = abort;
    this.set({ state: 'syncing', provider, progress: null, lastSyncAt: config.lastSyncAt ?? null });
    const gcDue = Date.now() - (config.lastGcAt ?? 0) > GC_EVERY_MS;
    let result: SyncResult | null = null;
    try {
      result = await runSync(
        syncTransportFor(provider, { signal: abort.signal }),
        deviceLibrary,
        baseIoFor(provider),
        {
          signal: abort.signal,
          pdfCleanupAgeMs: gcDue ? GC_AGE_MS : undefined,
          onProgress: (progress) => {
            if (this.abort === abort) {
              this.set({ state: 'syncing', provider, progress, lastSyncAt: config.lastSyncAt ?? null });
            }
          },
        },
      );
      if (this.abort !== abort || readConfig()?.provider !== provider) return;
      const now = Date.now();
      writeConfig({ provider, lastSyncAt: now, lastGcAt: gcDue ? now : config.lastGcAt });
      this.set({ state: 'idle', provider, lastSyncAt: now, failed: result.failed });
    } catch (err) {
      if (this.abort !== abort || readConfig()?.provider !== provider) return;
      if (err instanceof SyncAuthError) {
        this.set({ state: 'signin', provider, lastSyncAt: config.lastSyncAt ?? null });
      } else {
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        this.set({
          state: 'error',
          provider,
          message: offline
            ? 'Offline. Sync carries on when you are back online.'
            : err instanceof Error && err.name !== 'AbortError'
              ? err.message
              : 'Sync stopped',
          lastSyncAt: config.lastSyncAt ?? null,
        });
      }
    } finally {
      this.running = false;
      if (this.abort === abort) this.abort = null;
      // Some of it may have arrived before a failure, so refresh either way.
      if (result?.changedHere !== false) this.onLibraryChanged?.();
    }
  }
}

export const librarySync = new LibrarySync();

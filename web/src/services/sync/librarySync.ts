// Keeps this device's library in step with a "Folio Sync" folder in the user's Dropbox or
// Google Drive. Decides when to sync and keeps it cheap:
//   - shortly after the app opens, and when it comes back to the front (at most once a minute)
//   - a few seconds after an edit, but only when the edit changed something sync carries
//     (turning a page saves the score too, and that alone never costs a network call)
//   - every 5 minutes while the app is on screen, and when the device comes back online
// Only one tab syncs at a time (Web Locks), and nothing runs while the app is hidden.
// When nothing changed here since the last sync, a check is one small request that asks
// whether the cloud's manifest moved on; the library isn't read or hashed at all.

import {
  deletePlaylist,
  deleteScore,
  getScore,
  getScorePdf,
  listPlaylists,
  listScores,
  loadThumbnail,
  onEmptyPdf,
  onLocalLibraryChange,
  saveScoreWithPdf,
  savePlaylist,
  setScorePdfHash,
  updateScoreMeta,
} from '../../storage/db';
import { openDB, type IDBPDatabase } from 'idb';
import { getUserTagLibrary, rememberUserTags, removeSavedTag } from '../../storage/tagLibrary';
import { isCloudConnected, type CloudProvider } from '../cloudStorage';
import { whenCalm } from '../calm';
import { inUse } from '../checkIn';
import { fingerprintPdf } from '../duplicates';
import {
  cachedScoreHash,
  emptyBase,
  forgetScoreHash,
  hashText,
  type SyncBase,
  type SyncScoreDoc,
} from './syncCore';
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
const DIRTY_KEY = 'folio-sync-dirty-v1';
const LOCK_NAME = 'folio-library-sync';

const START_DELAY_MS = 1_500;
const EDIT_DELAY_MS = 6_000;
const VISIBLE_RECHECK_MS = 60_000;
const INTERVAL_MS = 5 * 60_000;
const GC_EVERY_MS = 24 * 60 * 60_000;
const GC_AGE_MS = 2 * 24 * 60 * 60_000;
/** Progress reaches the screen at most this often (each one re-renders the sync status). */
const PROGRESS_EVERY_MS = 250;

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
  /** The manifest's rev when this device and the cloud last matched (for the quick check). */
  rev?: string;
  /** Fingerprint of the tag list then (tag edits don't announce themselves). */
  tagsKey?: string;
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

/**
 * What this device changed since the last sync. Kept in localStorage, so it survives the app
 * closing before sync ran and is seen by every tab (they share one library).
 */
interface Dirty {
  s: string[];
  p: boolean;
}

function readDirty(): Dirty {
  try {
    const raw = localStorage.getItem(DIRTY_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<Dirty>) : null;
    return { s: Array.isArray(parsed?.s) ? parsed.s : [], p: parsed?.p === true };
  } catch {
    return { s: [], p: false };
  }
}

function writeDirty(d: Dirty): void {
  try {
    if (d.s.length === 0 && !d.p) localStorage.removeItem(DIRTY_KEY);
    else localStorage.setItem(DIRTY_KEY, JSON.stringify(d));
  } catch {
    // Ignore: without it the next sync can't be a quick one (see run).
  }
}

/** Takes these out of the dirty list, keeping anything added since. */
function clearDirty(done: Dirty): void {
  const now = readDirty();
  const gone = new Set(done.s);
  writeDirty({ s: now.s.filter((id) => !gone.has(id)), p: now.p && !done.p });
}

function addDirty(more: Dirty): void {
  const now = readDirty();
  const ids = new Set(now.s);
  let changed = more.p && !now.p;
  for (const id of more.s) {
    if (!ids.has(id)) {
      ids.add(id);
      changed = true;
    }
  }
  // A page turn saves the same score again and again: only a new id is written.
  if (changed) writeDirty({ s: [...ids], p: now.p || more.p });
}

function tagsKey(): string {
  return hashText(getUserTagLibrary([]).join('\n').toLowerCase());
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
  saveScore: (score, pdf) => {
    // Sync sets updatedAt itself, so the remembered hash can't tell this save apart.
    forgetScoreHash(score.id);
    return pdf
      ? saveScoreWithPdf(score, pdf, { fromSync: true })
      : updateScoreMeta(score, { fromSync: true });
  },
  deleteScore: (id) => {
    forgetScoreHash(id);
    return deleteScore(id, { fromSync: true });
  },
  setPdfHash: setScorePdfHash,
  fingerprint: fingerprintPdf,
  listPlaylists,
  savePlaylist: (p) => savePlaylist(p, { fromSync: true }),
  deletePlaylist: (id) => deletePlaylist(id, { fromSync: true }),
  getTags: () => getUserTagLibrary([]),
  addTags: (tags) => {
    rememberUserTags(tags);
  },
  removeTags: (tags) => tags.forEach(removeSavedTag),
  hash: cachedScoreHash,
};

type Listener = () => void;

class LibrarySync {
  private status: LibrarySyncState;
  private listeners = new Set<Listener>();
  private onLibraryChanged: (() => void) | null = null;
  private started = false;
  private running = false;
  /** Asked for during a run: 'manual' (Sync now) is honoured in full afterwards. */
  private again: false | 'edit' | 'manual' = false;
  private abort: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private lastCheckAt = 0;
  private stopListening: (() => void) | null = null;
  /** Scores found with an empty PDF on this device: the next sync fetches it again. */
  private emptyPdfs = new Set<string>();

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
      const stopChanges = onLocalLibraryChange((change) => {
        if (!readConfig()) return;
        addDirty({ s: change.scoreIds ?? [], p: change.playlists === true });
        this.schedule(EDIT_DELAY_MS, 'edit');
      });
      const stopEmpty = onEmptyPdf((id) => {
        if (this.emptyPdfs.has(id) || !readConfig()) return;
        this.emptyPdfs.add(id);
        void this.request('manual');
      });
      this.stopListening = () => {
        stopChanges();
        stopEmpty();
      };
      document.addEventListener('visibilitychange', this.onVisibility);
      window.addEventListener('online', this.onOnline);
      window.addEventListener('folio-cloud-signin', this.onSignIn);
      this.armInterval();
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
    if (this.timer) clearTimeout(this.timer);
    this.abort?.abort();
    this.started = false;
    this.armInterval();
  }

  /** The 5-minute check runs only while sync is on and the app is on screen. */
  private armInterval(): void {
    const want =
      this.started && readConfig() !== null && document.visibilityState === 'visible';
    if (want && !this.interval) {
      this.interval = setInterval(() => {
        // Left alone on the stand: nothing to send, and the next look can wait for a touch.
        if (inUse()) void this.request('timer');
      }, INTERVAL_MS);
    } else if (!want && this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  private onVisibility = () => {
    this.armInterval();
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
    this.armInterval();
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
    writeDirty({ s: [], p: false });
    this.armInterval();
    this.set({ state: 'off' });
  }

  syncNow(): void {
    void this.request('manual');
  }

  /** True when these edits changed anything sync carries. */
  private async editsMatter(provider: CloudProvider, dirty: Dirty): Promise<boolean> {
    if (dirty.p) return true;
    const base = baseIoFor(provider).load();
    for (const id of dirty.s) {
      const score = await getScore(id);
      const known = base.scores[id];
      if (!score) {
        if (known !== undefined) return true;
        continue;
      }
      if (known === undefined || cachedScoreHash(score) !== known) return true;
    }
    return false;
  }

  private async request(
    why: 'start' | 'edit' | 'visible' | 'timer' | 'online' | 'signin' | 'manual',
  ): Promise<void> {
    const config = readConfig();
    if (!config) return;
    if (this.running) {
      this.again = why === 'manual' ? 'manual' : this.again || 'edit';
      return;
    }
    if (why !== 'manual' && typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!isCloudConnected(config.provider)) {
      this.set({ state: 'signin', provider: config.provider, lastSyncAt: config.lastSyncAt ?? null });
      return;
    }
    if (why === 'edit') {
      const dirty = readDirty();
      if (!(await this.editsMatter(config.provider, dirty))) {
        // Only page turns and the like: nothing to send. The last sync's rev still holds.
        clearDirty(dirty);
        return;
      }
    }
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks) {
      await locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
        // Another tab is syncing this library right now.
        if (lock) await this.run(why === 'manual');
      });
    } else {
      await this.run(why === 'manual');
    }
    if (this.again) {
      const next = this.again;
      this.again = false;
      if (next === 'manual') void this.request('manual');
      else this.schedule(500, 'edit');
    }
  }

  private async run(manual: boolean): Promise<void> {
    // Read again inside the lock: another tab may have just synced.
    const config = readConfig();
    if (!config) return;
    const { provider } = config;
    this.running = true;
    this.lastCheckAt = Date.now();
    const abort = new AbortController();
    this.abort = abort;
    const dirty = readDirty();
    let result: SyncResult | null = null;
    let throttle: ReturnType<typeof setTimeout> | null = null;
    try {
      // Nothing changed here since the last sync (page turns don't count): if the cloud
      // hasn't moved either, one small request settles it. Sync now always looks properly.
      const quickCheckRev =
        !manual &&
        config.rev &&
        config.tagsKey === tagsKey() &&
        !(await this.editsMatter(provider, dirty))
          ? config.rev
          : undefined;
      // Until this sync finishes, the old rev no longer stands for this device's library.
      writeConfig({ ...config, rev: undefined });
      clearDirty(dirty);
      if (!quickCheckRev) {
        this.set({ state: 'syncing', provider, progress: null, lastSyncAt: config.lastSyncAt ?? null });
      }
      const gcDue = Date.now() - (config.lastGcAt ?? 0) > GC_EVERY_MS;
      let shownAt = 0;
      let shownPhase = '';
      let latest: SyncProgress | null = null;
      const show = () => {
        throttle = null;
        if (this.abort !== abort || !latest) return;
        shownAt = performance.now();
        shownPhase = latest.phase;
        this.set({ state: 'syncing', provider, progress: latest, lastSyncAt: config.lastSyncAt ?? null });
      };
      const fetchPdfs = new Set(this.emptyPdfs);
      result = await runSync(
        syncTransportFor(provider, { signal: abort.signal }),
        deviceLibrary,
        baseIoFor(provider),
        {
          signal: abort.signal,
          pdfCleanupAgeMs: gcDue ? GC_AGE_MS : undefined,
          quickCheckRev: fetchPdfs.size > 0 ? undefined : quickCheckRev,
          fetchPdfs,
          pause: () => whenCalm(300, 5000),
          onProgress: (progress) => {
            // The quick check stays quiet: nothing on screen changes for it.
            if (quickCheckRev && progress.phase === 'checking') return;
            latest = progress;
            const wait = PROGRESS_EVERY_MS - (performance.now() - shownAt);
            if (progress.phase !== shownPhase || wait <= 0) {
              if (throttle) clearTimeout(throttle);
              show();
            } else {
              throttle ??= setTimeout(show, wait);
            }
          },
        },
      );
      if (result.failed === 0) for (const id of fetchPdfs) this.emptyPdfs.delete(id);
      if (this.abort !== abort || readConfig()?.provider !== provider) return;
      const now = Date.now();
      writeConfig({
        provider,
        lastSyncAt: now,
        lastGcAt: gcDue && !result.unchanged ? now : config.lastGcAt,
        // Anything that failed is tried again next time, so the next check must look.
        rev: result.failed === 0 && result.rev ? result.rev : undefined,
        tagsKey: tagsKey(),
      });
      this.set({ state: 'idle', provider, lastSyncAt: now, failed: result.failed });
    } catch (err) {
      // What this sync was going to send is still to send.
      addDirty(dirty);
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
      if (throttle) clearTimeout(throttle);
      this.running = false;
      if (this.abort === abort) this.abort = null;
      // Some of it may have arrived before a failure, so refresh either way.
      if (result?.changedHere !== false) void whenCalm(300, 5000).then(() => this.onLibraryChanged?.());
    }
  }
}

export const librarySync = new LibrarySync();

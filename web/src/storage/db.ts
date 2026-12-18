import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { cleanDetails } from '../services/scoreDetails';
import {
  clampFlipStep,
  DEFAULT_SETTINGS,
  type AppSettings,
  type PlaylistRecord,
  type ScoreRecord,
} from '../types/score';

export interface CachedPageRecord {
  /** Composite key: `${scoreId}:${pageNumber}` */
  key: string;
  scoreId: string;
  pageNumber: number;
  width: number;
  height: number;
  aspectRatio: number;
  blob: Blob;
  updatedAt: number;
}

interface FolioDB extends DBSchema {
  scores: {
    key: string;
    value: ScoreRecord;
    indexes: { 'by-last-opened': number };
  };
  pdfs: {
    key: string;
    value: ArrayBuffer;
  };
  playlists: {
    key: string;
    value: PlaylistRecord;
  };
}

export interface CachedThumbRecord {
  /** Composite key: `${scoreId}:${pageNumber}` */
  key: string;
  scoreId: string;
  pageNumber: number;
  pxWidth: number;
  blob: Blob;
  updatedAt: number;
}

interface PageCacheDB extends DBSchema {
  pageCache: {
    key: string;
    value: CachedPageRecord;
    indexes: { 'by-score': string; 'by-updated': number };
  };
}

interface ThumbCacheDB extends DBSchema {
  thumbCache: {
    key: string;
    value: CachedThumbRecord;
    indexes: { 'by-score': string; 'by-updated': number };
  };
}

let dbPromise: Promise<IDBPDatabase<FolioDB>> | null = null;
let pageCacheDbPromise: Promise<IDBPDatabase<PageCacheDB>> | null = null;
let thumbCacheDbPromise: Promise<IDBPDatabase<ThumbCacheDB>> | null = null;

async function openFolioDb(): Promise<IDBPDatabase<FolioDB>> {
  const blocking = (
    _currentVersion: number,
    _blockedVersion: number | null,
    event: IDBVersionChangeEvent,
  ) => {
    (event.target as IDBDatabase | null)?.close();
    dbPromise = null;
  };
  try {
    return await openDB<FolioDB>('folio-sheet-music-v1', 2, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) {
          const store = db.createObjectStore('scores', { keyPath: 'id' });
          store.createIndex('by-last-opened', 'lastOpenedAt');
          db.createObjectStore('pdfs');
        }
        if (oldVersion < 2) {
          if (!db.objectStoreNames.contains('playlists')) {
            db.createObjectStore('playlists', { keyPath: 'id' });
          }
        }
      },
      blocking,
    });
  } catch (err) {
    // If a browser profile was already upgraded to v3+, open cleanly at its current version
    if ((err as DOMException)?.name === 'VersionError') {
      return openDB<FolioDB>('folio-sheet-music-v1', undefined, { blocking });
    }
    throw err;
  }
}

function getDb(): Promise<IDBPDatabase<FolioDB>> {
  if (!dbPromise) {
    dbPromise = openFolioDb().catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

/**
 * Dedicated database for pre-rendered page bitmaps so it never triggers a version
 * upgrade block against existing open tabs holding `folio-sheet-music-v1`.
 */
function getPageCacheDb(): Promise<IDBPDatabase<PageCacheDB>> {
  if (!pageCacheDbPromise) {
    pageCacheDbPromise = openDB<PageCacheDB>('folio-page-cache-v1', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('pageCache')) {
          const pc = db.createObjectStore('pageCache', { keyPath: 'key' });
          pc.createIndex('by-score', 'scoreId');
          pc.createIndex('by-updated', 'updatedAt');
        }
      },
      blocking(_currentVersion, _blockedVersion, event) {
        (event.target as IDBDatabase | null)?.close();
        pageCacheDbPromise = null;
      },
    });
  }
  return pageCacheDbPromise;
}

function getThumbCacheDb(): Promise<IDBPDatabase<ThumbCacheDB>> {
  if (!thumbCacheDbPromise) {
    thumbCacheDbPromise = openDB<ThumbCacheDB>('folio-thumb-cache-v1', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('thumbCache')) {
          const tc = db.createObjectStore('thumbCache', { keyPath: 'key' });
          tc.createIndex('by-score', 'scoreId');
          tc.createIndex('by-updated', 'updatedAt');
        }
      },
      blocking(_currentVersion, _blockedVersion, event) {
        (event.target as IDBDatabase | null)?.close();
        thumbCacheDbPromise = null;
      },
    });
  }
  return thumbCacheDbPromise;
}

export function normalizeScore(raw: ScoreRecord): ScoreRecord {
  const ppv = Math.max(1, Math.min(6, raw.layout?.pagesPerView ?? 1));
  return {
    ...raw,
    composer: raw.composer ?? '',
    arranger: raw.arranger ?? '',
    artist: raw.artist ?? '',
    instrumentation: raw.instrumentation ?? '',
    details: cleanDetails(raw.details),
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    favorite: Boolean(raw.favorite),
    playlistIds: Array.isArray(raw.playlistIds) ? raw.playlistIds : [],
    layout: {
      pagesPerView: ppv,
      flipStep: clampFlipStep(ppv, raw.layout?.flipStep ?? 1),
      orientation: raw.layout?.orientation === 'vertical' ? 'vertical' : 'horizontal',
      flipOrder: raw.layout?.flipOrder ?? null,
    },
    annotations: {
      strokes: raw.annotations?.strokes ?? [],
      stickers: raw.annotations?.stickers ?? [],
      textLabels: Array.isArray(raw.annotations?.textLabels) ? raw.annotations.textLabels : [],
    },
    jumpMarkers: Array.isArray(raw.jumpMarkers) ? raw.jumpMarkers : [],
    annotationsVisible: raw.annotationsVisible ?? true,
    jumpMarkersVisible: raw.jumpMarkersVisible ?? true,
    practiceLog: Array.isArray(raw.practiceLog) ? raw.practiceLog : [],
  };
}

export async function listScores(): Promise<ScoreRecord[]> {
  const db = await getDb();
  const items = await db.getAllFromIndex('scores', 'by-last-opened');
  return items.reverse().map(normalizeScore);
}

export async function getScore(id: string): Promise<ScoreRecord | undefined> {
  const db = await getDb();
  const item = await db.get('scores', id);
  return item ? normalizeScore(item) : undefined;
}

export async function getScorePdf(id: string): Promise<Uint8Array | null> {
  const db = await getDb();
  const buf = await db.get('pdfs', id);
  return buf ? new Uint8Array(buf) : null;
}

export async function saveScoreWithPdf(score: ScoreRecord, pdfBytes: Uint8Array): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['scores', 'pdfs'], 'readwrite');
  const copy = pdfBytes.slice().buffer;
  await Promise.all([
    tx.objectStore('scores').put(normalizeScore(score)),
    tx.objectStore('pdfs').put(copy, score.id),
    tx.done,
  ]);
}

export async function updateScoreMeta(score: ScoreRecord): Promise<void> {
  const db = await getDb();
  await db.put('scores', normalizeScore(score));
}

/** Saves a PDF fingerprint on a score without touching anything else in its record. */
export async function setScorePdfHash(id: string, pdfHash: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('scores', 'readwrite');
  const current = await tx.store.get(id);
  if (current && current.pdfHash !== pdfHash) await tx.store.put({ ...current, pdfHash });
  await tx.done;
}

export async function deleteScore(id: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['scores', 'pdfs'], 'readwrite');
  await Promise.all([
    tx.objectStore('scores').delete(id),
    tx.objectStore('pdfs').delete(id),
    tx.done,
  ]);

  // Clean up cached page bitmaps & overview thumbnails in separate cache DBs
  try {
    const cacheDb = await getPageCacheDb();
    const ctx = cacheDb.transaction('pageCache', 'readwrite');
    const keys = await ctx.objectStore('pageCache').index('by-score').getAllKeys(id);
    await Promise.all([
      ...keys.map((k) => ctx.objectStore('pageCache').delete(k)),
      ctx.done,
    ]);
  } catch {
    // Cache cleanup is best-effort
  }

  try {
    const tDb = await getThumbCacheDb();
    const ttx = tDb.transaction('thumbCache', 'readwrite');
    const tKeys = await ttx.objectStore('thumbCache').index('by-score').getAllKeys(id);
    await Promise.all([
      ...tKeys.map((k) => ttx.objectStore('thumbCache').delete(k)),
      ttx.done,
    ]);
  } catch {
    // Cache cleanup is best-effort
  }
}

const MAX_DISK_CACHED_THUMBS = 2000;
let thumbCacheWritesSincePrune = 0;

/**
 * Fetches ALL cached Spatial Overview thumbnails for a score in a SINGLE IndexedDB
 * index read (~4-12ms even for an 80-page score!).
 */
export async function getScoreThumbnails(scoreId: string): Promise<CachedThumbRecord[]> {
  try {
    const db = await getThumbCacheDb();
    return await db.getAllFromIndex('thumbCache', 'by-score', scoreId);
  } catch {
    return [];
  }
}

export async function putThumbRecord(record: CachedThumbRecord): Promise<void> {
  try {
    const db = await getThumbCacheDb();
    await db.put('thumbCache', record);
    thumbCacheWritesSincePrune++;
    if (thumbCacheWritesSincePrune >= 24) {
      thumbCacheWritesSincePrune = 0;
      const tx = db.transaction('thumbCache', 'readwrite');
      const store = tx.objectStore('thumbCache');
      const total = await store.count();
      if (total > MAX_DISK_CACHED_THUMBS) {
        const excess = total - MAX_DISK_CACHED_THUMBS;
        let cursor = await store.index('by-updated').openCursor();
        let removed = 0;
        while (cursor && removed < excess) {
          await cursor.delete();
          removed++;
          cursor = await cursor.continue();
        }
      }
      await tx.done;
    }
  } catch {
    // Best-effort thumbnail disk cache
  }
}

const MAX_DISK_CACHED_PAGES = 160;
let pageCacheWritesSincePrune = 0;

export async function getCachedPageRecord(
  scoreId: string,
  pageNumber: number,
): Promise<CachedPageRecord | undefined> {
  try {
    const db = await getPageCacheDb();
    return await db.get('pageCache', `${scoreId}:${pageNumber}`);
  } catch {
    return undefined;
  }
}

export async function putCachedPageRecord(record: CachedPageRecord): Promise<void> {
  try {
    const db = await getPageCacheDb();
    await db.put('pageCache', record);
    pageCacheWritesSincePrune++;
    if (pageCacheWritesSincePrune >= 12) {
      pageCacheWritesSincePrune = 0;
      const tx = db.transaction('pageCache', 'readwrite');
      const store = tx.objectStore('pageCache');
      const total = await store.count();
      if (total > MAX_DISK_CACHED_PAGES) {
        const excess = total - MAX_DISK_CACHED_PAGES;
        let cursor = await store.index('by-updated').openCursor();
        let removed = 0;
        while (cursor && removed < excess) {
          await cursor.delete();
          removed++;
          cursor = await cursor.continue();
        }
      }
      await tx.done;
    }
  } catch {
    // Best-effort disk cache
  }
}

export async function listPlaylists(): Promise<PlaylistRecord[]> {
  const db = await getDb();
  const items = await db.getAll('playlists');
  return items.sort((a, b) => a.createdAt - b.createdAt);
}

export async function savePlaylist(playlist: PlaylistRecord): Promise<void> {
  const db = await getDb();
  await db.put('playlists', playlist);
}

export async function deletePlaylist(id: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['playlists', 'scores'], 'readwrite');
  await tx.objectStore('playlists').delete(id);
  const scores = await tx.objectStore('scores').getAll();
  for (const s of scores) {
    if (s.playlistIds?.includes(id)) {
      await tx.objectStore('scores').put({
        ...s,
        playlistIds: s.playlistIds.filter((pid) => pid !== id),
      });
    }
  }
  await tx.done;
}

const SETTINGS_KEY = 'folio-settings-v2';

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      recentLimit:
        typeof parsed.recentLimit === 'number'
          ? Math.max(0, Math.min(30, parsed.recentLimit))
          : DEFAULT_SETTINGS.recentLimit,
      googleClientId: typeof parsed.googleClientId === 'string' ? parsed.googleClientId : '',
      dropboxAppKey: typeof parsed.dropboxAppKey === 'string' ? parsed.dropboxAppKey : '',
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: AppSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

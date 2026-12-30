import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { whenCalm } from '../services/calm';
import { cleanDetails } from '../services/scoreDetails';
import { cleanRecordings, missingRecordings } from '../services/youtube';
import {
  clampFlipStep,
  DEFAULT_SETTINGS,
  type AppSettings,
  type PlaylistRecord,
  type ScoreRecord,
  type ScoreRecording,
} from '../types/score';
import { fromLight, inStep, toLight, type LightRecord } from './lightRecord';
import { ScoreList } from './scoreList';

export interface CachedPageRecord {
  /** Composite key: `${scoreId}:${pageNumber}` */
  key: string;
  scoreId: string;
  pageNumber: number;
  width: number;
  height: number;
  /** How wide the page was drawn before it was shrunk to `width` (missing: `width`). */
  drawnWidth?: number;
  aspectRatio: number;
  blob: Blob;
  updatedAt: number;
  /**
   * PICTURE_CHECK if its picture was looked at as it was saved. Anything else is from an older
   * version, which could save a page as white (see engine/pictureCheck.ts).
   */
  checked?: number | boolean;
}

interface FolioDB extends DBSchema {
  scores: {
    key: string;
    value: ScoreRecord;
    indexes: { 'by-last-opened': number; 'by-updated': number };
  };
  /** A compact copy of each record, written with it (storage/lightRecord.ts). */
  light: { key: string; value: LightRecord };
  pdfs: {
    key: string;
    value: ArrayBuffer;
  };
  playlists: {
    key: string;
    value: PlaylistRecord;
  };
  /**
   * Each score's first-page picture (a data URL), keyed by score id. Kept out of the score
   * records so listing the library reads only the small records: at 1,000 scores the
   * pictures are ~80 MB, the records under 1 MB.
   */
  thumbs: {
    key: string;
    value: string;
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
  /**
   * PICTURE_CHECK if its picture was looked at as it was saved. Anything else is from an older
   * version, which could save a page as white (see engine/pictureCheck.ts).
   */
  checked?: number | boolean;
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

const FOLIO_DB_VERSION = 4;
const FOLIO_STORES = ['scores', 'pdfs', 'playlists', 'thumbs', 'light'] as const;

async function openFolioDb(): Promise<IDBPDatabase<FolioDB>> {
  const blocking = (
    _currentVersion: number,
    _blockedVersion: number | null,
    event: IDBVersionChangeEvent,
  ) => {
    (event.target as IDBDatabase | null)?.close();
    dbPromise = null;
  };
  const open = (version?: number) =>
    openDB<FolioDB>('folio-sheet-music-v1', version, {
      upgrade(db, _oldVersion, _newVersion, tx) {
        // Each store is made if it's missing, whatever version the profile is coming from.
        if (!db.objectStoreNames.contains('scores')) {
          const store = db.createObjectStore('scores', { keyPath: 'id' });
          store.createIndex('by-last-opened', 'lastOpenedAt');
        }
        const scores = tx.objectStore('scores');
        if (!scores.indexNames.contains('by-updated')) scores.createIndex('by-updated', 'updatedAt');
        if (!db.objectStoreNames.contains('light')) db.createObjectStore('light', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('pdfs')) db.createObjectStore('pdfs');
        if (!db.objectStoreNames.contains('playlists')) {
          db.createObjectStore('playlists', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('thumbs')) {
          db.createObjectStore('thumbs');
          void moveThumbnailsOut(tx);
        }
      },
      blocking,
      // iPadOS can close it while Folio is behind another app: the next use opens it again.
      terminated() {
        dbPromise = null;
      },
    });
  try {
    return await open(FOLIO_DB_VERSION);
  } catch (err) {
    if ((err as DOMException)?.name !== 'VersionError') throw err;
    // A profile already past this version (an older build counted higher): open it as it
    // is, and add whatever store it lacks.
    const db = await open();
    if (FOLIO_STORES.every((name) => db.objectStoreNames.contains(name))) return db;
    const next = db.version + 1;
    db.close();
    return open(next);
  }
}

/** Moves each score's picture out of its record into the thumbs store (once, on upgrade). */
async function moveThumbnailsOut(
  tx: IDBPTransaction<FolioDB, (typeof FOLIO_STORES)[number][], 'versionchange'>,
): Promise<void> {
  const thumbs = tx.objectStore('thumbs');
  let cursor = await tx.objectStore('scores').openCursor();
  while (cursor) {
    const { thumbnailDataUrl, ...rest } = cursor.value;
    if (thumbnailDataUrl !== undefined) {
      if (thumbnailDataUrl) void thumbs.put(thumbnailDataUrl, cursor.primaryKey);
      void cursor.update(rest);
    }
    cursor = await cursor.continue();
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
      terminated() {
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
      terminated() {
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
    recordings: cleanRecordings(raw.recordings),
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

/**
 * Every score, most recently opened first, without their pictures (see getThumbnails and
 * peekThumbnail): the records alone read in milliseconds even for thousands of scores.
 */
const scoreList = new ScoreList({
  readLight,
  async readSome(ids) {
    const db = await getDb();
    const tx = db.transaction('scores');
    const found = await Promise.all(ids.map((id) => tx.store.get(id)));
    return found.map((s) => (s ? forList([s])[0] : undefined));
  },
});

/**
 * The library from its compact copies, with the ids that have none. Every record's copy is
 * written with it, so they are the same unless something else saved the record (an older
 * version of Folio in another tab): then all the records are read, and copied again.
 */
async function readLight(): Promise<{ records: ScoreRecord[]; missing: string[] }> {
  const db = await getDb();
  const tx = db.transaction(['scores', 'light']);
  const scores = tx.objectStore('scores');
  const [ids, copies, byUpdated] = await Promise.all([
    scores.getAllKeys(),
    tx.objectStore('light').getAll().catch(() => []),
    scores.indexNames.contains('by-updated') ? scores.index('by-updated').getAllKeys() : null,
  ]);
  const real = new Set(ids);
  // The one saved last is always read itself: saved again, it would keep its place in the
  // order, which is all there is to tell a copy that has fallen behind.
  const last = byUpdated?.at(-1);
  const current = copies.filter((c) => real.has(c.id) && c.id !== last);
  if (!byUpdated || !inStep(copies.filter((c) => real.has(c.id)), byUpdated)) {
    copyLater(ids);
    return { records: [], missing: ids };
  }
  const have = new Set(current.map((c) => c.id));
  const missing = ids.filter((id) => !have.has(id));
  copyLater(missing);
  return { records: current.map(fromLight), missing };
}

/** Records still to be given a compact copy, and any that could not have one. */
const toCopy = new Set<string>();
const uncopied = new Set<string>();
let copying = false;

/** Once the app has settled, a few at a time, each read afresh in the same transaction. */
function copyLater(ids: Iterable<string>): void {
  for (const id of ids) if (!uncopied.has(id)) toCopy.add(id);
  if (copying || toCopy.size === 0 || typeof window === 'undefined') return;
  copying = true;
  const next = () => {
    void whenCalm(1000).then(() => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => void copySome(), { timeout: 5000 });
      else window.setTimeout(() => void copySome(), 200);
    });
  };
  const copySome = async () => {
    const some = [...toCopy].slice(0, 6);
    for (const id of some) toCopy.delete(id);
    try {
      const db = await getDb();
      const tx = db.transaction(['scores', 'light'], 'readwrite');
      for (const id of some) {
        const record = await tx.objectStore('scores').get(id);
        if (record) putLight(tx.objectStore('light'), forList([record])[0]);
      }
      await tx.done;
    } catch {
      // Copies only: without them the records themselves are read
      toCopy.clear();
    }
    if (toCopy.size > 0) next();
    else copying = false;
  };
  window.setTimeout(next, 4000);
}

/** Writes a record's compact copy in the transaction that writes the record. */
function putLight(
  store: {
    put(value: LightRecord): Promise<unknown>;
    delete(key: string): Promise<unknown>;
  },
  record: ScoreRecord,
): Promise<unknown> {
  const light = toLight(record);
  if (!light) uncopied.add(record.id);
  return light ? store.put(light) : store.delete(record.id);
}

function forList(items: ScoreRecord[]): ScoreRecord[] {
  // A picture still inside a record (saved by an older version of the app still open in
  // another tab) moves to the thumbs store now.
  const stray = items.filter((s) => s.thumbnailDataUrl !== undefined);
  if (stray.length > 0) {
    for (const s of stray) rememberThumbnail(s.id, s.thumbnailDataUrl || null);
    void moveStrayThumbnails(stray);
  }
  return items.map((s) => withoutThumbnail(normalizeScore(s)));
}

// Other tabs of Folio on this device hear which scores a save here changed, and tell this one
// about theirs. Without that (very old browsers) the library is read afresh each time.
const otherTabs =
  typeof window !== 'undefined' && typeof BroadcastChannel === 'function'
    ? new BroadcastChannel('folio-scores')
    : null;
if (otherTabs) {
  otherTabs.onmessage = (e: MessageEvent<unknown>) => {
    if (Array.isArray(e.data)) scoreList.changedInAnotherTab(e.data.filter((id) => typeof id === 'string'));
  };
  // Kept aside by the browser and brought back: it may have missed some.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) scoreList.forget();
  });
}

/** A record as it was just written (null: deleted), for the list here and in other tabs. */
function wroteScore(id: string, record: ScoreRecord | null): void {
  if (record) scoreList.saved(record);
  else scoreList.deleted(id);
  otherTabs?.postMessage([id]);
}

export async function listScores(): Promise<ScoreRecord[]> {
  if (!otherTabs) scoreList.forget();
  return scoreList.all();
}

async function moveStrayThumbnails(records: ScoreRecord[]): Promise<void> {
  try {
    const db = await getDb();
    const tx = db.transaction(['scores', 'thumbs'], 'readwrite');
    for (const r of records) {
      const current = await tx.objectStore('scores').get(r.id);
      if (!current || current.thumbnailDataUrl === undefined) continue;
      if (current.thumbnailDataUrl) await tx.objectStore('thumbs').put(current.thumbnailDataUrl, r.id);
      await tx.objectStore('scores').put(withoutThumbnail(current));
    }
    await tx.done;
  } catch {
    // Tidying only: the record still works with its picture inside.
  }
}

function withoutThumbnail(score: ScoreRecord): ScoreRecord {
  if (score.thumbnailDataUrl === undefined) return score;
  const { thumbnailDataUrl: _picture, ...rest } = score;
  return rest;
}

// ── Score pictures ──────────────────────────────────────────────────────────────
// The most recently used pictures stay in memory, so a card that scrolls back into view,
// or a score opened from its card, shows its picture in the same frame.
const THUMB_MEMORY_LIMIT = 300;
const thumbMemory = new Map<string, string | null>();

function rememberThumbnail(id: string, url: string | null): void {
  const before = thumbMemory.get(id);
  thumbMemory.delete(id);
  thumbMemory.set(id, url);
  if (thumbMemory.size > THUMB_MEMORY_LIMIT) {
    thumbMemory.delete(thumbMemory.keys().next().value!);
  }
  // A card already showing this score's picture shows the new one.
  if (before !== undefined && before !== url) {
    for (const fn of thumbWatchers.get(id) ?? []) fn();
  }
}

const thumbWatchers = new Map<string, Set<() => void>>();

/** Calls `fn` whenever a picture of this score already shown is replaced. */
export function watchThumbnail(id: string, fn: () => void): () => void {
  let set = thumbWatchers.get(id);
  if (!set) thumbWatchers.set(id, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0) thumbWatchers.delete(id);
  };
}

/**
 * Replaces a score's cover picture and nothing else: the score itself isn't saved again,
 * so this alone never makes sync send it. Does nothing for a score that isn't in the
 * library (such as a preview).
 */
export async function saveCoverPicture(id: string, url: string): Promise<boolean> {
  const db = await getDb();
  const tx = db.transaction(['scores', 'thumbs'], 'readwrite');
  const exists = (await tx.objectStore('scores').count(id)) > 0;
  if (exists) await tx.objectStore('thumbs').put(url, id);
  await tx.done;
  if (exists) rememberThumbnail(id, url);
  return exists;
}

/**
 * A score's picture if it's in memory: a data URL, null when the score has none, or
 * undefined when it hasn't been read yet (see loadThumbnail).
 */
export function peekThumbnail(id: string): string | null | undefined {
  const url = thumbMemory.get(id);
  if (url !== undefined) rememberThumbnail(id, url);
  return url;
}

let thumbRequests: Map<string, (url: string | null) => void> | null = null;
// Reads under way, so a card asking again joins the read instead of starting another.
const thumbReads = new Map<string, Promise<string | null>>();

/**
 * Reads a score's picture. Requests made together (every card in a frame) are read in one
 * go, in a single transaction.
 */
export function loadThumbnail(id: string): Promise<string | null> {
  const known = peekThumbnail(id);
  if (known !== undefined) return Promise.resolve(known);
  let read = thumbReads.get(id);
  if (!read) {
    read = new Promise<string | null>((resolve) => {
      if (!thumbRequests) {
        thumbRequests = new Map();
        queueMicrotask(readRequestedThumbnails);
      }
      thumbRequests.set(id, resolve);
    });
    thumbReads.set(id, read);
  }
  return read;
}

async function readRequestedThumbnails(): Promise<void> {
  const requests = thumbRequests!;
  thumbRequests = null;
  const ids = [...requests.keys()];
  let found: Map<string, string | null> | null = null;
  try {
    found = await getThumbnails(ids);
  } catch {
    // Not remembered, so it's tried again next time the card is drawn.
  }
  for (const [id, resolve] of requests) {
    thumbReads.delete(id);
    // A picture saved while this read was under way is newer than what was read.
    let url = peekThumbnail(id);
    if (url === undefined && found) {
      url = found.get(id) ?? null;
      rememberThumbnail(id, url);
    }
    resolve(url ?? null);
  }
}

/** Reads the pictures of these scores in one transaction: null for a score without one. */
export async function getThumbnails(ids: string[]): Promise<Map<string, string | null>> {
  const db = await getDb();
  const tx = db.transaction('thumbs');
  const urls = await Promise.all(ids.map((id) => tx.store.get(id)));
  return new Map(ids.map((id, i) => [id, urls[i] ?? null]));
}

export async function getScore(id: string): Promise<ScoreRecord | undefined> {
  const db = await getDb();
  const item = await db.get('scores', id);
  return item ? withoutThumbnail(normalizeScore(item)) : undefined;
}

export async function getScorePdf(id: string): Promise<Uint8Array | null> {
  const db = await getDb();
  const buf = await db.get('pdfs', id);
  if (buf && buf.byteLength === 0) {
    // Received from a sync whose upload had been cut off (older versions kept those).
    for (const fn of emptyPdfListeners) fn(id);
    return null;
  }
  return buf ? new Uint8Array(buf) : null;
}

const emptyPdfListeners = new Set<(id: string) => void>();

/** Calls `fn` when a score's PDF turns out to be empty on this device. Returns a function to stop. */
export function onEmptyPdf(fn: (id: string) => void): () => void {
  emptyPdfListeners.add(fn);
  return () => emptyPdfListeners.delete(fn);
}

// ── Changes, for sync ───────────────────────────────────────────────────────────
// Every save from the app stamps the record and tells the listeners (library sync) that
// something changed. Saves made by sync itself pass `fromSync` and stay quiet.
/** What changed: the scores saved or deleted, or the playlists. */
export interface LocalLibraryChange {
  scoreIds?: string[];
  playlists?: boolean;
}

const changeListeners = new Set<(change: LocalLibraryChange) => void>();

/** Calls `fn` after the library changes on this device. Returns a function to stop. */
export function onLocalLibraryChange(fn: (change: LocalLibraryChange) => void): () => void {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

function announceChange(fromSync: boolean | undefined, change: LocalLibraryChange): void {
  if (fromSync || changeListeners.size === 0) return;
  for (const fn of changeListeners) {
    try {
      fn(change);
    } catch {
      // A listener's failure never blocks a save.
    }
  }
}

function stamped(score: ScoreRecord, fromSync: boolean | undefined): ScoreRecord {
  return fromSync ? score : { ...score, updatedAt: Date.now() };
}

// Each save tells the score list from the moment it is asked for (see ScoreList.writing).
export function saveScoreWithPdf(
  score: ScoreRecord,
  pdfBytes: Uint8Array,
  opts?: { fromSync?: boolean },
): Promise<void> {
  return scoreList.writing(writeScoreWithPdf(score, pdfBytes, opts));
}

async function writeScoreWithPdf(
  score: ScoreRecord,
  pdfBytes: Uint8Array,
  opts?: { fromSync?: boolean },
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['scores', 'light', 'pdfs', 'thumbs'], 'readwrite');
  const copy = pdfBytes.slice().buffer;
  const picture = score.thumbnailDataUrl || null;
  const record = withoutThumbnail(normalizeScore(stamped(score, opts?.fromSync)));
  await Promise.all([
    tx.objectStore('scores').put(record),
    putLight(tx.objectStore('light'), record),
    tx.objectStore('pdfs').put(copy, score.id),
    picture
      ? tx.objectStore('thumbs').put(picture, score.id)
      : tx.objectStore('thumbs').delete(score.id),
    tx.done,
  ]);
  rememberThumbnail(score.id, picture);
  wroteScore(score.id, record);
  announceChange(opts?.fromSync, { scoreIds: [score.id] });
}

/**
 * Saves a score's details. Its picture is saved too when the record carries one; a record
 * without one (as listScores gives them) leaves the saved picture alone.
 */
export function updateScoreMeta(score: ScoreRecord, opts?: { fromSync?: boolean }): Promise<void> {
  return scoreList.writing(writeScoreMeta(score, opts));
}

async function writeScoreMeta(score: ScoreRecord, opts?: { fromSync?: boolean }): Promise<void> {
  const db = await getDb();
  const record = withoutThumbnail(normalizeScore(stamped(score, opts?.fromSync)));
  if (!score.thumbnailDataUrl) {
    const tx = db.transaction(['scores', 'light'], 'readwrite');
    await Promise.all([
      tx.objectStore('scores').put(record),
      putLight(tx.objectStore('light'), record),
      tx.done,
    ]);
    wroteScore(score.id, record);
    announceChange(opts?.fromSync, { scoreIds: [score.id] });
    return;
  }
  const tx = db.transaction(['scores', 'light', 'thumbs'], 'readwrite');
  await Promise.all([
    tx.objectStore('scores').put(record),
    putLight(tx.objectStore('light'), record),
    tx.objectStore('thumbs').put(score.thumbnailDataUrl, score.id),
    tx.done,
  ]);
  rememberThumbnail(score.id, score.thumbnailDataUrl);
  wroteScore(score.id, record);
  announceChange(opts?.fromSync, { scoreIds: [score.id] });
}

/** Saves a PDF fingerprint on a score without touching anything else in its record. */
export function setScorePdfHash(id: string, pdfHash: string): Promise<void> {
  return scoreList.writing(writeScorePdfHash(id, pdfHash));
}

async function writeScorePdfHash(id: string, pdfHash: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['scores', 'light'], 'readwrite');
  const current = await tx.objectStore('scores').get(id);
  const record = current && current.pdfHash !== pdfHash ? { ...current, pdfHash } : null;
  if (record) {
    await tx.objectStore('scores').put(record);
    await putLight(tx.objectStore('light'), forList([record])[0]);
  }
  await tx.done;
  if (record) wroteScore(id, forList([record])[0]);
}

/**
 * Adds the recordings a score doesn't have yet, and changes nothing else in its record. Says
 * whether there were any. Read and written in one go, so a save at the same moment isn't lost.
 */
export function addScoreRecordings(id: string, recordings: ScoreRecording[]): Promise<boolean> {
  return scoreList.writing(writeScoreRecordings(id, recordings));
}

async function writeScoreRecordings(id: string, recordings: ScoreRecording[]): Promise<boolean> {
  const db = await getDb();
  const tx = db.transaction(['scores', 'light'], 'readwrite');
  const current = await tx.objectStore('scores').get(id);
  const have = cleanRecordings(current?.recordings) ?? [];
  const added = current ? missingRecordings(have, recordings) : [];
  const record =
    current && added.length > 0 ? stamped({ ...current, recordings: [...have, ...added] }, false) : null;
  if (record) {
    await tx.objectStore('scores').put(record);
    await putLight(tx.objectStore('light'), forList([record])[0]);
  }
  await tx.done;
  if (!record) return false;
  wroteScore(id, forList([record])[0]);
  announceChange(false, { scoreIds: [id] });
  return true;
}

async function removeScore(id: string, opts?: { fromSync?: boolean }): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['scores', 'light', 'pdfs', 'thumbs'], 'readwrite');
  await Promise.all([
    tx.objectStore('scores').delete(id),
    tx.objectStore('light').delete(id),
    tx.objectStore('pdfs').delete(id),
    tx.objectStore('thumbs').delete(id),
    tx.done,
  ]);
  thumbMemory.delete(id);
  wroteScore(id, null);
  announceChange(opts?.fromSync, { scoreIds: [id] });
}

export async function deleteScore(id: string, opts?: { fromSync?: boolean }): Promise<void> {
  await scoreList.writing(removeScore(id, opts));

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

// Each score keeps only the pages it opens on (see keepOnlyCachedPages), so this is a
// safety cap, not the working limit: 160 used to push out the opening pages of most of
// a 100-score library, and those scores then drew their first page from scratch. Room for the
// opening pages of SCORES_TO_SAVE scores (engine/savingOrder.ts), two pages side by side.
const MAX_DISK_CACHED_PAGES = 1300;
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

/** Which pages are saved, as `${scoreId}:${pageNumber}`, without reading their pictures. */
export async function savedPageKeys(): Promise<Set<string>> {
  try {
    const db = await getPageCacheDb();
    return new Set((await db.getAllKeys('pageCache')).map(String));
  } catch {
    return new Set();
  }
}

/** Drops this score's saved pages other than `keep`: a score only needs the pages it opens on. */
export async function keepOnlyCachedPages(scoreId: string, keep: number[]): Promise<void> {
  try {
    const db = await getPageCacheDb();
    const kept = new Set(keep.map((p) => `${scoreId}:${p}`));
    const tx = db.transaction('pageCache', 'readwrite');
    const keys = await tx.store.index('by-score').getAllKeys(scoreId);
    await Promise.all([
      ...keys.filter((k) => !kept.has(k)).map((k) => tx.store.delete(k)),
      tx.done,
    ]);
  } catch {
    // Best-effort disk cache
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

// When the saved pictures were last cleared. Scores not opened or added since then aren't
// drawn ahead again (App.tsx): clearing them would free nothing for long.
const PICTURES_CLEARED_KEY = 'folio-pictures-cleared-v1';
let picturesCleared: number | null = null;

export function picturesClearedAt(): number {
  if (picturesCleared === null) {
    try {
      picturesCleared = Number(localStorage.getItem(PICTURES_CLEARED_KEY)) || 0;
    } catch {
      picturesCleared = 0;
    }
  }
  return picturesCleared;
}

/** Bytes the saved opening pages and page overview pictures take on this device. */
export async function savedPicturesSize(): Promise<number> {
  let bytes = 0;
  const add = async <R extends { key: string; blob: Blob }>(
    read: (from: IDBKeyRange | undefined, count: number) => Promise<R[]>,
  ) => {
    // A block at a time (the pictures themselves aren't read), so no frame waits for it.
    for (let from: IDBKeyRange | undefined; ; ) {
      const block = await read(from, 200);
      for (const r of block) bytes += r.blob?.size ?? 0;
      if (block.length < 200) return;
      from = IDBKeyRange.lowerBound(block[block.length - 1].key, true);
    }
  };
  const pages = await getPageCacheDb();
  await add((from, count) => pages.getAll('pageCache', from, count));
  const thumbs = await getThumbCacheDb();
  await add((from, count) => thumbs.getAll('thumbCache', from, count));
  return bytes;
}

/** Removes every saved picture. Each score saves its own again the next time it is opened. */
export async function clearSavedPictures(): Promise<void> {
  picturesCleared = Date.now();
  try {
    localStorage.setItem(PICTURES_CLEARED_KEY, String(picturesCleared));
  } catch {
    // Only lasts until Folio is closed, then
  }
  await (await getPageCacheDb()).clear('pageCache');
  await (await getThumbCacheDb()).clear('thumbCache');
}

export async function listPlaylists(): Promise<PlaylistRecord[]> {
  const db = await getDb();
  const items = await db.getAll('playlists');
  return items.sort((a, b) => a.createdAt - b.createdAt);
}

export async function savePlaylist(
  playlist: PlaylistRecord,
  opts?: { fromSync?: boolean },
): Promise<void> {
  const db = await getDb();
  await db.put('playlists', playlist);
  announceChange(opts?.fromSync, { playlists: true });
}

export function deletePlaylist(id: string, opts?: { fromSync?: boolean }): Promise<void> {
  // Asked for before this counts as a save itself, or it would wait for its own end.
  const scores = listScores();
  return scoreList.writing(removePlaylist(id, scores, opts));
}

async function removePlaylist(
  id: string,
  scores: Promise<ScoreRecord[]>,
  opts?: { fromSync?: boolean },
): Promise<void> {
  const db = await getDb();
  const members = (await scores).filter((s) => s.playlistIds.includes(id)).map((s) => s.id);
  const tx = db.transaction(['playlists', 'scores', 'light'], 'readwrite');
  await tx.objectStore('playlists').delete(id);
  // Only the scores in it are read and saved again.
  const written: ScoreRecord[] = [];
  for (const scoreId of members) {
    const s = await tx.objectStore('scores').get(scoreId);
    if (!s?.playlistIds?.includes(id)) continue;
    const record = stamped({ ...s, playlistIds: s.playlistIds.filter((pid) => pid !== id) }, opts?.fromSync);
    await tx.objectStore('scores').put(record);
    await putLight(tx.objectStore('light'), forList([record])[0]);
    written.push(record);
  }
  await tx.done;
  for (const record of written) wroteScore(record.id, forList([record])[0]);
  announceChange(opts?.fromSync, { playlists: true, scoreIds: written.map((s) => s.id) });
}

const SETTINGS_KEY = 'folio-settings-v2';

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const flag = (key: 'markFavorites' | 'markRecent' | 'markLastOpened' | 'markOverview' | 'hideSyncPaused') =>
      typeof parsed[key] === 'boolean' ? parsed[key] : DEFAULT_SETTINGS[key];
    return {
      recentLimit:
        typeof parsed.recentLimit === 'number'
          ? Math.max(0, Math.min(30, parsed.recentLimit))
          : DEFAULT_SETTINGS.recentLimit,
      googleClientId: typeof parsed.googleClientId === 'string' ? parsed.googleClientId : '',
      dropboxAppKey: typeof parsed.dropboxAppKey === 'string' ? parsed.dropboxAppKey : '',
      markFavorites: flag('markFavorites'),
      markRecent: flag('markRecent'),
      markLastOpened: flag('markLastOpened'),
      markOverview: flag('markOverview'),
      markColors: Object.fromEntries(
        Object.entries(parsed.markColors ?? {}).filter(
          ([mark, color]) => /^[lfr]$/.test(mark) && /^#[0-9a-f]{6}$/i.test(String(color)),
        ),
      ),
      hideSyncPaused: flag('hideSyncPaused'),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: AppSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

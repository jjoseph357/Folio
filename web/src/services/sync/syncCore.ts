// Library sync between devices, through the user's own Google Drive or Dropbox.
//
// What is stored, in a "Folio Sync" folder:
//   manifest.json      one small entry per score and playlist: a fingerprint of its content,
//                      when it changed, and (for scores) which PDF it uses
//   s-<score id>.json  a score's details, markings, layout and picture
//   pdf-<hash>.pdf     each distinct PDF once, named by the fingerprint of its bytes
//
// Each device remembers the fingerprints as of its last sync (the "base"). Comparing this
// device, the cloud and the base tells which side changed, so an edit is never overwritten
// by an older copy (a three-way merge). When both sides changed the same score, the two
// versions are merged (syncMerge.ts), so markings made on each device are all kept. A score
// deleted on one device and edited on another is kept.
//
// This file is the pure part: no storage, no network. See syncEngine.ts.

import type { PlaylistRecord, ScoreRecord } from '../../types/score';

export const MANIFEST_VERSION = 1;

export interface ScoreEntry {
  /** Fingerprint of the synced content (see scoreDoc), '' for a deleted score. */
  h: string;
  /** When it changed (ms). */
  t: number;
  /** Fingerprint of its PDF (ScoreRecord.pdfHash). */
  pdf?: string;
  /** Title, so a device joining sync can match scores it already has. */
  n?: string;
  /** Deleted (a tombstone, so other devices delete it too). */
  del?: true;
}

export interface PlaylistEntry {
  h: string;
  t: number;
  /** The playlist itself (small, so it lives in the manifest). */
  rec?: PlaylistRecord;
  del?: true;
}

export interface SyncManifest {
  v: number;
  scores: Record<string, ScoreEntry>;
  playlists: Record<string, PlaylistEntry>;
  /** Saved tags (the suggestions list). Merged by union. */
  tags: string[];
}

/** One score's file in the cloud. */
export interface ScoreFile {
  v: number;
  doc: SyncScoreDoc;
  t: number;
  /** The library picture (a data URL), so other devices needn't draw it again. */
  thumb?: string | null;
}

/** Fingerprints as of this device's last sync. */
export interface SyncBase {
  scores: Record<string, string>;
  playlists: Record<string, string>;
  /** The tag names both sides had, in small letters. Missing until a sync has kept them. */
  tags?: string[];
}

/**
 * The part of a score that syncs: everything except what belongs to one device (where it
 * was left open, when it was last opened, its picture, its save time).
 */
export type SyncScoreDoc = Omit<
  ScoreRecord,
  'lastOpenedAt' | 'lastCursor' | 'thumbnailDataUrl' | 'updatedAt'
>;

export function emptyManifest(): SyncManifest {
  return { v: MANIFEST_VERSION, scores: {}, playlists: {}, tags: [] };
}

export function emptyBase(): SyncBase {
  return { scores: {}, playlists: {} };
}

/** Reads a manifest from JSON, tolerating missing parts. Throws on a newer format. */
export function parseManifest(raw: unknown): SyncManifest {
  const m = (raw ?? {}) as Partial<SyncManifest>;
  if (typeof m.v === 'number' && m.v > MANIFEST_VERSION) {
    throw new Error('This library was synced by a newer version of Folio. Update Folio first.');
  }
  return {
    v: MANIFEST_VERSION,
    scores: m.scores && typeof m.scores === 'object' ? m.scores : {},
    playlists: m.playlists && typeof m.playlists === 'object' ? m.playlists : {},
    tags: Array.isArray(m.tags) ? m.tags.filter((t): t is string => typeof t === 'string') : [],
  };
}

export function scoreDoc(score: ScoreRecord): SyncScoreDoc {
  const {
    lastOpenedAt: _opened,
    lastCursor: _cursor,
    thumbnailDataUrl: _picture,
    updatedAt: _saved,
    ...doc
  } = score;
  return doc;
}

/** JSON with object keys sorted, so equal content always gives the same text. */
// Written for speed (ink is thousands of small objects), but its output must never change:
// every device's sync state is made of these hashes.
export function stableStringify(value: unknown): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    let out = '[';
    for (let i = 0; i < value.length; i++) {
      if (i > 0) out += ',';
      const v: unknown = value[i];
      out += v === undefined ? 'null' : stableStringify(v);
    }
    return out + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length > 1) keys.sort();
  let out = '{';
  for (const k of keys) {
    const v = obj[k];
    if (v === undefined) continue;
    if (out.length > 1) out += ',';
    out += quotedKey(k) + stableStringify(v);
  }
  return out + '}';
}

// The same few keys (x, y, pressure…) come up millions of times.
const keyText = new Map<string, string>();
function quotedKey(k: string): string {
  let q = keyText.get(k);
  if (q === undefined) {
    q = `${JSON.stringify(k)}:`;
    if (keyText.size < 512) keyText.set(k, q);
  }
  return q;
}

/** A fast 53-bit fingerprint of a string (cyrb53), as 14 hex digits. */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return n.toString(16).padStart(14, '0');
}

/**
 * Fingerprint of a score's synced content. The id is left out, so the same score imported
 * on two devices (with different ids) can be recognized as the same.
 */
export function scoreHash(score: ScoreRecord | SyncScoreDoc): string {
  const doc = 'lastCursor' in score ? scoreDoc(score) : score;
  const { id: _id, ...rest } = doc;
  return hashText(stableStringify(rest));
}

// Hashing a score means writing out all its ink, so each hash is kept until the score is
// saved again. Every save from the app stamps updatedAt, and the counts catch two saves in
// the same millisecond; sync's own saves forget the entry (forgetScoreHash).
const hashMemory = new Map<string, { key: string; h: string }>();

function hashKey(s: ScoreRecord): string | null {
  if (!s.updatedAt) return null;
  const a = s.annotations;
  return [
    s.updatedAt,
    s.pdfHash ?? '',
    a?.strokes?.length ?? 0,
    a?.stickers?.length ?? 0,
    a?.textLabels?.length ?? 0,
    s.jumpMarkers?.length ?? 0,
    s.practiceLog?.length ?? 0,
  ].join('|');
}

/** scoreHash, remembered until the score is saved again. */
export function cachedScoreHash(score: ScoreRecord): string {
  const key = hashKey(score);
  if (key === null) return scoreHash(score);
  const known = hashMemory.get(score.id);
  if (known?.key === key) return known.h;
  const h = scoreHash(score);
  hashMemory.set(score.id, { key, h });
  return h;
}

export function forgetScoreHash(id: string): void {
  hashMemory.delete(id);
}

export function playlistHash(p: PlaylistRecord): string {
  const { id: _id, ...rest } = p;
  return hashText(stableStringify(rest));
}

/** What to do with one item. */
export type SyncAction =
  /** Send this device's version to the cloud. */
  | 'push'
  /** Take the cloud's version. */
  | 'pull'
  /** Deleted here: delete it in the cloud too. */
  | 'push-delete'
  /** Deleted in the cloud: delete it here too. */
  | 'pull-delete'
  /** Changed on both sides: merge the two versions and send the result. */
  | 'merge'
  /** Same on both sides: just remember that. */
  | 'adopt'
  /** Gone on both sides: forget it. */
  | 'forget';

export interface PlannedItem {
  id: string;
  action: SyncAction;
}

interface Side {
  h: string;
  t: number;
}

/**
 * Decides, for every item on either side, what sync does. `local` holds the items on this
 * device, `remote` the cloud's entries (tombstones included), `base` the fingerprints as of
 * the last sync. Items with nothing to do are left out. An item changed on both sides is
 * merged, or with `bothChanged: 'newer'` (playlists) the newer version wins.
 */
export function planSync(
  local: ReadonlyMap<string, Side>,
  remote: Readonly<Record<string, { h: string; t: number; del?: true }>>,
  base: Readonly<Record<string, string>>,
  bothChanged: 'merge' | 'newer' = 'merge',
): PlannedItem[] {
  const ids = new Set<string>([...local.keys(), ...Object.keys(remote), ...Object.keys(base)]);
  const out: PlannedItem[] = [];
  for (const id of ids) {
    const action = decide(local.get(id), remote[id], base[id], bothChanged);
    if (action) out.push({ id, action });
  }
  return out;
}

function decide(
  L: Side | undefined,
  R: { h: string; t: number; del?: true } | undefined,
  B: string | undefined,
  bothChanged: 'merge' | 'newer',
): SyncAction | null {
  const remoteLive = R && !R.del ? R : undefined;
  if (L) {
    if (!R) return 'push';
    if (R.del) {
      // Deleted elsewhere. Delete here only if this copy hasn't changed since; otherwise
      // the edit made here wins and the score comes back.
      return B !== undefined && L.h === B ? 'pull-delete' : 'push';
    }
    if (L.h === remoteLive!.h) return B === L.h ? null : 'adopt';
    if (L.h === B) return 'pull';
    if (remoteLive!.h === B) return 'push';
    // Changed on both sides.
    if (bothChanged === 'merge') return 'merge';
    return L.t > remoteLive!.t ? 'push' : 'pull';
  }
  // Not on this device.
  if (!remoteLive) return B !== undefined ? 'forget' : null;
  if (B === undefined) return 'pull';
  // Deleted here. If the cloud copy changed since, keep it (bring it back).
  return remoteLive.h === B ? 'push-delete' : 'pull';
}

/**
 * A device joining sync may already have scores the cloud has under other ids (imported on
 * each device, or restored from a backup made before sync). Pairs each such local score
 * with a cloud score that has the same PDF and title, neither side known to sync yet.
 * Returns local id → cloud id.
 */
export function matchJoiningScores(
  local: ReadonlyArray<Pick<ScoreRecord, 'id' | 'title' | 'pdfHash'>>,
  remote: Readonly<Record<string, ScoreEntry>>,
  base: Readonly<Record<string, string>>,
): Map<string, string> {
  const localIds = new Set(local.map((s) => s.id));
  const free = new Map<string, string[]>();
  for (const [id, e] of Object.entries(remote)) {
    if (e.del || !e.pdf || localIds.has(id) || base[id] !== undefined) continue;
    const key = `${e.pdf}\n${(e.n ?? '').trim().toLowerCase()}`;
    const list = free.get(key);
    if (list) list.push(id);
    else free.set(key, [id]);
  }
  const pairs = new Map<string, string>();
  for (const s of local) {
    if (!s.pdfHash || base[s.id] !== undefined || remote[s.id]) continue;
    const list = free.get(`${s.pdfHash}\n${s.title.trim().toLowerCase()}`);
    const cloudId = list?.shift();
    if (cloudId) pairs.set(s.id, cloudId);
  }
  return pairs;
}

/** Same idea for playlists: one with the same name on both sides is the same playlist. */
export function matchJoiningPlaylists(
  local: ReadonlyArray<PlaylistRecord>,
  remote: Readonly<Record<string, PlaylistEntry>>,
  base: Readonly<Record<string, string>>,
): Map<string, string> {
  const localIds = new Set(local.map((p) => p.id));
  const free = new Map<string, string>();
  for (const [id, e] of Object.entries(remote)) {
    if (e.del || !e.rec || localIds.has(id) || base[id] !== undefined) continue;
    const key = e.rec.name.trim().toLowerCase();
    if (!free.has(key)) free.set(key, id);
  }
  const pairs = new Map<string, string>();
  for (const p of local) {
    if (base[p.id] !== undefined || remote[p.id]) continue;
    const key = p.name.trim().toLowerCase();
    const cloudId = free.get(key);
    if (cloudId) {
      pairs.set(p.id, cloudId);
      free.delete(key);
    }
  }
  return pairs;
}

/** File name of a PDF in the sync folder. */
export function pdfFileName(pdfHash: string): string {
  return `pdf-${pdfHash.replace(/[^a-zA-Z0-9]+/g, '-')}.pdf`;
}

export function scoreFileName(id: string): string {
  return `s-${id.replace(/[^a-zA-Z0-9_-]+/g, '_')}.json`;
}

export const MANIFEST_FILE = 'manifest.json';
export const SYNC_FOLDER = 'Folio Sync';

// Runs one sync: reads the cloud manifest, plans with syncCore, moves what changed, and
// writes the manifest back. Storage and the cloud come in through two small interfaces,
// so the same code runs against IndexedDB + Drive/Dropbox in the app and against
// in-memory fakes in the tests.

import type { PlaylistRecord, ScoreRecord } from '../../types/score';
import {
  emptyManifest,
  matchJoiningPlaylists,
  matchJoiningScores,
  MANIFEST_VERSION,
  pdfFileName,
  planSync,
  playlistHash,
  scoreDoc,
  scoreHash,
  type PlaylistEntry,
  type ScoreEntry,
  type ScoreFile,
  type SyncBase,
  type SyncManifest,
  type SyncScoreDoc,
} from './syncCore';
import { mergeScoreDocs } from './syncMerge';

/** This device's library, as sync sees it. */
export interface LocalStore {
  listScores(): Promise<ScoreRecord[]>;
  getPdf(id: string): Promise<Uint8Array | null>;
  getThumb(id: string): Promise<string | null>;
  /** Saves a score from sync (pdf null keeps the PDF already saved). Must not trigger a sync. */
  saveScore(score: ScoreRecord, pdf: Uint8Array | null): Promise<void>;
  deleteScore(id: string): Promise<void>;
  setPdfHash(id: string, hash: string): Promise<void>;
  fingerprint(bytes: Uint8Array): Promise<string>;
  listPlaylists(): Promise<PlaylistRecord[]>;
  savePlaylist(p: PlaylistRecord): Promise<void>;
  deletePlaylist(id: string): Promise<void>;
  getTags(): string[];
  addTags(tags: string[]): void;
  /** Forgets these names. Scores that still carry one keep it. */
  removeTags(tags: string[]): void;
  /** scoreHash, possibly remembered between syncs (optional). */
  hash?(score: ScoreRecord): string;
}

/** A PDF in the sync folder. */
export interface CloudPdf {
  /** When it was written (ms). */
  at: number;
  /** Bytes; 0 for one whose upload was cut off. */
  size: number;
}

/** The sync folder in the cloud. */
export interface SyncTransport {
  readManifest(): Promise<{ manifest: SyncManifest; rev: string } | null>;
  /**
   * The manifest's current rev without downloading it, or null if it can't tell cheaply
   * (optional). Lets a sync with nothing to do stop after one small request.
   */
  manifestRev?(): Promise<string | null>;
  /** Writes the manifest if it is still at `prevRev` (null: must not exist yet); returns the new rev. */
  writeManifest(m: SyncManifest, prevRev: string | null): Promise<string>;
  readScore(id: string): Promise<ScoreFile | null>;
  writeScore(id: string, file: ScoreFile): Promise<void>;
  deleteScore(id: string): Promise<void>;
  /** PDFs in the folder, by file name. */
  listPdfs(): Promise<Map<string, CloudPdf>>;
  readPdf(pdfHash: string): Promise<Uint8Array | null>;
  writePdf(pdfHash: string, bytes: Uint8Array): Promise<void>;
  deletePdf(fileName: string): Promise<void>;
}

/** The manifest changed since it was read (another device synced at the same moment). */
export class SyncConflictError extends Error {
  constructor() {
    super('The cloud copy changed during sync');
  }
}

/** Signed out, or the sign-in ran out. */
export class SyncAuthError extends Error {}

export interface SyncProgress {
  phase: 'checking' | 'sending' | 'receiving' | 'finishing';
  done: number;
  total: number;
}

export interface SyncResult {
  sent: number;
  received: number;
  deletedHere: number;
  deletedThere: number;
  /** Scores changed on both sides, merged and sent back. */
  merged: number;
  /** Scores that could not be moved this time (retried next sync). */
  failed: number;
  /** The library on this device changed (the app should reload it). */
  changedHere: boolean;
  /**
   * The manifest's rev once this device and the cloud matched, for the next quick check;
   * null when another device wrote during the sync (so the next sync looks properly).
   */
  rev: string | null;
  /** Nothing changed on either side: stopped after the quick check. */
  unchanged?: boolean;
}

export interface BaseIo {
  load(): SyncBase;
  save(base: SyncBase): void;
  /**
   * Each score as of the last sync, so a score changed on both sides merges item by item
   * (without it, both sides' markings are joined). Optional.
   */
  loadDoc?(id: string): Promise<SyncScoreDoc | null>;
  /** Keeps these versions (null: forget the score). Called before save(). */
  saveDocs?(docs: Map<string, SyncScoreDoc | null>): Promise<void>;
}

export interface SyncOptions {
  onProgress?: (p: SyncProgress) => void;
  signal?: AbortSignal;
  /** Clock, for tests. */
  now?: () => number;
  /** Delete PDFs no score uses any more (only ones older than this, ms). */
  pdfCleanupAgeMs?: number;
  /**
   * The rev the last sync left the manifest at, when nothing on this device has changed
   * since. If the cloud is still at it, there is nothing to do.
   */
  quickCheckRev?: string;
  /** Scores whose PDF on this device is empty: it is fetched again. */
  fetchPdfs?: ReadonlySet<string>;
  /** Waited for before each score, so a sync doesn't stutter what is being scrolled. */
  pause?: () => Promise<void>;
}

const FLUSH_EVERY = 25;
const FLUSH_INTERVAL_MS = 15_000;
const PARALLEL = 3;

export async function runSync(
  transport: SyncTransport,
  store: LocalStore,
  baseIo: BaseIo,
  opts: SyncOptions = {},
): Promise<SyncResult> {
  const now = opts.now ?? Date.now;
  const progress = opts.onProgress ?? (() => undefined);
  const result: SyncResult = {
    sent: 0,
    received: 0,
    deletedHere: 0,
    deletedThere: 0,
    merged: 0,
    failed: 0,
    changedHere: false,
    rev: null,
  };
  progress({ phase: 'checking', done: 0, total: 0 });
  const gcDue = opts.pdfCleanupAgeMs !== undefined;
  if (opts.quickCheckRev && transport.manifestRev && !gcDue) {
    const now = await transport.manifestRev();
    if (now === opts.quickCheckRev) return { ...result, rev: now, unchanged: true };
  }
  const base = baseIo.load();
  const hashOf = (s: ScoreRecord) => (store.hash ? store.hash(s) : scoreHash(s));

  const read = await transport.readManifest();
  let manifest = read?.manifest ?? emptyManifest();
  let rev = read?.rev ?? null;
  // Another device wrote the manifest during this sync: its changes weren't looked at.
  let othersWrote = false;

  // Entries this run wrote, and base updates that wait until the manifest naming them is
  // saved (otherwise an interrupted sync could later take the old cloud copy over an edit).
  const touchedScores: Record<string, ScoreEntry> = {};
  const touchedPlaylists: Record<string, PlaylistEntry> = {};
  let pendingBase: Array<() => void> = [];
  // Versions of scores to remember along with the base (for merging next time).
  const keepDocs = baseIo.saveDocs !== undefined;
  let pendingDocs = new Map<string, SyncScoreDoc | null>();
  const setScoreBase = (id: string, h: string, doc: SyncScoreDoc) => {
    base.scores[id] = h;
    if (keepDocs) pendingDocs.set(id, doc);
  };
  const dropScoreBase = (id: string) => {
    delete base.scores[id];
    if (keepDocs) pendingDocs.set(id, null);
  };
  const loadBaseDoc = async (id: string): Promise<SyncScoreDoc | null> => {
    const h = base.scores[id];
    if (h === undefined || !baseIo.loadDoc) return null;
    const doc = await baseIo.loadDoc(id).catch(() => null);
    // Saved by a sync that didn't finish saving the base: not the version the base names.
    return doc && scoreHash(doc) === h ? doc : null;
  };
  let tagsToSend: { add: string[]; remove: Set<string> } | null = null;
  let manifestMissing = read === null;

  // One flush at a time, each on a snapshot: workers keep adding entries meanwhile, and
  // only what was actually written is cleared.
  const doFlush = async () => {
    const scoresNow = { ...touchedScores };
    const playlistsNow = { ...touchedPlaylists };
    const tagsNow = tagsToSend;
    const pend = pendingBase;
    pendingBase = [];
    const dirty =
      Object.keys(scoresNow).length > 0 ||
      Object.keys(playlistsNow).length > 0 ||
      tagsNow !== null ||
      manifestMissing;
    try {
      if (dirty) {
        for (let attempt = 0; ; attempt++) {
          const merged: SyncManifest = {
            v: MANIFEST_VERSION,
            scores: { ...manifest.scores, ...scoresNow },
            playlists: { ...manifest.playlists, ...playlistsNow },
            tags: tagsNow ? changeTags(manifest.tags, tagsNow) : manifest.tags,
          };
          try {
            rev = await transport.writeManifest(merged, rev);
            manifest = merged;
            break;
          } catch (err) {
            if (!(err instanceof SyncConflictError) || attempt >= 4) throw err;
            othersWrote = true;
            const fresh = await transport.readManifest();
            // With no copy there at all, every name goes up, not only the new ones.
            manifest = fresh?.manifest ?? { ...emptyManifest(), tags: localTags };
            rev = fresh?.rev ?? null;
          }
        }
        for (const [k, v] of Object.entries(scoresNow)) {
          if (touchedScores[k] === v) delete touchedScores[k];
        }
        for (const [k, v] of Object.entries(playlistsNow)) {
          if (touchedPlaylists[k] === v) delete touchedPlaylists[k];
        }
        if (tagsToSend === tagsNow) tagsToSend = null;
        manifestMissing = false;
      }
    } catch (err) {
      pendingBase = [...pend, ...pendingBase];
      throw err;
    }
    for (const apply of pend) apply();
    if (pendingDocs.size > 0) {
      const docs = pendingDocs;
      pendingDocs = new Map();
      // Losing these only means the next merge of these scores joins instead of merging.
      await baseIo.saveDocs!(docs).catch(() => undefined);
    }
    baseIo.save(base);
  };
  let flushing: Promise<void> = Promise.resolve();
  const flush = (): Promise<void> => {
    const next = flushing.then(doFlush, doFlush);
    flushing = next.catch(() => undefined);
    return next;
  };

  // ── Playlists first: deleting one changes the scores in it. ──
  let playlists = await store.listPlaylists();
  const plPairs = matchJoiningPlaylists(playlists, manifest.playlists, base.playlists);
  if (plPairs.size > 0) {
    const scores = await store.listScores();
    for (const [localId, cloudId] of plPairs) {
      const p = playlists.find((x) => x.id === localId)!;
      await store.savePlaylist({ ...p, id: cloudId });
      for (const s of scores) {
        if (s.playlistIds.includes(localId)) {
          await store.saveScore(
            { ...s, playlistIds: s.playlistIds.map((x) => (x === localId ? cloudId : x)) },
            null,
          );
        }
      }
      await store.deletePlaylist(localId);
    }
    playlists = await store.listPlaylists();
    result.changedHere = true;
  }
  const localPl = new Map(playlists.map((p) => [p.id, { h: playlistHash(p), t: 0 }]));
  for (const { id, action } of planSync(localPl, manifest.playlists, base.playlists, 'newer')) {
    const L = localPl.get(id);
    const R = manifest.playlists[id];
    if (action === 'push') {
      const rec = playlists.find((p) => p.id === id)!;
      touchedPlaylists[id] = { h: L!.h, t: now(), rec };
      pendingBase.push(() => (base.playlists[id] = L!.h));
    } else if (action === 'pull') {
      if (R?.rec) {
        await store.savePlaylist({ ...R.rec, id });
        base.playlists[id] = R.h;
        result.changedHere = true;
      }
    } else if (action === 'push-delete') {
      touchedPlaylists[id] = { h: '', t: now(), del: true };
      pendingBase.push(() => delete base.playlists[id]);
    } else if (action === 'pull-delete') {
      await store.deletePlaylist(id);
      delete base.playlists[id];
      result.changedHere = true;
    } else if (action === 'adopt') {
      base.playlists[id] = L!.h;
    } else {
      delete base.playlists[id];
    }
  }

  // ── Tags: a name both sides had last time and one side lacks now was deleted there; any
  // other is new. With no last time, or no cloud copy, everything from both sides is kept. ──
  const keyOf = (t: string) => t.trim().toLowerCase();
  const localTags = store.getTags();
  const localKeys = new Set(localTags.map(keyOf));
  const remoteKeys = new Set(manifest.tags.map(keyOf));
  const hadBoth = new Set(read ? base.tags : []);
  const newHere = manifest.tags.filter((t) => !localKeys.has(keyOf(t)) && !hadBoth.has(keyOf(t)));
  const goneThere = localTags.filter((t) => !remoteKeys.has(keyOf(t)) && hadBoth.has(keyOf(t)));
  if (newHere.length > 0) store.addTags(newHere);
  if (goneThere.length > 0) store.removeTags(goneThere);
  if (newHere.length > 0 || goneThere.length > 0) result.changedHere = true;
  const add = localTags.filter((t) => !remoteKeys.has(keyOf(t)) && !hadBoth.has(keyOf(t)));
  const remove = new Set([...remoteKeys].filter((k) => !localKeys.has(k) && hadBoth.has(k)));
  if (add.length > 0 || remove.size > 0) tagsToSend = { add, remove };
  const tagsBoth = [...new Set([...localTags.filter((t) => !goneThere.includes(t)), ...newHere].map(keyOf))];
  pendingBase.push(() => (base.tags = tagsBoth));

  // ── Scores ──
  let scores = await store.listScores();
  for (const s of scores) {
    if (s.pdfHash) continue;
    const bytes = await store.getPdf(s.id);
    if (!bytes) continue;
    s.pdfHash = await store.fingerprint(bytes);
    await store.setPdfHash(s.id, s.pdfHash);
  }
  const pairs = matchJoiningScores(scores, manifest.scores, base.scores);
  if (pairs.size > 0) {
    // The same score on this device under another id: take the cloud's id, so both
    // devices keep one copy. The planner then compares the two versions as usual.
    for (const [localId, cloudId] of pairs) {
      const s = scores.find((x) => x.id === localId)!;
      const [pdf, thumb] = await Promise.all([store.getPdf(localId), store.getThumb(localId)]);
      if (!pdf) continue;
      await store.saveScore({ ...s, id: cloudId, thumbnailDataUrl: thumb ?? undefined }, pdf);
      await store.deleteScore(localId);
    }
    scores = await store.listScores();
    result.changedHere = true;
  }
  const byId = new Map(scores.map((s) => [s.id, s]));
  // Hashing writes out every stroke: let the screen draw now and then, so a big library
  // with lots of ink never freezes a frame (hashes are remembered after the first time).
  const local = new Map<string, { h: string; t: number }>();
  let sliceAt = performance.now();
  for (const s of scores) {
    local.set(s.id, { h: hashOf(s), t: s.updatedAt ?? s.addedAt ?? 0 });
    if (performance.now() - sliceAt > 10) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      sliceAt = performance.now();
    }
  }
  const plan = planSync(local, manifest.scores, base.scores);

  // Quick ones first.
  const moves: typeof plan = [];
  for (const item of plan) {
    const { id, action } = item;
    if (action === 'adopt') setScoreBase(id, local.get(id)!.h, scoreDoc(byId.get(id)!));
    else if (action === 'forget') dropScoreBase(id);
    else moves.push(item);
  }

  // A PDF that a cloud entry already names is in the cloud (entries are written only after
  // their PDF, and cleanup only removes PDFs nothing names), so an edit to a score's details
  // or markings doesn't need the folder listed.
  const pdfsNamed = new Set(
    Object.values(manifest.scores).flatMap((e) => (!e.del && e.pdf ? [e.pdf] : [])),
  );
  const needsPdfList = moves.some(
    (m) =>
      (m.action === 'push' || m.action === 'merge') &&
      !pdfsNamed.has(byId.get(m.id)?.pdfHash ?? ''),
  );
  const pdfs = needsPdfList || gcDue ? await transport.listPdfs() : new Map<string, CloudPdf>();
  /** The PDF from the cloud. An empty one is an upload that was cut off: never kept. */
  const fetchPdf = async (pdfHash: string | undefined): Promise<Uint8Array> => {
    const pdf = pdfHash ? await transport.readPdf(pdfHash) : null;
    if (!pdf || pdf.length === 0) throw new Error('PDF missing in the cloud');
    return pdf;
  };

  // Receiving before sending, so a library spread over several devices fills in fast.
  moves.sort((a, b) => rank(a.action) - rank(b.action));
  const total = moves.length;
  let done = 0;
  let sinceFlush = 0;
  let lastFlush = now();
  const uploading = new Map<string, Promise<void>>();

  /** Sends one score (its PDF first, if the cloud hasn't got it). */
  const pushOne = async (
    id: string,
    doc: SyncScoreDoc,
    h: string,
    t: number,
    thumb: string | null,
  ) => {
    const pdfHash = doc.pdfHash;
    if (!pdfHash) throw new Error('PDF missing');
    const name = pdfFileName(pdfHash);
    if (!pdfsNamed.has(pdfHash) && !pdfs.get(name)?.size) {
      // Two scores can share a PDF: send it once.
      let up = uploading.get(name);
      if (!up) {
        up = (async () => {
          const bytes = await store.getPdf(id);
          if (!bytes || bytes.length === 0) throw new Error('PDF missing');
          await transport.writePdf(pdfHash, bytes);
          pdfs.set(name, { at: now(), size: bytes.length });
        })();
        uploading.set(name, up);
        up.catch(() => uploading.delete(name));
      }
      await up;
    }
    await transport.writeScore(id, { v: MANIFEST_VERSION, doc, t, thumb });
    touchedScores[id] = { h, t, pdf: pdfHash, n: doc.title };
    pendingBase.push(() => setScoreBase(id, h, doc));
  };

  const runOne = async (id: string, action: string) => {
    if (action === 'push') {
      const s = byId.get(id)!;
      const L = local.get(id)!;
      await pushOne(id, scoreDoc(s), L.h, L.t, await store.getThumb(id));
      result.sent++;
    } else if (action === 'merge') {
      // Changed on both sides: keep both sets of changes, here and in the cloud.
      const s = byId.get(id)!;
      const L = local.get(id)!;
      const R = manifest.scores[id];
      const file = await transport.readScore(id);
      if (!file) throw new Error('Score file missing in the cloud');
      const merged = mergeScoreDocs(
        await loadBaseDoc(id),
        scoreDoc(s),
        { ...file.doc, id },
        L.t >= file.t,
      );
      const h = scoreHash(merged);
      const t = Math.max(now(), L.t + 1, (R?.t ?? file.t) + 1);
      const pdfChanged = merged.pdfHash !== s.pdfHash;
      const thumb = pdfChanged ? (file.thumb ?? null) : await store.getThumb(id);
      if (h !== L.h) {
        const pdf = pdfChanged ? await fetchPdf(merged.pdfHash) : null;
        await store.saveScore(
          {
            ...merged,
            id,
            lastOpenedAt: s.lastOpenedAt,
            lastCursor: s.lastCursor,
            updatedAt: t,
            thumbnailDataUrl: thumb ?? undefined,
          },
          pdf,
        );
        result.changedHere = true;
      }
      if (R && h === R.h) setScoreBase(id, h, merged);
      else await pushOne(id, merged, h, t, thumb);
      result.merged++;
    } else if (action === 'pull') {
      const R = manifest.scores[id];
      const file = await transport.readScore(id);
      if (!file) throw new Error('Score file missing in the cloud');
      const existing = byId.get(id);
      const record: ScoreRecord = {
        ...file.doc,
        id,
        lastOpenedAt: existing?.lastOpenedAt ?? 0,
        lastCursor: existing?.lastCursor ?? 0,
        updatedAt: file.t,
        thumbnailDataUrl: file.thumb ?? undefined,
      };
      const pdf =
        !existing || existing.pdfHash !== file.doc.pdfHash ? await fetchPdf(file.doc.pdfHash) : null;
      await store.saveScore(record, pdf);
      setScoreBase(id, R.h, { ...file.doc, id });
      result.received++;
      result.changedHere = true;
    } else if (action === 'push-delete') {
      await transport.deleteScore(id);
      touchedScores[id] = { h: '', t: now(), del: true };
      pendingBase.push(() => dropScoreBase(id));
      result.deletedThere++;
    } else if (action === 'pull-delete') {
      await store.deleteScore(id);
      dropScoreBase(id);
      result.deletedHere++;
      result.changedHere = true;
    }
  };

  const queue = [...moves];
  const worker = async () => {
    for (;;) {
      await opts.pause?.();
      if (opts.signal?.aborted) return;
      const item = queue.shift();
      if (!item) return;
      progress({
        phase:
          item.action === 'push' || item.action === 'push-delete' || item.action === 'merge'
            ? 'sending'
            : 'receiving',
        done,
        total,
      });
      try {
        await runOne(item.id, item.action);
      } catch (err) {
        if (err instanceof SyncAuthError) throw err;
        result.failed++;
      }
      done++;
      sinceFlush++;
      if (sinceFlush >= FLUSH_EVERY || now() - lastFlush > FLUSH_INTERVAL_MS) {
        sinceFlush = 0;
        lastFlush = now();
        await flush();
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL, Math.max(1, total)) }, worker));
  } finally {
    // Whatever finished is kept, even when a sign-in ran out half way.
    progress({ phase: 'finishing', done, total });
    await flush().catch((err) => {
      if (!(err instanceof SyncAuthError)) throw err;
    });
  }

  // ── PDFs left empty: here by an older version that received one, or in the cloud by an
  // upload that was cut off after the list of scores named it. ──
  const emptyInCloud = new Set([...pdfsNamed].filter((h) => pdfs.get(pdfFileName(h))?.size === 0));
  const mend = !opts.signal?.aborted && (emptyInCloud.size > 0 || (opts.fetchPdfs?.size ?? 0) > 0);
  for (const s of mend ? await store.listScores() : []) {
    const wanted = opts.fetchPdfs?.has(s.id) === true;
    if (!s.pdfHash || (!wanted && !emptyInCloud.has(s.pdfHash))) continue;
    await opts.pause?.();
    if (opts.signal?.aborted) break;
    try {
      const here = await store.getPdf(s.id);
      if (!here || here.length === 0) {
        if (!wanted) continue;
        const pdf = await fetchPdf(s.pdfHash);
        await store.saveScore({ ...s, thumbnailDataUrl: (await store.getThumb(s.id)) ?? undefined }, pdf);
        result.changedHere = true;
      } else if (emptyInCloud.has(s.pdfHash)) {
        await transport.writePdf(s.pdfHash, here);
        emptyInCloud.delete(s.pdfHash);
      }
    } catch (err) {
      if (err instanceof SyncAuthError) throw err;
      result.failed++;
    }
  }

  // ── PDFs no score uses any more. Only old ones: another device may have just sent a PDF
  // and not yet written the manifest that names it. ──
  if (gcDue && !opts.signal?.aborted) {
    const used = new Set(
      Object.values(manifest.scores)
        .filter((e) => !e.del && e.pdf)
        .map((e) => pdfFileName(e.pdf!)),
    );
    const cutoff = now() - opts.pdfCleanupAgeMs!;
    for (const [name, pdf] of pdfs) {
      if (used.has(name) || pdf.at > cutoff) continue;
      try {
        await transport.deletePdf(name);
      } catch (err) {
        if (err instanceof SyncAuthError) throw err;
      }
    }
  }
  result.rev = othersWrote || opts.signal?.aborted ? null : rev;
  return result;
}

function rank(action: string): number {
  return action === 'pull' ? 0 : action === 'pull-delete' ? 1 : action === 'push-delete' ? 2 : 3;
}

function changeTags(tags: string[], { add, remove }: { add: string[]; remove: Set<string> }): string[] {
  const seen = new Map<string, string>();
  for (const t of [...tags.filter((t) => !remove.has(t.trim().toLowerCase())), ...add]) {
    const clean = t.trim();
    if (clean && !seen.has(clean.toLowerCase())) seen.set(clean.toLowerCase(), clean);
  }
  return [...seen.values()].sort((x, y) => x.localeCompare(y));
}

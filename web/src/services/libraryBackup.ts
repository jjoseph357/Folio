import { holdUpdates } from './appUpdate';
import {
  addScoreRecordings,
  getScorePdf,
  getThumbnails,
  listPlaylists,
  listScores,
  loadSettings,
  normalizeScore,
  savePlaylist,
  saveScoreWithPdf,
  saveSettings,
  setScorePdfHash,
} from '../storage/db';
import { getUserTagLibrary, rememberUserTags } from '../storage/tagLibrary';
import type { AppSettings, PlaylistRecord, ScoreRecord } from '../types/score';
import { safeUuid } from '../utils/uuid';
import { fingerprintPdf, hasMarks, sameTitle, uniqueTitle } from './duplicates';

const MAGIC = 'FOLIOLIB';
const MAGIC_BYTES = new TextEncoder().encode(MAGIC); // 8 bytes
const HEADER_PREFIX_LEN = 12; // 8 bytes magic + 4 bytes uint32 LE header byte length

interface LibraryBackupManifest {
  version: 1;
  /** 'scores': picked scores for someone else, without playlists, settings or history. */
  kind?: 'backup' | 'scores';
  exportedAt: number;
  playlists: PlaylistRecord[];
  customTags: string[];
  settings?: AppSettings;
  scores: Array<{
    record: ScoreRecord;
    pdfByteLength: number;
  }>;
}

export interface LibraryExportResult {
  blob: Blob;
  filename: string;
  scoreCount: number;
  playlistCount: number;
  totalBytes: number;
}

export interface LibraryImportResult {
  /** Scores added, numbered copies included. */
  importedScores: number;
  /** Of those, PDFs already here that came in as "Title (2)" to keep the backup's annotations. */
  copiedScores: number;
  /** Scores already here that got recordings from the backup they didn't have. */
  updatedScores: number;
  /** PDFs already here with nothing new to add. */
  skippedScores: number;
  importedPlaylists: number;
}

/** "12 added, recordings added to 3 scores, 30 already on this device · 1 playlist" */
export function describeLibraryImport(res: LibraryImportResult): string {
  const parts: string[] = [];
  if (res.importedScores > 0) {
    let added = `${res.importedScores} added`;
    if (res.copiedScores > 0) {
      added += ` (${res.copiedScores} as ${res.copiedScores === 1 ? 'a numbered copy' : 'numbered copies'} to keep ${
        res.copiedScores === 1 ? 'its' : 'their'
      } annotations)`;
    }
    parts.push(added);
  }
  if (res.updatedScores > 0) {
    parts.push(
      `${parts.length > 0 ? 'recordings' : 'Recordings'} added to ${res.updatedScores} score${
        res.updatedScores === 1 ? '' : 's'
      }`,
    );
  }
  if (res.skippedScores > 0) {
    parts.push(
      parts.length > 0
        ? `${res.skippedScores} already on this device`
        : `Nothing new: ${res.skippedScores === 1 ? 'the score is' : `all ${res.skippedScores} are`} already on this device`,
    );
  }
  let summary = parts.join(', ');
  if (res.importedPlaylists > 0) {
    summary += `${summary ? ' · ' : ''}${res.importedPlaylists} playlist${res.importedPlaylists === 1 ? '' : 's'}`;
  }
  return summary || 'This backup has no scores';
}

/** Ids of every ink stroke, sticker, text label and jump button on a score. */
function markIds(score: ScoreRecord): string[] {
  return [
    ...score.annotations.strokes.map((m) => m.id),
    ...score.annotations.stickers.map((m) => m.id),
    ...(score.annotations.textLabels ?? []).map((m) => m.id),
    ...score.jumpMarkers.map((m) => m.id),
  ];
}

export function isLibraryBackupFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return name.endsWith('.foliolib') || name.endsWith('.folio-backup');
}

export async function hasLibraryBackupMagic(file: File): Promise<boolean> {
  if (file.size < HEADER_PREFIX_LEN) return false;
  const head = new Uint8Array(await file.slice(0, MAGIC_BYTES.length).arrayBuffer());
  for (let i = 0; i < MAGIC_BYTES.length; i++) {
    if (head[i] !== MAGIC_BYTES[i]) return false;
  }
  return true;
}

/**
 * Packages EVERY score in the user's library (PDFs, imported images, IMSLP, cloud, shared)
 * along with annotations, jump markers, text labels, custom flip timelines, playlists, tags,
 * practice history, and settings into a single binary `.foliolib` archive.
 *
 * Uses streaming Blob parts (zero base64 inflation, zero giant ArrayBuffer copy) so even
 * 100+ MB libraries export rapidly on iPad and desktop.
 */
export async function exportFullLibrary(
  onProgress?: (msg: string) => void,
): Promise<LibraryExportResult> {
  onProgress?.('Reading library index…');
  const [scores, playlists] = await Promise.all([listScores(), listPlaylists()]);
  const customTags = getUserTagLibrary(scores);
  const settings = loadSettings();

  const { manifestScores, pdfParts } = await packScores(scores, (s) => s, onProgress);

  const manifest: LibraryBackupManifest = {
    version: 1,
    kind: 'backup',
    exportedAt: Date.now(),
    playlists,
    customTags,
    settings,
    scores: manifestScores,
  };

  onProgress?.('Finalizing backup file…');
  const dateStamp = new Date().toISOString().slice(0, 10);
  const blob = buildArchive(manifest, pdfParts);
  return {
    blob,
    filename: `Folio-Library-Backup-${dateStamp}.foliolib`,
    scoreCount: manifestScores.length,
    playlistCount: playlists.length,
    totalBytes: blob.size,
  };
}

/**
 * Some scores packed to give to someone else, as one `.foliolib` file: the music with its
 * markings, jump buttons, layout, tags and details. Favourites, playlists, practice history
 * and settings stay here.
 */
export async function exportScoresPackage(
  scores: ScoreRecord[],
  onProgress?: (msg: string) => void,
): Promise<LibraryExportResult & { pageCount: number }> {
  const { manifestScores, pdfParts } = await packScores(
    scores,
    (s) => ({
      ...s,
      favorite: false,
      playlistIds: [],
      lastOpenedAt: 0,
      lastCursor: 0,
      practiceLog: [],
    }),
    onProgress,
  );
  const manifest: LibraryBackupManifest = {
    version: 1,
    kind: 'scores',
    exportedAt: Date.now(),
    playlists: [],
    customTags: [],
    scores: manifestScores,
  };
  const blob = buildArchive(manifest, pdfParts);
  const count = manifestScores.length;
  const dateStamp = new Date().toISOString().slice(0, 10);
  return {
    blob,
    filename:
      count === 1
        ? `${safeFileName(manifestScores[0].record.title)}.foliolib`
        : `Folio-${count}-scores-${dateStamp}.foliolib`,
    scoreCount: count,
    playlistCount: 0,
    totalBytes: blob.size,
    pageCount: manifestScores.reduce((n, e) => n + (e.record.pageCount || 0), 0),
  };
}

function safeFileName(title: string): string {
  return title.replace(/[^a-zA-Z0-9 _-]/g, '').trim().replace(/\s+/g, '_') || 'score';
}

async function packScores(
  scores: ScoreRecord[],
  shape: (s: ScoreRecord) => ScoreRecord,
  onProgress?: (msg: string) => void,
): Promise<{ manifestScores: LibraryBackupManifest['scores']; pdfParts: BlobPart[] }> {
  const manifestScores: LibraryBackupManifest['scores'] = [];
  const pdfParts: BlobPart[] = [];
  for (let i = 0; i < scores.length; i++) {
    const score = scores[i];
    onProgress?.(`Packing ${i + 1} of ${scores.length}: ${score.title}`);
    const pdfBytes = await getScorePdf(score.id);
    if (!pdfBytes || pdfBytes.byteLength === 0) continue;

    // Copy to a clean standalone ArrayBuffer slice for BlobPart compatibility
    const buf = pdfBytes.buffer.slice(
      pdfBytes.byteOffset,
      pdfBytes.byteOffset + pdfBytes.byteLength,
    ) as ArrayBuffer;
    pdfParts.push(buf);
    // The picture is stored apart from the record here, but backups keep it in the record.
    const picture = (await getThumbnails([score.id])).get(score.id);
    manifestScores.push({
      record: {
        ...shape(normalizeScore(score)),
        ...(picture ? { thumbnailDataUrl: picture } : {}),
      },
      pdfByteLength: pdfBytes.byteLength,
    });
  }
  return { manifestScores, pdfParts };
}

function buildArchive(manifest: LibraryBackupManifest, pdfParts: BlobPart[]): Blob {
  const headerBytes = new TextEncoder().encode(JSON.stringify(manifest));
  const lenBuf = new ArrayBuffer(4);
  new DataView(lenBuf).setUint32(0, headerBytes.byteLength, true);
  return new Blob([MAGIC_BYTES, lenBuf, headerBytes, ...pdfParts], {
    type: 'application/octet-stream',
  });
}

/**
 * Restores a `.foliolib` backup file into IndexedDB one score at a time via `File.slice()`
 * so large libraries import smoothly without running out of memory on mobile/iPad.
 */
export async function importFullLibrary(
  file: File,
  onProgress?: (msg: string) => void,
): Promise<LibraryImportResult> {
  // An update to Folio waits until this is done.
  const release = holdUpdates();
  try {
    return await importFullLibraryNow(file, onProgress);
  } finally {
    release();
  }
}

async function importFullLibraryNow(
  file: File,
  onProgress?: (msg: string) => void,
): Promise<LibraryImportResult> {
  if (file.size < HEADER_PREFIX_LEN) {
    throw new Error('This file is not a valid Folio library backup.');
  }

  onProgress?.('Reading backup header…');
  const prefixBuf = await file.slice(0, HEADER_PREFIX_LEN).arrayBuffer();
  const prefixBytes = new Uint8Array(prefixBuf);
  for (let i = 0; i < MAGIC_BYTES.length; i++) {
    if (prefixBytes[i] !== MAGIC_BYTES[i]) {
      throw new Error('This file is not a Folio library backup (.foliolib).');
    }
  }

  const headerLen = new DataView(prefixBuf).getUint32(8, true);
  if (headerLen <= 0 || HEADER_PREFIX_LEN + headerLen > file.size) {
    throw new Error('Backup header is corrupted or incomplete.');
  }

  const headerText = new TextDecoder().decode(
    await file.slice(HEADER_PREFIX_LEN, HEADER_PREFIX_LEN + headerLen).arrayBuffer(),
  );
  const manifest = JSON.parse(headerText) as LibraryBackupManifest;
  if (manifest.version !== 1 || !Array.isArray(manifest.scores)) {
    throw new Error('Unsupported Folio library backup version.');
  }

  // 1. Merge playlists & custom tags
  const [existingScores, existingPlaylists] = await Promise.all([
    listScores(),
    listPlaylists(),
  ]);
  const existingPlaylistIds = new Set(existingPlaylists.map((p) => p.id));
  let importedPlaylists = 0;

  if (Array.isArray(manifest.playlists)) {
    for (const pl of manifest.playlists) {
      if (!pl?.id || !pl?.name) continue;
      if (!existingPlaylistIds.has(pl.id)) {
        await savePlaylist(pl);
        existingPlaylistIds.add(pl.id);
        importedPlaylists++;
      }
    }
  }

  if (Array.isArray(manifest.customTags) && manifest.customTags.length > 0) {
    rememberUserTags(manifest.customTags);
  }

  if (manifest.settings && typeof manifest.settings.recentLimit === 'number') {
    const current = loadSettings();
    saveSettings({
      ...current,
      recentLimit: manifest.settings.recentLimit,
    });
  }

  // 2. Stream each score slice from the backup file into IndexedDB. A PDF already in this
  // library (same bytes) is skipped, unless the backup's copy has annotations none of the
  // copies here have: then it comes in as "Title (2)" so nothing is lost. A skipped score still
  // gets the recordings it doesn't have: they are only links, and lie over nothing.
  const library = [...existingScores];
  const libraryIds = new Set(library.map((s) => s.id));
  // Fingerprints of scores here, worked out at most once each (older scores have none saved).
  const hashes = new Map<string, string | null>();
  const hashOf = async (s: ScoreRecord, algo: string): Promise<string | null> => {
    if (s.pdfHash?.startsWith(algo)) return s.pdfHash;
    if (hashes.has(s.id)) return hashes.get(s.id) ?? null;
    const bytes = await getScorePdf(s.id);
    const h = bytes ? await fingerprintPdf(bytes) : null;
    hashes.set(s.id, h);
    if (h && !s.pdfHash) setScorePdfHash(s.id, h).catch(() => undefined);
    return h;
  };

  let offset = HEADER_PREFIX_LEN + headerLen;
  let importedScores = 0;
  let copiedScores = 0;
  let updatedScores = 0;
  let skippedScores = 0;

  for (let i = 0; i < manifest.scores.length; i++) {
    const entry = manifest.scores[i];
    const byteLen = entry.pdfByteLength;
    if (byteLen <= 0 || offset + byteLen > file.size) {
      throw new Error(`Backup file ended unexpectedly while reading "${entry.record?.title ?? i + 1}".`);
    }

    const record = normalizeScore(entry.record);
    onProgress?.(`Checking ${i + 1} of ${manifest.scores.length}: ${record.title}`);
    const pdfBytes = new Uint8Array(await file.slice(offset, offset + byteLen).arrayBuffer());
    offset += byteLen;
    const pdfHash = await fingerprintPdf(pdfBytes);

    // Every copy of this score here: by id (transferred before, even if renamed since) or
    // by identical bytes under the same title. The same PDF under another name is its own score.
    const algo = pdfHash.slice(0, pdfHash.indexOf(':') + 1);
    const sameHere: ScoreRecord[] = [];
    for (const s of library) {
      if (
        s.id === record.id ||
        (s.pageCount === record.pageCount &&
          sameTitle(s.title, record.title) &&
          (await hashOf(s, algo)) === pdfHash)
      ) {
        sameHere.push(s);
      }
    }

    let isCopy = false;
    if (sameHere.length > 0) {
      const marksHere = new Set(sameHere.flatMap(markIds));
      const hasNewMarks = hasMarks(record) && markIds(record).some((id) => !marksHere.has(id));
      if (!hasNewMarks) {
        const here = sameHere.find((s) => s.id === record.id) ?? sameHere[0];
        const gained = record.recordings ? await addScoreRecordings(here.id, record.recordings) : false;
        if (gained) updatedScores++;
        else skippedScores++;
        continue;
      }
      isCopy = true;
    }

    onProgress?.(`Adding ${i + 1} of ${manifest.scores.length}: ${record.title}`);
    const saved: ScoreRecord = {
      ...record,
      // Scores someone gave you are new to this library, not restored.
      ...(manifest.kind === 'scores' ? { addedAt: Date.now(), sourceKind: 'shared' as const } : {}),
      id: libraryIds.has(record.id) ? safeUuid() : record.id,
      title: uniqueTitle(record.title, library.map((s) => s.title)),
      pdfHash,
    };
    await saveScoreWithPdf(saved, pdfBytes);
    if (saved.tags.length > 0) {
      rememberUserTags(saved.tags);
    }
    library.push(saved);
    libraryIds.add(saved.id);
    importedScores++;
    if (isCopy) copiedScores++;
  }

  return { importedScores, copiedScores, updatedScores, skippedScores, importedPlaylists };
}

export function formatBackupBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

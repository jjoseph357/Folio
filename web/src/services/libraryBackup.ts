import {
  getScorePdf,
  listPlaylists,
  listScores,
  loadSettings,
  normalizeScore,
  savePlaylist,
  saveScoreWithPdf,
  saveSettings,
} from '../storage/db';
import { getUserTagLibrary, rememberUserTags } from '../storage/tagLibrary';
import type { AppSettings, PlaylistRecord, ScoreRecord } from '../types/score';

const MAGIC = 'FOLIOLIB';
const MAGIC_BYTES = new TextEncoder().encode(MAGIC); // 8 bytes
const HEADER_PREFIX_LEN = 12; // 8 bytes magic + 4 bytes uint32 LE header byte length

interface LibraryBackupManifest {
  version: 1;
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
  importedScores: number;
  skippedScores: number;
  importedPlaylists: number;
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
    manifestScores.push({
      record: normalizeScore(score),
      pdfByteLength: pdfBytes.byteLength,
    });
  }

  const manifest: LibraryBackupManifest = {
    version: 1,
    exportedAt: Date.now(),
    playlists,
    customTags,
    settings,
    scores: manifestScores,
  };

  onProgress?.('Finalizing backup file…');
  const headerBytes = new TextEncoder().encode(JSON.stringify(manifest));
  const lenBuf = new ArrayBuffer(4);
  new DataView(lenBuf).setUint32(0, headerBytes.byteLength, true);

  const blob = new Blob([MAGIC_BYTES, lenBuf, headerBytes, ...pdfParts], {
    type: 'application/octet-stream',
  });

  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `Folio-Library-Backup-${dateStamp}.foliolib`;

  return {
    blob,
    filename,
    scoreCount: manifestScores.length,
    playlistCount: playlists.length,
    totalBytes: blob.size,
  };
}

/**
 * Restores a `.foliolib` backup file into IndexedDB one score at a time via `File.slice()`
 * so large libraries import smoothly without running out of memory on mobile/iPad.
 */
export async function importFullLibrary(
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

  // 2. Stream each score slice from the backup file into IndexedDB
  const existingScoreIds = new Set(existingScores.map((s) => s.id));
  const existingFingerprints = new Set(
    existingScores.map(
      (s) => `${s.title.trim().toLowerCase()}|${s.pageCount}|${s.addedAt}`,
    ),
  );

  let offset = HEADER_PREFIX_LEN + headerLen;
  let importedScores = 0;
  let skippedScores = 0;

  for (let i = 0; i < manifest.scores.length; i++) {
    const entry = manifest.scores[i];
    const byteLen = entry.pdfByteLength;
    if (byteLen <= 0 || offset + byteLen > file.size) {
      throw new Error(`Backup file ended unexpectedly while reading "${entry.record?.title ?? i + 1}".`);
    }

    const record = normalizeScore(entry.record);
    const fingerprint = `${record.title.trim().toLowerCase()}|${record.pageCount}|${record.addedAt}`;

    if (existingScoreIds.has(record.id) || existingFingerprints.has(fingerprint)) {
      skippedScores++;
      offset += byteLen;
      continue;
    }

    onProgress?.(`Restoring ${i + 1} of ${manifest.scores.length}: ${record.title}`);
    const sliceBuf = await file.slice(offset, offset + byteLen).arrayBuffer();
    await saveScoreWithPdf(record, new Uint8Array(sliceBuf));
    if (record.tags.length > 0) {
      rememberUserTags(record.tags);
    }
    existingScoreIds.add(record.id);
    existingFingerprints.add(fingerprint);
    importedScores++;
    offset += byteLen;
  }

  return { importedScores, skippedScores, importedPlaylists };
}

export function formatBackupBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

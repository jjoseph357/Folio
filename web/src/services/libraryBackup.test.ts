import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings, type PlaylistRecord, type ScoreRecord, type ScoreRecording } from '../types/score';
import { missingRecordings } from './youtube';

// An in-memory stand-in for IndexedDB and localStorage.
const store = vi.hoisted(() => ({
  scores: new Map<string, ScoreRecord>(),
  pdfs: new Map<string, Uint8Array>(),
  playlists: new Map<string, PlaylistRecord>(),
  settings: { recentLimit: 6, googleClientId: '', dropboxAppKey: '' } as AppSettings,
  tags: [] as string[],
}));

vi.mock('../storage/db', async (importOriginal) => {
  const real = await importOriginal<typeof import('../storage/db')>();
  return {
    normalizeScore: real.normalizeScore,
    listScores: vi.fn(async () => [...store.scores.values()]),
    listPlaylists: vi.fn(async () => [...store.playlists.values()]),
    getScorePdf: vi.fn(async (id: string) => store.pdfs.get(id) ?? null),
    getThumbnails: vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, null]))),
    loadSettings: vi.fn(() => ({ ...store.settings })),
    saveSettings: vi.fn((s: AppSettings) => {
      store.settings = s;
    }),
    savePlaylist: vi.fn(async (p: PlaylistRecord) => {
      store.playlists.set(p.id, p);
    }),
    saveScoreWithPdf: vi.fn(async (s: ScoreRecord, bytes: Uint8Array) => {
      store.scores.set(s.id, s);
      store.pdfs.set(s.id, bytes);
    }),
    setScorePdfHash: vi.fn(async () => undefined),
    addScoreRecordings: vi.fn(async (id: string, more: ScoreRecording[]) => {
      const s = store.scores.get(id)!;
      const added = missingRecordings(s.recordings, more);
      if (added.length > 0) store.scores.set(id, { ...s, recordings: [...(s.recordings ?? []), ...added] });
      return added.length > 0;
    }),
  };
});
vi.mock('../storage/tagLibrary', () => ({
  getUserTagLibrary: vi.fn(() => ['Recital']),
  rememberUserTags: vi.fn((tags: string[]) => store.tags.push(...tags)),
}));
vi.mock('./appUpdate', () => ({ holdUpdates: vi.fn(() => () => undefined) }));

import { holdUpdates } from './appUpdate';
import {
  describeLibraryImport,
  exportFullLibrary,
  exportScoresPackage,
  formatBackupBytes,
  hasLibraryBackupMagic,
  importFullLibrary,
  isLibraryBackupFile,
} from './libraryBackup';

function score(id: string, over: Partial<ScoreRecord> = {}): ScoreRecord {
  return {
    id,
    title: `Score ${id}`,
    composer: 'Chopin',
    arranger: '',
    artist: '',
    instrumentation: '',
    tags: [],
    favorite: true,
    playlistIds: ['pl1'],
    pageCount: 2,
    addedAt: 1,
    lastOpenedAt: 5,
    lastCursor: 3,
    layout: { pagesPerView: 1, flipStep: 1, orientation: 'horizontal', flipOrder: null },
    annotations: { strokes: [], stickers: [], textLabels: [] },
    jumpMarkers: [],
    annotationsVisible: true,
    practiceLog: [],
    sourceKind: 'pdf',
    ...over,
  };
}

const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.7 ${text}`);

function addToLibrary(s: ScoreRecord, bytes: Uint8Array) {
  store.scores.set(s.id, s);
  store.pdfs.set(s.id, bytes);
}

function clearLibrary() {
  store.scores.clear();
  store.pdfs.clear();
  store.playlists.clear();
  store.tags.length = 0;
  store.settings = { ...DEFAULT_SETTINGS };
}

const asFile = (blob: Blob, name = 'backup.foliolib') => new File([blob], name);

/** The JSON header of a backup, for checking what was written. */
async function readManifest(blob: Blob) {
  const buf = await blob.arrayBuffer();
  const len = new DataView(buf).getUint32(8, true);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, len)));
}

/** A hand-made backup file, so a test can control every byte. */
function rawBackup(
  manifest: unknown,
  body: Uint8Array<ArrayBuffer> = new Uint8Array(),
  lengthOverride?: number,
) {
  const header = new TextEncoder().encode(JSON.stringify(manifest));
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, lengthOverride ?? header.length, true);
  return new File([new TextEncoder().encode('FOLIOLIB'), len, header, body], 'x.foliolib');
}

beforeEach(clearLibrary);

describe('describeLibraryImport', () => {
  it('summarises what was added, copied and skipped', () => {
    expect(
      describeLibraryImport({ importedScores: 12, copiedScores: 0, updatedScores: 0, skippedScores: 30, importedPlaylists: 1 }),
    ).toBe('12 added, 30 already on this device · 1 playlist');
    expect(
      describeLibraryImport({ importedScores: 3, copiedScores: 1, updatedScores: 0, skippedScores: 0, importedPlaylists: 2 }),
    ).toBe('3 added (1 as a numbered copy to keep its annotations) · 2 playlists');
  });

  // Bug: the plural reads "2 as a numbered copies"; the "a" should go.
  it('uses plain English for several copies', () => {
    expect(
      describeLibraryImport({ importedScores: 2, copiedScores: 2, updatedScores: 0, skippedScores: 0, importedPlaylists: 0 }),
    ).toBe('2 added (2 as numbered copies to keep their annotations)');
  });

  it('says plainly when nothing was new', () => {
    expect(
      describeLibraryImport({ importedScores: 0, copiedScores: 0, updatedScores: 0, skippedScores: 1, importedPlaylists: 0 }),
    ).toBe('Nothing new: the score is already on this device');
    expect(
      describeLibraryImport({ importedScores: 0, copiedScores: 0, updatedScores: 0, skippedScores: 4, importedPlaylists: 0 }),
    ).toBe('Nothing new: all 4 are already on this device');
    expect(
      describeLibraryImport({ importedScores: 0, copiedScores: 0, updatedScores: 0, skippedScores: 0, importedPlaylists: 0 }),
    ).toBe('This backup has no scores');
    expect(
      describeLibraryImport({ importedScores: 0, copiedScores: 0, updatedScores: 0, skippedScores: 0, importedPlaylists: 1 }),
    ).toBe('1 playlist');
  });
});

describe('small helpers', () => {
  it('formats byte sizes', () => {
    expect(formatBackupBytes(0)).toBe('0 B');
    expect(formatBackupBytes(1023)).toBe('1023 B');
    expect(formatBackupBytes(1024)).toBe('1.0 KB');
    expect(formatBackupBytes(1536)).toBe('1.5 KB');
    expect(formatBackupBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBackupBytes(250 * 1024 * 1024 * 1024)).toBe('256000.0 MB');
  });

  it('recognises backup files by extension, any case', () => {
    expect(isLibraryBackupFile(new File([], 'Library.FOLIOLIB'))).toBe(true);
    expect(isLibraryBackupFile(new File([], 'old.folio-backup'))).toBe(true);
    expect(isLibraryBackupFile(new File([], 'score.pdf'))).toBe(false);
    expect(isLibraryBackupFile(new File([], 'foliolib'))).toBe(false);
  });

  it('checks the magic bytes, whatever the name', async () => {
    expect(await hasLibraryBackupMagic(rawBackup({ version: 1, scores: [] }))).toBe(true);
    expect(await hasLibraryBackupMagic(new File([pdf('x'.repeat(20))], 'a.foliolib'))).toBe(false);
    expect(await hasLibraryBackupMagic(new File(['FOLIOLIB'], 'short.foliolib'))).toBe(false);
  });
});

describe('export and import', () => {
  it('packs chosen scores without personal data and with a readable file name', async () => {
    addToLibrary(score('a', { title: 'Clair de lune: No. 3' }), pdf('a'));
    const res = await exportScoresPackage([store.scores.get('a')!]);
    expect(res.filename).toBe('Clair_de_lune_No_3.foliolib');
    expect(res.scoreCount).toBe(1);
    expect(res.pageCount).toBe(2);
    expect(res.totalBytes).toBe(res.blob.size);
    const manifest = await readManifest(res.blob);
    expect(manifest.kind).toBe('scores');
    expect(manifest.playlists).toEqual([]);
    expect(manifest.settings).toBeUndefined();
    const record = manifest.scores[0].record;
    expect(record.favorite).toBe(false);
    expect(record.playlistIds).toEqual([]);
    expect(record.lastOpenedAt).toBe(0);
    expect(record.lastCursor).toBe(0);
    expect(record.composer).toBe('Chopin');
  });

  it('names a several-score package by count and leaves out scores without a PDF', async () => {
    addToLibrary(score('a'), pdf('a'));
    addToLibrary(score('b'), pdf('b'));
    const missing = score('gone');
    const res = await exportScoresPackage([store.scores.get('a')!, store.scores.get('b')!, missing]);
    expect(res.scoreCount).toBe(2);
    expect(res.filename).toMatch(/^Folio-2-scores-\d{4}-\d{2}-\d{2}\.foliolib$/);
  });

  it('restores a full backup into an empty library, byte for byte', async () => {
    const strokes = [{ id: 'ink1' }] as unknown as ScoreRecord['annotations']['strokes'];
    addToLibrary(score('a', { tags: ['Recital'], annotations: { strokes, stickers: [], textLabels: [] } }), pdf('aaaa'));
    addToLibrary(score('b'), pdf('bb'));
    store.playlists.set('pl1', { id: 'pl1', name: 'Concert', color: '#f00', createdAt: 1 });
    store.settings = { ...store.settings, recentLimit: 12 };
    const backup = await exportFullLibrary();
    expect(backup.filename).toMatch(/^Folio-Library-Backup-\d{4}-\d{2}-\d{2}\.foliolib$/);
    expect(backup.playlistCount).toBe(1);

    clearLibrary();
    const res = await importFullLibrary(asFile(backup.blob));
    expect(res).toEqual({ importedScores: 2, copiedScores: 0, updatedScores: 0, skippedScores: 0, importedPlaylists: 1 });
    expect(store.pdfs.get('a')).toEqual(pdf('aaaa'));
    expect(store.pdfs.get('b')).toEqual(pdf('bb'));
    expect(store.scores.get('a')?.annotations.strokes).toEqual(strokes);
    // A full backup keeps favourites and how the score was added.
    expect(store.scores.get('a')?.favorite).toBe(true);
    expect(store.scores.get('a')?.sourceKind).toBe('pdf');
    expect(store.scores.get('a')?.pdfHash).toMatch(/^sha256:/);
    expect(store.playlists.get('pl1')?.name).toBe('Concert');
    expect(store.settings.recentLimit).toBe(12);
    expect(store.tags).toContain('Recital');
    expect(holdUpdates).toHaveBeenCalledTimes(1);
  });

  it('skips scores already here, so importing twice adds nothing', async () => {
    addToLibrary(score('a'), pdf('a'));
    const backup = await exportFullLibrary();
    const res = await importFullLibrary(asFile(backup.blob));
    expect(res).toEqual({ importedScores: 0, copiedScores: 0, updatedScores: 0, skippedScores: 1, importedPlaylists: 0 });
    expect(store.scores.size).toBe(1);
  });

  it('gives a score already here the recordings it lacks, and changes nothing else on it', async () => {
    const link = (id: string, youtubeId: string, title: string): ScoreRecording => ({ id, youtubeId, title, kind: 'reference', addedAt: 1 });
    const theirs = [link('r1', 'aaaaaaaaaaa', 'Theirs'), link('r2', 'bbbbbbbbbbb', 'New')];
    addToLibrary(score('a', { recordings: theirs }), pdf('a'));
    addToLibrary(score('b', { recordings: theirs }), pdf('b'));
    addToLibrary(score('c'), pdf('c'));
    const backup = await exportFullLibrary();
    clearLibrary();
    // One known by its id and changed since; one imported by itself, so known by its PDF alone.
    const mine = link('mine', 'aaaaaaaaaaa', 'My name for it');
    const strokes = [{ id: 'ink1' }] as unknown as ScoreRecord['annotations']['strokes'];
    const before = score('a', { title: 'Renamed', favorite: false, recordings: [mine], annotations: { strokes, stickers: [], textLabels: [] } });
    addToLibrary(before, pdf('a'));
    addToLibrary(score('local', { title: 'Score b' }), pdf('b'));
    addToLibrary(score('c'), pdf('c'));

    const res = await importFullLibrary(asFile(backup.blob));
    expect(res).toMatchObject({ importedScores: 0, updatedScores: 2, skippedScores: 1 });
    expect(describeLibraryImport({ ...res, importedPlaylists: 0 })).toBe('Recordings added to 2 scores, 1 already on this device');
    expect(store.scores.get('a')).toEqual({ ...before, recordings: [mine, theirs[1]] });
    expect(store.scores.get('local')?.recordings).toEqual(theirs);
    expect(store.scores.size).toBe(3);

    const again = await importFullLibrary(asFile(backup.blob));
    expect(again).toMatchObject({ updatedScores: 0, skippedScores: 3 });
    expect(
      describeLibraryImport({ importedScores: 3, copiedScores: 0, updatedScores: 1, skippedScores: 2, importedPlaylists: 0 }),
    ).toBe('3 added, recordings added to 1 score, 2 already on this device');
  });

  it('adds a numbered copy when the backup has annotations this device lacks', async () => {
    const marked = score('a', { jumpMarkers: [{ id: 'jump1' }] as unknown as ScoreRecord['jumpMarkers'] });
    addToLibrary(marked, pdf('a'));
    const backup = await exportScoresPackage([marked]);
    // This device has the same PDF under the same title, under another id, without the marks.
    clearLibrary();
    addToLibrary(score('local', { title: 'Score a' }), pdf('a'));
    const res = await importFullLibrary(asFile(backup.blob));
    expect(res).toMatchObject({ importedScores: 1, copiedScores: 1, skippedScores: 0 });
    const copy = store.scores.get('a')!;
    expect(copy.title).toBe('Score a (2)');
    expect(copy.sourceKind).toBe('shared');
  });

  it('keeps the same PDF under another title as its own score', async () => {
    addToLibrary(score('a', { title: 'Part 1' }), pdf('same'));
    const backup = await exportScoresPackage([store.scores.get('a')!]);
    clearLibrary();
    addToLibrary(score('local', { title: 'Part 2' }), pdf('same'));
    const res = await importFullLibrary(asFile(backup.blob));
    expect(res.importedScores).toBe(1);
    expect(store.scores.get('a')?.title).toBe('Part 1');
  });

  it('treats a known id as already here, unless it brings new marks, then gives it a new id', async () => {
    addToLibrary(score('a', { title: 'Mine' }), pdf('mine'));
    const body = pdf('theirs');
    const entry = (over: Partial<ScoreRecord>) => ({
      version: 1,
      playlists: [],
      customTags: [],
      scores: [{ record: score('a', { title: 'Mine', ...over }), pdfByteLength: body.length }],
    });
    const plain = await importFullLibrary(rawBackup(entry({}), body));
    expect(plain.skippedScores).toBe(1);

    const marks = [{ id: 'sticker1' }] as unknown as ScoreRecord['annotations']['stickers'];
    const marked = await importFullLibrary(
      rawBackup(entry({ annotations: { strokes: [], stickers: marks, textLabels: [] } }), body),
    );
    expect(marked).toMatchObject({ importedScores: 1, copiedScores: 1 });
    const copy = [...store.scores.values()].find((s) => s.id !== 'a')!;
    expect(copy.title).toBe('Mine (2)');
    expect(store.pdfs.get(copy.id)).toEqual(body);
    expect(store.scores.get('a')?.annotations.stickers).toEqual([]);
  });
});

describe('corrupt or foreign files', () => {
  it('rejects files that are too short or not backups', async () => {
    await expect(importFullLibrary(new File(['tiny'], 'x.foliolib'))).rejects.toThrow('not a valid');
    await expect(importFullLibrary(new File([pdf('not a backup')], 'x.foliolib'))).rejects.toThrow(
      'not a Folio library backup',
    );
  });

  it('rejects a header longer than the file', async () => {
    await expect(importFullLibrary(rawBackup({ version: 1, scores: [] }, undefined, 9999))).rejects.toThrow(
      'corrupted or incomplete',
    );
    await expect(importFullLibrary(rawBackup({ version: 1, scores: [] }, undefined, 0))).rejects.toThrow(
      'corrupted or incomplete',
    );
  });

  it('rejects other versions', async () => {
    await expect(importFullLibrary(rawBackup({ version: 2, scores: [] }))).rejects.toThrow('Unsupported');
    await expect(importFullLibrary(rawBackup({ version: 1 }))).rejects.toThrow('Unsupported');
  });

  it('names the score where a truncated backup ends', async () => {
    const manifest = {
      version: 1,
      playlists: [],
      customTags: [],
      scores: [{ record: score('a', { title: 'Ballade' }), pdfByteLength: 100 }],
    };
    await expect(importFullLibrary(rawBackup(manifest, pdf('short')))).rejects.toThrow('"Ballade"');
    expect(store.scores.size).toBe(0);
  });

  it('ignores playlists without an id or name', async () => {
    const manifest = {
      version: 1,
      playlists: [{ id: '', name: 'x' }, { id: 'p', name: '' }, null, { id: 'ok', name: 'Fine' }],
      customTags: [],
      scores: [],
    };
    const res = await importFullLibrary(rawBackup(manifest));
    expect(res.importedPlaylists).toBe(1);
    expect([...store.playlists.keys()]).toEqual(['ok']);
  });
});

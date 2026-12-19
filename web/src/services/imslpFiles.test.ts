import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// preview.ts pulls in the WASM engine; only its pure helpers are used here.
vi.mock('../wasm/engine', () => ({ imagesToPdf: vi.fn() }));
vi.mock('./imslpClient', () => ({
  fetchImslpWork: vi.fn(),
  searchImslp: vi.fn(),
  fetchImslpPageImage: vi.fn(),
}));

import { fetchImslpWork, searchImslp, type ImslpFileItem } from './imslpClient';
import {
  lookupImslpFile,
  parseImslpFileName,
  stripImslpPrefix,
  titleFromFileName,
} from './imslpFiles';

describe('parseImslpFileName', () => {
  it('splits a modern name with a work page id', () => {
    expect(
      parseImslpFileName('IMSLP299915-PMLP245138-Kreisler_-_Praeludium_and_Allegro_-_Violin.pdf'),
    ).toEqual({
      fileNo: '299915',
      workPageId: '245138',
      readable: 'Kreisler - Praeludium and Allegro - Violin',
    });
  });

  it('handles older names without a PMLP part and drops leading zeros', () => {
    expect(parseImslpFileName('IMSLP02318-Chopin_Op9.pdf')).toEqual({
      fileNo: '2318',
      workPageId: null,
      readable: 'Chopin Op9',
    });
  });

  it('drops the "(1)" a browser adds to a second download', () => {
    expect(parseImslpFileName('IMSLP123-PMLP456-Chopin_-_Nocturnes_Op9 (1).pdf')?.readable).toBe(
      'Chopin - Nocturnes Op9',
    );
  });

  it('is case-insensitive and trims whitespace', () => {
    const parsed = parseImslpFileName('  imslp00042-pmlp007-Bach.PDF  ');
    expect(parsed?.fileNo).toBe('42');
    expect(parsed?.workPageId).toBe('7');
    expect(parsed?.readable).toBe('Bach');
  });

  it('returns null for files that are not IMSLP downloads', () => {
    expect(parseImslpFileName('')).toBeNull();
    expect(parseImslpFileName('Nocturne.pdf')).toBeNull();
    expect(parseImslpFileName('My IMSLP123-Bach.pdf')).toBeNull();
    expect(parseImslpFileName('IMSLP-Bach.pdf')).toBeNull();
  });

  it('gives an empty readable part when nothing follows the prefix', () => {
    expect(parseImslpFileName('IMSLP12345-PMLP678-.pdf')?.readable).toBe('');
  });
});

describe('titleFromFileName', () => {
  it('uses the readable part of an IMSLP name', () => {
    expect(titleFromFileName('IMSLP556123-PMLP03722-Clara_Schumann_-_Trio_-_Score.pdf')).toBe(
      'Clara Schumann - Trio - Score',
    );
  });

  it('turns underscores and dashes into spaces for other files', () => {
    expect(titleFromFileName('moonlight_sonata--mvt-1.pdf')).toBe('moonlight sonata mvt 1');
  });

  it('only strips the last extension', () => {
    expect(titleFromFileName('Op.10 No.3.pdf')).toBe('Op.10 No.3');
  });

  it('falls back to the IMSLP name when the readable part is empty', () => {
    expect(titleFromFileName('IMSLP12345-PMLP678-.pdf')).toBe('IMSLP12345 PMLP678');
  });

  it('never returns an empty title', () => {
    expect(titleFromFileName('___.pdf')).toBe('___.pdf');
    expect(titleFromFileName('')).toBe('');
  });

  it('keeps accents and non-Latin letters', () => {
    expect(titleFromFileName('Dvořák_-_Humoreske.pdf')).toBe('Dvořák Humoreske');
    expect(titleFromFileName('ショパン_夜想曲.pdf')).toBe('ショパン 夜想曲');
  });
});

describe('stripImslpPrefix', () => {
  it('removes the IMSLP and PMLP prefix from a share-sheet title', () => {
    expect(stripImslpPrefix('IMSLP556123-PMLP03722-Clara Schumann - Trio - Score')).toBe(
      'Clara Schumann - Trio - Score',
    );
  });

  it('keeps "Op.10" and other dots intact', () => {
    expect(stripImslpPrefix('IMSLP1234-Chopin Etudes Op.10')).toBe('Chopin Etudes Op.10');
    expect(stripImslpPrefix('Chopin Etudes Op.10')).toBe('Chopin Etudes Op.10');
  });

  it('turns underscores into spaces only when a prefix was removed', () => {
    expect(stripImslpPrefix('IMSLP99_PMLP12_Bach_Partita_No._2')).toBe('Bach Partita No. 2');
    expect(stripImslpPrefix('My_Title')).toBe('My_Title');
  });

  it('leaves titles without the prefix exactly as they are', () => {
    expect(stripImslpPrefix('  Nocturne  ')).toBe('  Nocturne  ');
    expect(stripImslpPrefix('')).toBe('');
    expect(stripImslpPrefix('IMSLPish title')).toBe('IMSLPish title');
  });

  it('keeps the original when only the prefix is there', () => {
    expect(stripImslpPrefix('IMSLP12345-')).toBe('IMSLP12345-');
  });
});

describe('lookupImslpFile', () => {
  const fetchMock = vi.fn();
  const work = {
    pageTitle: 'Trio, Op.17 (Schumann, Clara)',
    workTitle: 'Piano Trio, Op.17',
    composer: 'Schumann, Clara',
    pageUrl: '',
    alternativeTitle: null,
    opus: 'Op.17',
    key: 'G minor',
    year: '1846; first performed…',
    period: null,
    instrumentation: 'Violin, Cello, Piano',
    movements: null,
    scoreCount: 2,
    arrangementCount: 0,
    thumbUrl: null,
  };
  const file = (over: Partial<ImslpFileItem>): ImslpFileItem =>
    ({
      fileName: 'IMSLP556123-PMLP03722-Clara_Schumann_-_Trio_-_Score.pdf',
      imslpId: null,
      displayName: 'Complete Score',
      ...over,
    }) as ImslpFileItem;

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    vi.mocked(fetchImslpWork).mockReset();
    vi.mocked(searchImslp).mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('returns null for non-IMSLP files without touching the network', async () => {
    expect(await lookupImslpFile('Nocturne.pdf')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('finds the work for a modern name and uses the plain work title for a full score', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ pageTitle: work.pageTitle }) });
    vi.mocked(fetchImslpWork).mockResolvedValue({
      work,
      files: [file({})],
    } as never);
    const res = await lookupImslpFile('IMSLP556123-PMLP03722-Clara_Schumann_-_Trio_-_Score.pdf');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/imslp/file?name=IMSLP556123');
    expect(res?.title).toBe('Piano Trio, Op.17');
    expect(res?.composer).toBe('Schumann, Clara');
    expect(res?.meta.details?.year).toBe('1846');
    expect(res?.edition?.displayName).toBe('Complete Score');
  });

  it('adds the part name when the file is one part of several', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ pageTitle: work.pageTitle }) });
    vi.mocked(fetchImslpWork).mockResolvedValue({
      work,
      files: [file({ fileName: 'IMSLP700001-PMLP03722-Trio_Violin.pdf', displayName: 'Violin' })],
    } as never);
    const res = await lookupImslpFile('IMSLP700001-PMLP03722-Trio_Violin.pdf');
    expect(res?.title).toBe('Piano Trio, Op.17 – Violin');
  });

  it('returns null (and can retry later) when the server answers with an error', async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) });
    expect(await lookupImslpFile('IMSLP800001-PMLP1-Thing.pdf')).toBeNull();
    // Let the cache drop the failed lookup.
    await Promise.resolve();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ pageTitle: work.pageTitle }) });
    vi.mocked(fetchImslpWork).mockResolvedValue({ work, files: [] } as never);
    expect((await lookupImslpFile('IMSLP800001-PMLP1-Thing.pdf'))?.title).toBe('Piano Trio, Op.17');
  });

  it('never throws when fetch rejects', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    await expect(lookupImslpFile('IMSLP900001-PMLP2-Thing.pdf')).resolves.toBeNull();
  });

  it('matches an old name by searching and checking the exact file number', async () => {
    vi.mocked(searchImslp).mockResolvedValue({
      results: [{ pageTitle: 'Wrong work' }, { pageTitle: 'Right work' }],
    } as never);
    vi.mocked(fetchImslpWork).mockImplementation(async (title: string) =>
      title === 'Right work'
        ? ({ work: { ...work, workTitle: 'Nocturnes, Op.9' }, files: [file({ imslpId: '02318' })] } as never)
        : ({ work, files: [file({ fileName: 'IMSLP99999-Other.pdf' })] } as never),
    );
    const res = await lookupImslpFile('IMSLP02318-Chopin_Op9_Nocturnes.pdf');
    expect(vi.mocked(searchImslp).mock.calls[0][0]).toEqual({ q: 'Chopin Op9 Nocturnes', by: 'any' });
    expect(res?.title).toBe('Nocturnes, Op.9');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not search for old names with too few letters', async () => {
    expect(await lookupImslpFile('IMSLP00001-Op9.pdf')).toBeNull();
    expect(searchImslp).not.toHaveBeenCalled();
  });
});

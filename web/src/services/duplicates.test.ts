import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../storage/db', () => ({
  getScorePdf: vi.fn(),
  setScorePdfHash: vi.fn(),
}));

import { getScorePdf, setScorePdfHash } from '../storage/db';
import type { ScoreRecord } from '../types/score';
import { countPdfMarks, findSamePdf, fingerprintPdf, hasMarks, sameTitle, uniqueTitle } from './duplicates';

const bytes = (text: string) => new TextEncoder().encode(text);

function score(over: Partial<ScoreRecord>): ScoreRecord {
  return {
    id: 'id',
    title: 'Title',
    composer: '',
    arranger: '',
    artist: '',
    instrumentation: '',
    tags: [],
    favorite: false,
    playlistIds: [],
    pageCount: 4,
    addedAt: 0,
    lastOpenedAt: 0,
    lastCursor: 0,
    layout: { pagesPerView: 1, flipStep: 1, orientation: 'horizontal', flipOrder: null },
    annotations: { strokes: [], stickers: [], textLabels: [] },
    jumpMarkers: [],
    annotationsVisible: true,
    practiceLog: [],
    sourceKind: 'pdf',
    ...over,
  } as ScoreRecord;
}

describe('fingerprintPdf', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses SHA-256 when the browser offers it', async () => {
    expect(await fingerprintPdf(bytes('abc'))).toBe(
      'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('only hashes the bytes in view, not the whole buffer behind them', async () => {
    const big = bytes('xxabcxx');
    expect(await fingerprintPdf(big.subarray(2, 5))).toBe(await fingerprintPdf(bytes('abc')));
  });

  it('falls back to FNV-1a plus length without crypto.subtle', async () => {
    vi.stubGlobal('crypto', {});
    expect(await fingerprintPdf(new Uint8Array())).toBe('fnv1a:811c9dc5-0');
    expect(await fingerprintPdf(bytes('a'))).toBe('fnv1a:e40c292c-1');
    expect(await fingerprintPdf(bytes('ab'))).not.toBe(await fingerprintPdf(bytes('ba')));
  });
});

describe('hasMarks', () => {
  it('is false for a clean score, even with missing fields', () => {
    expect(hasMarks(score({}))).toBe(false);
    expect(hasMarks({ annotations: undefined, jumpMarkers: undefined } as never)).toBe(false);
  });

  it('counts strokes, stickers, text labels and jump buttons', () => {
    const base = score({});
    expect(hasMarks({ ...base, annotations: { ...base.annotations, strokes: [{} as never] } })).toBe(true);
    expect(hasMarks({ ...base, annotations: { ...base.annotations, stickers: [{} as never] } })).toBe(true);
    expect(hasMarks({ ...base, annotations: { ...base.annotations, textLabels: [{} as never] } })).toBe(true);
    expect(hasMarks({ ...base, jumpMarkers: [{} as never] })).toBe(true);
  });
});

describe('sameTitle', () => {
  it('ignores case, outer spacing, inner spacing and a " (n)" number', () => {
    expect(sameTitle('Nocturne', 'nocturne')).toBe(true);
    expect(sameTitle('  Nocturne in  E♭ ', 'nocturne in e♭')).toBe(true);
    expect(sameTitle('Nocturne (3)', 'Nocturne')).toBe(true);
  });

  it('keeps titles that only look alike apart', () => {
    expect(sameTitle('Nocturne (2a)', 'Nocturne')).toBe(false);
    expect(sameTitle('Nocturne No. 2', 'Nocturne')).toBe(false);
    expect(sameTitle('Étude', 'Etude')).toBe(false);
  });
});

describe('uniqueTitle', () => {
  it('keeps a free title, trimmed', () => {
    expect(uniqueTitle('  Nocturne ', [])).toBe('Nocturne');
    expect(uniqueTitle('Nocturne', ['Nocturne (2)'])).toBe('Nocturne');
  });

  it('numbers a taken title, ignoring case', () => {
    expect(uniqueTitle('Nocturne', ['nocturne'])).toBe('Nocturne (2)');
    expect(uniqueTitle('Nocturne', ['Nocturne', 'NOCTURNE (2)', 'Nocturne (3)'])).toBe('Nocturne (4)');
  });

  it('continues from an existing number instead of adding a second one', () => {
    expect(uniqueTitle('Nocturne (2)', ['Nocturne (2)'])).toBe('Nocturne (3)');
    expect(uniqueTitle('Nocturne (1)', ['Nocturne (1)'])).toBe('Nocturne (2)');
  });

  it('copes with a thousand copies', () => {
    const taken = ['Scale', ...Array.from({ length: 999 }, (_, i) => `Scale (${i + 2})`)];
    expect(uniqueTitle('Scale', taken)).toBe('Scale (1001)');
  });
});

describe('findSamePdf', () => {
  beforeEach(() => {
    vi.mocked(getScorePdf).mockReset();
    vi.mocked(setScorePdfHash).mockReset().mockResolvedValue(undefined);
  });

  it('returns null when the incoming score has no fingerprint', async () => {
    expect(await findSamePdf([score({ id: 'a' })], { id: 'b', pageCount: 4, title: 'Title' })).toBeNull();
  });

  it('finds the same bytes under the same title, preferring the exact title', async () => {
    const hash = await fingerprintPdf(bytes('pdf'));
    const numbered = score({ id: 'n', title: 'Title (2)', pdfHash: hash });
    const exact = score({ id: 'e', title: 'title', pdfHash: hash });
    const found = await findSamePdf([numbered, exact], {
      id: 'new',
      pageCount: 4,
      title: 'Title',
      pdfHash: hash,
    });
    expect(found?.id).toBe('e');
    expect(getScorePdf).not.toHaveBeenCalled();
  });

  it('skips itself, other page counts and other titles', async () => {
    const hash = await fingerprintPdf(bytes('pdf'));
    const library = [
      score({ id: 'self', pdfHash: hash }),
      score({ id: 'pages', pageCount: 5, pdfHash: hash }),
      score({ id: 'named', title: 'Other', pdfHash: hash }),
    ];
    expect(
      await findSamePdf(library, { id: 'self', pageCount: 4, title: 'Title', pdfHash: hash }),
    ).toBeNull();
  });

  it('works out and saves the fingerprint of an older score that has none', async () => {
    const hash = await fingerprintPdf(bytes('pdf'));
    vi.mocked(getScorePdf).mockResolvedValue(bytes('pdf'));
    const found = await findSamePdf([score({ id: 'old' })], {
      id: 'new',
      pageCount: 4,
      title: 'Title',
      pdfHash: hash,
    });
    expect(found?.id).toBe('old');
    expect(setScorePdfHash).toHaveBeenCalledWith('old', hash);
  });

  it('recomputes, without overwriting, a fingerprint made another way', async () => {
    const hash = await fingerprintPdf(bytes('pdf'));
    vi.mocked(getScorePdf).mockResolvedValue(bytes('pdf'));
    const found = await findSamePdf([score({ id: 'fnv', pdfHash: 'fnv1a:00000000-3' })], {
      id: 'new',
      pageCount: 4,
      title: 'Title',
      pdfHash: hash,
    });
    expect(found?.id).toBe('fnv');
    expect(setScorePdfHash).not.toHaveBeenCalled();
  });

  it('returns null when the bytes differ or the PDF is gone', async () => {
    const hash = await fingerprintPdf(bytes('pdf'));
    vi.mocked(getScorePdf).mockResolvedValueOnce(bytes('other')).mockResolvedValueOnce(null);
    expect(
      await findSamePdf([score({ id: 'a' }), score({ id: 'b' })], {
        id: 'new',
        pageCount: 4,
        title: 'Title',
        pdfHash: hash,
      }),
    ).toBeNull();
  });
});

describe('countPdfMarks', () => {
  it('counts ink, stickers and text, but not jump buttons, which no PDF shows', () => {
    const annotations = { strokes: [{}, {}], stickers: [{}], textLabels: [{}] } as never;
    expect(countPdfMarks({ annotations })).toBe(4);
    expect(countPdfMarks(score({ jumpMarkers: [{}] as never }))).toBe(0);
  });
});

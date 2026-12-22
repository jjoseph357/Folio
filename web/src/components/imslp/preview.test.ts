import { describe, expect, it, vi } from 'vitest';

// The WASM engine and the network client aren't needed for the pure helpers.
vi.mock('../../services/imagePdf', () => ({ imagesToPdf: vi.fn(async () => new Uint8Array([1])) }));
vi.mock('../../services/imslpClient', () => ({ fetchImslpPageImage: vi.fn() }));

import { fetchImslpPageImage, type ImslpFileItem, type ImslpWorkSummary } from '../../services/imslpClient';
import { imagesToPdf } from '../../services/imagePdf';
import { buildSamplePdf, imslpScoreMeta, keyIn, pickPlayableEdition } from './preview';

const edition = (over: Partial<ImslpFileItem>) => ({ displayName: '', ...over }) as ImslpFileItem;
const work = (over: Partial<ImslpWorkSummary>) => ({ workTitle: 'W', ...over }) as ImslpWorkSummary;

describe('keyIn', () => {
  it('finds a key inside a longer label', () => {
    expect(keyIn('12. Allegro (G♯ minor)')).toBe('G♯ minor');
    expect(keyIn('Sonata in Bb major')).toBe('B♭ major');
    expect(keyIn('Prelude in a minor')).toBe('A minor');
  });

  it('spells sharps and flats with symbols', () => {
    expect(keyIn('E-flat major')).toBe('E♭ major');
    expect(keyIn('F sharp minor')).toBe('F♯ minor');
    expect(keyIn('C# MINOR')).toBe('C♯ minor');
    expect(keyIn('D♭ Major')).toBe('D♭ major');
  });

  it('returns undefined when there is no key', () => {
    expect(keyIn(undefined)).toBeUndefined();
    expect(keyIn(null)).toBeUndefined();
    expect(keyIn('')).toBeUndefined();
    expect(keyIn('Complete Score')).toBeUndefined();
    expect(keyIn('Hmajor')).toBeUndefined();
  });

  it('in whole mode, accepts only text that is a key', () => {
    expect(keyIn('E-flat major', true)).toBe('E-flat major');
    expect(keyIn('D major / D minor', true)).toBe('D major / D minor');
    expect(keyIn('See below: D major', true)).toBeUndefined();
    expect(keyIn('C major, though the finale modulates widely through all keys', true)).toBeUndefined();
    expect(keyIn('B', true)).toBeUndefined();
  });
});

describe('imslpScoreMeta', () => {
  it('is empty with nothing to go on', () => {
    expect(imslpScoreMeta(null, null)).toEqual({
      instrumentation: undefined,
      arranger: undefined,
      details: undefined,
    });
  });

  it("prefers the file's own key over the work's", () => {
    const meta = imslpScoreMeta(work({ key: 'E major' }), edition({ displayName: 'No.12 (G♯ minor)' }));
    expect(meta.details?.key).toBe('G♯ minor');
    expect(imslpScoreMeta(work({ key: 'E major' }), null).details?.key).toBe('E major');
    expect(imslpScoreMeta(work({ key: 'Various; see the list of movements below' }), null).details).toBeUndefined();
  });

  it("keeps the year out of IMSLP's notes and adds it to the publisher only once", () => {
    const meta = imslpScoreMeta(
      work({ year: '1901; initially completed 20 November', opus: 'Op.18' }),
      edition({ publisher: 'Leipzig: Breitkopf & Härtel, 1879.', publishedYear: '1879' }),
    );
    expect(meta.details).toEqual({ catalog: 'Op.18', year: '1901', publisher: 'Leipzig: Breitkopf & Härtel, 1879' });
    expect(imslpScoreMeta(null, edition({ publisher: 'Henle', publishedYear: '1998' })).details?.publisher).toBe(
      'Henle, 1998',
    );
    expect(imslpScoreMeta(null, edition({ publisher: '', publishedYear: '1900' })).details?.publisher).toBe('1900');
  });

  it('drops placeholder editors but keeps real names', () => {
    const editorOf = (editor: string) => imslpScoreMeta(null, edition({ editor })).details?.editor;
    for (const none of ['First edition', '1st Edition', 'Unknown', 'n/a', 'N/A', 'None', 'Anonymous']) {
      expect(editorOf(none)).toBeUndefined();
    }
    expect(editorOf('Ewald Zimmermann')).toBe('Ewald Zimmermann');
    expect(editorOf('Nadia Boulanger')).toBe('Nadia Boulanger');
    expect(editorOf('Nonesuch Editors')).toBe('Nonesuch Editors');
  });

  it('trims instrumentation and arranger, dropping blanks', () => {
    const meta = imslpScoreMeta(work({ instrumentation: '  Piano ' }), edition({ arranger: '   ' }));
    expect(meta.instrumentation).toBe('Piano');
    expect(meta.arranger).toBeUndefined();
  });
});

describe('pickPlayableEdition', () => {
  it('picks the first original score with a page image', () => {
    const files = [
      edition({ displayName: 'no image', isArrangement: false, thumbUrl: null }),
      edition({ displayName: 'arrangement', isArrangement: true, thumbUrl: 't1' }),
      edition({ displayName: 'original', isArrangement: false, thumbUrl: 't2' }),
    ];
    expect(pickPlayableEdition(files)?.displayName).toBe('original');
  });

  it('falls back to an arrangement, then to nothing', () => {
    expect(
      pickPlayableEdition([edition({ displayName: 'arr', isArrangement: true, thumbUrl: 't' })])?.displayName,
    ).toBe('arr');
    expect(pickPlayableEdition([edition({ thumbUrl: null })])).toBeNull();
    expect(pickPlayableEdition([])).toBeNull();
  });
});

describe('buildSamplePdf', () => {
  it('fetches each distinct page image once and skips failures', async () => {
    vi.mocked(fetchImslpPageImage).mockImplementation(async (url: string) => {
      if (url === 'bad') throw new Error('404');
      return new Uint8Array([url.length]);
    });
    const res = await buildSamplePdf(edition({ thumbUrl: 'first', previewUrl: 'first' }));
    expect(fetchImslpPageImage).toHaveBeenCalledTimes(1);
    expect(res.pages).toBe(1);
    expect(imagesToPdf).toHaveBeenCalledWith([new Uint8Array([5])]);
  });

  it('throws when no page image can be had', async () => {
    vi.mocked(fetchImslpPageImage).mockRejectedValue(new Error('offline'));
    await expect(buildSamplePdf(edition({ thumbUrl: 'bad', previewUrl: null }))).rejects.toThrow(
      'no page images',
    );
  });
});

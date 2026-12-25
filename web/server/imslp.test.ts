// The server's reading of IMSLP pages and searches. IMSLP itself is never asked: any request
// fails the test.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanWikiValue,
  extractImslpPdfsFromWikitext,
  handleImslpImage,
  keyName,
  matchNote,
  parseImslpTitle,
  parseWorkWikitext,
  readSearchParams,
  searchVariants,
} from '../../worker/src/imslp';

const asked = vi.fn();
beforeEach(() => {
  asked.mockImplementation(async () => {
    throw new Error('a test tried to reach the internet');
  });
  vi.stubGlobal('fetch', asked);
});

const PAGE = `{{#fte:imslppage
| *****FILES***** =
===Scores===
{{#fte:imslpfile
|File Name 1=PMLP02312-Part.pdf
|File Description 1=Violin part
|File Name 2=PMLP02312-Score.pdf
|File Description 2=Complete Score
|Thumb Filename=PMLP02312-Score.png
}}
===Arrangements===
{{#fte:imslpfile
|File Name 1=PMLP02312-Guitar.pdf
|File Description 1=Complete Score
|Arranger={{LinkArr|Francisco|Tárrega|1852|1909}}
}}
| *****WORK INFO***** =
|Work Title=Violin Sonata No.5
|Alternative Title=''Spring''
|Opus/Catalogue Number=Op.24
|Key={{key|F}}
|Year/Date of Composition=1800{{br}}–01
|Piece Style=Classical
|Instrumentation=violin, piano
}}`;

describe('reading a work page', () => {
  it('finds what the work is', () => {
    expect(parseWorkWikitext(PAGE)).toMatchObject({
      isWorkPage: true,
      workTitle: 'Violin Sonata No.5',
      alternativeTitle: 'Spring',
      opus: 'Op.24',
      key: 'F major',
      period: 'Classical',
      instrumentation: 'violin, piano',
    });
  });

  it('counts scores and arrangements apart, and previews the complete score', () => {
    const work = parseWorkWikitext(PAGE);
    expect([work.scoreCount, work.arrangementCount]).toEqual([2, 1]);
    expect(work.mainPdf).toBe('PMLP02312-Score.pdf');
    expect(work.thumbFile).toBe('PMLP02312-Score.png');
  });

  it('lists every PDF', () => {
    expect(extractImslpPdfsFromWikitext(PAGE).map(([name]) => name)).toEqual([
      'PMLP02312-Part.pdf',
      'PMLP02312-Score.pdf',
      'PMLP02312-Guitar.pdf',
    ]);
  });

  it('a page that is no work is not taken for one', () => {
    expect(parseWorkWikitext('Welcome to the library').isWorkPage).toBe(false);
  });
});

describe('names and keys', () => {
  it('splits a page title into the work and the composer, the first name first', () => {
    expect(parseImslpTitle('Nocturnes,_Op.9_(Chopin,_Frédéric)')).toEqual(['Nocturnes, Op.9', 'Frédéric Chopin']);
    expect(parseImslpTitle('Folk Songs (Anonymous)')).toEqual(['Folk Songs', 'Anonymous']);
    expect(parseImslpTitle('Greensleeves')).toEqual(['Greensleeves', '']);
  });

  it('spells keys out', () => {
    expect(['Eb', 'c#', 'F', 'b', 'various'].map(keyName)).toEqual([
      'E-flat major',
      'C-sharp minor',
      'F major',
      'B minor',
      'various',
    ]);
  });

  it('leaves no wiki markup in what people read', () => {
    expect(cleanWikiValue("'''Allegro''' [[Sonata|sonata]]<ref>note</ref>")).toBe('Allegro sonata');
    expect(cleanWikiValue('{{LinkEd|Ignaz|Friedman}} &amp; others')).toBe('Ignaz Friedman & others');
  });
});

describe('searching', () => {
  it('tries again without the words that describe a version, then with fewer words', () => {
    const tries = searchVariants('Pas de deux arr. Pletnev');
    expect(tries[0]).toEqual({ term: 'Pas de deux Pletnev', dropped: [] });
    expect(tries).toContainEqual({ term: 'Pas de deux', dropped: ['Pletnev'] });
  });

  it('says where the words were found when the title does not', () => {
    const text = '|Movements=No.14 Pas de deux';
    expect(matchNote('pas de deux', 'The Nutcracker (Tchaikovsky, Pyotr)', text)).toContain('Pas de deux');
    expect(matchNote('nutcracker', 'The Nutcracker (Tchaikovsky, Pyotr)', text)).toBeNull();
  });

  it('takes odd search settings as the usual ones', () => {
    const p = readSearchParams(new URLSearchParams({ q: ' chopin ', by: 'everything', offset: '-5', order: 'x' }));
    expect(p).toMatchObject({ q: 'chopin', by: 'any', offset: 0, order: 'popular', exact: false });
  });
});

describe('fetching pictures', () => {
  it('fetches page pictures from IMSLP and nothing else', async () => {
    for (const url of [
      'https://example.com/images/a.png',
      'http://imslp.org/images/a.png',
      'https://imslp.org.example.com/images/a.png',
      'https://imslp.org/wiki/Special:UserLogin',
      'https://imslp.org/images/a.pdf',
      'not an address',
    ]) {
      expect((await handleImslpImage(url)).status, url).toBe(400);
    }
    expect(asked).not.toHaveBeenCalled();
  });
});

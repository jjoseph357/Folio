import { describe, expect, it } from 'vitest';
import { groupComposers, parseComposer, UNKNOWN_COMPOSER } from './composerNames';

describe('parseComposer', () => {
  it('files "Ludwig van Beethoven" under B, not V', () => {
    const p = parseComposer('Ludwig van Beethoven');
    expect(p?.surname).toBe('Beethoven');
    expect(p?.sortKey).toBe('beethoven ludwig');
  });

  it('reads "Surname, Given" the same as "Given Surname"', () => {
    const a = parseComposer('Beethoven, Ludwig van');
    const b = parseComposer('Ludwig van Beethoven');
    expect(a).toEqual(b);
  });

  it('gives the same initials for "J.S.", "J. S." and "Johann Sebastian"', () => {
    expect(parseComposer('J.S. Bach')?.initials).toBe('js');
    expect(parseComposer('Bach, J. S.')?.initials).toBe('js');
    expect(parseComposer('Johann Sebastian Bach')?.initials).toBe('js');
    expect(parseComposer('C.P.E. Bach')?.initials).toBe('cpe');
  });

  it('ignores life dates in brackets', () => {
    expect(parseComposer('Bach, Johann Sebastian (1685–1750)')?.sortKey).toBe(
      'bach johann sebastian',
    );
  });

  it('folds accents in the sort key but keeps them in the surname', () => {
    const p = parseComposer('Antonín Dvořák');
    expect(p?.sortKey).toBe('dvorak antonin');
    expect(p?.surname).toBe('Dvořák');
    expect(p?.family).toBe(parseComposer('Antonin Dvorak')?.family);
  });

  it("files d'Indy under I and de Falla under F", () => {
    expect(parseComposer("Vincent d'Indy")?.surname).toBe('Indy');
    expect(parseComposer('Vincent d’Indy')?.surname).toBe('Indy');
    expect(parseComposer('Manuel de Falla')?.sortKey).toBe('falla manuel');
  });

  it('keeps generational suffixes apart from the surname', () => {
    const ii = parseComposer('Johann Strauss II');
    expect(ii?.surname).toBe('Strauss');
    expect(ii?.family).toBe('strauss|ii');
    expect(parseComposer('Strauss, Johann II')?.family).toBe('strauss|ii');
    expect(parseComposer('Johann Strauss')?.family).toBe('strauss|');
    const jr = parseComposer('John Williams, Jr.');
    expect(jr?.surname).toBe('Williams');
    expect(jr?.family).toBe('williams|jr');
  });

  it('keeps non-person names, CJK names and band names as written', () => {
    expect(parseComposer('Traditional Irish')?.sortKey).toBe('traditional irish');
    expect(parseComposer('Anon.')?.surname).toBe('Anon.');
    expect(parseComposer('坂本龍一')?.surname).toBe('坂本龍一');
    expect(parseComposer('Official HIGE DANdism')?.surname).toBe('Official HIGE DANdism');
  });

  it('still files a name typed all in capitals by surname', () => {
    expect(parseComposer('JOHANN SEBASTIAN BACH')?.surname).toBe('BACH');
    expect(parseComposer('JOHANN SEBASTIAN BACH')?.sortKey).toBe('bach johann sebastian');
  });

  it('leads with the first person of a collaboration and keeps it out of their group', () => {
    for (const raw of ['Bach/Busoni', 'Bach arr. Busoni', 'Bach & Busoni', 'Bach and Busoni']) {
      const p = parseComposer(raw);
      expect(p?.surname).toBe('Bach');
      expect(p?.family.startsWith('=')).toBe(true);
      expect(p?.sortKey).toBe('bach busoni');
    }
  });

  it('does not split names that merely contain "and"', () => {
    expect(parseComposer('Leroy Anderson')?.surname).toBe('Anderson');
    expect(parseComposer('Alexander Scriabin')?.surname).toBe('Scriabin');
  });

  it('returns null for empty input and handles bracket-only names', () => {
    expect(parseComposer('')).toBeNull();
    expect(parseComposer('   ')).toBeNull();
    expect(parseComposer('(Anonymous)')?.surname).toBe('Anonymous');
  });
});

describe('groupComposers', () => {
  const lib = (...composers: string[]) => composers.map((composer, i) => ({ id: `s${i}`, composer }));

  it('puts every spelling of one person in one group', () => {
    const groups = groupComposers(
      lib('Johann Sebastian Bach', 'J.S. Bach', 'Bach, J. S.', 'Bach', 'J. Bach'),
    );
    const keys = new Set([...groups.values()].map((g) => g.key));
    expect(keys.size).toBe(1);
    expect(groups.get('s0')?.label).toBe('Johann Sebastian Bach');
    expect(groups.get('s3')?.surname).toBe('Bach');
  });

  it('does not guess which Bach a bare "Bach" means when there are two', () => {
    const groups = groupComposers(lib('Johann Sebastian Bach', 'C.P.E. Bach', 'Bach', 'J. Bach'));
    const js = groups.get('s0')!.key;
    const cpe = groups.get('s1')!.key;
    expect(js).not.toBe(cpe);
    expect(groups.get('s2')!.key).not.toBe(js);
    expect(groups.get('s2')!.key).not.toBe(cpe);
    // "J." can only be Johann Sebastian here.
    expect(groups.get('s3')!.key).toBe(js);
  });

  it('keeps Johann Strauss I and II apart', () => {
    const groups = groupComposers(lib('Johann Strauss', 'Johann Strauss II'));
    expect(groups.get('s0')!.key).not.toBe(groups.get('s1')!.key);
  });

  it('labels a group with the most used spelling', () => {
    const groups = groupComposers(
      lib('Beethoven, Ludwig van', 'Beethoven, Ludwig van', 'Ludwig van Beethoven'),
    );
    expect(groups.get('s2')!.label).toBe('Beethoven, Ludwig van');
  });

  it('on a tie, prefers the natural order, then the spelling with accents', () => {
    expect(
      groupComposers(lib('Beethoven, Ludwig van', 'Ludwig van Beethoven')).get('s0')!.label,
    ).toBe('Ludwig van Beethoven');
    expect(groupComposers(lib('Antonin Dvorak', 'Antonín Dvořák')).get('s0')!.label).toBe(
      'Antonín Dvořák',
    );
  });

  it('puts scores with no composer in the Unknown group', () => {
    const groups = groupComposers(lib('', '   ', 'Chopin'));
    expect(groups.get('s0')).toEqual({
      key: '',
      label: UNKNOWN_COMPOSER,
      surname: UNKNOWN_COMPOSER,
      sortKey: '',
    });
    expect(groups.get('s1')!.key).toBe('');
    expect(groups.get('s2')!.key).not.toBe('');
  });

  it('sorts groups by surname', () => {
    const groups = groupComposers(
      lib('Ludwig van Beethoven', 'Johann Sebastian Bach', 'Frédéric Chopin', 'Antonín Dvořák'),
    );
    const order = [...groups.values()]
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
      .map((g) => g.surname);
    expect(order).toEqual(['Bach', 'Beethoven', 'Chopin', 'Dvořák']);
  });

  it('handles a large library quickly and returns one entry per score', () => {
    const names = ['J.S. Bach', 'Mozart', 'W. A. Mozart', 'Chopin, Frédéric', 'Clara Schumann'];
    const scores = Array.from({ length: 5000 }, (_, i) => ({
      id: `id${i}`,
      composer: names[i % names.length],
    }));
    const start = performance.now();
    const groups = groupComposers(scores);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(groups.size).toBe(5000);
    expect(groups.get('id1')!.key).toBe(groups.get('id2')!.key);
  });
});

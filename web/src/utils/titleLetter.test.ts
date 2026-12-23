import { describe, expect, it } from 'vitest';
import { titleLetter } from './titleLetter';

describe('titleLetter', () => {
  it('files a letter with an accent under the plain one, as sorting does', () => {
    expect(['Étude', 'étude', 'E\u0301tude', ' Élégie', 'Ärger', 'Çedilla', 'Ærø'].map(titleLetter)).toEqual([
      'E', 'E', 'E', 'E', 'A', 'C', 'A',
    ]);
  });

  it('puts numbers, signs and nothing at all under #', () => {
    expect(['4 Impromptus', '“Moonlight”', '', '♭ study', '月光'].map(titleLetter)).toEqual(['#', '#', '#', '#', '#']);
  });

  it('gives each letter one run in the sorted order, so none comes up twice', () => {
    const order = new Intl.Collator();
    const titles = ['Zigeuner', 'Étude', 'Eroica', 'Elegy', 'Øresund', 'Ode', 'Ozymandias', 'Łódź', 'Lied', 'Lzy', 'Fugue', 'Чайка', '7 Pieces'];
    const letters = titles.sort(order.compare).map(titleLetter);
    const runs = letters.filter((l, i) => l !== letters[i - 1]);
    expect(new Set(runs).size).toBe(runs.length);
  });
});

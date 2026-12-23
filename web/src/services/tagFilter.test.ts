import { describe, expect, it } from 'vitest';
import { countTags, hasEveryTag, renameChosen } from './tagFilter';

const score = (...tags: string[]) => ({ tags });

describe('tags to look through the library by', () => {
  it('counts each score once, whatever the spelling, most used first', () => {
    expect(countTags([score('Baroque', 'baroque '), score('BAROQUE', 'Duet'), score('Duet'), score('Duet', '')])).toEqual([
      { tag: 'Duet', count: 3 },
      { tag: 'Baroque', count: 2 },
    ]);
  });

  it('asks for every chosen tag, and for none when none is chosen', () => {
    expect(hasEveryTag(score('Baroque', 'Duet'), ['duet', 'baroque'])).toBe(true);
    expect(hasEveryTag(score('Baroque'), ['duet', 'baroque'])).toBe(false);
    expect(hasEveryTag(score(), [])).toBe(true);
  });

  it('keeps a renamed tag chosen, and two that became one only once', () => {
    expect(renameChosen(['Duet', 'Spring'], 'duet', 'Duets')).toEqual(['Duets', 'Spring']);
    expect(renameChosen(['Duet', 'Spring'], 'Spring', 'Duet')).toEqual(['Duet']);
    expect(renameChosen(['Duet', 'Spring'], 'Duet', null)).toEqual(['Spring']);
  });
});

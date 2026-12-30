import { describe, expect, it } from 'vitest';
import { cardsAround, cardsNearScreen, likelyToOpenNext, SCORES_TO_SAVE, type CardOnPage } from './savingOrder';

const score = (id: string, lastOpenedAt = 0, addedAt = 0) => ({ id, lastOpenedAt, addedAt });
const ids = (list: { id: string }[]) => list.map((s) => s.id);
/** Cards 300px tall, one per row, the first at `from`. */
const column = (scoreIds: string[], from = 0): CardOnPage[] =>
  scoreIds.map((scoreId, i) => ({ scoreId, top: from + i * 300, bottom: from + i * 300 + 280 }));

describe('likelyToOpenNext', () => {
  it('puts the cards on screen first, in the library order, then the next screenful down', () => {
    const scores = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => score(id));
    // A 1000px window: a-d on screen (d partly), e-g in the next screenful, h further down.
    const order = likelyToOpenNext(scores, column(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']), 1000);
    expect(ids(order).slice(0, 7)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });

  it('leaves out cards scrolled past or far below, unless recently opened', () => {
    const scores = [score('old'), score('far'), score('seen'), score('recent', 5000)];
    const cards = [
      { scoreId: 'old', top: -900, bottom: -620 },
      { scoreId: 'seen', top: 100, bottom: 380 },
      { scoreId: 'far', top: 2500, bottom: 2780 },
      { scoreId: 'recent', top: 5000, bottom: 5280 },
    ];
    const order = likelyToOpenNext(scores, cards, 1000);
    expect(ids(order)[0]).toBe('seen');
    expect(ids(order)[1]).toBe('recent');
  });

  it('then the scores opened or added most recently, each score once', () => {
    const scores = [score('a', 10), score('b', 0, 30), score('c', 20), score('d', 0, 5)];
    const order = likelyToOpenNext(scores, column(['c']), 1000);
    expect(ids(order)).toEqual(['c', 'b', 'a', 'd']);
  });

  it('keeps to the most recent few when no card is drawn (zero height) or the library is hidden', () => {
    const scores = Array.from({ length: SCORES_TO_SAVE + 10 }, (_, i) => score(`s${i}`, i));
    const cards = scores.map((s) => ({ scoreId: s.id, top: 0, bottom: 0 }));
    const order = likelyToOpenNext(scores, cards, 1000);
    expect(order).toHaveLength(SCORES_TO_SAVE);
    expect(order[0].id).toBe(`s${SCORES_TO_SAVE + 9}`);
  });

  it('ignores cards for scores it does not know', () => {
    expect(ids(likelyToOpenNext([score('a')], column(['gone', 'a']), 1000))).toEqual(['a']);
  });
});

describe('cardsNearScreen', () => {
  it('has the cards on screen and in the next screenful, not those scrolled past, far below or not drawn', () => {
    const cards = [
      { scoreId: 'past', top: -900, bottom: -620 },
      { scoreId: 'shown', top: 100, bottom: 380 },
      { scoreId: 'next', top: 1500, bottom: 1780 },
      { scoreId: 'far', top: 2500, bottom: 2780 },
      { scoreId: 'flat', top: 400, bottom: 400 },
    ];
    expect([...cardsNearScreen(cards, 1000)].sort()).toEqual(['next', 'shown']);
  });
});

describe('after the saved pictures were cleared', () => {
  it('only scores opened or added since are drawn ahead, on screen or not', () => {
    const scores = [
      { id: 'old', lastOpenedAt: 50, addedAt: 10 },
      { id: 'opened', lastOpenedAt: 150, addedAt: 10 },
      { id: 'new', lastOpenedAt: 0, addedAt: 120 },
    ];
    const cards = scores.map((s, i) => ({ scoreId: s.id, top: i * 100, bottom: i * 100 + 90 }));
    expect(likelyToOpenNext(scores, cards, 1000, 100).map((s) => s.id)).toEqual(['opened', 'new']);
    expect(likelyToOpenNext(scores, cards, 1000)).toHaveLength(3);
  });
});

describe('cardsAround', () => {
  const page = (count: number, scrolled: number) => {
    let measured = 0;
    const cards = Array.from({ length: count }, (_, i) => ({
      dataset: { scoreId: `s${i}` },
      getBoundingClientRect: () => {
        measured++;
        const top = Math.floor(i / 3) * 300 - scrolled;
        return { top, bottom: top + 280 };
      },
    }));
    return { cards, measured: () => measured };
  };

  it('finds the cards on screen and just below, wherever the page is, measuring few', () => {
    for (const scrolled of [0, 100, 299, 60_000, 149_000]) {
      const { cards, measured } = page(1500, scrolled);
      const all = cards.map((c, i) => ({ id: `s${i}`, ...c.getBoundingClientRect() }));
      const before = measured();
      const found = cardsAround(cards, 1000);
      expect(found.map((c) => c.scoreId)).toEqual(all.filter((c) => c.bottom > 0 && c.top < 2000).map((c) => c.id));
      expect(measured() - before).toBeLessThan(40);
    }
  });

  it('is empty with no cards, or none in reach', () => {
    expect(cardsAround([], 1000)).toEqual([]);
    expect(cardsAround(page(30, 9000).cards, 1000)).toEqual([]);
  });
});

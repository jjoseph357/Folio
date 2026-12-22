// Which scores to save opening pages for first (see prepareOpeningPages in enginePool.ts).
// No DOM here: the library passes where its cards are.

export interface CardOnPage {
  scoreId: string;
  /** Top and bottom edges relative to the window, in CSS pixels (getBoundingClientRect). */
  top: number;
  bottom: number;
}

interface Dated {
  id: string;
  lastOpenedAt: number;
  addedAt: number;
}

/** Scores opened or added most recently that are also saved for, wherever their cards are. */
export const RECENT_TO_SAVE = 24;

/** On screen or in the next screenful down, and drawn (not zero height). */
function isNear(card: CardOnPage, windowHeight: number): boolean {
  return card.bottom > card.top && card.bottom > 0 && card.top < 2 * windowHeight;
}

/**
 * The scores whose cards are on screen or in the next screenful down: the ones worth
 * dropping other saving for (a search, a scroll).
 */
export function cardsNearScreen(cards: readonly CardOnPage[], windowHeight: number): Set<string> {
  return new Set(cards.filter((c) => isNear(c, windowHeight)).map((c) => c.scoreId));
}

/**
 * The scores most likely to be opened next, most likely first: the cards on screen (in the
 * library's order), then the next screenful down, then the scores opened or added most
 * recently. Each score once; cards further away, or not drawn (zero height), wait until
 * the library is scrolled to them.
 */
export function likelyToOpenNext<S extends Dated>(
  scores: readonly S[],
  cards: readonly CardOnPage[],
  windowHeight: number,
): S[] {
  const byId = new Map(scores.map((s) => [s.id, s]));
  const onScreen: S[] = [];
  const below: S[] = [];
  for (const card of cards) {
    const score = byId.get(card.scoreId);
    if (!score || !isNear(card, windowHeight)) continue;
    (card.top < windowHeight ? onScreen : below).push(score);
  }
  const recent = [...scores]
    .sort((a, b) => Math.max(b.lastOpenedAt, b.addedAt) - Math.max(a.lastOpenedAt, a.addedAt))
    .slice(0, RECENT_TO_SAVE);
  return [...new Set([...onScreen, ...below, ...recent])];
}

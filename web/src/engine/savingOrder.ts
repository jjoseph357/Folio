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

/**
 * How many scores get their opening pages saved, the most recent first: the whole library
 * unless it is very big. A score's pages take about 0.5 MB, and MAX_DISK_CACHED_PAGES in
 * storage/db.ts has room for this many.
 */
export const SCORES_TO_SAVE = 300;

/** On screen or in the next screenful down, and drawn (not zero height). */
function isNear(card: CardOnPage, windowHeight: number): boolean {
  return card.bottom > card.top && card.bottom > 0 && card.top < 2 * windowHeight;
}

/**
 * Where the cards on screen and in the next screenful are. Cards run down the page in order,
 * so the first is found by halving: measuring every card of a big library, after each search
 * or scroll, took several frames on a slow device.
 */
export function cardsAround(
  cards: ArrayLike<{ dataset: { scoreId?: string }; getBoundingClientRect(): { top: number; bottom: number } }>,
  windowHeight: number,
): CardOnPage[] {
  let lo = 0;
  let hi = cards.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cards[mid].getBoundingClientRect().bottom <= 0) lo = mid + 1;
    else hi = mid;
  }
  const around: CardOnPage[] = [];
  for (let i = lo; i < cards.length; i++) {
    const { top, bottom } = cards[i].getBoundingClientRect();
    if (top >= 2 * windowHeight) break;
    around.push({ scoreId: cards[i].dataset.scoreId ?? '', top, bottom });
  }
  return around;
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
 * library's order), then the next screenful down, then every other score, the ones opened
 * or added most recently first (up to SCORES_TO_SAVE). Each score once.
 */
export function likelyToOpenNext<S extends Dated>(
  scores: readonly S[],
  cards: readonly CardOnPage[],
  windowHeight: number,
  /** When the saved pictures were cleared to free space: only scores opened or added since. */
  clearedAt = 0,
): S[] {
  if (clearedAt > 0) scores = scores.filter((s) => Math.max(s.lastOpenedAt, s.addedAt) > clearedAt);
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
    .slice(0, SCORES_TO_SAVE);
  return [...new Set([...onScreen, ...below, ...recent])];
}

import type { ScoreRecord } from '../types/score';

/**
 * What a score's card and its tile on the overview are marked with. Letters, the most telling
 * first, so a card's marks are one plain string: 'l' the last opened score, 'f' a favorite,
 * 'r' one of those on the Recently Played shelf. Up to two of them color it (coloringMarks).
 */
export type ScoreMark = 'l' | 'f' | 'r';

export const MARK_LABEL: Record<ScoreMark, string> = {
  l: 'Last opened',
  f: 'Favorite',
  r: 'Recently played',
};

/** The theme's color for each (index.css, themes.ts). */
export const MARK_VAR: Record<ScoreMark, string> = {
  l: '--last-opened',
  f: '--favorite',
  r: '--recent',
};

/**
 * The one or two marks that color a score, split corner to corner when there are two. The last
 * opened is always recent as well, so that says nothing more.
 */
export function coloringMarks(marks: string): string {
  return (marks[0] === 'l' ? marks.replace('r', '') : marks).slice(0, 2);
}

/** The score opened last on any of your devices. Importing one sets the date too, but isn't it. */
export function lastOpenedScoreId(
  scores: readonly Pick<ScoreRecord, 'id' | 'lastOpenedAt' | 'addedAt'>[],
): string | null {
  let last: (typeof scores)[number] | null = null;
  for (const s of scores) {
    if (s.lastOpenedAt > s.addedAt && (!last || s.lastOpenedAt > last.lastOpenedAt)) last = s;
  }
  return last?.id ?? null;
}

/** 'l', 'r' or 'lr' for the few scores that are either; the rest aren't in it. */
export function openedMarks(lastOpened: string | null, recentIds: readonly string[]): Map<string, string> {
  const marks = new Map(recentIds.map((id) => [id, 'r']));
  if (lastOpened !== null) marks.set(lastOpened, marks.has(lastOpened) ? 'lr' : 'l');
  return marks;
}

/**
 * On the Recently Played shelf only favorites are marked. Its heading already says that they are
 * all recent, and its first score is the last opened.
 */
export const shelfMarks = (favorite: boolean): string => (favorite ? 'f' : '');

/** A score's marks in order of importance. `opened` is its entry in openedMarks. */
export function marksOf(opened: string | undefined, favorite: boolean): string {
  if (!favorite) return opened ?? '';
  return `${opened?.includes('l') ? 'l' : ''}f${opened?.includes('r') ? 'r' : ''}`;
}

import type { ScoreRecord } from '../types/score';

/** "Baroque" and "baroque " are one tag. */
export const tagKey = (tag: string): string => tag.trim().toLowerCase();

/** The tags on these scores, most used first, each spelled as it was first written. */
export function countTags(scores: readonly Pick<ScoreRecord, 'tags'>[]): { tag: string; count: number }[] {
  const byKey = new Map<string, { tag: string; count: number }>();
  for (const s of scores) {
    const seen = new Set<string>();
    for (const raw of s.tags) {
      const tag = raw.trim();
      const key = tagKey(tag);
      if (!tag || seen.has(key)) continue;
      seen.add(key);
      const entry = byKey.get(key);
      if (entry) entry.count++;
      else byKey.set(key, { tag, count: 1 });
    }
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Whether a score has every one of these tags (given as tagKeys). */
export function hasEveryTag(score: Pick<ScoreRecord, 'tags'>, keys: readonly string[]): boolean {
  return keys.every((key) => score.tags.some((t) => tagKey(t) === key));
}

/** The chosen tags after one was renamed: `to` may be another tag chosen already. */
export function renameChosen(chosen: readonly string[], from: string, to: string | null): string[] {
  const next: string[] = [];
  for (const tag of chosen) {
    const name = tagKey(tag) === tagKey(from) ? to : tag;
    if (name && !next.some((t) => tagKey(t) === tagKey(name))) next.push(name);
  }
  return next;
}

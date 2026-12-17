import type { ScoreRecord } from '../types/score';

const TAG_LIBRARY_KEY = 'folio-user-tags-v1';

function readStoredTags(): string[] {
  try {
    const raw = localStorage.getItem(TAG_LIBRARY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
    }
  } catch {
    // Ignore storage errors
  }
  return [];
}

function writeStoredTags(tags: string[]): void {
  try {
    localStorage.setItem(TAG_LIBRARY_KEY, JSON.stringify(tags));
  } catch {
    // Ignore storage errors
  }
}

function dedupeAndSort(items: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of items) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) seen.set(key, clean);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/**
 * Returns the user's complete personal tag library: every tag currently used on any score
 * plus any tags previously created by the user.
 */
export function getUserTagLibrary(scores: ScoreRecord[] = []): string[] {
  const combined = [...readStoredTags()];
  for (const s of scores) {
    for (const t of s.tags) combined.push(t);
  }
  return dedupeAndSort(combined);
}

/** Persists newly created tag(s) so they immediately appear as options on all other scores. */
export function rememberUserTags(tags: string[]): string[] {
  const merged = dedupeAndSort([...readStoredTags(), ...tags]);
  writeStoredTags(merged);
  return merged;
}

/** Removes a tag from the saved reusable tag suggestions list. */
export function removeSavedTag(tag: string): string[] {
  const key = tag.trim().toLowerCase();
  const next = readStoredTags().filter((t) => t.toLowerCase() !== key);
  writeStoredTags(next);
  return next;
}

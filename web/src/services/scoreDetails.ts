import {
  DEFAULT_METRONOME,
  type MetronomeConfig,
  type ScoreDetails,
  type ScoreRecord,
} from '../types/score';

/** The optional "More details" fields, in the order the editor shows them. */
export const DETAIL_FIELDS: Array<{
  key: Exclude<keyof ScoreDetails, 'metronomeMark'>;
  label: string;
  placeholder: string;
  /** One line under the field, for fields easy to confuse with another. */
  hint?: string;
}> = [
  { key: 'key', label: 'Key', placeholder: 'e.g. E♭ major' },
  { key: 'catalog', label: 'Opus / Catalog no.', placeholder: 'e.g. Op. 28 No. 4, BWV 846' },
  { key: 'tempo', label: 'Tempo marking', placeholder: 'e.g. Allegro moderato' },
  {
    key: 'scoring',
    label: 'Scoring / Voicing',
    placeholder: 'e.g. SATB, Piano 4 hands, Solo + orchestra',
    hint: 'How the parts are laid out, not which instruments.',
  },
  { key: 'year', label: 'Year', placeholder: 'e.g. 1839' },
  { key: 'publisher', label: 'Publisher / Edition', placeholder: 'e.g. Henle Verlag, 1998' },
  { key: 'editor', label: 'Editor', placeholder: 'e.g. Ewald Zimmermann' },
];

const NOTE_NAMES = ['C', 'C♯', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
/** Suggestions for the Key field. */
export const KEY_SUGGESTIONS = [
  ...NOTE_NAMES.map((n) => `${n} major`),
  ...NOTE_NAMES.map((n) => `${n} minor`),
];

export const METRONOME_MARK_MIN = 20;
export const METRONOME_MARK_MAX = 400;

/** Trims every field and drops the empty ones; undefined when nothing is left. */
export function cleanDetails(raw: unknown): ScoreDetails | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const out: ScoreDetails = {};
  for (const { key } of DETAIL_FIELDS) {
    const v = src[key];
    if (typeof v === 'string' && v.trim()) out[key] = v.trim().slice(0, 200);
  }
  const mark = Number(src.metronomeMark);
  if (Number.isFinite(mark) && mark >= METRONOME_MARK_MIN && mark <= METRONOME_MARK_MAX) {
    out.metronomeMark = Math.round(mark);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function countDetails(d: ScoreDetails | undefined): number {
  return d ? Object.keys(d).length : 0;
}

/** The metronome a score starts with: its saved setup, else the printed metronome mark. */
export function startingMetronome(score: ScoreRecord): MetronomeConfig {
  if (score.metronome) return score.metronome;
  const mark = score.details?.metronomeMark;
  return mark ? { ...DEFAULT_METRONOME, bpm: mark } : DEFAULT_METRONOME;
}

// Letters that keep their mark when accents are split off.
const LETTER_FOLDS: Record<string, string> = { ł: 'l', ø: 'o', đ: 'd', æ: 'ae', œ: 'oe', ß: 'ss' };

/**
 * Folds ♭/♯ and "flat"/"sharp" spellings together so "Eb" finds "E♭ major", and drops
 * accents so "etude" finds "Étude" and "dvorak" finds "Dvořák".
 */
export function normalizeForSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[łøđæœß]/g, (c) => LETTER_FOLDS[c] ?? c)
    .replace(/♭/g, 'b')
    .replace(/♯/g, '#')
    .replace(/[\s-]+flat\b/g, 'b')
    .replace(/[\s-]+sharp\b/g, '#');
}

/** Everything about a score a library search looks through. */
export function scoreSearchText(score: ScoreRecord): string {
  const d = score.details ?? {};
  return normalizeForSearch(
    [
      score.title,
      score.composer,
      score.arranger,
      score.artist,
      score.instrumentation,
      ...score.tags,
      ...DETAIL_FIELDS.map((f) => d[f.key] ?? ''),
      d.metronomeMark ? `${d.metronomeMark} bpm` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  );
}

/**
 * A search for a page count, like "12 pages", "12pp" or "12p", also half-typed ("12 pag"):
 * returns the count, else null.
 * A bare number is left to the text search, so "12" still finds "Étude No. 12".
 */
export function pageCountQuery(q: string): number | null {
  const m = /^(\d{1,4})\s*(p|pp|pg|pgs|pa|pag|page|pages)$/i.exec(q.trim());
  return m ? Number(m[1]) : null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Turns a search into a test over scoreSearchText: every word has to appear, so
 * "chopin e minor" finds Chopin's E minor prelude. Words of one or two characters ("e",
 * "eb", "c#") only match whole words, so a lone "e" doesn't match every title with an e.
 */
export function makeSearchMatcher(normalizedQuery: string): (text: string) => boolean {
  const phrase = normalizedQuery.trim();
  const words = phrase.split(/\s+/).filter(Boolean);
  const tests = words.map((w, i) => {
    if (w.length > 2) return (t: string) => t.includes(w);
    // The last word may still be half-typed ("bach go…"), so it only has to start a word.
    const end = i === words.length - 1 ? '' : '($|[^a-z0-9#])';
    const re = new RegExp(`(^|[^a-z0-9#])${escapeRegExp(w)}${end}`);
    return (t: string) => re.test(t);
  });
  return (text) => text.includes(phrase) || tests.every((test) => test(text));
}

/**
 * The library's search. A page count ("12 p", "12 pages") finds scores that long as well as
 * those whose text matches: "201 p" may be the start of "201 pokemon", and results must not
 * vanish between one letter and the next.
 */
export function makeScoreSearch(
  normalizedQuery: string,
): (score: Pick<ScoreRecord, 'pageCount'>, text: string) => boolean {
  const pages = pageCountQuery(normalizedQuery);
  const matches = makeSearchMatcher(normalizedQuery);
  return (score, text) => (pages !== null && score.pageCount === pages) || matches(text);
}

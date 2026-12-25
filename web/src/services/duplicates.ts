import type { ScoreRecord } from '../types/score';
import { getScorePdf, setScorePdfHash } from '../storage/db';

/** What happened to a score the user tried to import. */
export type ImportStatus = 'imported' | 'opened' | 'skipped';

/**
 * A fingerprint of the PDF's exact bytes, prefixed with how it was made. SHA-256 where the
 * browser offers it (https and localhost); a fast FNV-1a + length fallback elsewhere.
 */
export async function fingerprintPdf(bytes: Uint8Array): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
    return `sha256:${toHex(new Uint8Array(digest))}`;
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `fnv1a:${h.toString(16).padStart(8, '0')}-${bytes.length}`;
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/** How many marks a PDF of the score can show: ink, stickers and text. */
export function countPdfMarks(score: Pick<ScoreRecord, 'annotations'>): number {
  const a = score.annotations;
  return (a?.strokes?.length ?? 0) + (a?.stickers?.length ?? 0) + (a?.textLabels?.length ?? 0);
}

/** Ink, stickers, text or jump buttons someone added to the score. */
export function hasMarks(score: Pick<ScoreRecord, 'annotations' | 'jumpMarkers'>): boolean {
  return countPdfMarks(score) > 0 || (score.jumpMarkers?.length ?? 0) > 0;
}

/**
 * Whether two titles name the same score: case, spacing and a " (2)" numbering are ignored,
 * so "Nocturne", "nocturne" and "Nocturne (3)" all match.
 */
export function sameTitle(a: string, b: string): boolean {
  const base = (t: string) =>
    t.trim().replace(/\s+\(\d+\)$/, '').replace(/\s+/g, ' ').toLowerCase();
  return base(a) === base(b);
}

/**
 * The library score with exactly the same PDF under the same title, if any. The same PDF
 * under another name is kept as its own score: you named it differently on purpose (say,
 * one copy per part or per concert). Only scores with the same page count are compared;
 * ones imported before fingerprints existed get theirs computed (and saved) the first time
 * they're a candidate.
 */
export async function findSamePdf(
  library: ScoreRecord[],
  incoming: Pick<ScoreRecord, 'id' | 'pageCount' | 'pdfHash' | 'title'>,
): Promise<ScoreRecord | null> {
  const hash = incoming.pdfHash;
  if (!hash) return null;
  const algo = hash.slice(0, hash.indexOf(':') + 1);
  // The copy named exactly like the incoming file first, then "Title (2)" and so on.
  const exact = (s: ScoreRecord) =>
    s.title.trim().toLowerCase() === incoming.title.trim().toLowerCase() ? 0 : 1;
  const candidates = library
    .filter(
      (s) =>
        s.id !== incoming.id &&
        s.pageCount === incoming.pageCount &&
        sameTitle(s.title, incoming.title),
    )
    .sort((a, b) => exact(a) - exact(b));
  for (const s of candidates) {
    let theirs = s.pdfHash;
    if (!theirs || !theirs.startsWith(algo)) {
      const bytes = await getScorePdf(s.id);
      if (!bytes) continue;
      theirs = await fingerprintPdf(bytes);
      if (!s.pdfHash) setScorePdfHash(s.id, theirs).catch(() => undefined);
    }
    if (theirs === hash) return s;
  }
  return null;
}

/**
 * `title`, or `title (2)`, `title (3)`… — the first one no library score already uses,
 * compared without case. Like the iPad Files app does for files with the same name.
 */
export function uniqueTitle(title: string, takenTitles: string[]): string {
  const norm = (s: string) => s.trim().toLowerCase();
  const taken = new Set(takenTitles.map(norm));
  const clean = title.trim();
  if (!taken.has(norm(clean))) return clean;
  const numbered = /^(.*\S)\s+\((\d+)\)$/.exec(clean);
  const base = numbered ? numbered[1] : clean;
  let n = numbered ? Math.max(2, Number(numbered[2]) + 1) : 2;
  while (taken.has(norm(`${base} (${n})`))) n++;
  return `${base} (${n})`;
}

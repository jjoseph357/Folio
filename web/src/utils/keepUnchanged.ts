import type { ScoreRecord } from '../types/score';

/**
 * What tells two copies of a score apart without reading all their ink. Every save from this
 * device stamps updatedAt and a sync carries the other device's, so a score with the same
 * stamp, picture and counts is the same score.
 */
function scoreKey(s: ScoreRecord, marks: boolean): string {
  const a = marks ? s.annotations : undefined;
  return [
    s.updatedAt ?? '',
    s.lastOpenedAt,
    s.lastCursor,
    s.pdfHash ?? '',
    s.pageCount,
    s.favorite ? 1 : 0,
    s.annotationsVisible ? 1 : 0,
    s.jumpMarkersVisible === false ? 0 : 1,
    a?.strokes?.length ?? 0,
    a?.stickers?.length ?? 0,
    a?.textLabels?.length ?? 0,
    s.jumpMarkers?.length ?? 0,
    s.practiceLog?.length ?? 0,
    s.tags.join('\u0001'),
    s.playlistIds.join('\u0001'),
    s.title,
    s.composer,
  ].join('\u0002');
}

/**
 * The freshly read scores, but with the copy already on screen kept wherever nothing changed,
 * so cards that are the same skip drawing again. Returns `previous` itself when nothing at all
 * changed, so the library doesn't redraw.
 */
export function keepUnchangedScores(previous: ScoreRecord[], next: ScoreRecord[]): ScoreRecord[] {
  const byId = new Map<string, ScoreRecord>();
  for (const s of previous) byId.set(s.id, s);
  let same = previous.length === next.length;
  const out = next.map((s, i) => {
    const old = byId.get(s.id);
    // The very same markings are not looked into: strokes are built when first asked for.
    const marks = old !== undefined && old.annotations !== s.annotations;
    if (old && old.updatedAt !== undefined && scoreKey(old, marks) === scoreKey(s, marks)) {
      if (previous[i] !== old) same = false;
      return old;
    }
    same = false;
    return s;
  });
  return same ? previous : out;
}

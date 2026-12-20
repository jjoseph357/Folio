import { useEffect, useState } from 'react';
import { loadThumbnail, peekThumbnail, watchThumbnail } from '../storage/db';

/**
 * A score's cover picture (its first page, or the first of its own page order), read from
 * the library only once something shows it.
 * Returns the data URL, null when the score has none, or undefined while it's being read.
 * `given` is a picture already in hand (a score not saved yet, such as an IMSLP preview).
 */
export function useScoreThumbnail(
  scoreId: string | undefined,
  given?: string,
): string | null | undefined {
  const [read, setRead] = useState<{ id: string; url: string | null } | null>(null);
  const known = given || !scoreId ? undefined : peekThumbnail(scoreId);
  const url = given || (!scoreId ? null : read?.id === scoreId ? read.url : known);

  useEffect(() => {
    if (given || !scoreId || known !== undefined) return;
    let live = true;
    void loadThumbnail(scoreId).then((loaded) => {
      if (live) setRead({ id: scoreId, url: loaded });
    });
    return () => {
      live = false;
    };
  }, [scoreId, given, known]);

  // A new cover picture (the page order changed) replaces the old one where it's shown.
  const [, redraw] = useState(0);
  useEffect(() => {
    if (given || !scoreId) return;
    return watchThumbnail(scoreId, () => {
      setRead(null);
      redraw((n) => n + 1);
    });
  }, [scoreId, given]);

  return url;
}

import { useEffect, useState } from 'react';
import { loadThumbnail, peekThumbnail } from '../storage/db';

/**
 * A score's first-page picture, read from the library only once something shows it.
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

  return url;
}

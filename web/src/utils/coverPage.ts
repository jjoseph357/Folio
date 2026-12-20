import type { ScoreRecord } from '../types/score';

/** The page a score starts on: the first of its own page order, or page 1. */
export function coverPageOf(score: Pick<ScoreRecord, 'layout' | 'pageCount'>): number {
  const order = score.layout?.flipOrder;
  if (order) {
    for (const p of order) if (p >= 1 && p <= score.pageCount) return p;
  }
  return 1;
}

// A cover picture made from another page than the first says which, inside the data URL
// (data:image/webp;page=3;base64,…), so it travels with the picture: in sync, in backups.
const PAGE_TAG = /^data:[^,;]*(?:;[^,;]*)*?;page=(\d+)/;

/** The page a cover picture shows: the one it's tagged with, or page 1. */
export function picturePage(url: string | null | undefined): number {
  const m = url ? PAGE_TAG.exec(url) : null;
  return m ? Number(m[1]) : 1;
}

/** Tags a cover picture with the page it shows (page 1 needs no tag). */
export function tagPicturePage(url: string, page: number): string {
  if (page === 1 || !url.startsWith('data:')) return url;
  return url.replace(/^data:([^;,]*)/, `data:$1;page=${page}`);
}

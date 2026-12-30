/**
 * Finds pictures that have lost what was drawn on them.
 *
 * iPadOS can empty every picture and canvas Folio keeps on the graphics chip while the iPad is
 * off or another app is in front. It says nothing: they keep their size and draw nothing.
 * So each time Folio comes back, all of them are looked at together, in one small read, and
 * whoever holds an empty one is told to draw it again.
 */
export type Picture = ImageBitmap | HTMLCanvasElement;

export interface PictureHolder {
  /** The pictures it relies on now. */
  held(): Picture[];
  /** Some of them are empty. */
  lost(empty: ReadonlySet<Picture>): void;
}

/**
 * Marks a saved picture as looked at. Raised when a version turns out to have saved white pages
 * all the same (true: pages with scans too large for an iPad, see largeScans.ts), so that those
 * are looked at again.
 */
export const PICTURE_CHECK = 2;

/**
 * Whether a saved picture's file is so small for its size that nothing may be on it. All white
 * takes about 0.016 bytes a pixel as a JPEG (0.027 with full color), a page of music about 0.2.
 */
export function isSmallForPicture(bytes: number, pixels: number): boolean {
  return bytes < 0.04 * pixels;
}

/** Whether every pixel is the same, give or take `tolerance`: nothing is drawn there. */
export function isOneColor(data: ArrayLike<number>, tolerance = 0): boolean {
  for (let i = 4; i < data.length; i++) {
    if (Math.abs(data[i] - data[i % 4]) > tolerance) return false;
  }
  return true;
}

const TILE = 32;
/** Wide enough that browsers keep the sheet on the graphics chip, where the pictures are. */
const COLUMNS = 8;

/**
 * Which of these pictures are empty, or null if that can't be told now (the graphics chip isn't
 * back yet). Each is drawn small on one sheet, so there is a single small read for all of them.
 */
export function findEmpty(pictures: Picture[]): Set<Picture> | null {
  const empty = new Set<Picture>();
  if (pictures.length === 0) return empty;
  const sheet = document.createElement('canvas');
  // The last tile is a mark of our own: if that doesn't show either, the sheet is at fault.
  const rows = Math.max(COLUMNS, Math.ceil((pictures.length + 1) / COLUMNS));
  sheet.width = COLUMNS * TILE;
  sheet.height = rows * TILE;
  try {
    const ctx = sheet.getContext('2d');
    if (!ctx) return null;
    // Averaged, not picked pixel by pixel: one thin line on a page still shows.
    ctx.imageSmoothingQuality = 'medium';
    const at = (i: number) => [(i % COLUMNS) * TILE, Math.floor(i / COLUMNS) * TILE] as const;
    pictures.forEach((picture, i) => {
      if (picture.width > 0 && picture.height > 0) ctx.drawImage(picture, ...at(i), TILE, TILE);
    });
    const [markX, markY] = at(pictures.length);
    ctx.fillStyle = '#000';
    ctx.fillRect(markX, markY, TILE / 2, TILE);

    const { data } = ctx.getImageData(0, 0, sheet.width, sheet.height);
    const isEmpty = (i: number) => {
      const [x, y] = at(i);
      const tile: number[] = [];
      for (let row = y; row < y + TILE; row++) {
        const start = (row * sheet.width + x) * 4;
        for (let k = start; k < start + TILE * 4; k++) tile.push(data[k]);
      }
      return isOneColor(tile, 1);
    };
    if (isEmpty(pictures.length)) return null;
    pictures.forEach((picture, i) => {
      if (isEmpty(i)) empty.add(picture);
    });
    return empty;
  } catch {
    return null;
  } finally {
    sheet.width = 0;
    sheet.height = 0;
  }
}

const holders = new Set<PictureHolder>();
let returns = 0;
let timer: number | null = null;

/** How often Folio has come back: a picture whose drawing spanned a return may be empty. */
export const returnCount = () => returns;

function check(triesLeft: number): void {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  if (document.hidden) return;
  const all = [...holders].map((holder) => ({ holder, held: holder.held() }));
  const empty = findEmpty([...new Set(all.flatMap(({ held }) => held))]);
  if (empty?.size) {
    for (const { holder, held } of all) {
      const mine = held.filter((p) => empty.has(p));
      if (mine.length) holder.lost(new Set(mine));
    }
  }
  // Once more a moment later: the loss may only come through after Folio is back on screen.
  if (triesLeft > 0) timer = window.setTimeout(() => check(empty ? 0 : triesLeft - 1), 1000);
}

function onReturn(): void {
  if (document.hidden) return;
  returns++;
  check(5);
}

/** A page brought back whole by the browser's Back button. */
const onPageShow = (e: PageTransitionEvent) => {
  if (e.persisted) onReturn();
};

/** Looks now: something turned out empty. */
export function checkPictures(): void {
  if (holders.size > 0) check(1);
}

/** Has `holder` told of its empty pictures after each return, until the result is called. */
export function watchPictures(holder: PictureHolder): () => void {
  if (typeof document === 'undefined') return () => undefined;
  if (holders.size === 0) {
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('pageshow', onPageShow);
    // Told by the browser for a change (these don't bubble).
    document.addEventListener('contextrestored', onReturn, true);
  }
  holders.add(holder);
  return () => {
    holders.delete(holder);
    if (holders.size > 0) return;
    document.removeEventListener('visibilitychange', onReturn);
    window.removeEventListener('pageshow', onPageShow);
    document.removeEventListener('contextrestored', onReturn, true);
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
}

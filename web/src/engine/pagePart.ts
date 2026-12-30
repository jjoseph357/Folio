/**
 * Zoomed in far enough, a page would need more pixels than an iPad can hold in one picture.
 * From there on the page keeps its ordinary picture, and only the part of it on the screen,
 * with some room around it, is drawn in the screen's own pixels on top. That takes about as
 * much memory at any zoom. No DOM here (see SharpPart.tsx and InkLayers.tsx for the drawing).
 */

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A part of a page, in pixels of the page's whole picture at its size on the screen. */
export interface PagePart {
  pageWidth: number;
  pageHeight: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The size of a whole page on the screen, in the screen's own pixels and in CSS ones. */
export interface PageSize {
  width: number;
  height: number;
  cssWidth: number;
  cssHeight: number;
}

/** The most pixels a page is drawn with as a whole, shared by the pages on screen. */
const WHOLE_PIXELS = 10_000_000;
const WHOLE_MAX_WIDTH = 3400;
/** What a part may take with the room around it. */
const PART_PIXELS = 9_000_000;
/** The largest canvas an iPad can hold. */
export const CANVAS_PIXELS = 16_777_216;
/** Room drawn around what is on the screen, on each side, as a share of the screen. */
const ROOM_AROUND = 0.25;

/**
 * Picture pixels for each CSS pixel in a window this large. 1x screens get 2 for 1, as at every
 * other zoom, unless the window is so large (4K) that it would take far too many.
 */
export function pictureDensity(devicePixelRatio: number, windowWidth: number, windowHeight: number): number {
  if (devicePixelRatio > 1) return devicePixelRatio;
  return windowWidth * windowHeight * 4 > 16_000_000 ? 1 : 2;
}

/** A page `cssWidth` wide, in whole picture pixels, `density` to a CSS pixel. */
export function zoomedPageSize(cssWidth: number, aspectRatio: number, density: number): PageSize {
  // Whole CSS pixels where the screen has a whole number of its own in each (see readerPicture).
  const step = Number.isInteger(density) ? density : 1;
  const width = Math.max(step, Math.round((cssWidth * density) / step) * step);
  const height = Math.max(step, Math.round((cssWidth * density) / Math.max(0.2, aspectRatio) / step) * step);
  return { width, height, cssWidth: width / density, cssHeight: height / density };
}

/** Whether a page this large is drawn in parts, with `pagesShown` of them on the screen. */
export function isDrawnInParts(size: { width: number; height: number }, zoom: number, pagesShown: number): boolean {
  // Never a page at its ordinary size, however large the screen.
  if (zoom <= 1.25) return false;
  return size.width > WHOLE_MAX_WIDTH || size.width * size.height > WHOLE_PIXELS / Math.max(1, pagesShown);
}

/** How far the part reaches past what is on the screen, on each side, within the pixels allowed. */
function roomAround(width: number, height: number): number {
  const wanted = Math.min(width, height) * ROOM_AROUND;
  const spare = PART_PIXELS - width * height;
  if (spare <= 0) return 0;
  // (width + 2r)(height + 2r) = PART_PIXELS
  const sum = width + height;
  return Math.min(wanted, (Math.sqrt(sum * sum + 4 * spare) - sum) / 4);
}

/**
 * The part of a page to draw for what is on the screen (`seen`, in shares of the page: 0 to 1),
 * or null when none of the page is. `have`, the part drawn now, stays while it still does:
 * it covers what is seen, and unless the page is `moving`, with some of its room left. It stays
 * as well while more is seen than one canvas holds: the page is being zoomed out, and is laid out
 * smaller in a moment.
 */
export function partToDraw(
  seen: Box,
  page: { width: number; height: number },
  density: number,
  have: PagePart | null = null,
  moving = false,
): PagePart | null {
  const x0 = Math.max(0, seen.x0) * page.width;
  const y0 = Math.max(0, seen.y0) * page.height;
  const x1 = Math.min(1, seen.x1) * page.width;
  const y1 = Math.min(1, seen.y1) * page.height;
  if (x1 - x0 < 1 || y1 - y0 < 1) return null;
  if ((x1 - x0) * (y1 - y0) > CANVAS_PIXELS) return have;
  const room = roomAround(x1 - x0, y1 - y0);

  if (have && have.pageWidth === page.width && have.pageHeight === page.height) {
    const left = moving ? 0 : room * 0.3;
    const covers =
      have.x <= Math.max(0, x0 - left) + 1 &&
      have.y <= Math.max(0, y0 - left) + 1 &&
      have.x + have.width >= Math.min(page.width, x1 + left) - 1 &&
      have.y + have.height >= Math.min(page.height, y1 + left) - 1;
    if (covers) return have;
  }

  const step = Number.isInteger(density) ? density : 1;
  const down = (v: number) => Math.max(0, Math.floor(v / step) * step);
  const up = (v: number, max: number) => Math.min(max, Math.ceil(v / step) * step);
  const x = down(x0 - room);
  const y = down(y0 - room);
  const width = up(x1 + room, page.width) - x;
  const height = up(y1 + room, page.height) - y;
  return { pageWidth: page.width, pageHeight: page.height, x, y, width, height };
}

/** Where a part lies on its page, as CSS lengths. */
export function partStyle(part: PagePart, page: PageSize): { left: string; top: string; width: string; height: string } {
  const kx = page.cssWidth / part.pageWidth;
  const ky = page.cssHeight / part.pageHeight;
  return {
    left: `${part.x * kx}px`,
    top: `${part.y * ky}px`,
    width: `${part.width * kx}px`,
    height: `${part.height * ky}px`,
  };
}

/** The most a page is enlarged, in sizes of one page fitted to the screen. */
const MAX_PAGE_ZOOM = 8;

/**
 * How far the reader zooms in: until a page is eight times as wide as when it has the screen to
 * itself. With two pages up they start smaller, so they can be enlarged further, to the same size.
 */
export function maxZoomFor(shownWidth: number, aloneWidth: number): number {
  if (!(shownWidth > 0)) return MAX_PAGE_ZOOM;
  return Math.round(MAX_PAGE_ZOOM * Math.max(1, aloneWidth / shownWidth) * 100) / 100;
}

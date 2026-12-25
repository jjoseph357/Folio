/**
 * Page picture sizes. No DOM here: the page-drawing workers size pictures with the same
 * rules as the reader (see pageDrawWorker.ts).
 */

/**
 * Computes crisp physical pixel dimensions for a page canvas while strictly staying below
 * iOS/iPadOS Safari's 16.7 MP single-canvas limit (12 MP ceiling = ~3000×4000px, about twice an
 * iPad's screen). Pages zoomed in further than that are drawn in parts: see pagePart.ts.
 */
export function computeClampedPixelSize(
  cssWidth: number,
  aspectRatio: number,
  dpr: number,
  maxWidth = 3800,
  maxPixels = 12_000_000,
): { width: number; height: number } {
  const safeAspect = Math.max(0.2, aspectRatio);
  let width = Math.max(240, Math.min(maxWidth, Math.round(cssWidth * dpr)));
  let height = Math.max(1, Math.round(width / safeAspect));
  const area = width * height;
  if (area > maxPixels) {
    const shrink = Math.sqrt(maxPixels / area);
    width = Math.max(240, Math.floor(width * shrink));
    height = Math.max(1, Math.floor(width / safeAspect));
  }
  return { width, height };
}

/** Below this width, a page is drawn twice as large and halved: see readerPicture. */
const FINE_BELOW_PX = 1100;

export interface PictureSize {
  /** The finished picture, in the screen's own pixels. */
  width: number;
  height: number;
  /** How wide the page is drawn before it is shrunk to `width` (1 or 2 times it). */
  drawnWidth: number;
  /** The page's size on the screen: exactly the picture's pixels. */
  cssWidth: number;
  cssHeight: number;
}

/**
 * The picture of a reader page `cssWidth` wide on a screen of `devicePixelRatio`:
 * - Exactly as many pixels as the page takes on the screen, so nothing resizes it on its way
 *   there. (1x desktop screens get 2 for 1, matching the ink.) A picture of any other size is
 *   resized by the browser in a hurry, which leaves slurs jagged and staff lines uneven.
 * - A small page (two or more side by side on an iPad) is drawn at twice that size and halved:
 *   every pixel is then the average of four, and thin curves come out smooth.
 * - Stays within the 12 MP an iPad canvas can hold.
 */
export function readerPicture(cssWidth: number, aspectRatio: number, devicePixelRatio: number): PictureSize {
  const dpr = devicePixelRatio > 1 ? devicePixelRatio : 2;
  let { width, height } = computeClampedPixelSize(cssWidth, aspectRatio, dpr);
  let cssHeight = cssWidth / Math.max(0.2, aspectRatio);
  if (Math.abs(width - cssWidth * dpr) < 1) {
    // Whole CSS pixels where the screen has a whole number of its own in each, so a page
    // centered on the screen starts on a pixel too.
    const step = Number.isInteger(dpr) ? dpr : 1;
    width = Math.round((cssWidth * dpr) / step) * step;
    height = Math.max(step, Math.round((cssHeight * dpr) / step) * step);
    cssWidth = width / dpr;
    cssHeight = height / dpr;
  }
  const fine = devicePixelRatio > 1 && width < FINE_BELOW_PX && width * height * 4 <= 12_000_000;
  return { width, height, drawnWidth: fine ? width * 2 : width, cssWidth, cssHeight };
}

/** Whether a picture there already is does for one of this size (or it is drawn again). */
export function isSharpFor(have: { width: number; drawnWidth: number }, want: PictureSize): boolean {
  return have.width >= want.width * 0.97 && have.drawnWidth >= want.drawnWidth * 0.8;
}

/** The width a page fits in a space, by its shape. */
export function computeFitCssWidth(
  targetCssWidth: number,
  maxCssHeight: number,
  aspectRatio = 612 / 792,
): number {
  return Math.max(180, Math.min(targetCssWidth, maxCssHeight * Math.max(0.2, aspectRatio)));
}

/**
 * Page picture sizes. No DOM here: the page-drawing workers size pictures with the same
 * rules as the reader (see pageDrawWorker.ts).
 */

/**
 * Computes crisp physical pixel dimensions for a page canvas while strictly staying below
 * iOS/iPadOS Safari's 16.7 MP single-canvas limit (12 MP ceiling = ~3000×4000px razor-sharp
 * Retina detail at 350% zoom with zero blank-canvas risk).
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

/**
 * Reader page size for a screen of `devicePixelRatio` showing `pagesOnScreen` pages:
 * - Supersamples 1x desktop monitors to 2x (matching the ink renderer), and never draws
 *   below the screen's own resolution at any zoom
 * - Draws at least 1360px of page width per screen, for fine 0.5pt staff lines and lyrics.
 *   Pages side by side share it by area (4 pages: 680px each), so a screen of 2, 3 or 4
 *   pages is as much drawing as a screen of one and opens as fast
 * - Stays strictly within the 12 MP iOS/iPadOS canvas ceiling
 */
export function readerPixelSize(
  cssWidth: number,
  aspectRatio: number,
  devicePixelRatio: number,
  pagesOnScreen: number,
): { width: number; height: number } {
  const effectiveDpr = Math.max(devicePixelRatio || 1, 2);
  const floorPx = 1360 / Math.sqrt(Math.max(1, pagesOnScreen));
  const targetCss = Math.max(cssWidth, floorPx / effectiveDpr);
  return computeClampedPixelSize(targetCss, aspectRatio, effectiveDpr, 3800, 12_000_000);
}

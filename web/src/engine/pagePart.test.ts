import { describe, expect, it } from 'vitest';
import { isDrawnInParts, maxZoomFor, partStyle, partToDraw, pictureDensity, zoomedPageSize } from './pagePart';

const LETTER = 612 / 792;
/** What an 820 × 1000 stage sees of a page `cssWidth` wide with its middle at (cx, cy) of the page. */
const seen = (cssWidth: number, cx = 0.5, cy = 0.5) => {
  const w = 820 / cssWidth / 2;
  const h = 1000 / (cssWidth / LETTER) / 2;
  return { x0: cx - w, y0: cy - h, x1: cx + w, y1: cy + h };
};

describe('zoomed pages', () => {
  it('are whole pictures up to what an iPad can hold, and drawn in parts from there', () => {
    const at = (zoom: number, pages = 1) => isDrawnInParts(zoomedPageSize(770 * zoom, LETTER, 2), zoom, pages);
    expect(at(1)).toBe(false);
    expect(at(1.7)).toBe(false);
    expect(at(1.9)).toBe(true);
    expect(at(1.4, 2)).toBe(true);
    // A 13-inch iPad's page at its ordinary size stays whole.
    expect(isDrawnInParts(zoomedPageSize(1500, LETTER, 2), 1, 2)).toBe(false);
  });

  it('take about the same memory however far in, and always cover the screen', () => {
    for (const zoom of [2, 3.5, 8, 16]) {
      const page = zoomedPageSize(770 * zoom, LETTER, 2);
      const look = seen(page.cssWidth, 0.4, 0.6);
      const part = partToDraw(look, page, 2)!;
      expect(part.width * part.height).toBeLessThan(9_100_000);
      expect(part.x).toBeLessThanOrEqual(Math.max(0, look.x0) * page.width);
      expect(part.y).toBeLessThanOrEqual(Math.max(0, look.y0) * page.height);
      expect(part.x + part.width).toBeGreaterThanOrEqual(Math.min(1, look.x1) * page.width);
      expect(part.y + part.height).toBeGreaterThanOrEqual(Math.min(1, look.y1) * page.height);
      // On whole pixels of the screen, so nothing resizes it.
      const style = partStyle(part, page);
      for (const v of Object.values(style)) expect(parseFloat(v)).toBeCloseTo(Math.round(parseFloat(v)), 6);
    }
  });

  it('keep their part through small moves, and get a new one before its edge shows', () => {
    const page = zoomedPageSize(770 * 5, LETTER, 2);
    const first = partToDraw(seen(page.cssWidth), page, 2)!;
    expect(partToDraw(seen(page.cssWidth, 0.505, 0.5), page, 2, first)).toBe(first);
    // Near the edge of the part: kept while the finger moves, drawn anew when it rests.
    const near = seen(page.cssWidth, 0.5 + 180 / page.cssWidth, 0.5);
    expect(partToDraw(near, page, 2, first, true)).toBe(first);
    expect(partToDraw(near, page, 2, first)).not.toBe(first);
    expect(partToDraw(seen(page.cssWidth, 0.7, 0.5), page, 2, first, true)).not.toBe(first);
    // Another zoom is another picture.
    expect(partToDraw(seen(page.cssWidth), zoomedPageSize(770 * 6, LETTER, 2), 2, first)).not.toBe(first);
  });

  it('never want more than one canvas holds, however far a pinch has shrunk them', () => {
    const page = zoomedPageSize(770 * 15, LETTER, 2);
    const first = partToDraw(seen(page.cssWidth), page, 2)!;
    // Still laid out at 15 times the size, all of it is on the screen.
    const all = { x0: 0, y0: 0, x1: 1, y1: 1 };
    expect(partToDraw(all, page, 2, first, true)).toBe(first);
    expect(partToDraw(all, page, 2)).toBeNull();
  });

  it('stay within the page, and draw nothing of a page off the screen', () => {
    const page = zoomedPageSize(770 * 5, LETTER, 2);
    const corner = partToDraw(seen(page.cssWidth, 1, 1), page, 2)!;
    expect(corner.x + corner.width).toBe(page.width);
    expect(corner.y + corner.height).toBe(page.height);
    expect(partToDraw(seen(page.cssWidth, 1.5, 0.5), page, 2)).toBeNull();
  });

  it('have the screen\'s own pixels, and twice as many on ordinary desktop screens only', () => {
    expect(pictureDensity(2, 1180, 820)).toBe(2);
    expect(pictureDensity(1.5, 1280, 800)).toBe(1.5);
    expect(pictureDensity(1, 1920, 1080)).toBe(2);
    expect(pictureDensity(1, 3840, 2160)).toBe(1);
  });
});

describe('how far the reader zooms', () => {
  it('is to the same size of page, however many are up', () => {
    expect(maxZoomFor(770, 770)).toBe(8);
    expect(maxZoomFor(385, 770)).toBe(16);
    expect(maxZoomFor(561, 540)).toBe(8);
  });
});

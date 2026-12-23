import { describe, expect, it } from 'vitest';
import { isSharpFor, readerPicture } from './pixelSize';

const LETTER = 612 / 792;

describe('readerPicture', () => {
  it('has exactly the pixels the page takes on the screen', () => {
    for (const dpr of [1.25, 1.5, 2, 3]) {
      for (const css of [193.4, 263, 394, 449.6, 772]) {
        const p = readerPicture(css, LETTER, dpr);
        expect(p.cssWidth * dpr).toBeCloseTo(p.width, 6);
        expect(p.cssHeight * dpr).toBeCloseTo(p.height, 6);
        expect(Math.abs(p.cssWidth - css)).toBeLessThanOrEqual(0.5);
        if (dpr >= 2) expect(p.cssWidth).toBe(Math.round(css));
      }
    }
  });

  it('draws small pages twice as large first, and big ones once', () => {
    // An iPad with two pages, then with one.
    expect(readerPicture(394, LETTER, 2)).toMatchObject({ width: 788, drawnWidth: 1576 });
    expect(readerPicture(772, LETTER, 2)).toMatchObject({ width: 1544, drawnWidth: 1544 });
    // A 1x desktop screen halves its pictures itself.
    expect(readerPicture(480, LETTER, 1)).toMatchObject({ width: 960, drawnWidth: 960, cssWidth: 480 });
  });

  it('never needs a canvas an iPad cannot hold', () => {
    for (const css of [300, 549, 1000, 3000]) {
      const p = readerPicture(css, 0.5, 2);
      expect(p.width * p.height).toBeLessThanOrEqual(12_010_000);
      expect(p.drawnWidth * p.height * (p.drawnWidth / p.width)).toBeLessThanOrEqual(12_010_000);
    }
  });
});

describe('isSharpFor', () => {
  const two = readerPicture(394, LETTER, 2);

  it('takes a picture of a larger view, and refuses one drawn too coarsely', () => {
    expect(isSharpFor({ width: 788, drawnWidth: 1576 }, two)).toBe(true);
    // One page on the screen, or as saved when it was added.
    expect(isSharpFor({ width: 1544, drawnWidth: 1544 }, two)).toBe(true);
    expect(isSharpFor({ width: 1440, drawnWidth: 1440 }, two)).toBe(true);
    // What earlier versions saved for two pages: shown first, then drawn again.
    expect(isSharpFor({ width: 962, drawnWidth: 962 }, two)).toBe(false);
    expect(isSharpFor({ width: 700, drawnWidth: 1400 }, two)).toBe(false);
  });
});

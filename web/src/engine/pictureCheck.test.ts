import { describe, expect, it } from 'vitest';
import { isOneColor, isSmallForPicture } from './pictureCheck';

const pixels = (...p: number[][]) => p.flat();
const WHITE = [255, 255, 255, 255];

describe('finding pictures with nothing on them', () => {
  it('knows a picture of one color, whatever the color', () => {
    expect(isOneColor(pixels(WHITE, WHITE, WHITE))).toBe(true);
    expect(isOneColor(pixels([0, 0, 0, 0], [0, 0, 0, 0]))).toBe(true);
    expect(isOneColor(pixels([252, 251, 247, 255], [252, 251, 247, 255]))).toBe(true);
  });

  it('sees one mark, in any channel', () => {
    expect(isOneColor(pixels(WHITE, WHITE, [255, 254, 255, 255]))).toBe(false);
    expect(isOneColor(pixels([0, 0, 0, 0], [0, 0, 0, 90]))).toBe(false);
  });

  it('lets rounding pass when asked', () => {
    expect(isOneColor(pixels(WHITE, [254, 254, 254, 255]), 1)).toBe(true);
    expect(isOneColor(pixels(WHITE, [253, 254, 254, 255]), 1)).toBe(false);
  });

  it('suspects a white page by the size of its file, and not a page of music', () => {
    const page = 1540 * 1993;
    expect(isSmallForPicture(0.0156 * page, page)).toBe(true);
    expect(isSmallForPicture(0.027 * page, page)).toBe(true);
    expect(isSmallForPicture(0.2 * page, page)).toBe(false);
  });
});

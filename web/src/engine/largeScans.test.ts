import { describe, expect, it } from 'vitest';
import { averageBy, averagePixels, pixelsSeen, type ScanPixels } from './largeScans';

/** A black-and-white scan from rows of `#` (black) and `.` (white); without a kind, a mask. */
function scanOf(rows: string[], kind?: number): ScanPixels {
  const width = rows[0].length;
  const stride = (width + 7) >> 3;
  const data = new Uint8Array(stride * rows.length).fill(0xff);
  rows.forEach((row, y) => {
    [...row].forEach((c, x) => {
      if (c === '#') data[y * stride + (x >> 3)] &= ~(128 >> (x & 7));
    });
  });
  return { width, height: rows.length, data, kind };
}
const whole = (s: ScanPixels) => ({ x: 0, y: 0, width: s.width, height: s.height });
/** The value of one channel for every pixel. */
const channel = (p: Uint8ClampedArray, of: number) => [...p].filter((_, i) => i % 4 === of);

describe('averaging a scan from memory', () => {
  it('keeps every pixel as it is at full size, over the edges of bytes too', () => {
    const rows = ['#.#.#.#.##', '..........', '.########.'];
    const out = channel(averagePixels(scanOf(rows, 1), whole(scanOf(rows)), 1), 0);
    expect(out).toEqual([...rows.join('')].map((c) => (c === '#' ? 0 : 255)));
  });

  it('gives each block its share of black, and the blocks at the edge theirs', () => {
    const scan = scanOf(['##..#', '#...#', '....#'], 1);
    // Blocks of 2: 3 of 4 black, none, all of 2; then the last row, 1 high.
    expect(channel(averagePixels(scan, whole(scan), 2), 0)).toEqual([64, 255, 0, 255, 255, 0]);
  });

  it('agrees with counting one by one, at every size of block', () => {
    let seed = 7;
    const rows = Array.from({ length: 40 }, () =>
      Array.from({ length: 77 }, () => ((seed = (seed * 48271) % 2147483647) % 3 ? '.' : '#')).join(''),
    );
    for (let by = 1; by <= 16; by++) {
      const area = { x: by, y: by, width: 77 - by, height: 40 - by };
      const cols = Math.ceil(area.width / by);
      const out = channel(averagePixels(scanOf(rows, 1), area, by), 0);
      out.forEach((value, i) => {
        const block = rows
          .slice(by + Math.floor(i / cols) * by, by + (Math.floor(i / cols) + 1) * by)
          .map((r) => r.slice(by + (i % cols) * by, by + ((i % cols) + 1) * by))
          .join('');
        const white = [...block].filter((c) => c === '.').length / block.length;
        expect(Math.abs(value - 255 * white)).toBeLessThanOrEqual(0.51);
      });
    }
  });

  it('keeps colors as they are at full size, from anywhere in the scan', () => {
    const rgb = { width: 3, height: 2, kind: 2, data: Uint8Array.from({ length: 18 }, (_, i) => i * 10) };
    expect([...averagePixels(rgb, { x: 1, y: 1, width: 2, height: 1 }, 1)]).toEqual([120, 130, 140, 255, 150, 160, 170, 255]);
  });

  it('paints a mask in its color, clear where the mask is', () => {
    const out = averagePixels(scanOf(['##..', '##.#']), { x: 0, y: 0, width: 4, height: 2 }, 2, [9, 8, 7]);
    expect([...out]).toEqual([9, 8, 7, 255, 9, 8, 7, 64]);
  });

  it('averages color, and what is see-through adds no color', () => {
    const rgb = { width: 2, height: 1, kind: 2, data: new Uint8Array([10, 20, 30, 30, 40, 50]) };
    expect([...averagePixels(rgb, whole(rgb), 2)]).toEqual([20, 30, 40, 255]);
    const rgba = { width: 2, height: 1, kind: 3, data: new Uint8Array([200, 100, 50, 255, 0, 0, 0, 0]) };
    expect([...averagePixels(rgba, whole(rgba), 2)]).toEqual([200, 100, 50, 128]);
  });

  it('leaves what a damaged file lacks clear', () => {
    const scan = scanOf(['####', '####', '####'], 1);
    const short = { ...scan, data: scan.data.slice(0, 1) };
    expect(channel(averagePixels(short, whole(short), 1), 3)).toEqual([255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
});

describe('which pixels of a scan are needed', () => {
  // A page 1000 × 2000 with a scan eight times as fine, upside down as in a PDF.
  const m = { a: 0.125, b: 0, c: 0, d: -0.125, e: 0, f: 2000 };
  const scan = { width: 8000, height: 16_000 };

  it('never makes them coarser than the page', () => {
    expect(averageBy(m)).toBe(8);
    expect(averageBy({ ...m, a: 0.3, d: -0.3 })).toBe(3);
    expect(averageBy({ ...m, a: 4, d: -4 })).toBe(1);
    expect(averageBy({ ...m, a: 0.001, d: -0.001 })).toBe(16);
  });

  it('takes the part shown and a few round it, in whole blocks', () => {
    expect(pixelsSeen(m, scan, { x: 100, y: 0, width: 50, height: 20 }, 8)).toEqual({
      x: 768,
      y: 15_808,
      width: 464,
      height: 192,
    });
  });

  it('finds them on a page turned on its side, and none beside the scan', () => {
    const turned = { a: 0, b: 0.125, c: 0.125, d: 0, e: 0, f: 0 };
    expect(pixelsSeen(turned, scan, { x: 0, y: 0, width: 100, height: 50 }, 8)).toEqual({ x: 0, y: 0, width: 432, height: 832 });
    expect(pixelsSeen(m, scan, { x: 3000, y: 0, width: 50, height: 20 }, 8)).toBeNull();
  });
});

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { imagesToPdf } from './imagePdf';
import { importProblem } from './importProblem';

const be = (n: number, size: number) => Array.from({ length: size }, (_, i) => (n >>> (8 * (size - 1 - i))) & 255);

/** The head of a JPEG (all that is read of one), with an Exif "which way up" if given. */
function jpeg(width: number, height: number, { parts = 3, turn = 0, little = true, sof = 0xc0 } = {}): Uint8Array {
  const n16 = (v: number) => (little ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const n32 = (v: number) => (little ? [v, 0, 0, 0] : [0, 0, 0, v]);
  const exif = turn
    ? [0x45, 0x78, 0x69, 0x66, 0, 0, ...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...n16(42), ...n32(8), ...n16(1), ...n16(0x112), ...n16(3), ...n32(1), ...n16(turn), 0, 0, ...n32(0)]
    : [];
  return new Uint8Array([
    0xff, 0xd8,
    ...(turn ? [0xff, 0xe1, ...be(exif.length + 2, 2), ...exif] : []),
    0xff, sof, ...be(8 + parts * 3, 2), 8, ...be(height, 2), ...be(width, 2), parts, ...Array(parts * 3).fill(1),
    0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9,
  ]);
}

const squeezed = async (raw: Uint8Array) =>
  new Uint8Array(await new Response(new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

async function png(width: number, height: number, { colour = 0, seeThrough = false, interlaced = 0 } = {}): Promise<Uint8Array> {
  const chunk = (type: string, data: number[]) => [...be(data.length, 4), ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
  const samples = colour === 2 ? 3 : 1;
  const raw = new Uint8Array((width * samples + 1) * height);
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', [...be(width, 4), ...be(height, 4), 8, colour, 0, 0, interlaced]),
    ...(colour === 3 ? chunk('PLTE', [255, 255, 255, 0, 0, 0]) : []),
    ...(seeThrough ? chunk('tRNS', [0]) : []),
    ...chunk('IDAT', [...(await squeezed(raw))]),
    ...chunk('IEND', []),
  ]);
}

async function pagesOf(pdf: Uint8Array) {
  const doc = await getDocument({ data: pdf.slice(), verbosity: 0 }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const { width, height } = page.getViewport({ scale: 1 });
    const { fnArray, argsArray } = await page.getOperatorList({ intent: 'print' });
    // 12: transform (cm).
    pages.push({ width, height: Math.round(height), cm: argsArray[fnArray.indexOf(12)] as number[] });
  }
  await doc.loadingTask.destroy();
  return pages;
}
const text = (b: Uint8Array) => String.fromCharCode(...b);
const holds = (pdf: Uint8Array, part: Uint8Array) => text(pdf).includes(text(part));

describe('imagesToPdf', () => {
  it('puts a photo in untouched, on a page of its shape', async () => {
    const photo = jpeg(3024, 4032);
    const pdf = await imagesToPdf([photo]);
    expect(holds(pdf, photo)).toBe(true);
    expect(pdf.length).toBeLessThan(photo.length + 1200);
    expect(await pagesOf(pdf)).toEqual([expect.objectContaining({ width: 612, height: 816 })]);
  });

  it('makes one score of several pictures, in order, each its own size', async () => {
    const pdf = await imagesToPdf([jpeg(100, 200), await png(300, 300), new Blob([jpeg(400, 100, { parts: 1, sof: 0xc2 }) as BlobPart])]);
    expect((await pagesOf(pdf)).map((p) => p.height)).toEqual([1224, 612, 153]);
  });

  // Where the picture's top left and bottom right corners must land, on a page 612 wide.
  it.each([
    [1, [0, 1], [1, 0]],
    [2, [1, 1], [0, 0]],
    [3, [1, 0], [0, 1]],
    [4, [0, 0], [1, 1]],
    [5, [0, 1], [1, 0]],
    [6, [1, 1], [0, 0]],
    [7, [1, 0], [0, 1]],
    [8, [0, 0], [1, 1]],
  ])('turns a photo the way it was taken (%i)', async (turn, topLeft, bottomRight) => {
    for (const little of [true, false]) {
      const [page] = await pagesOf(await imagesToPdf([jpeg(400, 200, { turn, little })]));
      expect(page.height).toBe(turn >= 5 ? 1224 : 306);
      const [a, b, c, d, e, f] = page.cm;
      const at = (x: number, y: number) => [Math.round((a * x + c * y + e) / 612), Math.round((b * x + d * y + f) / page.height)];
      expect([at(0, 1), at(1, 0)]).toEqual([topLeft, bottomRight]);
    }
  });

  it('keeps plain PNGs as they are, grey, colour or with a palette', async () => {
    for (const colour of [0, 2, 3]) {
      const pdf = await imagesToPdf([await png(60, 80, { colour })]);
      expect((await pagesOf(pdf))[0].height).toBe(816);
    }
  });

  it('redraws what a PDF cannot hold as it is: see-through, interlaced, huge, or another kind', async () => {
    // Redrawing needs a browser: here it can only fail, in words that say what to do.
    const others = [await png(10, 10, { seeThrough: true }), await png(10, 10, { colour: 6 }), await png(10, 10, { interlaced: 1 }), jpeg(6048, 8064), jpeg(10, 10, { parts: 4 }), new Uint8Array([82, 73, 70, 70])];
    for (const picture of others) await expect(imagesToPdf([picture])).rejects.toThrow('Save it as a JPEG or PNG');
  });
});

describe('importProblem', () => {
  it('says what is wrong and what to do', () => {
    const named = (name: string, message = '') => Object.assign(new Error(message), { name });
    expect(importProblem(named('PasswordException', 'No password given'))).toMatch('locked with a password');
    expect(importProblem(named('InvalidPDFException', 'Invalid PDF structure.'))).toMatch('damaged');
    expect(importProblem(new Error('The PDF file is empty, i.e. its size is zero bytes.'))).toMatch('empty');
    expect(importProblem(named('QuotaExceededError'))).toMatch('no room');
    expect(importProblem(undefined)).toMatch("couldn't be added");
  });
});

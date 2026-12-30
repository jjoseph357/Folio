import type { PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import { getScorePdf } from '../storage/db';
import { getCachedPdfBytes } from './enginePool';
import { loadPdfjs } from './pdfjs';
import { openPdfHere } from './pdfPreview';

/** What the score details show about the file itself. */
export interface PdfFileInfo {
  /** Size of the PDF in bytes. */
  bytes: number;
  /** First page, in points (1/72 in), as it's shown (rotation applied). */
  pageWidthPt: number;
  pageHeightPt: number;
  /**
   * How sharp a scan is: the lowest resolution among the scanned pages looked at, in
   * dots per inch. Null when the pages are drawn as vector (engraved) music.
   */
  scanDpi: number | null;
  /** Pixel size of that scan's page image; null when the page is made of strips. */
  scanPixels: { width: number; height: number } | null;
}

type Matrix = [number, number, number, number, number, number];

function multiply(m: Matrix, n: number[]): Matrix {
  const [a, b, c, d, e, f] = m;
  const [a2, b2, c2, d2, e2, f2] = n;
  return [
    a2 * a + b2 * c,
    a2 * b + b2 * d,
    c2 * a + d2 * c,
    c2 * b + d2 * d,
    e2 * a + f2 * c + e,
    e2 * b + f2 * d + f,
  ];
}

interface PageScan {
  /** Share of the page the page's pictures cover (0–1, can pass 1 when they overlap). */
  coverage: number;
  /** The biggest picture: its pixels and how many points it's drawn across. */
  largest: { width: number; height: number; dpi: number; coverage: number } | null;
}

/**
 * Finds the pictures a page paints and how large it paints them. A scanned page is one
 * big picture (or a few strips) covering the page; engraved music is all lines and text.
 */
async function scanPage(page: PDFPageProxy): Promise<PageScan> {
  const { OPS } = await loadPdfjs();
  const view = page.view; // [x0, y0, x1, y1] in points
  const pageArea = Math.abs((view[2] - view[0]) * (view[3] - view[1])) || 1;
  const ops = await page.getOperatorList();
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  const stack: Matrix[] = [];
  let covered = 0;
  let largest: PageScan['largest'] = null;
  let largestArea = 0;

  const paint = (pixelWidth: unknown, pixelHeight: unknown) => {
    const w = Number(pixelWidth);
    const h = Number(pixelHeight);
    if (!(w > 0 && h > 0)) return;
    // An image fills the unit square, so the matrix's axes are its drawn size.
    const drawnW = Math.hypot(ctm[0], ctm[1]);
    const drawnH = Math.hypot(ctm[2], ctm[3]);
    const area = drawnW * drawnH;
    if (!(area > 0)) return;
    covered += area / pageArea;
    if (area > largestArea) {
      largestArea = area;
      const dpi = Math.min((w / drawnW) * 72, (h / drawnH) * 72);
      largest = { width: w, height: h, dpi, coverage: area / pageArea };
    }
  };

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i] as unknown[] | null;
    switch (fn) {
      case OPS.save:
      case OPS.paintFormXObjectBegin:
        stack.push(ctm);
        if (fn === OPS.paintFormXObjectBegin) {
          // [matrix, bbox]; the matrix may be a typed array
          const m = args?.[0] as ArrayLike<number> | null | undefined;
          if (m && m.length >= 6) ctm = multiply(ctm, Array.from(m));
        }
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        ctm = stack.pop() ?? ctm;
        break;
      case OPS.transform:
        if (args && args.length >= 6) ctm = multiply(ctm, Array.from(args as ArrayLike<number>));
        break;
      case OPS.paintImageXObject:
        // [objId, width, height]
        paint(args?.[1], args?.[2]);
        break;
      case OPS.paintImageMaskXObject:
      case OPS.paintInlineImageXObject: {
        // [{ width, height, … }]: black-and-white scans are often painted as masks
        const img = args?.[0] as { width?: number; height?: number } | undefined;
        paint(img?.width, img?.height);
        break;
      }
    }
  }
  return { coverage: covered, largest };
}

// Scans come out at a round number; 299.6 is a 300 dpi scan on a page a hair too big.
const COMMON_DPI = [72, 96, 100, 120, 150, 200, 240, 250, 300, 400, 450, 500, 600, 720, 800, 1200];

function tidyDpi(dpi: number): number {
  const near = COMMON_DPI.find((d) => Math.abs(dpi - d) / d <= 0.03);
  return near ?? Math.round(dpi);
}

async function readInfo(bytes: Uint8Array): Promise<PdfFileInfo> {
  // Only what is on the pages is read, not drawn: a large scan needn't be put on a canvas.
  const doc = await openPdfHere(bytes, { isOffscreenCanvasSupported: false });
  try {
    const first = await doc.getPage(1);
    const viewport = first.getViewport({ scale: 1 });
    // A few pages, not all: the first, the middle and the last are enough to tell a
    // scan from engraved music, and a long scan isn't decoded page by page for this.
    const sample = [...new Set([1, Math.ceil(doc.numPages / 2), doc.numPages])];
    let worst: { dpi: number; width: number; height: number; coverage: number } | null = null;
    for (const n of sample) {
      const page = n === 1 ? first : await doc.getPage(n);
      const scan = await scanPage(page);
      page.cleanup();
      if (scan.coverage >= 0.5 && scan.largest && (!worst || scan.largest.dpi < worst.dpi)) {
        worst = scan.largest;
      }
    }
    return {
      bytes: bytes.byteLength,
      pageWidthPt: viewport.width,
      pageHeightPt: viewport.height,
      scanDpi: worst ? tidyDpi(worst.dpi) : null,
      // The page image's size, when it is one image (not strips)
      scanPixels:
        worst && worst.coverage >= 0.5 ? { width: worst.width, height: worst.height } : null,
    };
  } finally {
    void doc.destroy();
  }
}

const cache = new Map<string, Promise<PdfFileInfo | null>>();

/** File size, page size and scan resolution of a library score's PDF. Null if it can't be read. */
export function getPdfFileInfo(scoreId: string, pdfHash?: string): Promise<PdfFileInfo | null> {
  const key = `${scoreId}:${pdfHash ?? ''}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = (async () => {
      const bytes = getCachedPdfBytes(scoreId) ?? (await getScorePdf(scoreId));
      return bytes ? readInfo(bytes) : null;
    })().catch(() => null);
    // A failure isn't remembered, so the next look tries again.
    pending.then((info) => {
      if (!info) cache.delete(key);
    });
    cache.set(key, pending);
  }
  return pending;
}

// ── Wording ─────────────────────────────────────────────────────────────────────

export function formatFileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 999_500) return `${Math.round(bytes / 1000)} KB`;
  const mb = bytes / 1_000_000;
  return `${mb < 9.95 ? mb.toFixed(1).replace(/\.0$/, '') : Math.round(mb)} MB`;
}

const PAPER: { name: string; w: number; h: number; metric: boolean }[] = [
  { name: 'Letter', w: 612, h: 792, metric: false },
  { name: 'Legal', w: 612, h: 1008, metric: false },
  { name: 'Tabloid', w: 792, h: 1224, metric: false },
  { name: '9 × 12 in music paper', w: 648, h: 864, metric: false },
  { name: 'A5', w: 420, h: 595, metric: true },
  { name: 'A4', w: 595, h: 842, metric: true },
  { name: 'A3', w: 842, h: 1191, metric: true },
  { name: 'B4', w: 709, h: 1001, metric: true },
];

function trimNumber(n: number, digits: number): string {
  return n.toFixed(digits).replace(/\.?0+$/, '');
}

/** "Letter (8.5 × 11 in)", "A4 (210 × 297 mm)", or both units for any other size. */
export function formatPageSize(widthPt: number, heightPt: number): string {
  const short = Math.min(widthPt, heightPt);
  const long = Math.max(widthPt, heightPt);
  const landscape = widthPt > heightPt + 1;
  const inches = `${trimNumber(widthPt / 72, 2)} × ${trimNumber(heightPt / 72, 2)} in`;
  const mm = `${Math.round((widthPt / 72) * 25.4)} × ${Math.round((heightPt / 72) * 25.4)} mm`;
  const paper = PAPER.find(
    (p) => Math.abs(p.w - short) <= Math.max(3, p.w * 0.01) && Math.abs(p.h - long) <= Math.max(3, p.h * 0.01),
  );
  if (!paper) return `${inches} (${mm})`;
  if (paper.name.includes('music paper')) return `9 × 12 in${landscape ? ', landscape' : ''}`;
  return `${paper.name}${landscape ? ' landscape' : ''} (${paper.metric ? mm : inches})`;
}

export function formatResolution(info: PdfFileInfo): string {
  if (info.scanDpi === null) return 'vector, sharp at any zoom';
  const px = info.scanPixels ? ` (${info.scanPixels.width} × ${info.scanPixels.height} px)` : '';
  return `${info.scanDpi} dpi scan${px}`;
}

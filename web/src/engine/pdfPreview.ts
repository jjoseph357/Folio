import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { closeInWorkers, drawInWorker, openInWorkers, pageDrawingInWorkers } from './pageDrawPool';
import { loadPdfjs } from './pdfjs';

const BASE_PREFIX = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');

/** A file looked at before it is imported: nothing of it is saved. */
export interface PdfPreview {
  numPages: number;
  /** Draws a page into `canvas`, `pixelWidth` device pixels wide, on white. */
  draw(pageNumber: number, canvas: HTMLCanvasElement, pixelWidth: number): Promise<void>;
  destroy(): void;
}

let previews = 0;

export async function openPdfPreview(bytes: Uint8Array): Promise<PdfPreview> {
  if (pageDrawingInWorkers()) {
    const key = `preview-${++previews}`;
    const numPages = await openInWorkers(key, bytes);
    if (numPages) {
      return {
        numPages,
        async draw(pageNumber, canvas, pixelWidth) {
          const { bitmap, width, height } = await drawInWorker(key, pageNumber, { kind: 'exact', pxWidth: pixelWidth }, 1)
            .promise;
          canvas.width = width;
          canvas.height = height;
          canvas.getContext('2d', { alpha: false })?.drawImage(bitmap, 0, 0);
          bitmap.close();
        },
        destroy: () => closeInWorkers(key),
      };
    }
    closeInWorkers(key);
  }
  // Without the workers, or to find out what is wrong with the file.
  const doc = await openPdfHere(bytes);
  return {
    numPages: doc.numPages,
    draw: (pageNumber, canvas, pixelWidth) => drawHere(doc, pageNumber, canvas, pixelWidth),
    destroy: () => void doc.destroy(),
  };
}

/** The file read by PDF.js on this page. */
export async function openPdfHere(bytes: Uint8Array, options: { isOffscreenCanvasSupported?: boolean } = {}): Promise<PDFDocumentProxy> {
  const task = (await loadPdfjs()).getDocument({
    data: bytes.slice(),
    cMapUrl: `${BASE_PREFIX}pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${BASE_PREFIX}pdfjs/standard_fonts/`,
    wasmUrl: `${BASE_PREFIX}pdfjs/wasm/`,
    iccUrl: `${BASE_PREFIX}pdfjs/iccs/`,
    ...options,
  });
  return task.promise;
}

async function drawHere(
  doc: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  pixelWidth: number,
): Promise<void> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: pixelWidth / Math.max(1, base.width) });
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;
  page.cleanup();
}

import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
// Importing the renderer configures the shared PDF.js worker.
import './pdfRenderer';

const BASE_PREFIX = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');

/**
 * Lightweight, cache-free PDF access for previewing a file *before* it is imported
 * (nothing is written to the page/thumbnail caches).
 */
export async function openPdfPreview(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  const task = pdfjsLib.getDocument({
    data: bytes.slice(),
    cMapUrl: `${BASE_PREFIX}pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${BASE_PREFIX}pdfjs/standard_fonts/`,
    wasmUrl: `${BASE_PREFIX}pdfjs/wasm/`,
    iccUrl: `${BASE_PREFIX}pdfjs/iccs/`,
  });
  return task.promise;
}

/** Renders one page into `canvas` at `pixelWidth` device pixels wide (white background). */
export async function renderPreviewPage(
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

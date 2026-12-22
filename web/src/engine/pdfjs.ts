// PDF.js on the page itself, loaded only when something needs it: importing a PDF, looking
// inside one before importing, or drawing where the drawing workers can't run (they carry
// their own copy). It is a third of the app's code, and starting Folio doesn't need it.
type Pdfjs = typeof import('pdfjs-dist');

let loading: Promise<Pdfjs> | null = null;

export function loadPdfjs(): Promise<Pdfjs> {
  loading ??= import('pdfjs-dist').then(
    (pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        'pdfjs-dist/build/pdf.worker.min.mjs',
        import.meta.url,
      ).toString();
      return pdfjs;
    },
    (err) => {
      // Not kept: the next try asks again (offline, or a new version just came out).
      loading = null;
      throw err;
    },
  );
  return loading;
}

import { imagesToPdf } from '../../wasm/engine';
import { fetchImslpPageImage, type ImslpFileItem } from '../../services/imslpClient';

/** A score to open in Folio's reader before (or instead of) importing it. */
export interface ImslpPlayRequest {
  bytes: Uint8Array;
  /** `sample`: only the page images IMSLP publishes; `full`: the user's downloaded PDF. */
  kind: 'sample' | 'full';
  title: string;
  composer: string;
  edition: ImslpFileItem | null;
  /** Pages in a sample preview (first page, plus IMSLP's sample page when there is one). */
  samplePages?: number;
}

/**
 * Lays out an edition's published page images (first page, then the sample page) as a
 * PDF the reader can open. IMSLP only serves the full PDF after its human check, so this
 * is everything that can be shown before the user downloads it.
 */
export async function buildSamplePdf(
  edition: ImslpFileItem,
): Promise<{ bytes: Uint8Array; pages: number }> {
  const urls = [edition.thumbUrl, edition.previewUrl].filter(
    (u, i, all): u is string => !!u && all.indexOf(u) === i,
  );
  const images = await Promise.all(urls.map((u) => fetchImslpPageImage(u).catch(() => null)));
  const pages = images.filter((b): b is Uint8Array => b !== null && b.length > 0);
  if (pages.length === 0) throw new Error("IMSLP has no page images for this edition.");
  return { bytes: imagesToPdf(pages), pages: pages.length };
}

/** The edition a work's "Play" button previews: the top original score, else the top file. */
export function pickPlayableEdition(files: ImslpFileItem[]): ImslpFileItem | null {
  const withImage = files.filter((f) => f.thumbUrl);
  return withImage.find((f) => !f.isArrangement) ?? withImage[0] ?? null;
}

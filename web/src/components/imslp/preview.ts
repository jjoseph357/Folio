import { imagesToPdf } from '../../wasm/engine';
import {
  fetchImslpPageImage,
  type ImslpFileItem,
  type ImslpWorkSummary,
} from '../../services/imslpClient';
import { cleanDetails } from '../../services/scoreDetails';
import type { ScoreDetails } from '../../types/score';

/** What IMSLP knows about a work and edition, kept on the score when it's imported. */
export interface ImslpScoreMeta {
  instrumentation?: string;
  arranger?: string;
  details?: ScoreDetails;
}

export function imslpScoreMeta(
  work: ImslpWorkSummary | null,
  edition: ImslpFileItem | null,
): ImslpScoreMeta {
  // IMSLP's year is read out of the publisher text, so it's usually there already.
  const pubText = (edition?.publisher ?? '').trim().replace(/\.+$/, '');
  const pubYear = edition?.publishedYear?.trim() ?? '';
  const publisher = pubYear && !pubText.includes(pubYear) ? [pubText, pubYear].filter(Boolean).join(', ') : pubText;
  // IMSLP's Editor field says "First edition" (or "Unknown") when no one edited the score.
  const editor = edition?.editor?.trim() ?? '';
  const realEditor = /^(first edition|1st edition|unknown|none|anonymous|n\/?a)\b/i.test(editor)
    ? ''
    : editor;
  return {
    instrumentation: work?.instrumentation?.trim() || undefined,
    arranger: edition?.arranger?.trim() || undefined,
    details: cleanDetails({
      key: work?.key,
      catalog: work?.opus,
      year: work?.year,
      publisher,
      editor: realEditor,
    }),
  };
}

/** A score to open in Folio's reader before (or instead of) importing it. */
export interface ImslpPlayRequest {
  bytes: Uint8Array;
  /** `sample`: only the page images IMSLP publishes; `full`: the user's downloaded PDF. */
  kind: 'sample' | 'full';
  title: string;
  composer: string;
  edition: ImslpFileItem | null;
  /** Instrumentation, key, opus, publisher… from IMSLP, kept if the score is imported. */
  meta?: ImslpScoreMeta;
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

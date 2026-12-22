import { imagesToPdf } from '../../services/imagePdf';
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
  // A file that is one piece of a set ("12. Allegro (G♯ minor)") names its own key; the
  // work's key is only kept when it reads like one, not IMSLP's notes about the set.
  const key = keyIn(edition?.displayName) ?? keyIn(work?.key, true);
  return {
    instrumentation: work?.instrumentation?.trim() || undefined,
    arranger: edition?.arranger?.trim() || undefined,
    details: cleanDetails({
      key,
      catalog: work?.opus,
      // "1901; initially completed 20 November…": just the year, not IMSLP's notes on it.
      year: work?.year?.split(';')[0].trim(),
      publisher,
      editor: realEditor,
    }),
  };
}

const KEY = /(?:^|[\s(,;])([A-G](?:[♯♭#]|-sharp|-flat| sharp| flat|b(?=\s))?)\s*(major|minor)\b/i;

/**
 * "G♯ minor" from "12. Allegro (G♯ minor)" or "E-flat major". With `whole`, the text must be
 * a key and nothing else much ("E-flat major", "D major / D minor"), so a long note doesn't
 * pass for one.
 */
export function keyIn(text: string | null | undefined, whole = false): string | undefined {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  if (whole) {
    if (t.length > 40 || !/^[A-G]/i.test(t)) return undefined;
    return KEY.test(t) ? t : undefined;
  }
  const m = KEY.exec(t);
  if (!m) return undefined;
  const letter = m[1].charAt(0).toUpperCase();
  const accidental = m[1].slice(1).trim().toLowerCase();
  const sign = /sharp|♯|#/.test(accidental) ? '♯' : /flat|♭|^b$/.test(accidental) ? '♭' : '';
  return `${letter}${sign} ${m[2].toLowerCase()}`;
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
  return { bytes: await imagesToPdf(pages), pages: pages.length };
}

/** The edition a work's "Play" button previews: the top original score, else the top file. */
export function pickPlayableEdition(files: ImslpFileItem[]): ImslpFileItem | null {
  const withImage = files.filter((f) => f.thumbUrl);
  return withImage.find((f) => !f.isArrangement) ?? withImage[0] ?? null;
}

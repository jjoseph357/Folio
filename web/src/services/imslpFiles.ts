import { apiUrl } from './apiBase';
import {
  fetchImslpWork,
  searchImslp,
  type ImslpFileItem,
  type ImslpWorkDetail,
} from './imslpClient';
import { imslpScoreMeta, type ImslpScoreMeta } from '../components/imslp/preview';

/**
 * IMSLP names every file "IMSLP<file no.>-PMLP<work page id>-<uploader's name>.pdf", e.g.
 * "IMSLP299915-PMLP245138-Kreisler_-_Praeludium_and_Allegro_-_Violin.pdf". Older files
 * have no PMLP part: "IMSLP02318-Chopin_Op9.pdf".
 */
const IMSLP_NAME = /^IMSLP(\d+)-(?:PMLP(\d+)-)?/i;

export interface ImslpFileName {
  /** IMSLP's file number, without leading zeros ("299915"). */
  fileNo: string;
  /** The work page's id, when the name has one. */
  workPageId: string | null;
  /** The uploader's part of the name, readable: "Kreisler - Praeludium and Allegro - Violin". */
  readable: string;
}

/** Splits an IMSLP download's file name, or null when it isn't one. */
export function parseImslpFileName(fileName: string): ImslpFileName | null {
  const name = fileName.trim();
  const m = IMSLP_NAME.exec(name);
  if (!m) return null;
  return {
    fileNo: String(Number(m[1])),
    workPageId: m[2] ? String(Number(m[2])) : null,
    readable: readableName(name.slice(m[0].length)),
  };
}

/** "Chopin_-_Nocturnes_Op9 (1).pdf" → "Chopin - Nocturnes Op9". */
function readableName(rest: string): string {
  return rest
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/\s*\(\d+\)$/, '') // "(1)" a browser adds to a second download
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The title to start from for a file someone picked: IMSLP's "IMSLP12345-PMLP678-" prefix
 * removed, underscores and dashes as spaces. Same as before for every other file.
 */
export function titleFromFileName(fileName: string): string {
  const imslp = parseImslpFileName(fileName);
  if (imslp && imslp.readable) return imslp.readable;
  const plain = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain || fileName;
}

/**
 * A title that may still start with IMSLP's file prefix ("IMSLP12345-PMLP678-Clara
 * Schumann - Trio - Score", as a file sent from the share sheet arrives), without it. Only
 * the prefix is touched: unlike a file name, a title has no extension to strip, and "Op.10"
 * must stay as it is.
 */
export function stripImslpPrefix(title: string): string {
  const rest = title.replace(/^\s*IMSLP\d*[-_ ]+(?:PMLP\d+[-_ ]+)?/i, '');
  if (rest === title) return title;
  return rest.replace(/_/g, ' ').replace(/\s+/g, ' ').trim() || title;
}

export interface ImslpFileLookup {
  title: string;
  composer: string;
  meta: ImslpScoreMeta;
  /** The edition this file is on the work page, when it was found there. */
  edition: ImslpFileItem | null;
}

/** Editions whose label says nothing beyond "this is the score". */
const PLAIN_SCORE = /^(complete|full)?\s*(score|scores|complete score|full score)?$/i;

/**
 * Looks up the IMSLP work a downloaded file came from, for its title, composer and details.
 * Older names without a work number are matched by searching and checking the file number.
 * Null when no work is found or IMSLP can't be reached; never throws.
 */
export function lookupImslpFile(
  fileName: string,
  timeoutMs = 8000,
): Promise<ImslpFileLookup | null> {
  const key = fileName.trim();
  const cached = lookups.get(key);
  if (cached) return cached;
  const p = lookupUncached(key, timeoutMs);
  lookups.set(key, p);
  // A failure (offline, timeout) can be retried later.
  p.then((r) => {
    if (!r) lookups.delete(key);
  });
  return p;
}

const lookups = new Map<string, Promise<ImslpFileLookup | null>>();

async function lookupUncached(
  fileName: string,
  timeoutMs: number,
): Promise<ImslpFileLookup | null> {
  const parsed = parseImslpFileName(fileName);
  if (!parsed) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (parsed.workPageId) {
      const res = await fetch(
        apiUrl(`/api/imslp/file?name=${encodeURIComponent(fileName.trim())}`),
        { signal: controller.signal },
      );
      if (!res.ok) return null;
      const { pageTitle } = (await res.json()) as { pageTitle?: string };
      if (!pageTitle) return null;
      const detail = await withTimeout(fetchImslpWork(pageTitle), controller.signal);
      return toLookup(detail, findEdition(detail.files, parsed.fileNo));
    }
    // Older names have no work number. Search for the rest of the name and keep a work
    // only if this exact file number is on it, so a near miss is never used.
    if (parsed.readable.replace(/[^a-z]/gi, '').length < 4) return null;
    const q = parsed.readable.replace(/-+/g, ' ').replace(/\s+/g, ' ').trim();
    const found = await searchImslp({ q, by: 'any' }, controller.signal);
    for (const candidate of found.results.slice(0, SEARCH_CANDIDATES)) {
      const detail = await withTimeout(fetchImslpWork(candidate.pageTitle), controller.signal);
      const edition = findEdition(detail.files, parsed.fileNo);
      if (edition) return toLookup(detail, edition);
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** How many search results to open when matching an older file name. */
const SEARCH_CANDIDATES = 3;

function findEdition(files: ImslpFileItem[], fileNo: string): ImslpFileItem | null {
  return (
    files.find((f) => {
      const own = parseImslpFileName(f.fileName);
      return (
        (own && own.fileNo === fileNo) ||
        (f.imslpId !== null && String(Number(f.imslpId)) === fileNo)
      );
    }) ?? null
  );
}

function toLookup(detail: ImslpWorkDetail, edition: ImslpFileItem | null): ImslpFileLookup | null {
  const work = detail.work;
  if (!work?.workTitle) return null;
  return {
    title: titleWithPart(work.workTitle, edition),
    composer: work.composer ?? '',
    meta: imslpScoreMeta(work, edition),
    edition,
  };
}

/**
 * "Praeludium and Allegro" plus the part, when this file is one of several (a violin
 * part, a piano reduction), so the parts of one work don't all import as the same title.
 */
function titleWithPart(workTitle: string, edition: ImslpFileItem | null): string {
  const label = edition?.displayName?.replace(/\s+/g, ' ').trim() ?? '';
  if (!label || PLAIN_SCORE.test(label) || /^IMSLP\d+/i.test(label) || label.length > 60) {
    return workTitle;
  }
  if (workTitle.toLowerCase().includes(label.toLowerCase())) return workTitle;
  return `${workTitle} – ${label}`;
}

function withTimeout<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('timeout'));
    signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
    p.then(resolve, reject);
  });
}

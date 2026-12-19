/**
 * IMSLP catalog proxy for the Cloudflare Worker.
 *
 * Everything goes through IMSLP's public MediaWiki API (`api.php`), which is not
 * behind IMSLP's bot check. Actual PDF files *are* behind a human-verification
 * CAPTCHA, so the app never downloads them server-side: users open the edition on
 * IMSLP themselves and drop the PDF back into Folio, where it is fully previewed
 * before import.
 *
 * Endpoints:
 *   GET /api/imslp/search    – works by keyword / title / composer, with filters,
 *                              work metadata (opus, key, year, period, instruments)
 *                              and a first-page thumbnail per work.
 *   GET /api/imslp/stats     – download & rating totals for one work (cheap, cached;
 *                              the client fans these out to rank results).
 *   GET /api/imslp/work      – one work's metadata plus every PDF edition with its
 *                              first-page thumbnail, publisher/editor, section,
 *                              downloads and rating.
 *   GET /api/imslp/download  – kept for compatibility (works only when IMSLP serves
 *                              the PDF without verification).
 */

const USER_AGENT = 'FolioSheetMusic/1.0 (+https://jjoseph357.github.io/Folio/)';
const API = 'https://imslp.org/api.php';
const PAGE_SIZE = 24;

// ─────────────────────────────────────────────────────────────────────────────
// Types (mirrored in web/src/services/imslpClient.ts and folio-server/imslp.rs)
// ─────────────────────────────────────────────────────────────────────────────

export interface ImslpWorkSummary {
  pageTitle: string;
  workTitle: string;
  composer: string;
  pageUrl: string;
  alternativeTitle: string | null;
  opus: string | null;
  key: string | null;
  year: string | null;
  period: string | null;
  instrumentation: string | null;
  movements: string | null;
  /** PDF files in the original-score section of the page. */
  scoreCount: number;
  /** PDF files under "Arrangements and Transcriptions". */
  arrangementCount: number;
  /** First page of the main complete score (IMSLP CDN thumbnail). */
  thumbUrl: string | null;
  /**
   * Where the searched words appear when the title doesn't say, e.g. a movement
   * ("Act II, No.14 Pas de deux") inside a whole ballet.
   */
  matchNote?: string | null;
}

export interface ImslpComposerMatch {
  /** Category title without the namespace, e.g. "Chopin, Frédéric". */
  category: string;
  /** Display name, e.g. "Frédéric Chopin". */
  name: string;
  workCount: number;
}

export interface ImslpWorkStats {
  pageTitle: string;
  totalDownloads: number;
  topDownloads: number;
  /** Rating-count-weighted average rating out of 5, or null if never rated. */
  rating: number | null;
  ratingCount: number;
  editionCount: number;
}

export interface ImslpFileItem {
  imslpId: string | null;
  fileName: string;
  displayName: string;
  sizeLabel: string | null;
  pagesLabel: string | null;
  pageCount: number | null;
  downloads: number;
  rating: number | null;
  ratingCount: number;
  directUrl: string;
  /** Index of the edition block this file belongs to (files of one edition share it). */
  editionIndex: number;
  /** First page of this edition (IMSLP CDN thumbnail, ~1200px tall). */
  thumbUrl: string | null;
  /** Uploader-provided sample page image ("Preview" link), when present. */
  previewUrl: string | null;
  /** Tab heading: "Scores", "Parts", "Arrangements and Transcriptions", … */
  section: string | null;
  /** Sub-heading: "Complete", "Selections", "No.2 in E-flat major", … */
  group: string | null;
  /** Arrangement heading: "For Violin and Piano (Sarasate)". */
  arrangement: string | null;
  isArrangement: boolean;
  editor: string | null;
  arranger: string | null;
  publisher: string | null;
  publishedYear: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Small helpers
// ─────────────────────────────────────────────────────────────────────────────

async function imslpApi<T>(params: Record<string, string>, cacheTtl = 6 * 3600): Promise<T> {
  const url = `${API}?${new URLSearchParams({ ...params, format: 'json' }).toString()}`;
  const resp = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    cf: { cacheTtl, cacheEverything: true },
  });
  if (!resp.ok) throw new Error(`IMSLP API HTTP ${resp.status}`);
  return (await resp.json()) as T;
}

export function parseImslpTitle(pageTitle: string): [string, string] {
  pageTitle = pageTitle.replace(/_/g, ' ');
  const openIdx = pageTitle.lastIndexOf('(');
  if (openIdx > 0 && pageTitle.endsWith(')')) {
    const work = pageTitle.slice(0, openIdx).trim();
    const rawComposer = pageTitle.slice(openIdx + 1, -1).trim();
    return [work, displayPersonName(rawComposer)];
  }
  return [pageTitle.trim(), ''];
}

/** "Chopin, Frédéric" → "Frédéric Chopin". */
function displayPersonName(raw: string): string {
  const commaIdx = raw.indexOf(',');
  return commaIdx >= 0
    ? `${raw.slice(commaIdx + 1).trim()} ${raw.slice(0, commaIdx).trim()}`
    : raw;
}

function workUrl(pageTitle: string): string {
  return `https://imslp.org/wiki/${encodeURIComponent(pageTitle.replace(/ /g, '_'))}`;
}

function absolutizeImslpUrl(src: string): string {
  if (src.startsWith('//')) return `https:${src}`;
  if (src.startsWith('/')) return `https://imslp.org${src}`;
  return src.replace(/^http:\/\//, 'https://');
}

function decodeEntities(input: string): string {
  return input
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripHtml(input: string): string {
  return decodeEntities(input.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBetween(haystack: string, startPat: string, endPat: string): string | null {
  const s = haystack.indexOf(startPat);
  if (s < 0) return null;
  const from = s + startPat.length;
  const e = haystack.indexOf(endPat, from);
  if (e < 0) return null;
  return haystack.slice(from, e);
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Wikitext → work metadata
// ─────────────────────────────────────────────────────────────────────────────

const KEY_LETTERS = /^([A-Ga-g])(b|#|s|-flat|-sharp)?$/;

/** IMSLP's {{Key|Eb}} → "E-flat major", {{key|c#}} → "C-sharp minor". */
export function keyName(code: string): string {
  const c = code.trim();
  const m = KEY_LETTERS.exec(c);
  if (!m) return c;
  const letter = m[1];
  const acc = m[2] === 'b' || m[2] === '-flat' ? '-flat' : m[2] ? '-sharp' : '';
  const mode = letter === letter.toUpperCase() ? 'major' : 'minor';
  return `${letter.toUpperCase()}${acc} ${mode}`;
}

/** Turns a wikitext field value into readable text. */
export function cleanWikiValue(raw: string): string {
  let v = raw;
  v = v.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '').replace(/<ref[^>]*\/>/gi, '');
  v = v.replace(/<br\s*\/?>/gi, '; ');
  // {{key|Eb}}
  v = v.replace(/\{\{\s*key\s*\|\s*([^}|]+)\s*\}\}/gi, (_, k: string) => keyName(k));
  // Innermost templates first, a few passes for nesting
  for (let i = 0; i < 4 && v.includes('{{'); i++) {
    v = v.replace(/\{\{([^{}]*)\}\}/g, (_, inner: string) => {
      const parts = inner.split('|').map((p) => p.trim());
      const name = parts.shift()?.toLowerCase() ?? '';
      const args = parts.filter((p) => p && !p.includes('='));
      if (/^link(ed|arr|comp|tra|ly|perf)?$/.test(name) && args.length >= 2) {
        return `${args[0]} ${args[1]}`;
      }
      return args.join(' ');
    });
  }
  v = v.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1');
  v = v.replace(/\[https?:\/\/\S+\s+([^\]]*)\]/g, '$1');
  v = v.replace(/'''?/g, '');
  v = v.replace(/<[^>]*>/g, '');
  return decodeEntities(v).replace(/\s+/g, ' ').replace(/^[;,:\s]+|[;,:\s]+$/g, '').trim();
}

function wikiField(section: string, name: string): string | null {
  const re = new RegExp(`^\\|\\s*${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\s*=(.*)$`, 'mi');
  const m = re.exec(section);
  if (!m) return null;
  const cleaned = cleanWikiValue(m[1]);
  return cleaned || null;
}

interface WikiWorkInfo {
  workTitle: string | null;
  alternativeTitle: string | null;
  opus: string | null;
  key: string | null;
  year: string | null;
  period: string | null;
  instrumentation: string | null;
  movements: string | null;
  tags: string | null;
  scoreCount: number;
  arrangementCount: number;
  mainPdf: string | null;
  thumbFile: string | null;
  isWorkPage: boolean;
}

const PDF_NAME_RE = /^\|\s*File Name (\d+)\s*=\s*(.+?\.pdf)\s*$/gim;

export function parseWorkWikitext(wikitext: string): WikiWorkInfo {
  const isWorkPage = wikitext.includes('{{#fte:imslppage');
  const infoIdx = wikitext.indexOf('*****WORK INFO*****');
  const info = infoIdx >= 0 ? wikitext.slice(infoIdx) : wikitext;

  const filesStart = wikitext.indexOf('*****FILES*****');
  const filesEnd = infoIdx >= 0 ? infoIdx : wikitext.length;
  const files = filesStart >= 0 ? wikitext.slice(filesStart, filesEnd) : '';
  const arrIdx = files.search(/^=+\s*Arrangements/im);
  const original = arrIdx >= 0 ? files.slice(0, arrIdx) : files;
  const arranged = arrIdx >= 0 ? files.slice(arrIdx) : '';

  const countPdfs = (s: string) => Array.from(s.matchAll(PDF_NAME_RE)).length;

  // Prefer a "Complete Score" PDF from the original (non-arranged) section.
  let mainPdf: string | null = null;
  let firstPdf: string | null = null;
  let thumbFile: string | null = null;
  for (const block of original.split('{{#fte:imslpfile').slice(1)) {
    const descs = new Map<string, string>();
    for (const m of block.matchAll(/^\|\s*File Description (\d+)\s*=\s*(.*)$/gim)) {
      descs.set(m[1], m[2]);
    }
    for (const m of block.matchAll(PDF_NAME_RE)) {
      const name = m[2].trim();
      if (!firstPdf) firstPdf = name;
      if (!mainPdf && /complete score|^score$/i.test((descs.get(m[1]) ?? '').trim())) {
        mainPdf = name;
      }
    }
    if (!thumbFile) {
      const tn = /^\|\s*Thumb Filename\s*=\s*(.+)$/im.exec(block);
      if (tn && tn[1].trim()) thumbFile = tn[1].trim();
    }
    if (mainPdf) break;
  }
  if (!mainPdf) mainPdf = firstPdf;
  if (!mainPdf) {
    const any = PDF_NAME_RE.exec(files);
    PDF_NAME_RE.lastIndex = 0;
    if (any) mainPdf = any[2].trim();
  }

  return {
    workTitle: wikiField(info, 'Work Title'),
    alternativeTitle: wikiField(info, 'Alternative Title'),
    opus: wikiField(info, 'Opus/Catalogue Number'),
    key: wikiField(info, 'Key'),
    year: wikiField(info, 'Year/Date of Composition'),
    period: wikiField(info, 'Piece Style'),
    instrumentation: wikiField(info, 'Instrumentation'),
    movements: wikiField(info, 'Number of Movements/Sections'),
    tags: wikiField(info, 'Tags'),
    scoreCount: countPdfs(original),
    arrangementCount: countPdfs(arranged),
    mainPdf,
    thumbFile,
    isWorkPage,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Filters
// ─────────────────────────────────────────────────────────────────────────────

/** IMSLP tag abbreviations, so "piano" also matches works tagged "pf". */
const INSTRUMENT_TAGS: Record<string, string[]> = {
  piano: ['pf'],
  violin: ['vn'],
  viola: ['va'],
  cello: ['vc'],
  'double bass': ['db'],
  flute: ['fl'],
  oboe: ['ob'],
  clarinet: ['cl'],
  bassoon: ['bn'],
  horn: ['hn'],
  trumpet: ['tpt'],
  trombone: ['tbn'],
  guitar: ['gtr'],
  harp: ['hp'],
  organ: ['org'],
  harpsichord: ['hpd'],
  voice: ['v', 'voice', 'sop', 'alto', 'ten', 'bass'],
  choir: ['ch', 'mixed chorus', 'chorus'],
  orchestra: ['orch'],
};

export interface SearchFilters {
  instrument: string | null;
  period: string | null;
}

function matchesFilters(info: WikiWorkInfo, filters: SearchFilters): boolean {
  if (filters.instrument) {
    const want = filters.instrument.toLowerCase();
    const instr = (info.instrumentation ?? '').toLowerCase();
    const tags = (info.tags ?? '')
      .toLowerCase()
      .split(/[;,]/)
      .map((t) => t.trim());
    const wordHit = new RegExp(`\\b${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(instr);
    const tagHit = (INSTRUMENT_TAGS[want] ?? []).some((abbr) => tags.includes(abbr));
    if (want === 'choir' && /chor|choir|satb|mixed voices/.test(instr)) {
      // matched by instrumentation description
    } else if (!wordHit && !tagHit) {
      return false;
    }
  }
  if (filters.period) {
    const p = (info.period ?? '').toLowerCase();
    if (!p.includes(filters.period.toLowerCase())) return false;
  }
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Batched enrichment: wikitext metadata + first-page thumbnails
// ─────────────────────────────────────────────────────────────────────────────

interface RevisionsResponse {
  error?: { info?: string };
  query?: {
    normalized?: Array<{ from: string; to: string }>;
    redirects?: Array<{ from: string; to: string }>;
    pages?: Record<
      string,
      { title: string; missing?: string; revisions?: Array<{ '*'?: string }> }
    >;
  };
}

/** Fetches wikitext for ≤50 titles at once, following redirects. Returns in input order, deduped. */
async function fetchWorkInfos(
  titles: string[],
): Promise<Array<{ title: string; info: WikiWorkInfo; text: string }>> {
  if (titles.length === 0) return [];
  const params: Record<string, string> = {
    action: 'query',
    titles: titles.join('|'),
    prop: 'revisions',
    rvprop: 'content',
    redirects: '1',
  };
  let body = await imslpApi<RevisionsResponse>(params);
  if (body.error) {
    // IMSLP's API throws on some broken redirects; retry without following them.
    delete params.redirects;
    body = await imslpApi<RevisionsResponse>(params);
  }
  const q = body.query ?? {};
  const resolve = new Map<string, string>();
  for (const n of q.normalized ?? []) resolve.set(n.from, n.to);
  const redirects = new Map<string, string>();
  for (const r of q.redirects ?? []) redirects.set(r.from, r.to);
  const byTitle = new Map<string, string>();
  for (const page of Object.values(q.pages ?? {})) {
    const text = page.revisions?.[0]?.['*'];
    if (!page.missing && text) byTitle.set(page.title, text);
  }

  const out: Array<{ title: string; info: WikiWorkInfo; text: string }> = [];
  const seen = new Set<string>();
  for (const t of titles) {
    let final = resolve.get(t) ?? t;
    final = redirects.get(final) ?? final;
    if (seen.has(final)) continue;
    const text = byTitle.get(final);
    if (!text) continue;
    const info = parseWorkWikitext(text);
    if (!info.isWorkPage) continue;
    seen.add(final);
    out.push({ title: final, info, text });
  }
  return out;
}

interface ImageInfoResponse {
  query?: {
    normalized?: Array<{ from: string; to: string }>;
    pages?: Record<string, { title: string; imageinfo?: Array<{ thumburl?: string; url?: string }> }>;
  };
}

/** File name → thumbnail URL (PDFs render page 1 at ~1200×1600 on IMSLP's CDN). */
async function fetchThumbnails(fileNames: string[], width = 400): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = Array.from(new Set(fileNames.filter(Boolean)));
  await Promise.all(
    chunk(unique, 50).map(async (group) => {
      try {
        const body = await imslpApi<ImageInfoResponse>(
          {
            action: 'query',
            titles: group.map((f) => `File:${f}`).join('|'),
            prop: 'imageinfo',
            iiprop: 'url',
            iiurlwidth: String(width),
          },
          7 * 24 * 3600,
        );
        const norm = new Map<string, string>();
        for (const n of body.query?.normalized ?? []) norm.set(n.to, n.from);
        for (const page of Object.values(body.query?.pages ?? {})) {
          const ii = page.imageinfo?.[0];
          const url = ii?.thumburl ?? ii?.url;
          if (!url) continue;
          const original = norm.get(page.title) ?? page.title;
          const name = original.replace(/^File:/, '');
          out.set(name, absolutizeImslpUrl(url));
          out.set(page.title.replace(/^File:/, ''), absolutizeImslpUrl(url));
        }
      } catch {
        // Thumbnails are best-effort
      }
    }),
  );
  return out;
}

function toSummary(title: string, info: WikiWorkInfo, thumbs: Map<string, string>): ImslpWorkSummary {
  const [parsedWork, composer] = parseImslpTitle(title);
  const thumbFor = (f: string | null) =>
    f ? (thumbs.get(f) ?? thumbs.get(f.replace(/_/g, ' ')) ?? null) : null;
  return {
    pageTitle: title,
    workTitle: parsedWork || info.workTitle || title,
    composer,
    pageUrl: workUrl(title),
    alternativeTitle: info.alternativeTitle,
    opus: info.opus,
    key: info.key,
    year: info.year,
    period: info.period,
    instrumentation: info.instrumentation,
    movements: info.movements,
    scoreCount: info.scoreCount,
    arrangementCount: info.arrangementCount,
    thumbUrl: thumbFor(info.mainPdf) ?? thumbFor(info.thumbFile),
  };
}

async function enrich(
  candidates: Array<{ title: string; info: WikiWorkInfo }>,
): Promise<ImslpWorkSummary[]> {
  const files: string[] = [];
  for (const c of candidates) {
    if (c.info.mainPdf) files.push(c.info.mainPdf);
    else if (c.info.thumbFile) files.push(c.info.thumbFile);
  }
  const thumbs = await fetchThumbnails(files);
  return candidates.map((c) => toSummary(c.title, c.info, thumbs));
}

// ─────────────────────────────────────────────────────────────────────────────
// Candidate providers
// ─────────────────────────────────────────────────────────────────────────────

/** Words that describe a version rather than name the music: "arr.", "transcr.", "by"… */
const VERSION_WORDS =
  /^(arr|arranged|arrangement|arrangements|transcr|transcribed|transcription|transcriptions|by|version|ver|for)$/i;

/**
 * Other ways to ask IMSLP when the query as typed finds nothing, most faithful first, each
 * with the words it leaves out. "Pas de deux arr. Pletnev" → "Pas de deux Pletnev",
 * then "Pas de deux" (without "Pletnev", whose arrangement IMSLP can't have)…
 */
export function searchVariants(raw: string): Array<{ term: string; dropped: string[] }> {
  const out: Array<{ term: string; dropped: string[] }> = [];
  const seen = new Set([raw.trim().toLowerCase()]);
  const add = (term: string, dropped: string[] = []) => {
    const t = term.replace(/\s+/g, ' ').trim();
    if (!t || seen.has(t.toLowerCase())) return;
    seen.add(t.toLowerCase());
    out.push({ term: t, dropped });
  };
  add(raw.replace(/Op\. /gi, 'Op.').replace(/No\. /gi, 'No.'));
  const words = raw
    .replace(/[()?!"“”[\]]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^[.,;:]+|[,;:]+$/g, ''))
    .filter(Boolean);
  const plain = words.filter((w) => !VERSION_WORDS.test(w.replace(/\.$/, '')));
  add(plain.join(' '));
  // Leave out one word at a time, starting from the end, where arrangers and editions go.
  if (plain.length >= 2) {
    let dropTries = 0;
    for (let i = plain.length - 1; i >= 0 && dropTries < 3; i--) {
      if (plain[i].length < 3) continue;
      dropTries++;
      add(plain.filter((_, j) => j !== i).join(' '), [plain[i]]);
    }
  }
  const long = plain.filter((w) => w.length >= 3);
  if (long.length >= 2) add(long.map((w) => `${w}*`).join(' '));
  return out.slice(0, 6);
}

function foldWords(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * The bit of a work page that mentions the searched words, when its title doesn't:
 * "No.14 Pas de deux" in The Nutcracker. Null if the title already says it.
 */
export function matchNote(query: string, title: string, wikitext: string): string | null {
  const phrase = foldWords(query);
  if (phrase.length < 4 || foldWords(title).includes(phrase)) return null;
  for (const line of wikitext.split('\n')) {
    if (line.length > 1500 || !/[A-Za-z]/.test(line)) continue;
    if (/^\|\s*(File Name|Thumb Filename|Image Type|Uploader|Scanner|Copyright|Misc\.? Notes|Purchase|External Links|Link)/i.test(line)) continue;
    if (!foldWords(line).includes(phrase)) continue;
    const label = /^\|\s*([^=]{1,40})=/.exec(line)?.[1].trim() ?? '';
    const value = cleanWikiValue(label ? line.slice(line.indexOf('=') + 1) : line).replace(/^[*#:=\s]+|[=\s]+$/g, '');
    if (!value) continue;
    // Same length as `value` (accents only fold away), so the index carries over.
    const at = Math.max(0, foldText(value).indexOf(phrase.split(' ')[0]));
    const start = Math.max(0, at - 30);
    let note = value.slice(start, start + 90).trim();
    if (start > 0) note = `…${note}`;
    if (start + 90 < value.length) note = `${note}…`;
    const tag = /^Arranger|^Editor|^Translator/i.test(label) ? `${label.replace(/\s+\d+$/, '')}: ` : '';
    return tag + note;
  }
  return null;
}

interface SearchApiResponse {
  query?: { search?: Array<{ title?: string }> };
  'query-continue'?: { search?: { sroffset?: number } };
}

async function rawSearch(
  term: string,
  offset: number,
  limit: number,
  what: 'text' | 'title',
  namespace = '0',
): Promise<{ titles: string[]; next: number | null }> {
  const body = await imslpApi<SearchApiResponse>(
    {
      action: 'query',
      list: 'search',
      srsearch: term,
      srnamespace: namespace,
      srlimit: String(limit),
      sroffset: String(offset),
      srwhat: what,
      srprop: '',
    },
    3600,
  );
  const titles = (body.query?.search ?? []).map((s) => s.title ?? '').filter(Boolean);
  const next = body['query-continue']?.search?.sroffset ?? null;
  return { titles, next };
}

async function opensearch(term: string, namespace = '0', limit = 12): Promise<string[]> {
  try {
    const body = await imslpApi<unknown[]>(
      { action: 'opensearch', search: term, namespace, limit: String(limit) },
      3600,
    );
    return Array.isArray(body[1]) ? (body[1] as string[]) : [];
  } catch {
    return [];
  }
}

interface CategoryInfoResponse {
  query?: {
    redirects?: Array<{ from: string; to: string }>;
    pages?: Record<string, { title: string; missing?: string; categoryinfo?: { pages?: number } }>;
  };
}

const NON_PERSON_CATEGORY =
  /^(Scores|For |Pages|Works|Recordings|Collections|Compositions|People|Composers|Editors|Arrangers|Publishers|Lists?|Copyright|Template|IMSLP|Wikipedia|Sibley|Gardner|Naxos|Libraries|Manuscripts|First editions|Instruments?|Genres?|Media|Files)/i;

const foldText = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/** Composer categories (with work counts) among the given page titles. */
async function composerCategories(titles: string[]): Promise<ImslpComposerMatch[]> {
  const cats = Array.from(new Set(titles)).filter((t) => t.startsWith('Category:'));
  if (cats.length === 0) return [];
  const body = await imslpApi<CategoryInfoResponse>({
    action: 'query',
    titles: cats.slice(0, 50).join('|'),
    prop: 'categoryinfo',
    // No `redirects`: IMSLP errors on some broken category redirects, and redirect
    // categories report 0 pages anyway, so they drop out below.
  });
  const seen = new Set<string>();
  const out: ImslpComposerMatch[] = [];
  for (const page of Object.values(body.query?.pages ?? {})) {
    if (!page.title) continue;
    const category = page.title.replace(/^Category:/, '');
    const count = page.categoryinfo?.pages ?? 0;
    if (page.missing !== undefined || count <= 0) continue;
    if (category.includes('/') || !category.includes(',')) continue;
    if (NON_PERSON_CATEGORY.test(category)) continue;
    if (seen.has(category)) continue;
    seen.add(category);
    out.push({ category, name: displayPersonName(category), workCount: count });
  }
  return out;
}

export async function findComposers(q: string): Promise<ImslpComposerMatch[]> {
  const words = foldText(q).split(/[\s,.]+/).filter((w) => w.length >= 2);
  if (words.length === 0) return [];
  // Rank by how many query words appear in the name, then by catalog size. A composer
  // whose name contains none of the words (a full-text hit on some page) is dropped.
  const rank = (list: ImslpComposerMatch[]) => {
    const hits = (c: ImslpComposerMatch) => {
      const name = foldText(c.category);
      return words.filter((w) => name.includes(w)).length;
    };
    return list
      .map((c) => ({ c, h: hits(c) }))
      .filter((x) => x.h > 0)
      .sort((a, b) => b.h - a.h || b.c.workCount - a.c.workCount)
      .map((x) => x.c);
  };

  const [prefix, fulltext] = await Promise.all([
    opensearch(q, '14', 15),
    rawSearch(q, 0, 20, 'text', '14')
      .then((r) => r.titles)
      .catch(() => [] as string[]),
  ]);
  let ranked = rank(await composerCategories([...prefix, ...fulltext]));

  // "Chopin nocturne": no category starts with the whole phrase, so look up each word.
  if (ranked.length === 0 && words.length > 1) {
    const perWord = await Promise.all(
      words
        .filter((w) => w.length >= 3)
        .slice(0, 4)
        .map((w) => opensearch(w, '14', 10).catch(() => [] as string[])),
    );
    ranked = rank(await composerCategories(perWord.flat()));
  }
  return ranked.slice(0, 8);
}

interface CategoryMembersResponse {
  query?: { pages?: Record<string, { title: string; length?: number }> };
  'query-continue'?: { categorymembers?: { gcmcontinue?: string } };
}

/** All works in a composer's category with their wikitext length (a good popularity proxy). */
async function composerWorks(category: string): Promise<Array<{ title: string; length: number }>> {
  const out: Array<{ title: string; length: number }> = [];
  let cont: string | undefined;
  for (let i = 0; i < 3; i++) {
    const params: Record<string, string> = {
      action: 'query',
      generator: 'categorymembers',
      gcmtitle: `Category:${category}`,
      gcmnamespace: '0',
      gcmlimit: '500',
      prop: 'info',
    };
    if (cont) params.gcmcontinue = cont;
    const body = await imslpApi<CategoryMembersResponse>(params);
    for (const p of Object.values(body.query?.pages ?? {})) {
      out.push({ title: p.title, length: p.length ?? 0 });
    }
    cont = body['query-continue']?.categorymembers?.gcmcontinue;
    if (!cont) break;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// /api/imslp/search
// ─────────────────────────────────────────────────────────────────────────────

export type SearchBy = 'any' | 'title' | 'composer';

export interface SearchParams {
  q: string;
  by: SearchBy;
  filters: SearchFilters;
  offset: number;
  /** When true, `q` is used verbatim (continuation of an earlier page). */
  exact: boolean;
  /** Composer category to list (composer mode), e.g. "Chopin, Frédéric". */
  composer: string | null;
  /** Composer mode: only works whose title contains this text. */
  within: string | null;
  /** Composer mode ordering before stats arrive. */
  order: 'popular' | 'az';
}

export interface SearchResponse {
  results: ImslpWorkSummary[];
  composers?: ImslpComposerMatch[];
  composer?: ImslpComposerMatch | null;
  /** Words left out because nothing on IMSLP matched with them (e.g. a modern arranger). */
  dropped?: string[];
  /** Total works matching in composer mode (before filters). */
  total?: number;
  next: { q: string; offset: number } | null;
}

export function readSearchParams(sp: URLSearchParams): SearchParams {
  const by = sp.get('by');
  const order = sp.get('order');
  return {
    q: (sp.get('q') ?? '').trim(),
    by: by === 'title' || by === 'composer' ? by : 'any',
    filters: {
      instrument: (sp.get('instrument') ?? '').trim() || null,
      period: (sp.get('period') ?? '').trim() || null,
    },
    offset: Math.max(0, parseInt(sp.get('offset') ?? '0', 10) || 0),
    exact: sp.get('exact') === '1',
    composer: (sp.get('composer') ?? '').trim() || null,
    within: (sp.get('within') ?? '').trim() || null,
    order: order === 'az' ? 'az' : 'popular',
  };
}

async function searchByText(p: SearchParams): Promise<SearchResponse> {
  const what = p.by === 'title' ? 'title' : 'text';
  const hasFilters = Boolean(p.filters.instrument || p.filters.period);
  // In keyword mode, folding the filter words into the query surfaces far more matches.
  const extra =
    what === 'text'
      ? [p.filters.instrument, p.filters.period].filter(Boolean).join(' ')
      : '';

  let term = p.q;
  let found: { titles: string[]; next: number | null } = { titles: [], next: null };
  const limit = hasFilters ? 50 : 30;

  let dropped: string[] = [];
  /** The words the results were found with (no filter words). */
  let asked = p.q;
  // IMSLP's title-prefix lookup runs alongside the search rather than after it.
  const prefixP: Promise<string[]> =
    p.offset === 0 && !p.exact ? opensearch(p.q, '0', 10) : Promise.resolve([]);

  /** One query; with filters, the filter words are folded in first. */
  const attempt = async (candidate: string) => {
    const withExtra = extra ? `${candidate} ${extra}` : candidate;
    let r = await rawSearch(withExtra, p.offset, limit, what);
    let used = withExtra;
    if (r.titles.length === 0 && extra) {
      r = await rawSearch(candidate, p.offset, limit, what);
      used = candidate;
    }
    return { r, used };
  };

  if (p.exact) {
    found = await rawSearch(term, p.offset, limit, what);
  } else {
    let lastErr: unknown = null;
    try {
      const first = await attempt(p.q);
      found = first.r;
      term = first.used;
    } catch (err) {
      lastErr = err;
    }
    if (found.titles.length === 0) {
      // Nothing as typed: ask the other ways all at once, and take the most faithful hit.
      const variants = searchVariants(p.q);
      const tries = await Promise.all(
        variants.map((v) =>
          attempt(v.term).catch((err: unknown) => {
            lastErr = err;
            return null;
          }),
        ),
      );
      const k = tries.findIndex((t) => t && t.r.titles.length > 0);
      if (k >= 0) {
        found = tries[k]!.r;
        term = tries[k]!.used;
        dropped = variants[k].dropped;
        asked = variants[k].term;
      }
    }
    if (found.titles.length === 0 && lastErr) throw lastErr;
  }

  let titles = found.titles;
  if (p.offset === 0 && !p.exact) {
    // Prefix matches catch exact titles the full-text index ranks poorly.
    const prefix = await prefixP;
    const set = new Set(titles);
    if (p.by === 'title') {
      titles = [...titles, ...prefix.filter((t) => !set.has(t))];
    } else if (titles.length === 0) {
      titles = prefix;
    }
  }

  // Only as many pages as can be shown: each one's wikitext is large.
  const infos = await fetchWorkInfos(titles.slice(0, hasFilters ? 50 : PAGE_SIZE + 12));
  const filtered = infos.filter((c) => matchesFilters(c.info, p.filters)).slice(0, PAGE_SIZE + 6);
  const results = await enrich(filtered);
  results.forEach((r, k) => {
    r.matchNote = matchNote(asked, `${r.workTitle} ${r.alternativeTitle ?? ''}`, filtered[k].text);
  });
  return {
    results,
    next: found.next !== null ? { q: term, offset: found.next } : null,
    ...(dropped.length > 0 ? { dropped } : {}),
  };
}

async function searchByComposer(p: SearchParams): Promise<SearchResponse> {
  let composers: ImslpComposerMatch[] | undefined;
  let selected: ImslpComposerMatch | null = null;

  if (p.composer) {
    selected = { category: p.composer, name: displayPersonName(p.composer), workCount: 0 };
  } else {
    composers = await findComposers(p.q);
    selected = composers[0] ?? null;
  }
  if (!selected) return { results: [], composers: composers ?? [], composer: null, next: null };

  let works = await composerWorks(selected.category);
  if (selected.workCount === 0) selected = { ...selected, workCount: works.length };

  if (p.within) {
    const fold = (s: string) =>
      s
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
    const words = fold(p.within).split(/\s+/).filter(Boolean);
    works = works.filter((w) => words.every((word) => fold(w.title).includes(word)));
  }
  if (p.order === 'az') works.sort((a, b) => a.title.localeCompare(b.title));
  else works.sort((a, b) => b.length - a.length);

  const total = works.length;
  const hasFilters = Boolean(p.filters.instrument || p.filters.period);
  const collected: Array<{ title: string; info: WikiWorkInfo }> = [];
  let cursor = p.offset;
  // Walk forward in chunks of 50 until a page is filled (bounded for subrequest budget).
  for (let round = 0; round < (hasFilters ? 4 : 1) && cursor < works.length; round++) {
    const slice = works.slice(cursor, cursor + (hasFilters ? 50 : PAGE_SIZE));
    cursor += slice.length;
    const infos = await fetchWorkInfos(slice.map((w) => w.title));
    for (const c of infos) {
      if (matchesFilters(c.info, p.filters)) collected.push(c);
    }
    if (collected.length >= PAGE_SIZE) break;
  }

  const results = await enrich(collected);
  return {
    results,
    composers,
    composer: selected,
    total,
    next: cursor < works.length ? { q: p.q, offset: cursor } : null,
  };
}

/** Bump when the shape of a cached answer changes. */
const CACHE_VERSION = '3';

/** The edge cache, where Workers have one (not in every test runtime). */
function edgeCache(): Cache | null {
  return typeof caches !== 'undefined' && 'default' in caches
    ? (caches as unknown as { default: Cache }).default
    : null;
}

/**
 * A finished search, kept at Cloudflare's edge for an hour: asking again (anyone, anywhere
 * nearby) skips IMSLP and every page fetch behind it.
 */
export async function handleImslpSearch(
  sp: URLSearchParams,
  ctx?: { waitUntil(p: Promise<unknown>): void },
): Promise<Response> {
  const p = readSearchParams(sp);
  if (!p.q && !p.composer) return Response.json({ results: [], next: null });
  const keyParams = new URLSearchParams(
    [...sp.entries()].filter(([, v]) => v.trim() !== '').sort(([a], [b]) => a.localeCompare(b)),
  );
  keyParams.set('v', CACHE_VERSION);
  const key = new Request(`https://imslp-cache.folio.invalid/search?${keyParams.toString()}`);
  const cache = edgeCache();
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) return hit;
  try {
    const body = p.by === 'composer' ? await searchByComposer(p) : await searchByText(p);
    const res = Response.json(body, { headers: { 'Cache-Control': 'public, max-age=600' } });
    if (cache && body.results.length > 0) {
      const stored = Response.json(body, { headers: { 'Cache-Control': 'public, max-age=3600' } });
      const put = cache.put(key, stored).catch(() => undefined);
      if (ctx) ctx.waitUntil(put);
      else await put;
    }
    return res;
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : 'IMSLP search failed' },
      { status: 502 },
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Work page HTML → editions
// ─────────────────────────────────────────────────────────────────────────────

function editionQualityScore(item: ImslpFileItem): number {
  const pop = Math.log10(item.downloads + 1);
  const arrPenalty = item.isArrangement ? 1.5 : 0;
  if (item.rating !== null && item.ratingCount > 0) {
    const v = item.ratingCount;
    const smoothed = (v * item.rating + 5.0 * 3.8) / (v + 5.0);
    return smoothed * 2.0 + pop - arrPenalty;
  }
  return pop - arrPenalty;
}

function parseFileChunk(
  chunkHtml: string,
  imslpId: string,
): Omit<
  ImslpFileItem,
  | 'editionIndex'
  | 'thumbUrl'
  | 'section'
  | 'group'
  | 'arrangement'
  | 'isArrangement'
  | 'editor'
  | 'arranger'
  | 'publisher'
  | 'publishedYear'
> | null {
  const infoIdx = chunkHtml.indexOf('<div class="we_file_info');
  const block = chunkHtml.slice(0, infoIdx >= 0 ? infoIdx : Math.min(chunkHtml.length, 3200));

  const rawFile = extractBetween(block, 'href="/wiki/File:', '"');
  if (!rawFile || !rawFile.toLowerCase().endsWith('.pdf')) return null;

  let fileName = rawFile;
  try {
    fileName = decodeURIComponent(rawFile);
  } catch {
    // Keep raw filename
  }

  const rawLabel = extractBetween(
    block,
    '<span class="we_file_dlarrow">&#160;</span></span>',
    '</span></a>',
  );
  const displayName = (rawLabel ? stripHtml(rawLabel) : '') || fileName.replace(/_/g, ' ');

  let sizeLabel: string | null = null;
  let pagesLabel: string | null = null;
  const idAnchor = block.indexOf(`#${imslpId}</a>`);
  let metaText = '';
  if (idAnchor >= 0) {
    const rest = block.slice(idAnchor + imslpId.length + 5);
    const ends = ['<span class="mobilehide', "<span class='inline-rating", '<span class="uctagonly']
      .map((m) => rest.indexOf(m))
      .filter((i) => i >= 0);
    metaText = stripHtml(rest.slice(0, ends.length ? Math.min(...ends) : 400));
  }
  for (const part of metaText.replace(/^-\s*/, '').split(',')) {
    const p = part.replace(/^[-\s]+/, '').trim();
    if (/\b[\d.]+\s*(MB|KB|GB)$/.test(p)) sizeLabel = p;
    else if (/\bpp?\.$/.test(p)) pagesLabel = p;
  }
  const pageCount = pagesLabel ? parseInt(pagesLabel, 10) || null : null;

  const dlRaw = extractBetween(block, 'Total number of downloads: ', '"');
  const downloads = dlRaw ? parseInt(dlRaw.replace(/,/g, '').trim(), 10) || 0 : 0;

  const numericId = String(parseInt(imslpId, 10));
  const rcRaw =
    extractBetween(block, `id='num-of-ratings-${numericId}'>`, '</span>') ??
    extractBetween(block, `id='num-of-ratings-${imslpId}'>`, '</span>');
  const ratingCount = rcRaw ? parseInt(rcRaw.trim(), 10) || 0 : 0;

  let rating: number | null = null;
  if (ratingCount > 0) {
    const rSpan =
      extractBetween(block, `id='current-rating-${numericId}'`, '</span>') ??
      extractBetween(block, `id='current-rating-${imslpId}'`, '</span>');
    if (rSpan) {
      const gt = rSpan.indexOf('>');
      const txt = gt >= 0 ? rSpan.slice(gt + 1) : rSpan;
      const num = parseFloat(txt.split('/')[0].trim());
      if (!Number.isNaN(num)) rating = Math.round((num / 2) * 10) / 10;
    }
  }

  const pv = /<a href="([^"]+)"[^>]*>Preview<\/a>/.exec(block);

  return {
    imslpId,
    fileName,
    displayName,
    sizeLabel,
    pagesLabel,
    pageCount,
    downloads,
    rating,
    ratingCount,
    directUrl: `https://imslp.org/wiki/Special:ImagefromIndex/${imslpId}`,
    previewUrl: pv ? absolutizeImslpUrl(decodeEntities(pv[1])) : null,
  };
}

function parseEditionInfo(blockHtml: string): {
  editor: string | null;
  arranger: string | null;
  publisher: string | null;
  publishedYear: string | null;
  thumbUrl: string | null;
} {
  let editor: string | null = null;
  let arranger: string | null = null;
  let publisher: string | null = null;
  const tableIdx = blockHtml.indexOf('we_edition_info');
  if (tableIdx >= 0) {
    const table = blockHtml.slice(tableIdx);
    for (const m of table.matchAll(/<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/g)) {
      const label = stripHtml(m[1]).toLowerCase();
      const cell = m[2].replace(/<!--[\s\S]*?-->/g, '');
      const divIdx = cell.indexOf('<div');
      const value = stripHtml(divIdx > 0 ? cell.slice(0, divIdx) : cell).replace(/\s*-\s*Contact$/i, '');
      if (!value) continue;
      if (label.startsWith('editor')) editor = value;
      else if (label.startsWith('arranger')) arranger = value;
      else if (label.startsWith('pub')) publisher = value;
    }
  }
  const yearMatches = publisher ? publisher.match(/\b(1[4-9]\d\d|20\d\d)\b/g) : null;
  const thumb = /<div class="we_thumb">[\s\S]*?<img[^>]*src="([^"]+)"/.exec(blockHtml);
  return {
    editor,
    arranger,
    publisher,
    publishedYear: yearMatches ? yearMatches[0] : null,
    thumbUrl: thumb ? absolutizeImslpUrl(decodeEntities(thumb[1])) : null,
  };
}

/** Parses every PDF in a rendered work page, tagged with section headings and edition info. */
export function extractImslpPdfsFromHtml(
  html: string,
  ratings: Map<string, [number, number]> = new Map(),
): ImslpFileItem[] {
  const results: ImslpFileItem[] = [];
  const seen = new Set<string>();

  // Walk headings and edition blocks in document order.
  const tokenRe = /<h([345])[^>]*>([\s\S]*?)<\/h\1>|<div class="we">/g;
  const tokens: Array<{ kind: 'h3' | 'h4' | 'h5' | 'we'; text: string; index: number; end: number }> =
    [];
  for (const m of html.matchAll(tokenRe)) {
    const index = m.index ?? 0;
    if (m[1]) {
      tokens.push({
        kind: `h${m[1]}` as 'h3' | 'h4' | 'h5',
        text: stripHtml(m[2]).replace(/\[edit\]$/i, '').trim(),
        index,
        end: index + m[0].length,
      });
    } else {
      tokens.push({ kind: 'we', text: '', index, end: index + m[0].length });
    }
  }

  let section: string | null = null;
  let group: string | null = null;
  let arrangement: string | null = null;
  let editionIndex = 0;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === 'h3') {
      section = t.text;
      group = null;
      arrangement = null;
      continue;
    }
    if (t.kind === 'h4') {
      group = t.text;
      arrangement = null;
      continue;
    }
    if (t.kind === 'h5') {
      arrangement = t.text;
      continue;
    }

    const blockEnd = i + 1 < tokens.length ? tokens[i + 1].index : html.length;
    const blockHtml = html.slice(t.end, blockEnd);
    const fileChunks = blockHtml.split('id="IMSLP').slice(1);
    if (fileChunks.length === 0) continue;

    const edition = parseEditionInfo(blockHtml);
    const isArrangement = /arrangement|transcription/i.test(section ?? '') || Boolean(arrangement);
    let added = false;

    for (const fc of fileChunks) {
      const quoteIdx = fc.indexOf('"');
      if (quoteIdx <= 0) continue;
      const imslpId = fc.slice(0, quoteIdx).trim();
      if (!/^\d+$/.test(imslpId)) continue;
      const file = parseFileChunk(fc, imslpId);
      if (!file) continue;
      const r = ratings.get(String(parseInt(imslpId, 10)));
      if (r && r[1] > 0) {
        file.rating = r[0];
        file.ratingCount = r[1];
      }
      const key = file.fileName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      added = true;
      results.push({
        ...file,
        editionIndex,
        thumbUrl: edition.thumbUrl,
        section,
        group,
        arrangement,
        isArrangement,
        editor: edition.editor,
        arranger: edition.arranger,
        publisher: edition.publisher,
        publishedYear: edition.publishedYear,
      });
    }
    if (added) editionIndex++;
  }

  return results;
}

export function extractImslpPdfsFromWikitext(wikitext: string): Array<[string, string]> {
  const results: Array<[string, string]> = [];
  const seen = new Set<string>();
  const blocks = wikitext.split('{{#fte:imslpfile').slice(1);

  for (const block of blocks) {
    const names = new Map<string, string>();
    const descs = new Map<string, string>();
    for (const line of block.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '}}') break;
      const stripped = trimmed.replace(/^\|+/, '').trim();
      const eq = stripped.indexOf('=');
      if (eq < 0) continue;
      const key = stripped.slice(0, eq).trim().toLowerCase();
      const val = stripped.slice(eq + 1).trim();
      if (key.startsWith('file name') && val.toLowerCase().endsWith('.pdf')) {
        names.set(key.slice('file name'.length).trim(), val.replace(/ /g, '_'));
      } else if (key.startsWith('file description') && val) {
        descs.set(key.slice('file description'.length).trim(), val);
      }
    }
    for (const [slot, fname] of names) {
      const k = fname.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        results.push([fname, descs.get(slot) ?? fname.replace(/_/g, ' ')]);
      }
    }
  }
  return results;
}

export function computeWorkStats(pageTitle: string, files: ImslpFileItem[]): ImslpWorkStats {
  let totalDownloads = 0;
  let topDownloads = 0;
  let ratingSum = 0;
  let ratingCount = 0;
  const editions = new Set<number>();
  for (const f of files) {
    totalDownloads += f.downloads;
    topDownloads = Math.max(topDownloads, f.downloads);
    if (f.rating !== null && f.ratingCount > 0) {
      ratingSum += f.rating * f.ratingCount;
      ratingCount += f.ratingCount;
    }
    editions.add(f.editionIndex);
  }
  return {
    pageTitle,
    totalDownloads,
    topDownloads,
    rating: ratingCount > 0 ? Math.round((ratingSum / ratingCount) * 10) / 10 : null,
    ratingCount,
    editionCount: editions.size,
  };
}

interface ParseResponse {
  parse?: { title?: string; text?: { '*'?: string }; wikitext?: { '*'?: string } };
  error?: { info?: string };
}

/** IMSLP injects per-file ratings as `IMSLPRatings={"470":[5.5,"4"],…}` (score out of 10). */
export function extractImslpRatings(pageHtml: string): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  const m = /IMSLPRatings=(\{[^}]*\})/.exec(pageHtml);
  if (!m) return out;
  try {
    const raw = JSON.parse(m[1]) as Record<string, [number | string, number | string]>;
    for (const [id, [score, count]] of Object.entries(raw)) {
      const n = Number(count);
      const sc = Number(score);
      if (n > 0 && Number.isFinite(sc)) out.set(id, [Math.round((sc / 2) * 10) / 10, n]);
    }
  } catch {
    // Ratings are best-effort
  }
  return out;
}

/**
 * Rendered work page plus ratings. The public wiki page carries both the edition
 * HTML and the ratings blob in one request; the API parse is the fallback.
 */
async function fetchWorkPage(
  title: string,
): Promise<{ title: string; html: string; ratings: Map<string, [number, number]> }> {
  try {
    const resp = await fetch(workUrl(title), {
      headers: { 'User-Agent': USER_AGENT },
      cf: { cacheTtl: 12 * 3600, cacheEverything: true },
    });
    if (resp.ok) {
      const page = await resp.text();
      if (page.includes('class="we"') || page.includes('IMSLPRatings=')) {
        const canonical = /"wgPageName":"((?:[^"\\]|\\.)*)"/.exec(page);
        let resolved = title;
        if (canonical) {
          try {
            resolved = (JSON.parse(`"${canonical[1]}"`) as string).replace(/_/g, ' ');
          } catch {
            // keep requested title
          }
        }
        return { title: resolved, html: page, ratings: extractImslpRatings(page) };
      }
    }
  } catch {
    // Fall back to the API below
  }
  const body = await parseWorkPage(title, false);
  if (body.error) throw new Error(body.error.info ?? 'IMSLP work not found');
  return { title: body.parse?.title ?? title, html: body.parse?.text?.['*'] ?? '', ratings: new Map() };
}

async function fetchWikitext(title: string): Promise<string> {
  const params: Record<string, string> = {
    action: 'query',
    titles: title,
    prop: 'revisions',
    rvprop: 'content',
    redirects: '1',
  };
  let body = await imslpApi<RevisionsResponse>(params);
  if (body.error) {
    delete params.redirects;
    body = await imslpApi<RevisionsResponse>(params);
  }
  for (const page of Object.values(body.query?.pages ?? {})) {
    const text = page.revisions?.[0]?.['*'];
    if (text) return text;
  }
  return '';
}

async function parseWorkPage(title: string, withWikitext: boolean): Promise<ParseResponse> {
  return imslpApi<ParseResponse>(
    {
      action: 'parse',
      page: title,
      prop: withWikitext ? 'text|wikitext' : 'text',
      redirects: '1',
    },
    12 * 3600,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// /api/imslp/stats
// ─────────────────────────────────────────────────────────────────────────────

// Download counts change slowly and each one costs a whole work page from IMSLP, so they're
// kept in the database for everyone: a work anyone has looked at ranks at once for the next
// person, for a week.

const STATS_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
const STATS_BATCH_MAX = 90;

let statsTable: Promise<unknown> | null = null;
function ensureStatsTable(db: D1Database): Promise<unknown> {
  statsTable ??= db
    .prepare(
      'CREATE TABLE IF NOT EXISTS imslp_stats (title TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL)',
    )
    .run()
    .catch((err) => {
      statsTable = null;
      throw err;
    });
  return statsTable;
}

async function storedStats(db: D1Database, titles: string[]): Promise<Map<string, ImslpWorkStats>> {
  const out = new Map<string, ImslpWorkStats>();
  if (titles.length === 0) return out;
  await ensureStatsTable(db);
  const rows = await db
    .prepare(
      `SELECT title, json FROM imslp_stats WHERE title IN (${titles.map(() => '?').join(',')}) AND at > ?`,
    )
    .bind(...titles, Date.now() - STATS_FRESH_MS)
    .all<{ title: string; json: string }>();
  for (const r of rows.results ?? []) {
    try {
      out.set(r.title, JSON.parse(r.json) as ImslpWorkStats);
    } catch {
      // A broken row is fetched again.
    }
  }
  return out;
}

export async function handleImslpStats(
  titleParam: string,
  db?: D1Database,
  ctx?: { waitUntil(p: Promise<unknown>): void },
): Promise<Response> {
  const title = titleParam.replace(/_/g, ' ').trim();
  if (!title) return Response.json({ error: 'Missing work title' }, { status: 400 });
  const headers = { 'Cache-Control': 'public, max-age=21600' };
  if (db) {
    const known = await storedStats(db, [title]).catch(() => null);
    const hit = known?.get(title);
    if (hit) return Response.json(hit, { headers });
  }
  try {
    const page = await fetchWorkPage(title);
    const stats = computeWorkStats(title, extractImslpPdfsFromHtml(page.html, page.ratings));
    if (db) {
      const save = ensureStatsTable(db)
        .then(() =>
          db
            .prepare('INSERT OR REPLACE INTO imslp_stats (title, json, at) VALUES (?, ?, ?)')
            .bind(title, JSON.stringify(stats), Date.now())
            .run(),
        )
        .catch(() => undefined);
      if (ctx) ctx.waitUntil(save);
      else await save;
    }
    return Response.json(stats, { headers });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : 'IMSLP stats lookup failed' },
      { status: 502 },
    );
  }
}

/**
 * POST /api/imslp/stats/known {titles}: the download counts already known, in one quick
 * database read. Works not listed still need /api/imslp/stats.
 */
export async function handleImslpKnownStats(req: Request, db: D1Database): Promise<Response> {
  const body = (await req.json().catch(() => ({}))) as { titles?: unknown };
  const titles = Array.isArray(body.titles)
    ? [...new Set(body.titles.filter((t): t is string => typeof t === 'string' && t.length > 0 && t.length < 400))]
        .slice(0, STATS_BATCH_MAX)
    : [];
  try {
    const known = await storedStats(db, titles);
    return Response.json({ stats: Object.fromEntries(known) });
  } catch {
    return Response.json({ stats: {} });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// /api/imslp/work
// ─────────────────────────────────────────────────────────────────────────────

export async function handleImslpWorkFiles(titleParam: string): Promise<Response> {
  const title = titleParam.replace(/_/g, ' ').trim();
  if (!title) {
    return Response.json({ error: 'Missing work title' }, { status: 400 });
  }

  try {
    let page: Awaited<ReturnType<typeof fetchWorkPage>>;
    try {
      page = await fetchWorkPage(title);
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : 'IMSLP work not found' },
        { status: 404 },
      );
    }
    const resolvedTitle = page.title;
    const wikitext = await fetchWikitext(resolvedTitle).catch(() => '');
    let files = extractImslpPdfsFromHtml(page.html, page.ratings);

    if (files.length === 0) {
      files = extractImslpPdfsFromWikitext(wikitext).map(([fileName, displayName], i) => ({
        imslpId: null,
        fileName,
        displayName,
        sizeLabel: null,
        pagesLabel: null,
        pageCount: null,
        downloads: 0,
        rating: null,
        ratingCount: 0,
        directUrl: `https://imslp.org/wiki/File:${encodeURIComponent(fileName)}`,
        editionIndex: i,
        thumbUrl: null,
        previewUrl: null,
        section: null,
        group: null,
        arrangement: null,
        isArrangement: false,
        editor: null,
        arranger: null,
        publisher: null,
        publishedYear: null,
      }));
      const thumbs = await fetchThumbnails(files.map((f) => f.fileName));
      for (const f of files) f.thumbUrl = thumbs.get(f.fileName) ?? null;
    }

    const stats = computeWorkStats(resolvedTitle, files);
    files.sort(
      (a, b) => editionQualityScore(b) - editionQualityScore(a) || b.downloads - a.downloads,
    );
    files = files.slice(0, 200);

    const info = parseWorkWikitext(wikitext);
    const mainThumb =
      files.find((f) => !f.isArrangement && f.thumbUrl)?.thumbUrl ?? files[0]?.thumbUrl ?? null;
    const work: ImslpWorkSummary = {
      ...toSummary(resolvedTitle, info, new Map()),
      thumbUrl: mainThumb,
    };

    return Response.json(
      { work, stats, files },
      { headers: { 'Cache-Control': 'public, max-age=3600' } },
    );
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : 'IMSLP work lookup failed' },
      { status: 502 },
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// /api/imslp/download (best effort; IMSLP usually requires human verification)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Page images (first-page thumbnails on cdn.imslp.org and "PV-" sample pages on
 * imslp.org/images) are public, but IMSLP sends no CORS headers, so the app can't read
 * their bytes to lay them out in its reader. Only those two image paths are relayed.
 */
export async function handleImslpImage(urlParam: string): Promise<Response> {
  let target: URL;
  try {
    target = new URL(urlParam);
  } catch {
    return Response.json({ error: 'Invalid image URL' }, { status: 400 });
  }
  const allowedHost = target.hostname === 'cdn.imslp.org' || target.hostname === 'imslp.org';
  if (
    target.protocol !== 'https:' ||
    !allowedHost ||
    !target.pathname.startsWith('/images/') ||
    !/\.(png|jpe?g|gif|webp)$/i.test(target.pathname)
  ) {
    return Response.json({ error: 'Only IMSLP page images can be fetched' }, { status: 400 });
  }
  const resp = await fetch(target.toString(), {
    headers: { 'User-Agent': USER_AGENT },
    cf: { cacheTtl: 7 * 86400, cacheEverything: true },
  });
  const type = resp.headers.get('content-type') ?? '';
  if (!resp.ok || !type.startsWith('image/')) {
    return Response.json({ error: 'IMSLP image unavailable' }, { status: 502 });
  }
  return new Response(resp.body, {
    headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800' },
  });
}

/**
 * The work page a downloaded IMSLP file belongs to. IMSLP names files
 * "IMSLP<file no.>-PMLP<page id>-<name>.pdf", and the PMLP number is the work page's id.
 */
export async function handleImslpFileWork(nameParam: string): Promise<Response> {
  const m = /^IMSLP\d+-PMLP(\d+)-/i.exec(nameParam.trim());
  if (!m) {
    return Response.json({ error: 'No IMSLP work number in this file name' }, { status: 400 });
  }
  try {
    const json = await imslpApi<{
      query?: { pages?: Record<string, { ns?: number; title?: string; missing?: string }> };
    }>({ action: 'query', pageids: m[1] });
    const page = Object.values(json.query?.pages ?? {}).find(
      // Work pages are "Title (Composer, Name)"; anything else (the main page…) isn't a work.
      (p) => p.ns === 0 && p.missing === undefined && /\S\s*\([^()]+\)$/.test(p.title ?? ''),
    );
    if (!page?.title) {
      return Response.json({ error: 'IMSLP work not found' }, { status: 404 });
    }
    return Response.json({ pageTitle: page.title });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : 'IMSLP lookup failed' },
      { status: 502 },
    );
  }
}

export async function handleImslpDownload(fileParam: string): Promise<Response> {
  const file = fileParam.trim();
  if (!file) {
    return Response.json({ error: 'Missing file parameter' }, { status: 400 });
  }

  const candidateUrls: string[] = [];
  try {
    const json = await imslpApi<{
      query?: { pages?: Record<string, { imageinfo?: Array<{ url?: string }> }> };
    }>({ action: 'query', titles: `File:${file}`, prop: 'imageinfo', iiprop: 'url' });
    for (const page of Object.values(json.query?.pages ?? {})) {
      const u = page.imageinfo?.[0]?.url;
      if (u) candidateUrls.push(absolutizeImslpUrl(u));
    }
  } catch {
    // Fall through to handler URL
  }
  candidateUrls.push(
    `https://imslp.org/wiki/Special:IMSLPImageHandler/${encodeURIComponent(file)}`,
  );

  for (const url of candidateUrls) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Cookie: 'imslpdisclaimeraccepted=yes' },
        redirect: 'follow',
      });
      if (r.ok) {
        const buf = new Uint8Array(await r.arrayBuffer());
        if (
          buf.byteLength > 8 &&
          buf[0] === 0x25 &&
          buf[1] === 0x50 &&
          buf[2] === 0x44 &&
          buf[3] === 0x46
        ) {
          return new Response(buf, {
            status: 200,
            headers: { 'Content-Type': 'application/pdf' },
          });
        }
      }
    } catch {
      // Try next URL
    }
  }

  return Response.json(
    {
      error:
        'IMSLP requires a quick human check before downloading. Open the edition on IMSLP, then drop the PDF into Folio.',
    },
    { status: 502 },
  );
}

export interface ImslpSearchItem {
  pageTitle: string;
  workTitle: string;
  composer: string;
  snippet: string;
  pageUrl: string;
}

export interface ImslpFileItem {
  imslpId: string | null;
  fileName: string;
  displayName: string;
  sizeLabel: string | null;
  pagesLabel: string | null;
  downloads: number;
  rating: number | null;
  ratingCount: number;
  directUrl: string;
}

const USER_AGENT = 'FolioSheetMusic/1.0 (+https://jjoseph357.github.io/Folio/)';

function parseImslpTitle(pageTitle: string): [string, string] {
  const openIdx = pageTitle.lastIndexOf('(');
  if (openIdx > 0 && pageTitle.endsWith(')')) {
    const work = pageTitle.slice(0, openIdx).trim();
    const rawComposer = pageTitle.slice(openIdx + 1, -1).trim();
    const commaIdx = rawComposer.indexOf(',');
    const composer =
      commaIdx >= 0
        ? `${rawComposer.slice(commaIdx + 1).trim()} ${rawComposer.slice(0, commaIdx).trim()}`
        : rawComposer;
    return [work, composer];
  }
  return [pageTitle.trim(), ''];
}

function stripHtmlTags(input: string): string {
  return input
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#039;/g, "'")
    .replace(/&#160;/g, ' ');
}

function extractBetween(haystack: string, startPat: string, endPat: string): string | null {
  const s = haystack.indexOf(startPat);
  if (s < 0) return null;
  const from = s + startPat.length;
  const e = haystack.indexOf(endPat, from);
  if (e < 0) return null;
  return haystack.slice(from, e);
}

function buildSearchCandidates(raw: string): string[] {
  const candidates: string[] = [raw];
  const compactOp = raw
    .replace(/Op\. /gi, 'Op.')
    .replace(/No\. /gi, 'No.');
  if (compactOp !== raw) candidates.push(compactOp);

  const words = raw
    .split(/[^a-zA-Z0-9]+/)
    .filter((w) => w.length >= 3 && w.toLowerCase() !== 'op' && w.toLowerCase() !== 'no');

  if (words.length >= 2) {
    const joined = words.join(' ');
    if (!candidates.includes(joined)) candidates.push(joined);
    const wildcard = words.map((w) => `${w}*`).join(' ');
    if (!candidates.includes(wildcard)) candidates.push(wildcard);
  }
  if (words.length > 0) {
    const longest = words.reduce((a, b) => (b.length > a.length ? b : a), words[0]);
    if (!candidates.includes(longest)) candidates.push(longest);
  }
  return candidates;
}

async function queryImslpSearch(term: string): Promise<ImslpSearchItem[]> {
  const url = `https://imslp.org/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    term,
  )}&srnamespace=0&srlimit=18&format=json`;
  const resp = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!resp.ok) throw new Error(`IMSLP search HTTP ${resp.status}`);
  const body = (await resp.json()) as {
    query?: { search?: Array<{ title?: string; snippet?: string }> };
  };
  const arr = body.query?.search ?? [];
  const out: ImslpSearchItem[] = [];
  for (const entry of arr) {
    if (!entry.title) continue;
    const [workTitle, composer] = parseImslpTitle(entry.title);
    out.push({
      pageTitle: entry.title,
      workTitle,
      composer,
      snippet: stripHtmlTags(entry.snippet ?? ''),
      pageUrl: `https://imslp.org/wiki/${encodeURIComponent(entry.title.replace(/ /g, '_'))}`,
    });
  }
  return out;
}

async function queryImslpOpensearch(term: string): Promise<ImslpSearchItem[]> {
  try {
    const url = `https://imslp.org/api.php?action=opensearch&search=${encodeURIComponent(
      term,
    )}&limit=12&format=json`;
    const resp = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    if (!resp.ok) return [];
    const body = (await resp.json()) as unknown[];
    const titles = Array.isArray(body[1]) ? (body[1] as string[]) : [];
    return titles.map((pageTitle) => {
      const [workTitle, composer] = parseImslpTitle(pageTitle);
      return {
        pageTitle,
        workTitle,
        composer,
        snippet: '',
        pageUrl: `https://imslp.org/wiki/${encodeURIComponent(pageTitle.replace(/ /g, '_'))}`,
      };
    });
  } catch {
    return [];
  }
}

export async function handleImslpSearch(query: string): Promise<Response> {
  const q = query.trim();
  if (!q) {
    return Response.json({ results: [] });
  }

  let lastErr: string | null = null;
  for (const candidate of buildSearchCandidates(q)) {
    try {
      const items = await queryImslpSearch(candidate);
      if (items.length > 0) {
        return Response.json({ results: items });
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  const open = await queryImslpOpensearch(q);
  if (open.length > 0) {
    return Response.json({ results: open });
  }

  if (lastErr) {
    return Response.json({ error: lastErr }, { status: 502 });
  }
  return Response.json({ results: [] });
}

function editionQualityScore(item: ImslpFileItem): number {
  const pop = Math.log10(item.downloads + 1);
  if (item.rating !== null && item.ratingCount > 0) {
    const v = item.ratingCount;
    const smoothed = (v * item.rating + 5.0 * 3.8) / (v + 5.0);
    return smoothed * 2.0 + pop;
  }
  return pop;
}

function extractImslpPdfsFromHtml(html: string): ImslpFileItem[] {
  const results: ImslpFileItem[] = [];
  const seen = new Set<string>();
  const chunks = html.split('id="IMSLP').slice(1);

  for (const chunk of chunks) {
    const quoteIdx = chunk.indexOf('"');
    if (quoteIdx <= 0) continue;
    const imslpId = chunk.slice(0, quoteIdx).trim();
    if (!/^\d+$/.test(imslpId)) continue;

    const infoIdx = chunk.indexOf('<div class="we_file_info');
    const block = chunk.slice(0, infoIdx >= 0 ? infoIdx : Math.min(chunk.length, 3200));

    const rawFile = extractBetween(block, 'href="/wiki/File:', '"');
    if (!rawFile || !rawFile.toLowerCase().endsWith('.pdf')) continue;

    let fileName = rawFile;
    try {
      fileName = decodeURIComponent(rawFile);
    } catch {
      // Keep raw filename
    }
    const key = fileName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const rawLabel = extractBetween(
      block,
      '<span class="we_file_dlarrow">&#160;</span></span>',
      '</span></a>',
    );
    const displayName =
      (rawLabel ? stripHtmlTags(rawLabel).trim() : '') || fileName.replace(/_/g, ' ');

    let sizeLabel: string | null = null;
    let pagesLabel: string | null = null;
    const afterId = extractBetween(block, `#${imslpId}</a> - `, '<span');
    if (afterId) {
      for (const part of stripHtmlTags(afterId).trim().split(',')) {
        const p = part.trim();
        if (p.endsWith('MB') || p.endsWith('KB') || p.endsWith('GB')) {
          sizeLabel = p;
        } else if (p.includes('pp.') || p.endsWith(' p.')) {
          pagesLabel = p;
        }
      }
    }

    const dlRaw = extractBetween(block, 'Total number of downloads: ', '"');
    const downloads = dlRaw ? parseInt(dlRaw.replace(/,/g, '').trim(), 10) || 0 : 0;

    const rcRaw = extractBetween(block, `id='num-of-ratings-${imslpId}'>`, '</span>');
    const ratingCount = rcRaw ? parseInt(rcRaw.trim(), 10) || 0 : 0;

    let rating: number | null = null;
    if (ratingCount > 0) {
      const rSpan = extractBetween(block, `id='current-rating-${imslpId}'`, '</span>');
      if (rSpan) {
        const gt = rSpan.indexOf('>');
        const txt = gt >= 0 ? rSpan.slice(gt + 1) : rSpan;
        const num = parseFloat(txt.split('/')[0].trim());
        if (!Number.isNaN(num)) {
          rating = Math.round((num / 2) * 10) / 10;
        }
      }
    }

    results.push({
      imslpId,
      fileName,
      displayName,
      sizeLabel,
      pagesLabel,
      downloads,
      rating,
      ratingCount,
      directUrl: `https://imslp.org/wiki/Special:ImagefromIndex/${imslpId}`,
    });
  }

  return results;
}

function extractImslpPdfsFromWikitext(wikitext: string): Array<[string, string]> {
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

export async function handleImslpWorkFiles(titleParam: string): Promise<Response> {
  const title = titleParam.trim();
  if (!title) {
    return Response.json({ error: 'Missing work title' }, { status: 400 });
  }

  try {
    const parseUrl = `https://imslp.org/api.php?action=parse&page=${encodeURIComponent(
      title,
    )}&prop=text|wikitext&format=json`;
    const resp = await fetch(parseUrl, { headers: { 'User-Agent': USER_AGENT } });
    if (!resp.ok) {
      return Response.json({ error: `IMSLP work fetch failed (${resp.status})` }, { status: 502 });
    }
    const body = (await resp.json()) as {
      parse?: { text?: { '*'?: string }; wikitext?: { '*'?: string } };
    };
    const html = body.parse?.text?.['*'] ?? '';
    let out = extractImslpPdfsFromHtml(html);

    if (out.length === 0) {
      const wikitext = body.parse?.wikitext?.['*'] ?? '';
      for (const [fileName, displayName] of extractImslpPdfsFromWikitext(wikitext)) {
        out.push({
          imslpId: null,
          fileName,
          displayName,
          sizeLabel: null,
          pagesLabel: null,
          downloads: 0,
          rating: null,
          ratingCount: 0,
          directUrl: `https://imslp.org/wiki/Special:IMSLPImageHandler/${encodeURIComponent(
            fileName,
          )}`,
        });
      }
    }

    out.sort(
      (a, b) =>
        editionQualityScore(b) - editionQualityScore(a) || b.downloads - a.downloads,
    );
    out = out.slice(0, 35);

    return Response.json({ files: out });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : 'IMSLP work lookup failed' },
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
    const infoUrl = `https://imslp.org/api.php?action=query&titles=File:${encodeURIComponent(
      file,
    )}&prop=imageinfo&iiprop=url&format=json`;
    const infoResp = await fetch(infoUrl, { headers: { 'User-Agent': USER_AGENT } });
    if (infoResp.ok) {
      const json = (await infoResp.json()) as {
        query?: { pages?: Record<string, { imageinfo?: Array<{ url?: string }> }> };
      };
      const pages = json.query?.pages ?? {};
      for (const page of Object.values(pages)) {
        const u = page.imageinfo?.[0]?.url;
        if (u) candidateUrls.push(u);
      }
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
        headers: {
          'User-Agent': USER_AGENT,
          Cookie: 'imslpdisclaimeraccepted=yes',
        },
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
        'Could not directly fetch PDF from IMSLP (file may require manual browser download on imslp.org).',
    },
    { status: 502 },
  );
}

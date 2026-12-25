// The IMSLP window: searching, choosing an edition and importing the PDF someone downloaded.
// IMSLP and Folio's server are never asked: the answers are made up here.
import { expect, test, type Page } from './base';
import { blockOutside, importScores, makeScorePdf, savedScores } from './fixtures';

const work = (title: string, composer: string, more: object = {}) => ({
  pageTitle: `${title} (${composer})`,
  workTitle: title,
  composer,
  pageUrl: 'https://imslp.org/wiki/Example',
  alternativeTitle: null,
  opus: 'Op.9',
  key: 'E-flat major',
  year: '1832',
  period: 'Romantic',
  instrumentation: 'piano',
  movements: null,
  scoreCount: 2,
  arrangementCount: 1,
  thumbUrl: null,
  ...more,
});
const file = (n: number, more: object = {}) => ({
  imslpId: `0000${n}`,
  fileName: `PMLP0231${n}-Score.pdf`,
  displayName: `Complete Score ${n}`,
  sizeLabel: '1.2MB',
  pagesLabel: '4 pp.',
  pageCount: 4,
  downloads: 1000 * n,
  rating: 4,
  ratingCount: 10,
  directUrl: 'https://imslp.org/wiki/Special:Example',
  editionIndex: n,
  thumbUrl: null,
  previewUrl: null,
  section: 'Scores',
  group: null,
  arrangement: null,
  isArrangement: false,
  editor: null,
  arranger: null,
  publisher: `Publisher ${n}`,
  publishedYear: '1880',
  ...more,
});
const stats = (pageTitle: string) => ({
  pageTitle,
  totalDownloads: 5000,
  topDownloads: 2000,
  rating: 4.5,
  ratingCount: 20,
  editionCount: 3,
});

async function open(page: Page, search: (q: URLSearchParams) => { status?: number; json: unknown }) {
  await blockOutside(page);
  await page.route('**/api/imslp/**', (route) => {
    const url = new URL(route.request().url());
    const answer = (json: unknown, status = 200) =>
      route.fulfill({ status, json, headers: { 'Access-Control-Allow-Origin': '*' } });
    if (url.pathname.endsWith('/search')) {
      const { json, status } = search(url.searchParams);
      return answer(json, status);
    }
    if (url.pathname.endsWith('/stats/known')) return answer({ stats: {} });
    if (url.pathname.endsWith('/stats')) return answer(stats(url.searchParams.get('title')!));
    if (url.pathname.endsWith('/work')) {
      const title = url.searchParams.get('title')!;
      return answer({
        work: work('Nocturnes, Op.9', 'Frédéric Chopin', { pageTitle: title }),
        stats: stats(title),
        files: [file(1), file(2), file(3, { isArrangement: true, arrangement: 'For guitar', section: 'Arrangements' })],
      });
    }
    return answer({ error: 'Not in this test' }, 404);
  });
  await importScores(page, { Waltz: 1 });
  await page.getByRole('button', { name: 'IMSLP Catalog' }).click();
  return page.getByRole('dialog', { name: 'IMSLP Public Domain Library' });
}

test('from a search to a score in the library, with its composer', async ({ page }) => {
  const window = await open(page, () => ({
    json: { results: [work('Nocturnes, Op.9', 'Frédéric Chopin'), work('Waltzes', 'Johannes Brahms')], next: null },
  }));
  await window.getByRole('searchbox').fill('chopin nocturne');
  await page.keyboard.press('Enter');
  await window.getByRole('button', { name: /Nocturnes, Op\.9/ }).last().click();
  await expect(window.getByRole('button', { name: 'Scores (2)' })).toBeVisible();
  await window.getByRole('button', { name: 'Arrangements (1)' }).click();
  await expect(window).toContainText('For guitar');
  await window.getByRole('button', { name: 'Scores (2)' }).click();
  await window.getByRole('button', { name: /Publisher 2/ }).click();
  await expect(window.getByRole('link', { name: 'Open full score on IMSLP' })).toBeVisible();

  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    window.getByRole('button', { name: 'Import downloaded PDF' }).click(),
  ]);
  await chooser.setFiles({ name: 'IMSLP00002-PMLP02312-Score.pdf', mimeType: 'application/pdf', buffer: makeScorePdf(4) });
  await expect(window.getByLabel('Title')).toHaveValue(/Nocturnes/);
  await window.getByRole('button', { name: 'Import to Library' }).click();
  await expect
    .poll(async () => (await savedScores(page)).map((s) => [s.title, s.composer, s.pageCount]))
    .toContainEqual([expect.stringContaining('Nocturnes'), 'Frédéric Chopin', 4]);
});

test('filters and "search by" are part of the question asked', async ({ page }) => {
  const asked: string[] = [];
  const window = await open(page, (q) => {
    asked.push(['q', 'by', 'instrument', 'period'].map((k) => q.get(k) ?? '').join('|'));
    return { json: { results: [work('Sonata', 'Someone')], next: null } };
  });
  await window.getByRole('searchbox').fill('sonata');
  await page.keyboard.press('Enter');
  await expect.poll(() => asked).toContain('sonata|any||');
  await window.getByRole('combobox', { name: 'Instrument' }).selectOption({ label: 'Violin' });
  await expect.poll(() => asked.at(-1)?.toLowerCase()).toBe('sonata|any|violin|');
  await window.getByRole('radio', { name: 'Title' }).click();
  await expect.poll(() => asked.at(-1)?.toLowerCase()).toBe('sonata|title|violin|');
});

test('no results and a server that fails are both said in words', async ({ page }) => {
  const window = await open(page, (q) =>
    q.get('q') === 'broken' ? { status: 502, json: { error: 'IMSLP is not answering' } } : { json: { results: [], next: null } },
  );
  const search = window.getByRole('searchbox');
  await search.fill('zzzzz');
  await page.keyboard.press('Enter');
  await expect(window).toContainText(/no (works|results|match)|nothing/i);
  await search.fill('broken');
  await page.keyboard.press('Enter');
  await expect(window).toContainText('IMSLP is not answering');
});

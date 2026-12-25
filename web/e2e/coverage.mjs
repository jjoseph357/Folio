// Which of the app's code do the browser tests run? Builds the app with source maps, runs the
// tests (all, or the ones named), and lists each source file with the share of its lines that ran.
//
//   npm run test:coverage
//   npm run test:coverage -- library.spec.ts
//   LINES=src/components/LayoutModal.tsx npm run test:coverage     also lists the lines that did not run
//
// Code that runs in workers (drawing and reading PDFs) can't be seen this way, so those files are
// left out, and so are the speed tests: this build is a slow one. The unit tests aren't counted either: a low number here is a question, not a verdict.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eachMapping, TraceMap } from '@jridgewell/trace-mapping';

const found = mkdtempSync(join(tmpdir(), 'folio-coverage-'));
const dist = join(found, 'dist');
const env = { ...process.env, COVERAGE: join(found, 'runs'), COVERAGE_DIST: dist };
const run = (command) => spawnSync(command, { stdio: 'inherit', shell: true, env }).status ?? 1;

let failed = run(`npx vite build --sourcemap --minify false --outDir "${dist}" --logLevel error`);
if (!failed) failed = run(`npx playwright test --project app --no-deps ${process.argv.slice(2).join(' ')}`);

/** For each source file: line number → whether anything on it ran. */
const lines = new Map();
const maps = new Map();
for (const name of existsSync(env.COVERAGE) ? readdirSync(env.COVERAGE) : []) {
  for (const { file, functions } of JSON.parse(readFileSync(join(env.COVERAGE, name), 'utf8'))) {
    const js = join(dist, 'assets', file);
    if (!existsSync(`${js}.map`)) continue;
    if (!maps.has(file)) {
      const code = readFileSync(js, 'utf8');
      const starts = [0];
      for (let i = code.indexOf('\n'); i >= 0; i = code.indexOf('\n', i + 1)) starts.push(i + 1);
      const points = [];
      eachMapping(new TraceMap(readFileSync(`${js}.map`, 'utf8')), (m) => {
        const source = m.source?.replace(/^(\.\.\/)*/, '').replace(/^.*?(?=src\/)/, '');
        if (source?.startsWith('src/') && !m.source.includes('node_modules')) {
          points.push({ at: starts[m.generatedLine - 1] + m.generatedColumn, source, line: m.originalLine });
        }
      });
      maps.set(file, { points, ran: new Uint8Array(code.length), length: code.length });
    }
    const known = maps.get(file);
    // Ranges come from the outside in, so an inner one has the last word.
    const now = new Uint8Array(known.length);
    for (const fn of functions) for (const r of fn.ranges) now.fill(r.count > 0 ? 1 : 0, r.startOffset, r.endOffset);
    for (let i = 0; i < now.length; i++) known.ran[i] |= now[i];
  }
}
for (const { points, ran } of maps.values()) {
  for (const { at, source, line } of points) {
    if (!lines.has(source)) lines.set(source, new Map());
    const file = lines.get(source);
    file.set(line, file.get(line) || !!ran[at]);
  }
}

const rows = [...lines]
  .filter(([source]) => !/wasm-pkg|\.css$/.test(source))
  .map(([source, file]) => {
    const missed = [...file].filter(([, ran]) => !ran).map(([line]) => line);
    return { source, total: file.size, missed: missed.sort((a, b) => a - b) };
  })
  .sort((a, b) => b.missed.length - a.missed.length);
const sum = rows.reduce((t, r) => ({ total: t.total + r.total, missed: t.missed + r.missed.length }), { total: 0, missed: 0 });
const share = (r, missed) => `${Math.round((1 - missed / r.total) * 100)}%`.padStart(5);
console.log(`\nran   not run  file`);
for (const r of rows) console.log(`${share(r, r.missed.length)}  ${String(r.missed.length).padStart(6)}  ${r.source}`);
console.log(`${share(sum, sum.missed)}  ${String(sum.missed).padStart(6)}  in all`);
for (const wanted of process.env.LINES?.split(',') ?? []) {
  const missed = rows.find((r) => r.source === wanted)?.missed ?? [];
  const spans = [];
  for (const line of missed) {
    const last = spans.at(-1);
    if (last && line - last[1] <= 2) last[1] = line;
    else spans.push([line, line]);
  }
  console.log(`\n${wanted}, not run: ${spans.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(', ')}`);
}
rmSync(found, { recursive: true, force: true });
process.exit(failed);

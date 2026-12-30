import { describe, expect, it, vi } from 'vitest';
import {
  cachedScoreHash,
  forgetScoreHash,
  hashText,
  matchJoiningScores,
  parseManifest,
  pdfFileName,
  planSync,
  scoreHash,
  stableStringify,
  type ScoreFile,
  type SyncManifest,
} from './syncCore';
import { Device, makeScore } from './syncTestKit';
import {
  SyncAuthError,
  SyncConflictError,
  type SyncTransport,
} from './syncEngine';

// ── Fakes ─────────────────────────────────────────────────────────────────────

class MemoryCloud implements SyncTransport {
  manifest: { manifest: SyncManifest; rev: string } | null = null;
  scores = new Map<string, ScoreFile>();
  pdfs = new Map<string, { bytes: Uint8Array; at: number }>();
  revN = 0;
  manifestWrites = 0;
  /** Calls left before writePdf starts failing (for interrupted syncs). */
  pdfWritesLeft = Infinity;
  /** Run before the next manifest write (to simulate another device syncing meanwhile). */
  beforeWrite: (() => void) | null = null;
  expired = false;
  clock = 1_000_000;

  private check() {
    if (this.expired) throw new SyncAuthError('signed out');
  }
  async readManifest() {
    this.check();
    return this.manifest ? structuredClone(this.manifest) : null;
  }
  async writeManifest(m: SyncManifest, prevRev: string | null) {
    this.check();
    const hook = this.beforeWrite;
    this.beforeWrite = null;
    hook?.();
    if ((this.manifest?.rev ?? null) !== prevRev) throw new SyncConflictError();
    this.manifestWrites++;
    this.manifest = { manifest: structuredClone(m), rev: `r${++this.revN}` };
    return this.manifest.rev;
  }
  async readScore(id: string) {
    this.check();
    const f = this.scores.get(id);
    return f ? structuredClone(f) : null;
  }
  async writeScore(id: string, file: ScoreFile) {
    this.check();
    this.scores.set(id, structuredClone(file));
  }
  async deleteScore(id: string) {
    this.check();
    this.scores.delete(id);
  }
  async listPdfs() {
    this.check();
    return new Map([...this.pdfs].map(([k, v]) => [k, { at: v.at, size: v.bytes.length }]));
  }
  async readPdf(hash: string) {
    this.check();
    return this.pdfs.get(pdfFileName(hash))?.bytes.slice() ?? null;
  }
  async writePdf(hash: string, bytes: Uint8Array) {
    this.check();
    if (this.pdfWritesLeft-- <= 0) throw new Error('network down');
    this.pdfs.set(pdfFileName(hash), { bytes: bytes.slice(), at: this.clock });
  }
  async deletePdf(name: string) {
    this.check();
    this.pdfs.delete(name);
  }
}

// ── Pure parts ────────────────────────────────────────────────────────────────

describe('fingerprints', () => {
  it('sorts keys, so equal content gives equal text', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 3, c: undefined }] })).toBe(
      stableStringify({ a: [2, { d: 3 }], b: 1 }),
    );
  });

  it('never changes its text: every device keeps its sync state as these hashes', () => {
    expect(
      stableStringify({ b: undefined, '2': 2, '10': 1, a: [1, undefined, NaN, -0, 'é"'], c: { z: 1, y: [] } }),
    ).toBe('{"10":1,"2":2,"a":[1,null,null,0,"é\\""],"c":{"y":[],"z":1}}');
    const inked = makeScore('g', 'Golden', {
      annotations: {
        strokes: [
          {
            id: 'k',
            page: 1,
            tool: 'pen',
            color: '#000',
            width: 2,
            opacity: 1,
            points: [{ x: 0.5, y: 1.25, pressure: 0.3 }],
          },
        ],
        stickers: [],
        textLabels: [],
      },
    });
    expect(scoreHash(inked)).toBe('1d9df78f1ae26f');
  });

  it('ignores what belongs to one device, and the id', () => {
    const a = makeScore('a', 'Berceuse');
    const b = { ...makeScore('b', 'Berceuse'), lastCursor: 3, lastOpenedAt: 99, updatedAt: 5 };
    expect(scoreHash(a)).toBe(scoreHash(b));
    expect(scoreHash({ ...a, favorite: true })).not.toBe(scoreHash(a));
  });

  it('is 14 hex digits and differs for near-identical text', () => {
    expect(hashText('abc')).toMatch(/^[0-9a-f]{14}$/);
    expect(hashText('abc')).not.toBe(hashText('abd'));
  });

  it('refuses a manifest from a newer Folio', () => {
    expect(() => parseManifest({ v: 99 })).toThrow(/newer version/);
    expect(parseManifest({ v: 1 }).scores).toEqual({});
  });
});

describe('planSync', () => {
  const plan = (
    L: [string, string, number][],
    R: Record<string, { h: string; t: number; del?: true }>,
    B: Record<string, string>,
  ) =>
    Object.fromEntries(
      planSync(new Map(L.map(([id, h, t]) => [id, { h, t }])), R, B).map((p) => [p.id, p.action]),
    );

  it('new on one side moves to the other', () => {
    expect(plan([['a', 'x', 1]], {}, {})).toEqual({ a: 'push' });
    expect(plan([], { a: { h: 'x', t: 1 } }, {})).toEqual({ a: 'pull' });
  });
  it('unchanged means nothing to do; same on both means adopt', () => {
    expect(plan([['a', 'x', 1]], { a: { h: 'x', t: 1 } }, { a: 'x' })).toEqual({});
    expect(plan([['a', 'x', 1]], { a: { h: 'x', t: 1 } }, {})).toEqual({ a: 'adopt' });
  });
  it('the side that changed wins', () => {
    expect(plan([['a', 'y', 1]], { a: { h: 'x', t: 1 } }, { a: 'x' })).toEqual({ a: 'push' });
    expect(plan([['a', 'x', 1]], { a: { h: 'y', t: 1 } }, { a: 'x' })).toEqual({ a: 'pull' });
  });
  it('both changed: merged (scores) or the newer edit wins (playlists)', () => {
    expect(plan([['a', 'y', 5]], { a: { h: 'z', t: 9 } }, { a: 'x' })).toEqual({ a: 'merge' });
    expect(plan([['a', 'y', 9]], { a: { h: 'z', t: 5 } }, {})).toEqual({ a: 'merge' });
    const newer = (L: [string, string, number], R: { h: string; t: number }) =>
      planSync(new Map([[L[0], { h: L[1], t: L[2] }]]), { a: R }, { a: 'x' }, 'newer')[0].action;
    expect(newer(['a', 'y', 5], { h: 'z', t: 9 })).toBe('pull');
    expect(newer(['a', 'y', 9], { h: 'z', t: 5 })).toBe('push');
  });
  it('deletes go across, but an edit beats a delete', () => {
    expect(plan([], { a: { h: 'x', t: 1 } }, { a: 'x' })).toEqual({ a: 'push-delete' });
    expect(plan([['a', 'x', 1]], { a: { h: '', t: 2, del: true } }, { a: 'x' })).toEqual({
      a: 'pull-delete',
    });
    expect(plan([], { a: { h: 'y', t: 2 } }, { a: 'x' })).toEqual({ a: 'pull' });
    expect(plan([['a', 'y', 1]], { a: { h: '', t: 2, del: true } }, { a: 'x' })).toEqual({
      a: 'push',
    });
  });
  it('gone on both sides is forgotten', () => {
    expect(plan([], { a: { h: '', t: 2, del: true } }, { a: 'x' })).toEqual({ a: 'forget' });
    expect(plan([], {}, { a: 'x' })).toEqual({ a: 'forget' });
  });
});

describe('matchJoiningScores', () => {
  it('pairs by PDF and title, each cloud score once', () => {
    const pairs = matchJoiningScores(
      [
        { id: 'l1', title: 'Berceuse', pdfHash: 'p1' },
        { id: 'l2', title: 'berceuse ', pdfHash: 'p1' },
        { id: 'l3', title: 'Other', pdfHash: 'p1' },
      ],
      { c1: { h: 'h', t: 1, pdf: 'p1', n: 'Berceuse' } },
      {},
    );
    expect([...pairs]).toEqual([['l1', 'c1']]);
  });
  it('leaves known scores alone', () => {
    const pairs = matchJoiningScores(
      [{ id: 'l1', title: 'B', pdfHash: 'p1' }],
      { c1: { h: 'h', t: 1, pdf: 'p1', n: 'B' } },
      { l1: 'x' },
    );
    expect(pairs.size).toBe(0);
  });
});

// ── Two devices ───────────────────────────────────────────────────────────────

describe('runSync between two devices', () => {
  const setup = () => {
    const cloud = new MemoryCloud();
    const ipad = new Device();
    const pc = new Device();
    return { cloud, ipad, pc };
  };

  it('sends a library, then a new device receives all of it', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'Berceuse', [1, 2, 3], { tags: ['Chopin'], favorite: true, lastCursor: 2 });
    ipad.add('b', 'Berceuse (copy)', [1, 2, 3]);
    ipad.add('c', 'Trio', [4, 5]);
    ipad.playlists.set('p', { id: 'p', name: 'Recital', color: 'red', createdAt: 1 });
    ipad.edit('c', { playlistIds: ['p'] }, 1001);
    ipad.tags = ['Recital pieces'];

    const sent = await ipad.sync(cloud);
    expect(sent).toMatchObject({ sent: 3, received: 0, failed: 0 });
    expect(cloud.pdfs.size).toBe(2); // the shared PDF once
    expect(cloud.manifest!.manifest.tags).toEqual(['Recital pieces']);

    const got = await pc.sync(cloud);
    expect(got).toMatchObject({ sent: 0, received: 3, failed: 0, changedHere: true });
    expect(pc.titles()).toEqual(['Berceuse', 'Berceuse (copy)', 'Trio']);
    expect(pc.scores.get('a')).toMatchObject({ favorite: true, tags: ['Chopin'], lastCursor: 0 });
    expect(Array.from(pc.pdfBytes.get('c')!)).toEqual([4, 5]);
    expect(pc.thumbs.get('a')).toBe('data:image/jpeg;base64,a');
    expect(pc.playlists.get('p')?.name).toBe('Recital');
    expect(pc.scores.get('c')?.playlistIds).toEqual(['p']);
    expect(pc.tags).toEqual(['Recital pieces']);
  });

  it('a second sync with nothing new moves nothing and writes nothing', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'Berceuse', [1]);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    const writes = cloud.manifestWrites;
    for (const d of [ipad, pc, ipad]) {
      expect(await d.sync(cloud)).toMatchObject({ sent: 0, received: 0, changedHere: false });
    }
    expect(cloud.manifestWrites).toBe(writes);
  });

  it('edits go across, and each device keeps its own place in the score', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'Berceuse', [1]);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    pc.edit('a', { lastCursor: 3, lastOpenedAt: 50 }, 1500); // reading only: nothing to send
    expect(await pc.sync(cloud)).toMatchObject({ sent: 0 });
    ipad.edit('a', { composer: 'Chopin', annotations: { strokes: [], stickers: [], textLabels: [] } }, 2000);
    await ipad.sync(cloud);
    expect(await pc.sync(cloud)).toMatchObject({ received: 1 });
    expect(pc.scores.get('a')).toMatchObject({ composer: 'Chopin', lastCursor: 3, lastOpenedAt: 50 });
    // Received content isn't sent back.
    expect(await pc.sync(cloud)).toMatchObject({ sent: 0, received: 0 });
  });

  it('edits to different scores on both devices both survive', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1]);
    ipad.add('b', 'B', [2]);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    ipad.edit('a', { composer: 'from iPad' }, 2000);
    pc.edit('b', { composer: 'from PC' }, 2001);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    await ipad.sync(cloud);
    for (const d of [ipad, pc]) {
      expect(d.scores.get('a')?.composer).toBe('from iPad');
      expect(d.scores.get('b')?.composer).toBe('from PC');
    }
  });

  it('the same score edited on both: the later edit wins everywhere', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1]);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    ipad.edit('a', { composer: 'earlier' }, 2000);
    pc.edit('a', { composer: 'later' }, 3000);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    await ipad.sync(cloud);
    expect(ipad.scores.get('a')?.composer).toBe('later');
    expect(pc.scores.get('a')?.composer).toBe('later');
  });

  it('a delete goes across', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1]);
    ipad.add('b', 'B', [2]);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    await ipad.deleteScore('a');
    expect(await ipad.sync(cloud)).toMatchObject({ deletedThere: 1 });
    expect(await pc.sync(cloud)).toMatchObject({ deletedHere: 1 });
    expect(pc.titles()).toEqual(['B']);
    expect(cloud.scores.has('a')).toBe(false);
  });

  const stroke = (id: string, page: number) => ({
    id,
    page,
    tool: 'pen' as const,
    color: '#000',
    width: 2,
    opacity: 1,
    points: [{ x: 0.1, y: 0.1, pressure: 0.5 }],
  });
  const ink = (...strokes: ReturnType<typeof stroke>[]) => ({
    annotations: { strokes, stickers: [], textLabels: [] },
  });
  const strokeIds = (d: Device, id = 'a') =>
    d.scores.get(id)!.annotations.strokes.map((s) => s.id).sort();

  it('markings made on two devices before they sync are all kept', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1]);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    // Page 3 marked on the iPad, page 7 on the phone, then both sync.
    ipad.edit('a', ink(stroke('p3', 3)), 2000);
    pc.edit('a', ink(stroke('p7', 7)), 3000);
    await ipad.sync(cloud);
    expect(await pc.sync(cloud)).toMatchObject({ merged: 1 });
    await ipad.sync(cloud);
    expect(strokeIds(ipad)).toEqual(['p3', 'p7']);
    expect(strokeIds(pc)).toEqual(['p3', 'p7']);
    // Settled: nothing more moves.
    expect(await ipad.sync(cloud)).toMatchObject({ sent: 0, received: 0, merged: 0 });
    expect(await pc.sync(cloud)).toMatchObject({ sent: 0, received: 0, merged: 0 });
  });

  it('merging: a marking erased on one device and untouched on the other stays erased', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1], ink(stroke('old', 1), stroke('keep', 2)));
    await ipad.sync(cloud);
    await pc.sync(cloud);
    ipad.edit('a', ink(stroke('keep', 2)), 2000); // erased 'old'
    pc.edit('a', ink(stroke('old', 1), stroke('keep', 2), stroke('new', 5)), 3000);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    await ipad.sync(cloud);
    expect(strokeIds(ipad)).toEqual(['keep', 'new']);
    expect(strokeIds(pc)).toEqual(['keep', 'new']);
  });

  it('merging: a marking changed on one device beats erasing it on the other', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1], ink(stroke('s', 1)));
    await ipad.sync(cloud);
    await pc.sync(cloud);
    ipad.edit('a', ink(), 2000); // erased
    pc.edit('a', ink({ ...stroke('s', 1), color: '#f00' }, stroke('t', 4)), 1500); // recolored
    await ipad.sync(cloud);
    await pc.sync(cloud);
    await ipad.sync(cloud);
    for (const d of [ipad, pc]) {
      expect(strokeIds(d)).toEqual(['s', 't']);
      expect(d.scores.get('a')!.annotations.strokes.find((x) => x.id === 's')!.color).toBe('#f00');
    }
  });

  it('merging: a new title on one device and new markings on the other are both kept', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'Old title', [1], { tags: ['Jazz'] });
    await ipad.sync(cloud);
    await pc.sync(cloud);
    ipad.edit('a', { title: 'New title', tags: ['Jazz', 'Gig'] }, 2000);
    pc.edit('a', { ...ink(stroke('m', 2)), tags: [] }, 3000); // took off Jazz
    await ipad.sync(cloud);
    await pc.sync(cloud);
    await ipad.sync(cloud);
    for (const d of [ipad, pc]) {
      const s = d.scores.get('a')!;
      expect(s.title).toBe('New title');
      expect(strokeIds(d)).toEqual(['m']);
      expect(s.tags).toEqual(['Gig']);
    }
  });

  it('merging without a remembered version joins both, losing nothing', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1], ink(stroke('x', 1)));
    await ipad.sync(cloud);
    await pc.sync(cloud);
    pc.baseDocs.clear(); // e.g. synced by an older Folio
    ipad.edit('a', ink(), 2000); // erased x
    pc.edit('a', ink(stroke('x', 1), stroke('y', 2)), 3000);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    await ipad.sync(cloud);
    expect(strokeIds(ipad)).toEqual(['x', 'y']);
    expect(strokeIds(pc)).toEqual(['x', 'y']);
  });

  it('a remembered version that does not match the last sync is not used', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1], ink(stroke('x', 1)));
    await ipad.sync(cloud);
    await pc.sync(cloud);
    // A stale copy (as if saving the base was cut off): it must not erase 'x'.
    pc.baseDocs.set('a', { ...pc.baseDocs.get('a')!, ...ink(stroke('x', 1), stroke('z', 9)) });
    ipad.edit('a', ink(stroke('x', 1), stroke('i', 2)), 2000);
    pc.edit('a', ink(stroke('p', 3)), 3000); // erased x here
    await ipad.sync(cloud);
    await pc.sync(cloud);
    expect(strokeIds(pc)).toEqual(['i', 'p', 'x']);
  });

  it('a score deleted on one device but edited on the other is kept', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1]);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    pc.edit('a', { composer: 'marked up' }, 2000);
    await pc.sync(cloud);
    await ipad.deleteScore('a');
    await ipad.sync(cloud);
    expect(ipad.scores.get('a')?.composer).toBe('marked up');
    expect(pc.scores.has('a')).toBe(true);
  });

  it('a device joining with the same scores under other ids ends with one copy', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('ipad-1', 'Berceuse', [1, 2]);
    ipad.add('ipad-2', 'Trio', [3]);
    ipad.playlists.set('pi', { id: 'pi', name: 'Recital', color: 'red', createdAt: 1 });
    await ipad.sync(cloud);
    pc.add('pc-1', 'Berceuse', [1, 2]);
    pc.add('pc-3', 'Etude', [9]);
    pc.playlists.set('pp', { id: 'pp', name: 'recital', color: 'red', createdAt: 1 });
    pc.edit('pc-1', { playlistIds: ['pp'] }, 1500);
    await pc.sync(cloud);
    await ipad.sync(cloud);
    expect(pc.titles()).toEqual(['Berceuse', 'Etude', 'Trio']);
    expect(ipad.titles()).toEqual(['Berceuse', 'Etude', 'Trio']);
    expect(pc.scores.has('ipad-1')).toBe(true);
    expect(pc.scores.has('pc-1')).toBe(false);
    expect([...pc.playlists.keys()]).toEqual(['pi']);
    expect(pc.scores.get('ipad-1')?.playlistIds).toEqual(['pi']);
    expect(ipad.scores.get('ipad-1')?.playlistIds).toEqual(['pi']);
  });

  it('playlist changes and deletes go across', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1]);
    ipad.playlists.set('p', { id: 'p', name: 'Gig', color: 'red', createdAt: 1 });
    ipad.edit('a', { playlistIds: ['p'] }, 1001);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    pc.playlists.set('p', { id: 'p', name: 'Friday gig', color: 'red', createdAt: 1 });
    await pc.sync(cloud);
    await ipad.sync(cloud);
    expect(ipad.playlists.get('p')?.name).toBe('Friday gig');
    await ipad.deletePlaylist('p');
    ipad.edit('a', {}, 3000);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    expect(pc.playlists.size).toBe(0);
    expect(pc.scores.get('a')?.playlistIds).toEqual([]);
  });

  it('a deleted tag stays deleted, and a new one goes across', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.tags = ['Jazz', 'Recital'];
    pc.tags = ['Duets'];
    await ipad.sync(cloud);
    await pc.sync(cloud);
    await ipad.sync(cloud);
    expect([...ipad.tags].sort()).toEqual(['Duets', 'Jazz', 'Recital']);

    ipad.removeTags(['Jazz']);
    pc.tags.push('Wedding');
    await ipad.sync(cloud);
    const got = await pc.sync(cloud);
    expect(got.changedHere).toBe(true);
    await ipad.sync(cloud);
    for (const d of [ipad, pc]) expect([...d.tags].sort()).toEqual(['Duets', 'Recital', 'Wedding']);
    expect(cloud.manifest!.manifest.tags).toEqual(['Duets', 'Recital', 'Wedding']);

    // Made again on purpose, it is a new tag.
    pc.tags.push('jazz');
    await pc.sync(cloud);
    await ipad.sync(cloud);
    expect(ipad.tags).toContain('jazz');
  });

  it('tags are kept when the cloud copy is gone or this device never kept a list', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.tags = ['Jazz'];
    await ipad.sync(cloud);
    cloud.manifest = null;
    await ipad.sync(cloud);
    expect(ipad.tags).toEqual(['Jazz']);
    expect(cloud.manifest!.manifest.tags).toEqual(['Jazz']);
    // As an older Folio left it.
    delete ipad.base.tags;
    pc.tags = ['Duets'];
    await pc.sync(cloud);
    await ipad.sync(cloud);
    expect([...ipad.tags].sort()).toEqual(['Duets', 'Jazz']);
  });

  it('an interrupted first sync finishes later without losing or doubling anything', async () => {
    const { cloud, ipad, pc } = setup();
    for (let i = 0; i < 40; i++) ipad.add(`s${i}`, `Score ${i}`, [i]);
    cloud.pdfWritesLeft = 12;
    const first = await ipad.sync(cloud);
    expect(first.failed).toBeGreaterThan(0);
    expect(first.sent).toBeLessThan(40);
    cloud.pdfWritesLeft = Infinity;
    const second = await ipad.sync(cloud);
    expect(first.sent + second.sent).toBe(40);
    expect(second.failed).toBe(0);
    expect(Object.keys(cloud.manifest!.manifest.scores)).toHaveLength(40);
    await pc.sync(cloud);
    expect(pc.scores.size).toBe(40);
  });

  it('another device syncing at the same moment: both sets of changes are kept', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1]);
    await ipad.sync(cloud);
    await pc.sync(cloud);
    pc.add('b', 'B', [2]);
    // The PC writes its manifest just before the iPad does.
    ipad.add('c', 'C', [3]);
    cloud.beforeWrite = () => {
      // Simulate the other device's write landing first.
      const m = structuredClone(cloud.manifest!.manifest);
      m.scores.b = { h: 'hb', t: 1, pdf: 'x', n: 'B' };
      cloud.manifest = { manifest: m, rev: `r${++cloud.revN}` };
    };
    const r = await ipad.sync(cloud);
    expect(Object.keys(cloud.manifest!.manifest.scores).sort()).toEqual(['a', 'b', 'c']);
    // The PC's score wasn't looked at, so the next sync mustn't take the quick way.
    expect(r.rev).toBeNull();
    const after = await ipad.sync(cloud, { quickCheckRev: cloud.manifest!.rev });
    expect(after.unchanged).toBeUndefined();
  });

  it('gives the rev to check next time, and stops at the check when nothing moved', async () => {
    const { cloud, ipad, pc } = setup();
    ipad.add('a', 'A', [1]);
    const first = await ipad.sync(cloud);
    expect(first.rev).toBe(cloud.manifest!.rev);
    let reads = 0;
    const read = cloud.readManifest.bind(cloud);
    cloud.readManifest = () => (reads++, read());
    Object.assign(cloud, { manifestRev: async () => cloud.manifest?.rev ?? null });
    const quiet = await ipad.sync(cloud, { quickCheckRev: first.rev! });
    expect(quiet).toMatchObject({ unchanged: true, rev: first.rev });
    expect(reads).toBe(0);
    // Another device changes the cloud: the check sees it and syncs properly.
    await pc.sync(cloud);
    pc.edit('a', { title: 'A minor' }, 9000);
    await pc.sync(cloud);
    const got = await ipad.sync(cloud, { quickCheckRev: first.rev! });
    expect(got.received).toBe(1);
    expect(ipad.titles()).toEqual(['A minor']);
    // Cleaning up old PDFs always looks properly.
    const gc = await ipad.sync(cloud, { quickCheckRev: got.rev!, pdfCleanupAgeMs: 1 });
    expect(gc.unchanged).toBeUndefined();
  });

  it('remembers a score\'s hash until it is saved again', () => {
    const s = makeScore('h1', 'Etude', { updatedAt: 5 });
    expect(cachedScoreHash(s)).toBe(scoreHash(s));
    // Same stamp and counts: the remembered hash (the app always stamps a save).
    expect(cachedScoreHash({ ...s, title: 'Changed' })).toBe(scoreHash(s));
    const saved = { ...s, title: 'Changed', updatedAt: 6 };
    expect(cachedScoreHash(saved)).toBe(scoreHash(saved));
    // A new stroke in the same millisecond is still noticed.
    const inked = {
      ...saved,
      annotations: { ...saved.annotations, strokes: [{ id: 'k' } as never] },
    };
    expect(cachedScoreHash(inked)).toBe(scoreHash(inked));
    // Sync's own saves forget it.
    forgetScoreHash('h1');
    const pulled = { ...inked, title: 'From the cloud' };
    expect(cachedScoreHash(pulled)).toBe(scoreHash(pulled));
  });

  it('a sign-in running out stops the sync but keeps what finished', async () => {
    const { cloud, ipad } = setup();
    ipad.add('a', 'A', [1]);
    cloud.expired = true;
    await expect(ipad.sync(cloud)).rejects.toBeInstanceOf(SyncAuthError);
    cloud.expired = false;
    expect(await ipad.sync(cloud)).toMatchObject({ sent: 1 });
  });

  it('cleans up PDFs no score uses, but only old ones', async () => {
    const { cloud, ipad } = setup();
    ipad.add('a', 'A', [1]);
    ipad.add('b', 'B', [2]);
    await ipad.sync(cloud);
    await ipad.deleteScore('a');
    cloud.pdfs.set('pdf-orphan-new.pdf', { bytes: new Uint8Array([7]), at: cloud.clock });
    cloud.clock += 3 * 86_400_000;
    cloud.pdfs.set('pdf-orphan-fresh.pdf', { bytes: new Uint8Array([8]), at: cloud.clock });
    await ipad.sync(cloud, { pdfCleanupAgeMs: 86_400_000 });
    const left = [...cloud.pdfs.keys()];
    expect(left).toContain(pdfFileName(ipad.scores.get('b')!.pdfHash!));
    expect(left).toContain('pdf-orphan-fresh.pdf');
    expect(left).not.toContain('pdf-orphan-new.pdf');
    expect(left).toHaveLength(2);
  });

  it('handles a large library in one go', async () => {
    const { cloud, ipad, pc } = setup();
    for (let i = 0; i < 600; i++) ipad.add(`s${i}`, `Score ${i}`, [i % 256, i >> 8]);
    const t0 = performance.now();
    await ipad.sync(cloud);
    await pc.sync(cloud);
    expect(pc.scores.size).toBe(600);
    const again = performance.now();
    expect(await pc.sync(cloud)).toMatchObject({ sent: 0, received: 0 });
    expect(performance.now() - again).toBeLessThan(500);
    expect(performance.now() - t0).toBeLessThan(5000);
  });
});

// ── PDFs left empty by an upload that was cut off ─────────────────────────────

describe('empty PDFs in the cloud', () => {
  async function emptied() {
    const cloud = new MemoryCloud();
    const ipad = new Device();
    ipad.add('a', 'Berceuse', [1, 2, 3]);
    await ipad.sync(cloud);
    const name = [...cloud.pdfs.keys()][0];
    cloud.pdfs.set(name, { bytes: new Uint8Array(), at: cloud.clock });
    return { cloud, ipad, name };
  }

  it('one is never received: the score waits until its PDF is there', async () => {
    const { cloud, name } = await emptied();
    const laptop = new Device();
    expect(await laptop.sync(cloud)).toMatchObject({ received: 0, failed: 1 });
    expect(laptop.titles()).toEqual([]);
    cloud.pdfs.set(name, { bytes: new Uint8Array([1, 2, 3]), at: cloud.clock });
    expect(await laptop.sync(cloud)).toMatchObject({ received: 1, failed: 0 });
    expect(laptop.pdfBytes.get('a')).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('the daily look at the folder sends its content again', async () => {
    const { cloud, ipad, name } = await emptied();
    await ipad.sync(cloud, { pdfCleanupAgeMs: 1000 });
    expect(cloud.pdfs.get(name)?.bytes).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('a device whose own copy is empty sends nothing, and fetches it when asked', async () => {
    const { cloud, ipad, name } = await emptied();
    const laptop = new Device();
    laptop.scores = structuredClone(ipad.scores);
    laptop.base = structuredClone(ipad.base);
    laptop.pdfBytes.set('a', new Uint8Array());
    const put = vi.spyOn(cloud, 'writePdf');
    expect(await laptop.sync(cloud, { pdfCleanupAgeMs: 1000, fetchPdfs: new Set(['a']) })).toMatchObject({ failed: 1 });
    expect(put).not.toHaveBeenCalled();
    await ipad.sync(cloud, { pdfCleanupAgeMs: 1000 });
    expect(cloud.pdfs.get(name)?.bytes).toHaveLength(3);
    expect(await laptop.sync(cloud, { fetchPdfs: new Set(['a']) })).toMatchObject({ failed: 0, changedHere: true });
    expect(laptop.pdfBytes.get('a')).toEqual(new Uint8Array([1, 2, 3]));
  });
});

import { describe, expect, it } from 'vitest';
import type { ScoreRecord } from '../types/score';
import { ScoreList, type ScoreSource } from './scoreList';

const rec = (id: string, lastOpenedAt = 0, title = id) =>
  ({ id, title, lastOpenedAt, annotations: { strokes: [], stickers: [] } }) as unknown as ScoreRecord;

/** A database that counts its reads, and can be held up part-way. */
function database(records: ScoreRecord[]) {
  const data = new Map(records.map((r) => [r.id, r]));
  const calls = { batches: 0, some: [] as string[][] };
  let gate: Promise<void> = Promise.resolve();
  const source: ScoreSource = {
    async ids() {
      return [...data.keys()].sort();
    },
    async readBatch(from, to) {
      calls.batches++;
      const batch = [...data.keys()].sort().filter((id) => id >= from && id <= to).map((id) => data.get(id)!);
      await gate;
      return batch;
    },
    async readSome(ids) {
      calls.some.push(ids);
      return ids.map((id) => data.get(id));
    },
  };
  const hold = () => {
    let release!: () => void;
    gate = new Promise((r) => (release = r));
    return release;
  };
  return { data, calls, source, hold };
}
const ids = (list: ScoreRecord[]) => list.map((s) => s.id);

describe('ScoreList', () => {
  it('reads a big library in batches, once, last opened first', async () => {
    const db = database(Array.from({ length: 100 }, (_, i) => rec(`s${String(i).padStart(3, '0')}`, i)));
    const list = new ScoreList(db.source);
    const [first, second] = await Promise.all([list.all(), list.all()]);
    expect(first).toHaveLength(100);
    expect(ids(first).slice(0, 2)).toEqual(['s099', 's098']);
    expect(ids(second)).toEqual(ids(first));
    await list.all();
    expect(db.calls.batches).toBe(3);
  });

  it('orders scores never opened as the database index did', async () => {
    const list = new ScoreList(database([rec('a'), rec('c'), rec('b')]).source);
    expect(ids(await list.all())).toEqual(['c', 'b', 'a']);
  });

  it('has a save or a delete at once, without reading again', async () => {
    const db = database([rec('a', 1), rec('b', 2)]);
    const list = new ScoreList(db.source);
    await list.all();
    list.saved(rec('a', 9, 'renamed'));
    list.saved(rec('c', 5));
    list.deleted('b');
    expect((await list.all()).map((s) => s.title)).toEqual(['renamed', 'c']);
    expect(db.calls.batches).toBe(1);
  });

  it('keeps what was saved and deleted while the first read was running', async () => {
    const db = database([rec('a', 1, 'old'), rec('b', 2)]);
    const list = new ScoreList(db.source);
    const release = db.hold();
    const reading = list.all();
    list.saved(rec('a', 1, 'new'));
    list.deleted('b');
    release();
    expect((await reading).map((s) => s.title)).toEqual(['new']);
    expect((await list.all()).map((s) => s.title)).toEqual(['new']);
  });

  it('reads again only what another tab changed', async () => {
    const db = database([rec('a', 1), rec('b', 2), rec('c', 3)]);
    const list = new ScoreList(db.source);
    await list.all();
    db.data.set('a', rec('a', 1, 'from the other tab'));
    db.data.delete('b');
    list.changedInAnotherTab(['a', 'b']);
    expect((await list.all()).map((s) => s.title)).toEqual(['c', 'from the other tab']);
    expect(db.calls.some).toEqual([['a', 'b']]);
    await list.all();
    expect(db.calls.some).toHaveLength(1);
  });

  it('is not changed by a field set on what it gave out', async () => {
    const list = new ScoreList(database([rec('a')]).source);
    (await list.all())[0].pdfHash = 'x';
    expect((await list.all())[0].pdfHash).toBeUndefined();
  });

  it('tries again after a read that failed', async () => {
    const db = database([rec('a')]);
    let fail = true;
    const list = new ScoreList({
      ...db.source,
      readBatch: (from, to) => (fail ? Promise.reject(new Error('busy')) : db.source.readBatch(from, to)),
    });
    await expect(list.all()).rejects.toThrow('busy');
    fail = false;
    expect(await list.all()).toHaveLength(1);
  });

  it('reads everything again once told to forget, even in the middle of a read', async () => {
    const db = database([rec('a')]);
    const list = new ScoreList(db.source);
    const release = db.hold();
    const old = list.all();
    list.forget();
    db.data.set('b', rec('b'));
    release();
    await old;
    expect(await list.all()).toHaveLength(2);
  });
});

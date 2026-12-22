import type { ScoreRecord } from '../types/score';

/**
 * The library's score records, kept in memory once read.
 *
 * Reading a record makes the browser build every pen stroke in it again, on the main thread:
 * with 1,500 scores that froze the app for a third of a second at the start, and again each
 * time a score was closed. So the whole library is read once, a few records at a time, and
 * kept up to date by the saves themselves (all of them go through storage/db.ts). Changes made
 * in another tab are named to this one, and only those are read again.
 */
export interface ScoreSource {
  ids(): Promise<string[]>;
  /** The records from one id to another, both included. */
  readBatch(from: string, to: string): Promise<ScoreRecord[]>;
  readSome(ids: string[]): Promise<Array<ScoreRecord | undefined>>;
}

/** Few enough that even heavily marked scores are read in well under a frame or two. */
const BATCH = 48;

export class ScoreList {
  private records: Map<string, ScoreRecord> | null = null;
  private reading: Promise<Map<string, ScoreRecord>> | null = null;
  /** Saved or deleted (null) while the first read runs: newer than anything it reads. */
  private meanwhile = new Map<string, ScoreRecord | null>();
  private changedElsewhere = new Set<string>();

  constructor(private readonly source: ScoreSource) {}

  /**
   * Every score, the last opened first. The records are copies one level deep, so setting a
   * field on one changes nothing here; what is inside them is shared, and never changed in place.
   */
  async all(): Promise<ScoreRecord[]> {
    const records = this.records ?? (await this.readAll());
    while (this.changedElsewhere.size > 0) {
      const ids = [...this.changedElsewhere];
      this.changedElsewhere.clear();
      const found = await this.source.readSome(ids);
      ids.forEach((id, i) => {
        const record = found[i];
        if (record) records.set(id, record);
        else records.delete(id);
      });
    }
    return [...records.values()].sort(lastOpenedFirst).map((s) => ({ ...s }));
  }

  /** After a record has been written. */
  saved(record: ScoreRecord): void {
    this.changedElsewhere.delete(record.id);
    if (this.records) this.records.set(record.id, record);
    else this.meanwhile.set(record.id, record);
  }

  /** After a record has been deleted. */
  deleted(id: string): void {
    this.changedElsewhere.delete(id);
    if (this.records) this.records.delete(id);
    else this.meanwhile.set(id, null);
  }

  /** Another tab changed these: they are read again the next time the library is. */
  changedInAnotherTab(ids: string[]): void {
    for (const id of ids) this.changedElsewhere.add(id);
  }

  /** Read everything again next time. */
  forget(): void {
    this.records = null;
    this.reading = null;
    this.meanwhile.clear();
    this.changedElsewhere.clear();
  }

  private readAll(): Promise<Map<string, ScoreRecord>> {
    if (this.reading) return this.reading;
    let reading!: Promise<Map<string, ScoreRecord>>;
    // eslint-disable-next-line prefer-const -- compared with itself once the read is done
    reading = (async () => {
      const records = new Map<string, ScoreRecord>();
      const ids = await this.source.ids();
      const batches: Promise<ScoreRecord[]>[] = [];
      // All asked for at once, so none waits for the one before; each still arrives by itself.
      for (let i = 0; i < ids.length; i += BATCH)
        batches.push(this.source.readBatch(ids[i], ids[Math.min(i + BATCH, ids.length) - 1]));
      for (const batch of await Promise.all(batches)) for (const s of batch) records.set(s.id, s);
      // Forgotten meanwhile: right for whoever asked, but not kept.
      if (this.reading !== reading) return records;
      for (const [id, record] of this.meanwhile) {
        if (record) records.set(id, record);
        else records.delete(id);
      }
      this.meanwhile.clear();
      this.records = records;
      this.reading = null;
      return records;
    })();
    this.reading = reading;
    reading.catch(() => {
      if (this.reading === reading) this.reading = null;
    });
    return reading;
  }
}

function lastOpenedFirst(a: ScoreRecord, b: ScoreRecord): number {
  return b.lastOpenedAt - a.lastOpenedAt || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0);
}

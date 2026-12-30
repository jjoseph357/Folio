// Folio's real server code (worker/src), running inside a test with its database in memory:
// nothing is deployed, nothing is kept, and no live data can be touched. Used by the server's
// own tests and by the browser tests of the Friends window.
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import worker from '../../worker/src/index';

const SCHEMA = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');

class Statement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly values: unknown[] = [],
  ) {}

  bind(...values: unknown[]) {
    return new Statement(this.db, this.sql, values);
  }

  private call<T>(how: (st: StatementSync, args: SQLInputValue[]) => T): T {
    const values = this.values.map((v) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v)) as SQLInputValue[];
    const st = this.db.prepare(this.sql);
    // Node binds ?1, ?2… by name and plain ? by place.
    if (!/\?\d/.test(this.sql)) return how(st, values);
    const named = Object.fromEntries(values.map((v, i) => [`?${i + 1}`, v]));
    return how(st, [named as unknown as SQLInputValue]);
  }

  /** What a statement does, at once. The live database answers later, so the rest are async. */
  now() {
    if (/^\s*select/i.test(this.sql)) return this.read();
    const { changes } = this.call((st, args) => st.run(...args));
    return { success: true, results: [], meta: { changes: Number(changes) } };
  }

  private read() {
    const rows = this.call((st, args) => st.all(...args)) as Array<Record<string, unknown>>;
    // D1 hands binary values back as lists of numbers.
    const results = rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? [...v] : v])),
    );
    return { success: true, results, meta: { changes: 0 } };
  }

  async run() {
    return this.now();
  }

  async all() {
    return this.read();
  }

  async first(column?: string) {
    const row = this.read().results[0] ?? null;
    return column && row ? row[column] : row;
  }
}

export interface MemoryServer {
  /** Answers a request as the live server would. */
  fetch(request: Request): Promise<Response>;
  /** Asks the server for something and reads the answer. `from` is the caller's network. */
  call(method: string, path: string, body?: unknown, from?: string): Promise<{ status: number; data: any }>;
  /** What the live server does by itself once a day. */
  daily(): Promise<void>;
  /** Looks into the database. */
  rows(sql: string): Array<Record<string, unknown>>;
}

export function memoryServer(): MemoryServer {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const d1 = {
    prepare: (sql: string) => new Statement(db, sql),
    // All or nothing, in order, as D1 does it.
    async batch(statements: Statement[]) {
      db.exec('BEGIN');
      try {
        const out = statements.map((s) => s.now());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 1, duration: 0 };
    },
  };
  const waiting: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => waiting.push(p), passThroughOnException() {} };

  const server: MemoryServer = {
    async fetch(request) {
      const res = await worker.fetch(request, { DB: d1 } as never, ctx as never);
      await Promise.all(waiting.splice(0));
      return res;
    },
    async call(method, path, body, from = '203.0.113.1') {
      const res = await server.fetch(
        new Request(`https://folio.test${path}`, {
          method,
          headers: { 'CF-Connecting-IP': from },
          body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        }),
      );
      const text = await res.text();
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        // Not JSON: the text itself.
      }
      return { status: res.status, data };
    },
    daily: () => worker.scheduled(null, { DB: d1 } as never),
    rows: (sql) => db.prepare(sql).all() as Array<Record<string, unknown>>,
  };
  return server;
}

// Protection against strangers: guessing friend codes, adding people in bulk, and filling
// friends' inboxes (or Folio's shared space) with large files.

// ── Friend codes ────────────────────────────────────────────────────────────
// Eight random characters from 32 (40 bits, about a trillion codes). The old four-character
// codes (about a million) could be tried one after another, so they're no longer accepted.

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CODE_RE = /^FOLIO-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/;
export const OLD_CODE_RE = /^FOLIO-[0-9A-Z]{4}$/;

export function newFriendCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  // 256 is a multiple of 32, so every character is equally likely.
  const chars = Array.from(bytes, (b) => CODE_ALPHABET[b % 32]);
  return `FOLIO-${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

/** "folio abcd efgh", "ABCDEFGH", "FOLIO-ABCD-EFGH" → FOLIO-ABCD-EFGH; other text as typed. */
export function normalizeCode(text: string): string {
  const compact = text.trim().toUpperCase().replace(/[\s_.-]+/g, '');
  const body = compact.startsWith('FOLIO') ? compact.slice(5) : compact;
  if (body.length === 8) return `FOLIO-${body.slice(0, 4)}-${body.slice(4)}`;
  if (body.length === 4) return `FOLIO-${body}`;
  return compact;
}

// ── Public ids ──────────────────────────────────────────────────────────────
// A user id is the only key to an account, so it never leaves the server for anyone else.
// Friends see a one-way public id instead; the server turns it back by looking through the
// sender's own friends.

const PUBLIC_PREFIX = 'p_';
const publicIds = new Map<string, string>();

export async function publicIdOf(userId: string): Promise<string> {
  if (!userId || userId === 'share-sheet') return userId;
  const known = publicIds.get(userId);
  if (known) return known;
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`folio-public-id:${userId}`),
  );
  const id =
    PUBLIC_PREFIX +
    btoa(String.fromCharCode(...new Uint8Array(digest).slice(0, 16)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  if (publicIds.size > 20_000) publicIds.clear();
  publicIds.set(userId, id);
  return id;
}

/**
 * Which of `ids` (public ids, or the user ids older copies of Folio send) are `userId`'s
 * friends: given id → the friend's user id. Others are left out.
 */
export async function resolveFriendIds(
  db: D1Database,
  userId: string,
  ids: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const rows = await db
    .prepare('SELECT friend_id FROM friendships WHERE user_id = ?')
    .bind(userId)
    .all<{ friend_id: string }>();
  const wanted = new Set(ids);
  for (const { friend_id } of rows.results ?? []) {
    if (wanted.has(friend_id)) out.set(friend_id, friend_id);
    const pub = await publicIdOf(friend_id);
    if (wanted.has(pub)) out.set(pub, friend_id);
  }
  return out;
}

/** A share as others see it: public ids only, and nothing about where it was sent from. */
export async function publicShare<T extends Record<string, unknown>>(meta: T): Promise<T> {
  const out: Record<string, unknown> = { ...meta };
  if (typeof out.fromUserId === 'string') out.fromUserId = await publicIdOf(out.fromUserId);
  if (typeof out.toUserId === 'string' && !out.toUserId.startsWith('drop:')) {
    out.toUserId = await publicIdOf(out.toUserId);
  }
  delete out.net;
  return out as T;
}

// ── Limits ──────────────────────────────────────────────────────────────────

export const LIMITS = {
  /** Wrong friend codes per hour, per person and per network. */
  failedAddsPerHour: { user: 10, net: 25 },
  /** New friends per day. */
  addsPerDay: { user: 30, net: 60 },
  /** New friend codes per day (after sharing one somewhere public). */
  newCodesPerDay: 5,
  /** Bytes uploaded per day. */
  uploadBytesPerDay: { user: 600 * 1024 * 1024, net: 900 * 1024 * 1024 },
  /** Uploads started per day. */
  uploadsPerDay: { user: 120, net: 200 },
  /** Scores and sets of scores sent per day (each friend counts once). */
  sendsPerDay: { user: 500, net: 1000 },
  /** Things from one person waiting in one friend's inbox. */
  waitingPerFriend: 25,
  /** Bytes one person (or network) has stored waiting to be picked up. */
  storedBytes: 300 * 1024 * 1024,
} as const;

const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

let tablesReady: Promise<unknown> | null = null;
export function ensureSafetyTables(db: D1Database): Promise<unknown> {
  tablesReady ??= db
    .batch([
      db.prepare(
        `CREATE TABLE IF NOT EXISTS rate_events (
          key TEXT NOT NULL,
          at INTEGER NOT NULL,
          n INTEGER NOT NULL DEFAULT 1
        )`,
      ),
      db.prepare('CREATE INDEX IF NOT EXISTS idx_rate_events ON rate_events(key, at)'),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS friend_blocks (
          user_id TEXT NOT NULL,
          blocked_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, blocked_id)
        )`,
      ),
    ])
    .catch((err) => {
      tablesReady = null;
      throw err;
    });
  return tablesReady;
}

/** IPv4 address, or the /64 network of an IPv6 one (one home or phone), hashed. */
export async function networkKey(req: Request): Promise<string> {
  const ip = (req.headers.get('CF-Connecting-IP') ?? '').trim();
  let net = ip || 'unknown';
  if (ip.includes(':')) {
    const [head, tail = ''] = ip.split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const groups = ip.includes('::')
      ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
      : left;
    net = groups
      .slice(0, 4)
      .map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''))
      .join(':');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`folio-net:${net}`));
  return btoa(String.fromCharCode(...new Uint8Array(digest).slice(0, 12)));
}

/** A query for how many events (and their total) each key had since `since`. */
export function usageQuery(db: D1Database, keys: string[], since: number): D1PreparedStatement {
  return db
    .prepare(
      `SELECT key, COUNT(*) AS c, COALESCE(SUM(n), 0) AS s FROM rate_events
       WHERE key IN (${keys.map(() => '?').join(',')}) AND at > ? GROUP BY key`,
    )
    .bind(...keys, since);
}

export function readUsage(result: D1Result<{ key: string; c: number; s: number }>) {
  const map = new Map<string, { count: number; sum: number }>();
  for (const r of result.results ?? []) map.set(r.key, { count: r.c, sum: r.s });
  return (key: string) => map.get(key) ?? { count: 0, sum: 0 };
}

export function recordEvents(
  db: D1Database,
  events: Array<{ key: string; n?: number }>,
  now: number,
): D1PreparedStatement[] {
  const stmts = events.map((e) =>
    db.prepare('INSERT INTO rate_events (key, at, n) VALUES (?, ?, ?)').bind(e.key, now, e.n ?? 1),
  );
  // Now and then, forget events too old to matter.
  if (Math.random() < 0.05) {
    stmts.push(db.prepare('DELETE FROM rate_events WHERE at < ?').bind(now - 2 * DAY));
  }
  return stmts;
}

export const tooMany = (message: string) =>
  Response.json({ error: message }, { status: 429, headers: { 'Retry-After': '3600' } });

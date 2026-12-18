export interface Env {
  DB: D1Database;
}

interface PlayingStatus {
  scoreTitle: string;
  composer: string;
  page: number;
  totalPages: number;
  updatedAt: number;
}

interface ProfileRow {
  user_id: string;
  display_name: string;
  instrument: string;
  friend_code: string;
  last_seen_at: number;
  playing_json: string | null;
}

interface ShareRow {
  id: string;
  meta_json: string;
}

const ONLINE_WINDOW_MS = 65_000;
const PDF_CHUNK_BYTES = 512 * 1024; // 512 KB chunks for safe free D1 storage
const MAX_SHARE_PDF_BYTES = 20 * 1024 * 1024; // 20 MB cap per shared score

// An open copy of Folio checks in every 12 s while on screen and about once a minute when
// hidden (browsers slow background timers to that), so allow a little over two minutes.
const TAB_WINDOW_MS = 150_000;
/** How old a heartbeat may get before a check rewrites it: well inside both windows above. */
const HEARTBEAT_REFRESH_MS = 30_000;
const TAB_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

// Scores sent to a friend: one file uploaded in 1 MB parts, each stored as base64 text.
const TRANSFER_PART_BYTES = 1024 * 1024;
const MAX_PACKAGE_BYTES = 300 * 1024 * 1024;
// D1's free plan holds 500 MB per database; keep shared files well under that.
const SHARE_STORE_BUDGET_BYTES = 420 * 1024 * 1024;
const PACKAGE_UPLOAD_TTL_MS = 60 * 60 * 1000; // unfinished uploads are dropped after an hour
const PACKAGE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // unclaimed packages are dropped after 2 weeks

let presenceTableReady: Promise<unknown> | null = null;
function ensurePresenceTable(db: D1Database): Promise<unknown> {
  presenceTableReady ??= db
    .prepare(
      `CREATE TABLE IF NOT EXISTS presence_tabs (
        user_id TEXT NOT NULL,
        tab_id TEXT NOT NULL,
        playing_json TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, tab_id)
      )`,
    )
    .run()
    .catch((err) => {
      presenceTableReady = null;
      throw err;
    });
  return presenceTableReady;
}

function parsePlaying(json: string | null): PlayingStatus | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as PlayingStatus;
  } catch {
    return null;
  }
}

function generateFriendCode(seed: string): string {
  // Deterministic FNV-1a 64-bit hash matching crates/folio-server/src/social.rs
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const bytes = new TextEncoder().encode(seed);
  for (const b of bytes) {
    hash ^= BigInt(b);
    hash = (hash * prime) & mask;
  }
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code = 'FOLIO-';
  for (let i = 0; i < 4; i++) {
    const idx = Number((hash >> BigInt(i * 8)) & 0xffn) % alphabet.length;
    code += alphabet[idx];
  }
  return code;
}

/**
 * `sessions` has one entry per open copy of Folio, newest first: what it's playing, or null
 * when it's in the library. Copies from before tabs were counted only show up in `online` and
 * `currentlyPlaying`.
 */
function toFriendView(row: ProfileRow, now: number, sessions: Array<PlayingStatus | null> = []) {
  const online = sessions.length > 0 || now - row.last_seen_at <= ONLINE_WINDOW_MS;
  const currentlyPlaying =
    sessions.length > 0
      ? (sessions.find(Boolean) ?? null)
      : online
        ? parsePlaying(row.playing_json)
        : null;
  return {
    userId: row.user_id,
    displayName: row.display_name,
    instrument: row.instrument,
    friendCode: row.friend_code,
    online,
    currentlyPlaying,
    sessions,
  };
}

export async function handleUpsertProfile(req: Request, db: D1Database): Promise<Response> {
  const body = (await req.json()) as {
    userId?: string;
    displayName?: string;
    instrument?: string;
  };
  const userId = (body.userId ?? '').trim();
  if (!userId) return Response.json({ error: 'Missing userId' }, { status: 400 });

  const displayName = (body.displayName ?? '').trim();
  const instrument = (body.instrument ?? '').trim();
  const now = Date.now();

  const existing = await db
    .prepare('SELECT user_id, display_name, instrument, friend_code FROM profiles WHERE user_id = ?')
    .bind(userId)
    .first<ProfileRow>();

  if (existing) {
    await db
      .prepare(
        'UPDATE profiles SET display_name = ?, instrument = ?, last_seen_at = ? WHERE user_id = ?',
      )
      .bind(displayName, instrument, now, userId)
      .run();
    return Response.json({
      userId,
      displayName,
      instrument,
      friendCode: existing.friend_code,
    });
  }

  let code = generateFriendCode(userId);
  // Guard against rare friend-code collision
  const collision = await db
    .prepare('SELECT user_id FROM profiles WHERE friend_code = ?')
    .bind(code)
    .first();
  if (collision) {
    code = generateFriendCode(`${userId}-${now}`);
  }

  await db
    .prepare(
      'INSERT INTO profiles (user_id, display_name, instrument, friend_code, last_seen_at) VALUES (?, ?, ?, ?, ?)',
    )
    .bind(userId, displayName, instrument, code, now)
    .run();

  return Response.json({
    userId,
    displayName,
    instrument,
    friendCode: code,
  });
}

export async function handleListFriends(
  userId: string,
  tabId: string,
  known: string,
  db: D1Database,
): Promise<Response> {
  const uid = userId.trim();
  if (!uid) return Response.json({ friends: [], inbox: [] });

  const now = Date.now();
  await ensurePresenceTable(db);
  // Heartbeat: keeps the caller marked online. A row is only rewritten once it's half way to
  // going stale, so most checks write nothing.
  const stmts: D1PreparedStatement[] = [
    db
      .prepare('UPDATE profiles SET last_seen_at = ? WHERE user_id = ? AND last_seen_at < ?')
      .bind(now, uid, now - HEARTBEAT_REFRESH_MS),
  ];
  if (TAB_ID_RE.test(tabId)) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO presence_tabs (user_id, tab_id, playing_json, updated_at) VALUES (?, ?, NULL, ?)
           ON CONFLICT (user_id, tab_id) DO UPDATE SET updated_at = excluded.updated_at
           WHERE presence_tabs.updated_at < ?`,
        )
        .bind(uid, tabId, now, now - HEARTBEAT_REFRESH_MS),
    );
  }
  // Friends, the copies of Folio they have open, and the inbox: one round trip to the database.
  stmts.push(
    db
      .prepare(
        `SELECT p.user_id, p.display_name, p.instrument, p.friend_code, p.last_seen_at, p.playing_json
         FROM friendships f
         JOIN profiles p ON p.user_id = f.friend_id
         WHERE f.user_id = ?
         ORDER BY p.display_name COLLATE NOCASE ASC`,
      )
      .bind(uid),
    db
      .prepare(
        `SELECT t.user_id, t.playing_json
         FROM presence_tabs t
         JOIN friendships f ON f.friend_id = t.user_id
         WHERE f.user_id = ? AND t.updated_at > ?
         ORDER BY t.tab_id`,
      )
      .bind(uid, now - TAB_WINDOW_MS),
    // The inbox is checked every few seconds, so it leaves out the heavy parts (ink, layout,
    // jump buttons); they come with the score when it's added. Unfinished uploads stay hidden.
    db
      .prepare(
        `SELECT id, json_remove(meta_json, '$.annotationsJson', '$.layoutJson', '$.jumpMarkersJson', '$.dataId') AS meta_json
         FROM shares
         WHERE to_user_id = ? AND json_extract(meta_json, '$.pending') IS NULL
         ORDER BY created_at DESC LIMIT 50`,
      )
      .bind(uid),
  );
  const results = await db.batch(stmts);
  const [friendRows, tabRows, shareRows] = results.slice(-3) as [
    D1Result<ProfileRow>,
    D1Result<{ user_id: string; playing_json: string | null }>,
    D1Result<ShareRow>,
  ];

  const sessionsByUser = new Map<string, Array<PlayingStatus | null>>();
  for (const t of tabRows.results ?? []) {
    const list = sessionsByUser.get(t.user_id) ?? [];
    list.push(parsePlaying(t.playing_json));
    sessionsByUser.set(t.user_id, list);
  }

  const friends = (friendRows.results ?? []).map((r) =>
    toFriendView(r, now, sessionsByUser.get(r.user_id)),
  );
  const inbox = (shareRows.results ?? [])
    .map((r) => {
      try {
        return JSON.parse(r.meta_json);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  // Most checks find nothing new. The app sends back the version it already has, and then
  // gets an empty answer instead of the whole list again (less data, nothing to redo).
  const json = JSON.stringify({ friends, inbox });
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(json));
  const version = btoa(String.fromCharCode(...new Uint8Array(digest).slice(0, 12)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  if (known && known === version) return new Response(null, { status: 204 });
  return new Response(`${json.slice(0, -1)},"version":"${version}"}`, {
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function handleAddFriend(req: Request, db: D1Database): Promise<Response> {
  const body = (await req.json()) as { userId?: string; friendCode?: string };
  const userId = (body.userId ?? '').trim();
  const normalized = (body.friendCode ?? '').trim().toUpperCase();
  if (!userId || !normalized) {
    return Response.json({ error: 'Missing userId or friendCode' }, { status: 400 });
  }

  const target = await db
    .prepare(
      'SELECT user_id, display_name, instrument, friend_code, last_seen_at, playing_json FROM profiles WHERE UPPER(friend_code) = ?',
    )
    .bind(normalized)
    .first<ProfileRow>();

  if (!target) {
    return Response.json(
      { error: `No musician found with code ${normalized}` },
      { status: 400 },
    );
  }
  if (target.user_id === userId) {
    return Response.json(
      { error: 'You cannot add your own friend code' },
      { status: 400 },
    );
  }

  const now = Date.now();
  await db.batch([
    db
      .prepare(
        'INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)',
      )
      .bind(userId, target.user_id, now),
    db
      .prepare(
        'INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)',
      )
      .bind(target.user_id, userId, now),
  ]);

  return Response.json({ friend: toFriendView(target, now) });
}

/**
 * POST /api/friends/remove: ends a friendship for both people, as adding one starts it for
 * both. Neither sees the other any more or can send to them. Scores already sent are kept.
 */
export async function handleRemoveFriend(req: Request, db: D1Database): Promise<Response> {
  const body = (await req.json().catch(() => ({}))) as { userId?: string; friendId?: string };
  const userId = (body.userId ?? '').trim();
  const friendId = (body.friendId ?? '').trim();
  if (!userId || !friendId) {
    return Response.json({ error: 'Missing userId or friendId' }, { status: 400 });
  }
  await db.batch([
    db
      .prepare('DELETE FROM friendships WHERE user_id = ? AND friend_id = ?')
      .bind(userId, friendId),
    db
      .prepare('DELETE FROM friendships WHERE user_id = ? AND friend_id = ?')
      .bind(friendId, userId),
  ]);
  return Response.json({ ok: true });
}

/**
 * POST /api/presence: what one open copy of Folio is showing. `closed` (sent as the page goes
 * away, possibly as a text/plain beacon) removes that copy.
 */
export async function handleUpdatePresence(
  req: Request,
  db: D1Database,
  ctx?: ExecutionContext,
): Promise<Response> {
  const body = (await req.json()) as {
    userId?: string;
    tabId?: string;
    currentlyPlaying?: PlayingStatus | null;
    closed?: boolean;
  };
  const userId = (body.userId ?? '').trim();
  if (!userId) return new Response(null, { status: 204 });

  const now = Date.now();
  const tabId = typeof body.tabId === 'string' && TAB_ID_RE.test(body.tabId) ? body.tabId : null;
  const playingJson = body.currentlyPlaying ? JSON.stringify(body.currentlyPlaying) : null;

  const stmts: D1PreparedStatement[] = [];
  if (body.closed) {
    if (tabId) {
      stmts.push(
        db.prepare('DELETE FROM presence_tabs WHERE user_id = ? AND tab_id = ?').bind(userId, tabId),
      );
    }
  } else {
    // Kept for copies of Folio from before tabs were counted.
    stmts.push(
      db
        .prepare('UPDATE profiles SET last_seen_at = ?, playing_json = ? WHERE user_id = ?')
        .bind(now, playingJson, userId),
    );
    if (tabId) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO presence_tabs (user_id, tab_id, playing_json, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (user_id, tab_id) DO UPDATE SET playing_json = excluded.playing_json, updated_at = excluded.updated_at`,
          )
          .bind(userId, tabId, playingJson, now),
      );
    }
  }
  // Now and then, forget copies that went away without saying so.
  if (tabId && Math.random() < 0.05) {
    stmts.push(
      db.prepare('DELETE FROM presence_tabs WHERE updated_at < ?').bind(now - 60 * 60 * 1000),
    );
  }
  if (stmts.length > 0) {
    // A closing page hangs up without waiting for the answer, which would cancel the work,
    // so finish it in the background and answer straight away.
    const work = (tabId ? ensurePresenceTable(db) : Promise.resolve())
      .then(() => db.batch(stmts))
      .catch(() => undefined);
    if (ctx) ctx.waitUntil(work);
    else await work;
  }

  return new Response(null, { status: 204 });
}

/** Saves a share row and its PDF, chunked so multi-MB scores fit D1's per-row limit. */
async function storeShare(
  db: D1Database,
  share: { id: string; fromUserId: string; fromDisplayName: string; toUserId: string | null; createdAt: number },
  pdfBytes: Uint8Array,
): Promise<void> {
  const createdAt = share.createdAt;
  await db
    .prepare(
      'INSERT INTO shares (id, from_user_id, from_display_name, to_user_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      share.id,
      share.fromUserId,
      share.fromDisplayName,
      share.toUserId,
      JSON.stringify(share),
      createdAt,
    )
    .run();

  const chunkStmts: D1PreparedStatement[] = [];
  for (let offset = 0, idx = 0; offset < pdfBytes.byteLength; offset += PDF_CHUNK_BYTES, idx++) {
    const slice = pdfBytes.slice(offset, Math.min(pdfBytes.byteLength, offset + PDF_CHUNK_BYTES));
    chunkStmts.push(
      db
        .prepare('INSERT INTO share_pdf_chunks (share_id, chunk_idx, data) VALUES (?, ?, ?)')
        .bind(share.id, idx, slice),
    );
  }
  // Batch in groups of 10 statements to stay well within D1 limits
  for (let i = 0; i < chunkStmts.length; i += 10) {
    await db.batch(chunkStmts.slice(i, i + 10));
  }
}

export async function handleCreateShare(req: Request, db: D1Database): Promise<Response> {
  const form = await req.formData();
  const metaField = form.get('meta');
  const pdfField = form.get('pdf');

  if (typeof metaField !== 'string') {
    return Response.json({ error: 'Missing metadata field' }, { status: 400 });
  }
  if (!pdfField || typeof pdfField === 'string') {
    return Response.json({ error: 'Missing PDF payload' }, { status: 400 });
  }

  const pdfBytes = new Uint8Array(await (pdfField as Blob).arrayBuffer());
  if (pdfBytes.byteLength === 0) {
    return Response.json({ error: 'Empty PDF payload' }, { status: 400 });
  }
  if (pdfBytes.byteLength > MAX_SHARE_PDF_BYTES) {
    return Response.json(
      { error: 'Shared PDF exceeds 20 MB limit — use AirDrop or Google Drive for giant scores.' },
      { status: 413 },
    );
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(metaField) as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'Invalid share metadata JSON' }, { status: 400 });
  }

  const id = crypto.randomUUID();
  const createdAt = Date.now();
  const share = {
    id,
    fromUserId: String(payload.fromUserId ?? ''),
    fromDisplayName: String(payload.fromDisplayName ?? 'Folio Musician'),
    toUserId: typeof payload.toUserId === 'string' ? payload.toUserId : null,
    title: String(payload.title ?? 'Shared Score'),
    composer: String(payload.composer ?? ''),
    arranger: String(payload.arranger ?? ''),
    artist: String(payload.artist ?? ''),
    tags: Array.isArray(payload.tags) ? payload.tags : [],
    pageCount: Number(payload.pageCount ?? 1),
    layoutJson: payload.layoutJson ?? {},
    annotationsJson: payload.annotationsJson ?? { strokes: [], stickers: [] },
    jumpMarkersJson: payload.jumpMarkersJson ?? [],
    createdAt,
  };

  await storeShare(db, share, pdfBytes);

  return Response.json({ share }, { status: 201 });
}

export async function handleGetShareMeta(shareId: string, db: D1Database): Promise<Response> {
  const row = await db
    .prepare('SELECT id, meta_json FROM shares WHERE id = ?')
    .bind(shareId)
    .first<ShareRow>();
  if (!row) return Response.json({ error: 'Share not found' }, { status: 404 });
  return Response.json({ share: JSON.parse(row.meta_json) });
}

export async function handleGetSharePdf(shareId: string, db: D1Database): Promise<Response> {
  const kind = await db
    .prepare(
      "SELECT json_extract(meta_json, '$.kind') AS kind, json_extract(meta_json, '$.enc') AS enc FROM shares WHERE id = ?",
    )
    .bind(shareId)
    .first<{ kind: string | null; enc: string | null }>();
  if (kind?.enc === 'b64' && kind.kind === 'score') {
    return Response.json(
      { error: 'Update Folio (reload the page) to add this score.' },
      { status: 409 },
    );
  }
  if (kind?.kind === 'library') {
    return Response.json(
      { error: 'This is a set of scores. Update Folio (reload the page) to add it.' },
      { status: 409 },
    );
  }
  const rows = await db
    .prepare('SELECT data FROM share_pdf_chunks WHERE share_id = ? ORDER BY chunk_idx ASC')
    .bind(shareId)
    .all<{ data: number[] | ArrayBuffer }>();

  const chunks = rows.results ?? [];
  if (chunks.length === 0) {
    return Response.json({ error: 'Shared PDF not found' }, { status: 404 });
  }

  const parts = chunks.map((c) =>
    c.data instanceof ArrayBuffer ? new Uint8Array(c.data) : new Uint8Array(c.data),
  );
  const totalLen = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const combined = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) {
    combined.set(p, pos);
    pos += p.byteLength;
  }

  return new Response(combined, {
    status: 200,
    headers: { 'Content-Type': 'application/pdf' },
  });
}

export async function handleDismissShare(
  shareId: string,
  userId: string,
  db: D1Database,
): Promise<Response> {
  const row = await db
    .prepare('SELECT id FROM shares WHERE id = ? AND (to_user_id = ? OR from_user_id = ?)')
    .bind(shareId, userId, userId)
    .first();
  if (!row) {
    return Response.json({ error: 'Share not found or not authorized' }, { status: 404 });
  }

  await deleteShares(db, [shareId]);
  return Response.json({ ok: true });
}

// ── Sending to a friend: uploaded in parts ─────────────────────────────────
// A score or a whole library is sent as one file, uploaded in 1 MB parts and only shown to
// the friend once every part has arrived. Parts are stored as base64 text, one row each:
// D1's binding turns binary values into lists of numbers (one per byte) and JSON, which
// costs far more CPU than the free plan allows per request, while text passes straight
// through. Each upload or download of a part is a single query.

interface TransferMeta {
  id: string;
  /** 'library': several scores as a .foliolib. 'score': one PDF with its markings. */
  kind: 'library' | 'score';
  enc: 'b64';
  partBytes: number;
  pending?: boolean;
  fromUserId: string;
  fromDisplayName: string;
  toUserId: string | null;
  title: string;
  scoreCount: number;
  totalBytes: number;
  pageCount: number;
  composer: string;
  arranger: string;
  artist: string;
  tags: string[];
  layoutJson?: unknown;
  annotationsJson?: unknown;
  jumpMarkersJson?: unknown;
  /** Sent on from another share: the share whose parts this one uses. */
  dataId?: string;
  createdAt: number;
}

const b64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

/**
 * Removes shares. A file sent to several friends is stored once (the other copies name it in
 * `dataId`), so its parts are only removed once no share uses them any more.
 */
async function deleteShares(db: D1Database, ids: string[]): Promise<void> {
  for (const id of ids) {
    await db.batch([
      db
        .prepare(
          `DELETE FROM share_pdf_chunks
           WHERE share_id = (SELECT COALESCE(json_extract(meta_json, '$.dataId'), id) FROM shares WHERE id = ?1)
             AND NOT EXISTS (
               SELECT 1 FROM shares o
               WHERE o.id <> ?1
                 AND COALESCE(json_extract(o.meta_json, '$.dataId'), o.id) = share_pdf_chunks.share_id
             )`,
        )
        .bind(id),
      db.prepare('DELETE FROM shares WHERE id = ?').bind(id),
    ]);
  }
}

/** Drops uploads that never finished, and libraries that were never picked up. */
async function sweepTransfers(db: D1Database, now: number): Promise<void> {
  const stale = await db
    .prepare(
      `SELECT id FROM shares
       WHERE (json_extract(meta_json, '$.pending') IS NOT NULL AND created_at < ?)
          OR (json_extract(meta_json, '$.kind') = 'library' AND created_at < ?)`,
    )
    .bind(now - PACKAGE_UPLOAD_TTL_MS, now - PACKAGE_TTL_MS)
    .all<{ id: string }>();
  await deleteShares(
    db,
    (stale.results ?? []).map((r) => r.id),
  );
  // Pieces no share uses any more.
  await db
    .prepare(
      `DELETE FROM share_pdf_chunks WHERE share_id NOT IN (
         SELECT COALESCE(json_extract(meta_json, '$.dataId'), id) FROM shares
       )`,
    )
    .run();
}

async function loadTransfer(db: D1Database, id: string): Promise<TransferMeta | null> {
  const row = await db
    .prepare('SELECT meta_json FROM shares WHERE id = ?')
    .bind(id)
    .first<{ meta_json: string }>();
  if (!row) return null;
  try {
    const meta = JSON.parse(row.meta_json) as TransferMeta;
    return meta.enc === 'b64' ? meta : null;
  } catch {
    return null;
  }
}

const UPDATE_FOLIO = 'Update Folio (reload the page) to send this.';

/** POST /api/packages: starts sending a score or a set of scores. */
export async function handleCreatePackage(req: Request, db: D1Database): Promise<Response> {
  const body = (await req.json()) as Partial<TransferMeta>;
  // Copies of Folio from before parts were sent as text.
  if (body.enc !== 'b64') return Response.json({ error: UPDATE_FOLIO }, { status: 409 });
  const kind = body.kind === 'score' ? 'score' : 'library';
  const fromUserId = String(body.fromUserId ?? '').trim();
  const toUserId = typeof body.toUserId === 'string' ? body.toUserId.trim() : '';
  const totalBytes = Math.floor(Number(body.totalBytes));
  const scoreCount = kind === 'score' ? 1 : Math.max(1, Math.floor(Number(body.scoreCount)) || 1);
  if (!fromUserId || (kind === 'library' && !toUserId)) {
    return Response.json({ error: 'Missing sender or friend' }, { status: 400 });
  }
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    return Response.json({ error: 'Nothing to send' }, { status: 400 });
  }
  if (totalBytes > MAX_PACKAGE_BYTES) {
    return Response.json(
      {
        error: `That's ${Math.round(totalBytes / 1048576)} MB, more than the ${MAX_PACKAGE_BYTES / 1048576} MB Folio can send at once. Send fewer scores at a time, or save it as a file.`,
      },
      { status: 413 },
    );
  }
  if (toUserId) {
    const friendship = await db
      .prepare('SELECT 1 AS ok FROM friendships WHERE user_id = ? AND friend_id = ?')
      .bind(fromUserId, toUserId)
      .first();
    if (!friendship) {
      return Response.json({ error: 'You can only send scores to your friends' }, { status: 403 });
    }
  }

  const now = Date.now();
  await sweepTransfers(db, now);
  // Rows are at most one part of text, or a 512 KB chunk from older shares. (A file sent on
  // to more friends can outlive the share it was first sent with: its parts count as text.)
  const stored = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN s.id IS NULL OR json_extract(s.meta_json, '$.enc') = 'b64' THEN ? ELSE ? END), 0) AS bytes
       FROM share_pdf_chunks c LEFT JOIN shares s ON s.id = c.share_id`,
    )
    .bind(b64Length(TRANSFER_PART_BYTES), PDF_CHUNK_BYTES)
    .first<{ bytes: number }>();
  if ((stored?.bytes ?? 0) + b64Length(totalBytes) > SHARE_STORE_BUDGET_BYTES) {
    return Response.json(
      {
        error:
          "Folio's sharing space is full at the moment. Try again later, send fewer scores, or save them as a file.",
      },
      { status: 507 },
    );
  }

  const str = (v: unknown) => String(v ?? '').trim();
  const meta: TransferMeta = {
    id: crypto.randomUUID(),
    kind,
    enc: 'b64',
    partBytes: TRANSFER_PART_BYTES,
    pending: true,
    fromUserId,
    fromDisplayName: str(body.fromDisplayName) || 'Folio Musician',
    toUserId: toUserId || null,
    title: str(body.title) || (kind === 'score' ? 'Shared Score' : `${scoreCount} scores`),
    scoreCount,
    totalBytes,
    pageCount: Math.max(0, Math.floor(Number(body.pageCount)) || 0),
    composer: kind === 'score' ? str(body.composer) : '',
    arranger: kind === 'score' ? str(body.arranger) : '',
    artist: kind === 'score' ? str(body.artist) : '',
    tags: kind === 'score' && Array.isArray(body.tags) ? body.tags.map(String).slice(0, 50) : [],
    createdAt: now,
  };
  if (kind === 'score') {
    meta.layoutJson = body.layoutJson ?? {};
    meta.annotationsJson = body.annotationsJson ?? { strokes: [], stickers: [] };
    meta.jumpMarkersJson = body.jumpMarkersJson ?? [];
  }
  await db
    .prepare(
      'INSERT INTO shares (id, from_user_id, from_display_name, to_user_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(meta.id, fromUserId, meta.fromDisplayName, meta.toUserId, JSON.stringify(meta), now)
    .run();

  return Response.json({ id: meta.id, partBytes: TRANSFER_PART_BYTES }, { status: 201 });
}

/**
 * POST /api/packages/:id/parts/:n?userId=: one part, as base64 text. Sending a part again
 * replaces it. One query: it only stores the part while the upload is still waiting, belongs
 * to this sender and the text is exactly the right length, so a part that lands after a
 * cancel leaves nothing behind.
 */
export async function handleUploadPackagePart(
  id: string,
  part: number,
  userId: string,
  req: Request,
  db: D1Database,
): Promise<Response> {
  if (!Number.isInteger(part) || part < 0 || !userId) {
    return Response.json({ error: 'Part out of range' }, { status: 400 });
  }
  const text = await req.text();
  if (!text || text.length > b64Length(TRANSFER_PART_BYTES)) {
    return Response.json({ error: 'Part is the wrong size' }, { status: 400 });
  }
  const res = await db
    .prepare(
      `INSERT OR REPLACE INTO share_pdf_chunks (share_id, chunk_idx, data)
       SELECT ?1, ?2, ?3 FROM shares
       WHERE id = ?1 AND from_user_id = ?4
         AND json_extract(meta_json, '$.pending') IS NOT NULL
         AND json_extract(meta_json, '$.enc') = 'b64'
         AND CAST(?2 AS INTEGER) * json_extract(meta_json, '$.partBytes') < json_extract(meta_json, '$.totalBytes')
         AND length(?3) = (CAST(MIN(json_extract(meta_json, '$.partBytes'),
                                    json_extract(meta_json, '$.totalBytes') - CAST(?2 AS INTEGER) * json_extract(meta_json, '$.partBytes')) AS INTEGER) + 2) / 3 * 4`,
    )
    .bind(id, part, text, userId)
    .run();
  if (!res.meta.changes) {
    return Response.json(
      { error: 'This upload was cancelled or has expired, or a part arrived damaged' },
      { status: 404 },
    );
  }
  return new Response(null, { status: 204 });
}

/** POST /api/packages/:id/complete?userId=: checks every part arrived, then delivers it. */
export async function handleCompletePackage(
  id: string,
  userId: string,
  db: D1Database,
): Promise<Response> {
  const meta = await loadTransfer(db, id);
  if (!meta || meta.fromUserId !== userId) {
    return Response.json({ error: 'Upload not found' }, { status: 404 });
  }
  if (!meta.pending) return Response.json({ share: meta });

  // Every part's length was checked as it arrived, so counting them is enough.
  const parts = Math.ceil(meta.totalBytes / meta.partBytes);
  const got = await db
    .prepare('SELECT COUNT(*) AS n FROM share_pdf_chunks WHERE share_id = ?')
    .bind(id)
    .first<{ n: number }>();
  if ((got?.n ?? 0) !== parts) {
    return Response.json(
      { error: `Only ${got?.n ?? 0} of ${parts} parts arrived` },
      { status: 409 },
    );
  }

  const now = Date.now();
  const done: TransferMeta = { ...meta, createdAt: now };
  delete done.pending;
  await db
    .prepare('UPDATE shares SET meta_json = ?, created_at = ? WHERE id = ?')
    .bind(JSON.stringify(done), now, id)
    .run();
  return Response.json({ share: done });
}

/** GET /api/packages/:id/parts/:n: one part of a finished upload, as base64 text. */
export async function handleGetPackagePart(
  id: string,
  part: number,
  db: D1Database,
): Promise<Response> {
  if (!Number.isInteger(part) || part < 0) {
    return Response.json({ error: 'Part out of range' }, { status: 400 });
  }
  const row = await db
    .prepare(
      `SELECT c.data AS data FROM shares s
       JOIN share_pdf_chunks c ON c.share_id = COALESCE(json_extract(s.meta_json, '$.dataId'), s.id)
       WHERE s.id = ? AND c.chunk_idx = ?
         AND json_extract(s.meta_json, '$.pending') IS NULL
         AND json_extract(s.meta_json, '$.enc') = 'b64'`,
    )
    .bind(id, part)
    .first<{ data: string }>();
  if (!row || typeof row.data !== 'string') {
    return Response.json({ error: 'These scores are no longer waiting' }, { status: 404 });
  }
  return new Response(row.data, {
    status: 200,
    // Parts never change once sent, so a repeat download can come from the browser's cache.
    headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'private, max-age=86400, immutable' },
  });
}

/**
 * POST /api/packages/:id/forward: sends a finished upload on to more friends (or, for one
 * score, to a new Share ID with `null`) without uploading it again. Body:
 * `{ userId, toUserIds: (string | null)[] }`, up to 50 at a time.
 */
export async function handleForwardPackage(
  id: string,
  req: Request,
  db: D1Database,
): Promise<Response> {
  const body = (await req.json()) as { userId?: string; toUserIds?: unknown };
  const userId = String(body.userId ?? '').trim();
  const wanted = Array.isArray(body.toUserIds) ? body.toUserIds : [];
  if (!userId || wanted.length === 0 || wanted.length > 50) {
    return Response.json({ error: 'Say who to send it to (up to 50 at a time)' }, { status: 400 });
  }
  // The first friend may already have added it and cleared it from their inbox: any share
  // still using the same stored file will do.
  const row = await db
    .prepare(
      `SELECT meta_json FROM shares
       WHERE from_user_id = ?2 AND (id = ?1 OR json_extract(meta_json, '$.dataId') = ?1)
         AND json_extract(meta_json, '$.pending') IS NULL AND json_extract(meta_json, '$.enc') = 'b64'
       LIMIT 1`,
    )
    .bind(id, userId)
    .first<{ meta_json: string }>();
  let meta: TransferMeta | null = null;
  try {
    meta = row ? (JSON.parse(row.meta_json) as TransferMeta) : null;
  } catch {
    meta = null;
  }
  if (!meta) {
    return Response.json({ error: 'That upload is no longer waiting' }, { status: 404 });
  }

  const friendIds = [
    ...new Set(wanted.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim())),
  ];
  const withNull = wanted.some((v) => v === null) && meta.kind === 'score';
  let allowed = new Set<string>();
  if (friendIds.length > 0) {
    const rows = await db
      .prepare(
        `SELECT friend_id FROM friendships WHERE user_id = ? AND friend_id IN (${friendIds.map(() => '?').join(',')})`,
      )
      .bind(userId, ...friendIds)
      .all<{ friend_id: string }>();
    allowed = new Set((rows.results ?? []).map((r) => r.friend_id));
  }
  const targets: Array<string | null> = [...friendIds.filter((f) => allowed.has(f))];
  if (withNull) targets.push(null);
  if (targets.length === 0) {
    return Response.json({ error: 'You can only send scores to your friends' }, { status: 403 });
  }

  const now = Date.now();
  const dataId = meta.dataId ?? meta.id;
  const shares = targets.map((toUserId) => ({
    ...meta,
    id: crypto.randomUUID(),
    toUserId,
    dataId,
    createdAt: now,
  }));
  await db.batch(
    shares.map((s) =>
      db
        .prepare(
          'INSERT INTO shares (id, from_user_id, from_display_name, to_user_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(s.id, userId, s.fromDisplayName, s.toUserId, JSON.stringify(s), now),
    ),
  );
  // The parts may have gone between the check above and now (the first share was removed and
  // nothing else used them): then these shares are useless, so take them back.
  const still = await db
    .prepare('SELECT 1 AS ok FROM share_pdf_chunks WHERE share_id = ? LIMIT 1')
    .bind(dataId)
    .first();
  if (!still) {
    await deleteShares(db, shares.map((s) => s.id));
    return Response.json({ error: 'That upload is no longer waiting' }, { status: 404 });
  }
  return Response.json({ shares: shares.map(({ dataId: _d, ...s }) => s) }, { status: 201 });
}

// ── Share-sheet drop box ──────────────────────────────────────────────────
// iPadOS doesn't let web apps appear in the share sheet, so an Apple Shortcut posts the file
// here instead. Each device has a random drop key (the URL is the secret); Folio picks up
// what's waiting whenever it's open and imports it.

const DROP_KEY_RE = /^[A-Za-z0-9_-]{20,64}$/;
const dropOwner = (key: string) => `drop:${key}`;

function titleFromFilename(name: string): string {
  const base = name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  const cleaned = base.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || 'Shared Score';
}

function findPdfHeaderOffset(bytes: Uint8Array): number {
  const limit = Math.min(bytes.byteLength - 4, 1024);
  for (let i = 0; i <= limit; i++) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46
    ) {
      return i;
    }
  }
  return -1;
}

function sniffKind(bytes: Uint8Array): { kind: 'pdf' | 'image'; sliceOffset: number } | null {
  const b = bytes;
  if (b.byteLength < 12) return null;
  const pdfOff = findPdfHeaderOffset(b);
  if (pdfOff >= 0) return { kind: 'pdf', sliceOffset: pdfOff };
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { kind: 'image', sliceOffset: 0 }; // PNG
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return { kind: 'image', sliceOffset: 0 }; // JPEG
  }
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57) {
    return { kind: 'image', sliceOffset: 0 }; // WEBP
  }
  return null;
}

function extractHttpUrl(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0 || bytes.byteLength > 4096) return null;
  const text = new TextDecoder().decode(bytes).trim();
  const match = text.match(/https?:\/\/[^\s<>"'()]+/i);
  if (!match) return null;
  try {
    const parsed = new URL(match[0]);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/** POST /api/drop/:key: a PDF or image as a form file field, raw request body, or a shared URL. */
export async function handleDropUpload(key: string, req: Request, db: D1Database): Promise<Response> {
  if (!DROP_KEY_RE.test(key)) {
    return new Response('This Folio link is not valid. Copy it again from Folio.', { status: 400 });
  }

  let bytes: Uint8Array = new Uint8Array(0);
  let name = req.headers.get('X-Folio-Name') ?? new URL(req.url).searchParams.get('name') ?? '';
  let receivedMime = req.headers.get('Content-Type') ?? '';

  if (receivedMime.toLowerCase().startsWith('multipart/form-data')) {
    const form = await req.formData();
    let fallbackBytes: Uint8Array | null = null;
    let fallbackName = '';
    let fallbackMime = '';
    let foundUrl: string | null = null;

    for (const value of form.values()) {
      if (typeof value === 'string') {
        if (!foundUrl) {
          foundUrl = extractHttpUrl(new TextEncoder().encode(value));
        }
        continue;
      }
      const file = value as File;
      const buf = new Uint8Array(await file.arrayBuffer());
      if (sniffKind(buf)) {
        bytes = buf;
        name = name || file.name;
        receivedMime = file.type || receivedMime;
        break;
      }
      if (!fallbackBytes || buf.byteLength > fallbackBytes.byteLength) {
        fallbackBytes = buf;
        fallbackName = file.name;
        fallbackMime = file.type || '';
      }
    }

    if (bytes.byteLength === 0 && fallbackBytes) {
      bytes = fallbackBytes;
      name = name || fallbackName;
      receivedMime = fallbackMime || receivedMime;
    }
    if (bytes.byteLength === 0 && foundUrl) {
      bytes = new TextEncoder().encode(foundUrl);
      receivedMime = 'text/uri-list';
    }
    if (bytes.byteLength === 0) {
      return new Response('No file was attached.', { status: 400 });
    }
  } else {
    bytes = new Uint8Array(await req.arrayBuffer());
  }

  if (bytes.byteLength === 0) return new Response('The file was empty.', { status: 400 });
  if (bytes.byteLength > MAX_SHARE_PDF_BYTES) {
    return new Response('That file is over 20 MB, too big to send to Folio this way.', { status: 413 });
  }

  let detected = sniffKind(bytes);

  // If iPadOS Share Sheet passed a URL (e.g. a PDF open in Safari), fetch the file automatically
  if (!detected) {
    const sharedUrl = extractHttpUrl(bytes);
    if (sharedUrl) {
      try {
        const fetched = await fetch(sharedUrl, {
          redirect: 'follow',
          headers: { 'User-Agent': 'Folio-SheetMusic/1.0' },
        });
        if (fetched.ok) {
          const fetchedBuf = new Uint8Array(await fetched.arrayBuffer());
          if (fetchedBuf.byteLength > 0 && fetchedBuf.byteLength <= MAX_SHARE_PDF_BYTES) {
            const fetchedKind = sniffKind(fetchedBuf);
            if (fetchedKind) {
              bytes = fetchedBuf;
              detected = fetchedKind;
              const disp = fetched.headers.get('content-disposition') ?? '';
              const dispMatch =
                disp.match(/filename\*=UTF-8''([^;\r\n]+)/i) ??
                disp.match(/filename="?([^";\r\n]+)"?/i);
              const urlPath = new URL(fetched.url || sharedUrl).pathname;
              const urlSeg = decodeURIComponent(urlPath.split('/').pop() ?? '');
              const fetchedName = dispMatch
                ? decodeURIComponent(dispMatch[1].trim())
                : urlSeg;
              const genericName =
                !name || /^(html\s*text|text|url|file|document|untitled)(\.[^.]+)?$/i.test(name.trim());
              if (fetchedName && (genericName || /\.html?$/i.test(name.trim()))) {
                name = fetchedName;
              }
            }
          }
        }
      } catch {
        // Fall through to helpful error below
      }
    }
  }

  if (!detected) {
    const preview = new TextDecoder()
      .decode(bytes.slice(0, 64))
      .replace(/[^\x20-\x7e]+/g, ' ')
      .trim()
      .slice(0, 48);
    const detail = [
      receivedMime ? receivedMime.split(';')[0] : 'unknown type',
      `${bytes.byteLength} B`,
      preview ? `"${preview}"` : '',
    ]
      .filter(Boolean)
      .join(', ');
    return new Response(
      `Folio received ${detail} instead of a PDF/image. In Shortcuts, set Request Body to File (Shortcut Input).`,
      { status: 415, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
    );
  }

  if (detected.sliceOffset > 0) {
    bytes = bytes.slice(detected.sliceOffset);
  }

  const createdAt = Date.now();
  const share = {
    id: crypto.randomUUID(),
    fromUserId: 'share-sheet',
    fromDisplayName: 'Share sheet',
    toUserId: dropOwner(key),
    title: titleFromFilename(name),
    composer: '',
    arranger: '',
    artist: '',
    tags: [] as string[],
    pageCount: 1,
    layoutJson: {},
    annotationsJson: { strokes: [], stickers: [] },
    jumpMarkersJson: [],
    createdAt,
  };
  await storeShare(db, share, bytes);

  return new Response(`Sent "${share.title}" to Folio. Open Folio to see it in your library.`, {
    status: 201,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/** GET /api/drop/:key: what's waiting to be imported (oldest first). */
export async function handleListDrops(key: string, db: D1Database): Promise<Response> {
  if (!DROP_KEY_RE.test(key)) return Response.json({ error: 'Invalid drop key' }, { status: 400 });
  const rows = await db
    .prepare('SELECT id, meta_json FROM shares WHERE to_user_id = ? ORDER BY created_at ASC LIMIT 20')
    .bind(dropOwner(key))
    .all<ShareRow>();
  const drops = (rows.results ?? [])
    .map((r) => {
      try {
        return JSON.parse(r.meta_json);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  return Response.json({ drops });
}

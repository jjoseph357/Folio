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

function toFriendView(row: ProfileRow, now: number) {
  const online = now - row.last_seen_at <= ONLINE_WINDOW_MS;
  let currentlyPlaying: PlayingStatus | null = null;
  if (online && row.playing_json) {
    try {
      currentlyPlaying = JSON.parse(row.playing_json) as PlayingStatus;
    } catch {
      currentlyPlaying = null;
    }
  }
  return {
    userId: row.user_id,
    displayName: row.display_name,
    instrument: row.instrument,
    friendCode: row.friend_code,
    online,
    currentlyPlaying,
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

export async function handleListFriends(userId: string, db: D1Database): Promise<Response> {
  const uid = userId.trim();
  if (!uid) return Response.json({ friends: [], inbox: [] });

  const now = Date.now();
  // Heartbeat: keep caller marked online whenever they poll friends/inbox
  await db
    .prepare('UPDATE profiles SET last_seen_at = ? WHERE user_id = ?')
    .bind(now, uid)
    .run();

  const friendRows = await db
    .prepare(
      `SELECT p.user_id, p.display_name, p.instrument, p.friend_code, p.last_seen_at, p.playing_json
       FROM friendships f
       JOIN profiles p ON p.user_id = f.friend_id
       WHERE f.user_id = ?
       ORDER BY p.display_name COLLATE NOCASE ASC`,
    )
    .bind(uid)
    .all<ProfileRow>();

  const shareRows = await db
    .prepare('SELECT id, meta_json FROM shares WHERE to_user_id = ? ORDER BY created_at DESC LIMIT 50')
    .bind(uid)
    .all<ShareRow>();

  const friends = (friendRows.results ?? []).map((r) => toFriendView(r, now));
  const inbox = (shareRows.results ?? [])
    .map((r) => {
      try {
        return JSON.parse(r.meta_json);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  return Response.json({ friends, inbox });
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

export async function handleUpdatePresence(req: Request, db: D1Database): Promise<Response> {
  const body = (await req.json()) as {
    userId?: string;
    currentlyPlaying?: PlayingStatus | null;
  };
  const userId = (body.userId ?? '').trim();
  if (!userId) return new Response(null, { status: 204 });

  const now = Date.now();
  const playingJson = body.currentlyPlaying ? JSON.stringify(body.currentlyPlaying) : null;

  await db
    .prepare('UPDATE profiles SET last_seen_at = ?, playing_json = ? WHERE user_id = ?')
    .bind(now, playingJson, userId)
    .run();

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

  await db.batch([
    db.prepare('DELETE FROM share_pdf_chunks WHERE share_id = ?').bind(shareId),
    db.prepare('DELETE FROM shares WHERE id = ?').bind(shareId),
  ]);
  return Response.json({ ok: true });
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

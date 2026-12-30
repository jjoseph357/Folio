// Stand-ins for the parts of the Dropbox and Google Drive web APIs that sync uses, kept in
// memory. Used by the unit tests and by the end-to-end browser test, so no test ever talks
// to a real account. No imports and no TS-only syntax, so Node can load it as it is.

export interface FakeRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Uint8Array | null;
}

export interface FakeResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function json(status: number, value: unknown, headers: Record<string, string> = {}): FakeResponse {
  return {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: enc.encode(JSON.stringify(value)),
  };
}

function lowerHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v;
  return out;
}

function bearer(h: Record<string, string>): string {
  return (lowerHeaders(h).authorization ?? '').replace(/^Bearer\s+/i, '');
}

/** Turns a fake into a `fetch` for tests run in Node. */
export function fakeFetch(handler: { handle(req: FakeRequest): FakeResponse | null }) {
  return async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v;
    });
    let body: Uint8Array | null = null;
    if (init.body instanceof Blob) {
      body = new Uint8Array(await init.body.arrayBuffer());
      if (init.body.type && !headers['content-type']) headers['content-type'] = init.body.type;
    } else if (typeof init.body === 'string') body = enc.encode(init.body);
    else if (init.body instanceof Uint8Array) body = init.body;
    const res = handler.handle({ method: (init.method ?? 'GET').toUpperCase(), url, headers, body });
    if (!res) throw new TypeError(`Failed to fetch ${url}`);
    const copy = new Uint8Array(res.body.byteLength);
    copy.set(res.body);
    return new Response(res.status === 204 ? null : copy.buffer, {
      status: res.status,
      headers: res.headers,
    });
  };
}

// ── Dropbox ─────────────────────────────────────────────────────────────────────

interface DbxFile {
  path: string;
  bytes: Uint8Array;
  rev: string;
  modified: number;
}

export class FakeDropbox {
  files = new Map<string, DbxFile>();
  tokens = new Set<string>(['dbx-token']);
  refreshTokens = new Set<string>(['dbx-refresh']);
  requests: string[] = [];
  pageSize = 2000;
  clock = Date.UTC(2026, 0, 1);
  /** Checks a PKCE verifier against the challenge (SHA-256 needs a crypto library). */
  verifyPkce: ((verifier: string, challenge: string) => boolean) | null = null;
  private codes = new Map<string, { challenge: string; clientId: string; redirectUri: string }>();
  private revN = 0;
  private tokenN = 0;

  handle(req: FakeRequest): FakeResponse | null {
    const u = new URL(req.url);
    const host = u.hostname;
    if (host === 'www.dropbox.com' && u.pathname === '/oauth2/authorize') {
      // The user says yes straight away.
      this.requests.push(`GET /oauth2/authorize`);
      const code = `code-${++this.tokenN}`;
      const redirectUri = u.searchParams.get('redirect_uri') ?? '';
      this.codes.set(code, {
        challenge: u.searchParams.get('code_challenge') ?? '',
        clientId: u.searchParams.get('client_id') ?? '',
        redirectUri,
      });
      const back = new URL(redirectUri);
      back.searchParams.set('code', code);
      back.searchParams.set('state', u.searchParams.get('state') ?? '');
      return { status: 302, headers: { Location: back.href }, body: new Uint8Array() };
    }
    if (host !== 'api.dropboxapi.com' && host !== 'content.dropboxapi.com') return null;
    this.requests.push(`${req.method} ${u.pathname}`);
    this.clock += 1000;

    if (u.pathname === '/oauth2/token') {
      const form = new URLSearchParams(req.body ? dec.decode(req.body) : '');
      if (form.get('grant_type') === 'authorization_code') {
        const pending = this.codes.get(form.get('code') ?? '');
        this.codes.delete(form.get('code') ?? '');
        const ok =
          pending &&
          pending.clientId === form.get('client_id') &&
          pending.redirectUri === form.get('redirect_uri') &&
          (!this.verifyPkce || this.verifyPkce(form.get('code_verifier') ?? '', pending.challenge));
        if (!ok) return json(400, { error: 'invalid_grant' });
        const token = `dbx-token-${++this.tokenN}`;
        const refresh = `dbx-refresh-${this.tokenN}`;
        this.tokens.add(token);
        this.refreshTokens.add(refresh);
        return json(200, {
          access_token: token,
          refresh_token: refresh,
          expires_in: 14400,
          token_type: 'bearer',
        });
      }
      if (form.get('grant_type') === 'refresh_token' && this.refreshTokens.has(form.get('refresh_token') ?? '')) {
        const token = `dbx-token-${++this.tokenN}`;
        this.tokens.add(token);
        return json(200, { access_token: token, expires_in: 14400, token_type: 'bearer' });
      }
      return json(400, { error: 'invalid_grant' });
    }
    if (!this.tokens.has(bearer(req.headers))) {
      return json(401, { error_summary: 'expired_access_token/', error: { '.tag': 'expired_access_token' } });
    }

    const h = lowerHeaders(req.headers);
    const arg = h['dropbox-api-arg'] ? JSON.parse(h['dropbox-api-arg']) : null;
    const body = req.body ? dec.decode(req.body) : '';
    const key = (p: string) => p.toLowerCase();

    switch (u.pathname) {
      case '/2/users/get_current_account':
        return json(200, { name: { display_name: 'Test Player' }, email: 'player@example.test' });
      case '/2/files/download': {
        const f = this.files.get(key(arg.path));
        if (!f) return json(409, { error_summary: 'path/not_found/..' });
        return {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Dropbox-API-Result': JSON.stringify({ name: f.path.split('/').pop(), rev: f.rev }),
          },
          body: f.bytes,
        };
      }
      case '/2/files/upload': {
        const existing = this.files.get(key(arg.path));
        const mode = arg.mode?.['.tag'] ?? 'add';
        if (mode === 'add' && existing) return json(409, { error_summary: 'path/conflict/file/..' });
        if (mode === 'update' && (!existing || existing.rev !== arg.mode.update)) {
          return json(409, { error_summary: 'path/conflict/file/..' });
        }
        const file: DbxFile = {
          path: arg.path,
          bytes: req.body ?? new Uint8Array(),
          rev: `r${(++this.revN).toString(16).padStart(9, '0')}`,
          modified: this.clock,
        };
        this.files.set(key(arg.path), file);
        return json(200, {
          name: arg.path.split('/').pop(),
          rev: file.rev,
          server_modified: new Date(file.modified).toISOString(),
        });
      }
      case '/2/files/get_metadata': {
        const { path } = JSON.parse(body) as { path: string };
        const f = this.files.get(key(path));
        if (!f) return json(409, { error_summary: 'path/not_found/..' });
        return json(200, { '.tag': 'file', name: f.path.split('/').pop(), rev: f.rev });
      }
      case '/2/files/delete_v2': {
        const { path } = JSON.parse(body) as { path: string };
        if (!this.files.delete(key(path))) return json(409, { error_summary: 'path_lookup/not_found/..' });
        return json(200, { metadata: { name: path.split('/').pop() } });
      }
      case '/2/files/list_folder':
      case '/2/files/list_folder/continue': {
        const parsed = JSON.parse(body) as { path?: string; cursor?: string; limit?: number };
        const [folder, start] = parsed.cursor
          ? (JSON.parse(parsed.cursor) as [string, number])
          : [parsed.path ?? '', 0];
        const prefix = `${key(folder)}/`;
        const children = [...this.files.values()]
          .filter((f) => key(f.path).startsWith(prefix) && !key(f.path).slice(prefix.length).includes('/'))
          .sort((a, b) => a.path.localeCompare(b.path));
        if (children.length === 0 && start === 0 && folder !== '') {
          return json(409, { error_summary: 'path/not_found/..' });
        }
        const size = Math.min(this.pageSize, parsed.limit ?? this.pageSize);
        const page = children.slice(start, start + size);
        return json(200, {
          entries: page.map((f) => ({
            '.tag': 'file',
            name: f.path.split('/').pop(),
            size: f.bytes.length,
            server_modified: new Date(f.modified).toISOString(),
          })),
          cursor: JSON.stringify([folder, start + size]),
          has_more: start + size < children.length,
        });
      }
    }
    return json(400, { error_summary: `unknown endpoint ${u.pathname}` });
  }

  names(): string[] {
    return [...this.files.values()].map((f) => f.path).sort();
  }
}

// ── Google Drive ────────────────────────────────────────────────────────────────

interface DriveFileRec {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  bytes: Uint8Array;
  version: number;
  createdTime: number;
  modifiedTime: number;
}

export class FakeDrive {
  files = new Map<string, DriveFileRec>();
  tokens = new Set<string>(['drive-token']);
  requests: string[] = [];
  pageSize = 1000;
  clock = Date.UTC(2026, 0, 1);
  /** The connection drops while the content of these files is on its way. */
  dropUpload: ((name: string) => boolean) | null = null;
  private idN = 0;

  handle(req: FakeRequest): FakeResponse | null {
    const u = new URL(req.url);
    if (u.hostname !== 'www.googleapis.com') return null;
    if (!u.pathname.startsWith('/drive/v3/files') && !u.pathname.startsWith('/upload/drive/v3/files')) {
      return null;
    }
    this.requests.push(`${req.method} ${u.pathname}`);
    this.clock += 1000;
    if (!this.tokens.has(bearer(req.headers))) {
      return json(401, { error: { code: 401, message: 'Invalid Credentials' } });
    }
    const upload = u.pathname.startsWith('/upload/');
    const rest = u.pathname.replace(/^\/(upload\/)?drive\/v3\/files\/?/, '');
    const id = rest ? decodeURIComponent(rest) : '';

    if (!id && req.method === 'GET') return this.list(u);
    if (!id && req.method === 'POST' && !upload) {
      const meta = JSON.parse(req.body ? dec.decode(req.body) : '{}') as {
        name: string;
        mimeType?: string;
        parents?: string[];
      };
      const f: DriveFileRec = {
        id: `f${++this.idN}`,
        name: meta.name,
        mimeType: meta.mimeType ?? 'application/octet-stream',
        parents: meta.parents ?? ['root'],
        bytes: new Uint8Array(),
        version: 1,
        createdTime: this.clock,
        modifiedTime: this.clock,
      };
      this.files.set(f.id, f);
      return json(200, this.meta(f));
    }
    const f = this.files.get(id);
    if (!f) return json(404, { error: { code: 404, message: 'File not found' } });
    if (req.method === 'GET') {
      if (u.searchParams.get('alt') === 'media') {
        return { status: 200, headers: { 'Content-Type': f.mimeType }, body: f.bytes };
      }
      return json(200, this.meta(f));
    }
    if (req.method === 'PATCH' && upload) {
      if (this.dropUpload?.(f.name)) return null;
      f.bytes = req.body ?? new Uint8Array();
      f.version += 1;
      f.modifiedTime = this.clock;
      return json(200, this.meta(f));
    }
    if (req.method === 'DELETE') {
      this.files.delete(id);
      return { status: 204, headers: {}, body: new Uint8Array() };
    }
    return json(400, { error: { message: 'unsupported' } });
  }

  private meta(f: DriveFileRec) {
    return {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      parents: f.parents,
      version: String(f.version),
      ...(f.mimeType.includes('google-apps') ? {} : { size: String(f.bytes.length) }),
      modifiedTime: new Date(f.modifiedTime).toISOString(),
    };
  }

  /** Understands the few queries sync makes: by name/type/parent, trashed = false. */
  private list(u: URL): FakeResponse {
    const q = u.searchParams.get('q') ?? '';
    const name = /name = '((?:[^'\\]|\\.)*)'/.exec(q)?.[1];
    const mime = /mimeType = '([^']*)'/.exec(q)?.[1];
    const parent = /'([^']*)' in parents/.exec(q)?.[1];
    let matches = [...this.files.values()].filter(
      (f) =>
        (name === undefined || f.name === name) &&
        (mime === undefined || f.mimeType === mime) &&
        (parent === undefined || f.parents.includes(parent)),
    );
    matches = matches.sort((a, b) => a.createdTime - b.createdTime || a.id.localeCompare(b.id));
    const size = Math.min(this.pageSize, Number(u.searchParams.get('pageSize')) || 100);
    const start = Number(u.searchParams.get('pageToken') ?? 0) || 0;
    const page = matches.slice(start, start + size);
    return json(200, {
      files: page.map((f) => this.meta(f)),
      ...(start + size < matches.length ? { nextPageToken: String(start + size) } : {}),
    });
  }

  names(): string[] {
    return [...this.files.values()].map((f) => f.name).sort();
  }
}

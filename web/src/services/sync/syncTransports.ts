// The two places sync can keep a library: a "Folio Sync" folder in the user's own Dropbox or
// Google Drive. Folio's server stores none of it. Each transport is made for one sync run:
// it keeps a small index of the folder so it doesn't ask for it twice.
//
// Layout:
//   Dropbox      /Folio Sync/manifest.json, /Folio Sync/scores/s-<id>.json, /Folio Sync/pdfs/pdf-<hash>.pdf
//   Google Drive one flat "Folio Sync" folder with the same file names (Drive has no paths)

import { dropStaleToken, getFreshToken, hasLastingSignIn, type CloudProvider } from '../cloudStorage';
import {
  MANIFEST_FILE,
  SYNC_FOLDER,
  parseManifest,
  pdfFileName,
  scoreFileName,
  type ScoreFile,
  type SyncManifest,
} from './syncCore';
import { SyncAuthError, SyncConflictError, type CloudPdf, type SyncTransport } from './syncEngine';

type Fetch = typeof fetch;

/** Fetch with a fresh token, one renewal on 401 (lasting sign-ins), and a few retries when busy. */
function makeAuthedFetch(provider: CloudProvider, doFetch: Fetch, signal?: AbortSignal) {
  return async function authed(url: string, init: RequestInit = {}): Promise<Response> {
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      const token = await getFreshToken(provider);
      if (!token) throw new SyncAuthError('Sign in again to keep syncing');
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${token}`);
      const res = await doFetch(url, { ...init, headers, signal });
      if (res.status === 401) {
        dropStaleToken(provider);
        if (!renewed && hasLastingSignIn(provider)) {
          renewed = true;
          continue;
        }
        throw new SyncAuthError('Sign in again to keep syncing');
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        const wait = Number(res.headers.get('Retry-After')) || 0;
        await sleep(Math.min(30_000, wait > 0 ? wait * 1000 : 500 * 2 ** attempt), signal);
        continue;
      }
      return res;
    }
  };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

async function failure(res: Response, what: string): Promise<Error> {
  let detail = '';
  try {
    detail = (await res.text()).slice(0, 200);
  } catch {
    // Ignore
  }
  return new Error(`${what} failed (${res.status})${detail ? `: ${detail}` : ''}`);
}

function jsonBody(value: unknown): Blob {
  return new Blob([JSON.stringify(value)], { type: 'application/json' });
}

function bytesBody(bytes: Uint8Array, type: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type });
}

// ── Dropbox ─────────────────────────────────────────────────────────────────────

const DBX_ROOT = `/${SYNC_FOLDER}`;
const DBX_CONTENT = 'https://content.dropboxapi.com/2/files';
const DBX_API = 'https://api.dropboxapi.com/2/files';

/** Dropbox-API-Arg is an HTTP header, so anything outside ASCII must be \u-escaped. */
function dropboxArg(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function isNotFound(text: string): boolean {
  return text.includes('not_found');
}

export function dropboxTransport(opts: { fetch?: Fetch; signal?: AbortSignal } = {}): SyncTransport {
  const authed = makeAuthedFetch('dropbox', opts.fetch ?? fetch.bind(globalThis), opts.signal);

  async function download(path: string): Promise<{ bytes: Uint8Array; rev: string } | null> {
    const res = await authed(`${DBX_CONTENT}/download`, {
      method: 'POST',
      headers: { 'Dropbox-API-Arg': dropboxArg({ path }) },
    });
    if (res.status === 409) {
      const text = await res.text();
      if (isNotFound(text)) return null;
      throw new Error(`Dropbox download failed: ${text.slice(0, 200)}`);
    }
    if (!res.ok) throw await failure(res, 'Dropbox download');
    let rev = '';
    try {
      rev = (JSON.parse(res.headers.get('Dropbox-API-Result') ?? '{}') as { rev?: string }).rev ?? '';
    } catch {
      // Ignore
    }
    return { bytes: new Uint8Array(await res.arrayBuffer()), rev };
  }

  async function upload(
    path: string,
    body: Blob,
    mode: { '.tag': 'add' } | { '.tag': 'overwrite' } | { '.tag': 'update'; update: string },
  ): Promise<string> {
    const res = await authed(`${DBX_CONTENT}/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': dropboxArg({
          path,
          mode,
          autorename: false,
          mute: true,
          strict_conflict: true,
        }),
      },
      body,
    });
    if (res.status === 409) {
      const text = await res.text();
      if (text.includes('conflict') && mode['.tag'] !== 'overwrite') throw new SyncConflictError();
      throw new Error(`Dropbox upload failed: ${text.slice(0, 200)}`);
    }
    if (!res.ok) throw await failure(res, 'Dropbox upload');
    return ((await res.json()) as { rev: string }).rev;
  }

  async function remove(path: string): Promise<void> {
    const res = await authed(`${DBX_API}/delete_v2`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    if (res.status === 409) {
      const text = await res.text();
      if (isNotFound(text)) return;
      throw new Error(`Dropbox delete failed: ${text.slice(0, 200)}`);
    }
    if (!res.ok) throw await failure(res, 'Dropbox delete');
  }

  return {
    async manifestRev() {
      const res = await authed(`${DBX_API}/get_metadata`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: `${DBX_ROOT}/${MANIFEST_FILE}` }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { '.tag'?: string; rev?: string };
      return data['.tag'] === 'file' && data.rev ? data.rev : null;
    },
    async readManifest() {
      const got = await download(`${DBX_ROOT}/${MANIFEST_FILE}`);
      if (!got) return null;
      return { manifest: parseManifest(JSON.parse(new TextDecoder().decode(got.bytes))), rev: got.rev };
    },
    async writeManifest(m: SyncManifest, prevRev: string | null) {
      return upload(
        `${DBX_ROOT}/${MANIFEST_FILE}`,
        jsonBody(m),
        prevRev ? { '.tag': 'update', update: prevRev } : { '.tag': 'add' },
      );
    },
    async readScore(id: string) {
      const got = await download(`${DBX_ROOT}/scores/${scoreFileName(id)}`);
      return got ? (JSON.parse(new TextDecoder().decode(got.bytes)) as ScoreFile) : null;
    },
    async writeScore(id: string, file: ScoreFile) {
      await upload(`${DBX_ROOT}/scores/${scoreFileName(id)}`, jsonBody(file), {
        '.tag': 'overwrite',
      });
    },
    async deleteScore(id: string) {
      await remove(`${DBX_ROOT}/scores/${scoreFileName(id)}`);
    },
    async listPdfs() {
      const out = new Map<string, CloudPdf>();
      let res = await authed(`${DBX_API}/list_folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: `${DBX_ROOT}/pdfs`, limit: 2000 }),
      });
      for (;;) {
        if (res.status === 409) {
          const text = await res.text();
          if (isNotFound(text)) return out;
          throw new Error(`Dropbox list failed: ${text.slice(0, 200)}`);
        }
        if (!res.ok) throw await failure(res, 'Dropbox list');
        const data = (await res.json()) as {
          entries: Array<{ '.tag': string; name: string; size?: number; server_modified?: string }>;
          cursor: string;
          has_more: boolean;
        };
        for (const e of data.entries) {
          if (e['.tag'] !== 'file') continue;
          out.set(e.name, {
            at: e.server_modified ? Date.parse(e.server_modified) : 0,
            size: e.size ?? 0,
          });
        }
        if (!data.has_more) return out;
        res = await authed(`${DBX_API}/list_folder/continue`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cursor: data.cursor }),
        });
      }
    },
    async readPdf(pdfHash: string) {
      const got = await download(`${DBX_ROOT}/pdfs/${pdfFileName(pdfHash)}`);
      return got ? got.bytes : null;
    },
    async writePdf(pdfHash: string, bytes: Uint8Array) {
      await upload(`${DBX_ROOT}/pdfs/${pdfFileName(pdfHash)}`, bytesBody(bytes, 'application/pdf'), {
        '.tag': 'overwrite',
      });
    },
    async deletePdf(fileName: string) {
      await remove(`${DBX_ROOT}/pdfs/${fileName}`);
    },
  };
}

// ── Google Drive ────────────────────────────────────────────────────────────────

const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

interface DriveFile {
  id: string;
  name: string;
  modifiedTime?: string;
  version?: string;
  /** Bytes, as text. */
  size?: string;
  trashed?: boolean;
  parents?: string[];
}

const FILE_FIELDS = 'id,name,modifiedTime,version,size';

/**
 * Drive makes a file first and takes its content after, so an upload that is cut off leaves
 * an empty one. Sync never writes an empty file itself: one counts as not sent yet, and the
 * next upload fills it.
 */
const isEmptyFile = (f: DriveFile): boolean => !(Number(f.size) > 0);

// Where the manifest was last seen, so a quick check asks Drive about one file instead of
// looking for the folder and listing it.
const DRIVE_MANIFEST_KEY = 'folio-sync-drive-manifest-v1';

function rememberedManifest(): { file: string; folder: string } | null {
  try {
    const raw = localStorage.getItem(DRIVE_MANIFEST_KEY);
    const parsed = raw ? (JSON.parse(raw) as { file?: unknown; folder?: unknown }) : null;
    return parsed && typeof parsed.file === 'string' && typeof parsed.folder === 'string'
      ? { file: parsed.file, folder: parsed.folder }
      : null;
  } catch {
    return null;
  }
}

function rememberManifest(file: string, folder: string): void {
  try {
    localStorage.setItem(DRIVE_MANIFEST_KEY, JSON.stringify({ file, folder }));
  } catch {
    // Ignore: the quick check just won't be quick.
  }
}

export function googleDriveTransport(
  opts: { fetch?: Fetch; signal?: AbortSignal } = {},
): SyncTransport {
  const authed = makeAuthedFetch('google-drive', opts.fetch ?? fetch.bind(globalThis), opts.signal);
  let folderId: Promise<string> | null = null;
  // name → file, read once per sync run and kept current as this run writes.
  let index: Promise<Map<string, DriveFile>> | null = null;
  let indexReadAt = 0;

  async function listAll(q: string, extra = ''): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    let pageToken = '';
    do {
      const url =
        `${DRIVE}?q=${encodeURIComponent(q)}&spaces=drive&pageSize=1000` +
        `&fields=${encodeURIComponent(`nextPageToken,files(${FILE_FIELDS})`)}` +
        extra +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
      const res = await authed(url);
      if (!res.ok) throw await failure(res, 'Google Drive list');
      const data = (await res.json()) as { files?: DriveFile[]; nextPageToken?: string };
      out.push(...(data.files ?? []));
      pageToken = data.nextPageToken ?? '';
    } while (pageToken);
    return out;
  }

  function getFolder(): Promise<string> {
    folderId ??= (async () => {
      // Two devices that start at once can each make a folder; the oldest one is used.
      const found = await listAll(
        `name = '${SYNC_FOLDER}' and mimeType = '${FOLDER_MIME}' and trashed = false and 'root' in parents`,
        '&orderBy=createdTime',
      );
      if (found[0]) return found[0].id;
      const res = await authed(`${DRIVE}?fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: SYNC_FOLDER, mimeType: FOLDER_MIME }),
      });
      if (!res.ok) throw await failure(res, 'Google Drive folder');
      return ((await res.json()) as { id: string }).id;
    })();
    folderId.catch(() => {
      folderId = null;
    });
    return folderId;
  }

  function getIndex(): Promise<Map<string, DriveFile>> {
    index ??= (async () => {
      indexReadAt = Date.now();
      const folder = await getFolder();
      const files = await listAll(`'${folder}' in parents and trashed = false`, '&orderBy=createdTime');
      const map = new Map<string, DriveFile>();
      // Same name twice (two devices wrote at once): the first one made that has content wins.
      for (const f of files) {
        const had = map.get(f.name);
        if (!had || (isEmptyFile(had) && !isEmptyFile(f))) map.set(f.name, f);
      }
      return map;
    })();
    index.catch(() => {
      index = null;
    });
    return index;
  }

  async function meta(id: string): Promise<DriveFile | null> {
    const res = await authed(`${DRIVE}/${encodeURIComponent(id)}?fields=${FILE_FIELDS}`);
    if (res.status === 404) return null;
    if (!res.ok) throw await failure(res, 'Google Drive file');
    return (await res.json()) as DriveFile;
  }

  async function readBytes(name: string): Promise<{ bytes: Uint8Array; file: DriveFile } | null> {
    let file = (await getIndex()).get(name);
    if (!file && Date.now() - indexReadAt > 5_000) {
      // Another device may have written it since the folder was read.
      index = null;
      file = (await getIndex()).get(name);
    }
    if (!file) return null;
    const res = await authed(`${DRIVE}/${encodeURIComponent(file.id)}?alt=media`);
    if (res.status === 404) {
      (await getIndex()).delete(name);
      return null;
    }
    if (!res.ok) throw await failure(res, 'Google Drive download');
    return { bytes: new Uint8Array(await res.arrayBuffer()), file };
  }

  /** Creates or replaces a file by name; returns the new version. */
  async function writeBytes(name: string, body: Blob): Promise<DriveFile> {
    const idx = await getIndex();
    let file = idx.get(name);
    if (!file) {
      const res = await authed(`${DRIVE}?fields=${FILE_FIELDS}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, parents: [await getFolder()] }),
      });
      if (!res.ok) throw await failure(res, 'Google Drive create');
      file = (await res.json()) as DriveFile;
      idx.set(name, file);
    }
    const res = await authed(
      `${DRIVE_UPLOAD}/${encodeURIComponent(file.id)}?uploadType=media&fields=${FILE_FIELDS}`,
      { method: 'PATCH', headers: { 'Content-Type': body.type }, body },
    );
    if (!res.ok) throw await failure(res, 'Google Drive upload');
    const updated = (await res.json()) as DriveFile;
    idx.set(name, updated);
    return updated;
  }

  async function removeByName(name: string): Promise<void> {
    const idx = await getIndex();
    const file = idx.get(name);
    if (!file) return;
    const res = await authed(`${DRIVE}/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) throw await failure(res, 'Google Drive delete');
    idx.delete(name);
  }

  return {
    async manifestRev() {
      const known = rememberedManifest();
      if (!known) return null;
      const res = await authed(
        `${DRIVE}/${encodeURIComponent(known.file)}?fields=id,name,version,trashed,parents`,
      );
      if (!res.ok) return null;
      const f = (await res.json()) as DriveFile;
      // Moved, renamed or binned: the folder may have another manifest now.
      if (f.trashed || f.name !== MANIFEST_FILE || !f.parents?.includes(known.folder)) return null;
      return f.version ?? null;
    },
    async readManifest() {
      const file = (await getIndex()).get(MANIFEST_FILE);
      if (!file) return null;
      // Version first, then content: if it changes in between, the version is the older
      // one and the next write sees a conflict instead of overwriting.
      const current = await meta(file.id);
      if (!current) return null;
      rememberManifest(file.id, await getFolder());
      const got = await readBytes(MANIFEST_FILE);
      // Empty: its first upload was cut off, so there is no list yet.
      if (!got || got.bytes.length === 0) return null;
      return {
        manifest: parseManifest(JSON.parse(new TextDecoder().decode(got.bytes))),
        rev: current.version ?? '',
      };
    },
    async writeManifest(m: SyncManifest, prevRev: string | null) {
      const idx = await getIndex();
      const file = idx.get(MANIFEST_FILE);
      if (prevRev === null) {
        // Must not exist yet: look again in case another device just made it.
        index = null;
        const there = (await getIndex()).get(MANIFEST_FILE);
        if (there && !isEmptyFile(there)) throw new SyncConflictError();
      } else {
        // Drive has no conditional write, so check the version just before writing.
        // The window is a fraction of a second, and a lost update is pushed again next time.
        const current = file ? await meta(file.id) : null;
        if (!current || current.version !== prevRev) throw new SyncConflictError();
      }
      const written = await writeBytes(MANIFEST_FILE, jsonBody(m));
      rememberManifest(written.id, await getFolder());
      return written.version ?? '';
    },
    async readScore(id: string) {
      const got = await readBytes(scoreFileName(id));
      return got ? (JSON.parse(new TextDecoder().decode(got.bytes)) as ScoreFile) : null;
    },
    async writeScore(id: string, file: ScoreFile) {
      await writeBytes(scoreFileName(id), jsonBody(file));
    },
    async deleteScore(id: string) {
      await removeByName(scoreFileName(id));
    },
    async listPdfs() {
      const out = new Map<string, CloudPdf>();
      for (const [name, f] of await getIndex()) {
        if (!name.startsWith('pdf-')) continue;
        out.set(name, {
          at: f.modifiedTime ? Date.parse(f.modifiedTime) : 0,
          size: isEmptyFile(f) ? 0 : Number(f.size),
        });
      }
      return out;
    },
    async readPdf(pdfHash: string) {
      const got = await readBytes(pdfFileName(pdfHash));
      return got ? got.bytes : null;
    },
    async writePdf(pdfHash: string, bytes: Uint8Array) {
      await writeBytes(pdfFileName(pdfHash), bytesBody(bytes, 'application/pdf'));
    },
    async deletePdf(fileName: string) {
      await removeByName(fileName);
    },
  };
}

export function syncTransportFor(
  provider: CloudProvider,
  opts: { fetch?: Fetch; signal?: AbortSignal } = {},
): SyncTransport {
  return provider === 'dropbox' ? dropboxTransport(opts) : googleDriveTransport(opts);
}

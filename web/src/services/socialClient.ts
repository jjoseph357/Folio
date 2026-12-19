import { holdUpdates } from './appUpdate';
import { safeUuid } from '../utils/uuid';
import { apiUrl, isRemoteEdgeBackend } from './apiBase';
import type {
  JumpMarker,
  LayoutConfig,
  PageAnnotations,
  ScoreDetails,
  ScoreRecord,
} from '../types/score';
import { cleanDetails } from './scoreDetails';

export interface PlayingStatus {
  scoreTitle: string;
  composer: string;
  page: number;
  totalPages: number;
  updatedAt: number;
}

export interface UserProfile {
  userId: string;
  displayName: string;
  instrument: string;
  friendCode: string;
}

export interface FriendView {
  userId: string;
  displayName: string;
  instrument: string;
  friendCode: string;
  online: boolean;
  currentlyPlaying: PlayingStatus | null;
  /**
   * One entry per copy of Folio they have open (tabs, devices), newest first: what it's
   * playing, or null in the library. Missing from older servers.
   */
  sessions?: Array<PlayingStatus | null>;
}

/**
 * Active: Folio is on screen on one of their devices. Away: it's only open in the background.
 * The dot next to a friend's name shows which.
 */
export type PresenceState = 'active' | 'away' | 'offline';

export function presenceOf(f: FriendView): PresenceState {
  if (!f.online) return 'offline';
  const sessions = f.sessions ?? (f.currentlyPlaying ? [f.currentlyPlaying] : []);
  return sessions.length === 0 ? 'away' : 'active';
}

export const PRESENCE_DOT: Record<PresenceState, string> = {
  active: 'bg-emerald-500',
  away: 'bg-amber-400',
  offline: 'bg-neutral-500',
};

export const PRESENCE_LABEL: Record<PresenceState, string> = {
  active: 'Online',
  away: 'Away',
  offline: 'Offline',
};

export interface SharedScoreMeta {
  id: string;
  fromUserId: string;
  fromDisplayName: string;
  toUserId: string | null;
  title: string;
  composer: string;
  arranger: string;
  artist: string;
  tags: string[];
  pageCount: number;
  layoutJson: LayoutConfig;
  annotationsJson: PageAnnotations;
  jumpMarkersJson: JumpMarker[];
  createdAt: number;
  /** 'library': several scores sent together as one package (see sendPackageToFriend). */
  kind?: 'library' | 'score';
  scoreCount?: number;
  totalBytes?: number;
  /** 'b64': the file is stored in parts of `partBytes` (see uploadTransfer). */
  enc?: 'b64';
  partBytes?: number;
}

const IDENTITY_KEY = 'folio-user-identity-v1';
const FRIEND_NOTES_KEY = 'folio-friend-notes-v1';

export interface LocalIdentity {
  userId: string;
  displayName: string;
  instrument: string;
  friendCode: string;
  profileCustomized?: boolean;
}

export function getLocalIdentity(): LocalIdentity {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as LocalIdentity;
      if (parsed.userId) {
        // Clear legacy untouched placeholder defaults so users see empty fields + hints
        if (
          !parsed.profileCustomized &&
          parsed.displayName === 'Musician' &&
          parsed.instrument === 'Piano'
        ) {
          const cleaned: LocalIdentity = {
            ...parsed,
            displayName: '',
            instrument: '',
          };
          localStorage.setItem(IDENTITY_KEY, JSON.stringify(cleaned));
          return cleaned;
        }
        return parsed;
      }
    }
  } catch {
    // Fall through to create new identity
  }
  const created: LocalIdentity = {
    userId: safeUuid(),
    displayName: '',
    instrument: '',
    friendCode: '',
    profileCustomized: false,
  };
  localStorage.setItem(IDENTITY_KEY, JSON.stringify(created));
  return created;
}

export function saveLocalIdentity(identity: LocalIdentity): void {
  localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
}

export function loadFriendNotes(): Record<string, string> {
  try {
    const raw = localStorage.getItem(FRIEND_NOTES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, string>;
    }
  } catch {
    // Ignore storage errors
  }
  return {};
}

export function saveFriendNote(friendUserId: string, note: string): Record<string, string> {
  const notes = loadFriendNotes();
  const trimmed = note.trim();
  if (trimmed) {
    notes[friendUserId] = trimmed;
  } else {
    delete notes[friendUserId];
  }
  try {
    localStorage.setItem(FRIEND_NOTES_KEY, JSON.stringify(notes));
  } catch {
    // Ignore storage errors
  }
  return notes;
}

/**
 * Friends are known by a public id ("p_…"), worked out from their private user id the same
 * way the server does it. Notes saved before were kept under the private ids.
 */
async function publicIdOf(userId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`folio-public-id:${userId}`),
  );
  return (
    'p_' +
    btoa(String.fromCharCode(...new Uint8Array(digest).slice(0, 16)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
  );
}

let notesMigrated = false;

/** Moves notes kept under friends' private ids to their public ids (once). */
export async function migrateFriendNotes(): Promise<void> {
  if (notesMigrated) return;
  notesMigrated = true;
  const notes = loadFriendNotes();
  const old = Object.keys(notes).filter((k) => !k.startsWith('p_'));
  if (old.length === 0 || !crypto?.subtle) return;
  for (const key of old) {
    const pub = await publicIdOf(key);
    notes[pub] ??= notes[key];
    delete notes[key];
  }
  try {
    localStorage.setItem(FRIEND_NOTES_KEY, JSON.stringify(notes));
  } catch {
    // Ignore storage errors
  }
  // An open Friends window re-reads them.
  window.dispatchEvent(new Event(FRIEND_NOTES_MOVED));
}

export const FRIEND_NOTES_MOVED = 'folio-friend-notes-moved';

export async function checkServerHealth(): Promise<boolean> {
  try {
    const res = await fetch(apiUrl('/api/health'));
    return res.ok;
  } catch {
    return false;
  }
}

export async function syncProfile(identity: LocalIdentity): Promise<UserProfile> {
  const res = await fetch(apiUrl('/api/profile'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId: identity.userId,
      displayName: identity.displayName,
      instrument: identity.instrument,
    }),
  });
  if (!res.ok) throw new Error('Could not sync profile with Folio server');
  const profile = (await res.json()) as UserProfile;
  const saved: LocalIdentity = {
    userId: profile.userId,
    displayName: profile.displayName,
    instrument: profile.instrument,
    friendCode: profile.friendCode,
    profileCustomized:
      identity.profileCustomized ||
      Boolean(profile.displayName.trim() || profile.instrument.trim()),
  };
  saveLocalIdentity(saved);
  return profile;
}

const TAB_ID_KEY = 'folio-tab-id';

/**
 * A reload (an app update, say) keeps its tab's id, so it isn't counted as one more open copy
 * while the old page's goodbye is still on its way or got lost. The id is only left behind as
 * the page goes, so a tab duplicated from this one gets its own.
 */
function takeTabId(): string {
  try {
    const kept = sessionStorage.getItem(TAB_ID_KEY);
    if (kept) {
      sessionStorage.removeItem(TAB_ID_KEY);
      return kept;
    }
  } catch {
    // Storage blocked: a new id each time
  }
  return safeUuid();
}

/** This copy of Folio (this tab, or the home-screen app), so friends can see how many are open. */
export const TAB_ID = takeTabId();

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    try {
      sessionStorage.setItem(TAB_ID_KEY, TAB_ID);
    } catch {
      // Ignore
    }
  });
  // Back from the page cache: this page has its id again.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      try {
        sessionStorage.removeItem(TAB_ID_KEY);
      } catch {
        // Ignore
      }
    }
  });
}

// The version of the friends list and inbox this tab last received.
let friendsVersion: { userId: string; version: string } | null = null;

/**
 * Friends and the inbox. Resolves with null when nothing has changed since the last answer:
 * the server then sends no list at all, which is most checks.
 */
export async function fetchFriendsAndInbox(
  userId: string,
): Promise<{ friends: FriendView[]; inbox: SharedScoreMeta[] } | null> {
  const known = friendsVersion?.userId === userId ? friendsVersion.version : '';
  const res = await fetch(
    apiUrl(
      `/api/friends?userId=${encodeURIComponent(userId)}&tabId=${encodeURIComponent(TAB_ID)}${known ? `&v=${encodeURIComponent(known)}` : ''}`,
    ),
    { cache: 'no-store' },
  );
  if (res.status === 204) return null;
  if (!res.ok) throw new Error('Could not load friends');
  const data = (await res.json()) as {
    friends: FriendView[];
    inbox: SharedScoreMeta[];
    version?: string;
  };
  friendsVersion = data.version ? { userId, version: data.version } : null;
  return data;
}

export async function addFriendByCode(
  userId: string,
  friendCode: string,
): Promise<FriendView> {
  const res = await fetch(apiUrl('/api/friends/add'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, friendCode }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Could not add friend');
  return data.friend as FriendView;
}

/**
 * A new friend code: the old one, its QR code and invite links stop working. Friends stay.
 */
export async function requestNewFriendCode(identity: LocalIdentity): Promise<LocalIdentity> {
  const res = await fetch(apiUrl('/api/profile/code'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: identity.userId }),
  });
  const data = (await res.json().catch(() => ({}))) as { friendCode?: string; error?: string };
  if (!res.ok || !data.friendCode) throw new Error(data.error || 'Could not make a new code');
  const next: LocalIdentity = { ...identity, friendCode: data.friendCode };
  saveLocalIdentity(next);
  return next;
}

/**
 * Ends a friendship for both of you. What they sent that you haven't added is cleared, and
 * they can't add you back with your code (you can still add them).
 */
export async function removeFriend(userId: string, friendId: string): Promise<void> {
  const res = await fetch(apiUrl('/api/friends/remove'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, friendId }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Could not remove friend');
  }
}

// What this tab last said it was showing, so a hidden tab's check-in can repeat it.
let lastPlaying: PlayingStatus | null = null;

export async function updateLivePresence(
  userId: string,
  currentlyPlaying: PlayingStatus | null,
): Promise<void> {
  lastPlaying = currentlyPlaying;
  await fetch(apiUrl('/api/presence'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // Only a copy that's on screen counts as open (see onScreenAgain / announceTabClosed).
    body: JSON.stringify({ userId, tabId: document.hidden ? undefined : TAB_ID, currentlyPlaying }),
  }).catch(() => undefined);
}

/**
 * A hidden copy (a background tab, or the iPad app behind another app) keeps you online for
 * friends now and then, but isn't counted as open or as playing anything.
 */
export async function presenceHeartbeat(userId: string): Promise<void> {
  await fetch(apiUrl('/api/presence'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, currentlyPlaying: null }),
  }).catch(() => undefined);
}

/** Back on screen while reading: say which score again (the next check-in only says "open"). */
export function onScreenAgain(userId: string): void {
  if (lastPlaying) updateLivePresence(userId, lastPlaying).catch(() => undefined);
}

/** Tells friends this copy closed or left the screen. A beacon survives the page going away. */
export function announceTabClosed(userId: string): void {
  const body = JSON.stringify({ userId, tabId: TAB_ID, closed: true });
  try {
    // A plain string goes as text/plain: a simple request, so no CORS preflight on the way out.
    // (A Blob body can be dropped while the page is being torn down.)
    if (navigator.sendBeacon?.(apiUrl('/api/presence'), body)) {
      return;
    }
  } catch {
    // Fall through
  }
  fetch(apiUrl('/api/presence'), { method: 'POST', body, keepalive: true }).catch(() => undefined);
}

export interface TransferProgress {
  doneBytes: number;
  totalBytes: number;
}

async function withRetries<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    try {
      return await task();
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError' || err instanceof TransferGoneError) throw err;
      lastErr = err;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Network error');
}

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    return data.error || fallback;
  } catch {
    return fallback;
  }
}

// ── Sending to a friend: one file in 1 MB parts ─────────────────────────────
// Parts travel and are stored as base64 text (see worker/src/social.ts for why). Text bodies
// and plain POSTs are "simple" requests, so no part waits for a CORS preflight.

const UPLOADS_AT_ONCE = 4;
const DOWNLOADS_AT_ONCE = 6;

/** Base64 of a blob, encoded natively off the main thread. */
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsDataURL(blob);
  });
}

type FromBase64 = (s: string) => Uint8Array;
const nativeFromBase64 = (Uint8Array as unknown as { fromBase64?: FromBase64 }).fromBase64;

function base64Into(text: string, out: Uint8Array, offset: number): number {
  if (nativeFromBase64) {
    const bytes = nativeFromBase64(text);
    out.set(bytes, offset);
    return bytes.byteLength;
  }
  const bin = atob(text);
  const n = bin.length;
  for (let i = 0; i < n; i++) out[offset + i] = bin.charCodeAt(i);
  return n;
}

type TransferCreate = Record<string, unknown> & { kind: 'library' | 'score' };

/** Uploads a file part by part; returns the finished share once the friend can see it. */
/** An update to Folio waits while something is being sent or received. */
function heldDuringUpdates<A extends unknown[], R>(task: (...args: A) => Promise<R>) {
  return async (...args: A): Promise<R> => {
    const release = holdUpdates();
    try {
      return await task(...args);
    } finally {
      release();
    }
  };
}

async function uploadTransferNow(
  from: LocalIdentity,
  create: TransferCreate,
  file: Blob,
  onProgress?: (p: TransferProgress) => void,
  signal?: AbortSignal,
): Promise<SharedScoreMeta> {
  const res = await fetch(apiUrl('/api/packages'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...create,
      enc: 'b64',
      fromUserId: from.userId,
      fromDisplayName: from.displayName.trim() || from.friendCode || 'Folio Musician',
      totalBytes: file.size,
    }),
    signal,
  });
  if (!res.ok) throw new Error(await errorText(res, 'Could not start sending'));
  const { id, partBytes } = (await res.json()) as { id: string; partBytes: number };
  const uid = encodeURIComponent(from.userId);
  const parts = Math.ceil(file.size / partBytes);
  const sent = new Array<number>(parts).fill(0);
  const report = () =>
    onProgress?.({ doneBytes: sent.reduce((a, b) => a + b, 0), totalBytes: file.size });

  try {
    let next = 0;
    const worker = async () => {
      while (next < parts) {
        const part = next++;
        const slice = file.slice(part * partBytes, Math.min(file.size, (part + 1) * partBytes));
        const text = await blobToBase64(slice);
        await withRetries(async () => {
          const put = await fetch(apiUrl(`/api/packages/${id}/parts/${part}?userId=${uid}`), {
            method: 'POST',
            body: text,
            signal,
          });
          if (!put.ok) throw new Error(await errorText(put, 'Upload failed'));
        }, signal);
        sent[part] = slice.size;
        report();
      }
    };
    await Promise.all(Array.from({ length: Math.min(UPLOADS_AT_ONCE, parts) }, worker));

    const done = await withRetries(async () => {
      const r = await fetch(apiUrl(`/api/packages/${id}/complete?userId=${uid}`), {
        method: 'POST',
        signal,
      });
      if (!r.ok) throw new Error(await errorText(r, 'Upload did not finish'));
      return r;
    }, signal);
    return ((await done.json()) as { share: SharedScoreMeta }).share;
  } catch (err) {
    // Don't leave half an upload taking up the friend's server space.
    fetch(apiUrl(`/api/shares/${id}?userId=${uid}`), { method: 'DELETE' }).catch(() => undefined);
    throw err;
  }
}

/** Downloads a sent file, several parts at a time, straight into one buffer. */
async function downloadTransferNow(
  share: SharedScoreMeta,
  onProgress?: (p: TransferProgress) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  const total = share.totalBytes ?? 0;
  const partBytes = share.partBytes ?? 1024 * 1024;
  if (share.enc !== 'b64' || total <= 0) {
    throw new Error('This was sent from an older Folio. Ask your friend to send it again.');
  }
  const parts = Math.ceil(total / partBytes);
  const out = new Uint8Array(total);
  let done = 0;
  let next = 0;
  const worker = async () => {
    while (next < parts) {
      const part = next++;
      const text = await withRetries(async () => {
        const res = await fetch(apiUrl(`/api/packages/${encodeURIComponent(share.id)}/parts/${part}`));
        if (!res.ok) throw new Error(await errorText(res, 'Download failed'));
        return res.text();
      });
      const expected = Math.min(partBytes, total - part * partBytes);
      if (base64Into(text, out, part * partBytes) !== expected) {
        throw new Error('A part arrived damaged. Try again.');
      }
      done += expected;
      onProgress?.({ doneBytes: done, totalBytes: total });
    }
  };
  await Promise.all(Array.from({ length: Math.min(DOWNLOADS_AT_ONCE, parts) }, worker));
  return out;
}

/** Sends several scores (a `.foliolib` package) to a friend. */
const uploadTransfer = heldDuringUpdates(uploadTransferNow);
const downloadTransfer = heldDuringUpdates(downloadTransferNow);

export async function sendPackageToFriend(
  from: LocalIdentity,
  toUserId: string,
  pkg: Blob,
  info: { scoreCount: number; pageCount: number; title: string },
  onProgress?: (p: TransferProgress) => void,
  signal?: AbortSignal,
): Promise<SharedScoreMeta> {
  return uploadTransfer(from, { kind: 'library', toUserId, ...info }, pkg, onProgress, signal);
}

/** The file sent first is no longer on the server, so it has to be uploaded again. */
export class TransferGoneError extends Error {}

/**
 * Sends something already uploaded (`sourceId`, a score or a set of scores) on to more friends
 * without uploading it again: a moment, whatever its size. `null` makes a Share ID (one score).
 */
export async function forwardTransfer(
  from: LocalIdentity,
  sourceId: string,
  toUserIds: Array<string | null>,
): Promise<SharedScoreMeta[]> {
  const batches: Array<Array<string | null>> = [];
  for (let i = 0; i < toUserIds.length; i += 50) batches.push(toUserIds.slice(i, i + 50));
  const results = await Promise.all(
    batches.map((batch) =>
      withRetries(async () => {
        // A text body keeps this a "simple" request, with no CORS preflight first.
        const res = await fetch(apiUrl(`/api/packages/${encodeURIComponent(sourceId)}/forward`), {
          method: 'POST',
          body: JSON.stringify({ userId: from.userId, toUserIds: batch }),
        });
        if (res.status === 404) throw new TransferGoneError(await errorText(res, 'Upload expired'));
        if (!res.ok) throw new Error(await errorText(res, 'Could not send'));
        return ((await res.json()) as { shares: SharedScoreMeta[] }).shares;
      }),
    ),
  );
  return results.flat();
}

/** Downloads a package a friend sent as a `.foliolib` file. */
export async function downloadPackage(
  share: SharedScoreMeta,
  onProgress?: (p: TransferProgress) => void,
): Promise<File> {
  const bytes = await downloadTransfer(share, onProgress);
  return new File([bytes], `${share.title || 'Scores'}.foliolib`, { type: 'application/octet-stream' });
}

export async function shareScoreToServer(
  from: LocalIdentity,
  score: ScoreRecord,
  pdfBytes: Uint8Array,
  toUserId: string | null,
): Promise<SharedScoreMeta> {
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  return uploadTransfer(
    from,
    {
      kind: 'score',
      toUserId,
      title: score.title,
      composer: score.composer,
      arranger: score.arranger,
      artist: score.artist,
      tags: score.tags,
      pageCount: score.pageCount,
      layoutJson: score.layout,
      annotationsJson: score.annotations,
      jumpMarkersJson: score.jumpMarkers,
    },
    new Blob([copy.buffer], { type: 'application/pdf' }),
  );
}

export async function fetchSharedScore(
  shareId: string,
): Promise<{ meta: SharedScoreMeta; pdfBytes: Uint8Array }> {
  const metaRes = await fetch(apiUrl(`/api/shares/${encodeURIComponent(shareId)}`));
  const metaJson = await metaRes.json();
  if (!metaRes.ok) throw new Error(metaJson.error || 'Share not found');
  const meta = metaJson.share as SharedScoreMeta;
  if (meta.enc === 'b64') return { meta, pdfBytes: await downloadTransfer(meta) };

  // Shares from older copies of Folio, and the share-sheet drop box.
  const pdfRes = await fetch(apiUrl(`/api/shares/${encodeURIComponent(shareId)}/pdf`));
  if (!pdfRes.ok) throw new Error(await errorText(pdfRes, 'Shared PDF unavailable'));
  const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
  return { meta, pdfBytes };
}

export async function dismissSharedScore(shareId: string, userId: string): Promise<void> {
  const res = await fetch(
    apiUrl(`/api/shares/${encodeURIComponent(shareId)}?userId=${encodeURIComponent(userId)}`),
    { method: 'DELETE' },
  );
  if (!res.ok) throw new Error('Could not remove inbox item');
}

export function openSocialWebSocket(
  userId: string,
  onEvent: (event: Record<string, unknown>) => void,
): WebSocket | null {
  // Cloudflare Workers edge backend uses lightweight HTTP polling instead of WebSockets
  if (isRemoteEdgeBackend()) return null;
  try {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(
      `${proto}//${window.location.host}/ws?userId=${encodeURIComponent(userId)}`,
    );
    ws.onmessage = (ev) => {
      try {
        onEvent(JSON.parse(ev.data));
      } catch {
        // Ignore malformed frame
      }
    };
    return ws;
  } catch {
    return null;
  }
}

/**
 * Offline portable .folio bundle (PDF + annotations + jump buttons + custom flip order + tags).
 */
export interface FolioBundle {
  format: 'folio-score-v1';
  title: string;
  composer: string;
  arranger: string;
  artist: string;
  instrumentation: string;
  details?: ScoreDetails;
  tags: string[];
  layout: LayoutConfig;
  annotations: PageAnnotations;
  jumpMarkers: JumpMarker[];
  pdfBase64: string;
}

export function encodeFolioBundle(score: ScoreRecord, pdfBytes: Uint8Array): Blob {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < pdfBytes.length; i += chunk) {
    binary += String.fromCharCode(...pdfBytes.subarray(i, i + chunk));
  }
  const bundle: FolioBundle = {
    format: 'folio-score-v1',
    title: score.title,
    composer: score.composer,
    arranger: score.arranger,
    artist: score.artist,
    instrumentation: score.instrumentation,
    details: score.details,
    tags: score.tags,
    layout: score.layout,
    annotations: score.annotations,
    jumpMarkers: score.jumpMarkers,
    pdfBase64: btoa(binary),
  };
  return new Blob([JSON.stringify(bundle)], { type: 'application/json' });
}

export function decodeFolioBundle(text: string): {
  meta: Omit<FolioBundle, 'pdfBase64' | 'format'>;
  pdfBytes: Uint8Array;
} {
  const parsed = JSON.parse(text) as FolioBundle;
  if (parsed.format !== 'folio-score-v1' || !parsed.pdfBase64) {
    throw new Error('Invalid .folio score file');
  }
  const binary = atob(parsed.pdfBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return {
    meta: {
      title: parsed.title || 'Shared Score',
      composer: parsed.composer || '',
      arranger: parsed.arranger || '',
      artist: parsed.artist || '',
      instrumentation: parsed.instrumentation || '',
      details: cleanDetails(parsed.details),
      tags: Array.isArray(parsed.tags) ? parsed.tags : [],
      layout: parsed.layout,
      annotations: parsed.annotations,
      jumpMarkers: parsed.jumpMarkers || [],
    },
    pdfBytes: bytes,
  };
}

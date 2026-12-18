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
  kind?: 'library';
  scoreCount?: number;
  totalBytes?: number;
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

/** This copy of Folio (this tab, or the home-screen app), so friends can see how many are open. */
export const TAB_ID = safeUuid();

export async function fetchFriendsAndInbox(
  userId: string,
): Promise<{ friends: FriendView[]; inbox: SharedScoreMeta[] }> {
  const res = await fetch(
    apiUrl(`/api/friends?userId=${encodeURIComponent(userId)}&tabId=${encodeURIComponent(TAB_ID)}`),
  );
  if (!res.ok) throw new Error('Could not load friends');
  return res.json();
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
    body: JSON.stringify({ userId, tabId: TAB_ID, currentlyPlaying }),
  }).catch(() => undefined);
}

/** Keeps a hidden tab counted as open (visible tabs check in when they poll). */
export function presenceHeartbeat(userId: string): Promise<void> {
  return updateLivePresence(userId, lastPlaying);
}

/** Tells friends this tab closed. A beacon survives the page going away. */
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
      if ((err as DOMException)?.name === 'AbortError') throw err;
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

/**
 * Sends several scores (a `.foliolib` package) to a friend through the Folio server, in 2 MB
 * parts, three at a time. They see it once every part has arrived.
 */
export async function sendPackageToFriend(
  from: LocalIdentity,
  toUserId: string,
  pkg: Blob,
  info: { scoreCount: number; pageCount: number; title: string },
  onProgress?: (p: TransferProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(apiUrl('/api/packages'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fromUserId: from.userId,
      fromDisplayName: from.displayName.trim() || from.friendCode || 'Folio Musician',
      toUserId,
      totalBytes: pkg.size,
      ...info,
    }),
    signal,
  });
  if (!res.ok) throw new Error(await errorText(res, 'Could not start sending'));
  const { id, partBytes } = (await res.json()) as { id: string; partBytes: number };
  const uid = encodeURIComponent(from.userId);
  const parts = Math.ceil(pkg.size / partBytes);
  const sent = new Array<number>(parts).fill(0);
  const report = () => onProgress?.({ doneBytes: sent.reduce((a, b) => a + b, 0), totalBytes: pkg.size });

  try {
    let next = 0;
    const worker = async () => {
      while (next < parts) {
        const part = next++;
        // A slice has no type, so this POST sends no Content-Type and needs no CORS preflight.
        const slice = pkg.slice(part * partBytes, Math.min(pkg.size, (part + 1) * partBytes));
        await withRetries(async () => {
          const put = await fetch(apiUrl(`/api/packages/${id}/parts/${part}?userId=${uid}`), {
            method: 'POST',
            body: slice,
            signal,
          });
          if (!put.ok) throw new Error(await errorText(put, 'Upload failed'));
        }, signal);
        sent[part] = slice.size;
        report();
      }
    };
    await Promise.all([worker(), worker(), worker()]);

    const done = await withRetries(
      () => fetch(apiUrl(`/api/packages/${id}/complete?userId=${uid}`), { method: 'POST', signal }),
      signal,
    );
    if (!done.ok) throw new Error(await errorText(done, 'Upload did not finish'));
  } catch (err) {
    // Don't leave half an upload taking up the friend's server space.
    fetch(apiUrl(`/api/shares/${id}?userId=${uid}`), { method: 'DELETE' }).catch(() => undefined);
    throw err;
  }
}

/** Downloads a package a friend sent, part by part, as a `.foliolib` file. */
export async function downloadPackage(
  share: SharedScoreMeta,
  onProgress?: (p: TransferProgress) => void,
): Promise<File> {
  const total = share.totalBytes ?? 0;
  const partBytes = 2 * 1024 * 1024;
  const parts = Math.max(1, Math.ceil(total / partBytes));
  const blobs: Blob[] = [];
  let done = 0;
  for (let part = 0; part < parts; part++) {
    const blob = await withRetries(async () => {
      const res = await fetch(apiUrl(`/api/packages/${encodeURIComponent(share.id)}/parts/${part}`));
      if (!res.ok) throw new Error(await errorText(res, 'Download failed'));
      return res.blob();
    });
    blobs.push(blob);
    done += blob.size;
    onProgress?.({ doneBytes: done, totalBytes: total });
  }
  if (total && done !== total) throw new Error('The scores did not download completely. Try again.');
  return new File(blobs, `${share.title || 'Scores'}.foliolib`, { type: 'application/octet-stream' });
}

export async function shareScoreToServer(
  from: LocalIdentity,
  score: ScoreRecord,
  pdfBytes: Uint8Array,
  toUserId: string | null,
): Promise<SharedScoreMeta> {
  const form = new FormData();
  form.append(
    'meta',
    JSON.stringify({
      fromUserId: from.userId,
      fromDisplayName: from.displayName.trim() || from.friendCode || 'Folio Musician',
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
    }),
  );
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  form.append('pdf', new Blob([copy.buffer], { type: 'application/pdf' }), 'score.pdf');

  const res = await fetch(apiUrl('/api/shares'), { method: 'POST', body: form });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Share upload failed');
  return data.share as SharedScoreMeta;
}

export async function fetchSharedScore(
  shareId: string,
): Promise<{ meta: SharedScoreMeta; pdfBytes: Uint8Array }> {
  const metaRes = await fetch(apiUrl(`/api/shares/${encodeURIComponent(shareId)}`));
  const metaJson = await metaRes.json();
  if (!metaRes.ok) throw new Error(metaJson.error || 'Share not found');

  const pdfRes = await fetch(apiUrl(`/api/shares/${encodeURIComponent(shareId)}/pdf`));
  if (!pdfRes.ok) throw new Error('Shared PDF unavailable');
  const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
  return { meta: metaJson.share as SharedScoreMeta, pdfBytes };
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

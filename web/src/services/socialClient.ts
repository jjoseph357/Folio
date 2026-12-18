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

export async function fetchFriendsAndInbox(
  userId: string,
): Promise<{ friends: FriendView[]; inbox: SharedScoreMeta[] }> {
  const res = await fetch(apiUrl(`/api/friends?userId=${encodeURIComponent(userId)}`));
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

export async function updateLivePresence(
  userId: string,
  currentlyPlaying: PlayingStatus | null,
): Promise<void> {
  await fetch(apiUrl('/api/presence'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, currentlyPlaying }),
  }).catch(() => undefined);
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

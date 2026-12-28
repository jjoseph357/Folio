import type { RecordingKind, ScoreRecording } from '../types/score';
import { safeUuid } from '../utils/uuid';

/**
 * YouTube recordings of a score: reading links, and writing them. Only a video's id is ever
 * kept, never the address it came in, so nothing pasted here or sent by someone else can lead
 * anywhere but YouTube.
 */

export const RECORDING_KINDS: ReadonlyArray<{ id: RecordingKind; label: string }> = [
  { id: 'reference', label: 'Performance' },
  { id: 'play-along', label: 'Play-along' },
  { id: 'backing', label: 'Backing track' },
];

/** The most one score keeps. */
export const RECORDINGS_MAX = 50;

/** Where the player comes from: YouTube's own address that sets no cookies before it plays. */
export const PLAYER_ORIGIN = 'https://www.youtube-nocookie.com';

const VIDEO_ID = /^[\w-]{11}$/;
const HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com']);

/** Seconds from "90", "90s", "1m30s" or "1h2m3s", as YouTube writes them in links. */
function linkSeconds(raw: string | null): number {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(raw?.trim() ?? '');
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

/** The video a link leads to, and where in it the link starts; null when it isn't one of YouTube's. */
export function parseYouTubeUrl(raw: string): { youtubeId: string; startSec?: number } | null {
  // People also paste a link with the words YouTube shares it with, or without https://.
  const link = /(?<![\w.-])(?:https?:\/\/)?(?:[\w-]+\.)*(?:youtube(?:-nocookie)?\.com|youtu\.be)\/\S+/i.exec(raw)?.[0];
  if (!link) return null;
  let url: URL;
  try {
    url = new URL(/^https?:/i.test(link) ? link : `https://${link}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname.split('/').filter(Boolean);
  let id: string | null | undefined;
  if (host === 'youtu.be') id = path[0];
  else if (!HOSTS.has(host)) return null;
  else if (path[0] === 'watch') id = url.searchParams.get('v');
  else if (['shorts', 'embed', 'live', 'v'].includes(path[0])) id = path[1];
  if (!id || !VIDEO_ID.test(id)) return null;
  const at = linkSeconds(url.searchParams.get('t') ?? url.searchParams.get('start'));
  return at > 0 ? { youtubeId: id, startSec: at } : { youtubeId: id };
}

export function newRecording(video: { youtubeId: string; startSec?: number }, kind: RecordingKind): ScoreRecording {
  return { id: safeUuid(), ...video, kind, addedAt: Date.now() };
}

/** The player for a page at `origin`. `playsinline`: an iPhone would fill the screen with it. */
export function playerUrl(rec: Pick<ScoreRecording, 'youtubeId' | 'startSec'>, origin: string): string {
  const params = new URLSearchParams({ enablejsapi: '1', origin, playsinline: '1', rel: '0' });
  if (rec.startSec) params.set('start', String(Math.floor(rec.startSec)));
  return `${PLAYER_ORIGIN}/embed/${rec.youtubeId}?${params}`;
}

export function watchUrl(rec: Pick<ScoreRecording, 'youtubeId' | 'startSec'>): string {
  const at = rec.startSec ? `&t=${Math.floor(rec.startSec)}s` : '';
  return `https://www.youtube.com/watch?v=${rec.youtubeId}${at}`;
}

export function searchUrl(...words: string[]): string {
  return `https://www.youtube.com/results?${new URLSearchParams({ search_query: words.filter(Boolean).join(' ') })}`;
}

/** What a recording is called: its own name, or what it is, numbered when there are several. */
export function recordingName(rec: ScoreRecording, all: readonly ScoreRecording[]): string {
  if (rec.title) return rec.title;
  const label = RECORDING_KINDS.find((k) => k.id === rec.kind)?.label ?? RECORDING_KINDS[0].label;
  const alike = all.filter((r) => !r.title && r.kind === rec.kind);
  return alike.length > 1 ? `${label} ${alike.indexOf(rec) + 1}` : label;
}

/** "1:05" or "1:05.5"; with hours once there are any. */
export function formatTime(sec: number): string {
  const tenths = Math.max(0, Math.round(sec * 10));
  const whole = Math.floor(tenths / 10);
  const h = Math.floor(whole / 3600);
  const m = Math.floor(whole / 60) % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  const rest = tenths % 10 ? `.${tenths % 10}` : '';
  return `${h ? `${h}:${two(m)}` : m}:${two(whole % 60)}${rest}`;
}

/** Seconds from "1:05.5", "65.5" or "1:02:03"; null when it isn't a time. */
export function parseTime(text: string): number | null {
  const clean = text.trim().replace(',', '.');
  if (!/^(\d+:){0,2}\d+(\.\d+)?$/.test(clean)) return null;
  return clean.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
}

const seconds = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v * 10) / 10 : undefined;

/** Those of `more` a score doesn't have yet, by video: its own names and repeats stay as they are. */
export function missingRecordings(
  have: readonly ScoreRecording[] = [],
  more: readonly ScoreRecording[] = [],
): ScoreRecording[] {
  const known = new Set(have.flatMap((r) => [r.id, r.youtubeId]));
  return more
    .filter((r) => !known.has(r.id) && !known.has(r.youtubeId))
    .slice(0, Math.max(0, RECORDINGS_MAX - have.length));
}

/** Only what a recording may hold, from anywhere: a backup, a friend, another device. */
export function cleanRecordings(raw: unknown): ScoreRecording[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ScoreRecording[] = [];
  const ids = new Set<string>();
  for (const r of raw as Array<Partial<ScoreRecording> | null>) {
    if (out.length >= RECORDINGS_MAX) break;
    if (!r || typeof r.id !== 'string' || !r.id || ids.has(r.id)) continue;
    if (typeof r.youtubeId !== 'string' || !VIDEO_ID.test(r.youtubeId)) continue;
    ids.add(r.id);
    const rec: ScoreRecording = {
      id: r.id,
      youtubeId: r.youtubeId,
      kind: RECORDING_KINDS.find((k) => k.id === r.kind)?.id ?? 'reference',
      addedAt: typeof r.addedAt === 'number' ? r.addedAt : 0,
    };
    const title = typeof r.title === 'string' ? r.title.trim().slice(0, 200) : '';
    if (title) rec.title = title;
    const startSec = seconds(r.startSec);
    if (startSec) rec.startSec = startSec;
    // A part to repeat needs its end; it may begin at the very start.
    const loopEnd = seconds(r.loopEnd);
    const loopStart = seconds(r.loopStart) ?? 0;
    if (loopEnd && loopEnd > loopStart) Object.assign(rec, { loopStart, loopEnd });
    if (r.repeat === true) rec.repeat = true;
    out.push(rec);
  }
  return out.length > 0 ? out : undefined;
}

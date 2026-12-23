import { apiUrl } from './apiBase';
import { dismissSharedScore, fetchSharedScore, type SharedScoreMeta } from './socialClient';

/**
 * The share-sheet drop box. iPadOS doesn't let web apps appear in the share sheet, so an Apple
 * Shortcut posts the file to this device's personal drop URL, and Folio imports what's waiting
 * there whenever it's open. The random key in the URL is the only secret, so it stays on this
 * device and can be replaced, which turns the old link off.
 */

const DROP_KEY = 'folio-drop-key-v1';
const USED_KEY = 'folio-drop-used-v1';
let used = false;

/** The shortcut was set up here, or a file has come from it: worth looking for more now and then. */
export function noteDropBoxUse(): void {
  if (dropBoxInUse()) return;
  used = true;
  try {
    localStorage.setItem(USED_KEY, '1');
  } catch {
    // Remembered until Folio closes
  }
}

export function dropBoxInUse(): boolean {
  if (used) return true;
  try {
    used = localStorage.getItem(USED_KEY) === '1';
  } catch {
    // Not remembered
  }
  return used;
}

function newKey(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function getDropKey(): string {
  try {
    const existing = localStorage.getItem(DROP_KEY);
    if (existing) return existing;
  } catch {
    // Fall through: a key that can't be stored still works until reload
  }
  const key = newKey();
  try {
    localStorage.setItem(DROP_KEY, key);
  } catch {
    // Ignore
  }
  return key;
}

export function resetDropKey(): string {
  const key = newKey();
  localStorage.setItem(DROP_KEY, key);
  return key;
}

/** Absolute URL the shortcut posts to. */
export function dropUrl(key: string): string {
  const path = apiUrl(`/api/drop/${encodeURIComponent(key)}`);
  return new URL(path, window.location.href).toString();
}

export async function fetchDrops(key: string): Promise<SharedScoreMeta[]> {
  const res = await fetch(apiUrl(`/api/drop/${encodeURIComponent(key)}`));
  if (!res.ok) throw new Error('Could not check the drop box');
  const data = (await res.json()) as { drops?: SharedScoreMeta[] };
  return data.drops ?? [];
}

export async function fetchDropFile(id: string): Promise<{ meta: SharedScoreMeta; bytes: Uint8Array }> {
  const { meta, pdfBytes } = await fetchSharedScore(id);
  return { meta, bytes: pdfBytes };
}

export async function clearDrop(id: string, key: string): Promise<void> {
  await dismissSharedScore(id, `drop:${key}`);
}

export function isPdf(bytes: Uint8Array): boolean {
  return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

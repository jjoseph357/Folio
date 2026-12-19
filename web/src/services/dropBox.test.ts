import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./socialClient', () => ({ fetchSharedScore: vi.fn(), dismissSharedScore: vi.fn() }));

import { dismissSharedScore } from './socialClient';
import { clearDrop, fetchDrops, getDropKey, isPdf, resetDropKey } from './dropBox';

/** A small localStorage, optionally one that refuses every call (private mode). */
function fakeStorage(broken = false) {
  const data = new Map<string, string>();
  const guard = () => {
    if (broken) throw new Error('SecurityError');
  };
  return {
    data,
    getItem: (k: string) => (guard(), data.get(k) ?? null),
    setItem: (k: string, v: string) => (guard(), void data.set(k, v)),
    removeItem: (k: string) => (guard(), void data.delete(k)),
  };
}

const KEY_FORMAT = /^[A-Za-z0-9_-]{24}$/;

describe('drop box key', () => {
  let storage: ReturnType<typeof fakeStorage>;
  beforeEach(() => {
    storage = fakeStorage();
    vi.stubGlobal('localStorage', storage);
  });

  it('is 24 URL-safe characters (18 random bytes, no padding)', () => {
    const key = getDropKey();
    expect(key).toMatch(KEY_FORMAT);
  });

  it('stays the same on this device', () => {
    const key = getDropKey();
    expect(getDropKey()).toBe(key);
    expect(storage.data.get('folio-drop-key-v1')).toBe(key);
  });

  it('is different each time a new one is made', () => {
    const keys = new Set(Array.from({ length: 200 }, () => resetDropKey()));
    expect(keys.size).toBe(200);
    for (const k of keys) expect(k).toMatch(KEY_FORMAT);
  });

  it('is replaced by resetDropKey, which turns the old link off', () => {
    const old = getDropKey();
    const fresh = resetDropKey();
    expect(fresh).not.toBe(old);
    expect(getDropKey()).toBe(fresh);
  });

  it('still works when storage is blocked', () => {
    vi.stubGlobal('localStorage', fakeStorage(true));
    expect(getDropKey()).toMatch(KEY_FORMAT);
  });
});

describe('drop box requests', () => {
  it('asks the API for this key and returns the waiting drops', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ drops: [{ id: 'd1' }] }) });
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchDrops('a/b')).toEqual([{ id: 'd1' }]);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/drop\/a%2Fb$/);
  });

  it('returns an empty list when the answer has none, and throws on an error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    expect(await fetchDrops('k')).toEqual([]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    await expect(fetchDrops('k')).rejects.toThrow('Could not check the drop box');
  });

  it('dismisses a drop on behalf of the key', async () => {
    await clearDrop('d1', 'secret');
    expect(dismissSharedScore).toHaveBeenCalledWith('d1', 'drop:secret');
  });
});

describe('isPdf', () => {
  it('checks the %PDF signature', () => {
    expect(isPdf(new TextEncoder().encode('%PDF-1.7\n'))).toBe(true);
    expect(isPdf(new TextEncoder().encode('%PD'))).toBe(false);
    expect(isPdf(new Uint8Array())).toBe(false);
    expect(isPdf(new TextEncoder().encode(' %PDF'))).toBe(false);
    expect(isPdf(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false); // PNG
  });
});

import { describe, expect, it, vi } from 'vitest';
import { buildZip } from './zip';

interface Entry {
  name: string;
  crc: number;
  data: Uint8Array;
  utf8: boolean;
}

/** Reads a stored (uncompressed) zip through its central directory, the way unzip tools do. */
function readZip(buf: ArrayBuffer): { entries: Entry[]; count: number } {
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const eocd = buf.byteLength - 22;
  expect(view.getUint32(eocd, true)).toBe(0x06054b50);
  const count = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  let at = view.getUint32(eocd + 16, true);
  expect(at + centralSize).toBe(eocd);
  const entries: Entry[] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const localAt = view.getUint32(at + 42, true);
    const name = dec.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    // The local header must agree with the central directory.
    expect(view.getUint32(localAt, true)).toBe(0x04034b50);
    expect(view.getUint16(localAt + 8, true)).toBe(0); // stored, not compressed
    expect(view.getUint32(localAt + 14, true)).toBe(crc);
    const localNameLen = view.getUint16(localAt + 26, true);
    const dataAt = localAt + 30 + localNameLen;
    entries.push({
      name,
      crc,
      data: bytes.slice(dataAt, dataAt + size),
      utf8: (view.getUint16(at + 8, true) & 0x0800) !== 0,
    });
    at += 46 + nameLen;
  }
  return { entries, count };
}

const enc = new TextEncoder();

describe('buildZip', () => {
  it('writes a valid zip with the right CRC-32 and contents', async () => {
    const blob = await buildZip([
      { name: 'hello.txt', bytes: enc.encode('hello') },
      { name: 'empty.pdf', bytes: new Uint8Array() },
    ]);
    expect(blob.type).toBe('application/zip');
    const { entries, count } = readZip(await blob.arrayBuffer());
    expect(count).toBe(2);
    expect(entries[0].name).toBe('hello.txt');
    expect(entries[0].crc).toBe(0x3610a686);
    expect(new TextDecoder().decode(entries[0].data)).toBe('hello');
    expect(entries[1].crc).toBe(0);
    expect(entries[1].data.length).toBe(0);
  });

  it('numbers repeated names, ignoring case, before the extension', async () => {
    const files = ['Nocturne.pdf', 'nocturne.pdf', 'Nocturne.pdf', 'README', 'README', '.hidden', '.hidden'];
    const blob = await buildZip(files.map((name) => ({ name, bytes: enc.encode(name) })));
    const names = readZip(await blob.arrayBuffer()).entries.map((e) => e.name);
    expect(names).toEqual([
      'Nocturne.pdf',
      'nocturne (2).pdf',
      'Nocturne (3).pdf',
      'README',
      'README (2)',
      '.hidden',
      '.hidden (2)',
    ]);
  });

  it('stores names as UTF-8', async () => {
    const blob = await buildZip([{ name: 'Dvořák – Humoreske 夜想曲.pdf', bytes: enc.encode('x') }]);
    const [entry] = readZip(await blob.arrayBuffer()).entries;
    expect(entry.name).toBe('Dvořák – Humoreske 夜想曲.pdf');
    expect(entry.utf8).toBe(true);
  });

  it('keeps many files byte for byte and reports progress for each', async () => {
    const files = Array.from({ length: 30 }, (_, i) => ({
      name: `part-${i}.pdf`,
      bytes: Uint8Array.from({ length: 1000 + i * 37 }, (_, j) => (i * 31 + j) & 0xff),
    }));
    const progress = vi.fn();
    const blob = await buildZip(files, progress);
    const { entries } = readZip(await blob.arrayBuffer());
    expect(entries).toHaveLength(30);
    entries.forEach((e, i) => expect(e.data).toEqual(files[i].bytes));
    expect(progress).toHaveBeenCalledTimes(30);
    expect(progress).toHaveBeenLastCalledWith(30, 30);
  });

  it('builds an empty zip', async () => {
    const blob = await buildZip([]);
    expect(blob.size).toBe(22);
    expect(readZip(await blob.arrayBuffer()).count).toBe(0);
  });
});

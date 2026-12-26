// Merges two versions of one score that were both changed since the last sync, so that
// markings made on one device and markings made on another are both kept. Pure: no
// storage, no network.
//
// Lists whose items carry an id (ink strokes, stickers, text labels, jump markers, recordings,
// practice log) merge item by item against the version both devices last agreed on (the "base"):
//   - added on either side: kept
//   - changed on one side only: that change is kept
//   - deleted on one side and untouched on the other: deleted
//   - deleted on one side and changed on the other: kept (an edit beats a delete)
//   - changed differently on both sides: the newer side's version
// Tags and playlists merge as sets the same way. Any other field takes the side that
// changed it, or the newer side when both did. Without a base (it was lost, or the score
// was matched up when a device joined), lists are joined, so no marking is ever lost.

import type { PageAnnotations } from '../../types/score';
import { stableStringify, type SyncScoreDoc } from './syncCore';

interface WithId {
  id: string;
}

const same = (a: unknown, b: unknown): boolean => stableStringify(a) === stableStringify(b);

/** Three-way merge of a list of items with ids. Order: this side's, then the other's new ones. */
export function mergeById<T extends WithId>(
  base: readonly T[] | null,
  local: readonly T[],
  remote: readonly T[],
  localNewer: boolean,
): T[] {
  const baseById = base ? new Map(base.map((x) => [x.id, x])) : null;
  const remoteById = new Map(remote.map((x) => [x.id, x]));
  const localIds = new Set(local.map((x) => x.id));
  const out: T[] = [];

  for (const l of local) {
    const r = remoteById.get(l.id);
    const b = baseById?.get(l.id);
    if (r) {
      if (same(l, r)) out.push(l);
      else if (b && same(b, l)) out.push(r);
      else if (b && same(b, r)) out.push(l);
      else out.push(localNewer ? l : r);
    } else if (baseById && b) {
      // Gone from the other side: deleted there. Keep it only if it changed here since.
      if (!same(b, l)) out.push(l);
    } else {
      out.push(l);
    }
  }
  for (const r of remote) {
    if (localIds.has(r.id)) continue;
    const b = baseById?.get(r.id);
    if (baseById && b) {
      // Deleted here. Keep it only if it changed over there since.
      if (!same(b, r)) out.push(r);
    } else {
      out.push(r);
    }
  }
  return out;
}

/** Three-way merge of a set of strings (tags, playlist ids), in this side's order. */
export function mergeSet(
  base: readonly string[] | null,
  local: readonly string[],
  remote: readonly string[],
): string[] {
  const baseSet = base ? new Set(base) : null;
  const localSet = new Set(local);
  const remoteSet = new Set(remote);
  const out: string[] = [];
  for (const x of local) {
    // Removed over there (it was in the base): removed.
    if (!remoteSet.has(x) && baseSet?.has(x)) continue;
    out.push(x);
  }
  for (const x of remote) {
    if (localSet.has(x)) continue;
    if (baseSet?.has(x)) continue; // removed here
    out.push(x);
  }
  return [...new Set(out)];
}

function mergeAnnotations(
  base: PageAnnotations | null,
  local: PageAnnotations,
  remote: PageAnnotations,
  localNewer: boolean,
): PageAnnotations {
  const merged: PageAnnotations = {
    strokes: mergeById(base?.strokes ?? (base ? [] : null), local.strokes ?? [], remote.strokes ?? [], localNewer),
    stickers: mergeById(base?.stickers ?? (base ? [] : null), local.stickers ?? [], remote.stickers ?? [], localNewer),
  };
  if (local.textLabels || remote.textLabels) {
    merged.textLabels = mergeById(
      base?.textLabels ?? (base ? [] : null),
      local.textLabels ?? [],
      remote.textLabels ?? [],
      localNewer,
    );
  }
  return merged;
}

/** Fields that only make sense together: they always come from the same side. */
const GROUPS: ReadonlyArray<ReadonlyArray<keyof SyncScoreDoc>> = [['pdfHash', 'pageCount']];

/**
 * Merges a score changed on both sides. `base` is the version both last agreed on (null if
 * unknown); `localNewer` settles a field or item changed differently on both sides.
 * The result keeps the local id.
 */
export function mergeScoreDocs(
  base: SyncScoreDoc | null,
  local: SyncScoreDoc,
  remote: SyncScoreDoc,
  localNewer: boolean,
): SyncScoreDoc {
  const out: Record<string, unknown> = { ...local };
  const L = local as unknown as Record<string, unknown>;
  const R = remote as unknown as Record<string, unknown>;
  const B = base as unknown as Record<string, unknown> | null;

  const special = new Set<string>([
    'id',
    'annotations',
    'jumpMarkers',
    'recordings',
    'practiceLog',
    'tags',
    'playlistIds',
  ]);
  const grouped = new Map<string, ReadonlyArray<string>>();
  for (const g of GROUPS) for (const k of g) grouped.set(k as string, g as ReadonlyArray<string>);

  /** Which side a field (or group of fields) comes from. */
  const pickSide = (keys: ReadonlyArray<string>): 'local' | 'remote' => {
    const val = (o: Record<string, unknown>) => keys.map((k) => o[k]);
    if (same(val(L), val(R))) return 'local';
    if (B) {
      if (same(val(B), val(L))) return 'remote';
      if (same(val(B), val(R))) return 'local';
    }
    return localNewer ? 'local' : 'remote';
  };

  const done = new Set<string>();
  for (const key of new Set([...Object.keys(L), ...Object.keys(R)])) {
    if (special.has(key) || done.has(key)) continue;
    const keys = grouped.get(key) ?? [key];
    const side = pickSide(keys);
    for (const k of keys) {
      done.add(k);
      const v = side === 'local' ? L[k] : R[k];
      if (v === undefined) delete out[k];
      else out[k] = v;
    }
  }

  out.annotations = mergeAnnotations(
    base?.annotations ?? null,
    local.annotations ?? { strokes: [], stickers: [] },
    remote.annotations ?? { strokes: [], stickers: [] },
    localNewer,
  );
  out.jumpMarkers = mergeById(base?.jumpMarkers ?? null, local.jumpMarkers ?? [], remote.jumpMarkers ?? [], localNewer);
  out.practiceLog = mergeById(base?.practiceLog ?? null, local.practiceLog ?? [], remote.practiceLog ?? [], localNewer);
  const recordings = mergeById(base ? (base.recordings ?? []) : null, local.recordings ?? [], remote.recordings ?? [], localNewer);
  if (recordings.length > 0) out.recordings = recordings;
  else delete out.recordings;
  out.tags = mergeSet(base?.tags ?? null, local.tags ?? [], remote.tags ?? []);
  out.playlistIds = mergeSet(base?.playlistIds ?? null, local.playlistIds ?? [], remote.playlistIds ?? []);
  out.id = local.id;
  return out as unknown as SyncScoreDoc;
}

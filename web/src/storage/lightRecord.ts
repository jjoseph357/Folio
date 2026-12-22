import type { InkStroke, ScoreRecord } from '../types/score';

/**
 * A compact copy of a score's record, for reading a whole library fast.
 *
 * Reading a record makes the browser build every point of every pen stroke in it, on the main
 * thread: with 1,500 scores, some of them marked, that was most of the time Folio took to
 * start. Here the points of all a score's strokes are one block of numbers, which costs
 * nothing to read, and the strokes are built from it the first time something asks for them.
 *
 * It is only a copy. The record itself stays in the `scores` store, whole and as it always
 * was, and it is what counts whenever the two differ (see readLight in db.ts).
 */
export interface LightRecord {
  id: string;
  /** The record with no strokes. */
  record: ScoreRecord;
  ink: PackedInk | null;
}

export interface PackedInk {
  /** The strokes without their points, as JSON: text is read as fast as a block of numbers. */
  strokes: string;
  /** Where each stroke's points end, in points. */
  ends: Uint32Array;
  /** x, y and pressure of every point, exactly as they were. */
  points: Float64Array;
}

/** Null when some stroke holds something this can't keep exactly: that record is left whole. */
export function toLight(record: ScoreRecord): LightRecord | null {
  const { strokes } = record.annotations;
  const bare = { ...record, annotations: { ...record.annotations, strokes: [] } };
  if (strokes.length === 0) return { id: record.id, record: bare, ink: null };
  let count = 0;
  for (const s of strokes) count += s.points.length;
  const ends = new Uint32Array(strokes.length);
  const points = new Float64Array(count * 3);
  let at = 0;
  for (let i = 0; i < strokes.length; i++) {
    for (const p of strokes[i].points) {
      if (!isPlainPoint(p)) return null;
      points[at++] = p.x;
      points[at++] = p.y;
      points[at++] = p.pressure;
    }
    ends[i] = at / 3;
  }
  const meta = strokes.map(({ points: _points, ...rest }) => rest);
  if (!meta.every(isPlainStroke)) return null;
  return { id: record.id, record: bare, ink: { strokes: JSON.stringify(meta), ends, points } };
}

function isPlainPoint(p: object): p is { x: number; y: number; pressure: number } {
  let keys = 0;
  for (const k in p) {
    if (k !== 'x' && k !== 'y' && k !== 'pressure') return false;
    if (typeof (p as Record<string, unknown>)[k] !== 'number') return false;
    keys++;
  }
  return keys === 3;
}

/** Only values JSON gives back exactly as they were. */
function isPlainStroke(stroke: object): boolean {
  return Object.values(stroke).every(
    (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v) && !Object.is(v, -0)),
  );
}

/** The record as the app knows it. Its strokes are built when first asked for. */
export function fromLight(light: LightRecord): ScoreRecord {
  const { record, ink } = light;
  if (!ink) return record;
  // Enumerable, so copying the annotations or writing them out sees the strokes as ever.
  Object.defineProperty(record.annotations, 'strokes', {
    configurable: true,
    enumerable: true,
    get(this: ScoreRecord['annotations']) {
      const strokes = unpack(ink);
      keepValue(this, strokes);
      return strokes;
    },
    set(this: ScoreRecord['annotations'], strokes: InkStroke[]) {
      keepValue(this, strokes);
    },
  });
  return record;
}

function keepValue(annotations: ScoreRecord['annotations'], strokes: InkStroke[]): void {
  Object.defineProperty(annotations, 'strokes', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: strokes,
  });
}

function unpack({ strokes, ends, points }: PackedInk): InkStroke[] {
  const meta = JSON.parse(strokes) as Omit<InkStroke, 'points'>[];
  let at = 0;
  return meta.map((stroke, i) => {
    const list: InkStroke['points'] = [];
    for (; at < ends[i]; at++) {
      list.push({ x: points[at * 3], y: points[at * 3 + 1], pressure: points[at * 3 + 2] });
    }
    return { ...stroke, points: list };
  });
}

/**
 * Whether the compact copies are of the records as they are now, told without reading the
 * records: `byUpdated` is their ids in the order they were last saved. Anything that saves a
 * record without its copy (an older version of Folio) stamps it with the time and so moves it
 * in that order. A copy without a time stamp can't be told, so it isn't counted.
 */
export function inStep(copies: readonly LightRecord[], byUpdated: readonly string[]): boolean {
  const have = new Map(copies.map((c) => [c.id, c.record.updatedAt]));
  const expected = byUpdated.filter((id) => have.has(id));
  const stamped = copies.filter((c) => typeof c.record.updatedAt === 'number');
  if (stamped.length !== expected.length) return false;
  stamped.sort((a, b) => a.record.updatedAt! - b.record.updatedAt! || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return stamped.every((c, i) => c.id === expected[i]);
}

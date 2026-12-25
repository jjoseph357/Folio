import type { InkPoint, StrokeTool } from '../types/score';

/** The pressure of a finger, a mouse, and a pen that doesn't measure it. */
export const NO_PRESSURE = 0.52;
/** The lightest a pen draws. */
const LIGHTEST = 0.08;

/**
 * What a pen reports, made into the pressure its ink is drawn with. A pen that has measured
 * pressure in this stroke reports 0 only as it lifts: that is its lightest touch. (Taken for a
 * pen that measures nothing, every stroke would swell to medium at its end.)
 */
export class PenPressure {
  /** The pen has reported a real pressure in this stroke. */
  measured = false;
  private hardest = 0;

  read(reported: number): number {
    if (reported <= 0) return this.measured ? LIGHTEST : NO_PRESSURE;
    this.measured = true;
    this.hardest = Math.max(this.hardest, reported);
    return Math.min(1, Math.max(LIGHTEST, reported));
  }

  /** For a dot: the pen's hardest press, whatever it reported as it landed. */
  get ofDot(): number {
    return this.measured ? Math.min(1, Math.max(LIGHTEST, this.hardest)) : NO_PRESSURE;
  }
}

/**
 * The points between which a stroke's pressures are real. Older versions gave a stroke's first
 * and last points NO_PRESSURE when the pen reported 0 there, which drew them as bulbs: those
 * take the pressure of the point next to them.
 */
export function measuredPart(points: InkPoint[]): [from: number, to: number] {
  const guessed = (p: InkPoint) => Math.abs(p.pressure - NO_PRESSURE) < 1e-6;
  const last = points.length - 1;
  let from = 0;
  while (from <= last && guessed(points[from])) from++;
  if (from > last) return [0, last];
  let to = last;
  while (guessed(points[to])) to--;
  return [from, to];
}

/** How far the edge of a saved stroke may be from where it was drawn, in page widths (zoomed in, less). */
const EDGE_TOLERANCE = 0.00015;

/** How much the ink's radius grows from no pressure to full, in page widths (see inkRadius). */
function pressureReach(tool: StrokeTool, width: number): number {
  if (tool === 'highlighter') return 0;
  return tool === 'pencil' ? width * 0.225 : width * 0.62;
}

/**
 * The points a stroke needs to look as it was drawn: its path within `tolerance` (page widths)
 * and its thickness too. By the path alone, a straight stroke keeps only its ends, and is as
 * thick as they are all the way: it would change under the hand as the pen lifts. Drawn on a page
 * enlarged `zoom` times, it is kept that much finer.
 */
export function simplifyInk(
  points: InkPoint[],
  tool: StrokeTool,
  width: number,
  tolerance: number,
  zoom = 1,
): InkPoint[] {
  const n = points.length;
  if (n <= 2) return [...points];
  const reach = pressureReach(tool, width);
  // How far along the stroke each point is: thickness changes evenly between the points kept.
  const along = [0];
  for (let i = 1; i < n; i++) {
    along.push(along[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const parts: Array<[number, number]> = [[0, n - 1]];
  for (let part = parts.pop(); part; part = parts.pop()) {
    const [from, to] = part;
    const a = points[from];
    const b = points[to];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    const run = along[to] - along[from];
    let worst = 1;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const p = points[i];
      const t = lengthSq > 1e-14 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq)) : 0;
      const off = Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) / (tolerance / zoom);
      const s = run > 0 ? (along[i] - along[from]) / run : 0;
      const thicker = (Math.abs(p.pressure - a.pressure - s * (b.pressure - a.pressure)) * reach) / (EDGE_TOLERANCE / zoom);
      const d = Math.max(off, thicker);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at < 0) continue;
    keep[at] = 1;
    parts.push([from, at], [at, to]);
  }
  return points.filter((_, i) => keep[i]);
}

import type { StickerItem, TextLabelItem } from '../types/score';
import { drawStamp, drawTextLabel, layoutTextLabel, stampReach } from './inkRenderer';

/** Stamps and text labels as pictures for an exported PDF: a PDF can't use the device's fonts. */
export interface MarkPictures {
  /** Sizes in pixels. */
  pictures: Array<{ width: number; height: number }>;
  /** Where they go: the centre on the page as shown (0–1), and the share of its width. */
  places: Array<{ picture: number; page: number; x: number; y: number; width: number }>;
  /** RGBA, one picture after the other. */
  pixels: Uint8Array;
}

/** Pixels across a page: about 380 dots per inch on Letter paper, sharp in print and zoomed in. */
const PAGE_PIXELS = 3200;
/** Safari refuses canvases much larger than this. */
const MAX_PIXELS = 12_000_000;

function toRgb(color: string): [number, number, number] {
  const n = /^#[0-9a-f]{6}$/i.test(color) ? parseInt(color.slice(1), 16) : 0;
  return [n >> 16, (n >> 8) & 255, n & 255];
}

/** The color at the label's edge. */
function edgeColor(lb: TextLabelItem): string {
  if (lb.bgShape !== 'none') {
    if (lb.borderColor && lb.borderWidth > 0) return lb.borderColor;
    if (lb.bgColor) return lb.bgColor;
  }
  return lb.textOutlineColor ?? lb.textColor;
}

/**
 * Draws every stamp and label as it looks on the page, the labels above the stamps. Marks that
 * look the same share one picture.
 */
export function drawMarkPictures(stamps: StickerItem[], labels: TextLabelItem[]): MarkPictures {
  const out: MarkPictures = { pictures: [], places: [], pixels: new Uint8Array(0) };
  if (stamps.length + labels.length === 0) return out;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Stamps and text could not be drawn');
  const known = new Map<string, { picture: number; width: number }>();
  const parts: Uint8ClampedArray[] = [];

  /**
   * Puts a mark on its page. `across` is the page's width in the picture's pixels, `draw` paints
   * the mark with its middle at the given point.
   */
  const add = (
    { page, x, y }: { page: number; x: number; y: number },
    look: string,
    size: { width: number; height: number; across: number; edge: string },
    draw: (cx: number, cy: number) => void,
  ) => {
    let drawn = known.get(look);
    if (!drawn) {
      const width = Math.ceil(size.width);
      const height = Math.ceil(size.height);
      canvas.width = width;
      canvas.height = height;
      draw(width / 2, height / 2);
      const { data } = ctx.getImageData(0, 0, width, height);
      // Clear pixels get the edge's color, or viewers blend a dark rim into it.
      const [r, g, b] = toRgb(size.edge);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] !== 0) continue;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
      }
      drawn = { picture: out.pictures.length, width: width / size.across };
      out.pictures.push({ width, height });
      parts.push(data);
      known.set(look, drawn);
    }
    out.places.push({ ...drawn, page, x, y });
  };

  for (const st of stamps) {
    const { symbol, color, scale, rotation } = st;
    let across = PAGE_PIXELS;
    let reach = stampReach(ctx, st, across);
    const area = reach.x * reach.y * 4;
    if (area > MAX_PIXELS) {
      across *= Math.sqrt(MAX_PIXELS / area);
      reach = stampReach(ctx, st, across);
    }
    // Room for soft edges.
    const size = { width: reach.x * 2 + 4, height: reach.y * 2 + 4, across, edge: color };
    add(st, JSON.stringify([symbol, color, scale, rotation]), size, (cx, cy) =>
      drawStamp(ctx, st, across, cx, cy),
    );
  }

  for (const lb of labels) {
    let across = PAGE_PIXELS;
    let layout = layoutTextLabel(ctx, lb, across);
    const area = layout.boxW * layout.boxH;
    if (area > MAX_PIXELS) {
      across *= Math.sqrt(MAX_PIXELS / area);
      layout = layoutTextLabel(ctx, lb, across);
    }
    const { id: _id, page: _page, x: _x, y: _y, text: _text, ...style } = lb;
    // Room for the outline of the letters and soft edges.
    const margin = Math.ceil(layout.outline + 2) * 2;
    const size = { width: layout.boxW + margin, height: layout.boxH + margin, across, edge: edgeColor(lb) };
    add(lb, JSON.stringify([layout.lines, style]), size, (cx, cy) =>
      drawTextLabel(ctx, lb, layoutTextLabel(ctx, lb, across), cx, cy),
    );
  }
  canvas.width = canvas.height = 0;

  out.pixels = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.pixels.set(p, at);
    at += p.length;
  }
  return out;
}

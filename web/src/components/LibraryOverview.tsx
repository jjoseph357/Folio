import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LibraryCoveredContext } from './libraryCover';
import { watchPictures } from '../engine/pictureCheck';
import { loadThumbnail } from '../storage/db';
import { coloringMarks, MARK_LABEL, MARK_VAR, type ScoreMark } from '../services/scoreMarks';

/**
 * A scaled-down map of the whole library (the Recently Played shelf, then the grid) pinned to
 * the right edge (an overview + detail
 * layout, after Gutwin & Cockburn's work on spatial overviews for finding and revisiting
 * items). Every card keeps the same place in the map as in the grid, so you learn where
 * things live. Favourites, the Recently Played shelf and the score opened last have the theme's
 * colours for them, as on the cards, and selected scores light up, so a scattered selection
 * stays visible while you scroll. Pressing or dragging anywhere on the map jumps the grid there.
 */

export interface OverviewItem {
  id: string;
  title: string;
  selected: boolean;
  favorite: boolean;
  /** What to mark it with, most important first (services/scoreMarks.ts); '' when switched off. */
  marks: string;
  /** Group heading this score starts, such as "B", a composer or a month: a landmark. */
  landmark?: string;
}

/** A score on the Recently Played shelf; its card there carries data-recent-id. */
export type OverviewRecent = Pick<OverviewItem, 'id' | 'title' | 'favorite' | 'marks'>;

/** Up to this many cards, the map is measured in the frame that changes them. */
const MEASURE_AT_ONCE = 240;

interface Tile {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** On the Recently Played shelf, not in the grid. */
  recent?: boolean;
}

interface LibraryOverviewProps {
  items: OverviewItem[];
  /** The scores on the Recently Played shelf; none while it is off or hidden. */
  recents: OverviewRecent[];
  /** The element that holds the shelf's cards, above the grid. */
  recentsRef: React.RefObject<HTMLElement | null>;
  /** The box the library scrolls in. */
  scrollRef: React.RefObject<HTMLElement | null>;
  /** The element that holds every card; cards carry data-score-id. */
  gridRef: React.RefObject<HTMLElement | null>;
  /** Pixels at the top of the window covered by sticky bars. */
  topInset: number;
  /** Pixels at the bottom of the window covered by floating bars. */
  bottomInset: number;
  /** Told whether the map is showing, so the grid can make room for it. */
  onVisibleChange?: (visible: boolean) => void;
  /** Whether to draw thumbnails in the tiles yet (not in the library's first frame). */
  thumbsReady?: boolean;
  /** Changes when the cards move to a different grid element (grouped or not). */
  gridKey?: string;
}

const RAIL_WIDTH = 46;
const GAP = 2;
/** Room around the tiles on the canvas for selection rings and group lines. */
const EDGE = 4;

// Each score's picture, shrunk to its tile once: the map keeps a few kilobytes per score,
// never a full-size decoded picture. null: the score has no picture.
const tilePictures = new Map<string, { w: number; h: number; image: HTMLCanvasElement } | null>();
const tilePicturesLoading = new Set<string>();

function requestTilePicture(id: string, w: number, h: number, onReady: () => void): void {
  if (tilePicturesLoading.has(id)) return;
  tilePicturesLoading.add(id);
  void loadThumbnail(id)
    .then(async (url) => {
      if (!url) {
        tilePictures.set(id, null);
        return;
      }
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      // Cover the tile, top of the page showing (as the cards do).
      const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
      const sw = w / scale;
      const sh = h / scale;
      canvas.getContext('2d')?.drawImage(img, (img.naturalWidth - sw) / 2, 0, sw, sh, 0, 0, w, h);
      tilePictures.set(id, { w, h, image: canvas });
    })
    .catch(() => undefined)
    .finally(() => {
      tilePicturesLoading.delete(id);
      onReady();
    });
}

export const LibraryOverview: React.FC<LibraryOverviewProps> = ({
  items,
  recents,
  recentsRef,
  scrollRef,
  gridRef,
  topInset,
  bottomInset,
  onVisibleChange,
  thumbsReady = true,
  gridKey,
}) => {
  const railRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [layout, setLayout] = useState<{
    tiles: Tile[];
    /** Where the mapped part of the page starts: the shelf, or the grid without one. */
    mapTop: number;
    gridHeight: number;
    railHeight: number;
    /** Grid pixels to map pixels, vertically. */
    scale: number;
  } | null>(null);
  const scrolled = useCallback(() => scrollRef.current?.scrollTop ?? 0, [scrollRef]);
  const [scrollY, setScrollY] = useState(scrolled);
  const [viewH, setViewH] = useState(() => window.innerHeight);
  const [pointerY, setPointerY] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  /**
   * A press or drag on the map. (While the page itself scrolled, Safari on iPad gave a moving
   * finger's position as if the page were still where it was a few frames ago, WebKit bug
   * 181954, and the library flickered between its ends. Only the box under the header scrolls
   * now, which that bug isn't about.)
   */
  const dragRef = useRef<{
    pointerId: number;
    /** The map's top on screen; it's pinned, so measured once per drag. */
    railTop: number;
    /** Map position to show and scroll to on the next frame. */
    pendingY: number | null;
    frame: number;
  } | null>(null);
  // What a frame of dragging needs from the latest render.
  const geometryRef = useRef({ mapTop: 0, scale: 1, topInset, visibleH: 1, railHeight: 1 });
  const dropDrag = useCallback(() => {
    if (dragRef.current?.frame) cancelAnimationFrame(dragRef.current.frame);
    dragRef.current = null;
    setDragging(false);
    setPointerY(null);
  }, []);
  useEffect(() => {
    const onHide = () => {
      if (document.hidden) dropDrag();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      if (dragRef.current?.frame) cancelAnimationFrame(dragRef.current.frame);
    };
  }, [dropDrag]);

  const manyItems = items.length > MEASURE_AT_ONCE;
  const measure = useCallback(() => {
    const grid = gridRef.current;
    const rail = railRef.current;
    if (!grid || !rail) return;
    const cards = grid.querySelectorAll<HTMLElement>('[data-score-id]');
    if (cards.length === 0) {
      setLayout(null);
      return;
    }
    const gridRect = grid.getBoundingClientRect();
    const gridHeight = Math.max(1, gridRect.height);
    const shelf = recentsRef.current;
    const top = shelf ? Math.min(shelf.getBoundingClientRect().top, gridRect.top) : gridRect.top;
    const mapHeight = gridRect.top - top + gridHeight;
    const xScale = RAIL_WIDTH / Math.max(1, gridRect.width);
    // Same scale both ways, so the map has the grid's shape; squeeze it vertically only when
    // the library is too long to fit.
    const scale = Math.min(xScale, rail.clientHeight / mapHeight);
    const railHeight = mapHeight * scale;
    const tiles: Tile[] = [];
    const add = (card: HTMLElement, id: string | undefined, recent?: boolean) => {
      const r = card.getBoundingClientRect();
      tiles.push({
        id: id ?? '',
        x: (r.left - gridRect.left) * xScale,
        y: (r.top - top) * scale,
        w: Math.max(2, r.width * xScale - GAP),
        h: Math.max(1, r.height * scale - GAP),
        recent,
      });
    };
    shelf
      ?.querySelectorAll<HTMLElement>('[data-recent-id]')
      .forEach((card) => add(card, card.dataset.recentId, true));
    cards.forEach((card) => add(card, card.dataset.scoreId));
    setLayout({ tiles, mapTop: top + scrolled(), gridHeight, railHeight, scale });
    // The page may have moved since the last scroll event reached here (the library putting
    // you back where you were, as it opens): the box showing the screen starts in place.
    setScrollY(scrolled());
    setViewH(window.innerHeight);
  }, [gridRef, recentsRef, scrolled]);

  // Re-measure whenever the cards or the grid's size change; not for a selection or a
  // favourite, which leave every card where it was.
  const order = useMemo(() => items.map((it) => it.id).join('\n'), [items]);
  const shelfOrder = useMemo(() => recents.map((it) => it.id).join('\n'), [recents]);
  useLayoutEffect(() => {
    if (!manyItems) {
      measure();
      return;
    }
    // A big library's new results show first, and the map follows a frame later.
    let timer = 0;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(measure);
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [measure, order, shelfOrder, gridKey, topInset, bottomInset, manyItems]);

  // Not while a score is open over the library: nothing to measure then. Observing again
  // on the way back measures once, in case the screen turned meanwhile.
  const covered = useContext(LibraryCoveredContext);
  useEffect(() => {
    if (covered) return;
    const grid = gridRef.current;
    const rail = railRef.current;
    if (!grid || !rail) return;
    // Cards filling in as the page scrolls change its height by a few pixels: the map is
    // measured again once the page rests, not on every step (that is every card's place).
    let scrolledAt = -Infinity;
    let timer = 0;
    const soon = () => {
      window.clearTimeout(timer);
      const wait = scrolledAt + 150 - performance.now();
      if (wait > 0) timer = window.setTimeout(soon, wait);
      // A big library fills in over several frames: measured once they are done.
      else if (manyItems) timer = window.setTimeout(measure, 120);
      else measure();
    };
    const onScroll = () => {
      scrolledAt = performance.now();
    };
    const ro = new ResizeObserver(soon);
    ro.observe(grid);
    ro.observe(rail);
    if (recentsRef.current) ro.observe(recentsRef.current);
    window.addEventListener('resize', measure);
    const scroller = scrollRef.current;
    scroller?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
      window.removeEventListener('resize', measure);
      scroller?.removeEventListener('scroll', onScroll);
    };
    // A change of sort can put the cards in a different grid element, and the shelf comes and
    // goes with a search.
  }, [gridRef, recentsRef, scrollRef, measure, gridKey, covered, manyItems, recents.length > 0]);

  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setScrollY(scrolled());
      });
    };
    const scroller = scrollRef.current;
    scroller?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller?.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scrollRef, scrolled]);

  // Kept between scroll steps: with a big library, building these took part of every frame.
  const byId = useMemo(() => new Map(items.map((it) => [it.id, it])), [items]);
  const recentById = useMemo(() => new Map(recents.map((it) => [it.id, it])), [recents]);
  const selectedCount = useMemo(() => items.filter((i) => i.selected).length, [items]);

  const visibleH = Math.max(1, viewH - topInset - bottomInset);
  // Only worth showing once the library runs well past one screen.
  const visible = !!layout && layout.railHeight > 4 && layout.gridHeight > visibleH * 1.15;

  useEffect(() => {
    onVisibleChange?.(visible);
    // The map went from under the finger: its end is never told.
    if (!visible) dropDrag();
  }, [visible, onVisibleChange, dropDrag]);

  // Redrawn when the theme's colours change.
  const [themeTick, setThemeTick] = useState(0);
  useEffect(() => {
    const mo = new MutationObserver(() => setThemeTick((t) => t + 1));
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class', 'data-theme'],
    });
    return () => mo.disconnect();
  }, []);
  // Redrawn (once a frame at most) as tile pictures arrive.
  const [pictureTick, setPictureTick] = useState(0);
  const pictureFrameRef = useRef(0);
  const pictureArrived = useCallback(() => {
    if (pictureFrameRef.current) return;
    pictureFrameRef.current = requestAnimationFrame(() => {
      pictureFrameRef.current = 0;
      setPictureTick((t) => t + 1);
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(pictureFrameRef.current), []);
  // iPadOS can empty the map and its pictures while Folio is behind another app
  // (engine/pictureCheck.ts). A few of the pictures speak for all of them.
  useEffect(
    () =>
      watchPictures({
        held: () => {
          const some = [...tilePictures.values()].flatMap((p) => p?.image ?? []).slice(0, 8);
          return canvasRef.current ? [canvasRef.current, ...some] : some;
        },
        lost: (empty) => {
          if ([...tilePictures.values()].some((p) => p && empty.has(p.image))) tilePictures.clear();
          pictureArrived();
        },
      }),
    [pictureArrived],
  );

  const gridTile = layout?.tiles.find((t) => !t.recent);
  const showThumbs = thumbsReady && !!gridTile && gridTile.h >= 12 && gridTile.w >= 9;

  // Every tile is drawn on one canvas: a map of a thousand scores is one element, and a
  // selection redraws it in well under a millisecond.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !layout || !visible) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = RAIL_WIDTH + 2 * EDGE;
    const cssH = layout.railHeight + 2 * EDGE;
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxW, pxH);
    ctx.setTransform(dpr, 0, 0, dpr, EDGE * dpr, EDGE * dpr);
    const css = getComputedStyle(canvas);
    const accent = css.getPropertyValue('--accent').trim() || '#6d5efc';
    const text = css.getPropertyValue('--text-primary').trim() || '#888';
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const markColor = (mark: string) => {
      const color = css.getPropertyValue(MARK_VAR[mark as ScoreMark]).trim();
      // Match System gives both at once, which a canvas can't read.
      const both = /^light-dark\((.+),(.+)\)$/.exec(color);
      return (both ? both[dark ? 2 : 1].trim() : color) || accent;
    };
    const muted = css.getPropertyValue('--text-muted').trim() || '#888';
    const box = (x: number, y: number, w: number, h: number, r: number) => {
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
      else ctx.rect(x, y, w, h);
      ctx.fill();
    };
    for (const t of layout.tiles) {
      const it = t.recent ? recentById.get(t.id) : byId.get(t.id);
      if (!it) continue;
      // The shelf's cards can't be selected, so nor can they here.
      const { selected = false, landmark } = t.recent ? {} : (it as OverviewItem);
      // A line where a group (letter, composer, month) starts, the first one under the shelf.
      if (landmark && t.x < 1) {
        ctx.globalAlpha = 0.4;
        ctx.fillStyle = muted;
        ctx.fillRect(-EDGE, t.y - 1, RAIL_WIDTH + 2 * EDGE, 1);
      }
      ctx.globalAlpha = 1;
      if (selected) {
        ctx.fillStyle = accent;
        box(t.x - 2, t.y - 2, t.w + 4, t.h + 4, 4);
      }
      const { marks } = it;
      // While scores are selected, those are what stands out.
      const markAlpha = selected || selectedCount === 0 ? 1 : 0.5;
      if (marks) {
        // A little larger than the rest, and the last opened framed as well: told apart by
        // more than their colour.
        const grow = selected ? 0 : 0.75;
        ctx.globalAlpha = markAlpha;
        if (marks[0] === 'l' && !selected) {
          ctx.fillStyle = text;
          box(t.x - 2, t.y - 2, t.w + 4, t.h + 4, 3);
        }
        ctx.fillStyle = markColor(marks[0]);
        box(t.x - grow, t.y - grow, t.w + 2 * grow, t.h + 2 * grow, 2);
        // Two things at once (a favorite played recently, say): split corner to corner.
        const second = coloringMarks(marks)[1];
        if (second) {
          ctx.fillStyle = markColor(second);
          ctx.beginPath();
          ctx.moveTo(t.x + t.w + grow, t.y - grow);
          ctx.lineTo(t.x + t.w + grow, t.y + t.h + grow);
          ctx.lineTo(t.x - grow, t.y + t.h + grow);
          ctx.fill();
        }
      } else if (!selected) {
        ctx.globalAlpha = 0.8;
        ctx.fillStyle = '#ece9df';
        box(t.x, t.y, t.w, t.h, 2);
      }
      if (showThumbs) {
        const w = Math.max(1, Math.round(t.w * dpr));
        const h = Math.max(1, Math.round(t.h * dpr));
        const picture = tilePictures.get(t.id);
        if (picture) {
          ctx.globalAlpha = marks ? 0.45 * markAlpha : selected ? 0.6 : 0.9;
          ctx.drawImage(picture.image, t.x, t.y, t.w, t.h);
        }
        // The shelf makes do with the grid's picture of the same score, whatever its size.
        const wrongSize = !!picture && !t.recent && (picture.w !== w || picture.h !== h);
        if (picture === undefined || wrongSize) {
          requestTilePicture(t.id, w, h, pictureArrived);
        }
      }
    }
    ctx.globalAlpha = 1;
  }, [layout, visible, byId, recentById, selectedCount, showThumbs, pictureTick, themeTick, pictureArrived]);

  if (!layout || !visible) {
    return (
      <div
        ref={railRef}
        aria-hidden
        className="pointer-events-none fixed right-[calc(0.5rem+var(--library-scrollbar,0px))] hidden sm:block"
        style={{ top: topInset + 8, bottom: bottomInset + 12, width: 0 }}
      />
    );
  }

  const { tiles, mapTop, railHeight, scale } = layout;
  const winTop = (scrollY + topInset - mapTop) * scale;
  const winH = visibleH * scale;
  geometryRef.current = { mapTop, scale, topInset, visibleH, railHeight };

  const jumpTo = (railY: number) => {
    const g = geometryRef.current;
    const docY = g.mapTop + railY / g.scale - g.topInset - g.visibleH / 2;
    scrollRef.current?.scrollTo({ top: Math.max(0, docY), behavior: 'auto' });
  };

  const railYFromEvent = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (!rect) return 0;
    return Math.min(railHeight, Math.max(0, e.clientY - rect.top));
  };

  /** The finger's place on the map during a drag. */
  const dragRailY = (e: React.PointerEvent) =>
    Math.min(geometryRef.current.railHeight, Math.max(0, e.clientY - dragRef.current!.railTop));

  // Scroll and redraw at most once a frame, however often the finger reports in (120 times
  // a second on newer iPads).
  const frameStep = () => {
    const d = dragRef.current;
    if (!d) return;
    d.frame = 0;
    if (d.pendingY === null) return;
    const y = d.pendingY;
    d.pendingY = null;
    jumpTo(y);
    setPointerY(y);
  };
  const endDrag = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (d.frame) cancelAnimationFrame(d.frame);
    // Land exactly where the finger stopped.
    if (d.pendingY !== null) jumpTo(d.pendingY);
    dropDrag();
  };

  // What sits under the pointer: the nearest tile and the landmark it belongs to.
  let hoverTitle = '';
  let hoverLandmark = '';
  let hoverMark = '';
  if (pointerY !== null) {
    let current = '';
    for (const t of tiles) {
      const it = t.recent ? recentById.get(t.id) : byId.get(t.id);
      const landmark = t.recent ? 'Recently Played' : byId.get(t.id)?.landmark;
      if (landmark && t.y <= pointerY) current = landmark;
      if (it && t.y <= pointerY && pointerY <= t.y + t.h + GAP) {
        hoverTitle = it.favorite ? `★ ${it.title}` : it.title;
        // The star says favorite.
        const opened = it.marks.includes('l') ? 'l' : it.marks.includes('r') ? 'r' : null;
        hoverMark = opened ? MARK_LABEL[opened] : '';
      }
    }
    hoverLandmark = current;
  }

  return (
    <div
      ref={railRef}
      className="library-float pointer-events-none fixed right-[calc(0.5rem+var(--library-scrollbar,0px))] z-30 hidden sm:block"
      style={{ top: topInset + 8, bottom: bottomInset + 12, width: RAIL_WIDTH }}
    >
    <div
      role="scrollbar"
      aria-orientation="vertical"
      aria-label="Library overview: press or drag to jump"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round((Math.max(0, winTop) / Math.max(1, railHeight - winH)) * 100)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        // A new press always counts. iPadOS doesn't always tell that the last one ended (a
        // system gesture took the finger, say), and waiting for that left the map dead.
        if (dragRef.current?.frame) cancelAnimationFrame(dragRef.current.frame);
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          // Already gone (lifted at once): the drag simply ends on pointerup.
        }
        const railTop = (e.currentTarget as HTMLElement).getBoundingClientRect().top;
        dragRef.current = {
          pointerId: e.pointerId,
          railTop,
          pendingY: null,
          frame: 0,
        };
        setDragging(true);
        const y = Math.min(railHeight, Math.max(0, e.clientY - railTop));
        setPointerY(y);
        jumpTo(y);
      }}
      onPointerMove={(e) => {
        const d = dragRef.current;
        if (d && d.pointerId === e.pointerId) {
          d.pendingY = dragRailY(e);
          if (!d.frame) d.frame = requestAnimationFrame(frameStep);
        } else if (!d && e.pointerType === 'mouse') {
          setPointerY(railYFromEvent(e));
        }
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse' && !dragging) setPointerY(null);
      }}
      className="pointer-events-auto relative cursor-pointer touch-none select-none"
      style={{ height: railHeight, width: RAIL_WIDTH }}
    >
      <div className="absolute -inset-1 rounded-xl bg-[var(--bg-surface)]/88 ring-1 ring-[var(--border-subtle)]" />

      <canvas
        ref={canvasRef}
        aria-hidden
        className="pointer-events-none absolute"
        style={{
          left: -EDGE,
          top: -EDGE,
          width: RAIL_WIDTH + 2 * EDGE,
          height: railHeight + 2 * EDGE,
        }}
      />

      {/* The part of the library on screen right now */}
      <div
        className="pointer-events-none absolute -inset-x-1 rounded-md border-2 border-[var(--accent)] bg-[var(--accent)]/10"
        style={{ top: Math.max(-2, winTop), height: Math.max(8, Math.min(winH, railHeight - Math.max(0, winTop) + 2)) }}
      />

      {selectedCount > 0 && (
        <span className="pointer-events-none absolute -top-1 -left-2 -translate-y-full rounded-full bg-[var(--accent)] px-1.5 text-[10px] font-bold text-[var(--accent-fg)] shadow">
          {selectedCount}
        </span>
      )}

      {pointerY !== null && (hoverLandmark || hoverTitle) && (
        <div
          className="pointer-events-none absolute right-full mr-3 flex w-max max-w-56 -translate-y-1/2 flex-col items-end rounded-xl bg-[var(--bg-surface)] px-3 py-1.5 text-right shadow-xl ring-1 ring-[var(--border-subtle)]"
          style={{ top: pointerY }}
        >
          {hoverLandmark && (
            <span className="max-w-full truncate text-xs font-bold text-[var(--accent)]">{hoverLandmark}</span>
          )}
          {hoverTitle && (
            <span className="max-w-52 truncate text-[11px] text-[var(--text-muted)]">{hoverTitle}</span>
          )}
          {hoverMark && (
            <span className="text-[11px] font-semibold text-[var(--text-primary)]">{hoverMark}</span>
          )}
        </div>
      )}
    </div>
    </div>
  );
};


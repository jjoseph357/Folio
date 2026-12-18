import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * A scaled-down map of the whole library grid pinned to the right edge (an overview + detail
 * layout, after Gutwin & Cockburn's work on spatial overviews for finding and revisiting
 * items). Every card keeps the same place in the map as in the grid, so you learn where
 * things live. Selected scores light up, so a scattered selection stays visible while you
 * scroll, and pressing or dragging anywhere on the map jumps the grid there.
 */

export interface OverviewItem {
  id: string;
  title: string;
  thumb?: string;
  selected: boolean;
  favorite: boolean;
  /** Group heading this score starts, such as "B", a composer or a month: a landmark. */
  landmark?: string;
}

interface Tile {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface LibraryOverviewProps {
  items: OverviewItem[];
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
}

const RAIL_WIDTH = 46;
const GAP = 2;

export const LibraryOverview: React.FC<LibraryOverviewProps> = ({
  items,
  gridRef,
  topInset,
  bottomInset,
  onVisibleChange,
  thumbsReady = true,
}) => {
  const railRef = useRef<HTMLDivElement | null>(null);
  const [layout, setLayout] = useState<{
    tiles: Tile[];
    gridTop: number;
    gridHeight: number;
    railHeight: number;
    /** Grid pixels to map pixels, vertically. */
    scale: number;
  } | null>(null);
  const [scrollY, setScrollY] = useState(() => window.scrollY);
  const [viewH, setViewH] = useState(() => window.innerHeight);
  const [pointerY, setPointerY] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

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
    const gridTop = gridRect.top + window.scrollY;
    const gridHeight = Math.max(1, gridRect.height);
    const xScale = RAIL_WIDTH / Math.max(1, gridRect.width);
    // Same scale both ways, so the map has the grid's shape; squeeze it vertically only when
    // the library is too long to fit.
    const scale = Math.min(xScale, rail.clientHeight / gridHeight);
    const railHeight = gridHeight * scale;
    const tiles: Tile[] = [];
    cards.forEach((card) => {
      const r = card.getBoundingClientRect();
      tiles.push({
        id: card.dataset.scoreId ?? '',
        x: (r.left - gridRect.left) * xScale,
        y: (r.top - gridRect.top) * scale,
        w: Math.max(2, r.width * xScale - GAP),
        h: Math.max(1, r.height * scale - GAP),
      });
    });
    setLayout({ tiles, gridTop, gridHeight, railHeight, scale });
    setViewH(window.innerHeight);
  }, [gridRef]);

  // Re-measure whenever the grid's size or contents change.
  useLayoutEffect(() => {
    measure();
  }, [measure, items, topInset, bottomInset]);

  useEffect(() => {
    const grid = gridRef.current;
    const rail = railRef.current;
    if (!grid || !rail) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(grid);
    ro.observe(rail);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
    // `items` too: a change of sort can put the cards in a different grid element.
  }, [gridRef, measure, items]);

  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setScrollY(window.scrollY);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  const visibleH = Math.max(1, viewH - topInset - bottomInset);
  // Only worth showing once the library runs well past one screen.
  const visible = !!layout && layout.railHeight > 4 && layout.gridHeight > visibleH * 1.15;

  useEffect(() => {
    onVisibleChange?.(visible);
  }, [visible, onVisibleChange]);

  if (!layout || !visible) {
    return (
      <div
        ref={railRef}
        aria-hidden
        className="pointer-events-none fixed right-2 hidden sm:block"
        style={{ top: topInset + 8, bottom: bottomInset + 12, width: 0 }}
      />
    );
  }

  const { tiles, gridTop, railHeight, scale } = layout;
  const winTop = (scrollY + topInset - gridTop) * scale;
  const winH = visibleH * scale;
  const showThumbs = thumbsReady && tiles.length > 0 && tiles[0].h >= 12 && tiles[0].w >= 9;
  const byId = new Map(items.map((it) => [it.id, it]));

  const jumpTo = (railY: number) => {
    const docY = gridTop + railY / scale - topInset - visibleH / 2;
    window.scrollTo({ top: Math.max(0, docY), behavior: 'auto' });
  };

  const railYFromEvent = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (!rect) return 0;
    return Math.min(railHeight, Math.max(0, e.clientY - rect.top));
  };

  // What sits under the pointer: the nearest tile and the landmark it belongs to.
  let hoverTitle = '';
  let hoverLandmark = '';
  if (pointerY !== null) {
    let current = '';
    for (const t of tiles) {
      const it = byId.get(t.id);
      if (it?.landmark && t.y <= pointerY) current = it.landmark;
      if (t.y <= pointerY && pointerY <= t.y + t.h + GAP) {
        hoverTitle = it?.title ?? '';
      }
    }
    hoverLandmark = current;
  }

  const selectedCount = items.filter((i) => i.selected).length;

  return (
    <div
      ref={railRef}
      className="pointer-events-none fixed right-2 z-30 hidden sm:block"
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
        e.preventDefault();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        setDragging(true);
        const y = railYFromEvent(e);
        setPointerY(y);
        jumpTo(y);
      }}
      onPointerMove={(e) => {
        const y = railYFromEvent(e);
        if (dragging) jumpTo(y);
        if (dragging || e.pointerType === 'mouse') setPointerY(y);
      }}
      onPointerUp={() => {
        setDragging(false);
        setPointerY(null);
      }}
      onPointerCancel={() => {
        setDragging(false);
        setPointerY(null);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse' && !dragging) setPointerY(null);
      }}
      className="pointer-events-auto relative cursor-pointer touch-none select-none"
      style={{ height: railHeight, width: RAIL_WIDTH }}
    >
      <div className="absolute -inset-1 rounded-xl bg-[var(--bg-surface)]/70 ring-1 ring-[var(--border-subtle)] backdrop-blur-sm" />

      {tiles.map((t) => {
        const it = byId.get(t.id);
        if (!it) return null;
        return (
          <React.Fragment key={t.id}>
            {it.landmark && t.x < 1 && (
              <div
                className="absolute -left-1 h-px bg-[var(--text-muted)]/40"
                style={{ top: t.y - 1, width: RAIL_WIDTH + 8 }}
              />
            )}
            <div
              className={`absolute overflow-hidden rounded-[2px] ${
                it.selected
                  ? 'bg-[var(--accent)] ring-2 ring-[var(--accent)]'
                  : 'bg-[#ece9df]/80'
              }`}
              style={{ left: t.x, top: t.y, width: t.w, height: t.h }}
            >
              {showThumbs && it.thumb && (
                <img
                  src={it.thumb}
                  alt=""
                  draggable={false}
                  className={`h-full w-full object-cover object-top ${it.selected ? 'opacity-60' : 'opacity-90'}`}
                />
              )}
              {it.favorite && !it.selected && (
                <span className="absolute top-0 right-0 h-1 w-1 rounded-full bg-amber-400" />
              )}
            </div>
          </React.Fragment>
        );
      })}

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
        </div>
      )}
    </div>
    </div>
  );
};

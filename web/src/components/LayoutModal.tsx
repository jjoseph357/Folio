import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  CopyPlus,
  Plus,
  RotateCcw,
  Rows2,
  Square,
  X,
} from 'lucide-react';
import { WindowHeader } from './WindowHeader';
import type { PdfRenderEngine } from '../engine/pdfRenderer';
import {
  clampFlipStep,
  type LayoutConfig,
  type PageAnnotations,
  type SpreadOrientation,
} from '../types/score';
import { AnnotatedThumbnail } from './AnnotatedThumbnail';

interface LayoutModalProps {
  open: boolean;
  totalPages: number;
  layout: LayoutConfig;
  annotations: PageAnnotations;
  annotationsVisible: boolean;
  engine: PdfRenderEngine | null;
  onChange: (next: LayoutConfig) => void;
  /** Half-page turns (a setting for every score; only with one page on screen). */
  halfPage: boolean;
  onHalfPageChange: (on: boolean) => void;
  onClose: () => void;
}

const TIMELINE_CARD_W = 104;
const TIMELINE_GAP = 10;
const TIMELINE_STRIDE = TIMELINE_CARD_W + TIMELINE_GAP;

const PALETTE_CARD_W = 64;
const PALETTE_GAP = 8;
const PALETTE_STRIDE = PALETTE_CARD_W + PALETTE_GAP;

export const LayoutModal: React.FC<LayoutModalProps> = ({
  open,
  totalPages,
  layout,
  annotations,
  annotationsVisible,
  engine,
  onChange,
  halfPage,
  onHalfPageChange,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const paletteScrollRef = useRef<HTMLDivElement | null>(null);

  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [diskHydrated, setDiskHydrated] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  // Horizontal virtualization state for both strips (keeps 1,000+ page PDFs at ~12 DOM cards & <3ms open!)
  const [timelineScrollLeft, setTimelineScrollLeft] = useState(0);
  const [timelineViewportW, setTimelineViewportW] = useState(720);
  const [paletteScrollLeft, setPaletteScrollLeft] = useState(0);
  const [paletteViewportW, setPaletteViewportW] = useState(720);

  const [jumpStepDraft, setJumpStepDraft] = useState('');
  const [appendPageDraft, setAppendPageDraft] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      setJumpStepDraft('');
      setAppendPageDraft('');
      requestAnimationFrame(() => {
        if (timelineScrollRef.current) {
          setTimelineViewportW(Math.max(240, timelineScrollRef.current.clientWidth));
        }
        if (paletteScrollRef.current) {
          setPaletteViewportW(Math.max(240, paletteScrollRef.current.clientWidth));
        }
      });
    } else if (!open && dialog.open) {
      engine?.cancelThumbnailTasks();
      dialog.close();
    }
  }, [open, engine]);

  useEffect(() => {
    setThumbs(engine ? engine.getCachedThumbnails() : {});
    setDiskHydrated(false);
  }, [engine]);

  // Observe strip container widths only while open
  useEffect(() => {
    if (!open) return;
    const tl = timelineScrollRef.current;
    const pl = paletteScrollRef.current;
    const ro = new ResizeObserver(() => {
      if (tl) setTimelineViewportW(Math.max(240, tl.clientWidth));
      if (pl) setPaletteViewportW(Math.max(240, pl.clientWidth));
    });
    if (tl) ro.observe(tl);
    if (pl) ro.observe(pl);
    return () => ro.disconnect();
  }, [open]);

  const hasCustomOrder = Boolean(layout.flipOrder && layout.flipOrder.length > 0);
  const activeLength = hasCustomOrder ? layout.flipOrder!.length : totalPages;

  // O(1) page lookup — avoids allocating a 1,137-element array unless the user actually edits the order!
  const pageAt = (idx: number): number =>
    hasCustomOrder ? layout.flipOrder![idx] : idx + 1;

  const materializeSequence = (): number[] =>
    hasCustomOrder
      ? [...layout.flipOrder!]
      : Array.from({ length: totalPages }, (_, i) => i + 1);

  // Compute virtualized visible ranges for BOTH horizontal strips (+3 overscan cards each side)
  const tlStart = Math.max(0, Math.floor(timelineScrollLeft / TIMELINE_STRIDE) - 3);
  const tlEnd = Math.min(
    activeLength - 1,
    Math.ceil((timelineScrollLeft + timelineViewportW) / TIMELINE_STRIDE) + 3,
  );

  const palStart = Math.max(0, Math.floor(paletteScrollLeft / PALETTE_STRIDE) - 4);
  const palEnd = Math.min(
    totalPages - 1,
    Math.ceil((paletteScrollLeft + paletteViewportW) / PALETTE_STRIDE) + 4,
  );

  // 1. Instant RAM + single-query IndexedDB batch hydration for all cached thumbnails
  useEffect(() => {
    if (!open || !engine) return;
    let cancelled = false;
    const ram = engine.getCachedThumbnails();
    if (Object.keys(ram).length > 0) {
      setThumbs((prev) => ({ ...prev, ...ram }));
    }
    engine
      .hydrateThumbnailsFromDisk()
      .then((hydrated) => {
        if (cancelled) return;
        if (Object.keys(hydrated).length > 0) {
          setThumbs((prev) => ({ ...prev, ...hydrated }));
        }
        setDiskHydrated(true);
      })
      .catch(() => {
        if (!cancelled) setDiskHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, engine]);

  // 2. Render ONLY the ~10-20 thumbnails currently visible in the two horizontal strips (4-way concurrent)
  useEffect(() => {
    if (!open || !engine || !diskHydrated) return;
    let cancelled = false;

    const visiblePages: number[] = [];
    const seen = new Set<number>();
    for (let i = tlStart; i <= tlEnd; i++) {
      const p = pageAt(i);
      if (p >= 1 && p <= totalPages && !seen.has(p)) {
        seen.add(p);
        visiblePages.push(p);
      }
    }
    for (let i = palStart; i <= palEnd; i++) {
      const p = i + 1;
      if (p >= 1 && p <= totalPages && !seen.has(p)) {
        seen.add(p);
        visiblePages.push(p);
      }
    }

    const currentRam = engine.getCachedThumbnails();
    const missing = visiblePages.filter((p) => !currentRam[p]);
    if (missing.length === 0) return;

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      let cursorIdx = 0;
      let pendingBatch: Record<number, string> = {};
      let flushTimer: number | null = null;

      const flush = () => {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (cancelled) return;
        const entries = pendingBatch;
        pendingBatch = {};
        if (Object.keys(entries).length > 0) {
          setThumbs((prev) => ({ ...prev, ...entries }));
        }
      };

      const worker = async () => {
        while (!cancelled) {
          const idx = cursorIdx++;
          if (idx >= missing.length) return;
          const p = missing[idx];
          const url = await engine.renderPageThumbnail(p, 140).catch(() => '');
          if (!cancelled && url) {
            pendingBatch[p] = url;
            if (idx < 6) flush();
            else if (flushTimer === null) flushTimer = window.setTimeout(flush, 32);
          }
        }
      };

      Promise.all(
        Array.from({ length: Math.min(4, missing.length) }, () => worker()),
      )
        .then(flush)
        .catch(() => undefined);
    }, 30);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, engine, diskHydrated, tlStart, tlEnd, palStart, palEnd, totalPages, layout.flipOrder]);

  const setPagesPerView = (pagesPerView: number) => {
    onChange({
      ...layout,
      pagesPerView,
      flipStep: clampFlipStep(pagesPerView, layout.flipStep),
    });
  };

  const setFlipStep = (flipStep: number) => {
    onChange({
      ...layout,
      flipStep: clampFlipStep(layout.pagesPerView, flipStep),
    });
  };

  const setOrientation = (orientation: SpreadOrientation) => {
    onChange({ ...layout, orientation });
  };

  const commitOrder = (next: number[]) => {
    onChange({ ...layout, flipOrder: next.length > 0 ? next : null });
  };

  const appendPage = (page: number) => {
    const seq = materializeSequence();
    seq.push(page);
    commitOrder(seq);
    // Scroll timeline to show newly appended page
    requestAnimationFrame(() => {
      const scroller = timelineScrollRef.current;
      if (scroller) {
        scroller.scrollTo({ left: scroller.scrollWidth, behavior: 'smooth' });
      }
    });
  };

  const duplicateAt = (idx: number) => {
    const next = materializeSequence();
    next.splice(idx + 1, 0, next[idx]);
    commitOrder(next);
  };

  const removeAt = (idx: number) => {
    if (activeLength <= 1) return;
    const next = materializeSequence();
    next.splice(idx, 1);
    commitOrder(next);
  };

  const moveAt = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= activeLength) return;
    const next = materializeSequence();
    [next[idx], next[target]] = [next[target], next[idx]];
    commitOrder(next);
  };

  const reorderDrop = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
    const next = materializeSequence();
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    commitOrder(next);
  };

  const resetOrder = () => {
    onChange({ ...layout, flipOrder: null });
  };

  const allowedFlipSteps = useMemo(
    () => Array.from({ length: Math.max(1, layout.pagesPerView) }, (_, i) => i + 1),
    [layout.pagesPerView],
  );

  const visibleTimelineItems = useMemo(() => {
    if (!open || activeLength <= 0) return [];
    const items: Array<{ idx: number; pageNum: number }> = [];
    for (let i = tlStart; i <= tlEnd; i++) {
      items.push({ idx: i, pageNum: hasCustomOrder ? layout.flipOrder![i] : i + 1 });
    }
    return items;
  }, [open, activeLength, tlStart, tlEnd, hasCustomOrder, layout.flipOrder]);

  const visiblePalettePages = useMemo(() => {
    if (!open || totalPages <= 0) return [];
    const pages: number[] = [];
    for (let i = palStart; i <= palEnd; i++) {
      pages.push(i + 1);
    }
    return pages;
  }, [open, totalPages, palStart, palEnd]);

  const timelineTotalW = Math.max(TIMELINE_CARD_W, activeLength * TIMELINE_STRIDE - TIMELINE_GAP);
  const paletteTotalW = Math.max(PALETTE_CARD_W, totalPages * PALETTE_STRIDE - PALETTE_GAP);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="layout-dialog-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(95vw,780px)]"
    >
      {/* Guard inner DOM on `open` so closing the modal mounts ZERO nodes during normal reading/flipping! */}
      {open && (
        <div className="flex min-h-0 flex-col">
          <WindowHeader
            id="layout-dialog-title"
            title="Page Layout & Visual Flip Timeline"
            onClose={onClose}
          />

          <div className="folio-window-body flex flex-col gap-5 px-5 pt-4 pb-5 sm:px-6 sm:pb-6">
            {/* Spread Controls Row */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[var(--text-muted)]">
                  Pages on Screen
                </span>
                <div className="grid grid-cols-4 gap-1.5">
                  {[1, 2, 3, 4].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setPagesPerView(n)}
                      className={`rounded-xl py-2 text-sm font-semibold transition-colors ${
                        layout.pagesPerView === n
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'bg-[var(--bg-elevated)] hover:opacity-85'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[var(--text-muted)]">
                  Flip Per Click (max {layout.pagesPerView})
                </span>
                <div className="flex gap-1.5">
                  {allowedFlipSteps.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setFlipStep(n)}
                      className={`flex-1 rounded-xl py-2 text-sm font-semibold transition-colors ${
                        layout.flipStep === n
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'bg-[var(--bg-elevated)] hover:opacity-85'
                      }`}
                    >
                      +{n}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[var(--text-muted)]">
                  Spread Orientation
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setOrientation('horizontal')}
                    className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition-colors ${
                      layout.orientation === 'horizontal'
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'bg-[var(--bg-elevated)] hover:opacity-85'
                    }`}
                  >
                    <Columns2 className="h-3.5 w-3.5" />
                    Side
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrientation('vertical')}
                    className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition-colors ${
                      layout.orientation === 'vertical'
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'bg-[var(--bg-elevated)] hover:opacity-85'
                    }`}
                  >
                    <Rows2 className="h-3.5 w-3.5" />
                    Stack
                  </button>
                </div>
              </div>
            </div>

            {/* Half-page turns: the screen first shows the top of the next page over the
                bottom of this one, so the end of a page and the start of the next are both
                in view while you play across the turn. */}
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="text-xs font-medium text-[var(--text-muted)]">Turn By</span>
                <span className="text-[11px] text-[var(--text-muted)]">
                  {layout.pagesPerView === 1
                    ? halfPage
                      ? 'Each turn shows the next page’s top half first, then the whole page'
                      : 'Each turn shows the whole next page'
                    : 'Half-page turns work with 1 page on screen'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:max-w-sm">
                {([false, true] as const).map((on) => (
                  <button
                    key={String(on)}
                    type="button"
                    aria-pressed={halfPage === on}
                    disabled={layout.pagesPerView !== 1 && on}
                    onClick={() => onHalfPageChange(on)}
                    className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition-colors disabled:opacity-40 ${
                      halfPage === on && (layout.pagesPerView === 1 || !on)
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'bg-[var(--bg-elevated)] hover:opacity-85'
                    }`}
                  >
                    {on ? <Rows2 className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
                    {on ? 'Half Page' : 'Whole Page'}
                  </button>
                ))}
              </div>
            </div>

            {/* Virtualized Visual Performance Timeline */}
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold">
                    Performance Flip Timeline
                  </span>
                  <span className="ml-2 text-xs text-[var(--text-muted)]">
                    {activeLength} pages · drag, reorder, or duplicate repeats
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {activeLength > 24 && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const n = parseInt(jumpStepDraft, 10);
                        if (!Number.isNaN(n) && timelineScrollRef.current) {
                          const clampedIdx = Math.max(0, Math.min(activeLength - 1, n - 1));
                          const left = Math.max(
                            0,
                            clampedIdx * TIMELINE_STRIDE - timelineViewportW / 2 + TIMELINE_CARD_W / 2,
                          );
                          timelineScrollRef.current.scrollTo({ left, behavior: 'smooth' });
                          setTimelineScrollLeft(left);
                        }
                        setJumpStepDraft('');
                      }}
                      className="flex items-center gap-1"
                    >
                      <input
                        type="number"
                        min={1}
                        max={activeLength}
                        value={jumpStepDraft}
                        onChange={(e) => setJumpStepDraft(e.target.value)}
                        placeholder="Scroll to #…"
                        className="w-24 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] outline-none focus:border-[var(--accent)]"
                      />
                    </form>
                  )}
                  {hasCustomOrder && (
                    <button
                      type="button"
                      onClick={resetOrder}
                      className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-[var(--accent)] hover:bg-[var(--bg-elevated)]"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Reset 1–{totalPages}
                    </button>
                  )}
                </div>
              </div>

              <div
                ref={timelineScrollRef}
                onScroll={(e) => setTimelineScrollLeft(e.currentTarget.scrollLeft)}
                onWheel={(e) => {
                  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                    e.currentTarget.scrollLeft += e.deltaY;
                  }
                }}
                className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3"
              >
                <div
                  className="relative"
                  style={{ width: `${timelineTotalW}px`, height: '190px' }}
                >
                  {visibleTimelineItems.map(({ idx, pageNum }) => {
                    const thumb = thumbs[pageNum];
                    const isDragging = dragIdx === idx;
                    return (
                      <div
                        key={`${idx}-${pageNum}`}
                        draggable
                        onDragStart={() => setDragIdx(idx)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => {
                          if (dragIdx !== null) reorderDrop(dragIdx, idx);
                          setDragIdx(null);
                        }}
                        onDragEnd={() => setDragIdx(null)}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: `${idx * TIMELINE_STRIDE}px`,
                          width: `${TIMELINE_CARD_W}px`,
                        }}
                        className={`group flex cursor-grab flex-col overflow-hidden rounded-xl border bg-[var(--bg-surface)] shadow-xs transition-colors active:cursor-grabbing ${
                          isDragging
                            ? 'scale-95 border-[var(--accent)] opacity-60'
                            : 'border-[var(--border-subtle)] hover:border-[var(--accent)]'
                        }`}
                      >
                        <div className="flex items-center justify-between bg-[var(--bg-elevated)]/70 px-2 py-1 text-[10px] font-semibold">
                          <span className="text-[var(--text-muted)]">#{idx + 1}</span>
                          <span className="rounded bg-[var(--accent)]/15 px-1.5 text-[var(--accent)]">
                            p.{pageNum}
                          </span>
                        </div>

                        <div className="relative aspect-[3/4] w-full bg-[#fbfaf6]">
                          <AnnotatedThumbnail
                            src={thumb}
                            alt={`Page ${pageNum}`}
                            annotations={annotations}
                            annotationsVisible={annotationsVisible}
                            pageNumber={pageNum}
                          />
                        </div>

                        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveAt(idx, -1)}
                            title="Move earlier"
                            aria-label="Move earlier"
                            className="rounded p-1 hover:bg-[var(--bg-elevated)] disabled:opacity-25"
                          >
                            <ChevronLeft className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => duplicateAt(idx)}
                            title="Duplicate page (for repeats)"
                            aria-label={`Duplicate page ${pageNum}`}
                            className="rounded p-1 text-[var(--accent)] hover:bg-[var(--bg-elevated)]"
                          >
                            <CopyPlus className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === activeLength - 1}
                            onClick={() => moveAt(idx, 1)}
                            title="Move later"
                            aria-label="Move later"
                            className="rounded p-1 hover:bg-[var(--bg-elevated)] disabled:opacity-25"
                          >
                            <ChevronRight className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={activeLength <= 1}
                            onClick={() => removeAt(idx)}
                            title="Remove from timeline"
                            aria-label="Remove from timeline"
                            className="rounded p-1 text-[var(--text-muted)] hover:bg-red-500/10 hover:text-red-500 disabled:opacity-25"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Virtualized Source Page Palette to Append Repeats */}
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)]">
                  <Plus className="h-3.5 w-3.5" /> Tap any original page to append to timeline
                </span>
                {totalPages > 24 && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const n = parseInt(appendPageDraft, 10);
                      if (!Number.isNaN(n) && n >= 1 && n <= totalPages) {
                        appendPage(n);
                      }
                      setAppendPageDraft('');
                    }}
                    className="flex items-center gap-1"
                  >
                    <input
                      type="number"
                      min={1}
                      max={totalPages}
                      value={appendPageDraft}
                      onChange={(e) => setAppendPageDraft(e.target.value)}
                      placeholder={`+ Append p.1-${totalPages}`}
                      className="w-36 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-semibold hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                    >
                      Add
                    </button>
                  </form>
                )}
              </div>
              <div
                ref={paletteScrollRef}
                onScroll={(e) => setPaletteScrollLeft(e.currentTarget.scrollLeft)}
                onWheel={(e) => {
                  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                    e.currentTarget.scrollLeft += e.deltaY;
                  }
                }}
                className="overflow-x-auto pb-1"
              >
                <div
                  className="relative"
                  style={{ width: `${paletteTotalW}px`, height: '108px' }}
                >
                  {visiblePalettePages.map((pageNum) => {
                    const thumb = thumbs[pageNum];
                    return (
                      <button
                        key={pageNum}
                        type="button"
                        onClick={() => appendPage(pageNum)}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: `${(pageNum - 1) * PALETTE_STRIDE}px`,
                          width: `${PALETTE_CARD_W}px`,
                        }}
                        className="flex flex-col overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] transition-colors hover:border-[var(--accent)]"
                      >
                        <div className="aspect-[3/4] w-full bg-[#fbfaf6]">
                          <AnnotatedThumbnail
                            src={thumb}
                            alt={`Original page ${pageNum}`}
                            annotations={annotations}
                            annotationsVisible={annotationsVisible}
                            pageNumber={pageNum}
                          />
                        </div>
                        <span className="py-0.5 text-center text-[10px] font-semibold">
                          + p.{pageNum}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
};

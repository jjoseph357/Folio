import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  computeClampedPixelSize,
  computeFitCssWidth,
  readerPictureHere,
  type PdfRenderEngine,
  type RenderedPage,
} from '../engine/pdfRenderer';
import {
  eraseAreaFromStrokes,
  inkOpacity,
  strokesTouchedBy,
  type InkChange,
} from '../engine/inkRenderer';
import {
  isDrawnInParts,
  partStyle,
  partToDraw,
  pictureDensity,
  zoomedPageSize,
  type PagePart,
} from '../engine/pagePart';
import { watchPictures, type Picture } from '../engine/pictureCheck';
import { LiveInkStroke, releaseLiveInkBuffer } from '../engine/liveInk';
import { NO_PRESSURE, simplifyInk } from '../engine/penPressure';
import { safeUuid } from '../utils/uuid';
import type { EraserMode } from './AnnotationDock';
import { InkLayers, type EraseHint } from './InkLayers';
import { getJumpButtonVisuals } from './JumpMarkerModal';
import { useCanvas } from '../hooks/useCanvas';
import { SharpPart } from './SharpPart';
import { buildTextOutlineShadow, hexToRgba } from './TextLabelModal';
import {
  getTextLabelFontCss,
  type AnnotationMode,
  type InkLayer,
  type InkPoint,
  type InkStroke,
  type JumpMarker,
  type StickerItem,
  type StickerPreset,
  type TextLabelItem,
} from '../types/score';

interface PageCanvasProps {
  pageNumber: number;
  engine: PdfRenderEngine;
  docReady: boolean;
  targetCssWidth: number;
  maxCssHeight: number;
  settledZoom: number;
  /** How many pages are up at once. */
  pagesShown: number;
  /** Tells when the page has moved under a finger, between two renders. */
  onViewMoved: (moved: () => void) => () => void;
  isPinching: boolean;
  annotationsVisible: boolean;
  jumpMarkersVisible: boolean;
  annotationMode: AnnotationMode;
  strokeColor: string;
  strokeWidth: number;
  strokeOpacity: number;
  inkLayer: InkLayer;
  eraserMode: EraserMode;
  eraserRadius: number;
  pencilOnly: boolean;
  activeSticker: StickerPreset;
  strokes: InkStroke[];
  stickers: StickerItem[];
  textLabels: TextLabelItem[];
  jumpMarkers: JumpMarker[];
  isHighlighted: boolean;
  spreadPosition?: 'single' | 'first' | 'middle' | 'last';
  spreadOrientation?: 'horizontal' | 'vertical';
  onAddStroke: (stroke: InkStroke) => void;
  onReplacePageStrokes: (
    pageNumber: number,
    nextPageStrokes: InkStroke[],
    pushUndo: boolean,
  ) => void;
  onAddSticker: (sticker: StickerItem) => void;
  onRemoveSticker: (id: string) => void;
  onRequestPlaceText: (pageNumber: number, x: number, y: number) => void;
  onEditTextLabel: (label: TextLabelItem) => void;
  onRemoveTextLabel: (id: string) => void;
  onMoveTextLabel: (id: string, x: number, y: number) => void;
  onTriggerJump: (marker: JumpMarker) => void;
  onRequestPlaceJump: (pageNumber: number, x: number, y: number) => void;
  onEditJump: (marker: JumpMarker) => void;
  onMoveJump: (id: string, x: number, y: number) => void;
  /** Shown until the page's own bitmap arrives, so a score never opens on a blank page. */
  previewSrc?: string;
}

export const PageCanvas: React.FC<PageCanvasProps> = ({
  pageNumber,
  previewSrc,
  engine,
  docReady,
  targetCssWidth,
  maxCssHeight,
  settledZoom,
  pagesShown,
  onViewMoved,
  isPinching,
  annotationsVisible,
  jumpMarkersVisible,
  annotationMode,
  strokeColor,
  strokeWidth,
  strokeOpacity,
  inkLayer,
  eraserMode,
  eraserRadius,
  pencilOnly,
  activeSticker,
  strokes,
  stickers,
  textLabels,
  jumpMarkers,
  isHighlighted,
  spreadPosition = 'single',
  spreadOrientation = 'horizontal',
  onAddStroke,
  onReplacePageStrokes,
  onAddSticker,
  onRemoveSticker,
  onRequestPlaceText,
  onEditTextLabel,
  onRemoveTextLabel,
  onMoveTextLabel,
  onTriggerJump,
  onRequestPlaceJump,
  onEditJump,
  onMoveJump,
}) => {
  const [pdfCanvasRef, pdfCanvas] = useCanvas();
  const [liveCanvasRef, liveCanvas] = useCanvas();
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [rendered, setRendered] = useState<RenderedPage | null>(() =>
    engine.getCachedPage(pageNumber, { width: targetCssWidth, maxHeight: maxCssHeight }),
  );
  const [renderError, setRenderError] = useState<string | null>(null);

  // Active pointer stroke state stored in refs (zero React re-renders during 120Hz Apple Pencil drawing)
  const activePointerId = useRef<number | null>(null);
  const tapStartRef = useRef<{ x: number; y: number; pt: InkPoint } | null>(null);
  // The stroke under the Pencil: painted at most once per frame, only what changed.
  const liveStrokeRef = useRef<LiveInkStroke | null>(null);
  const liveFrameRef = useRef<number | null>(null);
  // The page doesn't move during a stroke (a pinch cancels it), so measure it once per stroke.
  const strokeRectRef = useRef<DOMRect | null>(null);
  // An eraser drag works on its own copy of the page's strokes, shown as it goes, and hands it
  // to the reader once when the Pencil lifts: one save and one Undo step per drag.
  const eraseWorkingRef = useRef<InkStroke[] | null>(null);
  const eraseChangedRef = useRef(false);
  const eraseLastRef = useRef<{ x: number; y: number } | null>(null);
  const [eraseView, setEraseView] = useState<InkStroke[] | null>(null);
  // What erasing changed since the ink was last painted, so only those pixels are repainted.
  const eraseHintRef = useRef<EraseHint | null>(null);
  // The size ring under the eraser is moved directly: following the Pencil re-renders nothing.
  const eraserRingRef = useRef<HTMLDivElement | null>(null);
  const resetErase = () => {
    eraseWorkingRef.current = null;
    eraseChangedRef.current = false;
    eraseLastRef.current = null;
    setEraseView(null);
  };

  // Smooth drag-to-reposition for Jump Buttons (in jump mode) & Text Labels (in text mode)
  const [dragItem, setDragItem] = useState<{
    kind: 'text' | 'jump';
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const dragMetaRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef(false);
  const renderRequestRef = useRef<{
    engine: PdfRenderEngine;
    page: number;
    width: number;
    controller: AbortController;
  } | null>(null);

  // Synchronous 0ms RAM cache lookup on Render 1 (no extra React render cycle or white flash!)
  const zoomFactor = Math.max(1, settledZoom);
  const initialAspect =
    rendered && rendered.pageNumber === pageNumber
      ? rendered.aspectRatio
      : engine.getCachedAspect(pageNumber);
  // Zoomed in far, the page keeps its ordinary picture (and ink), and what is on the screen of
  // it is drawn over that in the screen's own pixels: see pagePart.ts.
  const density = pictureDensity(window.devicePixelRatio || 1, window.innerWidth, window.innerHeight);
  const zoomedSize = zoomedPageSize(
    computeFitCssWidth(targetCssWidth, maxCssHeight, initialAspect) * zoomFactor,
    initialAspect,
    density,
  );
  const [partsFail, setPartsFail] = useState(false);
  const inParts = !partsFail && engine.drawsParts && isDrawnInParts(zoomedSize, zoomFactor, pagesShown);
  const pictureZoom = inParts ? 1 : zoomFactor;
  const roomWidth = targetCssWidth * pictureZoom;
  const roomHeight = maxCssHeight * pictureZoom;
  const room = { width: roomWidth, maxHeight: roomHeight };
  const syncCached = engine.getCachedPage(pageNumber, room);

  const displayPage: RenderedPage | null =
    rendered &&
    rendered.pageNumber === pageNumber &&
    !engine.isSharp(syncCached, room) &&
    rendered.width >= (syncCached?.width ?? 0)
      ? rendered
      : syncCached;

  const aspectRatio = displayPage?.aspectRatio ?? initialAspect;
  const baseFitWidth = computeFitCssWidth(targetCssWidth, maxCssHeight, aspectRatio);
  const picture = readerPictureHere(baseFitWidth * pictureZoom, aspectRatio);
  const { width: pictureWidth, height: pictureHeight } = picture;
  // Real layout CSS size scales by settledZoom so Safari/Chrome composite at 1:1 native Retina pixels (zero CSS-scale blur!)
  const fitWidth = inParts ? zoomedSize.cssWidth : picture.cssWidth;
  const fitHeight = inParts ? zoomedSize.cssHeight : picture.cssHeight;

  // The part of the page on the screen, measured before the browser paints: after every render
  // (the page may have moved), and every so often while it moves under a finger.
  const [part, setPart] = useState<PagePart | null>(null);
  const partRef = useRef<PagePart | null>(null);
  const { width: zoomedWidth, height: zoomedHeight } = zoomedSize;
  const lookAt = (moving: boolean) => {
    const el = containerRef.current;
    const stage = el?.closest('main');
    if (!el || !stage || activePointerId.current !== null) return;
    let next: PagePart | null = null;
    if (inParts) {
      const box = el.getBoundingClientRect();
      const view = stage.getBoundingClientRect();
      // Being zoomed out, it is still laid out as large as it was. What the screen shows of it
      // would take far more pixels than the screen has: the part there is stays until the page
      // is laid out at its new size.
      if (box.width < zoomedSize.cssWidth * 0.9) return;
      next = partToDraw(
        {
          x0: (view.left - box.left) / box.width,
          y0: (view.top - box.top) / box.height,
          x1: (view.right - box.left) / box.width,
          y1: (view.bottom - box.top) / box.height,
        },
        { width: zoomedWidth, height: zoomedHeight },
        density,
        partRef.current,
        moving,
      );
    }
    if (next === partRef.current) return;
    partRef.current = next;
    setPart(next);
  };
  const lookAtRef = useRef(lookAt);
  lookAtRef.current = lookAt;
  useLayoutEffect(() => {
    if (inParts || partRef.current) lookAtRef.current(false);
  });
  useEffect(() => {
    if (!inParts) return;
    let lookedAt = 0;
    return onViewMoved(() => {
      const now = performance.now();
      if (now - lookedAt < 80) return;
      lookedAt = now;
      lookAtRef.current(true);
    });
  }, [inParts, onViewMoved]);
  // One measured for another size waits for the look that follows this render.
  const shownPart =
    inParts && part && part.pageWidth === zoomedWidth && part.pageHeight === zoomedHeight ? part : null;
  const shownPartStyle = shownPart ? partStyle(shownPart, zoomedSize) : undefined;

  // What the page canvas shows now, so it isn't cleared for a picture that is on its way again.
  const paintedPageRef = useRef<{ engine: PdfRenderEngine; page: number; w: number; h: number } | null>(null);
  // While Folio is behind another app, iPadOS can empty the canvases and the page's picture
  // (see pictureCheck.ts): on the way back, whatever is gone is painted again.
  const [repaint, setRepaint] = useState(0);
  const displayPageRef = useRef(displayPage);
  displayPageRef.current = displayPage;
  useEffect(
    () =>
      watchPictures({
        held: () =>
          [pdfCanvasRef.current, displayPageRef.current?.bitmap].filter(
            (p): p is Picture => !!p && p.width > 0,
          ),
        lost: (empty) => {
          if (pdfCanvasRef.current && empty.has(pdfCanvasRef.current)) {
            paintedPageRef.current = null;
            setRendered(null);
          }
          setRepaint((n) => n + 1);
        },
      }),
    [],
  );

  const discardLiveStroke = () => {
    if (liveFrameRef.current !== null) {
      cancelAnimationFrame(liveFrameRef.current);
      liveFrameRef.current = null;
    }
    liveStrokeRef.current?.dispose();
    liveStrokeRef.current = null;
    strokeRectRef.current = null;
  };
  const discardLiveStrokeRef = useRef(discardLiveStroke);
  discardLiveStrokeRef.current = discardLiveStroke;
  useEffect(() => () => discardLiveStrokeRef.current(), []);

  // Clear any in-progress live stroke if the reused canvas slot switches to a new page
  useLayoutEffect(() => {
    activePointerId.current = null;
    discardLiveStroke();
    resetErase();
    const liveCanvas = liveCanvasRef.current;
    if (liveCanvas) {
      liveCanvas.getContext('2d')?.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
    }
  }, [pageNumber]);

  // Immediately cancel & discard any in-progress 1-finger ink stroke if a 2-finger pinch begins!
  useEffect(() => {
    if (!isPinching) return;
    tapStartRef.current = null;
    if (activePointerId.current !== null) {
      try {
        liveCanvasRef.current?.releasePointerCapture(activePointerId.current);
      } catch {
        // Ignore if not captured
      }
      activePointerId.current = null;
    }
    discardLiveStroke();
    resetErase();
    const liveCanvas = liveCanvasRef.current;
    if (liveCanvas) {
      liveCanvas.getContext('2d')?.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
    }
  }, [isPinching]);

  // 1. Async fallback ONLY if the synchronous RAM cache didn't already satisfy this page/resolution
  useEffect(() => {
    let cancelled = false;
    const room = { width: roomWidth, maxHeight: roomHeight };
    const cached = engine.getCachedPage(pageNumber, room);

    setRenderError(null);

    // A zoom that settles on a new size makes this page's earlier, unfinished
    // render useless: drop it so the PDF.js worker starts on the new size at once.
    // (A render for a page we flipped away from is left to finish and stay cached.)
    const prev = renderRequestRef.current;
    if (prev && prev.engine === engine && prev.page === pageNumber && prev.width !== fitWidth) {
      prev.controller.abort();
    }
    renderRequestRef.current = null;

    // Drawn since this page was laid out (its draw ended in between): it has to be put up now.
    // Taken as already showing, the page would stay blank for good.
    if (cached && cached !== displayPage) setRendered(cached);
    if (engine.isSharp(cached, room)) {
      return;
    }
    const controller = new AbortController();
    const request = { engine, page: pageNumber, width: fitWidth, controller };
    renderRequestRef.current = request;

    (async () => {
      // Fast path: hydrate pre-rendered bitmap from IndexedDB (~3-8ms) even BEFORE PDF.js loads
      if (!cached) {
        const fromDisk = await engine.hydratePageFromDisk(pageNumber);
        if (!cancelled && fromDisk) {
          setRendered(fromDisk);
          if (engine.isSharp(fromDisk, room)) return;
        }
      }

      if (cancelled || (!docReady && !engine.isLoaded)) return;

      try {
        const page = await engine.renderPage(
          pageNumber,
          room,
          'urgent',
          controller.signal,
        );
        if (renderRequestRef.current === request) renderRequestRef.current = null;
        if (!cancelled) {
          setRendered(page);
          setRenderError(null);
        }
      } catch (err) {
        if (!cancelled) {
          const isCancel =
            err instanceof Error &&
            (err.name === 'RenderingCancelledException' ||
              err.message.toLowerCase().includes('cancelled'));
          if (isCancel) return;
          console.error(`[Folio] Failed to render page ${pageNumber}:`, err);
          setRenderError(err instanceof Error ? err.message : 'Could not render page');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [engine, docReady, pageNumber, roomWidth, roomHeight, repaint]);

  // 2. Paint PDF bitmap BEFORE browser paint (useLayoutEffect = true 1-frame zero-flash page flip!)
  useLayoutEffect(() => {
    const canvas = pdfCanvasRef.current;
    if (!canvas) return;
    const pxW = pictureWidth;
    const pxH = pictureHeight;
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (displayPage) {
      const bmp = displayPage.bitmap;
      const isClosedBitmap =
        typeof ImageBitmap !== 'undefined' &&
        bmp instanceof ImageBitmap &&
        bmp.width === 0;
      if (!isClosedBitmap) {
        try {
          ctx.drawImage(bmp, 0, 0, pxW, pxH);
          paintedPageRef.current = { engine, page: pageNumber, w: pxW, h: pxH };
          return;
        } catch (err) {
          console.error('[Folio] drawImage failed:', err);
        }
      }
    }
    // Its picture was lost, but it is still on the canvas: it stays until the new one is drawn.
    const painted = paintedPageRef.current;
    if (
      painted?.engine === engine &&
      painted.page === pageNumber &&
      painted.w === pxW &&
      painted.h === pxH
    ) {
      return;
    }
    paintedPageRef.current = null;
    ctx.fillStyle = '#fcfbf7';
    ctx.fillRect(0, 0, pxW, pxH);
  }, [displayPage, pictureWidth, pictureHeight, repaint]);

  // While erasing, the page shows the drag's own copy of its strokes.
  const paintStrokes = eraseView ?? strokes;
  const interactiveInk = annotationMode !== 'off';

  // The ink layers' canvases for the whole page. Supersampled to at least 2x for crisp
  // anti-aliased curves on 1x PC monitors (already 2x on Retina iPads, so no extra work there;
  // 0 bytes on unannotated pages!)
  const inkDpr = Math.max(window.devicePixelRatio || 1, 2);
  const { width: inkWidth, height: inkHeight } = computeClampedPixelSize(
    inParts ? picture.cssWidth : fitWidth,
    aspectRatio,
    inkDpr,
    3400,
    10_000_000,
  );
  const wholePage: PagePart = {
    pageWidth: inkWidth,
    pageHeight: inkHeight,
    x: 0,
    y: 0,
    width: inkWidth,
    height: inkHeight,
  };
  // The ink layers have painted what was erased by now (children's effects come first).
  useLayoutEffect(() => {
    eraseHintRef.current = null;
  }, [paintStrokes]);

  // Where the pen paints: the part on the screen, or the whole page.
  const livePart = inParts ? shownPart : wholePage;
  const liveWidth = livePart?.width ?? 0;
  const liveHeight = livePart?.height ?? 0;

  // Keep live overlay canvas sized crisply ONLY when an annotation tool is actually active
  useLayoutEffect(() => {
    if (!interactiveInk || liveWidth === 0) return;
    const canvas = liveCanvasRef.current;
    if (!canvas) return;
    if (canvas.width !== liveWidth || canvas.height !== liveHeight) {
      canvas.width = liveWidth;
      canvas.height = liveHeight;
    }
  }, [interactiveInk, liveWidth, liveHeight]);

  // The live ink's backing canvas is a page of pixels: give the memory back when the tools close.
  useEffect(() => {
    if (!interactiveInk) return;
    return () => releaseLiveInkBuffer();
  }, [interactiveInk]);

  // iPadOS hands quick successive Apple Pencil strokes to Scribble (handwriting-to-text) or
  // to Safari's double-tap gesture, which then swallow the pointer events: the stroke never
  // draws. Cancelling the Pencil's touch events on the ink surface keeps them ours. Pointer
  // events still arrive. Only for draw/erase tools, so taps that place stickers, text and
  // jump buttons keep their click.
  const blocksPencilGestures =
    annotationMode === 'pen' ||
    annotationMode === 'pencil' ||
    annotationMode === 'highlighter' ||
    annotationMode === 'eraser';
  useEffect(() => {
    const canvas = liveCanvasRef.current;
    if (!canvas || !blocksPencilGestures) return;
    const onTouch = (e: TouchEvent) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        if ((e.changedTouches[i] as Touch & { touchType?: string }).touchType === 'stylus') {
          if (e.cancelable) e.preventDefault();
          return;
        }
      }
    };
    const opts: AddEventListenerOptions = { passive: false };
    canvas.addEventListener('touchstart', onTouch, opts);
    canvas.addEventListener('touchmove', onTouch, opts);
    return () => {
      canvas.removeEventListener('touchstart', onTouch, opts);
      canvas.removeEventListener('touchmove', onTouch, opts);
    };
  }, [blocksPencilGestures, interactiveInk]);

  const toNormPoint = useCallback((e: PointerEvent | React.PointerEvent, pageRect?: DOMRect | null): InkPoint | null => {
    const el = containerRef.current;
    if (!el) return null;
    const rect = pageRect ?? el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y, pressure: e.pointerType === 'pen' ? e.pressure : NO_PRESSURE };
  }, []);

  const scheduleLivePaint = () => {
    if (liveFrameRef.current !== null) return;
    liveFrameRef.current = requestAnimationFrame(() => {
      liveFrameRef.current = null;
      liveStrokeRef.current?.render();
    });
  };

  const isDrawingTool =
    annotationMode === 'pen' ||
    annotationMode === 'pencil' ||
    annotationMode === 'highlighter';

  const isTapPlaceTool =
    annotationMode === 'jump' ||
    annotationMode === 'text' ||
    annotationMode === 'sticker';

  const eraserPx = eraserRadius * 2 * fitWidth;
  const placeEraserRing = (pt: InkPoint | null) => {
    const ring = eraserRingRef.current;
    if (!ring) return;
    if (!pt) {
      ring.style.display = 'none';
      return;
    }
    ring.style.left = `${pt.x * 100}%`;
    ring.style.top = `${pt.y * 100}%`;
    ring.style.display = '';
  };

  /**
   * Erases along the eraser's path from where it last was to pt, on the drag's own copy of the
   * strokes, in steps shorter than what it takes away at once, so a fast swipe misses nothing in between.
   * Returns whether anything was erased.
   */
  const eraseTo = (pt: InkPoint): boolean => {
    const working = eraseWorkingRef.current;
    if (!working) return false;
    const last = eraseLastRef.current;
    eraseLastRef.current = { x: pt.x, y: pt.y };
    const aspect = aspectRatio > 0.05 ? aspectRatio : 0.77;
    const dist = last ? Math.hypot(pt.x - last.x, (pt.y - last.y) / aspect) : 0;
    const steps = last ? Math.max(1, Math.ceil(dist / Math.max(0.001, eraserRadius * 0.5))) : 1;
    let next = working;
    const changes: InkChange[] = [];
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = last ? last.x + (pt.x - last.x) * t : pt.x;
      const y = last ? last.y + (pt.y - last.y) * t : pt.y;
      if (eraserMode === 'area') {
        next = eraseAreaFromStrokes(next, pageNumber, x, y, eraserRadius, aspectRatio, changes)
          .nextStrokes;
      } else {
        const hits = strokesTouchedBy(next, pageNumber, x, y, eraserRadius, aspectRatio);
        if (hits.length > 0) {
          const gone = new Set(hits);
          next = next.filter((s) => !gone.has(s));
          for (const stroke of hits) changes.push({ stroke, runs: [stroke.points] });
        }
      }
    }
    if (next === working) return false;
    eraseWorkingRef.current = next;
    eraseChangedRef.current = true;
    const hint = eraseHintRef.current;
    if (hint && hint.to === working) {
      hint.to = next;
      for (const c of changes) hint.changes.push(c);
    } else {
      eraseHintRef.current = { from: working, to: next, changes };
    }
    return true;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (annotationMode === 'off' || isPinching) return;
    // Palm rejection ONLY ignores finger touches during freehand drawing/erasing,
    // NEVER blocking finger taps to place Jump buttons, Text labels, or Stickers on iPad!
    if (pencilOnly && e.pointerType === 'touch' && !isTapPlaceTool) return;
    // Allow middle-button or Alt+drag to pan even while annotating
    if (e.button === 1 || e.altKey) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    // If a second touch finger lands while drawing with finger, cancel the stroke so two-finger pinch-zoom takes over!
    if (!e.isPrimary && e.pointerType === 'touch') {
      activePointerId.current = null;
      discardLiveStroke();
      resetErase();
      const liveCanvas = liveCanvasRef.current;
      if (liveCanvas) {
        liveCanvas.getContext('2d')?.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
      }
      return;
    }

    const pt = toNormPoint(e);
    if (!pt) return;

    e.stopPropagation();

    // Defer Jump / Text / Sticker placement until pointerup/click completes so:
    // 1. Opening a <dialog closedby="any"> never gets instantly dismissed by the same tap's click on the backdrop!
    // 2. Starting a 2-finger pinch-zoom never accidentally drops a sticker or opens a modal!
    if (isTapPlaceTool) {
      tapStartRef.current = { x: e.clientX, y: e.clientY, pt };
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    activePointerId.current = e.pointerId;

    if (annotationMode === 'eraser') {
      placeEraserRing(pt);
      strokeRectRef.current = containerRef.current?.getBoundingClientRect() ?? null;
      eraseWorkingRef.current = strokes;
      eraseChangedRef.current = false;
      eraseLastRef.current = null;
      if (eraseTo(pt)) setEraseView(eraseWorkingRef.current);
      return;
    }

    if (isDrawingTool) {
      discardLiveStroke();
      const canvas = e.currentTarget;
      if (canvas.width === 0 || canvas.height === 0 || !livePart) return;
      strokeRectRef.current = containerRef.current?.getBoundingClientRect() ?? null;
      const live = new LiveInkStroke(canvas, annotationMode, strokeColor, strokeWidth, livePart, zoomFactor);
      live.add(pt);
      liveStrokeRef.current = live;
      scheduleLivePaint();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isPinching) return;
    if (annotationMode === 'eraser' && !(pencilOnly && e.pointerType === 'touch')) {
      const dragging = activePointerId.current === e.pointerId;
      placeEraserRing(toNormPoint(e, dragging ? strokeRectRef.current : null));
    }
    if (activePointerId.current !== e.pointerId) return;
    e.stopPropagation();

    const native = e.nativeEvent;
    const events =
      typeof native.getCoalescedEvents === 'function'
        ? native.getCoalescedEvents()
        : [native];
    const samples = events.length > 0 ? events : [native];

    if (annotationMode === 'eraser') {
      const rect = strokeRectRef.current;
      let changed = false;
      for (const sample of samples) {
        const pt = toNormPoint(sample, rect);
        if (pt && eraseTo(pt)) changed = true;
      }
      if (changed) setEraseView(eraseWorkingRef.current);
      return;
    }

    const live = liveStrokeRef.current;
    if (isDrawingTool && live) {
      const rect = strokeRectRef.current;
      for (const sample of samples) {
        const pt = toNormPoint(sample, rect);
        if (pt) live.add(pt);
      }
      scheduleLivePaint();
    }
  };

  const finalizePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerId.current !== e.pointerId) return;
    activePointerId.current = null;
    e.stopPropagation();

    if (eraseWorkingRef.current) {
      if (eraseChangedRef.current) {
        onReplacePageStrokes(pageNumber, eraseWorkingRef.current, true);
      }
      resetErase();
    }

    const points = liveStrokeRef.current?.finished() ?? [];
    discardLiveStroke();

    if (isDrawingTool && points.length > 0) {
      const simplified = simplifyInk(
        points,
        annotationMode,
        strokeWidth,
        annotationMode === 'highlighter' ? 0.0018 : 0.0004,
        zoomFactor,
      );
      onAddStroke({
        id: safeUuid(),
        page: pageNumber,
        tool: annotationMode,
        color: strokeColor,
        width: strokeWidth,
        opacity: strokeOpacity,
        layer: annotationMode === 'highlighter' ? 'behind' : inkLayer,
        points: simplified,
      });
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isTapPlaceTool || isPinching) return;
    const start = tapStartRef.current;
    tapStartRef.current = null;
    if (!start) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 14) return;
    e.stopPropagation();

    const { pt } = start;
    if (annotationMode === 'sticker') {
      onAddSticker({
        id: safeUuid(),
        page: pageNumber,
        symbol: activeSticker.symbol,
        label: activeSticker.label,
        x: pt.x,
        y: pt.y,
        scale: 1,
        rotation: 0,
        color: strokeColor,
      });
    } else if (annotationMode === 'text') {
      onRequestPlaceText(pageNumber, pt.x, pt.y);
    } else if (annotationMode === 'jump') {
      onRequestPlaceJump(pageNumber, pt.x, pt.y);
    }
  };

  const cursorClass =
    annotationMode === 'off'
      ? ''
      : annotationMode === 'eraser'
        ? 'cursor-cell'
        : annotationMode === 'sticker' || annotationMode === 'jump'
          ? 'cursor-crosshair'
          : 'cursor-crosshair';

  return (
    <div
      ref={containerRef}
      data-page={pageNumber}
      style={{ width: `${fitWidth}px`, height: `${fitHeight}px` }}
      className={`relative shrink-0 ${inParts ? '' : 'overflow-hidden'} ${
        inParts
          ? ''
          : spreadPosition === 'single'
          ? 'rounded-[6px] ring-1 ring-black/10 dark:ring-white/10'
          : spreadOrientation === 'vertical'
            ? `${spreadPosition === 'first' ? 'rounded-t-[6px]' : spreadPosition === 'last' ? 'rounded-b-[6px]' : ''}`
            : `${spreadPosition === 'first' ? 'rounded-l-[6px]' : spreadPosition === 'last' ? 'rounded-r-[6px]' : ''}`
      } ${isHighlighted ? 'page-jump-pulse' : ''}`}
    >
      {/* The whole page. Zoomed in far it is not laid out larger but enlarged, and the page's own
          box paints nothing: an iPad may paint all of a box whose edge is on the screen, and at
          16 times the size that is hundreds of megabytes. */}
      <div
        className="pointer-events-none absolute top-0 left-0 bg-[#fcfbf7]"
        style={
          inParts
            ? {
                width: `${picture.cssWidth}px`,
                height: `${picture.cssHeight}px`,
                transform: `scale(${fitWidth / picture.cssWidth}, ${fitHeight / picture.cssHeight})`,
                transformOrigin: '0 0',
              }
            : { width: '100%', height: '100%' }
        }
      >
      {/* Layer 1: Cached PDF Bitmap */}
      <canvas
        ref={pdfCanvas}
        className="pointer-events-none absolute inset-0 h-full w-full"
      />
      {!displayPage && previewSrc && (
        <img
          src={previewSrc}
          alt=""
          draggable={false}
          decoding="sync"
          className="pointer-events-none absolute inset-0 h-full w-full object-contain"
        />
      )}

      {/* Layer 2: The page's finished ink, behind and over the notes */}
      {annotationsVisible && <InkLayers strokes={paintStrokes} part={wholePage} eraseHint={eraseHintRef} />}
      </div>

      {/* What lies over the whole page, or zoomed in far, over the part on the screen: that part,
          sharp, its ink, and the ink under the pen. By itself then, so blending the ink takes no
          more than the part. */}
      <div
        className={`pointer-events-none absolute ${shownPartStyle ? 'isolate' : 'inset-0'}`}
        style={shownPartStyle ?? (inParts ? { display: 'none' } : undefined)}
      >
      {shownPart && (
        <>
          <SharpPart
            key={pageNumber}
            engine={engine}
            pageNumber={pageNumber}
            part={shownPart}
            onFailed={() => setPartsFail(true)}
          />
          {annotationsVisible && (
            <InkLayers strokes={paintStrokes} part={shownPart} eraseHint={eraseHintRef} />
          )}
        </>
      )}

      {/* Layer 3: Active 120Hz Apple Pencil Overlay (mounted ONLY when an annotation tool is active!) */}
      {interactiveInk && (
        <canvas
          ref={liveCanvas}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finalizePointer}
          onPointerCancel={finalizePointer}
          onClick={handleCanvasClick}
          onPointerLeave={() => placeEraserRing(null)}
          className={`ink-surface pointer-events-auto absolute inset-0 h-full w-full ${cursorClass}`}
          style={{
            // Live ink is painted opaque; the stroke's opacity is applied here, once, so the
            // pieces painted frame by frame never darken where they overlap.
            opacity: isDrawingTool ? inkOpacity(annotationMode, strokeOpacity) : undefined,
            mixBlendMode:
              (annotationMode === 'pen' || annotationMode === 'pencil') && inkLayer === 'over'
                ? 'normal'
                : 'multiply',
          }}
        />
      )}
      </div>

      {/* The line between two pages lies over the edge: as a border it would squeeze the picture. */}
      {(spreadPosition === 'middle' || spreadPosition === 'last') && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute top-0 left-0 bg-[#d4d4d8] ${
            spreadOrientation === 'vertical' ? 'h-px w-full' : 'h-full w-px'
          }`}
        />
      )}

      {/* What the eraser covers, at its true size. A ring too small to see round the pen is a dot,
          with a wider ring to find it by. */}
      {annotationMode === 'eraser' && (
        <div
          ref={eraserRingRef}
          style={{
            display: 'none',
            width: `${Math.max(2, eraserPx)}px`,
            height: `${Math.max(2, eraserPx)}px`,
            transform: 'translate(-50%, -50%)',
          }}
          data-eraser=""
          className={`pointer-events-none absolute z-20 rounded-full ${
            eraserPx < 10
              ? eraserMode === 'area'
                ? 'bg-amber-600 outline outline-offset-4 outline-amber-600'
                : 'bg-rose-600 outline outline-offset-4 outline-rose-600'
              : eraserMode === 'area'
                ? 'border-2 border-amber-500 bg-amber-500/10'
                : 'border-2 border-rose-500 bg-rose-500/10'
          }`}
        />
      )}

      {/* Layer 4: Musical Stickers */}
      {annotationsVisible &&
        stickers.map((st) => (
          <button
            key={st.id}
            type="button"
            onClick={(e) => {
              if (annotationMode === 'eraser') {
                e.stopPropagation();
                onRemoveSticker(st.id);
              }
            }}
            title={
              annotationMode === 'eraser'
                ? `Erase ${st.label}`
                : st.label
            }
            style={{
              left: `${st.x * 100}%`,
              top: `${st.y * 100}%`,
              color: st.color,
              fontSize: `${Math.max(14, fitWidth * 0.032 * st.scale)}px`,
              transform: `translate(-50%, -50%) rotate(${st.rotation}deg)`,
            }}
            className={`absolute select-none whitespace-nowrap font-serif font-bold italic leading-none tracking-tight drop-shadow-[0_1px_1px_rgba(255,255,255,0.85)] ${
              annotationMode === 'eraser'
                ? 'pointer-events-auto cursor-pointer rounded px-1 hover:bg-red-500/20 hover:ring-1 hover:ring-red-500'
                : 'pointer-events-none'
            }`}
          >
            {st.symbol}
          </button>
        ))}

      {/* Layer 4b: Rich Customizable Text Labels (tap to edit or drag to move in Text mode; tap to erase in Eraser mode) */}
      {annotationsVisible &&
        textLabels.map((lb) => {
          const isDragging = dragItem?.kind === 'text' && dragItem.id === lb.id;
          const posX = isDragging ? dragItem.x : lb.x;
          const posY = isDragging ? dragItem.y : lb.y;
          const scale = fitWidth / 640;
          const scaledFontPx = Math.max(9, lb.fontSize * scale);
          const radius =
            lb.bgShape === 'pill'
              ? '9999px'
              : lb.bgShape === 'rounded'
                ? `${Math.max(4, 9 * scale)}px`
                : lb.bgShape === 'square'
                  ? '2px'
                  : '0px';
          const interactive = annotationMode === 'text' || annotationMode === 'eraser';

          return (
            <button
              key={lb.id}
              type="button"
              onPointerDown={(e) => {
                if (annotationMode !== 'text') return;
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                dragMetaRef.current = {
                  pointerId: e.pointerId,
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  moved: false,
                };
                setDragItem({ kind: 'text', id: lb.id, x: lb.x, y: lb.y });
              }}
              onPointerMove={(e) => {
                const meta = dragMetaRef.current;
                if (!meta || meta.pointerId !== e.pointerId || !isDragging) return;
                e.stopPropagation();
                if (
                  Math.abs(e.clientX - meta.startClientX) > 5 ||
                  Math.abs(e.clientY - meta.startClientY) > 5
                ) {
                  meta.moved = true;
                }
                if (meta.moved) {
                  const pt = toNormPoint(e);
                  if (pt) {
                    setDragItem({
                      kind: 'text',
                      id: lb.id,
                      x: Math.max(0.04, Math.min(0.96, pt.x)),
                      y: Math.max(0.03, Math.min(0.97, pt.y)),
                    });
                  }
                }
              }}
              onPointerUp={(e) => {
                const meta = dragMetaRef.current;
                if (!meta || meta.pointerId !== e.pointerId) return;
                e.stopPropagation();
                dragMetaRef.current = null;
                if (meta.moved && dragItem?.kind === 'text' && dragItem.id === lb.id) {
                  suppressNextClickRef.current = true;
                  onMoveTextLabel(lb.id, dragItem.x, dragItem.y);
                }
                setDragItem(null);
              }}
              onPointerCancel={() => {
                dragMetaRef.current = null;
                setDragItem(null);
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (suppressNextClickRef.current) {
                  suppressNextClickRef.current = false;
                  return;
                }
                if (annotationMode === 'eraser') {
                  onRemoveTextLabel(lb.id);
                } else if (annotationMode === 'text') {
                  onEditTextLabel(lb);
                }
              }}
              title={
                annotationMode === 'eraser'
                  ? `Erase "${lb.text}"`
                  : annotationMode === 'text'
                    ? 'Tap to edit · Drag to move'
                    : lb.text
              }
              style={{
                left: `${posX * 100}%`,
                top: `${posY * 100}%`,
                transform: 'translate(-50%, -50%)',
                fontFamily: getTextLabelFontCss(lb.fontFamily),
                fontSize: `${scaledFontPx}px`,
                fontWeight: lb.fontWeight,
                fontStyle: lb.fontStyle,
                color: lb.textColor,
                textShadow: buildTextOutlineShadow(lb.textOutlineColor),
                backgroundColor:
                  lb.bgShape !== 'none' && lb.bgColor
                    ? hexToRgba(lb.bgColor, lb.bgOpacity)
                    : 'transparent',
                borderRadius: radius,
                border:
                  lb.bgShape !== 'none' && lb.borderColor && lb.borderWidth > 0
                    ? `${Math.max(0.5, lb.borderWidth * scale)}px solid ${lb.borderColor}`
                    : 'none',
                padding:
                  lb.bgShape === 'none'
                    ? `${2 * scale}px ${4 * scale}px`
                    : lb.bgShape === 'pill'
                      ? `${4 * scale}px ${13 * scale}px`
                      : `${4 * scale}px ${9 * scale}px`,
                whiteSpace: 'pre-wrap',
                lineHeight: 1.2,
                textAlign: 'center',
              }}
              className={`absolute z-10 max-w-[80%] select-none touch-none ${
                interactive
                  ? annotationMode === 'eraser'
                    ? 'pointer-events-auto cursor-pointer hover:ring-2 hover:ring-red-500'
                    : 'pointer-events-auto cursor-grab active:cursor-grabbing hover:ring-2 hover:ring-[var(--accent)]'
                  : 'pointer-events-none'
              }`}
            >
              {lb.text}
            </button>
          );
        })}

      {/* Layer 5: Placed D.S. / D.C. / Coda Jump Buttons (customizable size, shape, opacity, outline, & page badge; tap to edit or drag to move in Jump mode) */}
      {(jumpMarkersVisible || annotationMode === 'jump') &&
        jumpMarkers.map((marker) => {
        const isDragging = dragItem?.kind === 'jump' && dragItem.id === marker.id;
        const posX = isDragging ? dragItem.x : marker.x;
        const posY = isDragging ? dragItem.y : marker.y;
        const visuals = getJumpButtonVisuals(marker);
        const showPageBadge = marker.showTargetPage ?? true;
        return (
          <button
            key={marker.id}
            type="button"
            onPointerDown={(e) => {
              if (annotationMode !== 'jump') return;
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              dragMetaRef.current = {
                pointerId: e.pointerId,
                startClientX: e.clientX,
                startClientY: e.clientY,
                moved: false,
              };
              setDragItem({ kind: 'jump', id: marker.id, x: marker.x, y: marker.y });
            }}
            onPointerMove={(e) => {
              const meta = dragMetaRef.current;
              if (!meta || meta.pointerId !== e.pointerId || !isDragging) return;
              e.stopPropagation();
              if (
                Math.abs(e.clientX - meta.startClientX) > 5 ||
                Math.abs(e.clientY - meta.startClientY) > 5
              ) {
                meta.moved = true;
              }
              if (meta.moved) {
                const pt = toNormPoint(e);
                if (pt) {
                  setDragItem({
                    kind: 'jump',
                    id: marker.id,
                    x: Math.max(0.05, Math.min(0.95, pt.x)),
                    y: Math.max(0.04, Math.min(0.96, pt.y)),
                  });
                }
              }
            }}
            onPointerUp={(e) => {
              const meta = dragMetaRef.current;
              if (!meta || meta.pointerId !== e.pointerId) return;
              e.stopPropagation();
              dragMetaRef.current = null;
              if (meta.moved && dragItem?.kind === 'jump' && dragItem.id === marker.id) {
                suppressNextClickRef.current = true;
                onMoveJump(marker.id, dragItem.x, dragItem.y);
              }
              setDragItem(null);
            }}
            onPointerCancel={() => {
              dragMetaRef.current = null;
              setDragItem(null);
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (suppressNextClickRef.current) {
                suppressNextClickRef.current = false;
                return;
              }
              if (annotationMode === 'jump') {
                onEditJump(marker);
              } else {
                onTriggerJump(marker);
              }
            }}
            style={{
              ...visuals.containerStyle,
              left: `${posX * 100}%`,
              top: `${posY * 100}%`,
              transform:
                zoomFactor > 1.001
                  ? `translate(-50%, -50%) scale(${zoomFactor})`
                  : 'translate(-50%, -50%)',
            }}
            className={`pointer-events-auto absolute z-10 flex items-center whitespace-nowrap font-bold shadow-[0_6px_18px_rgba(0,0,0,0.28)] touch-none transition-transform hover:scale-105 active:scale-95 ${
              annotationMode === 'jump' ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
            } ${visuals.containerClass}`}
            title={
              annotationMode === 'jump'
                ? `Tap to edit · Drag to move ("${marker.label}" → p.${marker.targetPage})`
                : `Jump to Page ${marker.targetPage}`
            }
          >
            <span className={marker.shape === 'circle' ? 'max-w-full truncate' : ''}>
              {marker.label}
            </span>
            {showPageBadge && (
              <span
                style={visuals.badgeStyle}
                className="rounded-full bg-black/25 leading-none"
              >
                p. {marker.targetPage}
              </span>
            )}
          </button>
        );
      })}

      {renderError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-white/90 p-6 text-center text-xs text-red-600">
          Could not render page {pageNumber}: {renderError}
        </div>
      )}

      {/* Subtle page number watermark on hover/non-focus */}
      <div className="pointer-events-none absolute right-2 bottom-1.5 rounded bg-black/45 px-1.5 py-0.5 text-[10px] font-medium text-white/90 opacity-60">
        {pageNumber}
      </div>
    </div>
  );
};

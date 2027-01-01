import React, { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Coffee,
  Download,
  Grid2x2,
  Headphones,
  LayoutGrid,
  Maximize2,
  Mic,
  Minimize2,
  Minus,
  Palette,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ScrollText,
  Share2,
  SlidersHorizontal,
  Star,
  Timer,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  acquireScoreEngine,
  clearOfExit,
  ensureScoreLoaded,
  getCachedPdfBytes,
  landingPagesFor,
  pageRoom,
  readerStage,
  RECORDING_SIDE,
  RECORDING_SIDE_SMALL,
  recordingPlace,
  releasePinnedScore,
} from '../engine/enginePool';
import { setReaderPages } from '../engine/pageDrawPool';
import { maxZoomFor } from '../engine/pagePart';
import { computeFitCssWidth } from '../engine/pixelSize';
import {
  computePrefetchPlan,
  resolveJump,
  stepBackward,
  stepForward,
  visibleSpread,
} from '../wasm/engine';
import {
  CameraHandsFreeController,
  loadScorePassageTemplates,
  loadVoicePhraseTemplates,
  MicrophoneHandsFreeController,
  NO_SOUND,
  type MicReading,
  saveScorePassageTemplates,
  saveVoicePhraseTemplates,
  type AudioTriggerTemplate,
  type CameraGestureMode,
  type CameraMetrics,
  type MicTriggerMode,
} from '../services/handsFree';
import { startingMetronome } from '../services/scoreDetails';
import {
  clampFlipStep,
  STICKER_PRESETS,
  type AnnotationMode,
  type BeatAccent,
  type InkLayer,
  type InkStroke,
  type JumpMarker,
  type LayoutConfig,
  type MetronomeConfig,
  type PageAnnotations,
  type PlaylistRecord,
  type PracticeAttempt,
  type ScoreRecord,
  type StickerItem,
  type StickerPreset,
  type TextLabelItem,
} from '../types/score';
import { PageCanvas } from './PageCanvas';
import { useScoreThumbnail } from '../hooks/useScoreThumbnail';
import { AnnotationDock, type EraserMode } from './AnnotationDock';
import { LayoutModal } from './LayoutModal';
import { JumpMarkerModal } from './JumpMarkerModal';
import { TextLabelModal } from './TextLabelModal';
import { ExportDialog } from './ExportDialog';
import { HandsFreeModal } from './HandsFreeModal';
import { LearnTurnsBar, type LearnNote } from './LearnTurnsBar';
import { ScoreInfoModal } from './ScoreInfoModal';
import { OpenedOnce } from './OpenedOnce';
import { MetronomePanel } from './MetronomePanel';
import { RecordingPanel } from './RecordingPanel';
import { edgeTabWidth, TurnArrow } from './TurnArrow';
import { PageOverviewModal } from './PageOverviewModal';
import { safeUuid } from '../utils/uuid';
import { coverPageOf, picturePage, tagPicturePage } from '../utils/coverPage';
import { saveCoverPicture } from '../storage/db';
import { createSignal, useSignal, type Signal } from '../utils/signal';

/** The metronome's beat, as a ring around the page. */
function BeatFlash({ beat }: { beat: Signal<BeatAccent | null> }) {
  const accent = useSignal(beat);
  if (!accent) return null;
  return (
    <div
      className={`pointer-events-none absolute inset-1 z-20 rounded-xl border-4 ${
        accent === 'accent' ? 'border-amber-400/80' : 'border-emerald-400/55'
      }`}
    />
  );
}

/**
 * Time to the next auto-scroll turn. It grows a pixel at a time, a few times a second: a CSS
 * animation would have the screen drawn again at every refresh (120 times a second on an iPad
 * Pro) for as long as auto-scroll is on.
 */
function AutoScrollProgress({ ms }: { ms: number }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const started = performance.now();
    const timer = window.setInterval(() => {
      const done = Math.min(1, (performance.now() - started) / ms);
      bar.style.transform = `scaleX(${done.toFixed(4)})`;
      if (done === 1) window.clearInterval(timer);
    }, Math.max(33, ms / Math.max(1, bar.offsetWidth)));
    return () => window.clearInterval(timer);
  }, [ms]);
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="absolute inset-x-3 bottom-0 h-0.5 origin-left rounded-full bg-[var(--accent)]"
      style={{ transform: 'scaleX(0)' }}
    />
  );
}

/** How page turning by sound was last set, for every score. */
const MIC_MODE_KEY = 'folio-mic-mode-v1';
const MIC_SENSITIVITY_KEY = 'folio-mic-sensitivity-v1';
const readSetting = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const keepSetting = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode: it lasts for this visit */
  }
};

/** What the recordings' small player is for: a band to play with needs no big picture, a performance does. */
const SMALL_PLAYER_KEY = 'folio-small-player-v1';

/** The ink layer for pen and pencil, saved only when the player picks one. */
const INK_LAYER_KEY = 'folio-ink-layer-v2';
/** Half-page turns on or off; one setting for every score. */
const HALF_PAGE_KEY = 'folio-half-page-v1';

/** Auto-scroll pace (seconds per page), kept per score. */
const AUTO_PACE_KEY = 'folio-autoscroll-v1';
const AUTO_PACE_DEFAULT = 30;
// Tapping a page: the left half goes back, the right half forward.
const PREV_TAP_SHARE = 0.5;
function readAutoPace(scoreId: string): number {
  try {
    const all = JSON.parse(localStorage.getItem(AUTO_PACE_KEY) || '{}') as Record<string, number>;
    const v = all[scoreId];
    return typeof v === 'number' && v >= 3 && v <= 600 ? v : AUTO_PACE_DEFAULT;
  } catch {
    return AUTO_PACE_DEFAULT;
  }
}
function saveAutoPace(scoreId: string, secs: number) {
  try {
    const all = JSON.parse(localStorage.getItem(AUTO_PACE_KEY) || '{}') as Record<string, number>;
    all[scoreId] = secs;
    localStorage.setItem(AUTO_PACE_KEY, JSON.stringify(all));
  } catch {
    /* private mode: the pace lasts for this visit */
  }
}
/** Finer steps for fast paces, coarser for slow ones. */
function autoPaceStep(secs: number, up: boolean): number {
  const step = (up ? secs : secs - 1) < 20 ? 1 : (up ? secs : secs - 1) < 60 ? 5 : 15;
  return Math.min(600, Math.max(3, up ? secs + step : secs - step));
}

interface ReaderViewProps {
  score: ScoreRecord;
  playlists: PlaylistRecord[];
  availableTags: string[];
  onTagsChanged: () => void;
  onUpdateScore: (updated: ScoreRecord) => void;
  /** Omit to hide sharing (e.g. an IMSLP preview that isn't in the library yet). */
  onShareScore?: () => void;
  onOpenThemes: () => void;
  onPresenceChange: (page: number | null) => void;
  onBack: () => void;
  /** Label for the back button; defaults to "Back to Library". */
  backLabel?: string;
  /** Small control shown beside the title in the toolbar (and beside the exit button in Focus Mode). */
  headerAccessory?: React.ReactNode;
}

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
};

/** Real fullscreen where the browser allows it (on iPad it also hides the status bar). */
function enterSystemFullscreen() {
  const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
  const doc = document as FullscreenDocument;
  if (doc.fullscreenElement || doc.webkitFullscreenElement) return;
  try {
    if (el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined);
    else el.webkitRequestFullscreen?.();
  } catch {
    // Not allowed here (e.g. iPhone): Focus Mode still hides the toolbars.
  }
}

function exitSystemFullscreen() {
  const doc = document as FullscreenDocument;
  try {
    if (doc.fullscreenElement) doc.exitFullscreen().catch(() => undefined);
    else if (doc.webkitFullscreenElement) doc.webkitExitFullscreen?.();
  } catch {
    // Ignore: nothing to leave.
  }
}

/** How much larger the pages get with each press of Zoom In. */
const ZOOM_STEP = 1.35;

/** Moves the pages (and scales them while a pinch lasts). At rest they lie on whole pixels of the screen. */
function spreadTransform(scale: number, pan: { x: number; y: number }): string | undefined {
  if (Math.abs(scale - 1) > 0.003) return `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale})`;
  if (pan.x === 0 && pan.y === 0) return undefined;
  const dpr = window.devicePixelRatio || 1;
  return `translate3d(${Math.round(pan.x * dpr) / dpr}px, ${Math.round(pan.y * dpr) / dpr}px, 0)`;
}

export const ReaderView: React.FC<ReaderViewProps> = ({
  score,
  playlists,
  availableTags,
  onTagsChanged,
  onUpdateScore,
  onShareScore,
  onOpenThemes,
  onPresenceChange,
  onBack,
  backLabel = 'Back to Library',
  headerAccessory,
}) => {
  // Acquire warm pooled engine synchronously (0ms on revisit or pre-warmed score!)
  const engine = useMemo(() => acquireScoreEngine(score.id), [score.id]);
  // Shown on its page until the page itself is drawn (in memory already when opened from its
  // card). It's the score's cover: page 1, or the first page of its own page order.
  const coverPicture = useScoreThumbnail(score.id, score.thumbnailDataUrl) ?? undefined;
  const coverPicturePage = picturePage(coverPicture);
  // The library shows each score by the page it starts on. When the page order starts on
  // another page than the cover shows, a new cover is made from that page (usually already
  // drawn), once the reader has nothing else to do. Sync sends it along with the score.
  const coverPage = coverPageOf(score);
  useEffect(() => {
    if (coverPicture === undefined || coverPicturePage === coverPage) return;
    let cancelled = false;
    let handle = 0;
    const later = (fn: () => void, ms: number) => {
      handle =
        typeof requestIdleCallback === 'function'
          ? requestIdleCallback(fn, { timeout: ms })
          : window.setTimeout(fn, Math.min(ms, 400));
    };
    const make = async () => {
      if (cancelled) return;
      const url = await engine.renderCoverPicture(coverPage);
      if (cancelled || !url) return;
      await saveCoverPicture(score.id, tagPicturePage(url, coverPage)).catch(() => false);
    };
    later(() => void make(), 3000);
    return () => {
      cancelled = true;
      if (typeof cancelIdleCallback === 'function') cancelIdleCallback(handle);
      window.clearTimeout(handle);
    };
  }, [engine, score.id, coverPage, coverPicture, coverPicturePage]);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const spreadContainerRef = useRef<HTMLDivElement | null>(null);
  const pageStripRef = useRef<HTMLDivElement | null>(null);
  const topBarScrollRef = useRef<HTMLDivElement | null>(null);
  const [topBarScroll, setTopBarScroll] = useState({
    canLeft: false,
    canRight: false,
    thumbLeftPct: 0,
    thumbWidthPct: 100,
  });
  const swipeStart = useRef<{ x: number; y: number; t: number } | null>(null);

  const [docReady, setDocReady] = useState<boolean>(() => engine.isLoaded);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(() =>
    getCachedPdfBytes(score.id),
  );
  const [docError, setDocError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(score.lastCursor || 0);
  const [focusMode, setFocusMode] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [autoRunning, setAutoRunning] = useState(false);

  // Zoom & Pan state (works seamlessly for both reading and precision Apple Pencil annotations)
  const [zoom, setZoom] = useState(1);
  const [settledZoom, setSettledZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPinching, setIsPinching] = useState(false);
  const [hintPill, setHintPill] = useState<string | null>(null);
  const [pageJumpOpen, setPageJumpOpen] = useState(false);
  const [pageJumpDraft, setPageJumpDraft] = useState('');
  const hintTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressFiredRef = useRef(false);
  const lastPenEventAtRef = useRef(0);
  const zoomRef = useRef(1);
  const maxZoomRef = useRef(1);
  /** The pages side by side, as large as they are before zooming. */
  const spreadSizeRef = useRef({ width: 0, height: 0 });
  const settledZoomRef = useRef(1);
  const pinchAnchorZoomRef = useRef(1);
  const pinchSettleTimerRef = useRef<number | null>(null);
  const panRef = useRef({ x: 0, y: 0 });
  const isPinchingRef = useRef(false);
  const activeTouchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{
    dist: number;
    zoom: number;
    originCenterX: number;
    originCenterY: number;
    focalX: number;
    focalY: number;
  } | null>(null);
  const pinchRafRef = useRef<number | null>(null);
  const pinchHistoryRef = useRef<Array<{ t: number; zoom: number; pan: { x: number; y: number } }>>(
    [],
  );
  const postPinchPanRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originPanX: number;
    originPanY: number;
  } | null>(null);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startTime: number;
    originPanX: number;
    originPanY: number;
    moved: boolean;
    canTapFlip: boolean;
  } | null>(null);

  const isGestureActive =
    isPinchingRef.current || postPinchPanRef.current !== null || panDragRef.current !== null;
  if (!isGestureActive) {
    zoomRef.current = zoom;
    panRef.current = pan;
  }

  // Pages zoomed in far draw only what is on the screen, so they follow the finger's moves.
  const viewMovedRef = useRef(new Set<() => void>());
  const onViewMoved = useCallback((moved: () => void) => {
    viewMovedRef.current.add(moved);
    return () => {
      viewMovedRef.current.delete(moved);
    };
  }, []);

  const applySpreadTransformDom = useCallback((z: number, p: { x: number; y: number }) => {
    const el = spreadContainerRef.current;
    if (!el) return;
    el.style.transform = spreadTransform(z / Math.max(1, settledZoomRef.current), p) ?? '';
  }, []);

  const scheduleGpuTransformRaf = useCallback(() => {
    if (pinchRafRef.current !== null) return;
    pinchRafRef.current = requestAnimationFrame(() => {
      pinchRafRef.current = null;
      applySpreadTransformDom(zoomRef.current, panRef.current);
      for (const moved of viewMovedRef.current) moved();
    });
  }, [applySpreadTransformDom]);

  // Keep settledZoomRef synchronized atomically with the DOM layout resize so mid-gesture sharpening never jumps by 1 frame
  useLayoutEffect(() => {
    settledZoomRef.current = settledZoom;
    applySpreadTransformDom(zoomRef.current, panRef.current);
  }, [settledZoom, applySpreadTransformDom]);

  // The pages are laid out and drawn at the size they are zoomed to. At once where the zoom is
  // known to have ended (settleAt: the fingers lifted, a button pressed); here, once a wheel or a
  // trackpad, which never say so, has been still for a moment. (While fingers rest in the middle
  // of a pinch: in pointermove.)
  const settleAt = (z: number) => {
    if (z <= 1.01) setSettledZoom(1);
    else if (Math.abs(z - settledZoomRef.current) >= 0.02) setSettledZoom(z);
  };
  useEffect(() => {
    if (isPinching) return;
    if (pinchSettleTimerRef.current !== null) {
      window.clearTimeout(pinchSettleTimerRef.current);
      pinchSettleTimerRef.current = null;
    }
    if (zoom <= 1.01) {
      if (settledZoom !== 1) setSettledZoom(1);
      return;
    }
    if (Math.abs(zoom - settledZoom) < 0.02) return;
    const t = window.setTimeout(() => setSettledZoom(zoom), 80);
    return () => window.clearTimeout(t);
  }, [zoom, settledZoom, isPinching]);

  useEffect(() => {
    return () => {
      if (pinchSettleTimerRef.current !== null) {
        window.clearTimeout(pinchSettleTimerRef.current);
      }
      if (pinchRafRef.current !== null) {
        cancelAnimationFrame(pinchRafRef.current);
      }
    };
  }, []);

  // Metronome & practice session state
  const [sessionId] = useState(() => safeUuid());
  const [metronomeOpen, setMetronomeOpen] = useState(false);
  const [metronomeRunning, setMetronomeRunning] = useState(false);
  // A recording beside the pages. The player is there only until this is closed; minimized, it
  // waits out of sight, paused, and the pages have the whole screen.
  const [recordingsView, setRecordingsView] = useState<'closed' | 'open' | 'minimized'>('closed');
  const [chosenRecording, setChosenRecording] = useState<string | null>(null);
  const recording = score.recordings?.find((r) => r.id === chosenRecording) ?? score.recordings?.[0];
  const [smallPlayer, setSmallPlayer] = useState(() => (readSetting(SMALL_PLAYER_KEY) ?? 'play').split(' '));
  const listenOrPlay = recording?.kind === 'reference' ? 'listen' : 'play';
  const recordingPlaysRef = useRef(false);
  const handleRecordingPlays = useCallback((plays: boolean) => {
    recordingPlaysRef.current = plays;
    micCtrlRef.current?.updateOptions({ recordingPlays: plays });
  }, []);
  const [beatFlash] = useState(() => createSignal<BeatAccent | null>(null));

  // Annotation state
  const [annotationMode, setAnnotationMode] = useState<AnnotationMode>('off');
  const [strokeColor, setStrokeColor] = useState('#dc2626');
  const [strokeWidth, setStrokeWidth] = useState(0.0042);
  const [strokeOpacity, setStrokeOpacity] = useState(1.0);
  // Pen and pencil draw over the score unless the player picked "behind" (then that sticks).
  // Only a real choice is saved: the old key was written on every open, so it can't tell.
  const [inkLayer, setInkLayer] = useState<InkLayer>(() => {
    try {
      return localStorage.getItem(INK_LAYER_KEY) === 'behind' ? 'behind' : 'over';
    } catch {
      return 'over';
    }
  });
  const chooseInkLayer = useCallback((layer: InkLayer) => {
    setInkLayer(layer);
    try {
      localStorage.setItem(INK_LAYER_KEY, layer);
    } catch {
      // Ignore storage quota errors
    }
  }, []);
  const [eraserMode, setEraserMode] = useState<EraserMode>('area');
  const [eraserRadius, setEraserRadius] = useState(0.022);
  const [pencilOnly, setPencilOnly] = useState<boolean>(() => {
    try {
      return localStorage.getItem('folio-palm-rejection-v1') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('folio-palm-rejection-v1', pencilOnly ? '1' : '0');
    } catch {
      // Ignore storage quota errors
    }
  }, [pencilOnly]);
  const [activeSticker, setActiveSticker] = useState<StickerPreset>(STICKER_PRESETS[3]);
  const [undoStack, setUndoStack] = useState<PageAnnotations[]>([]);
  const [redoStack, setRedoStack] = useState<PageAnnotations[]>([]);

  // Jump history & highlight feedback
  const [jumpBackStack, setJumpBackStack] = useState<number[]>([]);
  const [highlightedPage, setHighlightedPage] = useState<number | null>(null);

  // Modals
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [handsFreeOpen, setHandsFreeOpen] = useState(false);
  const [editingJump, setEditingJump] = useState<JumpMarker | null>(null);
  const [pendingJumpPos, setPendingJumpPos] = useState<{
    sourcePage: number;
    x: number;
    y: number;
  } | null>(null);
  const [editingTextLabel, setEditingTextLabel] = useState<TextLabelItem | null>(null);
  const [pendingTextPos, setPendingTextPos] = useState<{
    page: number;
    x: number;
    y: number;
  } | null>(null);

  // Hands-free Camera & Mic state
  const camCtrlRef = useRef<CameraHandsFreeController | null>(null);
  const micCtrlRef = useRef<MicrophoneHandsFreeController | null>(null);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [cameraMode, setCameraMode] = useState<CameraGestureMode>(() => {
    try {
      const saved = localStorage.getItem('folio-camera-gesture-mode-v1');
      if (saved === 'head-tilt' || saved === 'look-lr' || saved === 'blink') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'look-lr';
  });
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraSensitivity, setCameraSensitivity] = useState(0.55);
  // The meters change up to 20 times a second: only the Hands-Free window watches them.
  const [cameraMetrics] = useState(() =>
    createSignal<CameraMetrics>({
      leftEnergy: 0,
      rightEnergy: 0,
      gazeBalance: 0,
      blinkLevel: 0,
      cooldownActive: false,
    }),
  );
  const [micReading] = useState(() => createSignal<MicReading>(NO_SOUND));
  const [micEnabled, setMicEnabled] = useState(false);
  const [micMode, setMicMode] = useState<MicTriggerMode>(() => {
    const saved = readSetting(MIC_MODE_KEY);
    return saved === 'voice-phrase' || saved === 'audio-peak' ? saved : 'passage';
  });
  const [micSensitivity, setMicSensitivity] = useState(() => {
    const saved = Number(readSetting(MIC_SENSITIVITY_KEY));
    return saved >= 0.15 && saved <= 0.95 ? saved : 0.55;
  });
  // Learning how the pages end, while someone plays and turns them.
  const [learning, setLearning] = useState(false);
  const [learnNote, setLearnNote] = useState<LearnNote | null>(null);
  const [micDeaf, setMicDeaf] = useState(false);
  const [passageTemplates, setPassageTemplates] = useState<AudioTriggerTemplate[]>(() =>
    loadScorePassageTemplates(score.id),
  );
  const [voiceTemplates, setVoiceTemplates] = useState<AudioTriggerTemplate[]>(() =>
    loadVoicePhraseTemplates(),
  );
  const [handsFreeError, setHandsFreeError] = useState<{ from: 'camera' | 'mic'; text: string } | null>(null);
  const [handsFreeBadge, setHandsFreeBadge] = useState<string | null>(null);

  useEffect(() => {
    setPassageTemplates(loadScorePassageTemplates(score.id));
    micCtrlRef.current?.learn(false);
    setLearning(false);
  }, [score.id]);

  // Viewport measurements (initialized from actual window size so Frame 1 has zero double-render)
  const [stageSize, setStageSize] = useState(readerStage);

  useEffect(() => {
    let cancelled = false;
    setDocReady(engine.isLoaded);
    setPdfBytes(getCachedPdfBytes(score.id));
    setDocError(null);

    ensureScoreLoaded(score.id)
      .then(({ pdfBytes: loadedBytes }) => {
        if (cancelled) return;
        setPdfBytes(loadedBytes);
        setDocReady(true);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('[Folio] Failed to open PDF:', err);
        setDocError(err instanceof Error ? err.message : 'Could not decode this PDF');
      });

    return () => {
      cancelled = true;
      // Keep engine warm in the LRU pool so reopening this score is 0ms!
      releasePinnedScore(score.id);
    };
  }, [score.id, engine]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setStageSize({
        width: Math.max(320, Math.floor(rect.width)),
        height: Math.max(320, Math.floor(rect.height)),
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Track top-right toolbar horizontal overflow so phones show obvious scroll cues
  const updateTopBarScroll = useCallback(() => {
    const el = topBarScrollRef.current;
    if (!el) return;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    const maxScroll = Math.max(0, scrollWidth - clientWidth);
    const canLeft = scrollLeft > 3;
    const canRight = maxScroll - scrollLeft > 3;
    const thumbWidthPct = scrollWidth > 0 ? Math.min(100, (clientWidth / scrollWidth) * 100) : 100;
    const thumbLeftPct =
      maxScroll > 0 ? (scrollLeft / maxScroll) * (100 - thumbWidthPct) : 0;
    setTopBarScroll((prev) =>
      prev.canLeft === canLeft &&
      prev.canRight === canRight &&
      Math.abs(prev.thumbLeftPct - thumbLeftPct) < 1 &&
      Math.abs(prev.thumbWidthPct - thumbWidthPct) < 1
        ? prev
        : { canLeft, canRight, thumbLeftPct, thumbWidthPct },
    );
  }, []);

  useEffect(() => {
    if (focusMode) return;
    const el = topBarScrollRef.current;
    if (!el) return;
    updateTopBarScroll();
    const ro = new ResizeObserver(updateTopBarScroll);
    ro.observe(el);
    window.addEventListener('resize', updateTopBarScroll);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateTopBarScroll);
    };
  }, [focusMode, updateTopBarScroll, stageSize.width]);

  // Optional Screen Wake Lock
  useEffect(() => {
    let sentinel: WakeLockSentinel | null = null;
    let active = true;
    const nav = navigator as Navigator & {
      wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinel> };
    };
    // Auto-scroll keeps the screen on while it runs, without changing the setting.
    if (!(wakeLockActive || autoRunning) || !nav.wakeLock) return;
    const { wakeLock } = nav;
    // The browser lets go of it whenever Folio is hidden, so it's asked for again on return.
    const hold = () => {
      if (document.hidden || (sentinel && !sentinel.released)) return;
      wakeLock
        .request('screen')
        .then((s) => {
          if (active) sentinel = s;
          else s.release().catch(() => undefined);
        })
        .catch(() => {
          if (active && !document.hidden) setWakeLockActive(false);
        });
    };
    hold();
    document.addEventListener('visibilitychange', hold);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', hold);
      sentinel?.release().catch(() => undefined);
    };
  }, [wakeLockActive, autoRunning]);

  // Safe normalized layout enforcing flipStep <= pagesPerView
  const safeLayout = useMemo<LayoutConfig>(
    () => ({
      ...score.layout,
      flipStep: clampFlipStep(score.layout.pagesPerView, score.layout.flipStep),
    }),
    [score.layout],
  );

  const spread = useMemo(
    () => visibleSpread(score.pageCount, safeLayout, cursor),
    [score.pageCount, safeLayout, cursor],
  );

  // Full active playback sequence (1..N or custom flip timeline) for page-number bar & spatial overview
  const activeSequence = useMemo(() => {
    if (safeLayout.flipOrder && safeLayout.flipOrder.length > 0) {
      const valid = safeLayout.flipOrder.filter((p) => p >= 1 && p <= score.pageCount);
      if (valid.length > 0) return valid;
    }
    return Array.from({ length: score.pageCount }, (_, i) => i + 1);
  }, [safeLayout.flipOrder, score.pageCount]);

  const visibleSequenceIndices = useMemo(
    () => new Set(spread.slots.map((s) => s.sequenceIndex)),
    [spread.slots],
  );

  // Windowed page-number items so 1,000+ page scores never mount/diff 1,000 DOM buttons per flip!
  const pageStripItems = useMemo(() => {
    const len = activeSequence.length;
    if (len <= 40) {
      return activeSequence.map((pageNum, seqIdx) => ({
        type: 'page' as const,
        seqIdx,
        pageNum,
      }));
    }
    const items: Array<
      { type: 'page'; seqIdx: number; pageNum: number } | { type: 'ellipsis'; key: string }
    > = [];
    const half = 8;
    const center = spread.cursor;
    let start = Math.max(1, center - half);
    let end = Math.min(len - 2, center + half);
    if (start === 1) end = Math.min(len - 2, 1 + half * 2);
    if (end === len - 2) start = Math.max(1, len - 2 - half * 2);

    items.push({ type: 'page', seqIdx: 0, pageNum: activeSequence[0] });
    if (start > 1) items.push({ type: 'ellipsis', key: 'left-dots' });
    for (let i = start; i <= end; i++) {
      items.push({ type: 'page', seqIdx: i, pageNum: activeSequence[i] });
    }
    if (end < len - 2) items.push({ type: 'ellipsis', key: 'right-dots' });
    items.push({ type: 'page', seqIdx: len - 1, pageNum: activeSequence[len - 1] });
    return items;
  }, [activeSequence, spread.cursor]);

  // Group contiguous currently-visible pages into a single connected pill in the page strip
  const pageStripGroups = useMemo(() => {
    const groups: Array<
      | { type: 'ellipsis'; key: string }
      | { type: 'page'; seqIdx: number; pageNum: number }
      | { type: 'active-pill'; pages: Array<{ seqIdx: number; pageNum: number }> }
    > = [];
    for (const item of pageStripItems) {
      if (item.type === 'ellipsis') {
        groups.push(item);
        continue;
      }
      if (visibleSequenceIndices.has(item.seqIdx)) {
        const last = groups[groups.length - 1];
        if (last && last.type === 'active-pill') {
          last.pages.push({ seqIdx: item.seqIdx, pageNum: item.pageNum });
        } else {
          groups.push({
            type: 'active-pill',
            pages: [{ seqIdx: item.seqIdx, pageNum: item.pageNum }],
          });
        }
      } else {
        groups.push(item);
      }
    }
    return groups;
  }, [pageStripItems, visibleSequenceIndices]);

  // Keep the active page(s) centered in the horizontal page-number strip
  useEffect(() => {
    const strip = pageStripRef.current;
    if (!strip || focusMode || annotationMode !== 'off') return;
    const activeEls = strip.querySelectorAll<HTMLElement>('[aria-current="page"]');
    if (activeEls.length === 0) return;

    const first = activeEls[0];
    const last = activeEls[activeEls.length - 1];
    const stripRect = strip.getBoundingClientRect();
    const firstRect = first.getBoundingClientRect();
    const lastRect = last.getBoundingClientRect();
    const activeMidInContent =
      strip.scrollLeft + (firstRect.left + lastRect.right) / 2 - stripRect.left;
    const maxScroll = Math.max(0, strip.scrollWidth - strip.clientWidth);
    const targetLeft = Math.max(
      0,
      Math.min(maxScroll, activeMidInContent - strip.clientWidth / 2),
    );

    // At once, like the page itself: a gliding strip has the whole screen put together again
    // at every refresh for half a second after each turn.
    strip.scrollTo({ left: targetLeft });
  }, [spread.cursor, activeSequence.length, focusMode, annotationMode]);

  const jumpToSequenceIndex = useCallback(
    (seqIdx: number) => {
      const clamped = Math.max(0, Math.min(spread.maxCursor, seqIdx));
      setCursor(clamped);
    },
    [spread.maxCursor],
  );

  // Keep latest score & cursor refs for zero-overhead debounced persistence + unmount flush
  const latestScoreRef = useRef(score);
  latestScoreRef.current = score;
  const latestCursorRef = useRef(spread.cursor);
  latestCursorRef.current = spread.cursor;
  const onUpdateScoreRef = useRef(onUpdateScore);
  onUpdateScoreRef.current = onUpdateScore;

  // Reset zoom ONLY if actually zoomed, & debounce cursor persistence/presence off the page-flip critical path
  useEffect(() => {
    if (zoomRef.current !== 1) setZoom(1);
    if (settledZoomRef.current !== 1) setSettledZoom(1);
    if (panRef.current.x !== 0 || panRef.current.y !== 0) setPan({ x: 0, y: 0 });

    const leadPage = spread.slots[0]?.pageNumber ?? 1;
    const t = window.setTimeout(() => {
      if (spread.cursor !== latestScoreRef.current.lastCursor) {
        onUpdateScoreRef.current({
          ...latestScoreRef.current,
          lastCursor: spread.cursor,
          lastOpenedAt: Date.now(),
        });
      }
      onPresenceChange(leadPage);
    }, 180);

    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spread.cursor]);

  useEffect(() => {
    return () => {
      // Flush final cursor immediately on unmount so returning to this score always lands on the exact last page
      if (latestCursorRef.current !== latestScoreRef.current.lastCursor) {
        onUpdateScoreRef.current({
          ...latestScoreRef.current,
          lastCursor: latestCursorRef.current,
          lastOpenedAt: Date.now(),
        });
      }
      onPresenceChange(null);
      camCtrlRef.current?.stop();
      micCtrlRef.current?.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visibleCount = Math.max(1, spread.slots.length);
  // One PDF.js worker per page on screen, so 2, 3 or 4 pages sharpen as fast as one.
  useLayoutEffect(() => {
    engine.setParallelPages(visibleCount);
  }, [engine, visibleCount]);
  useLayoutEffect(() => () => engine.setParallelPages(1), [engine]);
  useLayoutEffect(() => {
    setReaderPages(visibleCount);
    return () => setReaderPages(0);
  }, [visibleCount]);
  // Judged by one page when the layout changes, not at every turn: the pages drawn ahead must be
  // the size they are shown at.
  const clearEdge = useMemo(
    () =>
      focusMode
        ? clearOfExit(
            stageSize,
            visibleCount,
            safeLayout.orientation,
            engine.getCachedAspect(spread.slots[0]?.pageNumber ?? 1),
          )
        : undefined,
    [focusMode, stageSize, visibleCount, safeLayout.orientation, engine],
  );
  const { width: pageTargetW, maxHeight: pageMaxH } = pageRoom(
    stageSize,
    visibleCount,
    safeLayout.orientation,
    focusMode,
    clearEdge,
  );

  // How far the pages can be enlarged: as far with two up as with one.
  const slotAspect = engine.getCachedAspect(spread.slots[0]?.pageNumber ?? 1);
  const slotWidth = computeFitCssWidth(pageTargetW, pageMaxH, slotAspect);
  const alone = pageRoom(stageSize, 1, safeLayout.orientation, focusMode, clearEdge);
  const maxZoom = maxZoomFor(slotWidth, computeFitCssWidth(alone.width, alone.maxHeight, slotAspect));
  maxZoomRef.current = maxZoom;
  // Worked out from the window, not from the stage, which the player itself makes smaller.
  const placeFor = (small: boolean) =>
    recordingPlace(
      { width: window.innerWidth, height: window.innerHeight - (focusMode ? 0 : 52) },
      visibleCount,
      safeLayout.orientation,
      focusMode,
      slotAspect,
      small,
    );
  // Its size is only a choice where a small one leaves the pages more room.
  const smallPlace = recordingsView === 'open' && recording ? placeFor(true) : null;
  const canBeSmall = !!smallPlace?.compact;
  const place = recordingsView !== 'open' ? null : canBeSmall && smallPlayer.includes(listenOrPlay) ? smallPlace : placeFor(false);
  const upright = safeLayout.orientation === 'vertical';
  // What is free at each side of these very pages, which may differ in shape.
  const shownWidths = spread.slots.map((slot) =>
    computeFitCssWidth(pageTargetW, pageMaxH, engine.getCachedAspect(slot.pageNumber)),
  );
  const besidePages =
    (stageSize.width - (upright ? Math.max(0, ...shownWidths) : shownWidths.reduce((sum, w) => sum + w, 0))) / 2;
  const cornerTab = focusMode ? null : edgeTabWidth(besidePages);
  spreadSizeRef.current = {
    width: slotWidth * (upright ? 1 : visibleCount),
    height: (slotWidth / slotAspect) * (upright ? visibleCount : 1),
  };

  // Pictures of the pages ahead were lost while Folio was away: they are drawn again.
  const [picturesLost, setPicturesLost] = useState(0);
  useEffect(() => {
    engine.onPicturesLost = () => setPicturesLost((n) => n + 1);
    return () => {
      engine.onPicturesLost = null;
    };
  }, [engine]);

  // Rust-computed priority prefetch plan (35ms debounce: instant for small PDFs, coalesces rapid taps on huge PDFs!)
  useEffect(() => {
    const t = window.setTimeout(() => {
      const plan = computePrefetchPlan(
        score.pageCount,
        safeLayout,
        spread.cursor,
        score.jumpMarkers,
        Math.max(12, safeLayout.pagesPerView * 4 + 4),
      );
      engine.schedulePrefetch(
        plan.pagesByPriority,
        { width: pageTargetW, maxHeight: pageMaxH },
        visibleCount,
      );
      // Where the score will open next time: kept on disk so that open is instant.
      engine.setLandingPages(landingPagesFor(score.pageCount, safeLayout, spread.cursor));
    }, 35);
    return () => window.clearTimeout(t);
  }, [
    engine,
    picturesLost,
    docReady,
    score.pageCount,
    safeLayout,
    spread.cursor,
    score.jumpMarkers,
    pageTargetW,
    pageMaxH,
    visibleCount,
  ]);

  // Half-page turns (one setting for every score, used with 1 page on screen): a turn
  // first shows the top half of the next page over the bottom half of this one, so
  // the end of this page and the start of the next are in view together; the
  // second turn shows the whole next page. Refs keep fast repeated taps in step.
  const [halfPagePref, setHalfPagePref] = useState(() => {
    try {
      return localStorage.getItem(HALF_PAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const halfActive = halfPagePref && safeLayout.pagesPerView === 1;
  const [splitAt, setSplitAt] = useState<number | null>(null);
  const splitRef = useRef<number | null>(null);
  const liveCursorRef = useRef(spread.cursor);
  useEffect(() => {
    liveCursorRef.current = spread.cursor;
    // Any other move (a jump, the overview, a link) shows the whole page.
    if (splitRef.current !== null && splitRef.current !== spread.cursor) {
      splitRef.current = null;
      setSplitAt(null);
    }
  }, [spread.cursor]);
  const showSplit = halfActive && splitAt === spread.cursor;
  const splitNextPage = useMemo(() => {
    if (!showSplit) return null;
    const nxt = stepForward(score.pageCount, safeLayout, spread.cursor);
    if (nxt === spread.cursor) return null;
    return visibleSpread(score.pageCount, safeLayout, nxt).slots[0]?.pageNumber ?? null;
  }, [showSplit, score.pageCount, safeLayout, spread.cursor]);

  const handleHalfPageChange = useCallback((on: boolean) => {
    setHalfPagePref(on);
    try {
      localStorage.setItem(HALF_PAGE_KEY, on ? '1' : '0');
    } catch {
      /* private mode: the setting lasts for this visit */
    }
    if (!on) {
      splitRef.current = null;
      setSplitAt(null);
    }
  }, []);

  const goNext = useCallback(() => {
    if (!halfActive) {
      setCursor((c) => stepForward(score.pageCount, safeLayout, c));
      return;
    }
    const c = liveCursorRef.current;
    const nxt = stepForward(score.pageCount, safeLayout, c);
    if (nxt === c) return;
    if (splitRef.current !== c) {
      splitRef.current = c;
      setSplitAt(c);
      return;
    }
    splitRef.current = null;
    setSplitAt(null);
    liveCursorRef.current = nxt;
    setCursor(nxt);
  }, [halfActive, score.pageCount, safeLayout]);

  const goPrev = useCallback(() => {
    if (!halfActive) {
      setCursor((c) => stepBackward(score.pageCount, safeLayout, c));
      return;
    }
    const c = liveCursorRef.current;
    if (splitRef.current === c) {
      splitRef.current = null;
      setSplitAt(null);
      return;
    }
    const prev = stepBackward(score.pageCount, safeLayout, c);
    if (prev === c) return;
    splitRef.current = prev;
    setSplitAt(prev);
    liveCursorRef.current = prev;
    setCursor(prev);
  }, [halfActive, score.pageCount, safeLayout]);

  // Auto-scroll: turns at a steady pace (half a page per step with half-page turns).
  // One timer per step, restarted by any turn, so a manual turn resets the count.
  const [autoOpen, setAutoOpen] = useState(false);
  const [autoSecs, setAutoSecs] = useState(() => readAutoPace(score.id));
  useEffect(() => {
    setAutoSecs(readAutoPace(score.id));
    setAutoRunning(false);
  }, [score.id]);
  const autoStepMs = Math.round((autoSecs * 1000) / (halfActive ? 2 : 1));
  const changeAutoPace = useCallback(
    (up: boolean) => {
      setAutoSecs((v) => {
        const next = autoPaceStep(v, up);
        saveAutoPace(score.id, next);
        return next;
      });
    },
    [score.id],
  );
  useEffect(() => {
    if (!autoRunning) return;
    if (!spread.canNext) {
      setAutoRunning(false);
      return;
    }
    const t = window.setTimeout(goNext, autoStepMs);
    return () => window.clearTimeout(t);
  }, [autoRunning, spread.canNext, spread.cursor, splitAt, autoStepMs, goNext]);
  useEffect(() => {
    if (!autoRunning) return;
    // Hidden tab or locked screen: stop rather than turn pages nobody sees.
    const onHide = () => {
      if (document.visibilityState === 'hidden') setAutoRunning(false);
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [autoRunning]);

  const flashHandsFree = useCallback((text: string) => {
    setHandsFreeBadge(text);
    window.setTimeout(() => setHandsFreeBadge(null), 900);
  }, []);

  const handleHandsFreeTrigger = useCallback(
    (event: 'next-page' | 'prev-page', source: 'Camera' | 'Mic', by?: AudioTriggerTemplate | null) => {
      if (event === 'next-page') {
        // Heard the end of the page: with half-page turns, past the half too.
        if (by?.learned && !by.half && halfActive && splitRef.current !== liveCursorRef.current) goNext();
        goNext();
        flashHandsFree(`${source} → Next`);
      } else {
        goPrev();
        flashHandsFree(`${source} → Prev`);
      }
    },
    [goNext, goPrev, flashHandsFree, halfActive],
  );

  // Keep hands-free callbacks fresh without restarting media streams
  const triggerRef = useRef(handleHandsFreeTrigger);
  triggerRef.current = handleHandsFreeTrigger;

  const visiblePageNumbers = useMemo(
    () => spread.slots.map((s) => s.pageNumber),
    [spread.slots],
  );

  const allMicTemplates = useMemo(
    () => [...passageTemplates, ...voiceTemplates],
    [passageTemplates, voiceTemplates],
  );

  // Keep live mic matcher updated with latest templates & visible pages without restarting audio stream
  useEffect(() => {
    micCtrlRef.current?.updateOptions({
      templates: allMicTemplates,
      visiblePages: visiblePageNumbers,
      halfShown: halfActive ? showSplit : null,
    });
  }, [allMicTemplates, visiblePageNumbers, halfActive, showSplit]);

  // Learning: a turn by one step says where the page before it ends. Any other move doesn't.
  const placeRef = useRef({ cursor: spread.cursor, half: showSplit });
  useEffect(() => {
    const was = placeRef.current;
    placeRef.current = { cursor: spread.cursor, half: showSplit };
    if (!learning || (was.cursor === spread.cursor && was.half === showSplit)) return;
    const ctrl = micCtrlRef.current;
    if (!ctrl) return;
    const toHalf = showSplit && was.cursor === spread.cursor;
    const toNext =
      !showSplit &&
      spread.cursor !== was.cursor &&
      spread.cursor === stepForward(score.pageCount, safeLayout, was.cursor);
    if (!toHalf && !toNext) {
      ctrl.forgetPage();
      setLearnNote(null);
      return;
    }
    const page = visibleSpread(score.pageCount, safeLayout, was.cursor).slots.at(-1)?.pageNumber;
    if (!page) return;
    ctrl
      .learnTurn()
      .then((turn) => {
        // Done or another score in between: it still counts for the score it was played from.
        if (latestScoreRef.current.id !== score.id) return;
        setLearnNote({ page, result: !turn ? 'quiet' : turn.repeats ? 'repeats' : 'learned' });
        if (!turn) return;
        setPassageTemplates((prev) => {
          const next = [
            ...prev.filter((t) => !(t.learned && t.pageNumber === page && !!t.half === toHalf)),
            {
              id: safeUuid(),
              kind: 'passage' as const,
              featureKind: 'chroma' as const,
              action: 'next-page' as const,
              label: toHalf ? `Page ${page}, halfway` : `Page ${page}`,
              pageNumber: page,
              learned: true,
              half: toHalf || undefined,
              repeats: turn.repeats || undefined,
              durationMs: turn.frames.length * 50,
              frames: turn.frames,
              createdAt: Date.now(),
            },
          ];
          saveScorePassageTemplates(score.id, next);
          return next;
        });
      })
      .catch(() => undefined);
  }, [learning, spread.cursor, showSplit, score.id, score.pageCount, safeLayout]);

  const toggleCamera = async () => {
    setHandsFreeError(null);
    if (cameraEnabled) {
      camCtrlRef.current?.stop();
      camCtrlRef.current = null;
      setCameraEnabled(false);
      setCameraStream(null);
      return;
    }
    try {
      const ctrl = new CameraHandsFreeController({
        mode: cameraMode,
        sensitivity: cameraSensitivity,
        cooldownMs: 1450,
        onTrigger: (ev) => triggerRef.current(ev, 'Camera'),
        onMetrics: cameraMetrics.set,
        onStream: setCameraStream,
        onLost: () => {
          setCameraEnabled(false);
          setHandsFreeError({ from: 'camera', text: 'The camera could not start again. Turn it on again.' });
          flashHint('Camera turning is off: it could not start again');
        },
      });
      // Known before it starts, so leaving the score while it asks turns it off too.
      camCtrlRef.current = ctrl;
      await ctrl.start();
      setCameraEnabled(true);
    } catch (err) {
      setHandsFreeError({ from: 'camera', text: err instanceof Error ? err.message : 'Camera access failed' });
    }
  };

  const handleCameraModeChange = (nextMode: CameraGestureMode) => {
    setCameraMode(nextMode);
    try {
      localStorage.setItem('folio-camera-gesture-mode-v1', nextMode);
    } catch {
      // Ignore storage errors
    }
    camCtrlRef.current?.updateOptions({ mode: nextMode });
  };

  const stopMic = () => {
    micCtrlRef.current?.stop();
    micCtrlRef.current = null;
    setMicEnabled(false);
    setLearning(false);
    setMicDeaf(false);
    micReading.set(NO_SOUND);
  };

  /** Turns the microphone on, listening for `mode`. False when it couldn't. */
  const startMic = async (mode: MicTriggerMode): Promise<boolean> => {
    setHandsFreeError(null);
    stopMic();
    const ctrl = new MicrophoneHandsFreeController({
      mode,
      sensitivity: micSensitivity,
      cooldownMs: 1400,
      templates: allMicTemplates,
      visiblePages: visiblePageNumbers,
      halfShown: halfActive ? showSplit : null,
      recordingPlays: recordingPlaysRef.current,
      onTrigger: (ev, by) => triggerRef.current(ev, 'Mic', by),
      onReading: (reading) => {
        micReading.set(reading);
        setMicDeaf(reading.state === 'deaf');
      },
      onLost: () => {
        stopMic();
        setHandsFreeError({ from: 'mic', text: 'The microphone stopped and could not start again. Turn it on again.' });
        flashHint('Microphone turning is off: the microphone stopped');
      },
    });
    // Known before it starts, so leaving the score while it asks turns it off too.
    micCtrlRef.current = ctrl;
    try {
      await ctrl.start();
      if (micCtrlRef.current !== ctrl) return false;
      setMicEnabled(true);
      return true;
    } catch (err) {
      if (micCtrlRef.current !== ctrl) return false;
      stopMic();
      setHandsFreeError({
        from: 'mic',
        text: err instanceof Error ? err.message : 'The microphone could not start. Try again.',
      });
      return false;
    }
  };

  const toggleMic = () => {
    if (micEnabled) stopMic();
    else void startMic(micMode);
  };

  const handleMicModeChange = (nextMode: MicTriggerMode) => {
    if (nextMode === micMode) return;
    setMicMode(nextMode);
    keepSetting(MIC_MODE_KEY, nextMode);
    if (micEnabled) void startMic(nextMode);
  };

  /** Folio listens while the piece is played and its pages turned, and does it alone next time. */
  const learnTurns = async () => {
    if (!(micEnabled && micMode === 'passage' && micCtrlRef.current)) {
      setMicMode('passage');
      keepSetting(MIC_MODE_KEY, 'passage');
      if (!(await startMic('passage'))) return;
    }
    micCtrlRef.current?.learn(true);
    setAutoRunning(false);
    setAutoOpen(false);
    setLearnNote(null);
    setLearning(true);
    setHandsFreeOpen(false);
  };

  const finishLearning = () => {
    micCtrlRef.current?.learn(false);
    setLearning(false);
    if (micDeaf) {
      stopMic();
      return;
    }
    const pages = new Set(passageTemplates.filter((t) => t.learned).map((t) => t.pageNumber)).size;
    if (pages > 0) flashHint(`Listening: Folio turns ${pages === 1 ? '1 page' : `${pages} pages`} for you`, 3500);
    else stopMic();
  };

  const handleForgetLearned = (pageNumber: number | null) => {
    setPassageTemplates((prev) => {
      const next = prev.filter((t) => !t.learned || (pageNumber !== null && t.pageNumber !== pageNumber));
      saveScorePassageTemplates(score.id, next);
      return next;
    });
  };

  const handleSavePassageTemplate = (tpl: AudioTriggerTemplate) => {
    setPassageTemplates((prev) => {
      const next = [...prev, tpl];
      saveScorePassageTemplates(score.id, next);
      return next;
    });
  };

  const handleDeletePassageTemplate = (id: string) => {
    setPassageTemplates((prev) => {
      const next = prev.filter((t) => t.id !== id);
      saveScorePassageTemplates(score.id, next);
      return next;
    });
  };

  const handleSaveVoiceTemplate = (tpl: AudioTriggerTemplate) => {
    setVoiceTemplates((prev) => {
      // Replace existing phrase for the same action ('next-page' or 'prev-page')
      const next = [...prev.filter((t) => t.action !== tpl.action), tpl];
      saveVoicePhraseTemplates(next);
      return next;
    });
  };

  const handleDeleteVoiceTemplate = (id: string) => {
    setVoiceTemplates((prev) => {
      const next = prev.filter((t) => t.id !== id);
      saveVoicePhraseTemplates(next);
      return next;
    });
  };

  const handleTriggerJump = useCallback(
    (marker: JumpMarker) => {
      const result = resolveJump(score.pageCount, safeLayout, spread.cursor, marker);
      setJumpBackStack((prev) => [...prev.slice(-7), result.previousCursor]);
      setCursor(result.newCursor);
      setHighlightedPage(result.targetPage);
      window.setTimeout(() => setHighlightedPage(null), 950);
    },
    [score.pageCount, safeLayout, spread.cursor],
  );

  const handleJumpBack = useCallback(() => {
    setJumpBackStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setCursor(last);
      return prev.slice(0, -1);
    });
  }, []);

  const commitAnnotations = useCallback(
    (next: PageAnnotations) => {
      setUndoStack((u) => [...u.slice(-39), score.annotations]);
      setRedoStack([]);
      onUpdateScore({ ...score, annotations: next });
    },
    [score, onUpdateScore],
  );

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, score.annotations]);
    onUpdateScore({ ...score, annotations: previous });
  }, [undoStack, score, onUpdateScore]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, score.annotations]);
    onUpdateScore({ ...score, annotations: next });
  }, [redoStack, score, onUpdateScore]);

  const handleAddStroke = useCallback(
    (stroke: InkStroke) => {
      commitAnnotations({
        ...score.annotations,
        strokes: [...score.annotations.strokes, stroke],
      });
    },
    [commitAnnotations, score.annotations],
  );

  const handleReplacePageStrokes = useCallback(
    (pageNum: number, nextPageStrokes: InkStroke[], pushUndo: boolean) => {
      const next: PageAnnotations = {
        ...score.annotations,
        strokes: [
          ...score.annotations.strokes.filter((s) => s.page !== pageNum),
          ...nextPageStrokes,
        ],
      };
      if (pushUndo) {
        commitAnnotations(next);
      } else {
        onUpdateScore({ ...score, annotations: next });
      }
    },
    [commitAnnotations, onUpdateScore, score],
  );

  const handleAddSticker = useCallback(
    (sticker: StickerItem) => {
      commitAnnotations({
        ...score.annotations,
        stickers: [...score.annotations.stickers, sticker],
      });
    },
    [commitAnnotations, score.annotations],
  );

  const handleRemoveSticker = useCallback(
    (id: string) => {
      commitAnnotations({
        ...score.annotations,
        stickers: score.annotations.stickers.filter((s) => s.id !== id),
      });
    },
    [commitAnnotations, score.annotations],
  );

  const handleSaveTextLabel = useCallback(
    (label: TextLabelItem) => {
      const prevLabels = score.annotations.textLabels ?? [];
      const exists = prevLabels.some((t) => t.id === label.id);
      const nextLabels = exists
        ? prevLabels.map((t) => (t.id === label.id ? label : t))
        : [...prevLabels, label];
      commitAnnotations({
        ...score.annotations,
        textLabels: nextLabels,
      });
    },
    [commitAnnotations, score.annotations],
  );

  const handleRemoveTextLabel = useCallback(
    (id: string) => {
      commitAnnotations({
        ...score.annotations,
        textLabels: (score.annotations.textLabels ?? []).filter((t) => t.id !== id),
      });
    },
    [commitAnnotations, score.annotations],
  );

  const handleMoveTextLabel = useCallback(
    (id: string, x: number, y: number) => {
      commitAnnotations({
        ...score.annotations,
        textLabels: (score.annotations.textLabels ?? []).map((t) =>
          t.id === id ? { ...t, x, y } : t,
        ),
      });
    },
    [commitAnnotations, score.annotations],
  );

  const handleSaveJump = (marker: JumpMarker) => {
    const exists = score.jumpMarkers.some((m) => m.id === marker.id);
    const jumpMarkers = exists
      ? score.jumpMarkers.map((m) => (m.id === marker.id ? marker : m))
      : [...score.jumpMarkers, marker];
    onUpdateScore({ ...score, jumpMarkers });
  };

  const handleMoveJump = useCallback(
    (id: string, x: number, y: number) => {
      onUpdateScore({
        ...score,
        jumpMarkers: score.jumpMarkers.map((m) => (m.id === id ? { ...m, x, y } : m)),
      });
    },
    [score, onUpdateScore],
  );

  const handleDeleteJump = (id: string) => {
    onUpdateScore({
      ...score,
      jumpMarkers: score.jumpMarkers.filter((m) => m.id !== id),
    });
  };

  const handleLayoutChange = (layout: LayoutConfig) => {
    onUpdateScore({
      ...score,
      layout: {
        ...layout,
        flipStep: clampFlipStep(layout.pagesPerView, layout.flipStep),
      },
    });
  };

  const clampPan = useCallback(
    (nx: number, ny: number, z: number) => {
      if (z <= 1.01) return { x: 0, y: 0 };
      // Far enough to bring any corner to the middle of the screen, never the pages off it.
      const { width, height } = spreadSizeRef.current;
      const maxX = Math.max(120, Math.min(stageSize.width * (z - 1) * 0.72 + 60, (width * z) / 2));
      const maxY = Math.max(120, Math.min(stageSize.height * (z - 1) * 0.72 + 60, (height * z) / 2));
      return {
        x: Math.max(-maxX, Math.min(maxX, nx)),
        y: Math.max(-maxY, Math.min(maxY, ny)),
      };
    },
    [stageSize.width, stageSize.height],
  );

  const getSpreadOriginCenter = useCallback(() => {
    const el = spreadContainerRef.current;
    if (el) {
      const box = el.getBoundingClientRect();
      return {
        x: box.left + box.width / 2 - panRef.current.x,
        y: box.top + box.height / 2 - panRef.current.y,
      };
    }
    const stage = stageRef.current;
    if (stage) {
      const rect = stage.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  }, []);

  const applyZoom = useCallback(
    (nextZoomRaw: number, focusClientX?: number, focusClientY?: number) => {
      const nextZoom = Math.max(1, Math.min(maxZoomRef.current, Math.round(nextZoomRaw * 100) / 100));
      const curZoom = zoomRef.current;
      const curPan = panRef.current;
      // Kept at once, too: several steps of a wheel or trackpad may come before the next render.
      const go = (z: number, p: { x: number; y: number }) => {
        zoomRef.current = z;
        panRef.current = p;
        setZoom(z);
        setPan(p);
      };

      if (nextZoom <= 1.01) {
        go(1, { x: 0, y: 0 });
        return;
      }

      if (focusClientX !== undefined && focusClientY !== undefined) {
        const origin = getSpreadOriginCenter();
        const cx = focusClientX - origin.x;
        const cy = focusClientY - origin.y;
        const focalX = (cx - curPan.x) / curZoom;
        const focalY = (cy - curPan.y) / curZoom;
        const nextPanX = cx - focalX * nextZoom;
        const nextPanY = cy - focalY * nextZoom;
        go(nextZoom, clampPan(nextPanX, nextPanY, nextZoom));
      } else {
        const ratio = nextZoom / curZoom;
        go(nextZoom, clampPan(curPan.x * ratio, curPan.y * ratio, nextZoom));
      }
    },
    [clampPan, getSpreadOriginCenter],
  );

  const resetZoom = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  /** One step in (1) or out (-1). `held`: a key held down, with more steps on their way. */
  const stepZoom = (way: 1 | -1, held = false) => {
    applyZoom(zoomRef.current * ZOOM_STEP ** way);
    if (!held) settleAt(zoomRef.current);
  };

  /** A zoom is starting: the pages are read while it goes on, so only painting them is left. */
  const prepareZoomRef = useRef(() => {});
  prepareZoomRef.current = () => engine.prepareZoom(spread.slots.map((slot) => slot.pageNumber));

  // Desktop Ctrl/Cmd + Wheel zoom, zoomed pan, and normal scroll-wheel page turning
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let wheelAccum = 0;
    let lastWheelEventAt = 0;
    let lastFlipAt = 0;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.004);
        if (zoomRef.current === settledZoomRef.current) prepareZoomRef.current();
        applyZoom(zoomRef.current * factor, e.clientX, e.clientY);
        return;
      }

      if (zoomRef.current > 1.01) {
        e.preventDefault();
        const cur = panRef.current;
        panRef.current = clampPan(cur.x - e.deltaX, cur.y - e.deltaY, zoomRef.current);
        setPan(panRef.current);
        return;
      }

      // Normal 100% view: mouse wheel / trackpad scrolls cleanly through pages
      const primaryDelta =
        Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (primaryDelta === 0) return;

      e.preventDefault();
      const now = performance.now();

      // Reset accumulator if user paused scrolling or reversed direction
      if (now - lastWheelEventAt > 220 || wheelAccum * primaryDelta < 0) {
        wheelAccum = 0;
      }
      lastWheelEventAt = now;

      // Cooldown prevents smooth trackpad momentum from flying past multiple spreads at once
      if (now - lastFlipAt < 160) return;

      wheelAccum += primaryDelta;
      if (Math.abs(wheelAccum) >= 45) {
        if (wheelAccum > 0) goNext();
        else goPrev();
        wheelAccum = 0;
        lastFlipAt = now;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyZoom, clampPan, goNext, goPrev]);

  const flashHint = useCallback((text: string, durationMs = 2400) => {
    setHintPill(text);
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    hintTimerRef.current = window.setTimeout(() => {
      setHintPill(null);
      hintTimerRef.current = null;
    }, durationMs);
  }, []);

  const cycleVisibility = useCallback(() => {
    const hasJumps = score.jumpMarkers.length > 0;
    const jumpsOn = score.jumpMarkersVisible ?? true;
    const annOn = score.annotationsVisible;

    if (!hasJumps) {
      const next = !annOn;
      onUpdateScore({
        ...score,
        annotationsVisible: next,
        jumpMarkersVisible: true,
      });
      flashHint(next ? 'Annotations Shown' : 'Annotations Hidden', 1800);
      return;
    }

    if (annOn && jumpsOn) {
      onUpdateScore({ ...score, annotationsVisible: false, jumpMarkersVisible: true });
      flashHint('Ink Hidden · Jump Buttons Visible (tap again to hide all)', 2600);
    } else if (!annOn && jumpsOn) {
      onUpdateScore({ ...score, annotationsVisible: false, jumpMarkersVisible: false });
      flashHint('All Hidden · Clean Sheet Music (tap to show all)', 2400);
    } else {
      onUpdateScore({ ...score, annotationsVisible: true, jumpMarkersVisible: true });
      flashHint('All Shown · Annotations & Jump Buttons Visible', 2000);
    }
  }, [score, onUpdateScore, flashHint]);

  const focusModeRef = useRef(focusMode);
  const toggleFocusMode = useCallback(() => {
    const next = !focusModeRef.current;
    if (next) {
      setAnnotationMode('off');
      // Must run inside the tap/keypress. On iPad this hides the status bar too.
      enterSystemFullscreen();
    }
    setFocusMode(next);
  }, []);

  // However Focus Mode ends (button, Esc, F), leave real fullscreen with it. Leaving
  // fullscreen on its own (the system's exit control) keeps Focus Mode, so the toolbars
  // never pop back mid-piece.
  useEffect(() => {
    focusModeRef.current = focusMode;
    if (!focusMode) exitSystemFullscreen();
  }, [focusMode]);
  useEffect(() => () => exitSystemFullscreen(), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        layoutOpen ||
        overviewOpen ||
        exportOpen ||
        infoOpen ||
        handsFreeOpen ||
        editingJump !== null ||
        pendingJumpPos !== null ||
        editingTextLabel !== null ||
        pendingTextPos !== null
      ) {
        return;
      }
      // Alt+←/→ are Back and Forward (App), not page turns.
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;

      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFocusMode();
      } else if (e.key === 'g' || e.key === 'G') {
        e.preventDefault();
        setOverviewOpen((v) => !v);
      } else if (e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        cycleVisibility();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        stepZoom(1, e.repeat);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        stepZoom(-1, e.repeat);
      } else if (e.key === '0') {
        e.preventDefault();
        resetZoom();
      } else if (e.key === 'Escape') {
        if (zoomRef.current > 1.01) resetZoom();
        else if (annotationMode !== 'off') setAnnotationMode('off');
        else if (focusMode) setFocusMode(false);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    goNext,
    goPrev,
    toggleFocusMode,
    handleUndo,
    handleRedo,
    annotationMode,
    focusMode,
    layoutOpen,
    overviewOpen,
    exportOpen,
    infoOpen,
    handsFreeOpen,
    editingJump,
    pendingJumpPos,
    editingTextLabel,
    pendingTextPos,
    cycleVisibility,
    applyZoom,
    resetZoom,
  ]);

  const isInteractiveTarget = (target: EventTarget | null) =>
    target instanceof Element &&
    Boolean(target.closest('button, a, input, select, textarea, [role="button"]'));

  // Touch long-press tooltip helper for top-bar icon buttons on iPad/tablets
  const touchHintProps = (label: string) => ({
    onTouchStart: () => {
      longPressFiredRef.current = false;
      if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = window.setTimeout(() => {
        longPressFiredRef.current = true;
        flashHint(label, 2200);
      }, 450);
    },
    onTouchEnd: () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    },
    onTouchMove: () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (longPressFiredRef.current) {
        e.preventDefault();
        e.stopPropagation();
        longPressFiredRef.current = false;
      }
    },
  });

  // Capture-phase touch tracking so focal-point 2-finger pinch-to-zoom & pan locks onto the exact spot between your fingers!
  const handleStagePointerDownCapture = (e: React.PointerEvent) => {
    if (e.pointerType === 'pen') {
      lastPenEventAtRef.current = performance.now();
      return;
    }
    if (e.pointerType !== 'touch' || isInteractiveTarget(e.target)) return;
    activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activeTouchesRef.current.size >= 2) {
      const pts = [...activeTouchesRef.current.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const origin = getSpreadOriginCenter();
      const curZoom = zoomRef.current;
      const curPan = panRef.current;
      const startRelX = midX - origin.x;
      const startRelY = midY - origin.y;

      pinchStartRef.current = {
        dist: Math.max(12, dist),
        zoom: curZoom,
        originCenterX: origin.x,
        originCenterY: origin.y,
        focalX: (startRelX - curPan.x) / curZoom,
        focalY: (startRelY - curPan.y) / curZoom,
      };
      isPinchingRef.current = true;
      setIsPinching(true);
      prepareZoomRef.current();
      postPinchPanRef.current = null;
      pinchHistoryRef.current = [{ t: performance.now(), zoom: curZoom, pan: curPan }];
      pinchAnchorZoomRef.current = curZoom;
      if (spreadContainerRef.current) {
        spreadContainerRef.current.style.willChange = 'transform';
      }
      swipeStart.current = null;
      panDragRef.current = null;
    }
  };

  const pickReleaseStableTransform = () => {
    const now = performance.now();
    const curZ = zoomRef.current;
    const curP = panRef.current;
    // Guard against capacitive fingertip peel jitter during the final ~30ms before pointerup
    const history = pinchHistoryRef.current;
    for (let i = history.length - 1; i >= 0; i--) {
      const sample = history[i];
      const age = now - sample.t;
      if (age >= 26 && age <= 85) {
        if (Math.abs(curZ - sample.zoom) / Math.max(1, sample.zoom) < 0.14) {
          return { zoom: sample.zoom, pan: sample.pan };
        }
        break;
      }
    }
    return { zoom: curZ, pan: curP };
  };

  const handleStagePointerMoveCapture = (e: React.PointerEvent) => {
    if (e.pointerType !== 'touch' || !activeTouchesRef.current.has(e.pointerId)) return;
    activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activeTouchesRef.current.size >= 2 && pinchStartRef.current) {
      const pts = [...activeTouchesRef.current.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const start = pinchStartRef.current;
      const rawZoom = Math.max(1, Math.min(maxZoomRef.current, start.zoom * (dist / start.dist)));
      const curRelX = midX - start.originCenterX;
      const curRelY = midY - start.originCenterY;
      const rawPan =
        rawZoom <= 1.01
          ? { x: 0, y: 0 }
          : clampPan(
              curRelX - start.focalX * rawZoom,
              curRelY - start.focalY * rawZoom,
              rawZoom,
            );

      // Adaptive low-pass smoothing (One-Euro style): snappy on fast pinches, silky on micro-jitter
      const prevZ = zoomRef.current;
      const prevP = panRef.current;
      const speedMetric =
        Math.abs(rawZoom - prevZ) / Math.max(1, prevZ) +
        Math.hypot(rawPan.x - prevP.x, rawPan.y - prevP.y) / 600;
      const alpha = Math.min(0.68, Math.max(0.24, 0.24 + speedMetric * 3.4));

      const nextZoom = prevZ + (rawZoom - prevZ) * alpha;
      const nextPan =
        nextZoom <= 1.01
          ? { x: 0, y: 0 }
          : clampPan(
              prevP.x + (rawPan.x - prevP.x) * alpha,
              prevP.y + (rawPan.y - prevP.y) * alpha,
              nextZoom,
            );

      zoomRef.current = nextZoom;
      panRef.current = nextPan;

      const now = performance.now();
      const hist = pinchHistoryRef.current;
      hist.push({ t: now, zoom: nextZoom, pan: nextPan });
      while (hist.length > 14 || (hist.length > 1 && now - hist[0].t > 100)) {
        hist.shift();
      }

      // Pure 120fps GPU transform update (ZERO React re-renders during pinch!)
      scheduleGpuTransformRaf();

      // If user holds steady zoom and pans around with 2 fingers without letting go,
      // sharpen to 1:1 Retina once zoom hasn't actively changed (>8%) for 160ms
      const diffFromSettled =
        Math.abs(nextZoom - settledZoomRef.current) / Math.max(1, settledZoomRef.current);
      if (diffFromSettled >= 0.08) {
        const diffFromAnchor =
          Math.abs(nextZoom - pinchAnchorZoomRef.current) /
          Math.max(1, pinchAnchorZoomRef.current);
        if (pinchSettleTimerRef.current === null || diffFromAnchor > 0.08) {
          pinchAnchorZoomRef.current = nextZoom;
          if (pinchSettleTimerRef.current !== null) {
            window.clearTimeout(pinchSettleTimerRef.current);
          }
          pinchSettleTimerRef.current = window.setTimeout(() => {
            pinchSettleTimerRef.current = null;
            const latestZ = zoomRef.current <= 1.02 ? 1 : zoomRef.current;
            const latestP = latestZ <= 1.02 ? { x: 0, y: 0 } : panRef.current;
            setZoom(latestZ);
            setPan(latestP);
            setSettledZoom(latestZ);
          }, 160);
        }
      }
    } else if (
      postPinchPanRef.current &&
      postPinchPanRef.current.pointerId === e.pointerId &&
      zoomRef.current > 1.01
    ) {
      // Seamless 120fps 1-finger pan after lifting one finger from a 2-finger pinch (ZERO React re-renders!)
      e.stopPropagation();
      const drag = postPinchPanRef.current;
      const curZoom = zoomRef.current;
      const nextPan = clampPan(
        drag.originPanX + (e.clientX - drag.startX),
        drag.originPanY + (e.clientY - drag.startY),
        curZoom,
      );
      panRef.current = nextPan;
      scheduleGpuTransformRaf();
    }
  };

  const handleStagePointerUpCapture = (e: React.PointerEvent) => {
    if (e.pointerType === 'pen') {
      lastPenEventAtRef.current = performance.now();
      return;
    }
    if (e.pointerType !== 'touch') return;
    activeTouchesRef.current.delete(e.pointerId);
    if (activeTouchesRef.current.size < 2) {
      const wasTwoFingerPinch = pinchStartRef.current !== null;
      pinchStartRef.current = null;
      if (pinchSettleTimerRef.current !== null) {
        window.clearTimeout(pinchSettleTimerRef.current);
        pinchSettleTimerRef.current = null;
      }

      if (activeTouchesRef.current.size === 1 && isPinchingRef.current) {
        // One finger lifted while the other stays down -> lock out peel jitter, hand off smoothly to 1-finger pan & sharpen!
        if (pinchRafRef.current !== null) {
          cancelAnimationFrame(pinchRafRef.current);
          pinchRafRef.current = null;
        }
        const stable = wasTwoFingerPinch
          ? pickReleaseStableTransform()
          : { zoom: zoomRef.current, pan: panRef.current };
        const finalZoom = stable.zoom <= 1.02 ? 1 : stable.zoom;
        const finalPan = finalZoom <= 1.02 ? { x: 0, y: 0 } : stable.pan;
        zoomRef.current = finalZoom;
        panRef.current = finalPan;
        applySpreadTransformDom(finalZoom, finalPan);
        setZoom(finalZoom);
        setPan(finalPan);
        settleAt(finalZoom);
        setIsPinching(false);

        if (finalZoom > 1.01) {
          const firstRemaining = activeTouchesRef.current.entries().next().value as
            | [number, { x: number; y: number }]
            | undefined;
          if (firstRemaining) {
            const [remId, remPt] = firstRemaining;
            postPinchPanRef.current = {
              pointerId: remId,
              startX: remPt.x,
              startY: remPt.y,
              originPanX: finalPan.x,
              originPanY: finalPan.y,
            };
          }
        }
      } else if (
        activeTouchesRef.current.size === 0 &&
        (isPinchingRef.current || postPinchPanRef.current)
      ) {
        postPinchPanRef.current = null;
        if (pinchRafRef.current !== null) {
          cancelAnimationFrame(pinchRafRef.current);
          pinchRafRef.current = null;
        }
        const stable = wasTwoFingerPinch
          ? pickReleaseStableTransform()
          : { zoom: zoomRef.current, pan: panRef.current };
        const finalZoom = stable.zoom <= 1.02 ? 1 : stable.zoom;
        const finalPan = finalZoom <= 1.02 ? { x: 0, y: 0 } : stable.pan;
        zoomRef.current = finalZoom;
        panRef.current = finalPan;
        if (spreadContainerRef.current) {
          spreadContainerRef.current.style.willChange = '';
        }
        applySpreadTransformDom(finalZoom, finalPan);
        setZoom(finalZoom);
        setPan(finalPan);
        settleAt(finalZoom);
        pinchHistoryRef.current = [];
        isPinchingRef.current = false;
        setIsPinching(false);
      }
    }
  };

  const isFreehandMode =
    annotationMode === 'pen' ||
    annotationMode === 'pencil' ||
    annotationMode === 'highlighter' ||
    annotationMode === 'eraser';

  const handleStagePointerDown = (e: React.PointerEvent) => {
    if (isInteractiveTarget(e.target) || isPinchingRef.current) return;
    // Only the main mouse button taps or swipes the page (the middle one pans): the right
    // button opens a menu, and the side buttons are Back and Forward.
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) {
      swipeStart.current = null;
      return;
    }

    const isPencilOnlyFingerNav =
      pencilOnly && e.pointerType === 'touch' && isFreehandMode;
    const isPalmContact =
      e.pointerType === 'touch' && (e.width > 38 || e.height > 38);

    // Pan when zoomed in (or middle-click/Alt+drag even while annotating)
    const allowPanDrag =
      e.button === 1 ||
      e.altKey ||
      (zoomRef.current > 1.01 &&
        (annotationMode === 'off' || isPencilOnlyFingerNav));

    if (allowPanDrag) {
      e.currentTarget.setPointerCapture(e.pointerId);
      panDragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startTime: performance.now(),
        originPanX: panRef.current.x,
        originPanY: panRef.current.y,
        moved: false,
        canTapFlip:
          isPencilOnlyFingerNav &&
          !isPalmContact &&
          performance.now() - lastPenEventAtRef.current > 380,
      };
      return;
    }

    if (annotationMode !== 'off' && !isPencilOnlyFingerNav) return;
    if (isPencilOnlyFingerNav && (isPalmContact || performance.now() - lastPenEventAtRef.current <= 380)) {
      return;
    }
    swipeStart.current = { x: e.clientX, y: e.clientY, t: performance.now() };
  };

  const handleStagePointerMove = (e: React.PointerEvent) => {
    if (isPinchingRef.current) return;

    // Single-finger / mouse pan drag when zoomed (pure 120fps GPU transform, ZERO React re-renders while dragging!)
    if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
      const dx = e.clientX - panDragRef.current.startX;
      const dy = e.clientY - panDragRef.current.startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        panDragRef.current.moved = true;
      }
      panRef.current = clampPan(
        panDragRef.current.originPanX + dx,
        panDragRef.current.originPanY + dy,
        zoomRef.current,
      );
      scheduleGpuTransformRaf();
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent) => {
    if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
      const drag = panDragRef.current;
      panDragRef.current = null;
      if (drag.moved) {
        if (pinchRafRef.current !== null) {
          cancelAnimationFrame(pinchRafRef.current);
          pinchRafRef.current = null;
        }
        applySpreadTransformDom(zoomRef.current, panRef.current);
        setPan(panRef.current);
        return;
      }
      // In Pencil-Only mode while zoomed in, a quick 1-finger tap (without dragging) flips pages!
      if (
        drag.canTapFlip &&
        !isPinchingRef.current &&
        performance.now() - drag.startTime < 350 &&
        performance.now() - lastPenEventAtRef.current > 380
      ) {
        const ratio = e.clientX / Math.max(1, window.innerWidth);
        if (ratio < PREV_TAP_SHARE) goPrev();
        else goNext();
      }
      return;
    }

    const isPencilOnlyFingerNav =
      pencilOnly && e.pointerType === 'touch' && isFreehandMode;

    if (
      isPinchingRef.current ||
      (annotationMode !== 'off' && !isPencilOnlyFingerNav) ||
      !swipeStart.current ||
      isInteractiveTarget(e.target) ||
      zoomRef.current > 1.01
    ) {
      swipeStart.current = null;
      return;
    }
    const start = swipeStart.current;
    swipeStart.current = null;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const dt = performance.now() - start.t;

    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4 && dt < 600) {
      if (dx < 0) goNext();
      else goPrev();
      return;
    }

    if (Math.abs(dx) < 12 && Math.abs(dy) < 12 && dt < 350) {
      const ratio = e.clientX / Math.max(1, window.innerWidth);
      // Fast taps ALWAYS flip pages cleanly — never accidentally toggle Focus Mode!
      if (ratio < PREV_TAP_SHARE) {
        goPrev();
      } else {
        goNext();
      }
    }
  };

  const handleMetronomeConfigChange = useCallback(
    (next: MetronomeConfig) => {
      onUpdateScore({ ...score, metronome: next });
    },
    [score, onUpdateScore],
  );

  const handleLogAttempt = useCallback(
    (attempt: PracticeAttempt) => {
      onUpdateScore({
        ...score,
        practiceLog: [...score.practiceLog, attempt],
      });
    },
    [score, onUpdateScore],
  );

  const handleDeleteAttempt = useCallback(
    (id: string) => {
      onUpdateScore({
        ...score,
        practiceLog: score.practiceLog.filter((a) => a.id !== id),
      });
    },
    [score, onUpdateScore],
  );

  const handleVisualBeatFlash = useCallback(
    (accent: BeatAccent) => {
      beatFlash.set(accent);
      window.setTimeout(() => beatFlash.set(null), 110);
    },
    [beatFlash],
  );

  const pageLabel =
    spread.slots.length === 0
      ? ''
      : spread.slots.length === 1
        ? `Page ${spread.slots[0].pageNumber}`
        : `Pages ${spread.slots.map((s) => s.pageNumber).join('–')}`;

  const handsFreeActive = cameraEnabled || micEnabled;

  return (
    <div
      // The tools under the pages stay under them, clear of a player beside them.
      style={
        place?.dock === 'side'
          ? ({ '--reader-side': `${place.compact ? RECORDING_SIDE_SMALL : RECORDING_SIDE}px` } as React.CSSProperties)
          : undefined
      }
      className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] select-none"
    >
      {!focusMode && (
        <>
          <header className="safe-pt fixed top-0 right-0 left-0 z-40 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <div className="flex h-13 items-center gap-1.5 px-2 sm:gap-2 sm:px-3">
          <div className="flex max-w-[44%] shrink-0 items-center gap-1 sm:max-w-[38%] sm:gap-1.5">
            <button
              type="button"
              onClick={onBack}
              aria-label={backLabel}
              title={backLabel}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--bg-canvas)]/70 hover:bg-[var(--bg-elevated)] sm:h-8 sm:w-8 sm:bg-transparent"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-xs font-semibold leading-tight sm:text-sm">
                {score.title}
              </h1>
              <p className="truncate text-[10px] text-[var(--text-muted)] sm:text-[11px]">
                {pageLabel}
                {safeLayout.flipOrder ? ' · Custom timeline' : ''}
              </p>
            </div>
          </div>

          {headerAccessory && <div className="shrink-0">{headerAccessory}</div>}

          <div className="h-5 w-px shrink-0 bg-[var(--border-subtle)] sm:hidden" />

          <div className="relative flex min-w-0 flex-1 items-center">
            <div
              ref={topBarScrollRef}
              onScroll={updateTopBarScroll}
              className={`folio-no-scrollbar flex min-w-0 flex-1 items-center overflow-x-auto py-1 ${
                topBarScroll.canRight ? 'pr-7' : ''
              } ${topBarScroll.canLeft ? 'pl-7' : ''}`}
            >
              <div className="ml-auto flex shrink-0 items-center gap-1">
            <button
              type="button"
              {...touchHintProps(score.favorite ? 'Remove from Favorites' : 'Add to Favorites')}
              onClick={() => onUpdateScore({ ...score, favorite: !score.favorite })}
              title={score.favorite ? 'Remove Favorite' : 'Favorite'}
              aria-label="Toggle Favorite"
              className={`flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] ${
                score.favorite ? 'text-amber-500' : ''
              }`}
            >
              <Star className={`h-4 w-4 ${score.favorite ? 'fill-current' : ''}`} />
            </button>

            <button
              type="button"
              {...touchHintProps('Score Details & Tags')}
              onClick={() => setInfoOpen(true)}
              title="Score Details & Tags"
              aria-label="Score Details & Tags"
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-medium hover:bg-[var(--bg-elevated)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span className="hidden sm:inline">Details &amp; Tags</span>
            </button>

            <button
              type="button"
              {...touchHintProps('All Pages Overview')}
              onClick={() => setOverviewOpen(true)}
              title="All Pages Overview (G)"
              aria-label="All Pages Overview"
              className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
            >
              <Grid2x2 className="h-4 w-4" />
            </button>

            <button
              type="button"
              {...touchHintProps('Page Layout & Visual Flip Timeline')}
              onClick={() => setLayoutOpen(true)}
              title="Page Layout & Visual Flip Timeline"
              aria-label="Page Layout & Visual Flip Timeline"
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/12 px-3 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--accent)]/20"
            >
              <LayoutGrid className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Layout</span>
              <span className="hidden rounded-full bg-[var(--bg-surface)]/92 px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent)] md:inline">
                {safeLayout.pagesPerView}-up · +{safeLayout.flipStep}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setMetronomeOpen((v) => !v)}
              title="Metronome & Practice Progress"
              aria-label="Metronome & Practice Progress"
              className={`inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold transition-colors ${
                metronomeRunning
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : metronomeOpen
                    ? 'bg-[var(--bg-elevated)] ring-1 ring-[var(--accent)]'
                    : 'hover:bg-[var(--bg-elevated)]'
              }`}
            >
              <Timer className="h-3.5 w-3.5" />
              <span className="hidden md:inline">
                {startingMetronome(score).bpm} BPM
              </span>
            </button>

            <button
              type="button"
              {...touchHintProps('Recordings')}
              onClick={() => setRecordingsView((v) => (v === 'open' ? 'closed' : 'open'))}
              title={recordingsView === 'minimized' ? 'Recordings (paused where you left off)' : 'Recordings'}
              aria-label="Recordings"
              aria-pressed={recordingsView === 'open'}
              className={`flex h-8 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors ${
                recordingsView === 'open'
                  ? 'bg-[var(--bg-elevated)] ring-1 ring-[var(--accent)]'
                  : 'hover:bg-[var(--bg-elevated)]'
              }`}
            >
              <Headphones className="h-3.5 w-3.5" />
              {!!score.recordings?.length && (
                <span className="tabular-nums" aria-hidden>
                  {score.recordings.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setHandsFreeOpen(true)}
              title="Hands-Free Turning (Camera / Mic)"
              aria-label="Hands-Free Turning"
              className={`relative flex h-8 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors ${
                handsFreeActive
                  ? 'bg-emerald-600 text-white'
                  : 'hover:bg-[var(--bg-elevated)]'
              }`}
            >
              {cameraEnabled ? (
                <Camera className="h-3.5 w-3.5" />
              ) : (
                <Mic className="h-3.5 w-3.5" />
              )}
              <span className="hidden md:inline">Hands-Free</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (autoOpen) {
                  setAutoRunning(false);
                  setAutoOpen(false);
                } else {
                  setAutoOpen(true);
                }
              }}
              title="Auto-Scroll"
              aria-label="Auto-Scroll"
              aria-pressed={autoOpen}
              className={`flex h-8 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors ${
                autoRunning
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : autoOpen
                    ? 'bg-[var(--bg-elevated)] ring-1 ring-[var(--accent)]'
                    : 'hover:bg-[var(--bg-elevated)]'
              }`}
            >
              <ScrollText className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Auto-Scroll</span>
            </button>

            <button
              type="button"
              {...touchHintProps('Keep Screen Awake')}
              onClick={() =>
                setWakeLockActive((v) => {
                  const next = !v;
                  flashHint(next ? 'Keep Screen Awake ON' : 'Keep Screen Awake OFF');
                  return next;
                })
              }
              title={wakeLockActive ? 'Keep Screen Awake: On' : 'Keep Screen Awake: Off'}
              aria-label="Toggle Keep Screen Awake"
              aria-pressed={wakeLockActive}
              className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                wakeLockActive
                  ? 'border border-[var(--accent)]/45 bg-[var(--accent)]/14 text-[var(--accent)] hover:bg-[var(--accent)]/22'
                  : 'hover:bg-[var(--bg-elevated)]'
              }`}
            >
              <Coffee className="h-4 w-4" />
            </button>

            {/* Compact Zoom Controls */}
            <div className="hidden items-center rounded-full bg-[var(--bg-elevated)] p-0.5 sm:flex">
              <button
                type="button"
                disabled={zoom <= 1.01}
                onClick={() => stepZoom(-1)}
                title="Zoom Out (-)"
                aria-label="Zoom Out"
                className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-[var(--bg-surface)] disabled:opacity-30"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={resetZoom}
                title="Reset Zoom to 100% (0)"
                aria-label="Reset Zoom"
                className="min-w-10 px-1 text-center text-[11px] font-semibold tabular-nums hover:text-[var(--accent)]"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                disabled={zoom >= maxZoom - 0.01}
                onClick={() => stepZoom(1)}
                title="Zoom In (+)"
                aria-label="Zoom In"
                className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-[var(--bg-surface)] disabled:opacity-30"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              {...touchHintProps('Themes & Appearance')}
              onClick={onOpenThemes}
              title="Themes & Appearance"
              aria-label="Open Themes"
              className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
            >
              <Palette className="h-4 w-4 text-[var(--accent)]" />
            </button>

            {onShareScore && (
              <button
                type="button"
                {...touchHintProps('Share / AirDrop Score')}
                onClick={onShareScore}
                title="Share Score"
                aria-label="Share Score"
                className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
              >
                <Share2 className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              {...touchHintProps('Download PDF')}
              onClick={() => setExportOpen(true)}
              title="Download PDF"
              aria-label="Download PDF"
              className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
            >
              <Download className="h-4 w-4" />
            </button>

              </div>
            </div>

            {/* Obvious mobile left/right fade + tappable chevron cues ONLY when toolbar overflows */}
            {topBarScroll.canLeft && (
              <div className="pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center bg-gradient-to-r from-[var(--bg-surface)] via-[var(--bg-surface)]/90 to-transparent pr-3">
                <button
                  type="button"
                  onClick={() =>
                    topBarScrollRef.current?.scrollBy({ left: -140, behavior: 'smooth' })
                  }
                  aria-label="Scroll toolbar left"
                  className="pointer-events-auto flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--accent)] shadow-sm ring-1 ring-[var(--accent)]/45 active:scale-90"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {topBarScroll.canRight && (
              <div className="pointer-events-none absolute inset-y-0 right-0 z-10 flex items-center bg-gradient-to-l from-[var(--bg-surface)] via-[var(--bg-surface)]/90 to-transparent pl-3">
                <button
                  type="button"
                  onClick={() =>
                    topBarScrollRef.current?.scrollBy({ left: 140, behavior: 'smooth' })
                  }
                  aria-label="Scroll toolbar right"
                  className="pointer-events-auto flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--accent)] shadow-sm ring-1 ring-[var(--accent)]/45 active:scale-90"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Subtle horizontal scroll position bar under the toolbar ONLY when scrollable */}
            {(topBarScroll.canLeft || topBarScroll.canRight) && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute right-1 bottom-0.5 left-1 h-[2.5px] overflow-hidden rounded-full bg-[var(--border-subtle)]"
              >
                <div
                  style={{
                    left: `${topBarScroll.thumbLeftPct}%`,
                    width: `${Math.max(18, topBarScroll.thumbWidthPct)}%`,
                  }}
                  className="absolute inset-y-0 rounded-full bg-[var(--accent)]/85 transition-[left,width] duration-100"
                />
              </div>
            )}
          </div>
          </div>
          </header>
          <div aria-hidden="true" className="safe-pt shrink-0">
            <div className="h-13" />
          </div>
        </>
      )}
      {/* In focus mode the page starts below the status bar of the iPad home-screen app
          (0 tall elsewhere), so iPadOS doesn't blur and darken the top of the music; the
          strip above takes the background color (the band in index.html). */}
      {focusMode && <div aria-hidden="true" className="safe-pt shrink-0" />}

      <div className={`flex min-h-0 flex-1 ${place?.dock === 'top' ? 'flex-col-reverse' : 'flex-row'}`}>
      <main
        ref={stageRef}
        onPointerDownCapture={handleStagePointerDownCapture}
        onPointerMoveCapture={handleStagePointerMoveCapture}
        onPointerUpCapture={handleStagePointerUpCapture}
        onPointerCancelCapture={handleStagePointerUpCapture}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        style={clearEdge?.top ? { paddingTop: clearEdge.top } : undefined}
        className={`relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden touch-none ${
          focusMode ? 'p-2' : 'px-4 pt-3 pb-32'
        } ${zoom > 1.01 && annotationMode === 'off' ? 'cursor-grab active:cursor-grabbing' : ''}`}
      >
        {focusMode && headerAccessory && (
          <div className={`absolute top-0.5 z-30 ${recordingsView === 'minimized' ? 'right-24' : 'right-14'}`}>
            {headerAccessory}
          </div>
        )}
        {docError ? (
          <div className="max-w-md rounded-2xl border border-red-500/30 bg-[var(--bg-surface)] p-6 text-center">
            <p className="text-sm font-semibold text-red-500">Could not open PDF</p>
            <p className="mt-1.5 text-xs text-[var(--text-muted)]">{docError}</p>
          </div>
        ) : (() => {
          const renderZoom = isGestureActive ? zoomRef.current : zoom;
          const renderPan = isGestureActive ? panRef.current : pan;
          const liveScale = renderZoom / Math.max(1, settledZoom);
          const hasLiveScale = Math.abs(liveScale - 1) > 0.003;
          const transformStyle = spreadTransform(liveScale, renderPan);
          return (
          <div
            ref={spreadContainerRef}
            style={{
              transform: transformStyle,
              transformOrigin: 'center center',
            }}
            className={`flex items-center justify-center ${
              hasLiveScale ? 'will-change-transform' : ''
            } ${safeLayout.orientation === 'vertical' ? 'flex-col' : 'flex-row'}`}
          >
            {(() => {
              const renderPage = (
                pageNumber: number,
                spreadPosition: 'single' | 'first' | 'middle' | 'last',
              ) => (
              <PageCanvas
                                pageNumber={pageNumber}
                previewSrc={pageNumber === coverPicturePage ? coverPicture : undefined}
                engine={engine}
                docReady={docReady}
                targetCssWidth={pageTargetW}
                maxCssHeight={pageMaxH}
                settledZoom={settledZoom}
                pagesShown={visibleCount}
                onViewMoved={onViewMoved}
                isPinching={isPinching}
                spreadPosition={spreadPosition}
                spreadOrientation={safeLayout.orientation}
                annotationsVisible={score.annotationsVisible}
                jumpMarkersVisible={score.jumpMarkersVisible ?? true}
                annotationMode={annotationMode}
                strokeColor={strokeColor}
                strokeWidth={strokeWidth}
                strokeOpacity={strokeOpacity}
                inkLayer={inkLayer}
                eraserMode={eraserMode}
                eraserRadius={eraserRadius}
                pencilOnly={pencilOnly}
                activeSticker={activeSticker}
                strokes={score.annotations.strokes.filter(
                  (s) => s.page === pageNumber,
                )}
                stickers={score.annotations.stickers.filter(
                  (s) => s.page === pageNumber,
                )}
                textLabels={(score.annotations.textLabels ?? []).filter(
                  (t) => t.page === pageNumber,
                )}
                jumpMarkers={score.jumpMarkers.filter(
                  (m) => m.sourcePage === pageNumber,
                )}
                isHighlighted={highlightedPage === pageNumber}
                onAddStroke={handleAddStroke}
                onReplacePageStrokes={handleReplacePageStrokes}
                onAddSticker={handleAddSticker}
                onRemoveSticker={handleRemoveSticker}
                onRequestPlaceText={(page, x, y) => {
                  setEditingTextLabel(null);
                  setPendingTextPos({ page, x, y });
                }}
                onEditTextLabel={(label) => {
                  setPendingTextPos(null);
                  setEditingTextLabel(label);
                }}
                onRemoveTextLabel={handleRemoveTextLabel}
                onMoveTextLabel={handleMoveTextLabel}
                onTriggerJump={handleTriggerJump}
                onRequestPlaceJump={(sourcePage, x, y) => {
                  setEditingJump(null);
                  setPendingJumpPos({ sourcePage, x, y });
                }}
                onEditJump={(marker) => {
                  setPendingJumpPos(null);
                  setEditingJump(marker);
                }}
                onMoveJump={handleMoveJump}
              />
              );
              if (halfActive && visibleCount === 1 && spread.slots[0]) {
                // Both pages are siblings keyed by page number, so the page shown in
                // the top half stays mounted (already drawn) when it becomes the
                // whole page on the next turn.
                const current = spread.slots[0].pageNumber;
                const split = splitNextPage !== null;
                return (
                  <div className="relative">
                    <div
                      key={current}
                      style={split ? { clipPath: 'inset(50% 0 0 0)' } : undefined}
                    >
                      {renderPage(current, 'single')}
                    </div>
                    {split && (
                      <div
                        key={splitNextPage}
                        className="absolute inset-0 flex items-center justify-center"
                        style={{ clipPath: 'inset(0 0 50% 0)' }}
                      >
                        {renderPage(splitNextPage, 'single')}
                      </div>
                    )}
                    {split && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 top-1/2 z-10 h-0.5 -translate-y-1/2 bg-[var(--accent)]/60"
                      />
                    )}
                  </div>
                );
              }
              return spread.slots.map((slot, slotIdx) => (
                <Fragment key={slotIdx}>
                  {renderPage(
                    slot.pageNumber,
                    visibleCount === 1
                      ? 'single'
                      : slotIdx === 0
                        ? 'first'
                        : slotIdx === visibleCount - 1
                          ? 'last'
                          : 'middle',
                  )}
                </Fragment>
              ));
            })()}
          </div>
          );
        })()}

        {/* Side Prev/Next buttons stay accessible even while placing Jump buttons, Text labels, or Annotating */}
        {!focusMode && (
          <>
            {spread.canPrev && <TurnArrow to="previous" room={besidePages} onTurn={goPrev} />}
            {spread.canNext && <TurnArrow to="next" room={besidePages} onTurn={goNext} />}
          </>
        )}

        {jumpBackStack.length > 0 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleJumpBack();
            }}
            className="absolute top-3 left-3 z-30 inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold shadow-lg ring-1 ring-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]"
          >
            <RotateCcw className="h-3.5 w-3.5 text-[var(--accent)]" />
            Jump Back
          </button>
        )}

        {handsFreeBadge && (
          <div className="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-full bg-emerald-600 px-3.5 py-1 text-xs font-semibold text-white shadow-lg">
            {handsFreeBadge}
          </div>
        )}

        {learning && (
          <LearnTurnsBar
            page={spread.canNext ? (visiblePageNumbers.at(-1) ?? null) : null}
            note={learnNote}
            deaf={micDeaf}
            reading={micReading}
            onDone={finishLearning}
          />
        )}

        {/* Touch-friendly status & long-press tooltip pill */}
        {hintPill && !handsFreeBadge && !learning && (
          <div className="pointer-events-none absolute top-3 left-1/2 z-40 max-w-[90vw] -translate-x-1/2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-1.5 text-center text-xs font-semibold text-[var(--text-primary)] shadow-xl">
            {hintPill}
          </div>
        )}

        {autoOpen && (
          <div
            role="group"
            aria-label="Auto-scroll"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            className="absolute top-3 left-3 z-30 flex items-center gap-0.5 overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-[var(--text-primary)] shadow-lg"
          >
            <button
              type="button"
              onClick={() => {
                if (!autoRunning && !spread.canNext) {
                  flashHint('Already on the last page');
                  return;
                }
                setAutoRunning((v) => !v);
              }}
              aria-label={autoRunning ? 'Pause auto-scroll' : 'Start auto-scroll'}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] active:scale-95 pointer-coarse:h-11 pointer-coarse:w-11"
            >
              {autoRunning ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => changeAutoPace(false)}
              disabled={autoSecs <= 3}
              aria-label="Faster"
              title="Faster"
              className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] disabled:opacity-35 pointer-coarse:h-11 pointer-coarse:w-11"
            >
              <Minus className="h-4 w-4" />
            </button>
            <span
              aria-live="polite"
              className="min-w-[4.75rem] text-center text-xs font-semibold tabular-nums"
              title="Time for each page"
            >
              {autoSecs} s / page
            </span>
            <button
              type="button"
              onClick={() => changeAutoPace(true)}
              disabled={autoSecs >= 600}
              aria-label="Slower"
              title="Slower"
              className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] disabled:opacity-35 pointer-coarse:h-11 pointer-coarse:w-11"
            >
              <Plus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setAutoRunning(false);
                setAutoOpen(false);
              }}
              aria-label="Close auto-scroll"
              className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] pointer-coarse:h-11 pointer-coarse:w-11"
            >
              <X className="h-4 w-4" />
            </button>
            {autoRunning && spread.canNext && (
              <AutoScrollProgress key={`${spread.cursor}-${splitAt}-${autoStepMs}`} ms={autoStepMs} />
            )}
          </div>
        )}

        {/* Visual Metronome Beat Flash Ring */}
        <BeatFlash beat={beatFlash} />

        {/* Floating 1-tap Reset Zoom pill whenever zoomed in — pinned top-right so bottom annotation trays never cover it */}
        {zoom > 1.01 && (
          <div
            className={`absolute right-3 z-30 flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs font-semibold shadow-lg ${
              focusMode
                ? 'bottom-4 right-4'
                : handsFreeBadge ||
                    hintPill ||
                    annotationMode === 'jump' ||
                    annotationMode === 'text'
                  ? 'top-12 sm:top-3'
                  : 'top-3'
            }`}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                stepZoom(-1);
              }}
              aria-label="Zoom out"
              className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                resetZoom();
              }}
              className="rounded-full px-2 py-1 tabular-nums hover:bg-[var(--bg-elevated)]"
              title="Reset to 100%"
            >
              {Math.round(zoom * 100)}% · Reset
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                stepZoom(1);
              }}
              aria-label="Zoom in"
              className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Same button, same corner, both ways, and never over a page: crisp & full-contrast
            normally, a slim tab where there is little room beside the pages; subtly dimmed (yet
            always visible) in Focus Mode, where the pages leave its corner free (clearEdge). What
            is seen of it takes less than a finger can hit. */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            toggleFocusMode();
          }}
          aria-label={focusMode ? 'Exit Focus Mode' : 'Enter Focus Mode'}
          title={focusMode ? 'Exit Focus Mode (F)' : 'Focus Mode: hide toolbars (F)'}
          style={focusMode ? undefined : { top: zoom > 1.01 ? '6rem' : '0.75rem' }}
          className={`group absolute z-30 flex items-center text-[var(--text-primary)] ${
            focusMode
              ? '-top-1 -right-1 h-11 w-11 justify-center rounded-full opacity-75 hover:opacity-100 active:scale-95'
              : cornerTab === null
                ? 'right-3 h-9 w-9 justify-center rounded-full active:scale-95 pointer-coarse:h-11 pointer-coarse:w-11'
                : 'right-0 h-11 w-11 justify-end'
          }`}
        >
          {focusMode ? (
            <span className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 shadow-sm">
              <Minimize2 className="h-4 w-4" />
            </span>
          ) : (
            <span
              style={cornerTab === null ? undefined : { width: cornerTab }}
              className={`flex h-full items-center justify-center overflow-hidden bg-[var(--bg-surface)] shadow-md ring-1 ring-[var(--border-subtle)] group-hover:bg-[var(--bg-elevated)] ${
                cornerTab === null ? 'w-full rounded-full' : 'rounded-l-lg'
              }`}
            >
              <Maximize2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            </span>
          )}
        </button>

        {/* The toolbar has a button for it otherwise. It stands in the strip the pages leave free:
            under the one above at their side, or next to it at the top. */}
        {focusMode && recordingsView === 'minimized' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setRecordingsView('open');
            }}
            aria-label="Show Recordings"
            title="Show the recording again, where you left off"
            className={`absolute z-30 flex h-11 w-11 items-center justify-center rounded-full text-[var(--text-primary)] opacity-75 hover:opacity-100 active:scale-95 ${
              clearEdge?.top ? '-top-1 right-10' : 'top-10 -right-1'
            }`}
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 shadow-sm">
              <Headphones className="h-4 w-4" aria-hidden />
            </span>
          </button>
        )}

        {!focusMode && annotationMode === 'jump' && (
          <div className="pointer-events-none absolute top-3 left-1/2 z-30 max-w-[92vw] -translate-x-1/2 rounded-full bg-[var(--accent)] px-3.5 py-1 text-center text-xs font-semibold text-[var(--accent-fg)] shadow-md">
            Tap anywhere on a page to place a Jump button · Tap to edit or drag to move
          </div>
        )}

        {!focusMode && annotationMode === 'text' && (
          <div className="pointer-events-none absolute top-3 left-1/2 z-30 max-w-[92vw] -translate-x-1/2 rounded-full bg-[var(--accent)] px-3.5 py-1 text-center text-xs font-semibold text-[var(--accent-fg)] shadow-md">
            Tap anywhere on a page to add a Text Label · Tap to edit or drag to move
          </div>
        )}
      </main>
      {recordingsView !== 'closed' && (
        <RecordingPanel
          score={score}
          recording={recording}
          onChoose={setChosenRecording}
          dock={place?.dock ?? 'side'}
          compact={!!place?.compact}
          onResize={
            canBeSmall
              ? () => {
                  const others = smallPlayer.filter((what) => what !== listenOrPlay);
                  const next = others.length === smallPlayer.length ? [...others, listenOrPlay] : others;
                  setSmallPlayer(next);
                  keepSetting(SMALL_PLAYER_KEY, next.join(' '));
                }
              : undefined
          }
          minimized={recordingsView === 'minimized'}
          micOn={micEnabled}
          onChange={(recordings) => onUpdateScore({ ...latestScoreRef.current, recordings })}
          onPlaying={handleRecordingPlays}
          onOpenDetails={() => setInfoOpen(true)}
          onMinimize={() => setRecordingsView('minimized')}
          onClose={() => setRecordingsView('closed')}
        />
      )}
      </div>

      {/* Quick Page Number Strip + Pinned Spatial Overview Launcher (visible while reading AND while placing Jump/Text!) */}
      {!focusMode &&
        (annotationMode === 'off' || annotationMode === 'jump' || annotationMode === 'text') &&
        activeSequence.length > 1 && (
        <div
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          className="safe-bottom-strip pointer-events-none fixed right-[var(--reader-side,0px)] left-0 z-20 flex justify-center px-3"
        >
          <div className="pointer-events-auto flex max-w-[min(92vw-var(--reader-side,0px),680px)] items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1 pr-2 pl-2 shadow-md">
            <button
              type="button"
              {...touchHintProps('All Pages Overview (G)')}
              onClick={() => setOverviewOpen(true)}
              title="All Pages Overview (G)"
              aria-label="All Pages Overview"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <Grid2x2 className="h-3.5 w-3.5" />
            </button>
            <div className="mx-1.5 h-3.5 w-px shrink-0 bg-[var(--border-subtle)]" />
            <div
              ref={pageStripRef}
              onWheel={(e) => {
                if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                  e.currentTarget.scrollLeft += e.deltaY;
                }
              }}
              className="folio-no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto"
            >
              {pageStripGroups.map((group) => {
                if (group.type === 'ellipsis') {
                  return (
                    <span
                      key={group.key}
                      className="px-1 text-[10px] font-semibold text-[var(--text-muted)] opacity-60 select-none"
                    >
                      …
                    </span>
                  );
                }
                if (group.type === 'active-pill') {
                  return (
                    <div
                      key={`pill-${group.pages[0].seqIdx}`}
                      className="inline-flex h-6 shrink-0 items-center rounded-full bg-[var(--accent)] px-0.5 text-[var(--accent-fg)] shadow-xs"
                    >
                      {group.pages.map((p, idx) => (
                        <React.Fragment key={`${p.seqIdx}-${p.pageNum}`}>
                          {idx > 0 && (
                            <span
                              aria-hidden="true"
                              className="h-3 w-px bg-[var(--accent-fg)]/25"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => jumpToSequenceIndex(p.seqIdx)}
                            aria-current="page"
                            className="flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums transition-opacity hover:opacity-80"
                          >
                            {p.pageNum}
                          </button>
                        </React.Fragment>
                      ))}
                    </div>
                  );
                }
                const { seqIdx, pageNum } = group;
                return (
                  <button
                    key={`${seqIdx}-${pageNum}`}
                    type="button"
                    onClick={() => jumpToSequenceIndex(seqIdx)}
                    className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  >
                    {pageNum}
                  </button>
                );
              })}
            </div>
            {activeSequence.length > 20 && (
              <>
                <div className="mx-1.5 h-3.5 w-px shrink-0 bg-[var(--border-subtle)]" />
                {pageJumpOpen ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const n = parseInt(pageJumpDraft, 10);
                      if (!Number.isNaN(n)) {
                        const targetIdx = activeSequence.indexOf(n);
                        if (targetIdx >= 0) jumpToSequenceIndex(targetIdx);
                        else jumpToSequenceIndex(Math.max(0, Math.min(activeSequence.length - 1, n - 1)));
                      }
                      setPageJumpOpen(false);
                      setPageJumpDraft('');
                    }}
                    className="flex shrink-0 items-center gap-1"
                  >
                    <input
                      type="number"
                      min={1}
                      max={score.pageCount}
                      value={pageJumpDraft}
                      onChange={(e) => setPageJumpDraft(e.target.value)}
                      onBlur={() => {
                        setPageJumpOpen(false);
                        setPageJumpDraft('');
                      }}
                      placeholder={`1-${score.pageCount}`}
                      autoFocus
                      className="w-16 rounded-full border border-[var(--accent)] bg-[var(--bg-canvas)] px-2 py-0.5 text-center text-[11px] font-semibold tabular-nums outline-none"
                    />
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setPageJumpDraft(String(spread.slots[0]?.pageNumber ?? 1));
                      setPageJumpOpen(true);
                    }}
                    title="Type a page number to jump directly"
                    className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  >
                    Go…
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {!focusMode && (
        <AnnotationDock
          mode={annotationMode}
          onModeChange={setAnnotationMode}
          color={strokeColor}
          onColorChange={setStrokeColor}
          width={strokeWidth}
          onWidthChange={setStrokeWidth}
          opacity={strokeOpacity}
          onOpacityChange={setStrokeOpacity}
          inkLayer={inkLayer}
          onInkLayerChange={chooseInkLayer}
          eraserMode={eraserMode}
          onEraserModeChange={setEraserMode}
          eraserRadius={eraserRadius}
          onEraserRadiusChange={setEraserRadius}
          pencilOnly={pencilOnly}
          onPencilOnlyChange={(next) => {
            setPencilOnly(next);
            flashHint(
              next
                ? 'Pencil Only ON · Finger tap flips, drag pans, pinch zooms'
                : 'Finger + Pencil ON · Pinch with 2 fingers to zoom',
              2800,
            );
          }}
          annotationsVisible={score.annotationsVisible}
          jumpMarkersVisible={score.jumpMarkersVisible ?? true}
          hasJumpMarkers={score.jumpMarkers.length > 0}
          onCycleVisibility={cycleVisibility}
          activeSticker={activeSticker}
          onSelectSticker={setActiveSticker}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          onUndo={handleUndo}
          onRedo={handleRedo}
        />
      )}

      <PageOverviewModal
        open={overviewOpen}
        scoreTitle={score.title}
        sequence={activeSequence}
        visibleSequenceIndices={visibleSequenceIndices}
        annotations={score.annotations}
        annotationsVisible={score.annotationsVisible}
        engine={engine}
        onJumpToIndex={jumpToSequenceIndex}
        onClose={() => setOverviewOpen(false)}
      />

      <LayoutModal
        open={layoutOpen}
        totalPages={score.pageCount}
        layout={safeLayout}
        annotations={score.annotations}
        annotationsVisible={score.annotationsVisible}
        engine={engine}
        onChange={handleLayoutChange}
        halfPage={halfPagePref}
        onHalfPageChange={handleHalfPageChange}
        onClose={() => setLayoutOpen(false)}
      />

      <MetronomePanel
        open={metronomeOpen}
        scoreTitle={score.title}
        config={startingMetronome(score)}
        practiceLog={score.practiceLog}
        sessionId={sessionId}
        onConfigChange={handleMetronomeConfigChange}
        onLogAttempt={handleLogAttempt}
        onDeleteAttempt={handleDeleteAttempt}
        onVisualBeatFlash={handleVisualBeatFlash}
        onRunningChange={setMetronomeRunning}
        onClose={() => setMetronomeOpen(false)}
      />

      {/* Each built the first time it opens, so opening a score builds only what shows. */}
      <OpenedOnce open={infoOpen}>
        <ScoreInfoModal
          open={infoOpen}
          score={score}
          playlists={playlists}
          availableTags={availableTags}
          onTagsChanged={onTagsChanged}
          onSave={onUpdateScore}
          onClose={() => setInfoOpen(false)}
        />
      </OpenedOnce>

      <OpenedOnce open={handsFreeOpen}>
      <HandsFreeModal
        open={handsFreeOpen}
        currentPage={spread.slots[0]?.pageNumber ?? 1}
        cameraEnabled={cameraEnabled}
        cameraMode={cameraMode}
        cameraStream={cameraStream}
        cameraSensitivity={cameraSensitivity}
        cameraMetrics={cameraMetrics}
        micEnabled={micEnabled}
        micMode={micMode}
        micSensitivity={micSensitivity}
        micReading={micReading}
        passageTemplates={passageTemplates}
        voiceTemplates={voiceTemplates}
        error={handsFreeError}
        onToggleCamera={toggleCamera}
        onCameraModeChange={handleCameraModeChange}
        onCameraSensitivityChange={(v) => {
          setCameraSensitivity(v);
          camCtrlRef.current?.updateOptions({ sensitivity: v });
        }}
        onToggleMic={toggleMic}
        onLearnTurns={() => void learnTurns()}
        onForgetLearned={handleForgetLearned}
        onMicModeChange={handleMicModeChange}
        onMicSensitivityChange={(v) => {
          setMicSensitivity(v);
          keepSetting(MIC_SENSITIVITY_KEY, String(v));
          micCtrlRef.current?.updateOptions({ sensitivity: v });
        }}
        onSavePassageTemplate={handleSavePassageTemplate}
        onDeletePassageTemplate={handleDeletePassageTemplate}
        onSaveVoiceTemplate={handleSaveVoiceTemplate}
        onDeleteVoiceTemplate={handleDeleteVoiceTemplate}
        onClose={() => setHandsFreeOpen(false)}
      />
      </OpenedOnce>

      <OpenedOnce open={editingJump !== null || pendingJumpPos !== null}>
      <JumpMarkerModal
        open={editingJump !== null || pendingJumpPos !== null}
        totalPages={score.pageCount}
        initial={editingJump}
        pendingPlacement={pendingJumpPos}
        onSave={handleSaveJump}
        onDelete={handleDeleteJump}
        onClose={() => {
          setEditingJump(null);
          setPendingJumpPos(null);
        }}
      />
      </OpenedOnce>

      <OpenedOnce open={editingTextLabel !== null || pendingTextPos !== null}>
      <TextLabelModal
        open={editingTextLabel !== null || pendingTextPos !== null}
        initial={editingTextLabel}
        pendingPlacement={pendingTextPos}
        onSave={handleSaveTextLabel}
        onDelete={handleRemoveTextLabel}
        onClose={() => {
          setEditingTextLabel(null);
          setPendingTextPos(null);
        }}
      />
      </OpenedOnce>

      {pdfBytes && (
        <OpenedOnce open={exportOpen}>
          <ExportDialog
            open={exportOpen}
            score={score}
            pdfBytes={pdfBytes}
            onClose={() => setExportOpen(false)}
          />
        </OpenedOnce>
      )}
    </div>
  );
};

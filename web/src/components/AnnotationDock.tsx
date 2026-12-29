import React, { useEffect, useState } from 'react';
import {
  Check,
  CornerUpRight,
  Droplet,
  Eraser,
  Eye,
  EyeOff,
  Highlighter,
  Pen,
  Pencil,
  Plus,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Tablet,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import {
  STICKER_PRESETS,
  type AnnotationMode,
  type InkLayer,
  type StickerPreset,
} from '../types/score';

export type EraserMode = 'stroke' | 'area';

interface AnnotationDockProps {
  mode: AnnotationMode;
  onModeChange: (mode: AnnotationMode) => void;
  color: string;
  onColorChange: (color: string) => void;
  width: number;
  onWidthChange: (width: number) => void;
  opacity: number;
  onOpacityChange: (opacity: number) => void;
  inkLayer: InkLayer;
  onInkLayerChange: (layer: InkLayer) => void;
  eraserMode: EraserMode;
  onEraserModeChange: (mode: EraserMode) => void;
  eraserRadius: number;
  onEraserRadiusChange: (radius: number) => void;
  pencilOnly: boolean;
  onPencilOnlyChange: (val: boolean) => void;
  annotationsVisible: boolean;
  jumpMarkersVisible: boolean;
  hasJumpMarkers: boolean;
  onCycleVisibility: () => void;
  activeSticker: StickerPreset;
  onSelectSticker: (preset: StickerPreset) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}

const DEFAULT_INK_COLORS = ['#1e293b', '#dc2626', '#2563eb', '#059669', '#7c3aed'];
const DEFAULT_HIGHLIGHTER_COLORS = ['#fde047', '#fb923c', '#f472b6', '#4ade80', '#38bdf8'];

type SizedToolKey = 'pen' | 'pencil' | 'highlighter' | 'eraser';
type ColorToolKey = 'pen' | 'pencil' | 'highlighter' | 'sticker';
type OpacityToolKey = 'pen' | 'pencil' | 'highlighter';

const DEFAULT_OPACITIES: Record<OpacityToolKey, number> = {
  pen: 1.0,
  pencil: 0.88,
  highlighter: 0.36,
};

const OPACITY_PRESETS = [0.25, 0.5, 0.75, 1.0];

const SIZE_RANGES: Record<
  SizedToolKey,
  { min: number; max: number; step: number; defaults: number[] }
> = {
  pen: { min: 0.0014, max: 0.012, step: 0.0004, defaults: [0.0024, 0.0042, 0.0072] },
  pencil: { min: 0.0018, max: 0.014, step: 0.0004, defaults: [0.003, 0.005, 0.0082] },
  highlighter: { min: 0.01, max: 0.055, step: 0.002, defaults: [0.016, 0.026, 0.038] },
  // From a speck to a thumb: a dot between two notes needs the one, a passage the other.
  eraser: { min: 0.0004, max: 0.06, step: 0.0001, defaults: [0.002, 0.008, 0.022, 0.042] },
};
/** The eraser's quick-tap sizes before there were small ones: replaced unless you changed them. */
const OLD_ERASER_SIZES = '[0.014,0.024,0.042]';

/**
 * Where a size lies on its slider, 0 to 1. The eraser's largest is 150 times its smallest, so
 * its slider goes up by the same share at each step, and small sizes are as easy to set as large.
 */
function sizeToSlider(size: number, tool: SizedToolKey): number {
  const { min, max } = SIZE_RANGES[tool];
  const s = Math.max(min, Math.min(max, size));
  return tool === 'eraser' ? Math.log(s / min) / Math.log(max / min) : (s - min) / (max - min);
}
function sliderToSize(at: number): number {
  const { min, max } = SIZE_RANGES.eraser;
  return Number((min * (max / min) ** at).toFixed(4));
}

/** Whether two sizes of a tool are the same to the eye. */
function sameSize(a: number, b: number, tool: SizedToolKey): boolean {
  const near = tool === 'eraser' ? Math.max(0.00005, 0.02 * Math.max(a, b)) : SIZE_RANGES[tool].step * 0.6;
  return Math.abs(a - b) < near;
}

const FAV_COLORS_KEY = 'folio-fav-colors-v1';
const FAV_SIZES_KEY = 'folio-fav-sizes-v1';
const LAST_TOOL_PREFS_KEY = 'folio-tool-prefs-v1';

interface SavedColors {
  ink: string[];
  highlighter: string[];
}

type SavedSizes = Record<SizedToolKey, number[]>;

interface LastToolPrefs {
  colors: Partial<Record<ColorToolKey, string>>;
  sizes: Partial<Record<SizedToolKey, number>>;
  opacities?: Partial<Record<OpacityToolKey, number>>;
}

function loadSavedColors(): SavedColors {
  try {
    const raw = localStorage.getItem(FAV_COLORS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedColors>;
      return {
        ink:
          Array.isArray(parsed.ink) && parsed.ink.length ? parsed.ink : [...DEFAULT_INK_COLORS],
        highlighter:
          Array.isArray(parsed.highlighter) && parsed.highlighter.length
            ? parsed.highlighter
            : [...DEFAULT_HIGHLIGHTER_COLORS],
      };
    }
  } catch {
    // Use defaults
  }
  return { ink: [...DEFAULT_INK_COLORS], highlighter: [...DEFAULT_HIGHLIGHTER_COLORS] };
}

function loadSavedSizes(): SavedSizes {
  const fallback: SavedSizes = {
    pen: [...SIZE_RANGES.pen.defaults],
    pencil: [...SIZE_RANGES.pencil.defaults],
    highlighter: [...SIZE_RANGES.highlighter.defaults],
    eraser: [...SIZE_RANGES.eraser.defaults],
  };
  try {
    const raw = localStorage.getItem(FAV_SIZES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedSizes>;
      return {
        pen: Array.isArray(parsed.pen) && parsed.pen.length ? parsed.pen : fallback.pen,
        pencil:
          Array.isArray(parsed.pencil) && parsed.pencil.length ? parsed.pencil : fallback.pencil,
        highlighter:
          Array.isArray(parsed.highlighter) && parsed.highlighter.length
            ? parsed.highlighter
            : fallback.highlighter,
        eraser:
          Array.isArray(parsed.eraser) && parsed.eraser.length && JSON.stringify(parsed.eraser) !== OLD_ERASER_SIZES
            ? parsed.eraser
            : fallback.eraser,
      };
    }
  } catch {
    // Use defaults
  }
  return fallback;
}

function loadLastToolPrefs(): LastToolPrefs {
  try {
    const raw = localStorage.getItem(LAST_TOOL_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LastToolPrefs>;
      return {
        colors: parsed.colors && typeof parsed.colors === 'object' ? parsed.colors : {},
        sizes: parsed.sizes && typeof parsed.sizes === 'object' ? parsed.sizes : {},
        opacities:
          parsed.opacities && typeof parsed.opacities === 'object' ? parsed.opacities : {},
      };
    }
  } catch {
    // Ignore storage errors
  }
  return { colors: {}, sizes: {}, opacities: {} };
}

export const AnnotationDock: React.FC<AnnotationDockProps> = ({
  mode,
  onModeChange,
  color,
  onColorChange,
  width,
  onWidthChange,
  opacity,
  onOpacityChange,
  inkLayer,
  onInkLayerChange,
  eraserMode,
  onEraserModeChange,
  eraserRadius,
  onEraserRadiusChange,
  pencilOnly,
  onPencilOnlyChange,
  annotationsVisible,
  jumpMarkersVisible,
  hasJumpMarkers,
  onCycleVisibility,
  activeSticker,
  onSelectSticker,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
}) => {
  const [favColors, setFavColors] = useState<SavedColors>(loadSavedColors);
  const [favSizes, setFavSizes] = useState<SavedSizes>(loadSavedSizes);
  const [lastToolPrefs, setLastToolPrefs] = useState<LastToolPrefs>(loadLastToolPrefs);
  const [editingSaved, setEditingSaved] = useState(false);
  const [opacityTrayOpen, setOpacityTrayOpen] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(FAV_COLORS_KEY, JSON.stringify(favColors));
    } catch {
      // Ignore storage errors
    }
  }, [favColors]);

  useEffect(() => {
    try {
      localStorage.setItem(FAV_SIZES_KEY, JSON.stringify(favSizes));
    } catch {
      // Ignore storage errors
    }
  }, [favSizes]);

  useEffect(() => {
    try {
      localStorage.setItem(LAST_TOOL_PREFS_KEY, JSON.stringify(lastToolPrefs));
    } catch {
      // Ignore storage errors
    }
  }, [lastToolPrefs]);

  // Automatically close Edit & Opacity popovers when switching tools
  useEffect(() => {
    setOpacityTrayOpen(false);
    if (
      mode !== 'pen' &&
      mode !== 'pencil' &&
      mode !== 'highlighter' &&
      mode !== 'eraser' &&
      mode !== 'sticker'
    ) {
      setEditingSaved(false);
    }
  }, [mode]);

  const colorBucket = mode === 'highlighter' ? 'highlighter' : 'ink';
  const palette = favColors[colorBucket];
  const isColorSaved = palette.some((c) => c.toLowerCase() === color.toLowerCase());

  const colorTool: ColorToolKey | null =
    mode === 'pen' || mode === 'pencil' || mode === 'highlighter' || mode === 'sticker'
      ? mode
      : null;

  const sizedTool: SizedToolKey | null =
    mode === 'pen' || mode === 'pencil' || mode === 'highlighter' || mode === 'eraser'
      ? mode
      : null;

  const opacityTool: OpacityToolKey | null =
    mode === 'pen' || mode === 'pencil' || mode === 'highlighter' ? mode : null;

  const activeSizeValue = sizedTool === 'eraser' ? eraserRadius : width;
  const activeRange = sizedTool ? SIZE_RANGES[sizedTool] : null;
  const toolFavSizes = sizedTool ? favSizes[sizedTool] : [];
  const isSizeSaved = !!sizedTool && toolFavSizes.some((s) => sameSize(s, activeSizeValue, sizedTool));

  const handleSetColor = (nextHex: string) => {
    onColorChange(nextHex);
    if (colorTool) {
      setLastToolPrefs((prev) => ({
        ...prev,
        colors: { ...prev.colors, [colorTool]: nextHex },
      }));
    }
  };

  const handleSetSize = (nextVal: number) => {
    if (sizedTool === 'eraser') onEraserRadiusChange(nextVal);
    else onWidthChange(nextVal);
    if (sizedTool) {
      setLastToolPrefs((prev) => ({
        ...prev,
        sizes: { ...prev.sizes, [sizedTool]: nextVal },
      }));
    }
  };

  const handleSetOpacity = (nextVal: number) => {
    const clamped = Math.max(0.1, Math.min(1, Math.round(nextVal * 100) / 100));
    onOpacityChange(clamped);
    if (opacityTool) {
      setLastToolPrefs((prev) => ({
        ...prev,
        opacities: { ...(prev.opacities ?? {}), [opacityTool]: clamped },
      }));
    }
  };

  const saveCurrentColor = () => {
    const normalized = color.toLowerCase();
    setFavColors((prev) => {
      const list = prev[colorBucket];
      if (list.some((c) => c.toLowerCase() === normalized)) return prev;
      return {
        ...prev,
        [colorBucket]: [...list.slice(-11), normalized],
      };
    });
  };

  const removeSavedColor = (hex: string) => {
    const normalized = hex.toLowerCase();
    setFavColors((prev) => {
      const list = prev[colorBucket];
      if (list.length <= 1) return prev;
      return {
        ...prev,
        [colorBucket]: list.filter((c) => c.toLowerCase() !== normalized),
      };
    });
  };

  const saveCurrentSize = () => {
    if (!sizedTool || !activeRange) return;
    const val = Number(activeSizeValue.toFixed(4));
    setFavSizes((prev) => {
      const list = prev[sizedTool];
      if (list.some((s) => sameSize(s, val, sizedTool))) return prev;
      return {
        ...prev,
        [sizedTool]: [...list.slice(-5), val].sort((a, b) => a - b),
      };
    });
  };

  const removeSavedSize = (val: number) => {
    if (!sizedTool || !activeRange) return;
    setFavSizes((prev) => {
      const list = prev[sizedTool];
      if (list.length <= 1) return prev;
      return {
        ...prev,
        [sizedTool]: list.filter((s) => !sameSize(s, val, sizedTool)),
      };
    });
  };

  const resetCurrentToolSaved = () => {
    if (colorTool) {
      setFavColors((prev) => ({
        ...prev,
        [colorBucket]:
          colorBucket === 'highlighter'
            ? [...DEFAULT_HIGHLIGHTER_COLORS]
            : [...DEFAULT_INK_COLORS],
      }));
    }
    if (sizedTool) {
      setFavSizes((prev) => ({
        ...prev,
        [sizedTool]: [...SIZE_RANGES[sizedTool].defaults],
      }));
    }
  };

  const selectTool = (next: AnnotationMode) => {
    if (mode === next) {
      onModeChange('off');
      return;
    }
    onModeChange(next);
    if (next === 'highlighter') {
      const rememberedColor = lastToolPrefs.colors.highlighter;
      const fallbackColor = favColors.highlighter[0] ?? '#fde047';
      onColorChange(rememberedColor ?? fallbackColor);
      onWidthChange(
        lastToolPrefs.sizes.highlighter ??
          favSizes.highlighter[Math.min(1, favSizes.highlighter.length - 1)] ??
          0.026,
      );
      onOpacityChange(lastToolPrefs.opacities?.highlighter ?? DEFAULT_OPACITIES.highlighter);
    } else if (next === 'pen') {
      const rememberedColor = lastToolPrefs.colors.pen;
      const fallbackColor = favColors.ink[1] ?? favColors.ink[0] ?? '#dc2626';
      onColorChange(rememberedColor ?? fallbackColor);
      onWidthChange(
        lastToolPrefs.sizes.pen ??
          favSizes.pen[Math.min(1, favSizes.pen.length - 1)] ??
          0.0042,
      );
      onOpacityChange(lastToolPrefs.opacities?.pen ?? DEFAULT_OPACITIES.pen);
    } else if (next === 'pencil') {
      const rememberedColor = lastToolPrefs.colors.pencil;
      const fallbackColor = favColors.ink[0] ?? '#1e293b';
      onColorChange(rememberedColor ?? fallbackColor);
      onWidthChange(
        lastToolPrefs.sizes.pencil ??
          favSizes.pencil[Math.min(1, favSizes.pencil.length - 1)] ??
          0.005,
      );
      onOpacityChange(lastToolPrefs.opacities?.pencil ?? DEFAULT_OPACITIES.pencil);
    } else if (next === 'sticker') {
      const rememberedColor = lastToolPrefs.colors.sticker;
      const fallbackColor = favColors.ink[1] ?? favColors.ink[0] ?? '#dc2626';
      onColorChange(rememberedColor ?? fallbackColor);
    } else if (next === 'eraser' && lastToolPrefs.sizes.eraser) {
      onEraserRadiusChange(lastToolPrefs.sizes.eraser);
    }
  };

  const showColorBar = colorTool !== null;
  const showSizeBar = sizedTool !== null;

  const dotPreviewPx = (val: number, tool: SizedToolKey) => {
    const frac = sizeToSlider(val, tool);
    // Shared SVG <circle cx="14" cy="14"> stays concentric at any subpixel radius and distinguishes nearby sizes
    return Number((5 + frac * 13).toFixed(2));
  };

  const formatSizeLabel = (val: number) =>
    `Size ${(val * 1000).toFixed(1).replace(/\.0$/, '')}`;

  // Visibility button state (2-state when no jump markers, 3-state cycle when jump markers exist)
  const hideButtonActive = !annotationsVisible || (hasJumpMarkers && !jumpMarkersVisible);
  const hideShortLabel = !hasJumpMarkers
    ? annotationsVisible
      ? 'Hide'
      : 'Hidden'
    : annotationsVisible && jumpMarkersVisible
      ? 'Hide'
      : !annotationsVisible && jumpMarkersVisible
        ? 'Jumps Only'
        : 'All Hidden';
  const hideTooltip = !hasJumpMarkers
    ? annotationsVisible
      ? 'Hide Annotations (H)'
      : 'Show Annotations (H)'
    : annotationsVisible && jumpMarkersVisible
      ? 'Tap to hide annotations (keeps Jump buttons) · Tap twice for clean score (H)'
      : !annotationsVisible && jumpMarkersVisible
        ? 'Annotations hidden · Tap again to also hide Jump buttons (H)'
        : 'Everything hidden · Tap to show Annotations & Jump buttons (H)';

  return (
    <div className="safe-bottom-dock pointer-events-none fixed right-[var(--reader-side,0px)] left-0 z-30 flex flex-col items-center gap-2 px-3">
      {/* Contextual Sticker Tray */}
      {mode === 'sticker' && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="pointer-events-auto flex max-w-[min(94vw-var(--reader-side,0px),620px)] items-center gap-1 overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 shadow-xl"
        >
          {STICKER_PRESETS.map((preset) => {
            const active = preset.symbol === activeSticker.symbol;
            return (
              <button
                key={preset.symbol}
                type="button"
                onClick={() => onSelectSticker(preset)}
                title={preset.label}
                className={`flex h-9 min-w-9 shrink-0 items-center justify-center rounded-xl px-2 font-serif text-sm font-bold italic transition-colors ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'hover:bg-[var(--bg-elevated)]'
                }`}
              >
                {preset.symbol}
              </button>
            );
          })}
        </div>
      )}

      {/* Contextual Compact Opacity Mini-Tray (only opens when user taps the Opacity pill!) */}
      {opacityTool && opacityTrayOpen && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="pointer-events-auto flex max-w-[min(94vw-var(--reader-side,0px),460px)] flex-wrap items-center justify-center gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 shadow-xl"
        >
          <div
            className="flex h-6 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-black/15 bg-[#fcfbf7]"
            style={{
              backgroundImage:
                'repeating-linear-gradient(to bottom, transparent 0, transparent 5px, rgba(0,0,0,0.16) 5px, rgba(0,0,0,0.16) 6px)',
            }}
            title={`Preview at ${Math.round(opacity * 100)}% opacity`}
          >
            <span
              className="h-2.5 w-7 rounded-full"
              style={{ backgroundColor: color, opacity }}
            />
          </div>

          <div className="flex items-center gap-1">
            {OPACITY_PRESETS.map((p) => {
              const active = Math.abs(opacity - p) < 0.03;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => handleSetOpacity(p)}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums transition-colors ${
                    active
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                  }`}
                >
                  {Math.round(p * 100)}%
                </button>
              );
            })}
          </div>

          <input
            type="range"
            aria-label={`${opacityTool} opacity`}
            min={0.1}
            max={1}
            step={0.05}
            value={opacity}
            onChange={(e) => handleSetOpacity(Number(e.target.value))}
            className="w-24 accent-[var(--accent)]"
          />

          <span className="w-9 text-right text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
            {Math.round(opacity * 100)}%
          </span>
        </div>
      )}

      {/* Contextual Color, Size, & Eraser Options Strip */}
      {(showColorBar || showSizeBar) && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="pointer-events-auto flex max-w-[min(96vw-var(--reader-side,0px),780px)] flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 shadow-lg"
        >
          {/* Pen / Pencil Layer Switch: Behind Notes (default) vs Over Notes */}
          {(mode === 'pen' || mode === 'pencil') && (
            <>
              <div
                className="flex items-center gap-0.5 rounded-full bg-[var(--bg-elevated)] p-0.5"
                title="Choose whether pen & pencil ink blends behind printed notes or writes opaquely over the score"
              >
                <button
                  type="button"
                  onClick={() => onInkLayerChange('behind')}
                  aria-pressed={inkLayer === 'behind'}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    inkLayer === 'behind'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Behind Notes
                </button>
                <button
                  type="button"
                  onClick={() => onInkLayerChange('over')}
                  aria-pressed={inkLayer === 'over'}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    inkLayer === 'over'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Over Notes
                </button>
              </div>
              <div className="h-4 w-px bg-[var(--border-subtle)]" />
            </>
          )}

          {/* Eraser Mode Switch: Whole Stroke vs Partial Area */}
          {mode === 'eraser' && (
            <>
              <div className="flex items-center gap-0.5 rounded-full bg-[var(--bg-elevated)] p-0.5">
                <button
                  type="button"
                  onClick={() => onEraserModeChange('stroke')}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    eraserMode === 'stroke'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Whole Stroke
                </button>
                <button
                  type="button"
                  onClick={() => onEraserModeChange('area')}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    eraserMode === 'area'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Erase Area
                </button>
              </div>
              <div className="h-4 w-px bg-[var(--border-subtle)]" />
            </>
          )}

          {/* Colors: Saved Swatches + Custom Color Picker + Contextual "+ Save" */}
          {showColorBar && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                Color
              </span>
              {palette.map((hex) => {
                const selected = color.toLowerCase() === hex.toLowerCase();
                return (
                  <div key={hex} className="relative">
                    <button
                      type="button"
                      aria-label={
                        editingSaved ? `Remove color ${hex}` : `Color ${hex}`
                      }
                      title={
                        editingSaved
                          ? palette.length > 1
                            ? `Tap to remove color ${hex}`
                            : 'Keep at least 1 color'
                          : `Color ${hex}`
                      }
                      onClick={() =>
                        editingSaved ? removeSavedColor(hex) : handleSetColor(hex)
                      }
                      style={{ backgroundColor: hex }}
                      className={`h-5 w-5 rounded-full border border-black/15 transition-transform ${
                        selected && !editingSaved
                          ? 'scale-115 ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-surface)]'
                          : 'hover:scale-110'
                      } ${editingSaved && palette.length > 1 ? 'opacity-90' : ''}`}
                    />
                    {editingSaved && palette.length > 1 && (
                      <span className="pointer-events-none absolute -top-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-red-500 text-white shadow-xs">
                        <X className="h-2.5 w-2.5" />
                      </span>
                    )}
                  </div>
                );
              })}

              {/* Custom color picker */}
              <label
                title="Pick custom color"
                className={`relative flex h-6 w-6 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-black/15 bg-[conic-gradient(#ef4444,#f59e0b,#22c55e,#3b82f6,#a855f7,#ef4444)] ${
                  !isColorSaved
                    ? 'scale-110 ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-surface)]'
                    : ''
                }`}
              >
                <input
                  type="color"
                  aria-label="Pick custom color"
                  value={color}
                  onChange={(e) => handleSetColor(e.target.value)}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </label>

              {/* Fixed-width Save button so picking colors NEVER shifts the toolbar width */}
              <button
                type="button"
                disabled={isColorSaved || editingSaved}
                onClick={saveCurrentColor}
                title={
                  isColorSaved
                    ? 'Color is already in your swatches'
                    : 'Save this custom color to your swatches'
                }
                className={`inline-flex w-[68px] shrink-0 items-center justify-center gap-1 rounded-full py-0.5 text-[11px] font-semibold transition-colors ${
                  !isColorSaved && !editingSaved
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs hover:opacity-90'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-muted)] opacity-45'
                }`}
              >
                {!isColorSaved && !editingSaved ? (
                  <>
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full border border-white/60"
                      style={{ backgroundColor: color }}
                    />
                    <Plus className="h-3 w-3 shrink-0" />
                    <span>Save</span>
                  </>
                ) : (
                  <>
                    <Check className="h-3 w-3 shrink-0" />
                    <span>Saved</span>
                  </>
                )}
              </button>
            </div>
          )}

          {showColorBar && showSizeBar && (
            <div className="h-4 w-px bg-[var(--border-subtle)]" />
          )}

          {/* Sizes: Quick-Tap Presets + Smooth Slider + Contextual "+ Save" */}
          {showSizeBar && sizedTool && activeRange && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                Size
              </span>
              <div className="flex items-center gap-1">
                {toolFavSizes.map((sz) => {
                  const active = sameSize(activeSizeValue, sz, sizedTool);
                  const px = dotPreviewPx(sz, sizedTool);
                  return (
                    <div key={sz} className="relative">
                      <button
                        type="button"
                        title={
                          editingSaved
                            ? toolFavSizes.length > 1
                              ? 'Tap to remove this size preset'
                              : 'Keep at least 1 size'
                            : formatSizeLabel(sz)
                        }
                        aria-label={editingSaved ? 'Remove size preset' : 'Select size preset'}
                        onClick={() =>
                          editingSaved ? removeSavedSize(sz) : handleSetSize(sz)
                        }
                        className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                          active && !editingSaved
                            ? ''
                            : 'hover:bg-[var(--bg-elevated)]'
                        }`}
                      >
                        <svg
                          width="28"
                          height="28"
                          viewBox="0 0 28 28"
                          className="block h-7 w-7 shrink-0"
                          aria-hidden="true"
                        >
                          {active && !editingSaved && (
                            <circle
                              cx="14"
                              cy="14"
                              r="13"
                              fill="var(--bg-elevated)"
                              stroke="var(--accent)"
                              strokeWidth="1.25"
                            />
                          )}
                          {sizedTool === 'eraser' ? (
                            <circle
                              cx="14"
                              cy="14"
                              r={Math.max(2, px / 2 - 1)}
                              fill="none"
                              stroke="var(--text-primary)"
                              strokeWidth="2"
                            />
                          ) : (
                            <circle cx="14" cy="14" r={px / 2} fill={color} />
                          )}
                        </svg>
                      </button>
                      {editingSaved && toolFavSizes.length > 1 && (
                        <span className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-red-500 text-white shadow-xs">
                          <X className="h-2.5 w-2.5" />
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              <input
                type="range"
                aria-label={`${sizedTool} size`}
                aria-valuetext={formatSizeLabel(activeSizeValue)}
                min={sizedTool === 'eraser' ? 0 : activeRange.min}
                max={sizedTool === 'eraser' ? 1 : activeRange.max}
                step={sizedTool === 'eraser' ? 0.01 : activeRange.step}
                value={sizedTool === 'eraser' ? sizeToSlider(activeSizeValue, 'eraser') : activeSizeValue}
                onChange={(e) => {
                  const at = Number(e.target.value);
                  handleSetSize(sizedTool === 'eraser' ? sliderToSize(at) : at);
                }}
                className="w-20 sm:w-24"
              />

              {/* Fixed-width Save button so dragging the size slider NEVER shifts the toolbar! */}
              <button
                type="button"
                disabled={isSizeSaved || editingSaved}
                onClick={saveCurrentSize}
                title={
                  isSizeSaved
                    ? 'Thickness is already saved as a quick-tap dot'
                    : 'Save this thickness as a quick-tap size dot'
                }
                className={`inline-flex w-16 shrink-0 items-center justify-center gap-1 rounded-full py-0.5 text-[11px] font-semibold transition-colors ${
                  !isSizeSaved && !editingSaved
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs hover:opacity-90'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-muted)] opacity-45'
                }`}
              >
                {!isSizeSaved && !editingSaved ? (
                  <>
                    <Plus className="h-3 w-3 shrink-0" />
                    <span>Save</span>
                  </>
                ) : (
                  <>
                    <Check className="h-3 w-3 shrink-0" />
                    <span>Saved</span>
                  </>
                )}
              </button>
            </div>
          )}

          {/* Compact Opacity Pill (Pen, Pencil, Mark — pops open clean mini-tray on tap) */}
          {opacityTool && (
            <>
              <div className="h-4 w-px bg-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => setOpacityTrayOpen((v) => !v)}
                aria-expanded={opacityTrayOpen}
                title="Adjust stroke opacity"
                className={`inline-flex w-[62px] shrink-0 items-center justify-center gap-1 rounded-full py-1 text-[11px] font-semibold tabular-nums transition-colors ${
                  opacityTrayOpen
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                }`}
              >
                <Droplet className="h-3 w-3 shrink-0" />
                <span>{Math.round(opacity * 100)}%</span>
              </button>
            </>
          )}

          {/* Explicit Edit / Reset / Done control for removing unwanted swatches or sizes */}
          <div className="h-4 w-px bg-[var(--border-subtle)]" />
          <div className="flex items-center gap-1">
            {editingSaved ? (
              <>
                <button
                  type="button"
                  onClick={resetCurrentToolSaved}
                  title="Restore default colors and sizes"
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset
                </button>
                <button
                  type="button"
                  onClick={() => setEditingSaved(false)}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-fg)]"
                >
                  <Check className="h-3 w-3" />
                  Done
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setEditingSaved(true)}
                title="Remove or reset saved colors and sizes"
                className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              >
                <SlidersHorizontal className="h-3 w-3" />
                Edit
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Tactile Tool Capsule with crisp micro-labels for iPad / touch clarity */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="pointer-events-auto flex max-w-[calc(96vw-var(--reader-side,0px))] items-center gap-0.5 overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 shadow-[0_14px_40px_rgba(0,0,0,0.28)]"
      >
        <ToolButton
          active={mode === 'pen'}
          label="Pen"
          shortLabel="Pen"
          onClick={() => selectTool('pen')}
          icon={<Pen className="h-4 w-4" />}
        />
        <ToolButton
          active={mode === 'pencil'}
          label="Pencil"
          shortLabel="Pencil"
          onClick={() => selectTool('pencil')}
          icon={<Pencil className="h-4 w-4" />}
        />
        <ToolButton
          active={mode === 'highlighter'}
          label="Highlighter"
          shortLabel="Mark"
          onClick={() => selectTool('highlighter')}
          icon={<Highlighter className="h-4 w-4" />}
        />
        <ToolButton
          active={mode === 'eraser'}
          label="Eraser"
          shortLabel="Erase"
          onClick={() => selectTool('eraser')}
          icon={<Eraser className="h-4 w-4" />}
        />
        <ToolButton
          active={mode === 'sticker'}
          label="Music Stickers"
          shortLabel="Stamps"
          onClick={() => selectTool('sticker')}
          icon={<Sparkles className="h-4 w-4" />}
        />
        <ToolButton
          active={mode === 'text'}
          label="Text Labels"
          shortLabel="Text"
          onClick={() => selectTool('text')}
          icon={<Type className="h-4 w-4" />}
        />
        <ToolButton
          active={mode === 'jump'}
          label="Place Jump Button (D.S. / Coda)"
          shortLabel="Jump"
          onClick={() => selectTool('jump')}
          icon={<CornerUpRight className="h-4 w-4" />}
        />

        <div className="mx-1 h-7 w-px shrink-0 bg-[var(--border-subtle)]" />

        <ToolButton
          active={pencilOnly}
          label={
            pencilOnly
              ? 'Apple Pencil Only (Palm Rejection On)'
              : 'Draw with Finger & Pencil (Tap for Pencil Only)'
          }
          shortLabel={pencilOnly ? 'Pencil Only' : 'Finger+Pen'}
          onClick={() => onPencilOnlyChange(!pencilOnly)}
          icon={<Tablet className="h-4 w-4" />}
        />
        <ToolButton
          active={hideButtonActive}
          label={hideTooltip}
          shortLabel={hideShortLabel}
          onClick={onCycleVisibility}
          icon={
            hideButtonActive ? (
              <EyeOff className="h-4 w-4" />
            ) : (
              <Eye className="h-4 w-4" />
            )
          }
        />

        <div className="mx-1 h-7 w-px shrink-0 bg-[var(--border-subtle)]" />

        <button
          type="button"
          disabled={!canUndo}
          onClick={onUndo}
          title="Undo"
          aria-label="Undo"
          className="flex h-11 min-w-10 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)] disabled:opacity-30"
        >
          <Undo2 className="h-4 w-4" />
          <span className="text-[9px] leading-none font-medium opacity-75">Undo</span>
        </button>
        <button
          type="button"
          disabled={!canRedo}
          onClick={onRedo}
          title="Redo"
          aria-label="Redo"
          className="flex h-11 min-w-10 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)] disabled:opacity-30"
        >
          <Redo2 className="h-4 w-4" />
          <span className="text-[9px] leading-none font-medium opacity-75">Redo</span>
        </button>

        {mode !== 'off' && (
          <button
            type="button"
            onClick={() => onModeChange('off')}
            title="Done Annotating"
            aria-label="Done Annotating"
            className="ml-0.5 flex h-11 min-w-10 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl bg-[var(--bg-elevated)] px-2 text-[var(--text-primary)] transition-colors hover:opacity-80"
          >
            <X className="h-4 w-4" />
            <span className="text-[9px] leading-none font-semibold">Done</span>
          </button>
        )}
      </div>
    </div>
  );
};

interface ToolButtonProps {
  active: boolean;
  label: string;
  shortLabel: string;
  onClick: () => void;
  icon: React.ReactNode;
}

const ToolButton: React.FC<ToolButtonProps> = ({
  active,
  label,
  shortLabel,
  onClick,
  icon,
}) => (
  <button
    type="button"
    onClick={onClick}
    title={label}
    aria-label={label}
    aria-pressed={active}
    className={`flex h-11 min-w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-2 transition-colors ${
      active
        ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm'
        : 'text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
    }`}
  >
    {icon}
    <span className="whitespace-nowrap text-[9px] leading-none font-medium opacity-85">
      {shortLabel}
    </span>
  </button>
);

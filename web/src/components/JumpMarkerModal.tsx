import React, { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { WindowHeader } from './WindowHeader';
import { safeUuid } from '../utils/uuid';
import { hexToRgba } from './TextLabelModal';
import type {
  JumpButtonShape,
  JumpButtonSize,
  JumpMarker,
} from '../types/score';

interface JumpMarkerModalProps {
  open: boolean;
  totalPages: number;
  initial: JumpMarker | null;
  pendingPlacement: { sourcePage: number; x: number; y: number } | null;
  onSave: (marker: JumpMarker) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

const PRESETS = ['D.S. al Coda', 'To Coda ⌖', 'D.C. al Fine', 'Repeat ↺', 'Segno 𝄋'];
const COLORS = [
  '#d97706',
  '#2563eb',
  '#dc2626',
  '#059669',
  '#7c3aed',
  '#db2777',
  '#0891b2',
  '#1e293b',
];
const TEXT_COLORS = ['#ffffff', '#1e293b', '#fef08a', '#dc2626'];
const OUTLINE_COLORS = ['#ffffff', '#1e293b', '#dc2626', '#2563eb', '#d97706', '#059669'];

const SIZE_PRESETS: Array<{ id: JumpButtonSize; label: string; scale: number }> = [
  { id: 'sm', label: 'S', scale: 0.75 },
  { id: 'md', label: 'M', scale: 1.0 },
  { id: 'lg', label: 'L', scale: 1.3 },
  { id: 'xl', label: 'XL', scale: 1.6 },
];

const SHAPES: Array<{ id: JumpButtonShape; label: string }> = [
  { id: 'pill', label: 'Pill' },
  { id: 'rounded', label: 'Rounded' },
  { id: 'square', label: 'Square' },
  { id: 'circle', label: 'Circle' },
  { id: 'tag', label: 'Tag' },
];

const JUMP_STYLE_KEY = 'folio-jump-style-v1';

interface SavedJumpStyle {
  color: string;
  textColor: string;
  opacity: number;
  sizeScale: number;
  shape: JumpButtonShape;
  showTargetPage: boolean;
  borderColor: string | null;
  borderWidth: number;
}

const DEFAULT_JUMP_STYLE: SavedJumpStyle = {
  color: COLORS[0],
  textColor: '#ffffff',
  opacity: 0.96,
  sizeScale: 1.0,
  shape: 'pill',
  showTargetPage: true,
  borderColor: '#ffffff',
  borderWidth: 2,
};

export function resolveJumpSizeScale(marker: {
  sizeScale?: number;
  size?: JumpButtonSize;
}): number {
  if (typeof marker.sizeScale === 'number' && Number.isFinite(marker.sizeScale)) {
    return Math.max(0.5, Math.min(2.0, marker.sizeScale));
  }
  switch (marker.size) {
    case 'sm':
      return 0.75;
    case 'lg':
      return 1.3;
    case 'xl':
      return 1.6;
    default:
      return 1.0;
  }
}

function nearestSizePreset(scale: number): JumpButtonSize {
  if (scale <= 0.87) return 'sm';
  if (scale <= 1.15) return 'md';
  if (scale <= 1.45) return 'lg';
  return 'xl';
}

function loadJumpStyle(): SavedJumpStyle {
  try {
    const raw = localStorage.getItem(JUMP_STYLE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedJumpStyle> & { size?: JumpButtonSize };
      return {
        color: typeof parsed.color === 'string' ? parsed.color : DEFAULT_JUMP_STYLE.color,
        textColor:
          typeof parsed.textColor === 'string' ? parsed.textColor : DEFAULT_JUMP_STYLE.textColor,
        opacity:
          typeof parsed.opacity === 'number'
            ? Math.max(0.15, Math.min(1, parsed.opacity))
            : DEFAULT_JUMP_STYLE.opacity,
        sizeScale: resolveJumpSizeScale({
          sizeScale: parsed.sizeScale,
          size: parsed.size,
        }),
        shape:
          parsed.shape === 'pill' ||
          parsed.shape === 'rounded' ||
          parsed.shape === 'square' ||
          parsed.shape === 'circle' ||
          parsed.shape === 'tag'
            ? parsed.shape
            : DEFAULT_JUMP_STYLE.shape,
        showTargetPage:
          typeof parsed.showTargetPage === 'boolean'
            ? parsed.showTargetPage
            : DEFAULT_JUMP_STYLE.showTargetPage,
        borderColor:
          parsed.borderColor === null || typeof parsed.borderColor === 'string'
            ? parsed.borderColor
            : DEFAULT_JUMP_STYLE.borderColor,
        borderWidth:
          typeof parsed.borderWidth === 'number'
            ? Math.max(0, Math.min(6, parsed.borderWidth))
            : DEFAULT_JUMP_STYLE.borderWidth,
      };
    }
  } catch {
    // Use defaults
  }
  return { ...DEFAULT_JUMP_STYLE };
}

export interface JumpButtonRenderStyle {
  containerClass: string;
  containerStyle: React.CSSProperties;
  badgeStyle: React.CSSProperties;
}

export function getJumpButtonVisuals(opts: {
  color: string;
  textColor?: string;
  opacity?: number;
  sizeScale?: number;
  size?: JumpButtonSize;
  shape?: JumpButtonShape;
  borderColor?: string | null;
  borderWidth?: number;
}): JumpButtonRenderStyle {
  const scale = resolveJumpSizeScale(opts);
  const shape = opts.shape ?? 'pill';
  const opacity =
    typeof opts.opacity === 'number' ? Math.max(0.15, Math.min(1, opts.opacity)) : 0.96;
  const textColor = opts.textColor ?? '#ffffff';
  const borderColor = opts.borderColor === undefined ? '#ffffff' : opts.borderColor;
  const borderWidth =
    typeof opts.borderWidth === 'number' ? Math.max(0, Math.min(6, opts.borderWidth)) : 2;

  const borderRadius =
    shape === 'square'
      ? `${Math.max(2, Math.round(3 * scale))}px`
      : shape === 'rounded'
        ? `${Math.round(12 * scale)}px`
        : shape === 'tag'
          ? `${Math.round(6 * scale)}px 9999px 9999px ${Math.round(6 * scale)}px`
          : '9999px';

  const isCircle = shape === 'circle';
  const circleDiameter = Math.round(62 * scale);

  const containerStyle: React.CSSProperties = {
    backgroundColor: hexToRgba(opts.color, opacity),
    color: textColor,
    borderRadius,
    border:
      borderColor && borderWidth > 0 ? `${borderWidth}px solid ${borderColor}` : 'none',
    fontSize: `${Math.max(8, Math.round((isCircle ? 11 : 12.5) * scale * 10) / 10)}px`,
    gap: `${Math.max(2, Math.round((isCircle ? 2 : 7) * scale))}px`,
    lineHeight: 1.15,
    ...(isCircle
      ? {
          width: `${circleDiameter}px`,
          height: `${circleDiameter}px`,
          padding: `${Math.round(4 * scale)}px`,
        }
      : {
          minHeight: `${Math.round(34 * scale)}px`,
          padding: `${Math.round(6 * scale)}px ${Math.round(13 * scale)}px`,
        }),
  };

  const badgeStyle: React.CSSProperties = {
    fontSize: `${Math.max(7.5, Math.round((isCircle ? 9.5 : 10.5) * scale * 10) / 10)}px`,
    padding: `${Math.max(1, Math.round(1.5 * scale))}px ${Math.max(4, Math.round(7 * scale))}px`,
  };

  const containerClass = isCircle ? 'flex-col justify-center text-center' : 'flex-row';

  return { containerClass, containerStyle, badgeStyle };
}

export const JumpMarkerModal: React.FC<JumpMarkerModalProps> = ({
  open,
  totalPages,
  initial,
  pendingPlacement,
  onSave,
  onDelete,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [label, setLabel] = useState('D.S. al Coda');
  const [targetPage, setTargetPage] = useState(1);
  const [color, setColor] = useState(DEFAULT_JUMP_STYLE.color);
  const [textColor, setTextColor] = useState(DEFAULT_JUMP_STYLE.textColor);
  const [opacity, setOpacity] = useState(DEFAULT_JUMP_STYLE.opacity);
  const [sizeScale, setSizeScale] = useState(DEFAULT_JUMP_STYLE.sizeScale);
  const [shape, setShape] = useState<JumpButtonShape>(DEFAULT_JUMP_STYLE.shape);
  const [showTargetPage, setShowTargetPage] = useState(DEFAULT_JUMP_STYLE.showTargetPage);
  const [borderColor, setBorderColor] = useState<string | null>(DEFAULT_JUMP_STYLE.borderColor);
  const [borderWidth, setBorderWidth] = useState(DEFAULT_JUMP_STYLE.borderWidth);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (initial) {
        setLabel(initial.label);
        setTargetPage(initial.targetPage);
        setColor(initial.color);
        setTextColor(initial.textColor ?? '#ffffff');
        setOpacity(initial.opacity ?? 0.96);
        setSizeScale(resolveJumpSizeScale(initial));
        setShape(initial.shape ?? 'pill');
        setShowTargetPage(initial.showTargetPage ?? true);
        setBorderColor(initial.borderColor === undefined ? '#ffffff' : initial.borderColor);
        setBorderWidth(initial.borderWidth ?? 2);
      } else {
        const saved = loadJumpStyle();
        setLabel('D.S. al Coda');
        setTargetPage(
          pendingPlacement && pendingPlacement.sourcePage > 1
            ? 1
            : Math.min(totalPages, 2),
        );
        setColor(saved.color);
        setTextColor(saved.textColor);
        setOpacity(saved.opacity);
        setSizeScale(saved.sizeScale);
        setShape(saved.shape);
        setShowTargetPage(saved.showTargetPage);
        setBorderColor(saved.borderColor);
        setBorderWidth(saved.borderWidth);
      }
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, initial, pendingPlacement, totalPages]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const sourcePage = initial?.sourcePage ?? pendingPlacement?.sourcePage ?? 1;
    const x = initial?.x ?? pendingPlacement?.x ?? 0.8;
    const y = initial?.y ?? pendingPlacement?.y ?? 0.85;

    const cleanBorderWidth = borderColor ? borderWidth : 0;
    const styleToSave: SavedJumpStyle = {
      color,
      textColor,
      opacity,
      sizeScale,
      shape,
      showTargetPage,
      borderColor,
      borderWidth: cleanBorderWidth,
    };

    try {
      localStorage.setItem(JUMP_STYLE_KEY, JSON.stringify(styleToSave));
    } catch {
      // Ignore storage errors
    }

    onSave({
      id: initial?.id ?? safeUuid(),
      sourcePage,
      x,
      y,
      label: label.trim() || 'Jump',
      targetPage: Math.max(1, Math.min(totalPages, targetPage)),
      targetSequenceIndex: null,
      color,
      textColor,
      opacity,
      size: nearestSizePreset(sizeScale),
      sizeScale,
      shape,
      showTargetPage,
      borderColor,
      borderWidth: cleanBorderWidth,
    });
    onClose();
  };

  const preview = getJumpButtonVisuals({
    color,
    textColor,
    opacity,
    sizeScale,
    shape,
    borderColor,
    borderWidth,
  });

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="jump-dialog-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,540px)]"
    >
      <form
        onSubmit={handleSubmit}
        className="flex min-h-0 flex-col"
      >
        <WindowHeader
          id="jump-dialog-title"
          title={initial ? 'Edit Jump Button' : 'Place Jump Button'}
          onClose={onClose}
        />

        <div className="folio-window-body flex flex-col gap-4 px-5 pt-4 pb-5 sm:px-6 sm:pb-6">
          {/* Live WYSIWYG Preview over faint sheet-music staff lines */}
          <div
            className="flex min-h-[96px] items-center justify-center overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[#fcfbf7] p-4"
            style={{
              backgroundImage:
                'repeating-linear-gradient(to bottom, transparent 0, transparent 9px, rgba(0,0,0,0.09) 9px, rgba(0,0,0,0.09) 10px)',
            }}
          >
            <div
              style={preview.containerStyle}
              className={`inline-flex items-center whitespace-nowrap font-bold shadow-[0_6px_18px_rgba(0,0,0,0.22)] ${preview.containerClass}`}
            >
              <span className={shape === 'circle' ? 'max-w-full truncate' : ''}>
                {label.trim() || 'Jump'}
              </span>
              {showTargetPage && (
                <span
                  style={preview.badgeStyle}
                  className="rounded-full bg-black/25 leading-none"
                >
                  p. {Math.max(1, Math.min(totalPages, targetPage || 1))}
                </span>
              )}
            </div>
          </div>

          {/* Quick label presets */}
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setLabel(p)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  label === p
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-80'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          {/* Label + Target Page + Show/Hide Target Page Toggle */}
          <div className="flex flex-col gap-2.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_110px]">
              <label className="flex flex-col gap-1.5 text-xs font-medium text-[var(--text-muted)]">
                Label
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  autoFocus
                  maxLength={24}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-[var(--text-muted)]">
                Target Page
                <input
                  type="number"
                  min={1}
                  max={totalPages}
                  value={targetPage}
                  onChange={(e) => setTargetPage(Number(e.target.value))}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </label>
            </div>

            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs">
              <span className="font-medium text-[var(--text-primary)]">
                Show target page number on button (p. {Math.max(1, Math.min(totalPages, targetPage || 1))})
              </span>
              <input
                type="checkbox"
                checked={showTargetPage}
                onChange={(e) => setShowTargetPage(e.target.checked)}
                className="h-4 w-4 accent-[var(--accent)]"
              />
            </label>
          </div>

          {/* Fine-Grained Size Slider + Quick Size Presets */}
          <div className="flex flex-col gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-muted)]">
                Size ({Math.round(sizeScale * 100)}%)
              </span>
              <div className="flex items-center gap-1">
                {SIZE_PRESETS.map((s) => {
                  const active = Math.abs(sizeScale - s.scale) < 0.03;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSizeScale(s.scale)}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                        active
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                      }`}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <input
              type="range"
              aria-label="Jump button size"
              min={0.5}
              max={2.0}
              step={0.05}
              value={sizeScale}
              onChange={(e) => setSizeScale(Number(e.target.value))}
              className="w-full accent-[var(--accent)]"
            />

            {/* Shape */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
              <span className="text-xs font-medium text-[var(--text-muted)]">Shape</span>
              <div className="flex flex-wrap gap-1">
                {SHAPES.map((sh) => (
                  <button
                    key={sh.id}
                    type="button"
                    onClick={() => setShape(sh.id)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      shape === sh.id
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                    }`}
                  >
                    {sh.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Button Fill Color, Opacity, Text Color & Outline Controls */}
          <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* Button Fill Color */}
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[var(--text-muted)]">Button Color</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColor(c)}
                      aria-label={`Button color ${c}`}
                      style={{ backgroundColor: c }}
                      className={`h-6 w-6 rounded-full border border-black/15 transition-transform ${
                        color.toLowerCase() === c.toLowerCase()
                          ? 'scale-115 ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-canvas)]'
                          : 'hover:scale-110'
                      }`}
                    />
                  ))}
                  <label
                    title="Custom button color"
                    className="relative flex h-6 w-6 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-black/15"
                    style={{
                      background:
                        'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ec4899, #ef4444)',
                    }}
                  >
                    <input
                      type="color"
                      value={color}
                      onChange={(e) => setColor(e.target.value)}
                      aria-label="Custom jump button color"
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    />
                  </label>
                </div>
              </div>

              {/* Button Opacity */}
              <label className="flex flex-col justify-center gap-1 text-xs font-medium text-[var(--text-muted)]">
                <span>Button Opacity ({Math.round(opacity * 100)}%)</span>
                <input
                  type="range"
                  aria-label="Button opacity"
                  min={0.15}
                  max={1}
                  step={0.05}
                  value={opacity}
                  onChange={(e) => setOpacity(Number(e.target.value))}
                  className="accent-[var(--accent)]"
                />
              </label>
            </div>

            {/* Text Color */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
              <span className="text-xs font-medium text-[var(--text-muted)]">Text Color</span>
              <div className="flex items-center gap-1.5">
                {TEXT_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setTextColor(c)}
                    aria-label={`Text color ${c}`}
                    style={{ backgroundColor: c }}
                    className={`h-5 w-5 rounded-full border border-black/20 transition-transform ${
                      textColor.toLowerCase() === c.toLowerCase()
                        ? 'scale-115 ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-canvas)]'
                        : 'hover:scale-110'
                    }`}
                  />
                ))}
                <label
                  title="Custom text color"
                  className="relative h-5 w-5 cursor-pointer overflow-hidden rounded-full border border-black/20"
                  style={{
                    background:
                      'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ec4899, #ef4444)',
                  }}
                >
                  <input
                    type="color"
                    value={textColor}
                    onChange={(e) => setTextColor(e.target.value)}
                    aria-label="Custom text color"
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>
              </div>
            </div>

            {/* Outline Color + Smooth Outline Thickness */}
            <div className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text-muted)]">Outline Color</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setBorderColor(null)}
                    className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      borderColor === null
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                    }`}
                  >
                    None
                  </button>
                  {OUTLINE_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
                        setBorderColor(c);
                        if (borderWidth === 0) setBorderWidth(2);
                      }}
                      aria-label={`Outline color ${c}`}
                      style={{ backgroundColor: c }}
                      className={`h-5 w-5 rounded-full border border-black/20 transition-transform ${
                        borderColor?.toLowerCase() === c.toLowerCase()
                          ? 'scale-115 ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-canvas)]'
                          : 'hover:scale-110'
                      }`}
                    />
                  ))}
                  <label
                    title="Custom outline color"
                    className="relative h-5 w-5 cursor-pointer overflow-hidden rounded-full border border-black/20"
                    style={{
                      background:
                        'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ec4899, #ef4444)',
                    }}
                  >
                    <input
                      type="color"
                      value={borderColor ?? '#ffffff'}
                      onChange={(e) => {
                        setBorderColor(e.target.value);
                        if (borderWidth === 0) setBorderWidth(2);
                      }}
                      aria-label="Custom outline color"
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    />
                  </label>
                </div>
              </div>

              {borderColor && (
                <label className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
                  <span>Outline Thickness</span>
                  <input
                    type="range"
                    aria-label="Outline thickness"
                    min={0.5}
                    max={6}
                    step={0.5}
                    value={borderWidth}
                    onChange={(e) => setBorderWidth(Number(e.target.value))}
                    className="flex-1 accent-[var(--accent)]"
                  />
                  <span className="w-10 text-right font-semibold tabular-nums text-[var(--text-primary)]">
                    {borderWidth.toFixed(1).replace(/\.0$/, '')}px
                  </span>
                </label>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between pt-1">
            {initial ? (
              <button
                type="button"
                onClick={() => {
                  onDelete(initial.id);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-red-500 hover:bg-red-500/10"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl px-4 py-2 text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90"
              >
                Save Jump
              </button>
            </div>
          </div>
        </div>
      </form>
    </dialog>
  );
};

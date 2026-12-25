import React, { useEffect, useRef, useState } from 'react';
import { Bold, Italic, Trash2, Type } from 'lucide-react';
import { WindowHeader } from './WindowHeader';
import { safeUuid } from '../utils/uuid';
import {
  getTextLabelFontCss,
  TEXT_FONT_OPTIONS,
  type TextLabelBgShape,
  type TextLabelFontFamily,
  type TextLabelItem,
} from '../types/score';

interface TextLabelModalProps {
  open: boolean;
  initial: TextLabelItem | null;
  pendingPlacement: { page: number; x: number; y: number } | null;
  onSave: (label: TextLabelItem) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

const TEXT_PRESETS = ['rit.', 'a tempo', 'Watch!', 'Ped.', 'Solo', 'Breath', 'cresc.'];

const FONT_COLORS = [
  '#1e293b',
  '#dc2626',
  '#2563eb',
  '#059669',
  '#7c3aed',
  '#d97706',
  '#ffffff',
];

const BG_COLORS = [
  '#fef08a',
  '#ffffff',
  '#fed7aa',
  '#fecdd3',
  '#bfdbfe',
  '#bbf7d0',
  '#1e293b',
];

const OUTLINE_COLORS = ['#ffffff', '#1e293b', '#dc2626', '#2563eb', '#d97706', '#059669'];

const SHAPES: Array<{ id: TextLabelBgShape; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'rounded', label: 'Rounded' },
  { id: 'pill', label: 'Pill' },
  { id: 'square', label: 'Square' },
];

const STYLE_STORAGE_KEY = 'folio-text-label-style-v1';

type SavedTextStyle = Omit<TextLabelItem, 'id' | 'page' | 'x' | 'y' | 'text'> & {
  fontFamily: TextLabelFontFamily;
};

const VALID_FONTS = new Set<TextLabelFontFamily>(TEXT_FONT_OPTIONS.map((f) => f.id));

const DEFAULT_STYLE: SavedTextStyle = {
  fontFamily: 'sans',
  fontSize: 18,
  fontWeight: 'bold',
  fontStyle: 'normal',
  textColor: '#dc2626',
  textOutlineColor: '#ffffff',
  bgColor: '#fef08a',
  bgOpacity: 0.9,
  bgShape: 'rounded',
  borderColor: '#d97706',
  borderWidth: 1.5,
};

function loadSavedStyle(): SavedTextStyle {
  try {
    const raw = localStorage.getItem(STYLE_STORAGE_KEY);
    if (!raw) return DEFAULT_STYLE;
    const parsed = JSON.parse(raw) as Partial<SavedTextStyle>;
    return {
      fontFamily:
        parsed.fontFamily && VALID_FONTS.has(parsed.fontFamily)
          ? parsed.fontFamily
          : DEFAULT_STYLE.fontFamily,
      fontSize:
        typeof parsed.fontSize === 'number'
          ? Math.max(10, Math.min(48, parsed.fontSize))
          : DEFAULT_STYLE.fontSize,
      fontWeight: parsed.fontWeight === 'normal' ? 'normal' : 'bold',
      fontStyle: parsed.fontStyle === 'italic' ? 'italic' : 'normal',
      textColor: typeof parsed.textColor === 'string' ? parsed.textColor : DEFAULT_STYLE.textColor,
      textOutlineColor:
        parsed.textOutlineColor === null || typeof parsed.textOutlineColor === 'string'
          ? parsed.textOutlineColor
          : DEFAULT_STYLE.textOutlineColor,
      bgColor:
        parsed.bgColor === null || typeof parsed.bgColor === 'string'
          ? parsed.bgColor
          : DEFAULT_STYLE.bgColor,
      bgOpacity:
        typeof parsed.bgOpacity === 'number'
          ? Math.max(0.15, Math.min(1, parsed.bgOpacity))
          : DEFAULT_STYLE.bgOpacity,
      bgShape:
        parsed.bgShape === 'none' ||
        parsed.bgShape === 'rounded' ||
        parsed.bgShape === 'pill' ||
        parsed.bgShape === 'square'
          ? parsed.bgShape
          : DEFAULT_STYLE.bgShape,
      borderColor:
        parsed.borderColor === null || typeof parsed.borderColor === 'string'
          ? parsed.borderColor
          : DEFAULT_STYLE.borderColor,
      borderWidth:
        typeof parsed.borderWidth === 'number'
          ? Math.max(0, Math.min(8, parsed.borderWidth))
          : DEFAULT_STYLE.borderWidth,
    };
  } catch {
    return DEFAULT_STYLE;
  }
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function buildTextOutlineShadow(outlineColor: string | null): string | undefined {
  if (!outlineColor) return undefined;
  return [
    `-1px -1px 0 ${outlineColor}`,
    `1px -1px 0 ${outlineColor}`,
    `-1px 1px 0 ${outlineColor}`,
    `1px 1px 0 ${outlineColor}`,
    `0 -1px 0 ${outlineColor}`,
    `0 1px 0 ${outlineColor}`,
    `-1px 0 0 ${outlineColor}`,
    `1px 0 0 ${outlineColor}`,
  ].join(', ');
}

export const TextLabelModal: React.FC<TextLabelModalProps> = ({
  open,
  initial,
  pendingPlacement,
  onSave,
  onDelete,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [text, setText] = useState('');
  const [fontFamily, setFontFamily] = useState<TextLabelFontFamily>(DEFAULT_STYLE.fontFamily);
  const [fontSize, setFontSize] = useState(DEFAULT_STYLE.fontSize);
  const [fontWeight, setFontWeight] = useState<'normal' | 'bold'>(DEFAULT_STYLE.fontWeight);
  const [fontStyle, setFontStyle] = useState<'normal' | 'italic'>(DEFAULT_STYLE.fontStyle);
  const [textColor, setTextColor] = useState(DEFAULT_STYLE.textColor);
  const [textOutlineColor, setTextOutlineColor] = useState<string | null>(
    DEFAULT_STYLE.textOutlineColor,
  );
  const [bgShape, setBgShape] = useState<TextLabelBgShape>(DEFAULT_STYLE.bgShape);
  const [bgColor, setBgColor] = useState<string | null>(DEFAULT_STYLE.bgColor);
  const [bgOpacity, setBgOpacity] = useState(DEFAULT_STYLE.bgOpacity);
  const [borderColor, setBorderColor] = useState<string | null>(DEFAULT_STYLE.borderColor);
  const [borderWidth, setBorderWidth] = useState(DEFAULT_STYLE.borderWidth);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (initial) {
        setText(initial.text);
        setFontFamily(initial.fontFamily ?? 'sans');
        setFontSize(initial.fontSize);
        setFontWeight(initial.fontWeight);
        setFontStyle(initial.fontStyle);
        setTextColor(initial.textColor);
        setTextOutlineColor(initial.textOutlineColor);
        setBgShape(initial.bgShape);
        setBgColor(initial.bgColor);
        setBgOpacity(initial.bgOpacity);
        setBorderColor(initial.borderColor);
        setBorderWidth(initial.borderWidth);
      } else {
        const s = loadSavedStyle();
        setText('');
        setFontFamily(s.fontFamily);
        setFontSize(s.fontSize);
        setFontWeight(s.fontWeight);
        setFontStyle(s.fontStyle);
        setTextColor(s.textColor);
        setTextOutlineColor(s.textOutlineColor);
        setBgShape(s.bgShape);
        setBgColor(s.bgColor);
        setBgOpacity(s.bgOpacity);
        setBorderColor(s.borderColor);
        setBorderWidth(s.borderWidth);
      }
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, initial]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanText = text.trim();
    if (!cleanText) return;
    const page = initial?.page ?? pendingPlacement?.page ?? 1;
    const x = initial?.x ?? pendingPlacement?.x ?? 0.5;
    const y = initial?.y ?? pendingPlacement?.y ?? 0.5;

    const styleToSave: SavedTextStyle = {
      fontFamily,
      fontSize,
      fontWeight,
      fontStyle,
      textColor,
      textOutlineColor,
      bgColor: bgShape === 'none' ? null : bgColor ?? '#fef08a',
      bgOpacity,
      bgShape,
      borderColor: bgShape === 'none' ? null : borderColor,
      borderWidth: bgShape === 'none' || !borderColor ? 0 : borderWidth,
    };

    try {
      localStorage.setItem(STYLE_STORAGE_KEY, JSON.stringify(styleToSave));
    } catch {
      // Ignore storage errors
    }

    onSave({
      id: initial?.id ?? safeUuid(),
      page,
      x,
      y,
      text: cleanText,
      ...styleToSave,
    });
    onClose();
  };

  const previewRadius =
    bgShape === 'pill'
      ? '9999px'
      : bgShape === 'rounded'
        ? '10px'
        : bgShape === 'square'
          ? '2px'
          : '0px';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="text-label-dialog-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,540px)]"
    >
      <form
        onSubmit={handleSubmit}
        className="flex min-h-0 flex-col"
      >
        <WindowHeader
          id="text-label-dialog-title"
          title={initial ? 'Edit Text Label' : 'Add Text Label'}
          icon={<Type className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />}
          onClose={onClose}
        />

        <div className="folio-window-body flex flex-col gap-4 px-5 pt-4 pb-5 sm:px-6 sm:pb-6">
          {/* Live WYSIWYG Preview on faint sheet-paper staff background */}
          <div
            className="relative flex min-h-[84px] items-center justify-center overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[#fcfbf7] p-4"
            style={{
              backgroundImage:
                'repeating-linear-gradient(to bottom, transparent 0, transparent 9px, rgba(0,0,0,0.08) 9px, rgba(0,0,0,0.08) 10px)',
            }}
          >
            <span
              style={{
                fontFamily: getTextLabelFontCss(fontFamily),
                fontSize: `${fontSize}px`,
                fontWeight,
                fontStyle,
                color: textColor,
                textShadow: buildTextOutlineShadow(textOutlineColor),
                backgroundColor:
                  bgShape !== 'none' && bgColor ? hexToRgba(bgColor, bgOpacity) : 'transparent',
                borderRadius: previewRadius,
                border:
                  bgShape !== 'none' && borderColor && borderWidth > 0
                    ? `${borderWidth}px solid ${borderColor}`
                    : 'none',
                padding: bgShape === 'none' ? '2px 4px' : bgShape === 'pill' ? '4px 14px' : '4px 10px',
                whiteSpace: 'pre-wrap',
                lineHeight: 1.2,
                textAlign: 'center',
              }}
            >
              {text.trim() || 'Sample Note'}
            </span>
          </div>

          {/* Quick presets */}
          <div className="flex flex-wrap gap-1.5">
            {TEXT_PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setText(p)}
                className="rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
              >
                {p}
              </button>
            ))}
          </div>

          {/* Text Input */}
          <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
            Label Text
            <textarea
              rows={2}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="e.g. Watch conductor, softer here, 3-2-1 fingering…"
              autoFocus
              maxLength={140}
              className="resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
          </label>

          {/* Font Picker */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-[var(--text-muted)]">Font</span>
            <div className="grid grid-cols-3 gap-1.5">
              {TEXT_FONT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFontFamily(opt.id)}
                  style={{ fontFamily: opt.css }}
                  aria-pressed={fontFamily === opt.id}
                  className={`truncate rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    fontFamily === opt.id
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Size + Bold/Italic */}
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex flex-1 items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
              <span>Size</span>
              <input
                type="range"
                min={10}
                max={48}
                step={1}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="flex-1 accent-[var(--accent)]"
              />
              <span className="w-8 text-right font-semibold tabular-nums text-[var(--text-primary)]">
                {fontSize}
              </span>
            </label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setFontWeight((w) => (w === 'bold' ? 'normal' : 'bold'))}
                aria-pressed={fontWeight === 'bold'}
                title="Bold"
                className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                  fontWeight === 'bold'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                }`}
              >
                <Bold className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setFontStyle((s) => (s === 'italic' ? 'normal' : 'italic'))}
                aria-pressed={fontStyle === 'italic'}
                title="Italic"
                className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                  fontStyle === 'italic'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                }`}
              >
                <Italic className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Font Color & Text Outline */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--text-muted)]">Font Color</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {FONT_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setTextColor(c)}
                    aria-label={`Font color ${c}`}
                    style={{ backgroundColor: c }}
                    className={`h-6 w-6 rounded-full border border-black/15 transition-transform ${
                      textColor.toLowerCase() === c.toLowerCase()
                        ? 'scale-115 ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-surface)]'
                        : 'hover:scale-110'
                    }`}
                  />
                ))}
                <label
                  title="Custom font color"
                  className="relative h-6 w-6 cursor-pointer overflow-hidden rounded-full border border-black/15"
                  style={{
                    background:
                      'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ec4899, #ef4444)',
                  }}
                >
                  <input
                    type="color"
                    aria-label="Custom font color"
                    value={textColor}
                    onChange={(e) => setTextColor(e.target.value)}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--text-muted)]">Text Outline</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setTextOutlineColor(null)}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    textOutlineColor === null
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                  }`}
                >
                  Off
                </button>
                {OUTLINE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setTextOutlineColor(c)}
                    aria-label={`Text outline ${c}`}
                    style={{ backgroundColor: c }}
                    className={`h-6 w-6 rounded-full border border-black/15 transition-transform ${
                      textOutlineColor?.toLowerCase() === c.toLowerCase()
                        ? 'scale-115 ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-surface)]'
                        : 'hover:scale-110'
                    }`}
                  />
                ))}
                <label
                  title="Custom text outline color"
                  className="relative h-6 w-6 cursor-pointer overflow-hidden rounded-full border border-black/15"
                  style={{
                    background:
                      'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ec4899, #ef4444)',
                  }}
                >
                  <input
                    type="color"
                    aria-label="Custom text outline color"
                    value={textOutlineColor ?? '#ffffff'}
                    onChange={(e) => setTextOutlineColor(e.target.value)}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Background Shape, Fill Color, Opacity, and Shape Outline */}
          <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-muted)]">
                Background Shape
              </span>
              <div className="flex gap-1">
                {SHAPES.map((sh) => (
                  <button
                    key={sh.id}
                    type="button"
                    onClick={() => {
                      setBgShape(sh.id);
                      if (sh.id !== 'none' && !bgColor) setBgColor('#fef08a');
                    }}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      bgShape === sh.id
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                    }`}
                  >
                    {sh.label}
                  </button>
                ))}
              </div>
            </div>

            {bgShape !== 'none' && (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-[var(--text-muted)]">
                      Background Color
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {BG_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setBgColor(c)}
                          aria-label={`Background color ${c}`}
                          style={{ backgroundColor: c }}
                          className={`h-6 w-6 rounded-full border border-black/15 transition-transform ${
                            bgColor?.toLowerCase() === c.toLowerCase()
                              ? 'scale-115 ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-canvas)]'
                              : 'hover:scale-110'
                          }`}
                        />
                      ))}
                      <label
                        title="Custom background color"
                        className="relative h-6 w-6 cursor-pointer overflow-hidden rounded-full border border-black/15"
                        style={{
                          background:
                            'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ec4899, #ef4444)',
                        }}
                      >
                        <input
                          type="color"
                          aria-label="Custom background color"
                          value={bgColor ?? '#fef08a'}
                          onChange={(e) => setBgColor(e.target.value)}
                          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                        />
                      </label>
                    </div>
                  </div>

                  <label className="flex flex-col justify-center gap-1 text-xs font-medium text-[var(--text-muted)]">
                    <span>Fill Opacity ({Math.round(bgOpacity * 100)}%)</span>
                    <input
                      type="range"
                      min={0.15}
                      max={1}
                      step={0.05}
                      value={bgOpacity}
                      onChange={(e) => setBgOpacity(Number(e.target.value))}
                      className="accent-[var(--accent)]"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-medium text-[var(--text-muted)]">
                      Shape Outline
                    </span>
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
                          if (borderWidth === 0) setBorderWidth(1.5);
                        }}
                        aria-label={`Shape outline ${c}`}
                        style={{ backgroundColor: c }}
                        className={`h-5 w-5 rounded-full border border-black/15 transition-transform ${
                          borderColor?.toLowerCase() === c.toLowerCase()
                            ? 'scale-115 ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-canvas)]'
                            : 'hover:scale-110'
                        }`}
                      />
                    ))}
                    <label
                      title="Custom shape outline color"
                      className="relative h-5 w-5 cursor-pointer overflow-hidden rounded-full border border-black/15"
                      style={{
                        background:
                          'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ec4899, #ef4444)',
                      }}
                    >
                      <input
                        type="color"
                        aria-label="Custom shape outline color"
                        value={borderColor ?? '#1e293b'}
                        onChange={(e) => {
                          setBorderColor(e.target.value);
                          if (borderWidth === 0) setBorderWidth(1.5);
                        }}
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      />
                    </label>
                  </div>

                  {borderColor && (
                    <label className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
                      <span>Thickness</span>
                      <input
                        type="range"
                        aria-label="Shape outline thickness"
                        min={0.5}
                        max={6}
                        step={0.5}
                        value={borderWidth}
                        onChange={(e) => setBorderWidth(Number(e.target.value))}
                        className="w-24 accent-[var(--accent)]"
                      />
                      <span className="w-10 text-right font-semibold tabular-nums text-[var(--text-primary)]">
                        {borderWidth.toFixed(1).replace(/\.0$/, '')}px
                      </span>
                    </label>
                  )}
                </div>
              </>
            )}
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
                disabled={!text.trim()}
                className="rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
              >
                {initial ? 'Save Label' : 'Place Label'}
              </button>
            </div>
          </div>
        </div>
      </form>
    </dialog>
  );
};

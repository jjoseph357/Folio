import React, { startTransition, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BatteryCharging, BookOpen, Check, ChevronDown, Clock, Monitor, Moon, Palette, Pipette, Star, Sun, X } from 'lucide-react';
import { SCENE_CATEGORIES, type SceneCategory, type SceneId } from '../themes/scenicThemes';
import { THEMES, tryMarkColors, type ThemeDefinition, type ThemeId } from '../themes/themes';
import { MARK_LABEL, MARK_VAR, type ScoreMark } from '../services/scoreMarks';
import type { AppSettings } from '../types/score';

interface ThemePickerModalProps {
  open: boolean;
  activeTheme: ThemeId;
  onSelectTheme: (theme: ThemeId) => void;
  settings: AppSettings;
  onUpdateSettings: (settings: AppSettings) => void;
  onClose: () => void;
}

type Tone = 'all' | 'light' | 'dark';
type Kind = 'all' | 'classic' | SceneCategory;

interface Section {
  id: string;
  title: string;
  note?: string;
  icon?: React.ReactNode;
  themes: ThemeDefinition[];
}

const CLASSIC = THEMES.filter((t) => !t.category);
const SECTIONS: Section[] = [
  {
    id: 'black',
    title: 'True Black',
    note: 'Best for battery life',
    icon: <BatteryCharging className="h-3.5 w-3.5 text-emerald-500" aria-hidden />,
    themes: CLASSIC.filter((t) => t.trueBlack),
  },
  {
    id: 'dark',
    title: 'Dark',
    icon: <Moon className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden />,
    themes: CLASSIC.filter((t) => t.group === 'dark' && !t.trueBlack),
  },
  {
    id: 'light',
    title: 'Light',
    icon: <Sun className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden />,
    themes: CLASSIC.filter((t) => t.group === 'light'),
  },
  ...SCENE_CATEGORIES.map((c) => ({
    id: c.id,
    title: c.label,
    themes: THEMES.filter((t) => t.category === c.id),
  })),
];
const KINDS: { id: Kind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'classic', label: 'Plain Colors' },
  ...SCENE_CATEGORIES,
];

/** A theme's drawing for its swatch, made once the swatch is near the screen. */
interface ScenePreview {
  image: string;
  horizon: number;
}

/**
 * The drawings for the swatches on screen. All of them at once would hold the page up, so each
 * is made as its swatch comes near, one per frame, and none while the list is scrolling.
 */
function useScenePreviews(scrollRef: React.RefObject<HTMLElement | null>, open: boolean, listKey: string) {
  const [previews, setPreviews] = useState<ReadonlyMap<string, ScenePreview>>(new Map());
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!open || !scroller) return;
    const waiting = new Set<string>();
    let frame = 0;
    let settle = 0;
    let stopped = false;
    const next = async () => {
      const { sceneImage, sceneHorizon } = await import('../themes/scenes');
      if (stopped) return;
      const id = waiting.values().next().value as SceneId | undefined;
      if (id === undefined) {
        frame = 0;
        return;
      }
      waiting.delete(id);
      const preview = { image: sceneImage(id), horizon: sceneHorizon(id) };
      setPreviews((prev) => (prev.has(id) ? prev : new Map(prev).set(id, preview)));
      step();
    };
    const step = () => {
      if (settle) {
        frame = 0;
        return;
      }
      frame = requestAnimationFrame(() => {
        // Offline before the drawings were ever loaded: the swatches keep their colors.
        next().catch(() => (frame = 0));
      });
    };
    const onScroll = () => {
      clearTimeout(settle);
      settle = window.setTimeout(() => {
        settle = 0;
        if (waiting.size > 0 && !frame) step();
      }, 100);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.sceneSwatch!;
          if (e.isIntersecting) waiting.add(id);
          else waiting.delete(id);
        }
        if (waiting.size > 0 && !frame) step();
      },
      { root: scroller, rootMargin: '160px 0px' },
    );
    scroller.querySelectorAll('[data-scene-swatch]').forEach((el) => io.observe(el));
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      scroller.removeEventListener('scroll', onScroll);
      io.disconnect();
    };
  }, [scrollRef, open, listKey]);
  return previews;
}

const ThemeSwatchCard = React.memo(function ThemeSwatchCard({
  def,
  selected,
  preview,
  onSelect,
}: {
  def: ThemeDefinition;
  selected: boolean;
  preview?: ScenePreview;
  onSelect: (id: ThemeId) => void;
}) {
  const { palette } = def;
  // The three marks a library card can have, so a theme shows them before it is chosen.
  const marks = [palette.lastOpened, palette.favorite, palette.recent];
  return (
    <button
      type="button"
      onClick={() => onSelect(def.id)}
      aria-pressed={selected}
      data-scene-swatch={def.category ? def.id : undefined}
      className={`flex flex-col overflow-hidden rounded-2xl border text-left active:scale-[0.98] ${
        selected
          ? 'border-[var(--accent)] shadow-md ring-2 ring-[var(--accent)]'
          : 'border-[var(--border-subtle)] hover:border-[var(--accent)]'
      }`}
      style={{ backgroundColor: palette.bgSurface }}
    >
      {/* A small Folio: the bar at the top, and three scores */}
      <div
        aria-hidden
        className="flex h-24 w-full flex-col justify-between bg-cover"
        style={{
          backgroundColor: palette.bgCanvas,
          backgroundImage: preview?.image,
          backgroundPosition: preview && `center ${preview.horizon}%`,
        }}
      >
        <div
          className="flex items-center justify-between gap-2 px-2 py-1.5"
          style={{ backgroundColor: palette.bgCanvas }}
        >
          <span className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded" style={{ backgroundColor: palette.accent }} />
            <span className="h-1.5 w-9 rounded-full" style={{ backgroundColor: palette.textPrimary }} />
          </span>
          <span className="h-2.5 w-6 rounded-full" style={{ backgroundColor: palette.accent }} />
        </div>
        <div className="flex items-end gap-1.5 px-2 pb-2">
          {marks.map((color, i) => (
            <span
              key={i}
              className="flex h-8 w-6 flex-col justify-center gap-0.5 rounded border-2 px-0.5"
              style={{ backgroundColor: '#fbfaf6', borderColor: color }}
            >
              <span className="h-px bg-black/35" />
              <span className="h-px bg-black/35" />
              <span className="h-px bg-black/35" />
            </span>
          ))}
        </div>
      </div>

      <div
        className="flex w-full flex-1 items-center justify-between gap-2 px-3 py-2.5"
        style={{ borderTop: `1px solid ${palette.borderSubtle}` }}
      >
        <span className="min-w-0">
          <span className="block truncate text-xs font-semibold leading-tight" style={{ color: palette.textPrimary }}>
            {def.name}
          </span>
          <span className="mt-0.5 block truncate text-[11px]" style={{ color: palette.textMuted }}>
            {def.subtitle}
          </span>
        </span>
        <span
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
          style={{ backgroundColor: palette.accent, color: palette.accentFg }}
          aria-hidden
        >
          {selected && <Check className="h-3 w-3" />}
        </span>
      </div>
    </button>
  );
});

function Switch({
  checked,
  onChange,
  icon,
  label,
  note,
  extra,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  icon?: React.ReactNode;
  label: string;
  note?: string;
  /** Another control on the same row. */
  extra?: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-h-9 items-center gap-2.5 text-xs pointer-coarse:min-h-11">
      <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 self-stretch py-1">
        {icon}
        <span className="min-w-0 flex-1">
          <span className="font-medium">{label}</span>
          {note && <span className="block text-[11px] text-[var(--text-muted)]">{note}</span>}
        </span>
      </label>
      {extra}
      <label className="flex cursor-pointer items-center self-stretch">
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className="flex h-6 w-10 shrink-0 items-center rounded-full bg-[var(--text-muted)] px-0.5 outline-offset-2 peer-checked:justify-end peer-checked:bg-[var(--accent)] peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--accent)]"
        >
          <span className="h-5 w-5 rounded-full bg-[var(--bg-surface)]" />
        </span>
      </label>
    </div>
  );
}

const markDot = (color: string, icon: React.ReactNode) => (
  <span
    aria-hidden
    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
    style={{ backgroundColor: `var(${color})`, color: `var(${color}-fg)` }}
  >
    {icon}
  </span>
);
const DOTS = {
  l: markDot('--last-opened', <BookOpen className="h-3 w-3" />),
  f: markDot('--favorite', <Star className="h-3 w-3 fill-current" />),
  r: markDot('--recent', <Clock className="h-3 w-3" />),
};

/** The color of one mark, to pick with the device's own color picker. */
function MarkColorButton({
  mark,
  own,
  onPick,
}: {
  mark: ScoreMark;
  own: string | undefined;
  onPick: (mark: ScoreMark, color: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (inputRef.current && !own) inputRef.current.value = '#888888';
  }, [own]);
  const themeColor = () => {
    const shown = getComputedStyle(document.documentElement).getPropertyValue(MARK_VAR[mark]).trim();
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    return shown.match(/#[0-9a-f]{6}/gi)?.at(dark ? -1 : 0) ?? '#888888';
  };
  return (
    <span className="relative flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium ring-1 ring-[var(--border-subtle)] ring-inset hover:bg-[var(--bg-elevated)] has-focus-visible:outline-2 has-focus-visible:outline-[var(--accent)] pointer-coarse:h-10">
      <Pipette className="h-3.5 w-3.5" style={{ color: `var(${MARK_VAR[mark]})` }} aria-hidden />
      <span aria-hidden>Color</span>
      <input
        type="color"
        aria-label={`${MARK_LABEL[mark]} color`}
        title={`Change the ${MARK_LABEL[mark].toLowerCase()} color`}
        // Not held to `own`: that is behind while the picker is dragged in.
        defaultValue={own ?? '#888888'}
        ref={inputRef}
        // The picker opens on the color shown now, the theme's or yours.
        onClick={(e) => {
          if (!own) e.currentTarget.value = themeColor();
        }}
        onChange={(e) => onPick(mark, e.target.value)}
        className="absolute inset-x-0 -inset-y-0.5 h-[calc(100%+4px)] w-full cursor-pointer opacity-0"
      />
    </span>
  );
}

/** What the library marks in color, and the switches for it. */
function Highlights({
  settings,
  theme,
  onUpdate,
}: {
  settings: AppSettings;
  theme: ThemeId;
  onUpdate: (s: AppSettings) => void;
}) {
  const set = (change: Partial<AppSettings>) => onUpdate({ ...settings, ...change });
  const latest = useRef(settings);
  latest.current = settings;

  // Dragging in the color picker gives many colors a second. The dots here follow each one; the
  // library, where a new color is worked out for every card, gets it once the finger rests.
  const partRef = useRef<HTMLDetailsElement | null>(null);
  const picking = useRef<{ mark: ScoreMark; color: string; timer: number } | null>(null);
  const keepPicked = useCallback(() => {
    const picked = picking.current;
    if (!picked) return;
    window.clearTimeout(picked.timer);
    picking.current = null;
    onUpdate({ ...latest.current, markColors: { ...latest.current.markColors, [picked.mark]: picked.color } });
  }, [onUpdate]);
  const pick = useCallback(
    (mark: ScoreMark, color: string) => {
      if (picking.current && picking.current.mark !== mark) keepPicked();
      window.clearTimeout(picking.current?.timer);
      picking.current = { mark, color, timer: window.setTimeout(keepPicked, 150) };
      if (partRef.current) tryMarkColors(partRef.current, theme, { ...latest.current.markColors, [mark]: color });
    },
    [keepPicked, theme],
  );
  // The whole page has them now.
  useLayoutEffect(() => {
    if (partRef.current && !picking.current) tryMarkColors(partRef.current, theme, null);
  }, [settings.markColors, theme]);
  // Closed before the finger rested: the last color counts.
  useEffect(() => () => keepPicked(), [keepPicked]);

  const colorOf = (mark: ScoreMark) => (
    <MarkColorButton mark={mark} own={settings.markColors[mark]} onPick={pick} />
  );
  return (
    <details ref={partRef} className="group rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 text-xs font-semibold [&::-webkit-details-marker]:hidden">
        <span className="flex -space-x-1">
          {DOTS.l}
          {DOTS.f}
          {DOTS.r}
        </span>
        <span className="flex-1">Score highlights</span>
        <ChevronDown className="h-4 w-4 text-[var(--text-muted)] group-open:rotate-180" aria-hidden />
      </summary>
      <div className="flex flex-col pb-2.5">
        <p className="pb-1 text-[11px] text-[var(--text-muted)]">
          Colored borders on scores in your library. Each theme has its own colors for them, or pick
          yours.
        </p>
        <Switch
          icon={DOTS.l}
          label="Last opened"
          extra={colorOf('l')}
          checked={settings.markLastOpened}
          onChange={(markLastOpened) => set({ markLastOpened })}
        />
        <Switch
          icon={DOTS.f}
          label="Favorites"
          extra={colorOf('f')}
          checked={settings.markFavorites}
          onChange={(markFavorites) => set({ markFavorites })}
        />
        <Switch
          extra={colorOf('r')}
          icon={DOTS.r}
          label="Recently played"
          note={settings.recentLimit > 0 ? `Your last ${settings.recentLimit}, as on the shelf` : 'The shelf is off, so none are marked'}
          checked={settings.markRecent}
          onChange={(markRecent) => set({ markRecent })}
        />
        {Object.keys(settings.markColors).length > 0 && (
          <div className="flex items-center gap-2 pt-0.5">
            <p className="min-w-0 flex-1 text-[11px] text-[var(--text-muted)]">
              Your colors stay on every theme, a little lighter or darker where they would be hard to see.
            </p>
            <button
              type="button"
              onClick={() => set({ markColors: {} })}
              className="min-h-8 shrink-0 rounded-full px-3 text-xs font-semibold ring-1 ring-[var(--border-subtle)] ring-inset hover:bg-[var(--bg-elevated)] pointer-coarse:min-h-11"
            >
              Use the theme's colors
            </button>
          </div>
        )}
        <div className="mt-1.5 border-t border-[var(--border-subtle)] pt-1.5">
          <Switch
            label="Show them on the overview too"
            note="Recommended: the colors are how you find your place in the bar beside your library."
            checked={settings.markOverview}
            onChange={(markOverview) => set({ markOverview })}
          />
        </div>
      </div>
    </details>
  );
}

const chip = (on: boolean) =>
  `inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold whitespace-nowrap pointer-coarse:min-h-11 ${
    on
      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
      : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
  }`;

export const ThemePickerModal: React.FC<ThemePickerModalProps> = ({
  open,
  activeTheme,
  onSelectTheme,
  settings,
  onUpdateSettings,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [tone, setTone] = useState<Tone>('all');
  const [kind, setKind] = useState<Kind>('all');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  // The first time, the window shows before the themes further down are built.
  const [allShown, setAllShown] = useState(false);
  useEffect(() => {
    if (!open || allShown) return;
    const frame = requestAnimationFrame(() => startTransition(() => setAllShown(true)));
    return () => cancelAnimationFrame(frame);
  }, [open, allShown]);

  const activeName =
    activeTheme === 'system' ? 'Match System' : (THEMES.find((t) => t.id === activeTheme)?.name ?? 'Stage OLED');

  const sections = useMemo(
    () =>
      SECTIONS.filter((s) => kind === 'all' || s.id === kind || (kind === 'classic' && s.themes[0]?.category === undefined))
        .map((s) => ({ ...s, themes: s.themes.filter((t) => tone === 'all' || t.group === tone) }))
        .filter((s) => s.themes.length > 0),
    [kind, tone],
  );
  const previews = useScenePreviews(scrollRef, open, `${kind}:${tone}:${allShown}`);
  const choose = (next: () => void) => {
    next();
    scrollRef.current?.scrollTo(0, 0);
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="theme-picker-title"
      onClose={onClose}
      className="folio-dialog !max-h-[90vh] !max-w-[min(94vw,760px)]"
    >
      <div className="flex max-h-[90vh] flex-col">
        <div className="flex items-center justify-between gap-3 px-5 pt-3.5 pb-2">
          <div className="flex items-center gap-2">
            <Palette className="h-4 w-4 text-[var(--accent)]" aria-hidden />
            <div>
              <h1 id="theme-picker-title" className="text-sm font-semibold">
                Themes
              </h1>
              <p className="text-[11px] text-[var(--text-muted)]">
                {activeName} is on. Pick another to try it.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Themes"
            title="Close"
            className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] pointer-coarse:h-11 pointer-coarse:w-11"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="flex flex-col gap-2 border-b border-[var(--border-subtle)] pb-3">
          <div className="flex flex-wrap items-center gap-1.5 px-5">
            {(
              [
                ['all', 'Light & Dark'],
                ['dark', 'Dark'],
                ['light', 'Light'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={tone === id}
                onClick={() => choose(() => setTone(id))}
                className={chip(tone === id)}
              >
                {id === 'all' ? (
                  <>
                    <span className="sm:hidden">Both</span>
                    <span className="hidden sm:inline">{label}</span>
                  </>
                ) : (
                  label
                )}
              </button>
            ))}
            <button
              type="button"
              onClick={() => onSelectTheme('system')}
              aria-pressed={activeTheme === 'system'}
              className={`${chip(activeTheme === 'system')} ml-auto`}
            >
              <Monitor className="h-3.5 w-3.5" aria-hidden />
              Match System
              {activeTheme === 'system' && <Check className="h-3 w-3" aria-hidden />}
            </button>
          </div>
          <div role="group" aria-label="Kind of theme" className="folio-no-scrollbar flex gap-1.5 overflow-x-auto px-5 sm:flex-wrap">
            {KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                aria-pressed={kind === k.id}
                onClick={() => choose(() => setKind(k.id))}
                className={chip(kind === k.id)}
              >
                {k.label}
              </button>
            ))}
          </div>
        </div>

        <div ref={scrollRef} className="flex flex-1 flex-col gap-5 overflow-y-auto p-5">
          <Highlights settings={settings} theme={activeTheme} onUpdate={onUpdateSettings} />
          {(allShown ? sections : sections.slice(0, 2)).map((section) => (
            // Laid out as it comes near. (The padding keeps the chosen one's ring from being cut off.)
            <section
              key={section.id}
              aria-label={`${section.title} themes`}
              className="-m-1 flex shrink-0 flex-col gap-2.5 p-1 [contain-intrinsic-height:auto_560px] [content-visibility:auto]"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                {section.icon}
                <h2>{section.title}</h2>
                {section.note && <span className="font-normal text-[var(--text-muted)]">· {section.note}</span>}
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {section.themes.map((def) => (
                  <ThemeSwatchCard
                    key={def.id}
                    def={def}
                    selected={activeTheme === def.id}
                    preview={previews.get(def.id)}
                    onSelect={onSelectTheme}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>

        <div className="flex items-center justify-end border-t border-[var(--border-subtle)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="min-h-8 rounded-full bg-[var(--accent)] px-5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 active:scale-95 pointer-coarse:min-h-11"
          >
            Done
          </button>
        </div>
      </div>
    </dialog>
  );
};

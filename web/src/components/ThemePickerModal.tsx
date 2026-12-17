import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BatteryCharging, Check, Monitor, Moon, Palette, Sun, X } from 'lucide-react';
import {
  THEMES,
  type ThemeDefinition,
  type ThemeId,
} from '../themes/themes';

interface ThemePickerModalProps {
  open: boolean;
  activeTheme: ThemeId;
  onSelectTheme: (theme: ThemeId) => void;
  onClose: () => void;
}

type FilterTab = 'all' | 'light' | 'dark';

const ThemeSwatchCard: React.FC<{
  def: ThemeDefinition;
  selected: boolean;
  onSelect: () => void;
}> = ({ def, selected, onSelect }) => {
  const { palette } = def;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`group flex flex-col overflow-hidden rounded-2xl border text-left transition-all active:scale-[0.98] ${
        selected
          ? 'border-[var(--accent)] ring-2 ring-[var(--accent)] shadow-md'
          : 'border-[var(--border-subtle)] hover:border-[var(--accent)]/60 hover:shadow-sm'
      }`}
      style={{ backgroundColor: palette.bgSurface }}
    >
      {/* Realistic miniature Folio UI preview */}
      <div
        className="relative flex h-20 w-full flex-col justify-between p-2.5"
        style={{ backgroundColor: palette.bgCanvas }}
      >
        {/* Mini top bar */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span
              className="h-3.5 w-3.5 rounded-md"
              style={{ backgroundColor: palette.accent }}
            />
            <span
              className="h-1.5 w-10 rounded-full opacity-80"
              style={{ backgroundColor: palette.textPrimary }}
            />
          </div>
          <div className="flex items-center gap-1">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: palette.bgElevated }}
            />
            <span
              className="h-2.5 w-6 rounded-full"
              style={{ backgroundColor: palette.accent }}
            />
          </div>
        </div>

        {/* Mini sheet-music cards strip */}
        <div className="flex items-end gap-1.5">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="flex flex-1 flex-col gap-1 rounded-md p-1.5"
              style={{
                backgroundColor: palette.bgSurface,
                border: `1px solid ${palette.borderSubtle}`,
              }}
            >
              <span
                className="h-1 w-full rounded-full opacity-25"
                style={{ backgroundColor: palette.textPrimary }}
              />
              <span
                className="h-1 w-4/5 rounded-full opacity-25"
                style={{ backgroundColor: palette.textPrimary }}
              />
              <span
                className="h-1 w-3/5 rounded-full"
                style={{
                  backgroundColor: idx === 0 ? palette.accent : palette.textMuted,
                  opacity: idx === 0 ? 0.9 : 0.35,
                }}
              />
            </div>
          ))}
        </div>
      </div>

      {/* Label & accent indicator */}
      <div
        className="flex items-center justify-between gap-2 px-3 py-2.5"
        style={{
          backgroundColor: palette.bgSurface,
          borderTop: `1px solid ${palette.borderSubtle}`,
        }}
      >
        <div className="min-w-0">
          <p
            className="truncate text-xs font-semibold leading-tight"
            style={{ color: palette.textPrimary }}
          >
            {def.name}
          </p>
          <p
            className="mt-0.5 truncate text-[10px]"
            style={{ color: palette.textMuted }}
          >
            {def.subtitle}
          </p>
        </div>
        <span
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full ring-1 ring-black/15"
          style={{
            backgroundColor: palette.accent,
            color: palette.accentFg,
          }}
          aria-hidden="true"
        >
          {selected && <Check className="h-3 w-3" />}
        </span>
      </div>
    </button>
  );
};

export const ThemePickerModal: React.FC<ThemePickerModalProps> = ({
  open,
  activeTheme,
  onSelectTheme,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [filter, setFilter] = useState<FilterTab>('all');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const lightThemes = useMemo(() => THEMES.filter((t) => t.group === 'light'), []);
  const trueBlackThemes = useMemo(
    () => THEMES.filter((t) => t.group === 'dark' && t.trueBlack),
    [],
  );
  const softDarkThemes = useMemo(
    () => THEMES.filter((t) => t.group === 'dark' && !t.trueBlack),
    [],
  );
  const darkCount = trueBlackThemes.length + softDarkThemes.length;

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="theme-picker-title"
      onClose={onClose}
      className="folio-dialog !max-h-[90vh] !max-w-[min(94vw,680px)]"
    >
      <div className="flex max-h-[90vh] flex-col">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Palette className="h-4 w-4 text-[var(--accent)]" />
            <div>
              <h1 id="theme-picker-title" className="text-sm font-semibold">
                Appearance & Themes
              </h1>
              <p className="text-[11px] text-[var(--text-muted)]">
                Tap any theme to preview live — saved automatically
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Themes"
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Filter Tabs + Match System toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-2.5">
          <div className="inline-flex rounded-full bg-[var(--bg-canvas)] p-0.5 ring-1 ring-[var(--border-subtle)]">
            {(
              [
                { id: 'all', label: `All (${THEMES.length})` },
                { id: 'dark', label: `Dark (${darkCount})` },
                { id: 'light', label: `Light (${lightThemes.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                  filter === tab.id
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onSelectTheme('system')}
            aria-pressed={activeTheme === 'system'}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-all active:scale-95 ${
              activeTheme === 'system'
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
            }`}
          >
            <Monitor className="h-3.5 w-3.5" />
            <span>Match System</span>
            {activeTheme === 'system' && <Check className="h-3 w-3" />}
          </button>
        </div>

        {/* Theme Grid */}
        <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5">
          {(filter === 'all' || filter === 'dark') && (
            <>
              <section className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
                    <BatteryCharging className="h-3.5 w-3.5 text-emerald-500" />
                    <span>True Black Themes</span>
                  </div>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    For maximum battery life, choose True Black
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {trueBlackThemes.map((def) => (
                    <ThemeSwatchCard
                      key={def.id}
                      def={def}
                      selected={activeTheme === def.id}
                      onSelect={() => onSelectTheme(def.id)}
                    />
                  ))}
                </div>
              </section>

              <section className="flex flex-col gap-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
                  <Moon className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Dark Themes</span>
                  <span className="text-[11px] font-normal opacity-80">
                    (softer non-black backgrounds)
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {softDarkThemes.map((def) => (
                    <ThemeSwatchCard
                      key={def.id}
                      def={def}
                      selected={activeTheme === def.id}
                      onSelect={() => onSelectTheme(def.id)}
                    />
                  ))}
                </div>
              </section>
            </>
          )}

          {(filter === 'all' || filter === 'light') && (
            <section className="flex flex-col gap-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
                <Sun className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>Light Themes</span>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {lightThemes.map((def) => (
                  <ThemeSwatchCard
                    key={def.id}
                    def={def}
                    selected={activeTheme === def.id}
                    onSelect={() => onSelectTheme(def.id)}
                  />
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-[var(--border-subtle)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-[var(--accent)] px-5 py-1.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 active:scale-95"
          >
            Done
          </button>
        </div>
      </div>
    </dialog>
  );
};

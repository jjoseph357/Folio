import { describe, expect, it } from 'vitest';
import {
  getThemeDefinition,
  getThemeLabel,
  isValidThemeId,
  THEMES,
  type ThemeId,
  type ThemePalette,
} from './themes';

// Every ThemeId; the type check fails here if one is added without updating this list.
const ALL_IDS = {
  system: true,
  light: true,
  studio: true,
  sepia: true,
  sage: true,
  rose: true,
  'nord-light': true,
  oled: true,
  'oled-midnight': true,
  'oled-forest': true,
  'pit-red': true,
  dark: true,
  midnight: true,
  mahogany: true,
  forest: true,
  velvet: true,
} satisfies Record<ThemeId, true>;

const PALETTE_KEYS: Array<keyof ThemePalette> = [
  'bgCanvas',
  'bgSurface',
  'bgElevated',
  'borderSubtle',
  'textPrimary',
  'textMuted',
  'accent',
  'accentFg',
];

const HEX = /^#[0-9a-f]{6}$/i;
const RGBA = /^rgba\(\s*\d{1,3},\s*\d{1,3},\s*\d{1,3},\s*(0|1|0?\.\d+)\s*\)$/;

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('THEMES', () => {
  it('defines every theme id except "system" exactly once', () => {
    const ids = THEMES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(Object.keys(ALL_IDS).filter((id) => id !== 'system').sort());
  });

  it('has names, subtitles and unique names', () => {
    for (const t of THEMES) {
      expect(t.name.trim(), t.id).not.toBe('');
      expect(t.subtitle.trim(), t.id).not.toBe('');
    }
    expect(new Set(THEMES.map((t) => t.name)).size).toBe(THEMES.length);
  });

  it.each(THEMES.map((t) => [t.id, t] as const))('%s defines every palette key with a valid colour', (_id, t) => {
    expect(Object.keys(t.palette).sort()).toEqual([...PALETTE_KEYS].sort());
    for (const key of PALETTE_KEYS) {
      const value = t.palette[key];
      if (key === 'borderSubtle') expect(value, key).toMatch(RGBA);
      else expect(value, key).toMatch(HEX);
    }
  });

  it.each(THEMES.map((t) => [t.id, t] as const))('%s has readable text and accent colours', (_id, t) => {
    const p = t.palette;
    expect(contrast(p.textPrimary, p.bgCanvas)).toBeGreaterThanOrEqual(7);
    expect(contrast(p.textPrimary, p.bgSurface)).toBeGreaterThanOrEqual(7);
    expect(contrast(p.textMuted, p.bgSurface)).toBeGreaterThanOrEqual(3);
    expect(contrast(p.accentFg, p.accent)).toBeGreaterThanOrEqual(3);
  });

  it('puts each theme in the right group, with true black only on true-black themes', () => {
    for (const t of THEMES) {
      const bright = luminance(t.palette.bgCanvas) > 0.5;
      expect(bright, t.id).toBe(t.group === 'light');
      expect(t.palette.bgCanvas === '#000000', t.id).toBe(t.trueBlack === true);
      if (t.trueBlack) expect(t.group).toBe('dark');
    }
  });
});

describe('theme lookups', () => {
  it('accepts only known ids', () => {
    expect(isValidThemeId('system')).toBe(true);
    expect(isValidThemeId('oled')).toBe(true);
    expect(isValidThemeId('nord-light')).toBe(true);
    expect(isValidThemeId(null)).toBe(false);
    expect(isValidThemeId('')).toBe(false);
    expect(isValidThemeId('OLED')).toBe(false);
    expect(isValidThemeId('__proto__')).toBe(false);
    expect(isValidThemeId('toString')).toBe(false);
  });

  it('has no definition for "system" and a label for every id', () => {
    expect(getThemeDefinition('system')).toBeNull();
    expect(getThemeDefinition('sepia')?.name).toBe('Sepia Parchment');
    expect(getThemeLabel('system')).toBe('System Auto');
    for (const id of Object.keys(ALL_IDS) as ThemeId[]) expect(getThemeLabel(id)).not.toBe('');
    expect(getThemeLabel('oled')).toBe('Stage OLED');
  });
});

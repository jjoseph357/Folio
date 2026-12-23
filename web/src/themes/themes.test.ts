import { describe, expect, it } from 'vitest';
import { SCENE_CATEGORIES, type SceneId } from './scenicThemes';
import { SCENES, sceneHorizon, sceneImage } from './scenes';
import {
  getThemeDefinition,
  getThemeLabel,
  isValidThemeId,
  markColorOn,
  readableOn,
  THEMES,
  type ThemeId,
  type ThemePalette,
} from './themes';

// Every ThemeId; the type check fails here if one is added without updating this list. The
// scenic ones are listed by their drawings, which has a type check of its own.
const ALL_IDS = {
  ...(Object.fromEntries(Object.keys(SCENES).map((id) => [id, true])) as Record<SceneId, true>),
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
  'favorite',
  'recent',
  'lastOpened',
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

/** How far apart two colors are, roughly as the eye sees it ("redmean"). */
function distance(a: string, b: string): number {
  const [x, y] = [a, b].map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  const red = (x[0] + y[0]) / 2;
  const [r, g, bl] = [0, 1, 2].map((i) => (x[i] - y[i]) ** 2);
  return Math.sqrt((2 + red / 256) * r + 4 * g + (2 + (255 - red) / 256) * bl);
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

  it.each(THEMES.map((t) => [t.id, t] as const))('%s has marks that stand out, on cards and on the overview', (_id, t) => {
    const p = t.palette;
    for (const mark of [p.favorite, p.recent, p.lastOpened]) {
      // The overview's panel and the page around the cards.
      expect(contrast(mark, p.bgSurface)).toBeGreaterThanOrEqual(3);
      expect(contrast(mark, p.bgCanvas)).toBeGreaterThanOrEqual(3);
      // The words and icons on a chip.
      expect(contrast(readableOn(mark), mark)).toBeGreaterThanOrEqual(4.5);
    }
    // Four different colors: the accent means "selected".
    const four = [p.favorite, p.recent, p.lastOpened, p.accent];
    for (let i = 0; i < 4; i++)
      for (let j = i + 1; j < 4; j++) expect(distance(four[i], four[j]), `${four[i]} ${four[j]}`).toBeGreaterThan(60);
  });

  it('keeps a picked mark color where it can be seen, and moves it only as far as needed', () => {
    for (const t of THEMES) {
      for (const picked of ['#000000', '#ffffff', '#102a80', '#ffff00', '#808080']) {
        const shown = markColorOn(picked, t);
        const seen = (c: string) =>
          Math.min(contrast(c, t.palette.bgSurface), contrast(c, t.palette.bgCanvas)) >= 3;
        expect(seen(shown), `${picked} on ${t.id}: ${shown}`).toBe(true);
        if (seen(picked)) expect(shown).toBe(picked);
      }
    }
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

describe('scenic themes', () => {
  const scenic = THEMES.filter((t) => t.category);

  it('has a few in every category', () => {
    for (const c of SCENE_CATEGORIES) {
      expect(scenic.filter((t) => t.category === c.id).length, c.id).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(scenic.map((t) => [t.id, t] as const))('%s has small, sound artwork and readable text', (id, t) => {
    const p = t.palette;
    for (const bg of [p.bgCanvas, p.bgSurface, p.bgElevated]) {
      expect(contrast(p.textMuted, bg)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(p.accentFg, p.accent)).toBeGreaterThanOrEqual(4.5);
    const image = sceneImage(id as SceneId);
    // Kept in localStorage and read before the first paint.
    expect(image.length).toBeLessThan(80_000);
    const svg = decodeURIComponent(image.slice('url("data:image/svg+xml,'.length, -2));
    expect(svg).toMatch(/^<svg [^>]*viewBox=/);
    expect(svg).not.toMatch(/NaN|undefined|Infinity|<animate|<image|href="http/);
    expect(sceneHorizon(id as SceneId)).toBeGreaterThanOrEqual(0);
    expect(sceneHorizon(id as SceneId)).toBeLessThanOrEqual(100);
  });
});

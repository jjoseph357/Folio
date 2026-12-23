import type { MarkColors } from '../types/score';
import { SCENIC_THEMES, type SceneCategory, type SceneId } from './scenicThemes';

export type ThemeId =
  | SceneId
  | 'system'
  | 'light'
  | 'studio'
  | 'sepia'
  | 'sage'
  | 'rose'
  | 'nord-light'
  | 'oled'
  | 'oled-midnight'
  | 'oled-forest'
  | 'pit-red'
  | 'dark'
  | 'midnight'
  | 'mahogany'
  | 'forest'
  | 'velvet';

export interface ThemePalette {
  bgCanvas: string;
  bgSurface: string;
  bgElevated: string;
  borderSubtle: string;
  textPrimary: string;
  textMuted: string;
  accent: string;
  accentFg: string;
  /** Marks on the library's cards and its overview (also with an icon, never colour alone). */
  favorite: string;
  recent: string;
  lastOpened: string;
}

export interface ThemeDefinition {
  id: Exclude<ThemeId, 'system'>;
  name: string;
  subtitle: string;
  group: 'light' | 'dark';
  trueBlack?: boolean;
  /** A theme with a drawing behind the library, and where it sits in the theme picker. */
  category?: SceneCategory;
  palette: ThemePalette;
}

export const THEMES: ThemeDefinition[] = [
  // ── Light Themes ────────────────────────────────────────────────────────────
  {
    id: 'light',
    name: 'Ivory Paper',
    subtitle: 'Classic warm sheet music',
    group: 'light',
    palette: {
      bgCanvas: '#f6f5f0',
      bgSurface: '#ffffff',
      bgElevated: '#efede6',
      borderSubtle: 'rgba(20, 20, 24, 0.1)',
      textPrimary: '#16171a',
      textMuted: '#62646c',
      accent: '#c26d06',
      accentFg: '#ffffff',
      favorite: '#ab4d4a',
      recent: '#8d804a',
      lastOpened: '#496a01',
    },
  },
  {
    id: 'studio',
    name: 'Pure Studio',
    subtitle: 'Crisp gallery white & cobalt',
    group: 'light',
    palette: {
      bgCanvas: '#f3f4f6',
      bgSurface: '#ffffff',
      bgElevated: '#e8ecf1',
      borderSubtle: 'rgba(15, 23, 42, 0.1)',
      textPrimary: '#0f172a',
      textMuted: '#64748b',
      accent: '#2563eb',
      accentFg: '#ffffff',
      favorite: '#955293',
      recent: '#298dac',
      lastOpened: '#4063ad',
    },
  },
  {
    id: 'sepia',
    name: 'Sepia Parchment',
    subtitle: 'Warm low-glare antique tone',
    group: 'light',
    palette: {
      bgCanvas: '#eee4d3',
      bgSurface: '#f8f1e4',
      bgElevated: '#e4d7c1',
      borderSubtle: 'rgba(60, 40, 20, 0.12)',
      textPrimary: '#2b2016',
      textMuted: '#735c46',
      accent: '#a44a1c',
      accentFg: '#ffffff',
      favorite: '#a77600',
      recent: '#9e656f',
      lastOpened: '#832e09',
    },
  },
  {
    id: 'sage',
    name: 'Sage Conservatory',
    subtitle: 'Calm botanical mist & pine',
    group: 'light',
    palette: {
      bgCanvas: '#ecf2ed',
      bgSurface: '#f8fbf8',
      bgElevated: '#e0ebe2',
      borderSubtle: 'rgba(20, 50, 35, 0.11)',
      textPrimary: '#14261c',
      textMuted: '#536e5f',
      accent: '#1b7352',
      accentFg: '#ffffff',
      favorite: '#806e1c',
      recent: '#388589',
      lastOpened: '#175137',
    },
  },
  {
    id: 'nord-light',
    name: 'Nordic Frost',
    subtitle: 'Cool Scandinavian ice & steel',
    group: 'light',
    palette: {
      bgCanvas: '#eceff4',
      bgSurface: '#f8fafc',
      bgElevated: '#e1e7f0',
      borderSubtle: 'rgba(30, 45, 70, 0.11)',
      textPrimary: '#1e293b',
      textMuted: '#5b6c82',
      accent: '#2b6cb0',
      accentFg: '#ffffff',
      favorite: '#8e549b',
      recent: '#458c9d',
      lastOpened: '#144c8f',
    },
  },
  {
    id: 'rose',
    name: 'Rose Chamber',
    subtitle: 'Soft blush linen & burgundy',
    group: 'light',
    palette: {
      bgCanvas: '#f6eef0',
      bgSurface: '#fffafb',
      bgElevated: '#ece0e4',
      borderSubtle: 'rgba(65, 25, 40, 0.1)',
      textPrimary: '#2a1720',
      textMuted: '#785866',
      accent: '#a82858',
      accentFg: '#ffffff',
      favorite: '#a04828',
      recent: '#b1667e',
      lastOpened: '#824081',
    },
  },

  // ── True Black Themes (Maximum OLED Battery Life) ───────────────────────────
  {
    id: 'oled',
    name: 'Stage OLED',
    subtitle: 'Default · true black & gold',
    group: 'dark',
    trueBlack: true,
    palette: {
      bgCanvas: '#000000',
      bgSurface: '#090a0d',
      bgElevated: '#15171d',
      borderSubtle: 'rgba(255, 255, 255, 0.13)',
      textPrimary: '#f5f5f5',
      textMuted: '#8e93a0',
      accent: '#eab308',
      accentFg: '#09090b',
      favorite: '#f0657f',
      recent: '#7c88a6',
      lastOpened: '#7cc7f2',
    },
  },
  {
    id: 'oled-midnight',
    name: 'OLED Midnight',
    subtitle: 'True black & sky blue',
    group: 'dark',
    trueBlack: true,
    palette: {
      bgCanvas: '#000000',
      bgSurface: '#080e1a',
      bgElevated: '#121d33',
      borderSubtle: 'rgba(148, 163, 184, 0.16)',
      textPrimary: '#f1f5f9',
      textMuted: '#94a3b8',
      accent: '#38bdf8',
      accentFg: '#082f49',
      favorite: '#2eb189',
      recent: '#3c90b8',
      lastOpened: '#8fa5fa',
    },
  },
  {
    id: 'oled-forest',
    name: 'OLED Emerald',
    subtitle: 'True black & soft emerald',
    group: 'dark',
    trueBlack: true,
    palette: {
      bgCanvas: '#000000',
      bgSurface: '#08110d',
      bgElevated: '#11211a',
      borderSubtle: 'rgba(167, 243, 208, 0.13)',
      textPrimary: '#ecf7f1',
      textMuted: '#88a89a',
      accent: '#34d399',
      accentFg: '#06281e',
      favorite: '#8bb057',
      recent: '#3d997b',
      lastOpened: '#08c2ca',
    },
  },
  {
    id: 'pit-red',
    name: 'Orchestra Pit',
    subtitle: 'True black & night-vision red',
    group: 'dark',
    trueBlack: true,
    palette: {
      bgCanvas: '#000000',
      bgSurface: '#100809',
      bgElevated: '#1d1012',
      borderSubtle: 'rgba(252, 165, 165, 0.15)',
      textPrimary: '#f5e6e6',
      textMuted: '#a88587',
      accent: '#ef4444',
      accentFg: '#ffffff',
      favorite: '#e1994f',
      recent: '#bb6d68',
      lastOpened: '#e788b3',
    },
  },

  // ── Classic Dark Themes (Non-True Black · Soft Contrast) ────────────────────
  {
    id: 'dark',
    name: 'Concert Hall',
    subtitle: 'Soft dark charcoal & amber',
    group: 'dark',
    trueBlack: false,
    palette: {
      bgCanvas: '#111318',
      bgSurface: '#191c23',
      bgElevated: '#232731',
      borderSubtle: 'rgba(255, 255, 255, 0.1)',
      textPrimary: '#f2f1ec',
      textMuted: '#9498a3',
      accent: '#f59e0b',
      accentFg: '#111214',
      favorite: '#ef8c78',
      recent: '#b58545',
      lastOpened: '#c2b851',
    },
  },
  {
    id: 'midnight',
    name: 'Midnight Ink',
    subtitle: 'Deep twilight navy & sky blue',
    group: 'dark',
    trueBlack: false,
    palette: {
      bgCanvas: '#0d1526',
      bgSurface: '#152038',
      bgElevated: '#1e2d4b',
      borderSubtle: 'rgba(148, 163, 184, 0.16)',
      textPrimary: '#f1f5f9',
      textMuted: '#94a3b8',
      accent: '#38bdf8',
      accentFg: '#082f49',
      favorite: '#bba3fb',
      recent: '#469ac2',
      lastOpened: '#2acdc9',
    },
  },
  {
    id: 'mahogany',
    name: 'Warm Walnut',
    subtitle: 'Cozy espresso studio & copper',
    group: 'dark',
    trueBlack: false,
    palette: {
      bgCanvas: '#1a1411',
      bgSurface: '#261d19',
      bgElevated: '#332722',
      borderSubtle: 'rgba(255, 228, 200, 0.12)',
      textPrimary: '#f5ece4',
      textMuted: '#b09a89',
      accent: '#e38144',
      accentFg: '#180f0a',
      favorite: '#f99299',
      recent: '#b47547',
      lastOpened: '#d5af4c',
    },
  },
  {
    id: 'forest',
    name: 'Forest Night',
    subtitle: 'Deep pine & soft emerald',
    group: 'dark',
    trueBlack: false,
    palette: {
      bgCanvas: '#0f1a15',
      bgSurface: '#17261f',
      bgElevated: '#21352c',
      borderSubtle: 'rgba(167, 243, 208, 0.13)',
      textPrimary: '#ecf7f1',
      textMuted: '#88a89a',
      accent: '#34d399',
      accentFg: '#06281e',
      favorite: '#94ba60',
      recent: '#47a383',
      lastOpened: '#26ccd3',
    },
  },
  {
    id: 'velvet',
    name: 'Velvet Nocturne',
    subtitle: 'Deep aubergine & soft violet',
    group: 'dark',
    trueBlack: false,
    palette: {
      bgCanvas: '#161120',
      bgSurface: '#211a2f',
      bgElevated: '#2d2440',
      borderSubtle: 'rgba(216, 180, 254, 0.14)',
      textPrimary: '#f4f0fa',
      textMuted: '#a497ba',
      accent: '#a78bfa',
      accentFg: '#140c24',
      favorite: '#f591b1',
      recent: '#9386b8',
      lastOpened: '#75adf8',
    },
  },
  ...SCENIC_THEMES,
];

const THEME_MAP = new Map<string, ThemeDefinition>(THEMES.map((t) => [t.id, t]));

/** Each palette colour's name in the styles. */
const CSS_VARS: Record<Exclude<keyof ThemePalette, 'favorite' | 'recent' | 'lastOpened'>, string> = {
  bgCanvas: '--bg-canvas',
  bgSurface: '--bg-surface',
  bgElevated: '--bg-elevated',
  borderSubtle: '--border-subtle',
  textPrimary: '--text-primary',
  textMuted: '--text-muted',
  accent: '--accent',
  accentFg: '--accent-fg',
};
const MARK_KEY = { f: 'favorite', r: 'recent', l: 'lastOpened' } as const;
const MARKS = [
  ['f', '--favorite'],
  ['r', '--recent'],
  ['l', '--last-opened'],
] as const;

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** WCAG relative luminance. */
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Black or white, whichever reads better on a colour (always at least 4.5:1). */
export function readableOn(hex: string): '#ffffff' | '#000000' {
  return luminance(hex) > 0.179 ? '#000000' : '#ffffff';
}

/**
 * A mark's colour that someone picked, on this theme: as it is where it can be seen (3:1), or
 * just enough lighter (dark themes) or darker (light ones) that it can.
 */
export function markColorOn(hex: string, { palette, group }: ThemeDefinition): string {
  const behind = [palette.bgSurface, palette.bgCanvas].map(luminance);
  const visible = (c: string) =>
    behind.every((b) => {
      const l = luminance(c);
      return (Math.max(l, b) + 0.05) / (Math.min(l, b) + 0.05) >= 3;
    });
  const to = group === 'dark' ? 255 : 0;
  let color = hex.toLowerCase();
  for (let mix = 0.05; !visible(color) && mix <= 1; mix += 0.05) {
    color = `#${channels(hex)
      .map((v) => Math.round(v + (to - v) * mix).toString(16).padStart(2, '0'))
      .join('')}`;
  }
  return color;
}

export function isValidThemeId(value: string | null): value is ThemeId {
  return value === 'system' || (value !== null && THEME_MAP.has(value));
}

export function getThemeDefinition(id: ThemeId): ThemeDefinition | null {
  return id === 'system' ? null : (THEME_MAP.get(id) ?? null);
}

export function getThemeLabel(id: ThemeId): string {
  if (id === 'system') return 'System Auto';
  return THEME_MAP.get(id)?.name ?? 'Stage OLED';
}

/** The marks' colours: the theme's (index.css has Match System's), or your own. */
function applyMarkColors(
  def: ThemeDefinition | null,
  own: MarkColors,
  { style }: HTMLElement = document.documentElement,
): void {
  const themes = { light: getThemeDefinition('light')!, dark: getThemeDefinition('dark')! };
  for (const [mark, name] of MARKS) {
    const picked = own[mark];
    if (def) {
      const color = picked ? markColorOn(picked, def) : def.palette[MARK_KEY[mark]];
      style.setProperty(name, color);
      style.setProperty(`${name}-fg`, readableOn(color));
    } else if (picked) {
      const light = markColorOn(picked, themes.light);
      const dark = markColorOn(picked, themes.dark);
      style.setProperty(name, `light-dark(${light}, ${dark})`);
      style.setProperty(`${name}-fg`, `light-dark(${readableOn(light)}, ${readableOn(dark)})`);
    } else {
      style.removeProperty(name);
      style.removeProperty(`${name}-fg`);
    }
  }
}

/** Shows these colors for the marks in one part of the page only; without any, takes them away. */
export function tryMarkColors(part: HTMLElement, themeId: ThemeId, own: MarkColors | null): void {
  if (own) return applyMarkColors(getThemeDefinition(themeId), own, part);
  for (const [, name] of MARKS) {
    part.style.removeProperty(name);
    part.style.removeProperty(`${name}-fg`);
  }
}

export function applyThemeToDocument(themeId: ThemeId, markColors: MarkColors = {}): void {
  const root = document.documentElement;
  const def = getThemeDefinition(themeId);
  applyMarkColors(def, markColors);

  if (!def) {
    root.removeAttribute('data-theme');
    root.style.colorScheme = 'light dark';
    for (const v of Object.values(CSS_VARS)) root.style.removeProperty(v);
    updateThemeColorMeta(
      window.matchMedia?.('(prefers-color-scheme: dark)').matches ? '#000000' : '#f6f5f0',
    );
    return;
  }

  root.setAttribute('data-theme', def.id);
  root.style.colorScheme = def.group;
  const { palette } = def;
  for (const key of Object.keys(CSS_VARS) as (keyof typeof CSS_VARS)[]) {
    root.style.setProperty(CSS_VARS[key], palette[key]);
  }
  updateThemeColorMeta(def.palette.bgCanvas);
}

function updateThemeColorMeta(color: string): void {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = color;
}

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
      favorite: '#8f0441',
      recent: '#0f8b91',
      lastOpened: '#383da2',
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
      favorite: '#90790c',
      recent: '#00566e',
      lastOpened: '#90101a',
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
      favorite: '#8c0452',
      recent: '#0a87aa',
      lastOpened: '#383da2',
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
      favorite: '#90790c',
      recent: '#ad51a7',
      lastOpened: '#791f75',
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
      favorite: '#aa6a0c',
      recent: '#385802',
      lastOpened: '#791f75',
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
      favorite: '#a26f05',
      recent: '#0a87aa',
      lastOpened: '#383da2',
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
      favorite: '#fa618e',
      recent: '#18edf6',
      lastOpened: '#8394fe',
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
      favorite: '#f2cf3b',
      recent: '#7db138',
      lastOpened: '#ff958e',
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
      favorite: '#db8908',
      recent: '#ae84f2',
      lastOpened: '#c3cefe',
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
      favorite: '#fec941',
      recent: '#ae84f2',
      lastOpened: '#18edf6',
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
      favorite: '#f462a4',
      recent: '#00f2d5',
      lastOpened: '#42a3fd',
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
      favorite: '#f2cf3b',
      recent: '#7db138',
      lastOpened: '#ff958e',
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
      favorite: '#f2cf3b',
      recent: '#0fd4bb',
      lastOpened: '#ae84f2',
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
      favorite: '#db8908',
      recent: '#ae84f2',
      lastOpened: '#c3cefe',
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
      favorite: '#f2cf3b',
      recent: '#0fd4bb',
      lastOpened: '#ed7940',
    },
  },
  ...SCENIC_THEMES,
];

const THEME_MAP = new Map<string, ThemeDefinition>(THEMES.map((t) => [t.id, t]));

/** Each palette colour's name in the styles. */
const CSS_VARS: Record<keyof ThemePalette, string> = {
  bgCanvas: '--bg-canvas',
  bgSurface: '--bg-surface',
  bgElevated: '--bg-elevated',
  borderSubtle: '--border-subtle',
  textPrimary: '--text-primary',
  textMuted: '--text-muted',
  accent: '--accent',
  accentFg: '--accent-fg',
  favorite: '--favorite',
  recent: '--recent',
  lastOpened: '--last-opened',
};
const MARK_FG = ['--favorite-fg', '--recent-fg', '--last-opened-fg'] as const;

/** Black or white, whichever reads better on a colour (always at least 4.5:1). */
export function readableOn(hex: string): '#ffffff' | '#000000' {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff';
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

export function applyThemeToDocument(themeId: ThemeId): void {
  const root = document.documentElement;
  const def = getThemeDefinition(themeId);

  if (!def) {
    root.removeAttribute('data-theme');
    root.style.colorScheme = 'light dark';
    for (const v of [...Object.values(CSS_VARS), ...MARK_FG]) root.style.removeProperty(v);
    updateThemeColorMeta(
      window.matchMedia?.('(prefers-color-scheme: dark)').matches ? '#000000' : '#f6f5f0',
    );
    return;
  }

  root.setAttribute('data-theme', def.id);
  root.style.colorScheme = def.group;
  const { palette } = def;
  for (const key of Object.keys(CSS_VARS) as (keyof ThemePalette)[]) {
    root.style.setProperty(CSS_VARS[key], palette[key]);
  }
  [palette.favorite, palette.recent, palette.lastOpened].forEach((c, i) =>
    root.style.setProperty(MARK_FG[i], readableOn(c)),
  );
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

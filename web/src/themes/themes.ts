export type ThemeId =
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
}

export interface ThemeDefinition {
  id: Exclude<ThemeId, 'system'>;
  name: string;
  subtitle: string;
  group: 'light' | 'dark';
  trueBlack?: boolean;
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
    },
  },
];

const THEME_MAP = new Map<string, ThemeDefinition>(THEMES.map((t) => [t.id, t]));

const CSS_VARS = [
  '--bg-canvas',
  '--bg-surface',
  '--bg-elevated',
  '--border-subtle',
  '--text-primary',
  '--text-muted',
  '--accent',
  '--accent-fg',
] as const;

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
    for (const v of CSS_VARS) root.style.removeProperty(v);
    updateThemeColorMeta(
      window.matchMedia?.('(prefers-color-scheme: dark)').matches ? '#000000' : '#f6f5f0',
    );
    return;
  }

  root.setAttribute('data-theme', def.id);
  root.style.colorScheme = def.group;
  root.style.setProperty('--bg-canvas', def.palette.bgCanvas);
  root.style.setProperty('--bg-surface', def.palette.bgSurface);
  root.style.setProperty('--bg-elevated', def.palette.bgElevated);
  root.style.setProperty('--border-subtle', def.palette.borderSubtle);
  root.style.setProperty('--text-primary', def.palette.textPrimary);
  root.style.setProperty('--text-muted', def.palette.textMuted);
  root.style.setProperty('--accent', def.palette.accent);
  root.style.setProperty('--accent-fg', def.palette.accentFg);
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

import { getThemeDefinition, type ThemeId } from './themes';
import type { SceneId } from './scenicThemes';

/**
 * Puts a scenic theme's drawing behind the library (.folio-scene in index.css).
 *
 * The drawing is kept on this device once made and is there again before the first paint
 * (index.html puts it up with the start picture). The file with all the drawings is only
 * loaded for a new choice of theme, after an update, and by the theme picker.
 */
const KEY = 'folio-scene-v1';

interface KeptScene {
  id: string;
  /** The version of the app that drew it. */
  v: string;
  css: string;
}

const appVersion = () =>
  document.querySelector<HTMLScriptElement>('script[type=module][src]')?.getAttribute('src') ?? '';

let wanted: ThemeId = 'system';

function show(scene: KeptScene | null): void {
  const root = document.documentElement;
  let style = document.getElementById('folio-scene');
  if (!scene) {
    root.removeAttribute('data-scene');
    style?.remove();
    return;
  }
  if (!style) {
    style = document.createElement('style');
    style.id = 'folio-scene';
    document.head.appendChild(style);
  }
  if (style.textContent !== scene.css) style.textContent = scene.css;
  if (root.getAttribute('data-scene') !== scene.id) root.setAttribute('data-scene', scene.id);
}

function kept(id: ThemeId): KeptScene | null {
  try {
    const scene = JSON.parse(localStorage.getItem(KEY) ?? 'null') as KeptScene | null;
    return scene?.id === id ? scene : null;
  } catch {
    return null;
  }
}

export function applySceneToDocument(themeId: ThemeId): void {
  wanted = themeId;
  const before = getThemeDefinition(themeId)?.category ? kept(themeId) : null;
  show(before);
  if (!getThemeDefinition(themeId)?.category || before?.v === appVersion()) return;
  void import('./scenes')
    .then(({ sceneImage }) => {
      // Someone tapping through themes: only the last one counts.
      if (wanted !== themeId) return;
      const css = `.folio-scene{background-image:${sceneImage(themeId as SceneId)}}`;
      const scene: KeptScene = { id: themeId, v: appVersion(), css };
      show(scene);
      localStorage.setItem(KEY, JSON.stringify(scene));
    })
    // Offline before the drawings were ever loaded, or no room to keep one: the colors still
    // apply, and the next start tries again.
    .catch(() => undefined);
}

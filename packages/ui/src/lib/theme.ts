import {Monitor, Moon, Sun} from 'lucide-react';
import {type ElementType, useSyncExternalStore} from 'react';

import {THEME_KEY} from './theme-script';

/** What someone picked. `system` follows the device, and is what everyone has until they pick. */
export type ThemePreference = 'system' | 'light' | 'dark';

export const THEME_OPTIONS = [
  {value: 'system', label: 'System', icon: Monitor},
  {value: 'light', label: 'Light', icon: Sun},
  {value: 'dark', label: 'Dark', icon: Moon},
] as const satisfies readonly {value: ThemePreference; label: string; icon: ElementType}[];

const CHANGE_EVENT = 'plunk:theme-changed';

/** The choice when the browser refuses to store it. Lasts until the page is reloaded. */
let unsaved: ThemePreference | undefined;

export function getThemePreference(): ThemePreference {
  if (unsaved) return unsaved;
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch {
    return 'system';
  }
}

function resolveDark(): boolean {
  if (document.documentElement.dataset.themeLocked) return false;
  const preference = getThemePreference();
  return preference === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : preference === 'dark';
}

function paint(dark: boolean) {
  document.documentElement.classList.toggle('dark', dark);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][data-dark]');
  if (meta) meta.content = (dark ? meta.dataset.dark : meta.dataset.light) ?? meta.content;
}

/** Brings the page in line with the preference, all at once. */
function applyTheme() {
  const root = document.documentElement;
  const dark = resolveDark();
  if (root.classList.contains('dark') !== dark) {
    root.classList.add('theme-switching');
    paint(dark);
    // Two frames: the new colours have to be on screen before transitions come back.
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function setThemePreference(preference: ThemePreference) {
  try {
    if (preference === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, preference);
    unsaved = undefined;
  } catch {
    unsaved = preference;
  }
  applyTheme();
}

/**
 * Follows the device while the preference is `system`, and a choice made in another tab. A page the browser
 * brings back from its cache missed both, so it is checked when it is shown. Runs once per app; returns its
 * cleanup.
 */
export function watchTheme(): () => void {
  // The head script has run, but a framework that rebuilds <html>, as Next does for a 404, drops its class.
  paint(resolveDark());

  const device = matchMedia('(prefers-color-scheme: dark)');
  const onStorage = (event: StorageEvent) => {
    // No key: the other tab cleared everything.
    if (event.key === THEME_KEY || event.key === null) applyTheme();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') applyTheme();
  };
  device.addEventListener('change', applyTheme);
  window.addEventListener('storage', onStorage);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    device.removeEventListener('change', applyTheme);
    window.removeEventListener('storage', onStorage);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback);
  return () => window.removeEventListener(CHANGE_EVENT, callback);
}

/** The preference, or `undefined` during the server render, when it can't be known. */
export function useThemePreference(): ThemePreference | undefined {
  return useSyncExternalStore(subscribe, getThemePreference, () => undefined);
}

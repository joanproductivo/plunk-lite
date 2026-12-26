import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {THEME_KEY, themeScript} from '../theme-script.js';

const LIGHT_PATHS = ['unsubscribe', 'subscribe', 'manage', 'confirm', 'opt-out'];

/** A page with a theme-color, a device that prefers light or dark, and a storage that can be blocked. */
function stubPage({prefersDark = false, pathname = '/', blocked = false} = {}) {
  const store = new Map<string, string>();
  const classes = new Set<string>();
  const dataset: Record<string, string> = {};
  const meta = {content: '#ffffff', dataset: {light: '#ffffff', dark: '#1e1e1e'}};
  const device = Object.assign(new EventTarget(), {matches: prefersDark});
  const page = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    documentElement: {
      dataset,
      classList: {
        contains: (name: string) => classes.has(name),
        add: (name: string) => classes.add(name),
        remove: (name: string) => classes.delete(name),
        toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
      },
    },
    querySelector: () => meta,
  });
  const refuse = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };

  vi.stubGlobal('location', {pathname});
  vi.stubGlobal('matchMedia', () => device);
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback());
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', page);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (blocked ? refuse() : (store.get(key) ?? null)),
    setItem: (key: string, value: string) => (blocked ? refuse() : store.set(key, value)),
    removeItem: (key: string) => (blocked ? refuse() : store.delete(key)),
  });

  return {
    store,
    unblock: () => {
      blocked = false;
    },
    themeColor: () => meta.content,
    isDark: () => classes.has('dark'),
    isLocked: () => dataset.themeLocked === 'light',
    setDevice: (dark: boolean) => {
      device.matches = dark;
      device.dispatchEvent(new Event('change'));
    },
    /** What the browser tells this tab when another one changes the storage. */
    fromOtherTab: (value: string | null, key: string | null = THEME_KEY) => {
      if (value === null) store.delete(THEME_KEY);
      else store.set(THEME_KEY, value);
      window.dispatchEvent(Object.assign(new Event('storage'), {key}));
    },
    show: () => page.dispatchEvent(new Event('visibilitychange')),
  };
}

// The choice that could not be saved lives in the module, so each test starts with a new one.
let theme: typeof import('../theme.js');
beforeEach(async () => {
  vi.resetModules();
  theme = await import('../theme.js');
});
afterEach(() => vi.unstubAllGlobals());

describe('setThemePreference', () => {
  it.each([
    ['dark', false, true],
    ['light', true, false],
  ] as const)('saves %s and puts it above the device', (preference, prefersDark, dark) => {
    const page = stubPage({prefersDark});
    theme.setThemePreference(preference);
    expect(page.store.get(THEME_KEY)).toBe(preference);
    expect(theme.getThemePreference()).toBe(preference);
    expect(page.isDark()).toBe(dark);
  });

  it('forgets the choice for system, and follows the device again', () => {
    const page = stubPage({prefersDark: true});
    theme.setThemePreference('light');
    theme.setThemePreference('system');
    expect(page.store.size).toBe(0);
    expect(theme.getThemePreference()).toBe('system');
    expect(page.isDark()).toBe(true);
  });

  it('keeps the choice for the visit when the storage is blocked', () => {
    const page = stubPage({blocked: true});
    expect(theme.getThemePreference()).toBe('system');
    theme.setThemePreference('dark');
    expect(theme.getThemePreference()).toBe('dark');
    expect(page.isDark()).toBe(true);
    theme.setThemePreference('system');
    expect(page.isDark()).toBe(false);
  });

  it('goes back to the storage once it takes a choice again', () => {
    const page = stubPage({blocked: true});
    theme.watchTheme();
    theme.setThemePreference('dark');
    page.unblock();
    theme.setThemePreference('light');
    expect(theme.getThemePreference()).toBe('light');
    page.fromOtherTab('dark');
    expect(theme.getThemePreference()).toBe('dark');
  });

  it('changes the browser bar with the page', () => {
    const page = stubPage();
    theme.setThemePreference('dark');
    expect(page.themeColor()).toBe('#1e1e1e');
    theme.setThemePreference('light');
    expect(page.themeColor()).toBe('#ffffff');
  });
});

describe('watchTheme', () => {
  it('follows the device only while nobody has chosen', () => {
    const page = stubPage();
    theme.watchTheme();
    page.setDevice(true);
    expect(page.isDark()).toBe(true);
    theme.setThemePreference('light');
    page.setDevice(false);
    page.setDevice(true);
    expect(page.isDark()).toBe(false);
  });

  it('picks up a choice made in another tab, and another tab clearing everything', () => {
    const page = stubPage();
    theme.watchTheme();
    page.fromOtherTab('dark');
    expect(page.isDark()).toBe(true);
    page.fromOtherTab(null, null);
    expect(page.isDark()).toBe(false);
  });

  it('checks again when a page kept in the background is shown', () => {
    const page = stubPage();
    theme.watchTheme();
    page.store.set(THEME_KEY, 'dark');
    page.show();
    expect(page.isDark()).toBe(true);
  });

  it('stops watching when it is cleaned up', () => {
    const page = stubPage();
    theme.watchTheme()();
    page.setDevice(true);
    page.fromOtherTab('dark');
    page.show();
    expect(page.isDark()).toBe(false);
  });

  it('leaves an always-light page light', () => {
    const page = stubPage({pathname: '/confirm', prefersDark: true});
    new Function(themeScript(LIGHT_PATHS))();
    theme.watchTheme();
    page.fromOtherTab('dark');
    expect(page.isDark()).toBe(false);
  });
});

describe('themeScript', () => {
  const run = () => new Function(themeScript(LIGHT_PATHS))();

  it.each([
    [undefined, true, true],
    [undefined, false, false],
    ['light', true, false],
    ['dark', false, true],
    ['nonsense', true, true],
  ])('with %s saved and a device that prefers dark: %s, dark is %s', (saved, prefersDark, dark) => {
    const page = stubPage({prefersDark});
    if (saved) page.store.set(THEME_KEY, saved);
    run();
    expect(page.isDark()).toBe(dark);
    expect(page.themeColor()).toBe(dark ? '#1e1e1e' : '#ffffff');
  });

  it('follows the device when the storage is blocked', () => {
    const page = stubPage({prefersDark: true, blocked: true});
    run();
    expect(page.isDark()).toBe(true);
  });

  it.each(['/unsubscribe/1', '/subscribe/1', '/manage/1', '/confirm', '/opt-out/1'])(
    'keeps %s light, whatever was chosen',
    pathname => {
      const page = stubPage({prefersDark: true, pathname});
      page.store.set(THEME_KEY, 'dark');
      run();
      expect(page.isDark()).toBe(false);
      expect(page.isLocked()).toBe(true);
    },
  );
});

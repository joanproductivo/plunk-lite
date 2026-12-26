/**
 * Where the choice is kept: `light` or `dark`; nothing means `system`. In localStorage rather than Plunk's
 * cookie, because the dashboard is the only app here and a cookie on the parent domain would travel to
 * every other site on it (Plunk Lite).
 */
export const THEME_KEY = 'plunk-theme';

/**
 * Sets the theme before the first paint, so a dark page never flashes white. Goes in <head> as an inline
 * script, which is why it is a string and repeats `resolveDark` in theme.ts. `lightPaths` are the first path
 * segments of pages that are always light. Storage can be blocked: the device decides then.
 */
export function themeScript(lightPaths: string[] = []): string {
  return `(function(){try{var r=document.documentElement;if(${JSON.stringify(lightPaths)}.indexOf(location.pathname.split('/')[1])>-1){r.dataset.themeLocked='light';return}var p=null;try{p=localStorage.getItem('${THEME_KEY}')}catch(e){}var d=p==='dark'||(p!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);r.classList.toggle('dark',d);var c=document.querySelector('meta[name="theme-color"][data-dark]');if(c&&d)c.content=c.dataset.dark}catch(e){}})()`;
}

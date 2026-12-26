/*
 * Colours that are picked in code (a step type, a branch, a syntax colour) and so can't come from a class. They
 * return the exact light value on a light page; `--tone-*` in globals.css shift them on a dark one.
 */

/** A saturated colour used for text, icons, lines and dots. */
export function ink(color: string): string {
  return `color-mix(in oklab, ${color} var(--tone-ink), #fff)`;
}

/** The same for syntax colours, which start much darker and need more lift to read. */
export function codeInk(color: string): string {
  return `color-mix(in oklab, ${color} var(--tone-code), #fff)`;
}

/** The pale fill behind an `ink`. On a dark page it is the surface, tinted with the colour itself. */
export function tint(color: string, light: string): string {
  return `color-mix(in oklab, ${light} var(--tone-tint), color-mix(in oklab, ${color} 22%, var(--color-white)))`;
}

/** Tailwind's colours as a browser writes them. Not `background-color`, nor a variable that ends in `color`. */
const THEME_COLOR = /(?<![\w-])color:\s*(?:ok)?(?:lab|lch)\([^)]*\);?/gi;

/**
 * Pasted HTML without the text colour of a dark page. Browsers copy the colour text has on screen, so a line
 * copied from the dashboard would reach the email in light grey on white. What the editor copies from itself
 * (`data-pm-slice`) keeps its colours.
 */
export function withoutThemeColors(html: string): string {
  return html.includes('data-pm-slice') ? html : html.replace(THEME_COLOR, '');
}

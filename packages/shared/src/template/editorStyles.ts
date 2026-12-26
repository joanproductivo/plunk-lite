import {detectCustomHtmlPatterns} from './emailDocument.js';
import {declarations} from './inlineStyle.js';

/**
 * Whether the editor writes this element's style itself, as one of its blocks. The browser rewrites
 * those styles as it saves them (a divider's comes back with `border-image: none`), so they are told
 * by their element: a button, a video, an image, a box, social links, or any rule.
 */
function isEditorBlock(tag: string, classes: string[]): boolean {
  const has = (name: string) => classes.includes(name);
  return (
    tag === 'hr' ||
    (tag === 'a' && (has('email-button') || has('email-video'))) ||
    (tag === 'img' && has('email-image')) ||
    (tag === 'div' && has('email-box')) ||
    (tag === 'p' && has('email-social'))
  );
}

/** Whether the editor keeps a declaration of any other element: a text's colour, an alignment */
function isKept(tag: string, property: string, value: string): boolean {
  switch (tag) {
    case 'span':
      // `background-color: initial` comes with some colours, and changes nothing
      return property === 'color' || (property === 'background-color' && /^(?:initial|transparent)$/i.test(value));
    case 'p':
    case 'h1':
    case 'h2':
    case 'h3':
      return property === 'text-align' && /^(?:left|center|right|justify)$/i.test(value);
    case 'a':
      // The link around an image, which has no class
      return property === 'text-decoration' && value.toLowerCase() === 'none';
    default:
      return false;
  }
}

const attribute = (attributes: string, name: string): string => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, 'i').exec(attributes);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? '';
};

function hasStyleTheEditorDrops(html: string): boolean {
  for (const [, name = '', attributes = ''] of html.matchAll(/<([a-z][a-z0-9]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)/gi)) {
    const style = attribute(attributes, 'style');
    if (!style) continue;

    const tag = name.toLowerCase();
    if (isEditorBlock(tag, attribute(attributes, 'class').split(/\s+/))) continue;
    if ([...declarations(style)].some(([property, value]) => !isKept(tag, property, value))) return true;
  }
  return false;
}

/**
 * Whether the visual editor would lose part of this HTML on opening it: what
 * `detectCustomHtmlPatterns` finds, or an inline style the editor drops (a paragraph's font size, a
 * list's margin). Only for choosing how to open an email: `detectCustomHtmlPatterns` also decides how
 * one is sent, and such an email still goes out with the standard layout.
 */
export function detectEditorCustomHtmlPatterns(html: string): boolean {
  return detectCustomHtmlPatterns(html) || hasStyleTheEditorDrops(html);
}

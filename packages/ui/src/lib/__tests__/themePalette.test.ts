import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';

import {expect, it} from 'vitest';

const ROOT = path.resolve(__dirname, '../../../../..');
const HUES =
  'red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone';
const TONE = `(?:(?:${HUES})-\\d{2,3}|white|black|hover|danger|on-danger)`;
const UTILITIES =
  'bg|text|border(?:-[trblxyse])?|divide|ring|ring-offset|outline|fill|stroke|from|via|to|placeholder|caret|accent|decoration|shadow';
const USED = new RegExp(`(?:(?<![\\w-])(?:${UTILITIES})-|var\\(--color-)(${TONE})(?![\\w-])`, 'g');

/** The same in both themes, on purpose: dots and marks that read on any ground, veils, and text on a red fill. */
const SAME_IN_BOTH = /-(400|500)$|^black$|^on-danger$/;

function sources(folder: string): string[] {
  return readdirSync(path.join(ROOT, folder), {recursive: true, encoding: 'utf8'})
    .filter(file => /\.tsx?$/.test(file) && !file.includes('__tests__'))
    .map(file => path.join(folder, file));
}

it('every colour used in the dashboard has a dark value', () => {
  const css = readFileSync(path.join(ROOT, 'packages/ui/src/theme.css'), 'utf8');
  const dark = /^\.dark \{(.*?)^\}/ms.exec(css)?.[1] ?? '';
  const defined = new Set([...dark.matchAll(/--color-([\w-]+):/g)].map(match => match[1]));

  const used = new Map<string, string>();
  for (const file of [...sources('apps/web/src'), ...sources('packages/ui/src')]) {
    for (const [, tone] of readFileSync(path.join(ROOT, file), 'utf8').matchAll(USED)) {
      if (tone && !used.has(tone)) used.set(tone, file);
    }
  }

  // Guards the test itself: an expression that stops matching would pass with nothing checked.
  expect(used.size).toBeGreaterThan(40);
  const missing = [...used].filter(([tone]) => !defined.has(tone) && !SAME_IN_BOTH.test(tone));
  expect(missing).toEqual([]);
});

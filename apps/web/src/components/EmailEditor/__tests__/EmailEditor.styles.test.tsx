// @vitest-environment happy-dom
import {
  BRAND_DEFAULTS,
  BUTTON_DEFAULTS,
  buttonStyle,
  detectEditorCustomHtmlPatterns,
  joinEmailMarkers,
  socialBlockHtml,
  splitEmailMarkers,
  videoImageStyle,
} from '@plunk/shared';
import type {Editor} from '@tiptap/core';
import {act, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {EmailEditor} from '../EmailEditor';

/** An inline style the visual editor drops opens the email as HTML; its own blocks don't. */
(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../../lib/contexts/ActiveProjectProvider', () => ({
  useActiveProject: () => ({activeProject: {id: 'project-1'}}),
}));
vi.mock('../../../lib/hooks/useContacts', () => ({
  useContactFields: () => ({fields: [], fieldDetails: []}),
  useContacts: () => ({contacts: []}),
  useSegmentContacts: () => ({contacts: []}),
}));
vi.mock('../../../lib/hooks/useConfig', () => ({useConfig: () => ({data: undefined})}));
vi.mock('../../../lib/hooks/useTemplateValidation', () => ({
  useTemplateValidation: () => null,
  useTemplateFieldWarnings: () => [],
}));

/** One of each of the editor's blocks, and of the styles it writes */
const BLOCKS = [
  '<h2 style="text-align: center;">Hello <span style="color: #ff0000;">you</span></h2>',
  `<p style="text-align: center"><a class="email-button" href="https://example.com" style="${buttonStyle(BUTTON_DEFAULTS)}">Buy</a></p>`,
  '<hr style="border-width: 2px 0px 0px; border-style: solid; border-color: #ff0000; margin: 8px 0px;">',
  '<hr class="email-spacer" style="height: 32px;">',
  `<p style="text-align: center;"><a class="email-video" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ" style="text-decoration: none;"><img class="email-image" src="https://example.com/v.png" alt="Play" style="${videoImageStyle('medium')}"></a></p>`,
  '<p style="text-align: center"><a href="https://example.com" style="text-decoration: none;"><img class="email-image" src="https://example.com/a.png" style="display: block; margin-left: auto; margin-right: auto; border: 0px"></a></p>',
  '<div class="email-box" style="background-color: #f3f4f6; color: #222222;"><p>In a box</p></div>',
  socialBlockHtml(
    [{network: 'instagram', url: 'https://example.com/me', icon: 'https://example.com/i.png'}],
    'medium',
    'center',
  ),
  '<ul><li><p>One</p></li></ul>',
].join('');

let root: Root;
let container: HTMLDivElement;
let value = '';

function Page({initial}: {initial: string}) {
  const [current, set] = useState(joinEmailMarkers({preheader: '', brand: BRAND_DEFAULTS, body: initial}));
  return (
    <EmailEditor
      value={current}
      onChange={next => {
        value = next;
        set(next);
      }}
    />
  );
}

async function open(initial: string) {
  await act(async () => {
    root.render(
      <SWRConfig
        value={{
          fetcher: () => Promise.resolve({...BRAND_DEFAULTS, button: BUTTON_DEFAULTS}),
          provider: () => new Map(),
          dedupingInterval: 0,
        }}
      >
        <Page initial={initial} />
      </SWRConfig>,
    );
  });
  await act(async () => undefined);
}

const visual = () => document.querySelector('.ProseMirror') as unknown as {editor: Editor} | null;
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(element => element.textContent?.trim() === label)!;
const click = (label: string) =>
  act(async () => {
    button(label).dispatchEvent(new MouseEvent('click', {bubbles: true}));
  });

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  value = '';
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.replaceChildren();
});

describe('EmailEditor and inline styles', () => {
  it('opens an email with all its blocks in the visual editor, also once saved by it', async () => {
    await open(BLOCKS);
    expect(visual()).not.toBeNull();

    await act(async () => visual()!.editor.commands.insertContentAt(0, '<p>New</p>'));
    const saved = splitEmailMarkers(value).body;
    for (const name of [
      'email-button',
      'email-spacer',
      'email-video',
      'email-box',
      'email-social',
      'email-image',
      '<hr style',
    ]) {
      expect(saved).toContain(name);
    }
    expect(detectEditorCustomHtmlPatterns(saved)).toBe(false);
  });

  it('opens as HTML an email with a style it would lose, and asks before going to visual', async () => {
    const html = '<p style="font-size: 20px">Big</p>';
    await open(html);
    expect(visual()).toBeNull();

    await click('Visual');
    expect(document.body.textContent).toContain('Switch to the visual editor?');
    await click('Switch anyway');

    await vi.waitFor(() => expect(visual()).not.toBeNull());
    expect(visual()!.editor.getHTML()).toBe('<p>Big</p>');
  });
});

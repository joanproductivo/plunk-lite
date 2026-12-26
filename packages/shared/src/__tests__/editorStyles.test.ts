import {describe, expect, it} from 'vitest';

import {detectCustomHtmlPatterns, detectEditorCustomHtmlPatterns} from '../template/index.js';

/** Which emails open as HTML, because the visual editor would lose part of them */
describe('detectEditorCustomHtmlPatterns', () => {
  it.each([
    ['a font size on a paragraph', '<p style="font-size: 20px">Hi</p>'],
    ['a margin beside an alignment', '<p style="text-align: center; margin: 0">Hi</p>'],
    ['a style in single quotes', "<h2 class='prose' style='letter-spacing: 1px'>Hi</h2>"],
    ['a style without quotes', '<li style=color:red>Hi</li>'],
    ['a coloured list', '<ul style="color: red"><li>Hi</li></ul>'],
    ['a background on a text', '<span style="color: red; background-color: yellow">Hi</span>'],
    ['a coloured link', '<a href="https://example.com" style="color: red">Hi</a>'],
    ['an image of its own', '<img src="https://example.com/a.png" style="width: 50%">'],
    ['an alignment the editor does not have', '<p style="text-align: start">Hi</p>'],
    ['a style after a > in another attribute', '<p title="a > b" style="margin: 0">Hi</p>'],
    ['a level 4 heading', '<h4 style="text-align: center">Hi</h4>'],
  ])('is true for %s, which is still sent with the standard layout', (_, html) => {
    expect(detectEditorCustomHtmlPatterns(html)).toBe(true);
    expect(detectCustomHtmlPatterns(html)).toBe(false);
  });

  it.each([
    ['nothing', ''],
    ['plain text', '<h1>Hi</h1><p>There, <strong>you</strong></p>'],
    ['a colour', '<p><span style="color: rgb(255, 0, 0); background-color: initial;">Hi</span></p>'],
    ['an alignment', '<h3 style="text-align: right">Hi</h3>'],
    ['the link of an image', '<a href="https://example.com" style="text-decoration: none;"><img src="a.png"></a>'],
    // As Chromium saves them
    ['a divider', '<hr style="border-width: 2px 0px 0px; border-style: solid; border-image: none; margin: 8px 0px;">'],
    ['an image', '<img class="email-image" src="a.png" style="display: block; margin-left: auto; border: 0px;">'],
    ['a text that names a style', '<p>Use style="margin: 0" there</p>'],
  ])('is false for %s', (_, html) => {
    expect(detectEditorCustomHtmlPatterns(html)).toBe(false);
  });

  it('is true for what is sent as it is', () => {
    expect(detectEditorCustomHtmlPatterns('<table><tr><td>Hi</td></tr></table>')).toBe(true);
  });
});

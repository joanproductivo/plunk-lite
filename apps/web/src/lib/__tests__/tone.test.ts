import {describe, expect, it} from 'vitest';

import {withoutThemeColors} from '../tone';

describe('withoutThemeColors', () => {
  it('drops the text colour a dark page leaves in copied text', () => {
    const copied =
      '<p style="margin: 0px; color: lab(90.14 0.0000298 -0.0000119); font-weight: 700;">Hola <span style="color: oklch(0.8 0.1 20)">x</span></p>';
    expect(withoutThemeColors(copied)).toBe(
      '<p style="margin: 0px;  font-weight: 700;">Hola <span style="">x</span></p>',
    );
  });

  it('leaves other declarations and the colours of other apps', () => {
    const html =
      '<p style="background-color: lab(20 0 0); --tw-ring-offset-color: lab(11% 0 0); color: rgb(200, 0, 0);">x</p>';
    expect(withoutThemeColors(html)).toBe(html);
  });

  it('leaves what the editor copied from itself', () => {
    const html = '<p data-pm-slice="1 1 []"><span style="color: lab(50 60 40)">x</span></p>';
    expect(withoutThemeColors(html)).toBe(html);
  });
});

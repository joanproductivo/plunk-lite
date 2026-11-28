import {describe, expect, it} from 'vitest';

import {storable} from '../storable';

const HIGH = '\ud83d';
const LOW = '\ude00';

/** Plunk Lite: a text Postgres can store after cutting it short */
describe('storable', () => {
  it.each([
    {where: 'at the end', text: `abc${HIGH}`, expected: 'abc\ufffd'},
    {where: 'at the start', text: `${LOW}abc`, expected: '\ufffdabc'},
    {where: 'in the middle', text: `ab${HIGH}c`, expected: 'ab\ufffdc'},
  ])('replaces half of a pair $where', ({text, expected}) => {
    expect(storable(text)).toBe(expected);
  });

  it('replaces each NUL', () => {
    expect(storable('a\u0000b\u0000')).toBe('a\ufffdb\ufffd');
  });

  it('leaves a whole emoji and plain text as they are', () => {
    expect(storable(`a${HIGH}${LOW}b`)).toBe('a😀b');
    expect(storable('plain text')).toBe('plain text');
  });
});

import {describe, expect, it} from 'vitest';

import {ActionSchemas, EMAIL_ADDRESS_MAX, hasEmailShape} from '../index.js';

// An address of `length` characters on x.com
const addressOf = (length: number) => `${'a'.repeat(length - '@x.com'.length)}@x.com`;

describe('hasEmailShape (Plunk Lite)', () => {
  it('takes an ASCII address with one @ and a dot in its domain', () => {
    for (const email of [
      'ana@x.com',
      'ana@sub.x.co.uk',
      'ana+tag@x.com',
      "o'brien@x.com",
      'ana!#$%&*=?^`{|}~/-_@x.com',
      'ana@x..y',
      // An international domain, written as SES needs it
      'ana@xn--and-6ma2c.es',
      addressOf(EMAIL_ADDRESS_MAX),
    ]) {
      expect(hasEmailShape(email), email).toBe(true);
    }
  });

  it('refuses a text without that shape', () => {
    for (const email of [
      '',
      'ana',
      'ana@',
      '@x.com',
      'ana@@x.com',
      'ana@@x',
      'a@shop.org@x.com',
      'ana@localhost',
      'ana@x.',
      'ana@.x',
      'ana@.',
    ]) {
      expect(hasEmailShape(email), email).toBe(false);
    }
  });

  it('refuses spaces, control characters and anything that is not ASCII', () => {
    for (const email of [
      'ana @x.com',
      'ana\t@x.com',
      'ana@x.com\n',
      'ana\u00a0@x.com',
      'ana\u202f@x.com',
      'ana\ufeff@x.com',
      'ana\u0000@x.com',
      'ana\u007f@x.com',
      'ana\u0085@x.com',
      'ana\u009b@x.com',
      'ana\u200b@x.com',
      'ana\u2060@x.com',
      'ana\u202e@x.com',
      'ana\u2066@x.com',
      'ana\u061c@x.com',
      'ana\u180e@x.com',
      'ana\u3164@x.com',
      '\ud800@x.com',
      'jos\u00e9@correo.es',
      'ana@\u00f1and\u00fa.es',
      '\u7528\u6237@\u4f8b\u5b50.\u5e7f\u544a',
      '\ud83d\ude00@x.com',
    ]) {
      expect(hasEmailShape(email), JSON.stringify(email)).toBe(false);
    }
  });

  it('refuses the specials of RFC 5322, which would split or quote a To header', () => {
    for (const email of [
      'a,b@x.com',
      'a;b@x.com',
      'a:b@x.com',
      '<ana@x.com>',
      '"a"@x.com',
      'a(b)@x.com',
      'a\\b@x.com',
      'ana@[1.2.3.4]',
    ]) {
      expect(hasEmailShape(email), email).toBe(false);
    }
  });

  it(`refuses an address longer than ${EMAIL_ADDRESS_MAX} characters`, () => {
    expect(hasEmailShape(addressOf(EMAIL_ADDRESS_MAX + 1))).toBe(false);
  });

  it('returns at once over a long text, as the length is checked first', () => {
    // About 14 s for the pattern the import used, /^[^\s@]+@[^\s@]+\.[^\s@]+$/. Past the length the
    // rest is never reached; it is linear anyway, as it looks at one character at a time.
    const adversarial = `a@${'b.'.repeat(100_000)} x`;
    const start = performance.now();
    expect(hasEmailShape(adversarial)).toBe(false);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe('the common email schema (Plunk Lite)', () => {
  it(`takes no address longer than ${EMAIL_ADDRESS_MAX} characters`, () => {
    const base = {event: 'signup', email: addressOf(EMAIL_ADDRESS_MAX)};
    expect(ActionSchemas.track.safeParse(base).success).toBe(true);
    expect(ActionSchemas.track.safeParse({...base, email: addressOf(EMAIL_ADDRESS_MAX + 1)}).success).toBe(false);
    expect(
      ActionSchemas.send.safeParse({to: addressOf(EMAIL_ADDRESS_MAX + 1), subject: 'Hi', body: 'Hi'}).success,
    ).toBe(false);
  });
});

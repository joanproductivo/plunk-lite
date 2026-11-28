import {describe, expect, it} from 'vitest';

import {parseEmails} from '../ContactPicker';

describe('parseEmails (Plunk Lite)', () => {
  it('keeps only what the API would create a contact for, trimmed and in lower case', () => {
    const pasted = [
      'jos\u00e9@correo.es, <ana@x.com>',
      `a(b)@x.com; ${'a'.repeat(249)}@x.com`,
      'ana@x, Ok@Example.com ',
    ].join('\n');

    expect(parseEmails(pasted)).toEqual(['ok@example.com']);
  });
});

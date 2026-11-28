import {describe, expect, it} from 'vitest';
import {z} from 'zod';

import {fieldErrorsOf, REPORTED_FIELD_ERRORS_MAX, REPORTED_FIELD_TEXT_MAX} from '../index';

/** Plunk Lite: the field errors a validation failure answers and logs */
describe('fieldErrorsOf', () => {
  it('lists each failure with its path, message, code and what was received', () => {
    const result = z.object({email: z.string().email(), age: z.number()}).safeParse({email: 'x', age: '3'});

    expect(fieldErrorsOf((result as z.SafeParseError<unknown>).error)).toEqual([
      {field: 'email', message: 'Invalid email', code: 'invalid_string', received: undefined},
      {field: 'age', message: 'Expected number, received string', code: 'invalid_type', received: 'string'},
    ]);
  });

  it(`lists the first ${REPORTED_FIELD_ERRORS_MAX} of a failure in many places`, () => {
    const result = z.array(z.string()).safeParse(Array(1000).fill(0));
    const error = (result as z.SafeParseError<unknown>).error;

    expect(error.errors).toHaveLength(1000);
    expect(fieldErrorsOf(error)).toHaveLength(REPORTED_FIELD_ERRORS_MAX);
    expect(fieldErrorsOf(error)[0]).toMatchObject({field: '0', code: 'invalid_type'});
  });

  it(`cuts each field and message to ${REPORTED_FIELD_TEXT_MAX} characters`, () => {
    const key = 'k'.repeat(100_000);
    const result = z.record(z.enum(['a', 'b'])).safeParse({[key]: 'x'.repeat(100_000)});

    const [listed] = fieldErrorsOf((result as z.SafeParseError<unknown>).error);

    expect(listed!.field).toBe(`${key.slice(0, REPORTED_FIELD_TEXT_MAX)}…`);
    expect(listed!.message.length).toBe(REPORTED_FIELD_TEXT_MAX + 1);
  });
});

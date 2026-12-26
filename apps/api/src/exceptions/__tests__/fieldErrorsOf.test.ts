import {describe, expect, it} from 'vitest';
import {z} from 'zod';

import {fieldErrorsOf, REPORTED_FIELD_ERRORS_MAX, REPORTED_FIELD_TEXT_MAX} from '../index';

/** Plunk Lite: the field errors a validation failure answers and logs */
describe('fieldErrorsOf', () => {
  it('lists each failure with its path, message and code', () => {
    const result = z.object({email: z.string().email(), age: z.number()}).safeParse({email: 'x', age: '3'});

    expect(fieldErrorsOf(result.error!.issues)).toEqual([
      {field: 'email', message: 'Invalid email address', code: 'invalid_format'},
      {field: 'age', message: 'Invalid input: expected number, received string', code: 'invalid_type'},
    ]);
  });

  it(`lists the first ${REPORTED_FIELD_ERRORS_MAX} of a failure in many places`, () => {
    const result = z.array(z.string()).safeParse(Array(1000).fill(0));
    const {issues} = result.error!;

    expect(issues).toHaveLength(1000);
    expect(fieldErrorsOf(issues)).toHaveLength(REPORTED_FIELD_ERRORS_MAX);
    expect(fieldErrorsOf(issues)[0]).toMatchObject({field: '0', code: 'invalid_type'});
  });

  it(`cuts each field and message to ${REPORTED_FIELD_TEXT_MAX} characters`, () => {
    const key = 'k'.repeat(100_000);
    // A strict object repeats in its message, whole, the key it does not know
    const result = z.record(z.string(), z.object({}).strict()).safeParse({[key]: {[key]: 1}});

    const [listed] = fieldErrorsOf(result.error!.issues);

    expect(result.error!.issues[0]!.message.length).toBeGreaterThan(key.length);
    expect(listed!.field).toBe(`${key.slice(0, REPORTED_FIELD_TEXT_MAX)}…`);
    expect(listed!.message.length).toBe(REPORTED_FIELD_TEXT_MAX + 1);
  });
});

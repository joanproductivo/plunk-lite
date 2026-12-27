import {DomainSchemas} from '@plunk/shared';
import {describe, expect, it} from 'vitest';
import {ZodError} from 'zod';

import {HttpException, isZodError} from '../index';

describe('isZodError', () => {
  it('recognises a validation error from @plunk/shared', () => {
    const {error} = DomainSchemas.create.safeParse({domain: 'example.com'});

    expect(isZodError(error)).toBe(true);
  });

  it('recognises one from another copy of zod', () => {
    // What another copy throws: the same name and shape, of a class of its own
    class OtherZodError extends Error {
      name = 'ZodError';
      issues = [{code: 'invalid_type', path: ['name'], message: 'Invalid input'}];
    }
    const error = new OtherZodError();

    expect(error).not.toBeInstanceOf(ZodError);
    expect(isZodError(error)).toBe(true);
  });

  it('leaves other errors alone', () => {
    expect(isZodError(new HttpException(400, 'Bad'))).toBe(false);
    expect(isZodError(new TypeError('x'))).toBe(false);
    expect(isZodError({name: 'ZodError', issues: []})).toBe(false);
  });
});

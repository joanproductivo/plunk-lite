import {zodResolver} from '@hookform/resolvers/zod';
import {BillingLimitSchemas} from '@plunk/shared';
import {describe, expect, it} from 'vitest';

/**
 * Plunk Lite: what the billing limits form makes of what is typed in it. The form is hidden without
 * billing, so nobody sees it on a self-hosted installation.
 */
describe('the billing limits form', () => {
  const none = {workflows: null, campaigns: null, transactional: null, inbound: null};
  const resolve = (values: Partial<Record<keyof typeof none, string | null>>) =>
    zodResolver(BillingLimitSchemas.update)({...none, ...values}, undefined, {
      fields: {},
      shouldUseNativeValidation: false,
    });

  it('turns what is typed into numbers, and an empty field into no limit', async () => {
    expect(await resolve({workflows: '500'})).toEqual({values: {...none, workflows: 500}, errors: {}});
    expect(await resolve({})).toEqual({values: none, errors: {}});
  });

  it.each(['', '0', '-1', '1.5', 'x', '1e30', '9007199254740993'])('says what to enter instead of %j', async typed => {
    expect(await resolve({campaigns: typed})).toEqual({
      values: {},
      errors: {campaigns: expect.objectContaining({message: 'Enter a whole number above 0'})},
    });
  });
});

import {randomUUID} from 'node:crypto';

import {describe, expect, it} from 'vitest';
import {z} from 'zod';

import {
  ActionSchemas,
  ALERT_RECIPIENTS_MAX,
  AlertSchemas,
  boundedArray,
  ContactSchemas,
  SEND_MAX_RECIPIENTS,
} from '../schemas/index.js';

/**
 * Plunk Lite: zod 3 checks every item of an array even past `.max()`, with an issue for each one that
 * fails, so a long list of failing items cost the api hundreds of MB (GHSA-mrhx-c7xc-m3w5)
 */
describe('boundedArray', () => {
  const uuid = z.string().uuid();
  const issues = (result: z.SafeParseReturnType<unknown, unknown>) => (result.success ? [] : result.error.issues);

  it('checks a list past its maximum as z.array would check its first items, one past the maximum', () => {
    const long = Array(100_000).fill(0);

    const result = boundedArray(uuid, 1000).safeParse(long);

    expect(issues(result)).toHaveLength(1002);
    expect(issues(result)[0]).toMatchObject({code: 'too_big', maximum: 1000, path: []});
    expect(issues(result)).toEqual(issues(z.array(uuid).max(1000).safeParse(long.slice(0, 1001))));
  });

  it('behaves as z.array up to one item past its maximum', () => {
    const lists = [[], [randomUUID()], [0, 'not-an-id', randomUUID()], Array(11).fill(randomUUID()), Array(11).fill(0)];

    for (const list of lists) {
      const bounded = boundedArray(uuid, 10, {min: 1}).safeParse(list);
      const plain = z.array(uuid).min(1).max(10).safeParse(list);
      expect([bounded.success, bounded.data, issues(bounded)]).toEqual([plain.success, plain.data, issues(plain)]);
    }
    for (const value of ['x', 5, {}, null]) {
      expect(issues(boundedArray(uuid, 10).safeParse(value))).toEqual(issues(z.array(uuid).max(10).safeParse(value)));
    }
  });

  it('keeps a message of its own for the maximum', () => {
    const tooMany = Array(ALERT_RECIPIENTS_MAX + 1).fill('ana@example.com');

    expect(issues(AlertSchemas.settings.safeParse({recipients: tooMany}))).toEqual([
      expect.objectContaining({path: ['recipients'], message: `At most ${ALERT_RECIPIENTS_MAX} addresses`}),
    ]);
  });

  it('keeps the issues of a bulk action on a million failing ids to about a thousand', () => {
    const result = ContactSchemas.bulkAction.safeParse({mode: 'ids', contactIds: Array(1_000_000).fill(0)});

    expect(issues(result).length).toBeLessThanOrEqual(1002);
  });

  it('checks /v1/send recipients and attachments as before, however many there are', () => {
    const send = {to: 'ana@example.com', subject: 'Hi', body: '<p>Hi</p>'};

    // The send's own checks look at its attachments only once each one is valid
    for (const count of [11, 100_000]) {
      const result = ActionSchemas.send.safeParse({...send, attachments: Array(count).fill(null)});
      expect(issues(result).length).toBeLessThanOrEqual(12);
    }
    expect(
      JSON.stringify(issues(ActionSchemas.send.safeParse({...send, to: Array(100_000).fill({})}))).length,
    ).toBeLessThan(100_000);
    const recipients = Array.from({length: SEND_MAX_RECIPIENTS}, (_, i) => ({email: `ana${i}@example.com`}));
    expect(ActionSchemas.send.parse({...send, to: recipients}).to).toEqual(recipients);
  });
});

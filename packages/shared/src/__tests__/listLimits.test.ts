import {describe, expect, it} from 'vitest';
import type {z} from 'zod';

import {
  ActionSchemas,
  ALERT_RECIPIENTS_MAX,
  AlertSchemas,
  CampaignSchemas,
  ContactSchemas,
  SEND_MAX_RECIPIENTS,
  SegmentSchemas,
  TemplateSchemas,
  WorkflowSchemas,
  WorkflowStepConfigSchemas,
} from '../schemas/index.js';

/**
 * Plunk Lite: a list with a maximum is turned away for its length alone, however many of its items
 * fail. zod before 4.6.6 checks every item even past `.max()`, with an issue for each one that fails
 * (GHSA-mrhx-c7xc-m3w5): a list of a few MB cost the api hundreds of MB. This fails if zod goes back.
 */
describe('lists with a maximum', () => {
  const issues = (result: z.ZodSafeParseResult<unknown>) => (result.success ? [] : result.error.issues);
  const MANY = Array(1_000_000).fill(0);
  const send = {to: 'ana@example.com', subject: 'Hi', body: '<p>Hi</p>'};
  const updateContact = WorkflowStepConfigSchemas.updateContact;

  it.each([
    ['the ids of a bulk action', () => ContactSchemas.bulkAction.safeParse({mode: 'ids', contactIds: MANY})],
    ['the exceptions of a bulk action', () => ContactSchemas.bulkAction.safeParse({mode: 'query', excludeIds: MANY})],
    ['the addresses of a lookup', () => ContactSchemas.lookup.safeParse({emails: MANY})],
    ['the segments of a bulk update', () => SegmentSchemas.bulkUpdate.safeParse({ids: MANY})],
    ['the members of a segment', () => SegmentSchemas.members.safeParse({emails: MANY})],
    ['the templates of a bulk update', () => TemplateSchemas.bulkUpdate.safeParse({ids: MANY})],
    ['the workflows of a bulk update', () => WorkflowSchemas.bulkUpdate.safeParse({ids: MANY})],
    ['the campaigns of a bulk update', () => CampaignSchemas.bulkUpdate.safeParse({ids: MANY})],
    ['the segments a campaign leaves out', () => CampaignSchemas.update.safeParse({excludedSegmentIds: MANY})],
    ['the segments a step adds to', () => updateContact.safeParse({segments: {add: MANY}})],
    ['the segments a step removes from', () => updateContact.safeParse({segments: {remove: MANY}})],
    ['the attachments of a send', () => ActionSchemas.send.safeParse({...send, attachments: MANY})],
    ['the segments of a send', () => ActionSchemas.send.safeParse({...send, segments: MANY})],
    ['the addresses of the alerts', () => AlertSchemas.settings.safeParse({recipients: MANY})],
    ['the failures marked reviewed', () => AlertSchemas.review.safeParse({seen: MANY})],
  ])('turns away with one issue a million failing items: %s', (_name, parse) => {
    expect(issues(parse())).toEqual([expect.objectContaining({code: 'too_big'})]);
  });

  // Lists inside a union: the issues of each option hang from the only one
  it.each([
    ['the recipients of a send', () => ActionSchemas.send.safeParse({...send, to: MANY})],
    [
      'the branches of a condition',
      () => WorkflowStepConfigSchemas.condition.safeParse({mode: 'multi', field: 'data.plan', branches: MANY}),
    ],
  ])('keeps the issues of a million failing items small: %s', (_name, parse) => {
    const found = issues(parse());

    expect(found).toHaveLength(1);
    expect(JSON.stringify(found).length).toBeLessThan(2000);
  });

  it('keeps a message of its own for the maximum of the alert addresses', () => {
    const tooMany = Array(ALERT_RECIPIENTS_MAX + 1).fill('ana@example.com');

    expect(issues(AlertSchemas.settings.safeParse({recipients: tooMany}))).toEqual([
      expect.objectContaining({path: ['recipients'], message: `At most ${ALERT_RECIPIENTS_MAX} addresses`}),
    ]);
  });

  it('takes a list up to its maximum, and fails the empty ones that need an item', () => {
    const recipients = Array.from({length: SEND_MAX_RECIPIENTS}, (_, i) => ({email: `ana${i}@example.com`}));

    expect(ActionSchemas.send.parse({...send, to: recipients}).to).toEqual(recipients);
    expect(ActionSchemas.send.safeParse({...send, to: []}).success).toBe(false);
    expect(ContactSchemas.bulkAction.safeParse({mode: 'ids', contactIds: []}).success).toBe(false);
  });

  it('names each failing item of a list within its maximum', () => {
    expect(issues(ContactSchemas.lookup.safeParse({emails: ['ana@example.com', 'x', 5]}))).toEqual([
      expect.objectContaining({path: ['emails', 1]}),
      expect.objectContaining({path: ['emails', 2]}),
    ]);
  });
});

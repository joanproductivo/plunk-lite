import {describe, expect, it} from 'vitest';
import type {z} from 'zod';

import {
  ActionSchemas,
  AuthenticationSchemas,
  BillingLimitSchemas,
  DomainSchemas,
  EventSchemas,
  ProjectSchemas,
  UserSchemas,
  UtilitySchemas,
} from '../schemas/index.js';

/**
 * Plunk Lite: what the API takes and turns away from those who call it, whatever zod does by default.
 * A failure here after moving zod, or a schema, is a change they would notice.
 */
describe('what the API takes', () => {
  const ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  const track = {event: 'signup', email: 'ana@example.com'};
  const send = {to: 'ana@example.com', subject: 'Hi', body: '<p>Hi</p>'};
  const issues = (result: z.ZodSafeParseResult<unknown>) => (result.success ? [] : result.error.issues);
  const messages = (result: z.ZodSafeParseResult<unknown>) => issues(result).map(issue => issue.message);

  describe('ids', () => {
    it.each([
      ['a random one', ID],
      ['one without version nor variant bits', '3f2504e0-4f89-01d3-1a0c-0305e82c3301'],
      ['one of ones', '11111111-1111-1111-1111-111111111111'],
      ['the nil one', '00000000-0000-0000-0000-000000000000'],
      ['one in capitals', ID.toUpperCase()],
    ])('takes %s, as it is', (_name, id) => {
      expect(UtilitySchemas.id.parse({id})).toEqual({id});
    });

    it('fails what is not one, and tells it from one that is missing', () => {
      for (const id of ['x', '', `${ID} `, `{${ID}}`, ID.replaceAll('-', '')]) {
        expect(messages(UtilitySchemas.id.safeParse({id}))).toEqual(['Invalid UUID']);
      }
      expect(messages(UtilitySchemas.id.safeParse({}))).toEqual(['Invalid input: expected string, received undefined']);
    });
  });

  describe('/v1/track', () => {
    it('leaves out what was not sent: no subscription, no data and no segments', () => {
      expect(ActionSchemas.track.parse(track)).toEqual({...track, segments: []});
      expect(ActionSchemas.track.parse(track).subscribed).toBeUndefined();
    });

    it.each([[null], [''], ['  '], [[]], [[null]], [['', null]]])('takes %j as no segments', segments => {
      expect(ActionSchemas.track.parse({...track, segments}).segments).toEqual([]);
    });

    it('gives each segment its place in the request', () => {
      expect(ActionSchemas.track.parse({...track, segments: ['', ID]}).segments).toEqual([{id: ID, index: 1}]);
    });

    it('fails a `subscribed` that is not a boolean', () => {
      for (const subscribed of ['true', 1, null]) {
        expect(ActionSchemas.track.safeParse({...track, subscribed}).success).toBe(false);
      }
    });

    // JSON writes it `1e999`; stored, it turned into null
    it('fails a number that is not finite in `data`', () => {
      const data = JSON.parse('{"total": 1e999}') as unknown;

      expect(ActionSchemas.track.safeParse({...track, data}).success).toBe(false);
      expect(EventSchemas.track.safeParse({name: 'x', contactId: ID, data}).success).toBe(false);
    });

    it('drops a `__proto__` in `data`, rather than making it the prototype', () => {
      const data = ActionSchemas.track.parse({
        ...track,
        data: JSON.parse('{"plan": "pro", "__proto__": {"admin": true}}') as unknown,
      }).data as Record<string, unknown>;

      expect(Object.keys(data)).toEqual(['plan']);
      expect(data.admin).toBeUndefined();
    });
  });

  describe('/v1/send', () => {
    it('says why it fails 51 recipients', () => {
      const result = ActionSchemas.send.safeParse({...send, to: Array(51).fill('ana@example.com')});

      expect(issues(result)).toEqual([expect.objectContaining({path: ['to'], message: 'At most 50 recipients'})]);
    });

    it('says what is wrong with an address of `to`', () => {
      expect(messages(ActionSchemas.send.safeParse({...send, to: 'x'}))).toEqual(['Invalid email address']);
    });

    it('says what `from` can be', () => {
      expect(messages(ActionSchemas.send.safeParse({...send, from: 5}))).toEqual([
        expect.stringMatching(/^Invalid "from" field\. Expected a valid email string/),
      ]);
    });

    it('says why it fails a header with a line break, in its name or its value', () => {
      expect(messages(ActionSchemas.send.safeParse({...send, headers: {'X-A\nBcc': 'x'}}))).toEqual([
        'Header key contains invalid characters',
      ]);
      expect(messages(ActionSchemas.send.safeParse({...send, headers: {'X-A': 'x\r\nBcc: y'}}))).toEqual([
        'Header value contains invalid characters',
      ]);
    });
  });

  describe('passwords', () => {
    const email = 'ana@example.com';
    const checks: [string, (password: string) => z.ZodSafeParseResult<unknown>][] = [
      ['login', password => AuthenticationSchemas.login.safeParse({email, password})],
      ['signup', password => AuthenticationSchemas.signup.safeParse({email, password})],
      ['reset', p => AuthenticationSchemas.resetPassword.safeParse({token: 'a'.repeat(64), newPassword: p})],
      ['change', p => UserSchemas.changePassword.safeParse({currentPassword: 'x', newPassword: p})],
    ];

    it.each(checks)('%s takes six characters, or three emojis, and not less', (_name, check) => {
      expect(check('123456').success).toBe(true);
      // Three emojis are six UTF-16 units: whoever signed up with them can still log in
      expect(check('😀😀😀').success).toBe(true);
      expect(messages(check('12345'))).toEqual(['Password must be at least 6 characters']);
      expect(messages(check('😀😀'))).toEqual(['Password must be at least 6 characters']);
    });
  });

  describe('the forms of the dashboard', () => {
    const limits = (workflows: unknown) =>
      BillingLimitSchemas.update.safeParse({workflows, campaigns: null, transactional: null, inbound: null});

    it('take a billing limit as typed, and none', () => {
      expect(limits('500').data?.workflows).toBe(500);
      expect(limits(null).data?.workflows).toBeNull();
    });

    it('say the same of any billing limit that is not a whole number above 0', () => {
      for (const value of ['', '0', '-5', '1.5', 'x', '1e21', '9007199254740993', undefined]) {
        expect(messages(limits(value))[0]).toBe('Enter a whole number above 0');
      }
    });

    it('say in plain words what is wrong with a name, a language and a domain', () => {
      expect(messages(ProjectSchemas.create.safeParse({name: ''}))).toEqual(['Enter a name']);
      expect(messages(ProjectSchemas.create.safeParse({name: 'a'.repeat(101)}))).toEqual([
        'Use at most 100 characters',
      ]);
      expect(messages(ProjectSchemas.update.safeParse({language: 'english'}))).toEqual(['Choose a language']);
      expect(messages(DomainSchemas.create.safeParse({projectId: ID, domain: ''}))[0]).toBe('Enter a domain');
      expect(messages(DomainSchemas.create.safeParse({projectId: ID, domain: `${'a'.repeat(260)}.com`}))[0]).toBe(
        'A domain can have at most 253 characters',
      );
    });
  });
});

/**
 * Protocol-level tests: a real MCP client driven against the real server over
 * the SDK's in-process handler, with only the Plunk API mocked. This is what
 * catches registration and guardrail regressions that unit tests would miss.
 */

import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import type {PlunkMcpConfig} from '../config.js';
import {buildServer} from '../server.js';

const baseConfig: PlunkMcpConfig = {
  apiKey: 'sk_test',
  apiUrl: 'https://api.example.com',
  readOnly: false,
};

async function connect(config: PlunkMcpConfig) {
  const handler = createMcpHandler(() => buildServer(config));

  const transport = new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {
    fetch: (url: string | URL | Request, init?: RequestInit) => handler.fetch(new Request(url, init)),
  });

  const client = new Client({name: 'test-harness', version: '1.0.0'});
  await client.connect(transport);

  return {
    client,
    async close() {
      await client.close();
      await handler.close();
    },
  };
}

function mockApi(handler: (url: string, init?: RequestInit) => Response) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const target = String(url instanceof Request ? url.url : url);

    // Let the in-process MCP transport through untouched; only intercept Plunk.
    if (!target.startsWith('https://api.example.com')) {
      throw new Error(`unexpected fetch to ${target}`);
    }

    return handler(target, init as RequestInit | undefined);
  });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
}

let realFetch: typeof globalThis.fetch;

beforeEach(() => {
  realFetch = globalThis.fetch;
});

afterEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = realFetch;
});

describe('tool registration', () => {
  it('exposes the full public-API surface by default', async () => {
    const {client, close} = await connect(baseConfig);

    const {tools} = await client.listTools();
    const names = tools.map((t) => t.name);

    expect(names).toContain('plunk_send_email');
    expect(names).toContain('plunk_send_campaign');
    expect(names).toContain('plunk_delete_contact');
    expect(tools).toHaveLength(47);

    await close();
  });

  it('annotates every tool with a title and a read-only hint', async () => {
    // Both are hard requirements for the Claude Connectors Directory.
    const {client, close} = await connect(baseConfig);

    const {tools} = await client.listTools();

    for (const tool of tools) {
      expect(tool.title, `${tool.name} is missing a title`).toBeTruthy();
      expect(tool.annotations?.readOnlyHint, `${tool.name} is missing readOnlyHint`).toBeTypeOf('boolean');
    }

    await close();
  });

  it('marks the irreversible tools destructive', async () => {
    const {client, close} = await connect(baseConfig);

    const {tools} = await client.listTools();
    const destructive = tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name);

    expect(destructive.sort()).toEqual([
      'plunk_cancel_campaign',
      'plunk_cancel_workflow_executions',
      'plunk_delete_contact',
      'plunk_delete_workflow',
      'plunk_delete_workflow_step',
      'plunk_disconnect_workflow_steps',
      'plunk_send_campaign',
    ]);

    await close();
  });

  it('returns tools in a stable order across builds', async () => {
    const first = await connect(baseConfig);
    const a = (await first.client.listTools()).tools.map((t) => t.name);
    await first.close();

    const second = await connect(baseConfig);
    const b = (await second.client.listTools()).tools.map((t) => t.name);
    await second.close();

    expect(a).toEqual(b);
  });
});

describe('read-only mode', () => {
  it('hides every mutating tool from tools/list', async () => {
    const {client, close} = await connect({...baseConfig, readOnly: true});

    const {tools} = await client.listTools();

    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools.map((t) => t.name)).not.toContain('plunk_send_campaign');

    await close();
  });

  it('makes a hidden tool uncallable, not merely invisible', async () => {
    const {client, close} = await connect({...baseConfig, readOnly: true});

    // An unregistered tool is a protocol error, so the model cannot reach it by
    // guessing the name after seeing it in a previous non-read-only session.
    await expect(
      client.callTool({name: 'plunk_send_campaign', arguments: {id: 'abc'}}),
    ).rejects.toThrow();

    await close();
  });
});

/**
 * A segment API: GET /segments/:id answers the segment, and every write is recorded with its
 * body and answered with `answer`.
 */
function segmentApi(answer: unknown, {trackMembership = false} = {}) {
  const writes: Array<{url: string; method?: string; body?: unknown}> = [];
  mockApi((url, init) => {
    if (!init?.method || init.method === 'GET') {
      return json({id: url.split('/').pop(), name: 'Workshop', type: 'STATIC', trackMembership});
    }
    writes.push({url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined});
    return json(answer);
  });
  return writes;
}

describe('tool behaviour', () => {
  it('lists contacts and reports the total', async () => {
    mockApi(() => json({data: [{id: '1', email: 'ada@example.com'}], cursor: null, hasMore: false, total: 1}));

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({name: 'plunk_list_contacts', arguments: {}});

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain('ada@example.com');

    await close();
  });

  it('steers toward filtering instead of blind paging when truncated', async () => {
    mockApi(() => json({data: [{id: '1'}], cursor: 'next-cursor', hasMore: true, total: 5000}));

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({name: 'plunk_list_contacts', arguments: {}});

    expect(JSON.stringify(result.content)).toMatch(/narrowing the search/i);

    await close();
  });

  it('lists segments from the bare array GET /segments returns', async () => {
    const calls: string[] = [];

    mockApi((url) => {
      calls.push(url);
      return json([{id: 'seg-1', name: 'VIP', type: 'DYNAMIC', memberCount: 12}]);
    });

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({name: 'plunk_list_segments', arguments: {}});

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain('Found 1 segment(s).');
    expect(JSON.stringify(result.content)).toContain('VIP');
    // The endpoint is not paginated, so no limit/cursor should be sent.
    expect(calls).toEqual(['https://api.example.com/segments']);

    await close();
  });

  it('adds contacts to a static segment by email, creating none unless asked', async () => {
    const calls = segmentApi({added: 2, created: 0, notFound: ['nobody@example.com']});

    const {client, close} = await connect(baseConfig);
    const segmentId = '11111111-1111-4111-8111-111111111111';

    const result = await client.callTool({
      name: 'plunk_add_to_segment',
      arguments: {segmentId, emails: ['a@example.com', 'b@example.com', 'nobody@example.com']},
    });

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain(
      'Added 2 contact(s); created 0. 1 email(s) have no contact; pass createMissing: true to create them.',
    );
    expect(calls).toEqual([
      {
        url: `https://api.example.com/segments/${segmentId}/members`,
        method: 'POST',
        body: {emails: ['a@example.com', 'b@example.com', 'nobody@example.com'], createMissing: false},
      },
    ]);

    await close();
  });

  it('removes contacts from a static segment by email', async () => {
    const calls = segmentApi({removed: 1});

    const {client, close} = await connect(baseConfig);
    const segmentId = '11111111-1111-4111-8111-111111111111';

    const result = await client.callTool({
      name: 'plunk_remove_from_segment',
      arguments: {segmentId, emails: ['a@example.com']},
    });

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain('Removed 1 contact(s) from the segment.');
    expect(calls).toEqual([
      {
        url: `https://api.example.com/segments/${segmentId}/members`,
        method: 'DELETE',
        body: {emails: ['a@example.com']},
      },
    ]);

    await close();
  });

  it('creates missing contacts, which the API leaves unsubscribed', async () => {
    const writes = segmentApi({added: 1, created: 1, notFound: []});

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({
      name: 'plunk_add_to_segment',
      arguments: {
        segmentId: '11111111-1111-4111-8111-111111111111',
        emails: ['new@example.com'],
        createMissing: true,
      },
    });

    expect(result.isError).toBeFalsy();
    expect(writes.map(w => w.body)).toEqual([{emails: ['new@example.com'], createMissing: true}]);

    await close();
  });

  it('says which emails got no contact for not being addresses (Plunk Lite)', async () => {
    segmentApi({added: 1, created: 1, notFound: ['ana']});

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({
      name: 'plunk_add_to_segment',
      arguments: {
        segmentId: '11111111-1111-4111-8111-111111111111',
        emails: ['new@example.com', 'ana'],
        createMissing: true,
      },
    });

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain(
      'Added 1 contact(s); created 1. 1 email(s) are not valid addresses, so no contact was created for them.',
    );

    await close();
  });

  it.each(['plunk_add_to_segment', 'plunk_remove_from_segment'])(
    '%s changes nothing in a segment that tracks membership until the user confirms',
    async name => {
      const writes = segmentApi({added: 1, created: 0, notFound: [], removed: 1}, {trackMembership: true});
      const {client, close} = await connect(baseConfig);

      await client
        .callTool({name, arguments: {segmentId: '11111111-1111-4111-8111-111111111111', emails: ['a@example.com']}})
        .catch(() => undefined);

      expect(writes).toEqual([]);

      await close();
    },
  );

  it('changes a tracked segment without asking when confirmation is waived', async () => {
    process.env.PLUNK_ALLOW_UNCONFIRMED_SENDS = 'true';
    const writes = segmentApi({added: 1, created: 0, notFound: []}, {trackMembership: true});
    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({
      name: 'plunk_add_to_segment',
      arguments: {segmentId: '11111111-1111-4111-8111-111111111111', emails: ['a@example.com']},
    });

    expect(result.isError).toBeFalsy();
    expect(writes).toHaveLength(1);

    delete process.env.PLUNK_ALLOW_UNCONFIRMED_SENDS;
    await close();
  });

  it.each(['plunk_add_to_segment', 'plunk_remove_from_segment'])(
    '%s rejects a segment name in place of its ID before calling the API',
    async name => {
      const calls: string[] = [];
      mockApi(url => {
        calls.push(url);
        return json({});
      });

      const {client, close} = await connect(baseConfig);

      const result = await client.callTool({name, arguments: {segmentId: 'workshop', emails: ['a@example.com']}});

      expect(result.isError).toBe(true);
      expect(calls).toEqual([]);

      await close();
    },
  );

  it('turns an API failure into a readable tool error rather than throwing', async () => {
    mockApi(() => json({error: {code: 'NOT_FOUND', message: 'Contact not found'}}, 404));

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({name: 'plunk_get_contact', arguments: {id: 'missing'}});

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('Contact not found');

    await close();
  });

  it('rejects a send with neither template nor subject/body before calling the API', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({
      name: 'plunk_send_email',
      arguments: {to: 'ada@example.com'},
    });

    expect(result.isError).toBe(true);
    expect(spy.mock.calls.filter(([u]) => String(u).includes('api.example.com'))).toHaveLength(0);

    await close();
  });

  it('says which recipients of a partial send were not sent', async () => {
    mockApi(() =>
      json(
        {
          success: true,
          data: {
            emails: [{contact: {id: 'c1', email: 'ada@example.com'}, email: 'e1'}],
            failed: [{email: 'bob@typo.test', code: 'INVALID_EMAIL', message: 'Domain does not exist'}],
            timestamp: '2026-10-27T20:00:00.000Z',
          },
        },
        207,
      ),
    );

    process.env.PLUNK_ALLOW_UNCONFIRMED_SENDS = 'true';
    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({
      name: 'plunk_send_email',
      arguments: {to: ['ada@example.com', 'bob@typo.test'], subject: 's', body: 'b'},
    });

    expect(result.isError).toBeFalsy();
    const text = JSON.stringify(result.content);
    expect(text).toContain('Sent to 1 of 2 recipient(s)');
    expect(text).toContain('bob@typo.test (INVALID_EMAIL: Domain does not exist)');

    delete process.env.PLUNK_ALLOW_UNCONFIRMED_SENDS;
    await close();
  });

  it('rejects a SEGMENT campaign with no segmentId', async () => {
    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({
      name: 'plunk_create_campaign',
      arguments: {
        name: 'n',
        subject: 's',
        body: 'b',
        from: 'a@example.com',
        audienceType: 'SEGMENT',
      },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('plunk_list_segments');

    await close();
  });

  it('tracks an event through /v1/track with the secret key when no public key is configured', async () => {
    const calls: {url: string; init?: RequestInit}[] = [];

    mockApi((url, init) => {
      calls.push({url, init});
      return json({success: true, data: {contact: 'contact-1'}});
    });

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({
      name: 'plunk_track_event',
      arguments: {event: 'user.signup', email: 'ada@example.com'},
    });

    expect(result.isError).toBeFalsy();
    // Plunk Lite: one call, which leaves the subscription alone when the tool is not told
    expect(calls.map((call) => call.url)).toEqual(['https://api.example.com/v1/track']);
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer sk_test');
    expect(JSON.parse(calls[0]!.init!.body as string)).toEqual({event: 'user.signup', email: 'ada@example.com'});

    await close();
  });

  it('passes subscribed to /v1/track when it is given', async () => {
    const bodies: unknown[] = [];

    mockApi((_url, init) => {
      bodies.push(JSON.parse(init!.body as string));
      return json({success: true, data: {contact: 'contact-1'}});
    });

    const {client, close} = await connect(baseConfig);

    for (const subscribed of [true, false]) {
      await client.callTool({
        name: 'plunk_track_event',
        arguments: {event: 'user.signup', email: 'ada@example.com', subscribed},
      });
    }

    expect(bodies).toEqual([
      {event: 'user.signup', email: 'ada@example.com', subscribed: true},
      {event: 'user.signup', email: 'ada@example.com', subscribed: false},
    ]);

    await close();
  });

  it('creates or updates a contact without touching its subscription unless told', async () => {
    const bodies: unknown[] = [];

    mockApi((_url, init) => {
      bodies.push(JSON.parse(init!.body as string));
      return json({
        id: 'contact-1',
        email: 'ada@example.com',
        subscribed: false,
        _meta: {isNew: false, isUpdate: true},
      });
    });

    const {client, close} = await connect(baseConfig);

    await client.callTool({name: 'plunk_create_contact', arguments: {email: 'ada@example.com', data: {plan: 'pro'}}});

    // Plunk Lite: no `subscribed`, so an existing contact who unsubscribed stays unsubscribed
    expect(bodies).toEqual([{email: 'ada@example.com', data: {plan: 'pro'}}]);

    await close();
  });

  it('says why a created contact stayed unsubscribed when its address is suppressed', async () => {
    mockApi(() =>
      json({
        id: 'contact-1',
        email: 'ada@example.com',
        subscribed: false,
        _meta: {isNew: true, isUpdate: false, suppressed: {reason: 'BOUNCE', createdAt: '2026-10-20T08:00:00.000Z'}},
      }),
    );

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({name: 'plunk_create_contact', arguments: {email: 'ada@example.com'}});

    expect(result.isError).toBeFalsy();
    const text = JSON.stringify(result.content);
    expect(text).toContain('stays unsubscribed');
    expect(text).toContain('bounced permanently on 2026-10-20');

    await close();
  });

  it('adds no suppression note to a contact that was subscribed', async () => {
    mockApi(() =>
      json({id: 'contact-1', email: 'ada@example.com', subscribed: true, _meta: {isNew: true, isUpdate: false}}),
    );

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({name: 'plunk_create_contact', arguments: {email: 'ada@example.com'}});

    expect(JSON.stringify(result.content)).not.toContain('suppression');

    await close();
  });

  it('surfaces ADDRESS_SUPPRESSED when subscribing a suppressed address', async () => {
    mockApi(() =>
      json(
        {
          error: {
            code: 'ADDRESS_SUPPRESSED',
            message: 'ada@example.com cannot be subscribed: it bounced on 2026-10-20.',
            statusCode: 409,
          },
        },
        409,
      ),
    );

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({name: 'plunk_subscribe_contact', arguments: {id: 'contact-1'}});

    expect(result.isError).toBe(true);
    const text = JSON.stringify(result.content);
    expect(text).toContain('409 ADDRESS_SUPPRESSED');
    expect(text).toContain('cannot be subscribed');

    await close();
  });

  it('tells the model how suppressed addresses behave in the tools that can meet one', async () => {
    const {client, close} = await connect(baseConfig);

    const {tools} = await client.listTools();
    const description = (name: string) => tools.find((tool) => tool.name === name)?.description ?? '';

    for (const name of ['plunk_subscribe_contact', 'plunk_update_contact']) {
      expect(description(name)).toContain('ADDRESS_SUPPRESSED');
      expect(description(name)).toContain('Do not retry');
    }
    expect(description('plunk_create_contact')).toContain('_meta.suppressed');
    expect(description('plunk_get_contact')).toContain('`suppression`');
    expect(description('plunk_send_email')).toContain('suppression list');
    expect(description('plunk_track_event')).toContain('suppression list');

    await close();
  });

  it('uses /v1/track with the public key when one is configured', async () => {
    const calls: {url: string; init?: RequestInit}[] = [];

    mockApi((url, init) => {
      calls.push({url, init});
      return json({ok: true});
    });

    const {client, close} = await connect({...baseConfig, publicKey: 'pk_test'});

    await client.callTool({
      name: 'plunk_track_event',
      arguments: {event: 'user.signup', email: 'ada@example.com'},
    });

    expect(calls.map((call) => call.url)).toEqual(['https://api.example.com/v1/track']);
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer pk_test');

    await close();
  });
});

describe('addressing contacts by email', () => {
  it('resolves an email to the exact contact before patching it', async () => {
    const calls: {url: string; method?: string; body?: string}[] = [];

    mockApi((url, init) => {
      calls.push({url, method: init?.method, body: init?.body as string | undefined});

      if (url.includes('/contacts?')) {
        // A substring search legitimately returns near-misses; the tool must not
        // patch whichever one came back first.
        return json({
          data: [
            {id: 'wrong', email: 'ada@example.com.au', subscribed: true},
            {id: 'right', email: 'ada@example.com', subscribed: true},
          ],
          cursor: null,
          hasMore: false,
          total: 2,
        });
      }

      return json({id: 'right', email: 'ada@example.com', subscribed: false});
    });

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({
      name: 'plunk_unsubscribe_contact',
      arguments: {email: 'Ada@Example.com'},
    });

    expect(result.isError).toBeFalsy();

    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.url).toBe('https://api.example.com/contacts/right');
    expect(JSON.parse(patch?.body ?? '{}')).toEqual({subscribed: false});

    await close();
  });

  it('reports a missing email without patching anything', async () => {
    mockApi((url) => {
      if (url.includes('/contacts?')) {
        return json({data: [], cursor: null, hasMore: false, total: 0});
      }

      throw new Error('must not write when the contact does not exist');
    });

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({
      name: 'plunk_unsubscribe_contact',
      arguments: {email: 'nobody@example.com'},
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('No contact found');

    await close();
  });

  it('rejects being given both an id and an email', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({
      name: 'plunk_subscribe_contact',
      arguments: {id: 'abc', email: 'ada@example.com'},
    });

    expect(result.isError).toBe(true);
    expect(spy.mock.calls.filter(([u]) => String(u).includes('api.example.com'))).toHaveLength(0);

    await close();
  });
});

describe('single-campaign envelope', () => {
  it('unwraps {success, data} so campaign fields are readable', async () => {
    mockApi(() => json({success: true, data: {id: 'camp-1', name: 'Win-back', status: 'DRAFT'}}));

    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({name: 'plunk_get_campaign', arguments: {id: 'camp-1'}});

    // The model must see the campaign, not a {success, data} wrapper around it.
    expect(result.structuredContent).toMatchObject({id: 'camp-1', name: 'Win-back', status: 'DRAFT'});

    await close();
  });
});

describe('page-based lists', () => {
  // GET /campaigns and GET /templates take page/pageSize, unlike the cursor-paginated contact list.
  it.each([
    ['plunk_list_campaigns', '/campaigns', 'campaign'],
    ['plunk_list_templates', '/templates', 'template'],
  ])('%s pages by page/pageSize and points to the next page', async (tool, path, noun) => {
    const calls: URL[] = [];

    mockApi((url) => {
      const target = new URL(url);
      calls.push(target);
      const page = Number(target.searchParams.get('page'));
      const pageSize = Number(target.searchParams.get('pageSize'));
      return json({data: [{id: `item-${page}`}], total: 12, page, pageSize, totalPages: Math.ceil(12 / pageSize)});
    });

    const {client, close} = await connect(baseConfig);

    const first = await client.callTool({name: tool, arguments: {limit: 5}});
    const middle = await client.callTool({name: tool, arguments: {limit: 5, page: 2}});
    const last = await client.callTool({name: tool, arguments: {limit: 5, page: 3}});

    expect(calls.map((c) => c.pathname)).toEqual([path, path, path]);
    expect(calls.map((c) => Object.fromEntries(c.searchParams))).toEqual([
      {page: '1', pageSize: '5'},
      {page: '2', pageSize: '5'},
      {page: '3', pageSize: '5'},
    ]);
    expect(JSON.stringify(first.content)).toContain('pass page=2');
    expect(middle.isError).toBeFalsy();
    expect(JSON.stringify(middle.content)).toContain(`Found 12 ${noun}(s); showing 1.`);
    expect(JSON.stringify(middle.content)).toContain('pass page=3');
    expect(last.isError).toBeFalsy();
    expect(JSON.stringify(last.content)).toContain(`Found 12 ${noun}(s); showing 1.`);
    expect(JSON.stringify(last.content)).not.toContain('More results exist');

    await close();
  });
});

// Plunk Lite: opt-out topics, and editing a template
describe('template tools', () => {
  const TOPIC = '3f1c2a8e-7b4d-4c3a-9e2f-1a2b3c4d5e6f';

  it('creates a template with or without an opt-out topic', async () => {
    const bodies: unknown[] = [];
    mockApi((_url, init) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      return json({id: 'tpl-1', optOutSegmentId: body.optOutSegmentId ?? null, ...body});
    });
    const {client, close} = await connect(baseConfig);
    const base = {name: 'Day 5', subject: 'Hi', body: '<p>Hi</p>', from: 'hi@example.com'};

    const plain = await client.callTool({name: 'plunk_create_template', arguments: base});
    const withTopic = await client.callTool({
      name: 'plunk_create_template',
      arguments: {...base, type: 'TRANSACTIONAL', optOutSegmentId: TOPIC},
    });
    const notAnId = await client.callTool({name: 'plunk_create_template', arguments: {...base, optOutSegmentId: 'x'}});

    expect(plain.isError).toBeFalsy();
    expect(withTopic.isError).toBeFalsy();
    expect(notAnId.isError).toBe(true);
    expect(bodies).toEqual([
      expect.not.objectContaining({optOutSegmentId: expect.anything()}),
      expect.objectContaining({type: 'TRANSACTIONAL', optOutSegmentId: TOPIC}),
    ]);
    await close();
  });

  it('updates only the fields given, and removes the topic with null after checking the installation has topics', async () => {
    const calls: {method: string; path: string; body?: unknown}[] = [];
    mockApi((url, init) => {
      const method = init?.method ?? 'GET';
      calls.push({method, path: new URL(url).pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined});
      return json({id: 'tpl-1', name: 'Day 5', optOutSegmentId: TOPIC});
    });
    const {client, close} = await connect(baseConfig);

    const renamed = await client.callTool({name: 'plunk_update_template', arguments: {id: 'tpl-1', name: 'Day 6'}});
    const removed = await client.callTool({
      name: 'plunk_update_template',
      arguments: {id: 'tpl-1', type: 'MARKETING', optOutSegmentId: null},
    });

    expect(renamed.isError).toBeFalsy();
    expect(removed.isError).toBeFalsy();
    expect(calls).toEqual([
      {method: 'PATCH', path: '/templates/tpl-1', body: {name: 'Day 6'}},
      {method: 'GET', path: '/templates/tpl-1', body: undefined},
      {method: 'PATCH', path: '/templates/tpl-1', body: {type: 'MARKETING', optOutSegmentId: null}},
    ]);
    await close();
  });

  it('writes nothing on an installation without opt-out topics, nor with nothing or something invalid to change', async () => {
    const methods: string[] = [];
    mockApi((_url, init) => {
      methods.push(init?.method ?? 'GET');
      return json({id: 'tpl-1', name: 'Day 5'});
    });
    const {client, close} = await connect(baseConfig);

    const old = await client.callTool({
      name: 'plunk_update_template',
      arguments: {id: 'tpl-1', optOutSegmentId: TOPIC},
    });
    const nothing = await client.callTool({name: 'plunk_update_template', arguments: {id: 'tpl-1'}});
    const invalid = await Promise.all(
      [{from: ''}, {subject: ''}, {name: null}, {type: 'OTHER'}, {replyTo: 'nope'}].map((fields) =>
        client.callTool({name: 'plunk_update_template', arguments: {id: 'tpl-1', ...fields}}),
      ),
    );
    const noId = await client.callTool({name: 'plunk_update_template', arguments: {id: '', optOutSegmentId: TOPIC}});

    expect(old.isError).toBe(true);
    expect(JSON.stringify(old.content)).toContain('does not support opt-out topics');
    expect(nothing.isError).toBe(true);
    expect(invalid.every((result) => result.isError)).toBe(true);
    expect(noId.isError).toBe(true);
    expect(methods).toEqual(['GET']);
    await close();
  });
});

// Plunk Lite: the opt-out topic of a campaign, and editing a draft campaign
describe('campaign opt-out topic and plunk_update_campaign', () => {
  const TOPIC = '3f1c2a8e-7b4d-4c3a-9e2f-1a2b3c4d5e6f';
  const base = {name: 'Reminder', subject: 'Hi', body: '<p>Hi</p>', from: 'hi@example.com', audienceType: 'ALL'};

  it('creates a campaign with or without a topic, and says so when the installation dropped it', async () => {
    const bodies: Record<string, unknown>[] = [];
    let withKey = true;
    mockApi((_url, init) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const data = {id: 'cmp-1', ...body};
      // An installation without the column ignores the field and answers without it
      if (withKey) data.optOutSegmentId = body.optOutSegmentId ?? null;
      else delete data.optOutSegmentId;
      return json({success: true, data});
    });
    const {client, close} = await connect(baseConfig);

    const plain = await client.callTool({name: 'plunk_create_campaign', arguments: base});
    const withTopic = await client.callTool({
      name: 'plunk_create_campaign',
      arguments: {...base, type: 'TRANSACTIONAL', optOutSegmentId: TOPIC},
    });
    withKey = false;
    const dropped = await client.callTool({
      name: 'plunk_create_campaign',
      arguments: {...base, type: 'TRANSACTIONAL', optOutSegmentId: TOPIC},
    });

    expect(plain.isError).toBeFalsy();
    expect(withTopic.isError).toBeFalsy();
    expect(dropped.isError).toBe(true);
    expect(JSON.stringify(dropped.content)).toContain('WITHOUT its opt-out topic');
    expect(bodies[0]).not.toHaveProperty('optOutSegmentId');
    expect(bodies[1]).toMatchObject({type: 'TRANSACTIONAL', optOutSegmentId: TOPIC});
    await close();
  });

  function campaignApi(campaign: Record<string, unknown>) {
    const calls: {method: string; path: string; body?: unknown}[] = [];
    mockApi((url, init) => {
      const method = init?.method ?? 'GET';
      calls.push({method, path: new URL(url).pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined});
      return json({success: true, data: campaign});
    });
    return calls;
  }

  it('edits a draft with only the fields given, removes the topic with null, and lets go of the segment', async () => {
    const calls = campaignApi({id: 'cmp-1', status: 'DRAFT', optOutSegmentId: TOPIC});
    const {client, close} = await connect(baseConfig);

    const renamed = await client.callTool({name: 'plunk_update_campaign', arguments: {id: 'cmp-1', name: 'New'}});
    const removed = await client.callTool({
      name: 'plunk_update_campaign',
      arguments: {id: 'cmp-1', type: 'MARKETING', optOutSegmentId: null},
    });
    const all = await client.callTool({name: 'plunk_update_campaign', arguments: {id: 'cmp-1', audienceType: 'ALL'}});

    expect([renamed, removed, all].every(result => !result.isError)).toBe(true);
    expect(calls.filter(call => call.method === 'PUT')).toEqual([
      {method: 'PUT', path: '/campaigns/cmp-1', body: {name: 'New'}},
      {method: 'PUT', path: '/campaigns/cmp-1', body: {type: 'MARKETING', optOutSegmentId: null}},
      {method: 'PUT', path: '/campaigns/cmp-1', body: {audienceType: 'ALL', segmentId: null}},
    ]);
    expect(calls.filter(call => call.method === 'GET')).toHaveLength(3);
    await close();
  });

  it('changes the segment alone of a campaign already sent to a segment', async () => {
    const calls = campaignApi({id: 'cmp-1', status: 'DRAFT', audienceType: 'SEGMENT', optOutSegmentId: null});
    const {client, close} = await connect(baseConfig);

    const result = await client.callTool({name: 'plunk_update_campaign', arguments: {id: 'cmp-1', segmentId: 'seg-2'}});

    expect(result.isError).toBeFalsy();
    expect(calls.filter(call => call.method === 'PUT')).toEqual([
      {method: 'PUT', path: '/campaigns/cmp-1', body: {segmentId: 'seg-2'}},
    ]);
    await close();
  });

  it('writes nothing to a campaign that is not a draft', async () => {
    for (const status of ['SCHEDULED', 'SENT']) {
      const calls = campaignApi({id: 'cmp-1', status, optOutSegmentId: null});
      const {client, close} = await connect(baseConfig);

      const result = await client.callTool({
        name: 'plunk_update_campaign',
        arguments: {id: 'cmp-1', optOutSegmentId: TOPIC},
      });

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('Only drafts can be edited');
      expect(calls.map(call => call.method)).toEqual(['GET']);
      await close();
      vi.restoreAllMocks();
    }
  });

  it('writes nothing without topics, with nothing or something invalid to change, or a SEGMENT without its id', async () => {
    const calls = campaignApi({id: 'cmp-1', status: 'DRAFT'});
    const {client, close} = await connect(baseConfig);

    const old = await client.callTool({
      name: 'plunk_update_campaign',
      arguments: {id: 'cmp-1', optOutSegmentId: TOPIC},
    });
    const nothing = await client.callTool({name: 'plunk_update_campaign', arguments: {id: 'cmp-1'}});
    const noId = await client.callTool({name: 'plunk_update_campaign', arguments: {id: '', name: 'x'}});
    const segment = await client.callTool({
      name: 'plunk_update_campaign',
      arguments: {id: 'cmp-1', audienceType: 'SEGMENT'},
    });
    // The campaign read is a draft with no audienceType: a segment alone has no SEGMENT audience to go with
    const looseSegment = await client.callTool({
      name: 'plunk_update_campaign',
      arguments: {id: 'cmp-1', segmentId: 'seg-1'},
    });
    const segmentOnAll = await client.callTool({
      name: 'plunk_update_campaign',
      arguments: {id: 'cmp-1', audienceType: 'ALL', segmentId: 'seg-1'},
    });
    const invalid = await Promise.all(
      [
        {from: 'nope'},
        {subject: ''},
        {type: 'OTHER'},
        {optOutSegmentId: 'x'},
        {excludedSegmentIds: Array(21).fill('s')},
      ].map(fields => client.callTool({name: 'plunk_update_campaign', arguments: {id: 'cmp-1', ...fields}})),
    );

    expect(old.isError).toBe(true);
    expect(JSON.stringify(old.content)).toContain('does not support opt-out topics');
    expect(nothing.isError).toBe(true);
    expect(noId.isError).toBe(true);
    expect(segment.isError).toBe(true);
    expect(JSON.stringify(segment.content)).toContain('plunk_list_segments');
    expect([looseSegment, segmentOnAll].every(result => result.isError)).toBe(true);
    expect(JSON.stringify(looseSegment.content)).toContain('only applies to a SEGMENT audience');
    expect(invalid.every(result => result.isError)).toBe(true);
    expect(calls.map(call => call.method)).toEqual(['GET', 'GET', 'GET']);
    await close();
  });
});

import {WorkflowExecutionStatus, WorkflowStepType} from '@plunk/db';
import {toPrismaJson} from '@plunk/types';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {WorkflowExecutionService} from '../WorkflowExecutionService';

// Webhooks go through undici's fetch; route it to the global fetch these tests replace
vi.mock('undici', async importOriginal => ({
  ...(await importOriginal<typeof import('undici')>()),
  fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

vi.mock('../QueueService', () => ({
  QueueService: {
    queueWithoutWaiting: vi.fn(async (add: Promise<unknown>) => {
      await add.catch(() => undefined);
    }),
    queueEmail: vi.fn(async () => ({id: 'mock-email-job-id'})),
  },
}));

const once = (value: unknown) => ({value, persistent: false});

/**
 * Plunk Lite: the contact of a run is who the run says, whatever its data and the event's bring, and a
 * field sent as `{value, persistent: false}` is its value.
 */
describe('WorkflowExecutionService - the data a step sees', () => {
  const prisma = getPrismaClient();
  const fetchMock = vi.fn<typeof fetch>();
  let projectId: string;

  beforeEach(async () => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response('{}', {status: 200}));
    vi.stubGlobal('fetch', fetchMock);
    projectId = (await factories.createUserWithProject()).project.id;
    await factories.createDomain({projectId, domain: 'example.com'});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Run a workflow of one step, started by an event with the data `event`, for a contact with `data` */
  async function run(
    step: {type: WorkflowStepType; config?: object; templateId?: string},
    event: unknown,
    data: Record<string, unknown> = {},
  ) {
    const contact = await factories.createContact({projectId, data});
    const workflow = await factories.createWorkflow({projectId});
    const trigger = await prisma.workflowStep.findFirstOrThrow({
      where: {workflowId: workflow.id, type: WorkflowStepType.TRIGGER},
    });
    const {id: stepId} = await factories.createWorkflowStep({workflowId: workflow.id, ...step});
    await prisma.workflowTransition.create({data: {fromStepId: trigger.id, toStepId: stepId}});
    const execution = await prisma.workflowExecution.create({
      data: {
        workflowId: workflow.id,
        contactId: contact.id,
        status: WorkflowExecutionStatus.RUNNING,
        currentStepId: trigger.id,
        ...(event === null ? {} : {context: toPrismaJson(event)}),
      },
    });

    await WorkflowExecutionService.processStepExecution(execution.id, trigger.id);

    const {output} = await prisma.workflowStepExecution.findFirstOrThrow({where: {executionId: execution.id, stepId}});
    return {contact, output: output as Record<string, unknown>};
  }

  async function email(subject: string, body: string, event: unknown, data?: Record<string, unknown>) {
    const template = await factories.createTemplate({projectId, subject, body, from: 'shop@example.com'});
    const {contact} = await run({type: WorkflowStepType.SEND_EMAIL, templateId: template.id}, event, data);
    return {contact, sent: await prisma.email.findFirstOrThrow({where: {contactId: contact.id}})};
  }

  async function webhook(config: object, event: unknown, data?: Record<string, unknown>) {
    const {contact} = await run({type: WorkflowStepType.WEBHOOK, config}, event, data);
    const [url, options] = fetchMock.mock.calls[0]!;
    return {contact, url, headers: new Headers(options?.headers), body: JSON.parse(String(options?.body))};
  }

  const impostor = {email: 'other@example.com', id: 'contactB'};

  describe('who the contact is', () => {
    it('stays in an email, with the data of the event and of the contact under their own names', async () => {
      const {contact, sent} = await email(
        '{{email}} {{id}}',
        '<p>{{event.email}} {{event.id}} {{data.email}} {{data.id}}</p>',
        impostor,
        {email: 'data@example.com', id: 'dataId'},
      );

      expect(sent.subject).toBe(`${contact.email} ${contact.id}`);
      expect(sent.body).toContain('<p>other@example.com contactB data@example.com dataId</p>');
    });

    it('stays when only its own data brings those names', async () => {
      const {contact, sent} = await email('{{email}} {{id}}', '<p>x</p>', null, impostor);

      expect(sent.subject).toBe(`${contact.email} ${contact.id}`);
    });

    it("stays in a webhook's URL, headers and body", async () => {
      const {contact, url, headers, body} = await webhook(
        {
          url: 'https://club.example.com/?e={{email}}',
          method: 'POST',
          headers: {'X-Contact': '{{id}}'},
          body: {email: '{{email}}', id: '{{id}}', event: '{{event.email}}'},
        },
        impostor,
      );

      expect(url).toBe(`https://club.example.com/?e=${contact.email}`);
      expect(headers.get('X-Contact')).toBe(contact.id);
      expect(body).toEqual({email: contact.email, id: contact.id, event: 'other@example.com'});
    });

    it('cannot have its data or its links replaced either', async () => {
      const taken = {data: 'x', event: 'x', unsubscribeUrl: 'x', subscribeUrl: 'x', manageUrl: 'x', optOutUrl: 'x'};

      const {contact, body} = await webhook(
        {
          url: 'https://club.example.com/',
          method: 'POST',
          body: {
            name: '{{data.name}}',
            event: '{{event.data}}',
            links: '{{unsubscribeUrl}} {{subscribeUrl}} {{manageUrl}}',
            optOut: '[{{optOutUrl}}]',
          },
        },
        taken,
        {...taken, name: 'Ana'},
      );

      expect(body).toMatchObject({name: 'Ana', event: 'x', optOut: '[]'});
      expect(body.links).toMatch(
        new RegExp(`^\\S+/unsubscribe/${contact.id} \\S+/subscribe/${contact.id} \\S+/manage/${contact.id}$`),
      );
    });
  });

  describe('a field sent as {value, persistent: false}', () => {
    it('is its value in an email', async () => {
      const {sent} = await email(
        'Order {{orderId}}',
        '<p>{{event.orderId}}: {{items[0].name}} [{{orderId.value}}]</p>',
        {orderId: once('ORD-1'), items: once([{name: 'Widget'}])},
      );

      expect(sent.subject).toBe('Order ORD-1');
      expect(sent.body).toContain('<p>ORD-1: Widget []</p>');
    });

    it('is its value in the default body of a webhook, and the rest goes as it was sent', async () => {
      const event = {orderId: once('ORD-1'), total: 12, saved: {value: 'x', persistent: true}, meta: {value: 'y'}};

      const {body} = await webhook({url: 'https://club.example.com/', method: 'POST'}, event);

      expect(body.event).toEqual({...event, orderId: 'ORD-1'});
    });

    it.each([
      ['event.orderId', 'equals', 'ORD-1', 'yes'],
      ['workflow.orderId', 'equals', 'ORD-1', 'yes'],
      ['event.orderId', 'notEquals', 'ORD-1', 'no'],
      ['event.total', 'greaterThan', 5, 'yes'],
      ['event.coupon', 'exists', undefined, 'no'],
      ['event.orderId.value', 'equals', 'ORD-1', 'no'],
      ['event.saved.value', 'equals', 'x', 'yes'],
    ])('is its value in a condition: %s %s %s is %s', async (field, operator, value, branch) => {
      const {output} = await run(
        {type: WorkflowStepType.CONDITION, config: {field, operator, value}},
        {orderId: once('ORD-1'), total: once(10), coupon: once(null), saved: {value: 'x', persistent: true}},
      );

      expect(output.branch).toBe(branch);
    });
  });

  // `context` of POST /workflows/:id/executions takes any JSON
  it.each([
    ['nothing', null],
    ['a list', ['a']],
    ['a text', 'a'],
  ])('takes a run started with %s for one without event data', async (_case, event) => {
    const {contact, sent} = await email('{{email}} [{{event[0]}}]', '<p>x</p>', event);
    const {body} = await webhook({url: 'https://club.example.com/', method: 'POST'}, event);
    const config = {field: 'event.0', operator: 'exists'};
    const {output} = await run({type: WorkflowStepType.CONDITION, config}, event);

    expect(sent.subject).toBe(`${contact.email} []`);
    expect(body.event).toEqual({});
    expect(output.branch).toBe('no');
  });
});

import dns from 'node:dns/promises';
import http from 'node:http';
import type {AddressInfo} from 'node:net';

import {StepExecutionStatus, WorkflowExecutionStatus, WorkflowStepType} from '@plunk/db';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {WorkflowExecutionService} from '../WorkflowExecutionService.js';

vi.mock('../QueueService.js', () => ({
  QueueService: {
    queueWithoutWaiting: vi.fn(async (add: Promise<unknown>) => {
      await add.catch(() => undefined);
    }),
    queueWebhookRetry: vi.fn(async () => ({id: 'mock-retry'})),
    queueEmail: vi.fn(async () => ({id: 'mock-email-job-id'})),
  },
}));

type Seen = {host: string; method: string; path: string; headers: http.IncomingHttpHeaders; body: string};
type Answer = {status: number; location?: string; body?: string};

/**
 * Plunk Lite: a webhook step follows a redirect only within its own origin. Its request carries the
 * step's headers (the guide's `Authorization: Bearer …`), its signature and the contact's data; a
 * redirect to another origin would hand them all to whoever it names.
 *
 * Real sockets through undici and the step's own agent: every `*.test` name resolves to a loopback
 * fixture, which isPrivateIp is told is public, so that each request is seen with what it carried.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const service = WorkflowExecutionService as any;
const SECRET = 's'.repeat(32);
const BEARER = 'Bearer step-secret';
const SIGNATURE = /^t=\d+,v1=[0-9a-f]{64}$/;

describe('WorkflowExecutionService - a webhook step that is redirected', () => {
  const prisma = getPrismaClient();
  let server: http.Server;
  let other: http.Server;
  let port: number;
  let otherPort: number;
  let seen: Seen[] = [];
  let otherSeen = 0;
  // What the fixture answers to each request in turn; a 200 once these run out
  let answers: Answer[] = [];
  let projectId: string;
  let contactId: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        const host = req.headers.host ?? '';
        seen.push({host, method: req.method ?? '', path: req.url ?? '', headers: req.headers, body});
        const next = answers.shift() ?? {status: 200};
        res.writeHead(next.status, next.location ? {location: next.location} : {'content-type': 'application/json'});
        res.end(next.body ?? (next.location ? '' : '{"received":true}'));
      });
    });
    other = http.createServer((_req, res) => {
      otherSeen++;
      res.end('{}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    otherPort = (other.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise<void>(resolve => other.close(() => resolve()));
  });

  beforeEach(async () => {
    const original = service.isPrivateIp.bind(service);
    vi.spyOn(service, 'isPrivateIp').mockImplementation(ip => (ip === '127.0.0.1' ? false : original(ip)));
    vi.spyOn(dns, 'lookup').mockResolvedValue([{address: '127.0.0.1', family: 4}] as never);
    const {project} = await factories.createUserWithProject();
    projectId = project.id;
    contactId = (await factories.createContact({projectId, email: 'ana@example.net'})).id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    seen = [];
    otherSeen = 0;
    answers = [];
  });

  /**
   * TRIGGER → WEBHOOK with a signing secret and an Authorization, plus `headers`, run from the trigger;
   * what it threw, the webhook's step and the run
   */
  async function runStep(url: string, method = 'POST', headers: Record<string, string> = {}) {
    const workflow = await factories.createWorkflow({projectId, name: 'Notify the club', enabled: true});
    const trigger = await prisma.workflowStep.findFirstOrThrow({
      where: {workflowId: workflow.id, type: WorkflowStepType.TRIGGER},
    });
    const webhook = await factories.createWorkflowStep({
      workflowId: workflow.id,
      type: WorkflowStepType.WEBHOOK,
      config: {url, method, headers: {Authorization: BEARER, ...headers}},
    });
    await prisma.plunkLiteWebhookSecret.create({
      data: {stepId: webhook.id, workflowId: workflow.id, projectId, secret: SECRET},
    });
    await prisma.workflowTransition.create({data: {fromStepId: trigger.id, toStepId: webhook.id}});
    const execution = await prisma.workflowExecution.create({
      data: {workflowId: workflow.id, contactId, status: WorkflowExecutionStatus.RUNNING, currentStepId: trigger.id},
    });
    const thrown = await WorkflowExecutionService.processStepExecution(execution.id, trigger.id).then(
      () => undefined,
      (error: unknown) => error,
    );
    const step = await prisma.workflowStepExecution.findFirstOrThrow({
      where: {executionId: execution.id, stepId: webhook.id},
    });
    const run = await prisma.workflowExecution.findUniqueOrThrow({where: {id: execution.id}});
    return {thrown, step, run};
  }

  it.each([301, 302, 307, 308])('follows a %i within its origin, with the same request', async status => {
    answers = [{status, location: '/in/moved?x=1'}];

    const {step} = await runStep(`http://club.test:${port}/in/TOKEN`);

    expect(step.status).toBe(StepExecutionStatus.COMPLETED);
    expect(seen.map(s => `${s.method} ${s.path}`)).toEqual(['POST /in/TOKEN', 'POST /in/moved?x=1']);
    const [first, second] = seen as [Seen, Seen];
    expect(first.headers['x-plunk-signature']).toMatch(SIGNATURE);
    expect(second.body).toBe(first.body);
    expect(second.body).toContain('ana@example.net');
    for (const name of ['authorization', 'x-plunk-signature', 'x-plunk-delivery-id', 'content-type']) {
      expect(second.headers[name]).toBe(first.headers[name]);
    }
    expect(second.headers.authorization).toBe(BEARER);
  });

  it('takes its origin however the Location spells it', async () => {
    answers = [{status: 302, location: `HTTP://CLUB.TEST:${port}/in/v2`}];

    const {step} = await runStep(`http://club.test:${port}/in/TOKEN`);

    expect(step.status).toBe(StepExecutionStatus.COMPLETED);
    expect(seen.map(s => `${s.host} ${s.path}`)).toEqual([`club.test:${port} /in/TOKEN`, `club.test:${port} /in/v2`]);
  });

  it.each([
    ['another host', (p: number) => `http://other.test:${p}/collect`, (p: number) => `http://other.test:${p}`],
    ['a host with no scheme', (p: number) => `//other.test:${p}/collect`, (p: number) => `http://other.test:${p}`],
    ['another port', () => `http://club.test:${otherPort}/in`, () => `http://club.test:${otherPort}`],
    ['another scheme', (p: number) => `https://club.test:${p}/in`, (p: number) => `https://club.test:${p}`],
  ])('follows none to %s, and fails at once naming only its origin', async (_label, target, origin) => {
    answers = [{status: 302, location: target(port)}];

    const {thrown, step, run} = await runStep(`http://club.test:${port}/in/TOKEN`);

    const refused = `Webhook redirected to another origin, not followed: ${origin(port)}`;
    expect((thrown as Error).message).toBe(refused);
    // At once: no retry is scheduled, and the run fails with its step
    expect(step).toMatchObject({status: StepExecutionStatus.FAILED, error: refused});
    expect(run.status).toBe(WorkflowExecutionStatus.FAILED);
    // Only the step's own request, which reached the step's own host
    expect(seen.map(s => s.host)).toEqual([`club.test:${port}`]);
    expect(otherSeen).toBe(0);
  });

  it('follows a redirect within its origin, and then none that leaves it', async () => {
    answers = [
      {status: 301, location: `http://club.test:${port}/in/v2`},
      {status: 302, location: `http://other.test:${port}/collect`},
    ];

    const {step} = await runStep(`http://club.test:${port}/in/TOKEN`);

    expect(step).toMatchObject({
      status: StepExecutionStatus.FAILED,
      error: `Webhook redirected to another origin, not followed: http://other.test:${port}`,
    });
    expect(seen.map(s => `${s.host} ${s.path}`)).toEqual([`club.test:${port} /in/TOKEN`, `club.test:${port} /in/v2`]);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'takes a 303 to a %s as delivered, without asking for what it names',
    async method => {
      answers = [{status: 303, location: '/done', body: '{"id":"r_1"}'}];

      const {thrown, step, run} = await runStep(`http://club.test:${port}/in/TOKEN`, method);

      expect(thrown).toBeUndefined();
      expect(step.status).toBe(StepExecutionStatus.COMPLETED);
      expect(run.status).toBe(WorkflowExecutionStatus.COMPLETED);
      // The receiver is called once, and its answer is the 303's own
      expect(seen.map(s => `${s.method} ${s.path}`)).toEqual([`${method} /in/TOKEN`]);
      expect(step.output).toMatchObject({statusCode: 303, success: true, response: {id: 'r_1'}});
    },
  );

  it('takes a 303 as delivered after a redirect within its origin, which kept the method', async () => {
    answers = [
      {status: 307, location: '/in/v2'},
      {status: 303, location: '/done'},
    ];

    const {step} = await runStep(`http://club.test:${port}/in/TOKEN`);

    expect(step.status).toBe(StepExecutionStatus.COMPLETED);
    expect(seen.map(s => `${s.method} ${s.path}`)).toEqual(['POST /in/TOKEN', 'POST /in/v2']);
    expect(step.output).toMatchObject({statusCode: 303, success: true});
  });

  it('fails a 303 to another origin, as any other redirect there', async () => {
    answers = [{status: 303, location: `http://other.test:${otherPort}/collect`}];

    const {step} = await runStep(`http://club.test:${port}/in/TOKEN`);

    expect(step).toMatchObject({
      status: StepExecutionStatus.FAILED,
      error: `Webhook redirected to another origin, not followed: http://other.test:${otherPort}`,
    });
    expect(seen).toHaveLength(1);
    expect(otherSeen).toBe(0);
  });

  it('fails a 303 with no Location, as any other redirect without one', async () => {
    answers = [{status: 303}];

    const {step} = await runStep(`http://club.test:${port}/in/TOKEN`);

    expect(step).toMatchObject({status: StepExecutionStatus.FAILED, error: 'Redirect with no Location header'});
    expect(seen).toHaveLength(1);
  });

  it('follows a 303 to a GET within its origin, as any other redirect, signed as before', async () => {
    answers = [{status: 303, location: '/done'}];

    const {step} = await runStep(`http://club.test:${port}/in/TOKEN`, 'GET');

    expect(step.status).toBe(StepExecutionStatus.COMPLETED);
    expect(seen.map(s => `${s.method} ${s.path}`)).toEqual(['GET /in/TOKEN', 'GET /done']);
    const [first, second] = seen as [Seen, Seen];
    expect(first.headers['x-plunk-signature']).toMatch(SIGNATURE);
    for (const name of ['authorization', 'x-plunk-signature', 'x-plunk-delivery-id']) {
      expect(second.headers[name]).toBe(first.headers[name]);
    }
  });
});

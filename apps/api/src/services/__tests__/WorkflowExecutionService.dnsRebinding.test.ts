import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import type {AddressInfo} from 'node:net';

import {StepExecutionStatus, WorkflowExecutionStatus, WorkflowStepType} from '@plunk/db';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {WebhookTransientError} from '../WebhookDelivery.js';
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

/**
 * DNS rebinding (GHSA-vgpm-vj5m-fxj9): the hostname must be resolved once, and
 * the socket must connect to the address that passed the private-IP check.
 *
 * A loopback fixture stands in for a public host: isPrivateIp is told that
 * 127.0.0.1 is public, so the test can observe where the connection lands.
 * Each test uses its own hostname because the agent keeps connections alive.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const service = WorkflowExecutionService as any;
const safeFetch = (url: string) => service.safeFetch(url, {method: 'GET'});

type LookupAnswer = {address: string; family: number}[];

describe('WorkflowExecutionService webhook DNS rebinding', () => {
  let server: http.Server;
  let port: number;
  let requests = 0;
  // Every User-Agent header of each request, as sent: Node keeps only the first of two
  let userAgents: string[][] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      requests++;
      userAgents.push(req.rawHeaders.filter((_, i, raw) => i % 2 === 1 && raw[i - 1]!.toLowerCase() === 'user-agent'));
      res.end('FIXTURE');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    requests = 0;
    userAgents = [];
  });

  const treatLoopbackAsPublic = () => {
    const original = service.isPrivateIp.bind(service);
    vi.spyOn(service, 'isPrivateIp').mockImplementation(ip => (ip === '127.0.0.1' ? false : original(ip)));
  };

  const answer = (...answers: LookupAnswer[]) => {
    const spy = vi.spyOn(dns, 'lookup');
    for (const a of answers) {
      spy.mockResolvedValueOnce(a as never);
    }
    return spy;
  };

  it('connects to the validated address and never resolves the name a second time', async () => {
    treatLoopbackAsPublic();
    // A rebinding server: "public" first, internal on any later query
    const lookup = answer([{address: '127.0.0.1', family: 4}], [{address: '10.0.0.1', family: 4}]);

    const response = await safeFetch(`http://rebind-once.test:${port}/`);

    expect(await response.text()).toBe('FIXTURE');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(requests).toBe(1);
  });

  it('rejects a name with one public and one internal record', async () => {
    treatLoopbackAsPublic();
    answer([
      {address: '127.0.0.1', family: 4},
      {address: '169.254.169.254', family: 4},
    ]);

    await expect(safeFetch(`http://mixed-records.test:${port}/`)).rejects.toThrow(
      'Webhook URL resolves to a private/internal IP address: 169.254.169.254',
    );
    expect(requests).toBe(0);
  });

  it('rejects a name that resolves to an internal address', async () => {
    answer([{address: '127.0.0.1', family: 4}]);

    await expect(safeFetch(`http://internal.test:${port}/`)).rejects.toThrow(
      'Webhook URL resolves to a private/internal IP address: 127.0.0.1',
    );
    expect(requests).toBe(0);
  });

  it('rejects an internal IP literal without a lookup', async () => {
    const lookup = vi.spyOn(dns, 'lookup');

    await expect(safeFetch(`http://127.0.0.1:${port}/`)).rejects.toThrow(
      'Webhook URL resolves to a private/internal IP address: 127.0.0.1',
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(requests).toBe(0);
  });

  it('resolves only the address family the socket asked for', async () => {
    treatLoopbackAsPublic();
    const lookup = answer([{address: '127.0.0.1', family: 4}]);

    const result = await new Promise<{address: unknown; family: unknown}>((resolve, reject) =>
      service.webhookLookup(
        'dual-stack.test',
        {family: 4, hints: 0},
        (err: Error | null, address: unknown, family: unknown) => (err ? reject(err) : resolve({address, family})),
      ),
    );

    expect(lookup).toHaveBeenCalledWith('dual-stack.test', {all: true, family: 4, hints: 0});
    expect(result).toEqual({address: '127.0.0.1', family: 4});
  });

  // Plunk Lite: a failure of the agent's lookup is told and retried as one before fetch was
  it('tells a name that does not resolve by host, and repeats only a DNS that could not answer', async () => {
    const dnsError = (code: string) => Object.assign(new Error(`getaddrinfo ${code}`), {code});
    vi.spyOn(dns, 'lookup').mockRejectedValueOnce(dnsError('ENOTFOUND')).mockRejectedValueOnce(dnsError('EAI_AGAIN'));

    const missing = await safeFetch(`http://missing.test:${port}/path?token=secret`).catch((e: unknown) => e);
    expect(missing).not.toBeInstanceOf(WebhookTransientError);
    expect((missing as Error).message).toBe('DNS lookup failed for missing.test: ENOTFOUND');

    const busy = await safeFetch(`http://busy.test:${port}/`).catch((e: unknown) => e);
    expect(busy).toBeInstanceOf(WebhookTransientError);
    expect((busy as Error).message).toBe('DNS lookup failed for busy.test: EAI_AGAIN');
    expect(requests).toBe(0);
  });

  it('tells a name that resolves to no address at all as one that does not resolve', async () => {
    answer([]);

    const empty = await safeFetch(`http://empty.test:${port}/`).catch((e: unknown) => e);

    expect(empty).not.toBeInstanceOf(WebhookTransientError);
    expect((empty as Error).message).toBe('DNS lookup failed for empty.test: ENOTFOUND');
    expect(requests).toBe(0);
  });

  // Plunk Lite: networkDefaults gives each of a host's addresses 2 s to connect, not Node's 250 ms.
  // The agent would lose that silently if undici passed the socket its own happy eyeballs options.
  it('leaves the time each address gets to connect to the process default', async () => {
    treatLoopbackAsPublic();
    answer([{address: '127.0.0.1', family: 4}]);
    const connect = vi.spyOn(net, 'connect');
    const ourLookup = vi.spyOn(service, 'webhookLookup');

    const response = await safeFetch(`http://attempt-timeout.test:${port}/`);

    expect(await response.text()).toBe('FIXTURE');
    expect(connect).toHaveBeenCalledTimes(1);
    expect(ourLookup).toHaveBeenCalledTimes(1);
    const options = connect.mock.calls[0]![0] as Record<string, unknown>;
    expect(options.lookup).toBeTypeOf('function');
    expect(options).not.toHaveProperty('autoSelectFamily');
    expect(options).not.toHaveProperty('autoSelectFamilyAttemptTimeout');
  });

  // Plunk Lite: a whole step, as a workflow runs it, through undici's fetch and the agent's lookup
  describe('a webhook step', () => {
    const prisma = getPrismaClient();
    let projectId: string;
    let contactId: string;

    beforeEach(async () => {
      const {project} = await factories.createUserWithProject();
      projectId = project.id;
      contactId = (await factories.createContact({projectId, email: 'ana@example.net'})).id;
    });

    /** TRIGGER → WEBHOOK, run from the trigger; what it threw, if anything, and the webhook's step */
    async function runStep(config: Record<string, unknown>) {
      const workflow = await factories.createWorkflow({projectId, name: 'Notify the club', enabled: true});
      const trigger = await prisma.workflowStep.findFirstOrThrow({
        where: {workflowId: workflow.id, type: WorkflowStepType.TRIGGER},
      });
      const webhook = await factories.createWorkflowStep({
        workflowId: workflow.id,
        type: WorkflowStepType.WEBHOOK,
        config,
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
      return {thrown, step};
    }

    it('fails, naming only the address, when its host resolves to an internal one, and sends nothing', async () => {
      // The fixture's own address, so that a request let through would be counted
      answer([{address: '127.0.0.1', family: 4}]);

      const {thrown, step} = await runStep({url: `http://internal-step.test:${port}/in/TOKEN`, method: 'POST'});

      const blocked = 'Webhook URL resolves to a private/internal IP address: 127.0.0.1';
      expect((thrown as Error).message).toBe(blocked);
      expect(step).toMatchObject({status: StepExecutionStatus.FAILED, error: blocked});
      expect(requests).toBe(0);
    });

    it('says it is node, as before undici, unless the step names its own User-Agent in any case', async () => {
      treatLoopbackAsPublic();
      answer([{address: '127.0.0.1', family: 4}], [{address: '127.0.0.1', family: 4}]);

      const plain = await runStep({url: `http://agent-default.test:${port}/in`, method: 'POST'});
      const own = await runStep({
        url: `http://agent-own.test:${port}/in`,
        method: 'POST',
        headers: {'user-agent': 'Club/1.0'},
      });

      expect(plain.step.status).toBe(StepExecutionStatus.COMPLETED);
      expect(own.step.status).toBe(StepExecutionStatus.COMPLETED);
      expect(userAgents).toEqual([['node'], ['Club/1.0']]);
    });
  });
});

import {StepExecutionStatus, WorkflowExecutionStatus, WorkflowStepType} from '@plunk/db';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {QueueService} from '../QueueService';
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
    queueWebhookRetry: vi.fn(async () => ({id: 'mock-retry'})),
    queueEmail: vi.fn(async () => ({id: 'mock-email-job-id'})),
  },
}));

const TOO_LONG = 'Webhook URL longer than 8192 characters';
const HOST_TOO_LONG = 'Webhook URL with a host name longer than DNS allows';

/**
 * Plunk Lite: the URL a webhook step requests is bounded once its variables are filled in, and so is
 * the one a redirect names. A URL of 71 characters rendered 4.8 MB of the event's data, which the
 * step's output stored; its scheme and its host went into the error of each run, whole.
 */
describe('WorkflowExecutionService - the URL a webhook step requests', () => {
  const prisma = getPrismaClient();
  const fetchMock = vi.fn<typeof fetch>();
  let projectId: string;
  let contactId: string;

  const redirectTo = (location: string) => async () => new Response(null, {status: 302, headers: {location}});

  beforeEach(async () => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response('{}', {status: 200}));
    vi.stubGlobal('fetch', fetchMock);
    const {project} = await factories.createUserWithProject();
    projectId = project.id;
    contactId = (await factories.createContact({projectId})).id;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A run of a workflow whose only step is a webhook to `url`, with `d` as the event's data */
  async function run(url: string, d = '') {
    const workflow = await factories.createWorkflow({projectId});
    const trigger = await prisma.workflowStep.findFirstOrThrow({
      where: {workflowId: workflow.id, type: WorkflowStepType.TRIGGER},
    });
    const step = await factories.createWorkflowStep({
      workflowId: workflow.id,
      type: WorkflowStepType.WEBHOOK,
      config: {url, method: 'POST'},
    });
    await prisma.workflowTransition.create({data: {fromStepId: trigger.id, toStepId: step.id}});
    const execution = await prisma.workflowExecution.create({
      data: {
        workflowId: workflow.id,
        contactId,
        status: WorkflowExecutionStatus.RUNNING,
        currentStepId: trigger.id,
        context: {d},
      },
    });

    const rejected: unknown = await WorkflowExecutionService.processStepExecution(execution.id, trigger.id).then(
      () => null,
      (error: unknown) => error,
    );
    const row = await prisma.workflowStepExecution.findFirstOrThrow({
      where: {executionId: execution.id, stepId: step.id},
    });
    return {error: rejected instanceof Error ? rejected.message : null, row};
  }

  /** The step failed for good with `message`, the one the run rejects with: no retry waits */
  function expectFailed({error, row}: Awaited<ReturnType<typeof run>>, message: string) {
    expect(error).toBe(message);
    expect(row).toMatchObject({status: StepExecutionStatus.FAILED, error: message});
    expect(QueueService.queueWebhookRetry).not.toHaveBeenCalled();
  }

  describe('once its variables are filled in', () => {
    it('fails the step when it renders megabytes, requesting nothing', async () => {
      const url = 'https://club.example.com/{% for i in (1..150) %}{{event.d}}{% endfor %}';

      expectFailed(await run(url, 'a'.repeat(32_000)), TOO_LONG);

      expect(fetchMock).not.toHaveBeenCalled();
    });

    // Plunk Lite: a variable can only sit after the host now, so what it fills in always parses
    it('fails on its length whatever its variables fill in, spaces too', async () => {
      expectFailed(await run('https://club.example.com/{{event.d}}', 'a b'.repeat(3_000)), TOO_LONG);
    });

    it('requests 8,192 characters, and not one more', async () => {
      const base = 'https://club.example.com/';

      const longest = await run(`${base}{{event.d}}`, 'a'.repeat(8_192 - base.length));
      expect(longest.row).toMatchObject({status: StepExecutionStatus.COMPLETED, output: {success: true}});
      expect((longest.row.output as {url: string}).url).toHaveLength(8_192);

      expectFailed(await run(`${base}{{event.d}}`, 'a'.repeat(8_193 - base.length)), TOO_LONG);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('as a redirect names it', () => {
    it('follows none to more than 8,192 characters', async () => {
      fetchMock.mockImplementationOnce(redirectTo(`https://other.example.com/${'a'.repeat(8_192)}`));

      expectFailed(await run('https://club.example.com/in'), TOO_LONG);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('follows none to a host name longer than DNS allows', async () => {
      fetchMock.mockImplementationOnce(redirectTo(`https://${'a'.repeat(300)}.example.com/`));

      expectFailed(await run('https://club.example.com/in'), HOST_TOO_LONG);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('names 32 characters of a scheme that is not allowed', async () => {
      fetchMock.mockImplementationOnce(redirectTo(`${'a'.repeat(8_000)}:x`));

      expectFailed(await run('https://club.example.com/in'), `Webhook URL scheme not allowed: ${'a'.repeat(32)}`);
    });
  });

  describe('as it is stored', () => {
    it('fails more than 2,048 characters as a configuration that fails its schema', async () => {
      const url = 'https://club.example.com/';

      expectFailed(
        await run(url + 'a'.repeat(2_049 - url.length)),
        'Invalid step configuration: url: A webhook URL can have at most 2,048 characters',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    // Plunk Lite: no longer filled in by a variable, which may not sit in the host
    it('requests a host name of 254 characters, and not one more', async () => {
      const longest = await run(`https://${'a'.repeat(254)}/`);
      expect(longest.row.status).toBe(StepExecutionStatus.COMPLETED);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      expectFailed(await run(`https://${'a'.repeat(255)}/`), HOST_TOO_LONG);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('counts a host name as punycode leaves it', async () => {
      expectFailed(await run(`https://${'漢.'.repeat(100)}com/`), HOST_TOO_LONG);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('fails a URL with a variable before its path, saved before that was refused, requesting nothing', async () => {
      expectFailed(
        await run('https://{{d}}/in', 'attacker.example'),
        'Invalid step configuration: url: A webhook URL can only have variables after its host',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    // What the URL parser skips or drops before the host: extra slashes, a backslash, a tab
    it.each(['https:///{{d}}/in', 'https://\\{{d}}/in', 'https://\t/{{d}}/in', 'https:{{d}}/in'])(
      'fails %j too, however its host is spelled',
      async url => {
        expectFailed(
          await run(url, 'attacker.example'),
          'Invalid step configuration: url: A webhook URL can only have variables after its host',
        );
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it('requests a URL with variables after its host, as before', async () => {
      const {row} = await run('https://club.example.com\\{{d}}?q={{d}}#{{d}}', 'x');
      expect(row.status).toBe(StepExecutionStatus.COMPLETED);
      expect(new URL(String(fetchMock.mock.calls[0]![0])).host).toBe('club.example.com');
    });

    it('names 32 characters of a scheme that is not allowed', async () => {
      expectFailed(
        await run(`${'a'.repeat(2_000)}://example.com/`),
        `Webhook URL scheme not allowed: ${'a'.repeat(32)}`,
      );
    });
  });
});

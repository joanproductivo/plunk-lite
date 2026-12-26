import {StepExecutionStatus, WorkflowExecutionStatus, WorkflowStepType} from '@plunk/db';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {WorkflowExecutionService} from '../WorkflowExecutionService';

vi.mock('../QueueService', () => ({
  QueueService: {
    queueWithoutWaiting: vi.fn(async (add: Promise<unknown>) => {
      await add.catch(() => undefined);
    }),
    queueEmail: vi.fn(async () => ({id: 'mock-email-job-id'})),
    queueWorkflowTimeout: vi.fn(async () => ({id: 'mock-timeout-job-id'})),
    cancelWorkflowTimeout: vi.fn(async () => true),
  },
}));

const URL = 'https://example.com/hook';

let projectId: string;
let contactId: string;
const prisma = getPrismaClient();

/** Headers `h0`..`h<count - 1>`, each a number: none is text, so each one fails the schema */
const numericHeaders = (count: number) => Object.fromEntries(Array.from({length: count}, (_, i) => [`h${i}`, i]));

/**
 * A workflow whose only step after the trigger is stored straight through Prisma, as a step saved
 * before WorkflowService checked webhooks, or copied by duplicate, can be; with a RUNNING execution
 * for the contact.
 */
async function createRun(type: WorkflowStepType, config: Record<string, unknown>, templateId?: string) {
  const workflow = await factories.createWorkflow({projectId});
  const trigger = await prisma.workflowStep.findFirstOrThrow({
    where: {workflowId: workflow.id, type: WorkflowStepType.TRIGGER},
  });
  const step = await factories.createWorkflowStep({workflowId: workflow.id, type, config, templateId});
  await prisma.workflowTransition.create({data: {fromStepId: trigger.id, toStepId: step.id}});
  const execution = await prisma.workflowExecution.create({
    data: {workflowId: workflow.id, contactId, status: WorkflowExecutionStatus.RUNNING, currentStepId: trigger.id},
  });

  return {
    /** What the run rejects with: what EventService logs, and BullMQ keeps in its job */
    start: async () => {
      try {
        await WorkflowExecutionService.processStepExecution(execution.id, trigger.id);
      } catch (error) {
        return error as Error;
      }
      throw new Error('the run did not fail');
    },
    stepRow: () => prisma.workflowStepExecution.findFirstOrThrow({where: {executionId: execution.id, stepId: step.id}}),
    status: async () => (await prisma.workflowExecution.findUniqueOrThrow({where: {id: execution.id}})).status,
    alert: () => prisma.plunkLiteFailure.findFirst({where: {projectId, sourceKey: `workflow:${workflow.id}`}}),
  };
}

/**
 * Plunk Lite: a step whose stored configuration fails its schema fails with a short error. zod's own
 * error listed every problem: 20,000 headers that were not text made 3.6 MB, stored in the step's
 * row, logged twice and left in Redis on each run.
 */
describe('WorkflowExecutionService - a step configuration that fails its schema', () => {
  beforeEach(async () => {
    const {project} = await factories.createUserWithProject();
    projectId = project.id;
    contactId = (await factories.createContact({projectId, subscribed: true})).id;
  });

  it('fails a webhook with 20,000 headers that are not text with a short error', async () => {
    const run = await createRun(WorkflowStepType.WEBHOOK, {url: URL, headers: numericHeaders(20_000)});

    const error = await run.start();

    expect(error.message.length).toBeLessThan(4096);
    expect(error.stack!.length).toBeLessThan(4096);
    const row = await run.stepRow();
    expect(row.status).toBe(StepExecutionStatus.FAILED);
    expect(row.error).toBe('Invalid step configuration: headers: A webhook step can have at most 50 headers');
    expect(await run.status()).toBe(WorkflowExecutionStatus.FAILED);
    expect((await run.alert())?.lastError).toBe(row.error);
  });

  it('fails a webhook with a URL of 1.9 MB without naming it', async () => {
    const run = await createRun(WorkflowStepType.WEBHOOK, {url: URL.padEnd(1_900_000, 'a')});

    const error = await run.start();

    expect(error.message).toBe('Invalid step configuration: url: A webhook URL can have at most 2,048 characters');
    expect((await run.stepRow()).error).toBe(error.message);
  });

  it('lists five of 50 headers that are not text, and counts the rest', async () => {
    const run = await createRun(WorkflowStepType.WEBHOOK, {url: URL, headers: numericHeaders(50)});

    await run.start();

    const {error} = await run.stepRow();
    expect(error!.split('; ')).toHaveLength(5);
    expect(error).toMatch(/ \(and 45 more\)$/);
  });

  it('stores the error when cutting a header name short splits an emoji, and fails the run', async () => {
    // `headers.` and 191 letters are 199 characters: the cut at 200 keeps half of the emoji
    const run = await createRun(WorkflowStepType.WEBHOOK, {url: URL, headers: {[`${'k'.repeat(191)}😀`]: 1}});

    await run.start();

    const row = await run.stepRow();
    expect(row.status).toBe(StepExecutionStatus.FAILED);
    expect(row.error).toContain('\ufffd…: Invalid input: expected string, received number');
    expect(await run.status()).toBe(WorkflowExecutionStatus.FAILED);
    expect(await run.alert()).not.toBeNull();
  });

  it('names the branch whose operator a multi-branch condition got wrong', async () => {
    const run = await createRun(WorkflowStepType.CONDITION, {
      mode: 'multi',
      field: 'data.plan',
      branches: [{id: 'a', name: 'A', operator: 'nope', value: 'x'}],
    });

    await run.start();

    expect((await run.stepRow()).error).toMatch(
      /^Invalid step configuration: branches\.0\.operator: Invalid option: expected one of /,
    );
  });

  // One case for each place the engine checks a stored configuration, so that none goes back to zod's error
  it.each([
    {site: 'SEND_EMAIL', type: WorkflowStepType.SEND_EMAIL, config: {}, withTemplate: true},
    {site: 'DELAY by duration', type: WorkflowStepType.DELAY, config: {}},
    {site: 'DELAY until a date', type: WorkflowStepType.DELAY, config: {until: 'x'}},
    {site: 'WAIT_FOR_EVENT', type: WorkflowStepType.WAIT_FOR_EVENT, config: {}},
    {site: 'CONDITION', type: WorkflowStepType.CONDITION, config: {}},
    {site: 'WEBHOOK', type: WorkflowStepType.WEBHOOK, config: {}},
    {site: 'UPDATE_CONTACT', type: WorkflowStepType.UPDATE_CONTACT, config: {}},
  ])('fails $site with the short error', async ({type, config, withTemplate}) => {
    const templateId = withTemplate ? (await factories.createTemplate({projectId})).id : undefined;
    const run = await createRun(type, config, templateId);

    await run.start();

    const row = await run.stepRow();
    expect(row.status).toBe(StepExecutionStatus.FAILED);
    expect(row.error).toMatch(/^Invalid step configuration: /);
    expect(await run.status()).toBe(WorkflowExecutionStatus.FAILED);
  });
});

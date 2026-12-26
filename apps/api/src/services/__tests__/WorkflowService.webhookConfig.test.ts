import {WorkflowExecutionStatus, WorkflowStepType} from '@plunk/db';
import {beforeEach, describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {WorkflowService} from '../WorkflowService';

const URL = 'https://example.com/hook';
const POSITION = {x: 0, y: 0};

const headers = (count: number) => Object.fromEntries(Array.from({length: count}, (_, i) => [`h${i}`, `v${i}`]));

const TOO_MANY = {
  code: 400,
  errorCode: 'VALIDATION_ERROR',
  message: 'Invalid step configuration: headers: A webhook step can have at most 50 headers',
};
const NOT_TEXT = {
  code: 400,
  errorCode: 'VALIDATION_ERROR',
  message: 'Invalid step configuration: headers.A: Invalid input: expected string, received number',
};
const URL_TOO_LONG = {
  code: 400,
  errorCode: 'VALIDATION_ERROR',
  message: 'Invalid step configuration: url: A webhook URL can have at most 2,048 characters',
};
const NOT_A_URL = {
  code: 400,
  errorCode: 'VALIDATION_ERROR',
  message: 'Invalid step configuration: url: Invalid URL',
};
const VARIABLE_ORIGIN = {
  code: 400,
  errorCode: 'VALIDATION_ERROR',
  message: 'Invalid step configuration: url: A webhook URL can only have variables after its host',
};

/**
 * Plunk Lite: a webhook step's URL and headers are checked when it is saved. One that fails its schema
 * would fail every run of the step; the rest of its configuration is checked when it runs.
 */
describe('WorkflowService - the URL and the headers of a webhook step', () => {
  const prisma = getPrismaClient();
  let projectId: string;
  let workflowId: string;
  let triggerId: string;

  beforeEach(async () => {
    const {project} = await factories.createUserWithProject();
    projectId = project.id;
    workflowId = (await factories.createWorkflow({projectId})).id;
    triggerId = (await prisma.workflowStep.findFirstOrThrow({where: {workflowId, type: WorkflowStepType.TRIGGER}})).id;
  });

  const add = (type: WorkflowStepType, config: Record<string, unknown>) =>
    WorkflowService.addStep(projectId, workflowId, {type, name: 'Step', position: POSITION, config});

  /** A step after the trigger, and the transition that leads to it */
  async function transition() {
    const step = await factories.createWorkflowStep({workflowId, type: WorkflowStepType.UPDATE_CONTACT});
    return prisma.workflowTransition.create({data: {fromStepId: triggerId, toStepId: step.id}});
  }

  it('refuses more than 50 headers, or one that is not text, when a webhook is added', async () => {
    await expect(add(WorkflowStepType.WEBHOOK, {url: URL, headers: headers(51)})).rejects.toMatchObject(TOO_MANY);
    await expect(add(WorkflowStepType.WEBHOOK, {url: URL, headers: {A: 1}})).rejects.toMatchObject(NOT_TEXT);
    expect(await prisma.workflowStep.count({where: {workflowId, type: WorkflowStepType.WEBHOOK}})).toBe(0);
  });

  it('refuses them when a webhook is updated, and leaves the step as it was', async () => {
    const step = await add(WorkflowStepType.WEBHOOK, {url: URL, method: 'POST', headers: {A: 'b'}});

    await expect(
      WorkflowService.updateStep(projectId, workflowId, step.id, {config: {url: URL, headers: headers(51)}}),
    ).rejects.toMatchObject(TOO_MANY);
    await expect(
      WorkflowService.updateStep(projectId, workflowId, step.id, {config: {url: URL, headers: {A: 1}}}),
    ).rejects.toMatchObject(NOT_TEXT);

    expect((await prisma.workflowStep.findUniqueOrThrow({where: {id: step.id}})).config).toEqual({
      url: URL,
      method: 'POST',
      headers: {A: 'b'},
    });
  });

  it('refuses a URL of more than 2,048 characters, one that is not a URL, or one with a variable before its path, wherever a webhook is saved', async () => {
    const step = await add(WorkflowStepType.WEBHOOK, {url: URL});
    const {id} = await transition();

    for (const [url, refused] of [
      [URL.padEnd(2049, 'a'), URL_TOO_LONG],
      ['club.example.com', NOT_A_URL],
      // The event's or the contact's data would choose where the step goes
      ['https://{{event.host}}/in/{{data.id}}', VARIABLE_ORIGIN],
      ['https://club.example.com{{data.suffix}}/in', VARIABLE_ORIGIN],
      ['https://{{data.user}}@club.example.com/in', VARIABLE_ORIGIN],
    ] as const) {
      const config = {url, method: 'POST', headers: {A: 'b'}};
      await expect(add(WorkflowStepType.WEBHOOK, config)).rejects.toMatchObject(refused);
      await expect(WorkflowService.updateStep(projectId, workflowId, step.id, {config})).rejects.toMatchObject(refused);
      await expect(
        WorkflowService.insertStepOnTransition(projectId, workflowId, id, {
          type: WorkflowStepType.WEBHOOK,
          name: 'Step',
          config,
        }),
      ).rejects.toMatchObject(refused);
    }

    expect(await prisma.workflowStep.findMany({where: {workflowId, type: WorkflowStepType.WEBHOOK}})).toMatchObject([
      {id: step.id, config: {url: URL}},
    ]);
  });

  it('saves a URL of 2,048 characters, one with variables after its host, and headers without a URL yet', async () => {
    for (const config of [
      {url: URL.padEnd(2048, 'a')},
      {url: 'https://club.example.com/in/{{data.id}}?from={{event.source}}#{{id}}'},
      {headers: {A: 'b'}},
    ]) {
      expect((await add(WorkflowStepType.WEBHOOK, config)).config).toEqual(config);
    }
  });

  it('refuses them before saying the workflow has runs in progress', async () => {
    const step = await add(WorkflowStepType.WEBHOOK, {url: URL, headers: {A: 'b'}});
    const {id: contactId} = await factories.createContact({projectId});
    await prisma.workflow.update({where: {id: workflowId}, data: {enabled: true}});
    await prisma.workflowExecution.create({
      data: {workflowId, contactId, status: WorkflowExecutionStatus.RUNNING, currentStepId: triggerId},
    });

    await expect(
      WorkflowService.updateStep(projectId, workflowId, step.id, {config: {url: URL, headers: headers(51)}}),
    ).rejects.toMatchObject(TOO_MANY);
    await expect(
      WorkflowService.updateStep(projectId, workflowId, step.id, {config: {url: URL, headers: {A: 'c'}}}),
    ).rejects.toMatchObject({code: 409});
  });

  it('refuses them when a webhook is inserted between two steps', async () => {
    const {id} = await transition();

    await expect(
      WorkflowService.insertStepOnTransition(projectId, workflowId, id, {
        type: WorkflowStepType.WEBHOOK,
        name: 'Step',
        config: {url: URL, headers: headers(51)},
      }),
    ).rejects.toMatchObject(TOO_MANY);
    await expect(
      WorkflowService.insertStepOnTransition(projectId, workflowId, id, {
        type: WorkflowStepType.WEBHOOK,
        name: 'Step',
        config: {url: URL, headers: {A: 1}},
      }),
    ).rejects.toMatchObject(NOT_TEXT);
    expect(await prisma.workflowStep.count({where: {workflowId, type: WorkflowStepType.WEBHOOK}})).toBe(0);
  });

  it('saves a webhook with no configuration yet, and one as the dashboard saves it', async () => {
    const empty = await add(WorkflowStepType.WEBHOOK, {});
    const fifty = await add(WorkflowStepType.WEBHOOK, {url: URL, method: 'POST', headers: headers(50)});
    const {id} = await transition();
    const inserted = await WorkflowService.insertStepOnTransition(projectId, workflowId, id, {
      type: WorkflowStepType.WEBHOOK,
      name: 'Step',
      config: {url: URL, method: 'POST', headers: {A: 'b'}},
    });

    expect(empty.config).toEqual({});
    expect(fifty.config).toMatchObject({headers: headers(50)});
    expect(inserted.config).toMatchObject({headers: {A: 'b'}});
    await expect(
      WorkflowService.updateStep(projectId, workflowId, empty.id, {config: {url: URL, headers: {A: 'b'}}}),
    ).resolves.toMatchObject({config: {url: URL, headers: {A: 'b'}}});
  });

  it('checks a webhook only, and not on a change of name alone', async () => {
    const other = await add(WorkflowStepType.UPDATE_CONTACT, {updates: {plan: 'pro'}, url: 'x', headers: {A: 1}});
    const step = await factories.createWorkflowStep({
      workflowId,
      type: WorkflowStepType.WEBHOOK,
      config: {url: 'x', headers: {A: 1}},
    });

    expect(other.config).toMatchObject({url: 'x', headers: {A: 1}});
    await expect(
      WorkflowService.updateStep(projectId, workflowId, step.id, {name: 'Renamed', position: {x: 10, y: 10}}),
    ).resolves.toMatchObject({name: 'Renamed'});
  });
});

import type {WorkflowStep, WorkflowTransition} from '@plunk/db';
import {WorkflowStepConfigSchemas} from '@plunk/shared';
import type {UpdateContactSegmentChanges} from '@plunk/types';

type StepSettings = Pick<WorkflowStep, 'name' | 'type' | 'config' | 'templateId'>;

/** A workflow's step with what it is connected to, as `GET /workflows/:id` returns it */
export type ConnectedStep = StepSettings & {
  outgoingTransitions?: Pick<WorkflowTransition, 'condition'>[];
  incomingTransitions?: unknown[];
};

export function getStepConfig(step: {config: unknown}): Record<string, unknown> {
  return step.config && typeof step.config === 'object' && !Array.isArray(step.config)
    ? (step.config as Record<string, unknown>)
    : {};
}

/** The field a condition checks, whether saved as text or as an object holding it (the old format) */
export function conditionField(config: Record<string, unknown>): string {
  const field =
    config.field && typeof config.field === 'object' ? (config.field as {field?: unknown}).field : config.field;
  return String(field ?? '');
}

/** Whether an Update contact step's config changes anything: data, subscription or segments */
export function hasUpdateContactAction(config: {updates?: unknown; subscriptionAction?: unknown; segments?: unknown}) {
  const hasUpdates = !!config.updates && typeof config.updates === 'object' && Object.keys(config.updates).length > 0;
  const hasSubscriptionAction =
    typeof config.subscriptionAction === 'string' &&
    config.subscriptionAction !== 'none' &&
    config.subscriptionAction !== '';
  const segments = (config.segments ?? {}) as Partial<UpdateContactSegmentChanges>;
  const hasSegmentChanges = [segments.add, segments.remove].some(ids => Array.isArray(ids) && ids.length > 0);
  return hasUpdates || hasSubscriptionAction || hasSegmentChanges;
}

/** What a step's own settings still miss for it to run */
export function stepProblems(step: StepSettings): string[] {
  const config = getStepConfig(step);
  const problems: string[] = [];

  switch (step.type) {
    case 'SEND_EMAIL':
      if (!step.templateId) {
        problems.push(`"${step.name}" step is missing an email template`);
      }
      break;

    case 'DELAY':
      // Plunk Lite: or a wait until a date
      if (!WorkflowStepConfigSchemas.delay.safeParse(config).success) {
        problems.push(`"${step.name}" step has a missing or invalid delay (a duration, or a date and time zone)`);
      }
      break;

    case 'CONDITION':
      if (config.mode === 'multi') {
        if (!config.field) {
          problems.push(`"${step.name}" step is missing condition field`);
        }
        if (!Array.isArray(config.branches) || config.branches.length === 0) {
          problems.push(`"${step.name}" step needs at least one branch`);
        }
      } else {
        if (!conditionField(config) || !config.operator) {
          problems.push(`"${step.name}" step is missing condition configuration (field or operator)`);
        }
        const needsValue = !['exists', 'notExists'].includes(String(config.operator || ''));
        if (needsValue && (config.value === undefined || config.value === null || config.value === '')) {
          problems.push(`"${step.name}" step is missing a value for the condition`);
        }
      }
      break;

    case 'WAIT_FOR_EVENT':
      if (!config.eventName) {
        problems.push(`"${step.name}" step is missing event name`);
      }
      break;

    case 'WEBHOOK':
      if (!config.url) {
        problems.push(`"${step.name}" step is missing webhook URL`);
      }
      break;

    case 'UPDATE_CONTACT':
      if (!hasUpdateContactAction(config)) {
        problems.push(`"${step.name}" step is missing contact updates, a subscription action or a segment`);
      }
      break;
  }

  return problems;
}

/** The branches of a condition with nothing connected, as the error names them */
function unconnectedBranches(step: ConnectedStep): string | null {
  const config = getStepConfig(step);
  const isConnected = (id: unknown) =>
    step.outgoingTransitions?.some(
      ({condition}) => condition && typeof condition === 'object' && 'branch' in condition && condition.branch === id,
    );

  if (config.mode === 'multi' && Array.isArray(config.branches)) {
    const branches = [...(config.branches as {id: string; name?: string}[]), {id: 'default', name: 'Default'}];
    const missing = branches.filter(branch => !isConnected(branch.id)).map(branch => branch.name || branch.id);
    return missing.length > 0
      ? `"${step.name}" condition step is missing connections for: ${missing.join(', ')}`
      : null;
  }
  return isConnected('yes') && isConnected('no')
    ? null
    : `"${step.name}" condition step must have both YES and NO branches connected`;
}

/** Why a workflow can't be enabled yet: what its steps miss, and how they are connected */
export function workflowProblems(steps: ConnectedStep[]): string[] {
  if (steps.length === 0) {
    return ['Workflow must have at least one step'];
  }

  const problems = steps.flatMap(stepProblems);

  for (const step of steps) {
    const connections = (step.incomingTransitions?.length ?? 0) + (step.outgoingTransitions?.length ?? 0);
    if (step.type !== 'TRIGGER' && step.type !== 'EXIT' && connections === 0) {
      problems.push(`"${step.name}" step is not connected to the workflow`);
    }
  }

  if (!steps.some(step => step.type === 'TRIGGER')) {
    problems.push('Workflow must have a trigger step');
  }

  for (const step of steps) {
    const unconnected = step.type === 'CONDITION' ? unconnectedBranches(step) : null;
    if (unconnected) problems.push(unconnected);
  }

  return problems;
}

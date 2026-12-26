import type {Workflow} from '@plunk/db';
import type {WorkflowSchemas} from '@plunk/shared';
import {toast} from 'sonner';

import {network} from '../lib/network';
import {type ConnectedStep, workflowProblems} from '../lib/workflowProblems';

/**
 * Enables or disables a workflow, from the list or from its page, saying how it went. One that is
 * not ready to run is not enabled: its problems are listed instead, read from the server because
 * the list doesn't have the steps. Returns whether it changed.
 */
export async function setWorkflowEnabled(workflowId: string, enabled: boolean): Promise<boolean> {
  try {
    if (enabled) {
      const {steps} = await network.fetch<{steps: ConnectedStep[]}>('GET', `/workflows/${workflowId}`);
      const problems = workflowProblems(steps);
      if (problems.length > 0) {
        toast.error(
          <div>
            <div className="font-semibold mb-1">Cannot enable workflow</div>
            <ul className="list-disc list-inside text-sm">
              {problems.map(problem => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>,
          {duration: 8000},
        );
        return false;
      }
    }

    await network.fetch<Workflow, typeof WorkflowSchemas.update>('PATCH', `/workflows/${workflowId}`, {enabled});
    toast.success(`Workflow ${enabled ? 'enabled' : 'disabled'}`);
    return true;
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Couldn’t change the workflow. Try again.');
    return false;
  }
}

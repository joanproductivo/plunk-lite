// @vitest-environment happy-dom
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {network} from '../../lib/network';
import {WorkflowBuilder} from '../WorkflowBuilder';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('../../lib/network', () => ({network: {fetch: vi.fn()}}));
// The canvas needs sizes happy-dom does not have: only the «Add step» nodes, as buttons
vi.mock('@xyflow/react', async importOriginal => ({
  ...(await importOriginal<object>()),
  ReactFlow: ({nodes}: {nodes: {id: string; type: string; data: {onClick?: () => void}}[]}) =>
    nodes
      .filter(node => node.type === 'addStep')
      .map(node => <button key={node.id} data-add-step onClick={node.data.onClick} />),
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

/** Plunk Lite: an exit is saved with the reason its dialog shows, as that one only sends what changes */
it.each([
  ['Exit', 'EXIT', {reason: 'completed'}],
  ['Delay', 'DELAY', {}],
])('adds a step of type %s with its configuration', async (label, type, config) => {
  vi.mocked(network.fetch).mockResolvedValue({id: 'new'} as never);
  const step = {
    id: 'trigger',
    name: 'Start',
    type: 'TRIGGER',
    config: {},
    outgoingTransitions: [],
    incomingTransitions: [],
  };
  // Its lists keep their identity between renders, as SWR's do
  const props = {steps: [step] as never, parked: [], stepWaits: []};
  await act(async () => root.render(<WorkflowBuilder workflowId="wf" {...props} onUpdate={() => {}} />));

  await act(async () => container.querySelector<HTMLButtonElement>('[data-add-step]')!.click());
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(button =>
    button.textContent?.startsWith(label),
  )!;
  await act(async () => option.click());

  expect(vi.mocked(network.fetch).mock.calls[0]).toMatchObject(['POST', '/workflows/wf/steps', {type}]);
  expect((vi.mocked(network.fetch).mock.calls[0]![2] as {config: unknown}).config).toEqual(config);
});

// @vitest-environment happy-dom
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {toast} from 'sonner';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {network} from '../../lib/network';
import WorkflowEditorPage from '../../pages/workflows/[id]';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/router', () => ({
  useRouter: () => ({query: {id: 'wf'}, isReady: true, pathname: '/workflows/[id]', push: vi.fn()}),
}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('../../lib/network', () => ({network: {fetch: vi.fn(async () => ({}))}}));
vi.mock('../DashboardLayout', () => ({
  DashboardLayout: ({children}: {children: React.ReactNode}) => <div>{children}</div>,
}));
vi.mock('../WorkflowBuilder', () => ({WorkflowBuilder: () => null}));

const workflow = {
  id: 'wf',
  name: 'Welcome',
  description: 'Says hello',
  enabled: false,
  allowReentry: false,
  triggerConfig: {eventName: 'user.signup'},
  steps: [{id: 't', name: 'Start', type: 'TRIGGER', config: {}, outgoingTransitions: [], incomingTransitions: []}],
};

describe('WorkflowEditorPage', () => {
  let root: Root;
  let container: HTMLDivElement;

  async function open(steps: object[] = workflow.steps, extra: object = {}) {
    const answer = {...workflow, steps, ...extra};
    vi.mocked(network.fetch).mockImplementation(async method => (method === 'GET' ? answer : {}) as never);
    await act(async () =>
      root.render(
        <SWRConfig
          value={{
            provider: () => new Map(),
            fetcher: async (url: string) =>
              url === '/workflows/wf' ? answer : url === '/events/names' ? {eventNames: ['user.signup']} : {total: 0},
            dedupingInterval: 0,
          }}
        >
          <WorkflowEditorPage />
        </SWRConfig>,
      ),
    );
    await vi.waitFor(() => expect(container.querySelector('h1')?.textContent).toBe('Welcome'));
  }

  const button = (name: string) =>
    [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!;

  async function type(selector: string, value: string) {
    const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!;
    await act(async () => {
      setter.call(field, value);
      field.dispatchEvent(new Event('input', {bubbles: true}));
    });
  }

  /** Saves the settings and returns what they sent, as JSON does it: without what is undefined */
  async function save() {
    await act(async () => document.querySelector('form')!.requestSubmit());
    const [, , body] = vi.mocked(network.fetch).mock.calls.find(([method]) => method === 'PATCH')!;
    return JSON.parse(JSON.stringify(body)) as object;
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.clearAllMocks();
  });

  it('renames a workflow without sending its trigger, which the API refuses while contacts are in it', async () => {
    await open();
    await act(async () => button('Settings').click());
    await type('#name', 'Hello');

    expect(await save()).toEqual({name: 'Hello', description: 'Says hello', allowReentry: false});
  });

  it('empties the description', async () => {
    await open();
    await act(async () => button('Settings').click());
    await type('#description', '');

    expect(await save()).toEqual(expect.objectContaining({description: ''}));
  });

  it('does not save without an event', async () => {
    await open(workflow.steps, {triggerConfig: null});
    await act(async () => button('Settings').click());
    await act(async () => document.querySelector('form')!.requestSubmit());

    expect(toast.error).toHaveBeenCalledWith('Choose the event that triggers the workflow');
    expect(network.fetch).not.toHaveBeenCalled();
  });

  it('sends the trigger when the event changes', async () => {
    await open();
    await act(async () => button('Settings').click());
    await act(async () => document.querySelector<HTMLButtonElement>('#eventName')!.click());
    await type('[cmdk-input]', 'user.created');
    await act(async () => {
      document
        .querySelector('[cmdk-input]')!
        .dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    });

    expect(await save()).toEqual(expect.objectContaining({triggerConfig: {eventName: 'user.created'}}));
  });

  it('lists the same problems in its notice and when enabling', async () => {
    const problem = '"Pause" step has a missing or invalid delay (a duration, or a date and time zone)';
    await open([
      ...workflow.steps,
      {id: 'd', name: 'Pause', type: 'DELAY', config: {}, outgoingTransitions: [], incomingTransitions: [{}]},
    ]);
    expect(container.textContent).toContain(problem);

    await act(async () => button('Enable').click());

    expect(vi.mocked(network.fetch).mock.calls.every(([method]) => method === 'GET')).toBe(true);
    expect(JSON.stringify(vi.mocked(toast.error).mock.calls[0]![0])).toContain('missing or invalid delay');
  });
});

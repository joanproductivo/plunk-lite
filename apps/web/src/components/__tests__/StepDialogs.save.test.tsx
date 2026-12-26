// @vitest-environment happy-dom
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {SWRConfig} from 'swr';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {network} from '../../lib/network';
import {EditStepDialog} from '../workflow-steps';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('../../lib/network', () => ({network: {fetch: vi.fn(async () => ({}))}}));

const TEMPLATE = '3f0f7c1e-0f4b-4d8e-9d0a-1c2b3a4d5e6f';
const TOMORROW = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16);

const typedFields = [
  {field: 'contact.data.code', type: 'string', category: 'Custom Data'},
  {field: 'contact.data.city', type: 'string', category: 'Custom Data'},
  {field: 'contact.data.points', type: 'number', category: 'Custom Data'},
  {field: 'contact.subscribed', type: 'boolean', category: 'Contact Fields'},
  {field: 'contact.data.visit', type: 'date', category: 'Custom Data'},
  {field: 'event.amount', type: 'string', category: 'Event Data'},
];

const RESPONSES: Record<string, unknown> = {
  '/workflows/wf': {triggerConfig: null},
  '/workflows/fields': {fields: typedFields.map(f => f.field), typedFields},
  '/events/names': {eventNames: []},
  '/segments': [],
};

let root: Root;
let container: HTMLDivElement;

async function open(type: string, config: Record<string, unknown>, extra: object = {}, waitsForFields = true) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <SWRConfig
        value={{
          provider: () => new Map(),
          fetcher: async (url: string) => RESPONSES[url] ?? {data: []},
          dedupingInterval: 0,
        }}
      >
        <EditStepDialog
          step={{id: 'step', name: 'Step', type, config, outgoingTransitions: [], ...extra} as never}
          workflowId="wf"
          open
          onOpenChange={() => {}}
          onSuccess={() => {}}
        />
      </SWRConfig>,
    ),
  );
  if (!waitsForFields) return;
  await vi.waitFor(() => expect(document.body.textContent).not.toContain('Loading fields'));
}

const form = () => document.querySelector('form')!;

async function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });
}

/** Picks an option of a Radix select through the native one it keeps for forms */
async function choose(value: string) {
  const select = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === value))!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', {bubbles: true}));
  });
}

const rename = () => type([...form().querySelectorAll('input')].find(i => i.value === 'Step')!, 'Renamed');
const typeValue = (text: string) => type(document.querySelector<HTMLInputElement>('#editConditionValue')!, text);

/** Saves the dialog and returns what it sent */
async function save() {
  await act(async () => form().requestSubmit());
  expect(network.fetch).toHaveBeenCalledTimes(1);
  const [method, url, body] = vi.mocked(network.fetch).mock.calls[0]!;
  expect([method, url]).toEqual(['PATCH', '/workflows/wf/steps/step']);
  return body as {name: string; config?: Record<string, unknown>; templateId?: string};
}

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

/** The API refuses a step's settings while contacts are in the workflow, but takes a new name */
describe('renaming a step', () => {
  // As the API or the MCP may write them: without the keys the dialogs add
  it.each([
    ['SEND_EMAIL', {templateId: TEMPLATE}, {templateId: TEMPLATE, template: {id: TEMPLATE, name: 'Hello'}}],
    ['DELAY', {amount: 2, unit: 'days'}, {}],
    ['DELAY', {until: TOMORROW, timezone: 'UTC'}, {}],
    ['CONDITION', {field: 'contact.data.code', operator: 'equals', value: 1000}, {}],
    ['CONDITION', {field: {field: 'contact.data.code'}, operator: 'equals', value: 'a'}, {}],
    ['CONDITION', {field: 'contact.subscribed', operator: 'exists'}, {}],
    [
      'CONDITION',
      {mode: 'multi', field: 'contact.data.points', branches: [{id: 'a', name: 'A', operator: 'equals', value: '5'}]},
      {},
    ],
    ['WAIT_FOR_EVENT', {eventName: 'order.paid'}, {}],
    ['WAIT_FOR_EVENT', {eventName: 'order.paid', timeout: 90}, {}],
    ['WEBHOOK', {url: 'https://example.com/hook'}, {}],
    ['UPDATE_CONTACT', {updates: {plan: 'pro'}}, {}],
    ['EXIT', {reason: 'other'}, {}],
    // The MCP leaves the reason out when it is not given one
    ['EXIT', {}, {}],
  ])('sends only the name of a %s with %j', async (type, config, extra) => {
    await open(type, config, extra);
    await rename();

    expect(await save()).toEqual({name: 'Renamed'});
  });

  it('saves what a new DELAY proposes, though nobody touched it', async () => {
    await open('DELAY', {});

    expect(await save()).toEqual({name: 'Step', config: {amount: 24, unit: 'hours'}});
  });

  describe('without the types of the fields', () => {
    const fields = RESPONSES['/workflows/fields'];
    const condition = {field: 'contact.data.city', operator: 'equals', value: 'a'};
    afterEach(() => {
      RESPONSES['/workflows/fields'] = fields;
    });

    it.each([
      ['are still loading', () => new Promise(() => {})],
      ['could not be loaded', () => Promise.reject(new Error('Down'))],
    ])('does not save a typed value when they %s', async (_, response) => {
      RESPONSES['/workflows/fields'] = response();
      await open('CONDITION', condition, {}, false);
      await typeValue('2000');
      await act(async () => form().requestSubmit());

      expect(network.fetch).not.toHaveBeenCalled();
    });

    it('still renames the step', async () => {
      RESPONSES['/workflows/fields'] = Promise.reject(new Error('Down'));
      await open('CONDITION', condition, {}, false);
      await rename();

      expect(await save()).toEqual({name: 'Renamed'});
    });
  });

  it.each([
    ['2026-11-04T10:30', '2026-11-04'],
    ['TBD', 'TBD'],
  ])('saves %j on a branch of a date as %j', async (typed, saved) => {
    const branch = {id: 'a', name: 'A', operator: 'equals', value: '2026-01-01'};
    await open('CONDITION', {mode: 'multi', field: 'contact.data.visit', branches: [branch]});
    await type([...form().querySelectorAll('input')].find(i => i.value === '2026-01-01')!, typed);

    expect((await save()).config).toMatchObject({branches: [{value: saved}]});
  });

  it('shows a wait without a time limit as such, and one of 90 seconds as minutes', async () => {
    await open('WAIT_FOR_EVENT', {eventName: 'order.paid'});
    expect([...form().querySelectorAll<HTMLInputElement>('input[type=number]')].map(i => i.value)).toEqual(['0']);
    await act(async () => root.unmount());

    await open('WAIT_FOR_EVENT', {eventName: 'order.paid', timeout: 90});
    expect([...form().querySelectorAll<HTMLInputElement>('input[type=number]')].map(i => i.value)).toEqual(['2']);
    expect(form().textContent).toContain('Minutes');
  });

  it('keeps a time limit of 90 seconds when something else changes', async () => {
    await open('WAIT_FOR_EVENT', {eventName: 'order.paid', timeout: 90});
    await act(async () => document.querySelector<HTMLButtonElement>('#editEventName')!.click());
    const search = document.querySelector<HTMLInputElement>('[cmdk-input]')!;
    await type(search, 'order.shipped');
    await act(async () => {
      search.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    });

    expect((await save()).config).toEqual({eventName: 'order.shipped', timeout: 90});
  });
});

/** Conditions compare by type: 1000 is not "1000" */
describe('the value of a condition', () => {
  const condition = (field: string, value?: unknown) =>
    open('CONDITION', {field, operator: 'equals', ...(value === undefined ? {} : {value})});

  it.each([
    ['contact.data.code', '1000', '1000'],
    ['contact.data.code', 'true', 'true'],
    ['contact.data.points', '1000', 1000],
    ['event.amount', '1000', 1000],
    ['event.amount', '01000', '01000'],
    ['contact.data.unknown', '1000', 1000],
  ])('on %s, typing %s saves %j', async (field, typed, saved) => {
    await condition(field, 'before');
    await typeValue(typed);

    expect((await save()).config).toEqual({field, operator: 'equals', value: saved});
  });

  it('typing the same value again repairs one saved with the wrong type', async () => {
    await condition('contact.data.code', 1000);
    await typeValue('100');
    await typeValue('1000');

    expect((await save()).config).toEqual({field: 'contact.data.code', operator: 'equals', value: '1000'});
  });

  it('takes the type of a new field without touching the value', async () => {
    await condition('contact.data.points', 1000);
    await choose('contact.data.city');

    expect((await save()).config).toEqual({field: 'contact.data.city', operator: 'equals', value: '1000'});
  });

  it('gives each branch the type of the field, and leaves alone the ones not touched', async () => {
    await open('CONDITION', {
      mode: 'multi',
      field: 'contact.data.code',
      branches: [
        {id: 'a', name: 'A', operator: 'equals', value: 1},
        {id: 'b', name: 'B', operator: 'equals', value: 'x'},
      ],
    });
    await type(document.querySelectorAll<HTMLInputElement>('input[placeholder="Value…"]')[1]!, '1000');

    expect((await save()).config!.branches).toEqual([
      {id: 'a', name: 'A', operator: 'equals', value: 1},
      {id: 'b', name: 'B', operator: 'equals', value: '1000'},
    ]);
  });
});

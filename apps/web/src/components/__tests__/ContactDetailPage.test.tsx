// @vitest-environment happy-dom
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {toast} from 'sonner';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {network} from '../../lib/network';
import ContactDetailPage from '../../pages/contacts/[id]';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
dayjs.extend(relativeTime);

const query = vi.hoisted(() => ({id: 'one'}));
vi.mock('next/router', () => ({useRouter: () => ({query, push: vi.fn()})}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn()}}));
vi.mock('../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('../DashboardLayout', () => ({
  DashboardLayout: ({children}: {children: React.ReactNode}) => <div>{children}</div>,
}));
vi.mock('../ActivityFeed', () => ({ActivityFeed: () => null}));
vi.mock('../contacts/ContactSegmentsCard', () => ({ContactSegmentsCard: () => null}));

const CONTACT = {
  id: 'one',
  email: 'ana@example.com',
  subscribed: false,
  snoozedUntil: null as string | null,
  data: {code: '007', address: {city: 'Reus'}, plan: 'free'} as Record<string, unknown> | null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

/** Plunk Lite: the contact's page sends what was touched, and nothing else */
describe('ContactDetailPage', () => {
  let root: Root;
  let container: HTMLDivElement;
  let server: Record<string, typeof CONTACT>;
  const cache = new Map();

  const page = () => (
    <SWRConfig
      value={{
        provider: () => cache,
        fetcher: async (url: string) => structuredClone(server[url.replace('/contacts/', '')]),
        dedupingInterval: 0,
        focusThrottleInterval: 0,
      }}
    >
      <ContactDetailPage />
    </SWRConfig>
  );

  async function type(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', {bubbles: true}));
    });
  }
  const email = () => container.querySelector<HTMLInputElement>('#email')!;
  const toggle = () => container.querySelector<HTMLButtonElement>('#subscribed')!;
  const names = () => [...container.querySelectorAll<HTMLInputElement>('[aria-label="Field name"]')];
  const values = () => [...container.querySelectorAll<HTMLInputElement>('[aria-label="Field value"]')];
  const removes = () => [...container.querySelectorAll<HTMLButtonElement>('[aria-label="Remove field"]')];
  const save = () => act(async () => email().closest('form')!.requestSubmit());
  /** What going back to the tab does: SWR reads the contact again */
  const refresh = () => act(async () => void window.dispatchEvent(new Event('focus')));
  const sent = () => vi.mocked(network.fetch).mock.calls.map(call => call[2]);

  async function open(contact: Partial<typeof CONTACT> = {}) {
    server.one = {...CONTACT, ...contact};
    await act(async () => root.render(page()));
    await vi.waitFor(() => expect(email()).not.toBeNull());
  }

  beforeEach(() => {
    query.id = 'one';
    server = {};
    cache.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    // Merges as the API does
    vi.mocked(network.fetch).mockImplementation(async (_method, path, body) => {
      const id = path.replace('/contacts/', '');
      const {data, ...rest} = (body ?? {}) as Partial<typeof CONTACT>;
      const merged = Object.fromEntries(
        Object.entries({...server[id]!.data, ...data}).filter(([, value]) => value !== null),
      );
      server[id] = {...server[id]!, ...rest, data: merged};
      return structuredClone(server[id]) as never;
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it('sends only the edited field, so a pause or a pending sign-up survives', async () => {
    await open({snoozedUntil: '2027-01-01T00:00:00.000Z'});
    await type(values()[2]!, 'pro');
    await save();

    expect(sent()).toEqual([{data: {plan: 'pro'}}]);
    expect(server.one!.data).toEqual({code: '007', address: {city: 'Reus'}, plan: 'pro'});
  });

  it('sends the subscription once its switch is touched, also if it ends as it was', async () => {
    await open({snoozedUntil: '2027-01-01T00:00:00.000Z'});
    await act(async () => toggle().click());
    await act(async () => toggle().click());
    await save();

    expect(sent()).toEqual([{subscribed: false}]);
  });

  it('shows an object as JSON, and keeps what is typed as a code or a phone number', async () => {
    await open();
    expect(values()[1]!.value).toBe('{"city":"Reus"}');

    await type(values()[0]!, '08001');
    await type(values()[2]!, '+34600111222');
    await save();

    expect(sent()).toEqual([{data: {code: '08001', plan: '+34600111222'}}]);
  });

  it('removes a field taken out', async () => {
    await open();
    await act(async () => removes()[2]!.click());
    await save();

    expect(sent()).toEqual([{data: {plan: null}}]);
    expect(names().map(input => input.value)).toEqual(['code', 'address']);
  });

  it('refuses a reserved name before sending anything', async () => {
    await open();
    await type(names()[2]!, 'email');
    await save();

    expect(network.fetch).not.toHaveBeenCalled();
    expect(vi.mocked(toast.error).mock.calls[0]![0]).toContain('email');
  });

  it('does not send a value under no name, or two under one', async () => {
    await open();
    await type(names()[2]!, '');
    await save();
    await type(names()[2]!, 'code');
    await save();

    expect(network.fetch).not.toHaveBeenCalled();
  });

  it('lets nothing be typed while it is saving', async () => {
    await open();
    let finish = () => {};
    vi.mocked(network.fetch).mockImplementationOnce(
      () => new Promise(resolve => (finish = () => resolve(structuredClone(server.one) as never))),
    );
    await type(email(), 'ana@example.org');
    await save();
    expect(email().closest('form')!.hasAttribute('inert')).toBe(true);

    await act(async () => finish());
    await vi.waitFor(() => expect(email().closest('form')!.hasAttribute('inert')).toBe(false));
  });

  it('sends nothing when nothing was touched', async () => {
    await open();
    await save();
    expect(network.fetch).not.toHaveBeenCalled();
  });

  it('keeps what is being edited when the contact is read again, and follows it in the rest', async () => {
    await open();
    await type(values()[2]!, 'pro');
    // It confirms its sign-up and the API adds a field meanwhile
    server.one = {...server.one!, subscribed: true, data: {...server.one!.data, score: 5}};
    await refresh();

    await vi.waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'));
    expect(values()[2]!.value).toBe('pro');
    await save();

    expect(sent()).toEqual([{data: {plan: 'pro'}}]);
    expect(server.one.data).toMatchObject({plan: 'pro', score: 5});
    // Saved: the fields follow the contact again
    await vi.waitFor(() => expect(names().map(input => input.value)).toContain('score'));
  });

  it('follows the contact in the fields nobody touched', async () => {
    await open();
    await type(email(), 'ana@example.org');
    server.one = {...server.one!, data: {plan: 'team'}};
    await refresh();

    await vi.waitFor(() => expect(values().map(input => input.value)).toEqual(['team']));
    expect(email().value).toBe('ana@example.org');
  });

  it('keeps what was typed when saving fails', async () => {
    await open();
    vi.mocked(network.fetch).mockRejectedValueOnce(new Error('Taken'));
    await type(email(), 'bea@example.com');
    await save();

    expect(toast.error).toHaveBeenCalledWith('Taken');
    expect(email().value).toBe('bea@example.com');
  });

  it('starts over with another contact', async () => {
    await open();
    server.two = {...CONTACT, id: 'two', email: 'bea@example.com'};
    await type(email(), 'typed@example.com');
    query.id = 'two';
    await act(async () => root.render(page()));

    await vi.waitFor(() => expect(email()?.value).toBe('bea@example.com'));
  });
});

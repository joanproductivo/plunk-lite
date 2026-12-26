// @vitest-environment happy-dom
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {network} from '../../lib/network';
import SegmentDetailPage from '../../pages/segments/[id]';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
dayjs.extend(relativeTime);

vi.mock('next/router', () => ({useRouter: () => ({query: {id: 'club'}, push: vi.fn()})}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));
vi.mock('../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('../DashboardLayout', () => ({
  DashboardLayout: ({children}: {children: React.ReactNode}) => <div>{children}</div>,
}));

/** Plunk Lite: the segment's page sends what was touched, and nothing else */
describe('SegmentDetailPage', () => {
  let root: Root;
  let container: HTMLDivElement;
  let segment: Record<string, unknown>;

  const input = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`)!;
  async function type(id: string, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input(id), value);
      input(id).dispatchEvent(new Event('input', {bubbles: true}));
    });
  }
  const save = () => act(async () => input('name').closest('form')!.requestSubmit());

  beforeEach(async () => {
    segment = {
      id: 'club',
      name: 'Club',
      description: 'Paying members',
      type: 'STATIC',
      condition: null,
      trackMembership: false,
      memberCount: 2,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    };
    const member = {id: 'ana', email: 'ana@example.com', subscribed: false, snoozedUntil: '2027-01-01T00:00:00.000Z'};
    vi.mocked(network.fetch).mockImplementation(async (_method, _path, body) => {
      segment = {...segment, ...(body as object)};
      return structuredClone(segment) as never;
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
      root.render(
        <SWRConfig
          value={{
            provider: () => new Map(),
            fetcher: async (url: string) =>
              url === '/segments/club' ? structuredClone(segment) : {data: [member], total: 1, page: 1, totalPages: 1},
            dedupingInterval: 0,
            focusThrottleInterval: 0,
          }}
        >
          <SegmentDetailPage />
        </SWRConfig>,
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toContain('ana@example.com'));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it('empties the description', async () => {
    await type('description', '');
    await save();

    expect(vi.mocked(network.fetch).mock.calls[0]![2]).toEqual({description: ''});
    expect(input('description').value).toBe('');
  });

  it('keeps what is being typed when the segment is read again', async () => {
    await type('name', 'Club 2027');
    segment = {...segment, description: 'Changed elsewhere'};
    await act(async () => void window.dispatchEvent(new Event('focus')));

    await vi.waitFor(() => expect(input('description').value).toBe('Changed elsewhere'));
    expect(input('name').value).toBe('Club 2027');
    await save();
    expect(vi.mocked(network.fetch).mock.calls[0]![2]).toEqual({name: 'Club 2027'});
  });

  it('lets nothing be typed while it is saving, and then has nothing left to save', async () => {
    let finish = () => {};
    vi.mocked(network.fetch).mockImplementationOnce(
      (_method, _path, body) =>
        new Promise(resolve => {
          finish = () => {
            segment = {...segment, ...(body as object)};
            resolve(structuredClone(segment) as never);
          };
        }),
    );
    const form = input('name').closest('form')!;
    await type('name', 'Club 2027');
    await save();
    expect(form.hasAttribute('inert')).toBe(true);

    await act(async () => finish());
    await vi.waitFor(() => expect(form.hasAttribute('inert')).toBe(false));
    await save();
    expect(network.fetch).toHaveBeenCalledTimes(1);
  });

  it('shows a paused member with the clock, not as a lost one', () => {
    expect(container.querySelector('.lucide-clock')).not.toBeNull();
    expect(container.querySelector('.lucide-mail-x')).toBeNull();
  });
});

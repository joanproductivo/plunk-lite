// @vitest-environment happy-dom
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import ContactsPage from '../../pages/contacts';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
dayjs.extend(relativeTime);

vi.mock('next/router', () => ({useRouter: () => ({query: {}, push: vi.fn(), replace: vi.fn(), isReady: true})}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('../DashboardLayout', () => ({
  DashboardLayout: ({children}: {children: React.ReactNode}) => <div>{children}</div>,
}));

const contact = (id: string) => ({
  id,
  email: `${id}@example.com`,
  subscribed: true,
  snoozedUntil: null,
  data: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
});

/** The bulk action runs on every contact that matches, so widening the search must drop the selection */
describe('ContactsPage - clearing the search', () => {
  let root: Root;
  let container: HTMLDivElement;

  const button = (name: string) =>
    [...container.querySelectorAll('button')].find(
      item => item.textContent?.trim() === name || item.getAttribute('aria-label') === name,
    );

  beforeEach(async () => {
    window.localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
      root.render(
        <SWRConfig
          value={{
            provider: () => new Map(),
            fetcher: async (url: string) => {
              if (!url.startsWith('/contacts?')) return [];
              const found = url.includes('search=ana') ? ['ana', 'anabel'] : ['ana', 'anabel', 'bea', 'cris'];
              return {data: found.map(contact), total: found.length * 10, hasMore: true, cursor: 'next'};
            },
            dedupingInterval: 0,
          }}
        >
          <ContactsPage />
        </SWRConfig>,
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toContain('cris@example.com'));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('drops a selection of everything that matched', async () => {
    const search = container.querySelector<HTMLInputElement>('input[placeholder="Search by email…"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(search, 'ana');
      search.dispatchEvent(new Event('input', {bubbles: true}));
    });
    await vi.waitFor(() => {
      expect(container.textContent).not.toContain('cris@example.com');
      expect(button('Select ana@example.com')).toBeDefined();
    });

    for (const name of ['ana', 'anabel']) {
      await act(async () => button(`Select ${name}@example.com`)!.click());
    }
    const all = await vi.waitFor(() => {
      const found = [...container.querySelectorAll('button')].find(item =>
        /select all.*match/i.test(item.textContent!),
      );
      expect(found).toBeDefined();
      return found!;
    });
    await act(async () => all.click());
    expect(container.textContent).toMatch(/20 .*selected/i);

    await act(async () => button('Clear search')!.click());
    await vi.waitFor(() => expect(container.textContent).toContain('cris@example.com'));

    expect(container.textContent).not.toMatch(/\d+ .*selected/i);
  });
});

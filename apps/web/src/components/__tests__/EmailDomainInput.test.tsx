// @vitest-environment happy-dom
import type {ReactNode} from 'react';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {EmailDomainInput} from '../EmailDomainInput';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../lib/hooks/useDomains', () => ({
  useDomains: () => ({
    domains: [
      {id: 'd1', domain: 'example.com', verified: true},
      {id: 'd2', domain: 'news.example.com', verified: true},
    ],
    isLoading: false,
  }),
}));
vi.mock('../../lib/contexts/ActiveProjectProvider', () => ({useActiveProject: () => ({activeProject: {id: 'p1'}})}));

// The select, down to the value it is given and the options it offers
vi.mock('@plunk/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@plunk/ui')>()),
  Select: ({value, children}: {value: string; children: ReactNode}) => <div data-selected={value}>{children}</div>,
  SelectTrigger: () => null,
  SelectContent: ({children}: {children: ReactNode}) => <>{children}</>,
  SelectItem: ({value}: {value: string}) => <span data-option={value} />,
}));

/** Plunk Lite: domains are stored in lowercase, and a sender may be saved with capitals through the API */
describe('EmailDomainInput', () => {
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
  });

  it.each([
    ['Hola@News.Example.COM', 'Hola', 'news.example.com'],
    ['hola@example.com', 'hola', 'example.com'],
  ])('selects the domain of %s', async (value, localPart, domain) => {
    await act(async () => root.render(<EmailDomainInput value={value} onChange={() => {}} />));

    const selected = container.querySelector('[data-selected]')?.getAttribute('data-selected');
    const options = [...container.querySelectorAll('[data-option]')].map(option => option.getAttribute('data-option'));
    expect(selected).toBe(domain);
    expect(options).toContain(selected);
    expect(container.querySelector('input')?.value).toBe(localPart);
  });
});

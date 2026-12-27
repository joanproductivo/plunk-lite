// @vitest-environment happy-dom
import {act} from 'react';
import {hydrateRoot, type Root} from 'react-dom/client';
import {renderToString} from 'react-dom/server';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import Login from '../../pages/auth/login';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/image', () => ({default: () => null}));
vi.mock('next/router', () => ({useRouter: () => ({push: vi.fn()})}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('../../lib/hooks/useUser', () => ({useUser: () => ({mutate: vi.fn()})}));
vi.mock('../../lib/hooks/useProject', () => ({useProjects: () => ({mutate: vi.fn()})}));
vi.mock('../../lib/hooks/useConfig', () => ({
  useConfig: () => ({
    data: {features: {authProviders: {github: true, google: true}, signup: {signupsDisabled: false}}},
  }),
}));

let root: Root | undefined;
let container: HTMLDivElement;
let recovered: unknown[];

/** Loads the page the way a visitor does: HTML exported with nothing stored, then hydrated by their browser. */
async function load(stored: string | null) {
  localStorage.clear();
  container.innerHTML = renderToString(<Login />);
  if (stored) localStorage.setItem('plunk_last_auth_method', stored);
  await act(async () => {
    root = hydrateRoot(container, <Login />, {onRecoverableError: error => recovered.push(error)});
  });
}

const labels = () => [...container.querySelectorAll('span')].filter(span => span.textContent === 'Last used');

beforeEach(() => {
  recovered = [];
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container.remove();
  localStorage.clear();
});

describe('the login page, exported as static HTML', () => {
  it.each([
    ['email', 'Email'],
    ['google', 'Continue with Google'],
    ['github', 'Continue with GitHub'],
  ])('hydrates cleanly and marks %s as last used', async (stored, method) => {
    await load(stored);

    expect(recovered).toEqual([]);
    expect(labels()).toHaveLength(1);
    expect(labels()[0]!.parentElement!.textContent).toContain(method);
  });

  it.each([null, 'something-else'])('hydrates cleanly and marks nothing with %s stored', async stored => {
    await load(stored);

    expect(recovered).toEqual([]);
    expect(labels()).toHaveLength(0);
  });
});

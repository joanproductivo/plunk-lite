// @vitest-environment happy-dom
import type {Activity} from '@plunk/types';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {ActivityItem} from '../ActivityItem';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/link', () => ({
  default: ({href, children, ...props}: {href: string; children: React.ReactNode}) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

let rowId = 0;
const activity = (type: string, metadata: Record<string, unknown>): Activity =>
  ({id: `a${++rowId}`, type, timestamp: new Date('2026-12-05T10:00:00Z'), metadata}) as Activity;

/** Plunk Lite: what SES said about a bounce or a complaint, in the row's details */
describe('ActivityItem - what SES said', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function openDetails(item: Activity): Record<string, string> {
    // A row of its own each time, so it starts closed
    act(() => root.render(<ActivityItem key={item.id} activity={item} />));
    act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click());
    const rows: Record<string, string> = {};
    container.querySelectorAll('dt').forEach(dt => {
      rows[dt.textContent ?? ''] = dt.nextElementSibling?.textContent ?? '';
    });
    return rows;
  }

  it("shows the receiving server's answer to a bounce", () => {
    const rows = openDetails(
      activity('email.bounced', {bounceType: 'Permanent', diagnosticCode: 'smtp; 550 5.1.1 user unknown'}),
    );

    expect(rows['Server response']).toBe('smtp; 550 5.1.1 user unknown');
  });

  it('shows how the provider classified a complaint, and nothing when it did not say', () => {
    expect(openDetails(activity('email.complaint', {complaintFeedbackType: 'abuse'}))['Report type']).toBe('abuse');

    const unclassified = openDetails(activity('email.complaint', {}));
    expect(unclassified).toHaveProperty('Complaint');
    expect(unclassified).not.toHaveProperty('Report type');
  });
});

import type {Contact} from '@plunk/db';

import {DASHBOARD_URI} from '../app/constants.js';

/**
 * Plunk Lite: what the steps of a workflow see of its contact and of the event that started it.
 */

/** A field sent as `{value, persistent: false}`: used for this event or email, never saved on the contact */
export function isTransientValue(value: unknown): value is {value: unknown; persistent: false} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'value' in value &&
    'persistent' in value &&
    value.persistent === false
  );
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * The event data of a run, from its context, with each `{value, persistent: false}` as its value.
 * Unwrapped here and not when the event is saved: runs already under way read right too, and the
 * event stays as it was sent.
 */
export function eventData(context: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(asRecord(context)).map(([key, value]) => [key, isTransientValue(value) ? value.value : value]),
  );
}

/**
 * The variables of an email or webhook step: the contact's data and the event's, by name and under
 * `data.` and `event.`. What says who the contact is goes last, so no data can stand in for it: a
 * public key can send an event with any `email` or `id`.
 */
export function workflowVariables(
  contact: Pick<Contact, 'id' | 'email' | 'data'>,
  event: Record<string, unknown>,
  optOutUrl: string,
) {
  const data = asRecord(contact.data);

  return {
    ...data,
    ...event,
    id: contact.id,
    email: contact.email,
    data,
    event,
    unsubscribeUrl: `${DASHBOARD_URI}/unsubscribe/${contact.id}`,
    subscribeUrl: `${DASHBOARD_URI}/subscribe/${contact.id}`,
    manageUrl: `${DASHBOARD_URI}/manage/${contact.id}`,
    optOutUrl,
  };
}

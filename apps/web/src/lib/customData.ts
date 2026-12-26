import {type Json, RESERVED_CONTACT_FIELDS, toSafeNumber} from '@plunk/shared';

import {jsonEqual} from './json';

/** A contact's custom fields. The dashboard writes text, numbers and booleans; the API, any JSON. */
export type CustomData = Record<string, Json>;

/** A value typed as text: `true`, `false` and plain numbers are stored as such, anything else as text */
export function parseCustomValue(text: string): string | number | boolean {
  if (text === 'true') return true;
  if (text === 'false') return false;
  return toSafeNumber(text) ?? text;
}

/**
 * What to send to turn a contact's saved custom data into the edited one. The API merges what it
 * gets into what is stored: a field left out stays as it is, and `null` removes it. A new field without
 * a value is left out, as there is nothing to remove.
 */
export function customDataChanges(saved: CustomData | null, edited: CustomData | null): CustomData {
  const before = new Map(Object.entries(saved ?? {}));
  const after = new Map(Object.entries(edited ?? {}));
  const changed = [...after].filter(([key, value]) =>
    before.has(key) ? !jsonEqual(value, before.get(key)) : value !== '',
  );
  const removed = [...before.keys()].filter(key => !after.has(key));

  return Object.fromEntries([
    ...changed.map(([key, value]) => [key, value === '' ? null : value]),
    ...removed.map(key => [key, null]),
  ]);
}

/** The first field with a name the API keeps for itself and would ignore, so its value would be lost */
export function reservedField(data: CustomData | null): string | undefined {
  return Object.keys(data ?? {}).find(key => data![key] !== null && RESERVED_CONTACT_FIELDS.includes(key));
}

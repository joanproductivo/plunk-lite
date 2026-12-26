// Strict integer-or-decimal number detection pattern.
// Valid: 0, 42, -42, 3.14
// Rejected: 007, +42, 1.2.3, 1e5
const NUMERIC_RE = /^-?(0|[1-9]\d*)(\.\d+)?$/;

/**
 * Plunk Lite: the number a text stands for, or `undefined` when it should stay text: anything not
 * written as a plain integer or decimal (`08001`, `+34600111222`), and an integer too large to be
 * stored without changing its last digits. One rule for the CSV import, a contact's custom fields and
 * the workflow conditions on an event field, so the same text is stored the same way from all three.
 */
export function toSafeNumber(text: string): number | undefined {
  const trimmed = text.trim();
  if (!NUMERIC_RE.test(trimmed)) return undefined;
  const number = Number(trimmed);
  return Math.abs(number) <= Number.MAX_SAFE_INTEGER ? number : undefined;
}

/** Names a contact's custom field cannot take: the API ignores them, so what is sent under one is lost */
export const RESERVED_CONTACT_FIELDS: readonly string[] = [
  'plunk_id',
  'plunk_email',
  'id',
  'email',
  'unsubscribeUrl',
  'subscribeUrl',
  'manageUrl',
  'optOutUrl',
];

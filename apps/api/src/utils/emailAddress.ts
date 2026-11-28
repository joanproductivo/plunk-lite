import {hasEmailShape} from '@plunk/shared';

/**
 * An email address as Plunk stores and compares it: trimmed and lowercased. Mailbox providers
 * deliver `User@x.com` and `user@x.com` to the same inbox, so they are one address.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Plunk Lite: whether a value can be a contact's address -- a text with an address's shape once
 * normalized, as it would be stored.
 */
export function isContactAddress(value: unknown): boolean {
  return typeof value === 'string' && hasEmailShape(normalizeEmail(value));
}

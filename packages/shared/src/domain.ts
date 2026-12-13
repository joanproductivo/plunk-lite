/**
 * Plunk Lite: the one form of a domain name, trimmed and in lowercase. DNS and AWS SES do not tell
 * `Example.com` from `example.com`: both are one SES identity. Domains are stored in this form and
 * every lookup normalizes its input first, or a variant in another case passes for a new domain.
 */
export const normalizeDomain = (domain: string): string => domain.trim().toLowerCase();

import {describe, expect, it} from 'vitest';
import type {z} from 'zod';

import {WorkflowStepConfigSchemas} from '../schemas/index.js';

const URL = 'https://example.com/hook';

const headers = (count: number, value: (i: number) => unknown) =>
  Object.fromEntries(Array.from({length: count}, (_, i) => [`h${i}`, value(i)]));

const issues = (result: z.ZodSafeParseResult<unknown>) => (result.success ? [] : result.error.issues);

/**
 * Plunk Lite: a webhook step stores a URL of at most 2,048 characters. zod takes one of megabytes, and
 * the errors of each run named its scheme or its host, whole.
 */
describe('the URL of a webhook step', () => {
  const parse = (url: unknown) => WorkflowStepConfigSchemas.webhook.safeParse({url});

  it('takes 2,048 characters, and not one more', () => {
    expect(parse(URL.padEnd(2048, 'a')).success).toBe(true);
    expect(issues(parse(URL.padEnd(2049, 'a')))).toEqual([
      expect.objectContaining({path: ['url'], message: 'A webhook URL can have at most 2,048 characters'}),
    ]);
  });

  it('takes variables after its host: in its path, its query and its fragment', () => {
    for (const url of [
      'https://club.example.com/in/{{data.id}}',
      'https://club.example.com:8443/in?e={{event.id}}#{{id}}',
      'https://club.example.com\\{{data.id}}',
      'https://club.example.com/{% if plan %}{{plan}}{% endif %}',
    ]) {
      expect(parse(url).success).toBe(true);
    }
  });

  // Plunk Lite: the event's or the contact's data would choose where the step goes
  it('fails a variable in its scheme, user, host or port, wherever the URL parser finds them', () => {
    for (const url of [
      'https://{{event.host}}/in/{{data.id}}',
      'https://club.example.com{{data.suffix}}/in',
      'https://{{data.user}}@club.example.com/in',
      'https://user:{{data.password}}@club.example.com/in',
      'https:///{{event.host}}/in',
      'https://\\{{event.host}}/in',
      'https://\t/{{event.host}}/in',
      'https:{{event.host}}/in',
      'HTTPS://{{event.host}}/in',
    ]) {
      expect(issues(parse(url))).toEqual([
        expect.objectContaining({path: ['url'], message: 'A webhook URL can only have variables after its host'}),
      ]);
    }
  });

  // An emoji is one character for zod and two for `.length`: a URL counted both ways could be short
  // enough for its maximum and too long for the check of its host, and skip both
  it('fails a variable in its host however many emojis follow it', () => {
    for (const count of [10, 1000, 1010, 1100, 2020, 3000]) {
      expect(parse(`https://{{event.host}}/${'😀'.repeat(count)}`).success).toBe(false);
    }
  });

  it('counts an emoji as two characters', () => {
    expect(parse(`${URL}/${'😀'.repeat((2048 - URL.length - 1) >> 1)}`).success).toBe(true);
    expect(issues(parse(`${URL}/${'😀'.repeat(1024)}`))).toEqual([
      expect.objectContaining({path: ['url'], message: 'A webhook URL can have at most 2,048 characters'}),
    ]);
  });

  // zod's `.url()` would take out the tabs, the line breaks and the spaces at the ends
  it('leaves the URL as it came', () => {
    for (const url of [`${URL}/{% if\tevent.id %}{{event.id}}{% endif %}`, `${URL}/{% case\nevent.id %}`, ` ${URL} `]) {
      expect(parse(url).data?.url).toBe(url);
    }
  });

  it('counts the spaces and line breaks at its ends', () => {
    for (const url of [URL + ' '.repeat(3000), `${' '}${URL}${'\n'.repeat(3000)}`]) {
      expect(issues(parse(url))).toEqual([
        expect.objectContaining({path: ['url'], message: 'A webhook URL can have at most 2,048 characters'}),
      ]);
    }
  });

  it('fails as not a URL a variable spelled with spaces in its host, or one in its port', () => {
    for (const url of ['https://{{ event.host }}/in', 'https://club.example.com:{{data.port}}/in']) {
      expect(issues(parse(url))).toEqual([expect.objectContaining({path: ['url'], message: 'Invalid URL'})]);
    }
  });

  it('fails one that is not a URL', () => {
    for (const url of ['', 'club.example.com', null]) {
      expect(parse(url).success).toBe(false);
    }
  });
});

/**
 * Plunk Lite: a webhook step sends at most 50 headers. zod checks every value of a record, with a
 * problem for each one that fails: 20,000 that were not text made an error of 3.6 MB on each run.
 */
describe('the headers of a webhook step', () => {
  const parse = (value: unknown) => WorkflowStepConfigSchemas.webhook.safeParse({url: URL, headers: value});

  it('fails more than 50 with a single problem, before looking at their values', () => {
    for (const many of [headers(51, i => `v${i}`), headers(49_000, i => i)]) {
      expect(issues(parse(many))).toEqual([
        expect.objectContaining({path: ['headers'], message: 'A webhook step can have at most 50 headers'}),
      ]);
    }
  });

  it('takes 50 that are text, as they are', () => {
    const fifty = headers(50, i => `v${i}`);

    const result = parse(fifty);

    expect(result.success).toBe(true);
    expect(result.success && result.data.headers).toEqual(fifty);
  });

  it('takes no headers, and none at all', () => {
    expect(parse({}).success).toBe(true);
    expect(WorkflowStepConfigSchemas.webhook.safeParse({url: URL}).success).toBe(true);
  });

  it('fails a value that is not text, and headers that are not an object', () => {
    expect(issues(parse({A: 1}))).toEqual([
      expect.objectContaining({path: ['headers', 'A'], message: 'Invalid input: expected string, received number'}),
    ]);
    expect(parse(null).success).toBe(false);
    expect(parse(['a']).success).toBe(false);
  });
});

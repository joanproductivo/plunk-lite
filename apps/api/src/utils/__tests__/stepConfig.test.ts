import {WorkflowStepConfigSchemas} from '@plunk/shared';
import {describe, expect, it} from 'vitest';
import {z} from 'zod';

import {invalidStepConfig, parseStepConfig} from '../stepConfig';

const URL = 'https://example.com/hook';

/** The error parseStepConfig throws for `config` under `schema` */
function errorOf(schema: z.ZodType, config: unknown): string {
  try {
    parseStepConfig(schema, config as never);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the configuration passed');
}

const numericHeaders = (count: number) => Object.fromEntries(Array.from({length: count}, (_, i) => [`h${i}`, i]));

const BRANCH = {id: 'a', name: 'A', operator: 'equals', value: 'x'};

/** Plunk Lite: the short error of a step configuration that fails its schema */
describe('parseStepConfig', () => {
  it('returns a configuration that passes as the schema reads it, with its defaults', () => {
    const config = {url: URL, headers: {Authorization: 'Bearer x'}};

    expect(parseStepConfig(WorkflowStepConfigSchemas.webhook, config)).toEqual({
      url: URL,
      method: 'POST',
      headers: {Authorization: 'Bearer x'},
    });
  });

  it('throws a plain Error, not the ZodError', () => {
    expect(() => parseStepConfig(WorkflowStepConfigSchemas.webhook, {})).toThrow(
      new Error('Invalid step configuration: url: Invalid input: expected string, received undefined'),
    );
  });

  it('lists five problems and counts the rest', () => {
    const message = errorOf(WorkflowStepConfigSchemas.webhook, {url: URL, headers: numericHeaders(50)});

    expect(message).toMatch(
      /^Invalid step configuration: headers\.h0: Invalid input: expected string, received number; /,
    );
    expect(message.split('; ')).toHaveLength(5);
    expect(message).toMatch(/ \(and 45 more\)$/);
    expect(message.length).toBeLessThan(2560);
  });

  // A wait until a date repeats in its message, whole, a key it does not know
  const dateWait = {until: '2099-12-01T10:00', timezone: 'Europe/Madrid'};

  it('cuts a long key the message repeats, and a long header name', () => {
    const key = errorOf(WorkflowStepConfigSchemas.delay, {...dateWait, ['X'.repeat(1_000_000)]: 1});
    const header = errorOf(WorkflowStepConfigSchemas.webhook, {url: URL, headers: {['k'.repeat(100_000)]: 1}});

    expect(key.length).toBeLessThan(1024);
    expect(key).toMatch(/^Invalid step configuration: Unrecognized key: "X+…$/);
    expect(header.length).toBeLessThan(1024);
    expect(header).toMatch(
      /^Invalid step configuration: headers\.k+…: Invalid input: expected string, received number$/,
    );
  });

  it('leaves no half of an emoji where it cuts a header name', () => {
    // `headers.` and 191 letters are 199 characters: the cut at 200 would keep half of the emoji
    const message = errorOf(WorkflowStepConfigSchemas.webhook, {url: URL, headers: {[`${'k'.repeat(191)}😀`]: 1}});

    expect((message as string & {isWellFormed(): boolean}).isWellFormed()).toBe(true);
    expect(message).toContain(`${'k'.repeat(191)}\ufffd…`);
  });

  it('leaves no half of an emoji where it cuts the key the message repeats', () => {
    // zod's message puts something before the key: find how long, to put the emoji right at the cut
    const probe = errorOf(WorkflowStepConfigSchemas.delay, {...dateWait, ZZZ: 1});
    const before = probe.slice('Invalid step configuration: '.length).indexOf('ZZZ');
    expect(before).toBeGreaterThan(0);
    const key = `${'M'.repeat(199 - before)}😀${'M'.repeat(50)}`;

    const message = errorOf(WorkflowStepConfigSchemas.delay, {...dateWait, [key]: 1});

    expect((message as string & {isWellFormed(): boolean}).isWellFormed()).toBe(true);
    expect(message).toMatch(/M\ufffd…$/);
  });

  it('leaves no NUL of a header name, which Postgres would refuse in the request log', () => {
    expect(errorOf(WorkflowStepConfigSchemas.webhook, {url: URL, headers: {'a\u0000b': 1}})).toBe(
      'Invalid step configuration: headers.a�b: Invalid input: expected string, received number',
    );
  });

  it('gives a problem without a path as its message alone', () => {
    expect(errorOf(WorkflowStepConfigSchemas.updateContact, {})).toBe(
      'Invalid step configuration: Provide at least one field to update, a subscription action or a segment change',
    );
  });

  describe('a union names the problems of the option the configuration came closest to', () => {
    it.each([
      {
        name: 'a condition with nothing',
        schema: WorkflowStepConfigSchemas.condition,
        config: {},
        expected:
          /^Invalid step configuration: field: Invalid input: expected string, received undefined; operator: Invalid option: expected one of [^;]+$/,
      },
      {
        name: 'a yes/no condition with a wrong operator',
        schema: WorkflowStepConfigSchemas.condition,
        config: {field: 'data.plan', operator: 'nope', value: 'x'},
        expected: /^Invalid step configuration: operator: Invalid option: expected one of [^;]+$/,
      },
      {
        name: 'a multi-branch condition with a wrong operator',
        schema: WorkflowStepConfigSchemas.condition,
        config: {mode: 'multi', field: 'data.plan', branches: [{...BRANCH, operator: 'nope'}]},
        expected: /^Invalid step configuration: branches\.0\.operator: Invalid option: expected one of [^;]+$/,
      },
      {
        name: 'a multi-branch condition with a branch without a name',
        schema: WorkflowStepConfigSchemas.condition,
        config: {mode: 'multi', field: 'data.plan', branches: [{id: 'a', operator: 'equals'}]},
        expected: /^Invalid step configuration: branches\.0\.name: Invalid input: expected string, received undefined$/,
      },
      {
        name: 'a multi-branch condition whose branches are not a list',
        schema: WorkflowStepConfigSchemas.condition,
        config: {mode: 'multi', field: 'data.plan', branches: 'x'},
        expected: /^Invalid step configuration: branches: Invalid input: expected array, received string$/,
      },
      {
        name: 'a multi-branch condition without a field',
        schema: WorkflowStepConfigSchemas.condition,
        config: {mode: 'multi', branches: [BRANCH]},
        expected: /^Invalid step configuration: field: Invalid input: expected string, received undefined$/,
      },
      {
        name: 'a multi-branch condition without its mode',
        schema: WorkflowStepConfigSchemas.condition,
        config: {field: 'data.plan', branches: [BRANCH]},
        expected: /^Invalid step configuration: mode: Invalid input: expected "multi"$/,
      },
      {
        name: 'a wait for a negative amount of weeks',
        schema: WorkflowStepConfigSchemas.delay,
        config: {amount: -1, unit: 'weeks'},
        expected:
          /^Invalid step configuration: amount: Too small: [^;]+; unit: Invalid option: expected one of "minutes"\|"hours"\|"days"$/,
      },
      {
        name: 'a wait with nothing',
        schema: WorkflowStepConfigSchemas.delay,
        config: {},
        expected:
          /^Invalid step configuration: amount: Invalid input: expected number, received undefined; unit: Invalid option: expected one of [^;]+$/,
      },
      {
        name: 'a wait until a date without a time zone',
        schema: WorkflowStepConfigSchemas.delay,
        config: {until: '2026-12-01T10:00'},
        expected: /^Invalid step configuration: timezone: Invalid input: expected string, received undefined$/,
      },
    ])('$name', ({schema, config, expected}) => {
      expect(errorOf(schema, config)).toMatch(expected);
    });

    // Plunk Lite: accepted as they are (both options lack the same number of keys); the step fails all the same
    it.each([
      {
        config: {mode: 'multi', field: 'data.plan'},
        expected: /^Invalid step configuration: operator: Invalid option: expected one of [^;]+$/,
      },
      {
        config: {mode: 'multi'},
        expected:
          /^Invalid step configuration: field: Invalid input: expected string, received undefined; operator: Invalid option: expected one of [^;]+$/,
      },
    ])('names the yes/no condition for $config', ({config, expected}) => {
      expect(errorOf(WorkflowStepConfigSchemas.condition, config)).toMatch(expected);
    });

    it.each([null, 'x', 5, []])('names a problem of a configuration that is not an object: %j', config => {
      for (const schema of [WorkflowStepConfigSchemas.condition, WorkflowStepConfigSchemas.delay]) {
        expect(errorOf(schema, config)).toMatch(
          /^Invalid step configuration: Invalid input: expected object, received /,
        );
      }
    });

    it('takes the option with the fewest problems of those that lack as many keys', () => {
      const union = z.union([
        z.object({a: z.string(), b: z.number(), c: z.number()}),
        z.object({a: z.string(), d: z.number()}),
      ]);

      expect(errorOf(union, {b: 'x', c: 'y', d: 'z'})).toBe(
        'Invalid step configuration: a: Invalid input: expected string, received undefined; d: Invalid input: expected number, received string',
      );
    });
  });

  it('is what invalidStepConfig says of the ZodError', () => {
    const result = WorkflowStepConfigSchemas.waitForEvent.safeParse({});

    expect(result.success).toBe(false);
    expect(errorOf(WorkflowStepConfigSchemas.waitForEvent, {})).toBe(invalidStepConfig(result.error!, {}));
  });
});

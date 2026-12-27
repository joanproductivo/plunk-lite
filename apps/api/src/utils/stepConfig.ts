import type {Prisma} from '@plunk/db';
import type {z, ZodError} from 'zod';

import {fieldErrorsOf} from '../exceptions/index.js';

import {storable} from './storable.js';

/** Plunk Lite: most problems listed when a step's configuration fails its schema */
const PROBLEMS_SHOWN = 5;

/**
 * Plunk Lite: the problems as the option of a union the value came closest to saw them: the one missing
 * the fewest of its own keys, a literal like `mode: 'multi'` aside, then the one with the fewest
 * problems. A union fails as a whole, with just "Invalid input"; fewest problems alone picks the yes/no
 * condition for a multi-branch one, which only lacks `operator`. Step configurations are unions at
 * their root only.
 */
function closestUnionOption({issues}: ZodError, config: unknown): z.core.$ZodIssue[] {
  const [issue] = issues;
  if (issues.length !== 1 || issue?.code !== 'invalid_union' || issue.path.length > 0 || issue.errors.length === 0) {
    return issues;
  }
  const isMissingKey = (problem: z.core.$ZodIssue) =>
    problem.path.length === 1 &&
    !Object.hasOwn(Object(config), problem.path[0]!) &&
    !(problem.code === 'invalid_value' && problem.values.length === 1);
  const missing = (option: z.core.$ZodIssue[]) => option.filter(isMissingKey).length;
  return issue.errors.reduce((closest, option) =>
    missing(option) < missing(closest) || (missing(option) === missing(closest) && option.length < closest.length)
      ? option
      : closest,
  );
}

/**
 * Plunk Lite: a step configuration that failed its schema, in one short line: its first problems,
 * each cut as fieldErrorsOf cuts them, and how many more there are. zod's own message lists every
 * problem as indented JSON, and repeats a key it does not know: a webhook saved with 20,000 headers
 * that were not text made a 3.6 MB error that each run stored, logged twice and left in Redis.
 */
export function invalidStepConfig(error: ZodError, config: unknown): string {
  const closest = closestUnionOption(error, config);
  const listed = fieldErrorsOf(closest)
    .slice(0, PROBLEMS_SHOWN)
    .map(problem => (problem.field ? `${problem.field}: ${problem.message}` : problem.message));
  const more = closest.length - listed.length;
  return storable(`Invalid step configuration: ${listed.join('; ')}${more > 0 ? ` (and ${more} more)` : ''}`);
}

/** Plunk Lite: a step's stored configuration, checked by its schema; one that fails throws invalidStepConfig */
export function parseStepConfig<T extends z.ZodType>(schema: T, config: Prisma.JsonValue): z.output<T> {
  const parsed = schema.safeParse(config);
  if (!parsed.success) {
    throw new Error(invalidStepConfig(parsed.error, config));
  }
  return parsed.data;
}

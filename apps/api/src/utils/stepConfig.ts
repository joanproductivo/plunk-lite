import type {Prisma} from '@plunk/db';
import type {z, ZodError} from 'zod';

import {fieldErrorsOf} from '../exceptions/index.js';

import {storable} from './storable.js';

/** Plunk Lite: most problems listed when a step's configuration fails its schema */
const PROBLEMS_SHOWN = 5;

/**
 * Plunk Lite: the failure as the option of a union the value came closest to saw it: the one missing
 * the fewest of its own keys, then the one with the fewest problems. A union fails as a whole, with
 * just "Invalid input"; fewest problems alone picks the yes/no condition for a multi-branch one,
 * which only lacks `operator`.
 */
function closestUnionOption(error: ZodError): ZodError {
  const [issue] = error.errors;
  if (error.errors.length !== 1 || issue?.code !== 'invalid_union' || issue.unionErrors.length === 0) {
    return error;
  }
  const depth = issue.path.length + 1;
  const missing = (option: ZodError) =>
    option.errors.filter(e => e.code === 'invalid_type' && e.received === 'undefined' && e.path.length === depth)
      .length;
  return closestUnionOption(
    issue.unionErrors.reduce((closest, option) =>
      missing(option) < missing(closest) ||
      (missing(option) === missing(closest) && option.errors.length < closest.errors.length)
        ? option
        : closest,
    ),
  );
}

/**
 * Plunk Lite: a step configuration that failed its schema, in one short line: its first problems,
 * each cut as fieldErrorsOf cuts them, and how many more there are. zod's own message lists every
 * problem as indented JSON, and repeats the value of an enum: a webhook saved with 20,000 headers
 * that were not text made a 3.6 MB error that each run stored, logged twice and left in Redis.
 */
export function invalidStepConfig(error: ZodError): string {
  const closest = closestUnionOption(error);
  const listed = fieldErrorsOf(closest)
    .slice(0, PROBLEMS_SHOWN)
    .map(problem => (problem.field ? `${problem.field}: ${problem.message}` : problem.message));
  const more = closest.errors.length - listed.length;
  return storable(`Invalid step configuration: ${listed.join('; ')}${more > 0 ? ` (and ${more} more)` : ''}`);
}

/** Plunk Lite: a step's stored configuration, checked by its schema; one that fails throws invalidStepConfig */
export function parseStepConfig<T extends z.ZodTypeAny>(schema: T, config: Prisma.JsonValue): z.output<T> {
  const parsed = schema.safeParse(config);
  if (!parsed.success) {
    throw new Error(invalidStepConfig(parsed.error));
  }
  return parsed.data;
}

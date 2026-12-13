import {HttpException} from '../exceptions/index.js';

/**
 * Check if a value is a date string in YYYY-MM-DD format
 */
export function isDateString(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  // Match YYYY-MM-DD format (with optional time component)
  const dateRegex = /^\d{4}-\d{2}-\d{2}(T|$)/;
  if (!dateRegex.test(value)) return false;
  // Verify it's a valid date
  const date = new Date(value);
  return !isNaN(date.getTime());
}

/**
 * Plunk Lite: the day of a date string and the one after it, both without a time. `Date` reads them
 * as midnight UTC. Compared as text, as Postgres does with a contact's data, the day sorts before its
 * own midnight (`2024-03-10` < `2024-03-10T00:00:00.000Z`), so these bounds hold its dates both with
 * and without a time.
 * @param value - Date string that starts with YYYY-MM-DD; a time after it is ignored
 */
export function getDateRange(value: string): {startOfDay: string; startOfNextDay: string} {
  // Extract just the date part (YYYY-MM-DD)
  const dateStr = value.split('T')[0];

  if (!dateStr) {
    throw new HttpException(400, `Invalid date string: ${value}`);
  }

  // Calculate start of next day
  const nextDay = new Date(dateStr);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);

  return {startOfDay: dateStr, startOfNextDay: nextDay.toISOString().split('T')[0]!};
}

/**
 * Plunk Lite: a text Postgres can store, with U+FFFD for each NUL and each half of a surrogate pair
 * -- left by cutting it short in the middle of an emoji. Postgres refuses both in a text column, so
 * saving it would fail. String#toWellFormed is in Node 20+, but not in the es2022 lib the api is typed with.
 */
export function storable(text: string): string {
  return (text as string & {toWellFormed(): string}).toWellFormed().replace(/\0/g, '\ufffd');
}

import type {IncomingMessage, ServerResponse} from 'node:http';

import type {Application, NextFunction, Request, Response} from 'express';
import {json} from 'express';

import {ErrorCode, HttpException} from '../exceptions/index.js';

/** Bodies above this are what only /v1/send accepts, and what its in-flight cap counts */
const SMALL_BODY_BYTES = 2 * 1024 * 1024;

/**
 * Large /v1/send bodies read at once. Each is held in memory several times over while it is
 * parsed and while its key is checked, so a burst of them -- with or without a valid key -- could
 * otherwise fill the api's heap. Legitimate sends with large attachments are rare and short.
 */
const MAX_LARGE_SENDS_IN_FLIGHT = 8;

let largeSendsInFlight = 0;

/**
 * Turn away a large /v1/send body, before reading it, while too many are already being handled
 */
function capLargeSends(req: Request, res: Response, next: NextFunction): void {
  const length = Number(req.get('content-length'));

  // A body without a declared length may be any size, so it counts as large
  if (Number.isFinite(length) && length <= SMALL_BODY_BYTES) {
    return next();
  }

  if (largeSendsInFlight >= MAX_LARGE_SENDS_IN_FLIGHT) {
    res.set('Retry-After', '5');
    return next(new HttpException(503, 'Too many large sends in progress. Please retry shortly.'));
  }

  largeSendsInFlight++;
  res.once('close', () => {
    largeSendsInFlight--;
  });
  next();
}

/**
 * Plunk Lite: most values and levels a JSON body may hold, counted on its bytes before it is parsed.
 * zod 3 checks every item of a list and keeps an issue for each one that fails, with its whole path
 * (GHSA-mrhx-c7xc-m3w5), and some lists and maps have no length to check first: 2 MB of failing
 * values, or 75 KB of them nested 500 levels deep, cost the api hundreds of MB. Parsing itself runs
 * before any route checks who is asking. The most sent in earnest is a contact's `data`, which the
 * dashboard sends whole on saving it: it can only grow to 64 KB, about 44,000 values, but one stored
 * larger before that cap is kept as it is, and past 50,000 values the dashboard could no longer save
 * it. 15 nested filter conditions are 48 levels.
 */
const MAX_JSON_VALUES = 50_000;
const MAX_JSON_DEPTH = 64;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const OPEN_ARRAY = 0x5b;
const CLOSE_ARRAY = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;

/**
 * What a JSON body holds too much of, if anything. Each array or object counts as a value, and so
 * does each comma between values, outside strings; it stops at the first excess. A body that is not
 * JSON is counted all the same and then fails to parse.
 */
function jsonShapeProblem(bytes: Uint8Array): string | undefined {
  let values = 0;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (byte === BACKSLASH) {
        escaped = true;
      } else if (byte === QUOTE) {
        inString = false;
      }
      continue;
    }
    if (byte === QUOTE) {
      inString = true;
    } else if (byte === OPEN_ARRAY || byte === OPEN_OBJECT) {
      if (++depth > MAX_JSON_DEPTH) {
        return `is nested deeper than ${MAX_JSON_DEPTH} levels`;
      }
      values++;
    } else if (byte === CLOSE_ARRAY || byte === CLOSE_OBJECT) {
      depth--;
    } else if (byte === COMMA) {
      values++;
    }
    if (values > MAX_JSON_VALUES) {
      return `holds more than ${MAX_JSON_VALUES} values`;
    }
  }
  return undefined;
}

/** A 415 for a body the api will not read, in the charset or encoding it came in */
const unreadable = (what: string) =>
  // body-parser keeps the `status` of what its `verify` throws
  Object.assign(new HttpException(415, `Unsupported ${what}`, ErrorCode.INVALID_REQUEST_BODY), {status: 415});

/**
 * The `verify` of each JSON parser: it sees the raw body, before JSON.parse. Only UTF-8 is taken, as
 * JSON between systems must be (RFC 8259): none of its multi-byte characters holds a byte of `"`,
 * `\`, `,` or a bracket, so its bytes are scanned as they come. A count of a body decoded some other
 * way than body-parser decodes it would see other characters than JSON.parse does.
 */
function checkJsonShape(_req: IncomingMessage, _res: ServerResponse, body: Buffer, encoding: string): void {
  if (encoding !== 'utf-8') {
    throw unreadable(`charset "${encoding}": send JSON in UTF-8`);
  }
  const problem = jsonShapeProblem(body);
  if (problem) {
    // body-parser keeps the `status` of what its `verify` throws
    const limits = {maxValues: MAX_JSON_VALUES, maxDepth: MAX_JSON_DEPTH};
    throw Object.assign(new HttpException(413, `Request body ${problem}`, ErrorCode.INVALID_REQUEST_BODY, limits), {
      status: 413,
    });
  }
}

/** Plunk Lite: body-parser's own refusal of a charset or encoding, a 415 rather than a server error */
function unreadableBody(error: unknown, _req: Request, _res: Response, next: NextFunction): void {
  const type = (error as {type?: unknown} | undefined)?.type;
  if (type === 'charset.unsupported' || type === 'encoding.unsupported') {
    return next(unreadable(type === 'charset.unsupported' ? 'charset: send JSON in UTF-8' : 'content encoding'));
  }
  next(error);
}

/**
 * Parse JSON bodies. Bodies are parsed before any route checks who is asking, so the limit
 * applies to anonymous requests too: only /v1/send, whose attachments travel in the body, gets
 * as much as nginx lets through in front of it (client_max_body_size 10M), and only a few such
 * bodies at a time. Every other body is small -- the largest, lists of up to 10,000 ids -- and
 * 2 MB keeps unauthenticated requests from filling the heap; /v1/track, which takes the public
 * key, gets 64 KB. A body over its limit fails with `type: 'entity.too.large'`; one with too many
 * values or levels, with a 413 INVALID_REQUEST_BODY, and one in another charset with a 415
 * (Plunk Lite).
 */
export function useJsonBodyParsers(app: Application): void {
  app.use('/v1/send', capLargeSends, json({limit: '10mb', verify: checkJsonShape}));
  // Plunk Lite: /v1/track takes the public key, so anyone can post to it; its data is at most 32 KB
  app.use('/v1/track', json({limit: '64kb', verify: checkJsonShape}));
  app.use(json({limit: '2mb', verify: checkJsonShape}));
  app.use(unreadableBody);
}

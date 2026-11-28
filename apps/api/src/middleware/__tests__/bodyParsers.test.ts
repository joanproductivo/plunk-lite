import http from 'node:http';
import type {AddressInfo} from 'node:net';

import express, {raw} from 'express';
import type {NextFunction, Request, Response} from 'express';
import request from 'supertest';
import {describe, expect, it, vi} from 'vitest';

import {useJsonBodyParsers} from '../bodyParsers';

/**
 * Bodies are parsed before authentication, so their size limit is what anonymous requests get.
 * Only /v1/send, which carries attachments, may send as much as nginx lets through.
 */
describe('useJsonBodyParsers', () => {
  function appWithParsers() {
    const app = express();
    useJsonBodyParsers(app);
    app.post(/.*/, (req: Request, res: Response) => {
      res.json({received: JSON.stringify(req.body).length});
    });
    app.use(
      (
        error: {type?: string; status?: number; code?: number; errorCode?: string},
        _req: Request,
        res: Response,
        _next: NextFunction,
      ) => {
        // body-parser's errors carry `status`, the api's HttpException `code`
        res.status(error.status ?? error.code ?? 500).json({type: error.type, errorCode: error.errorCode});
      },
    );
    return app;
  }

  /** A JSON body of about `megabytes` MB */
  const bodyOf = (megabytes: number) => ({filler: 'x'.repeat(megabytes * 1024 * 1024)});

  it('refuses a body over 2 MB on a route without attachments, as too large', async () => {
    const response = await request(appWithParsers()).post('/auth/login').send(bodyOf(3));

    expect(response.status).toBe(413);
    expect(response.body.type).toBe('entity.too.large');
  });

  it('takes at most 64 KB on /v1/track, which takes the public key', async () => {
    const over = await request(appWithParsers())
      .post('/v1/track')
      .send({filler: 'x'.repeat(100 * 1024)});
    const within = await request(appWithParsers())
      .post('/v1/track')
      .send({filler: 'x'.repeat(32 * 1024)});

    expect(over.status).toBe(413);
    expect(within.status).toBe(200);
  });

  it('refuses a large body on the SNS webhook', async () => {
    const response = await request(appWithParsers()).post('/webhooks/sns').send(bodyOf(3));

    expect(response.status).toBe(413);
  });

  it('accepts on /v1/send a body with attachments up to what nginx allows', async () => {
    const response = await request(appWithParsers()).post('/v1/send').send(bodyOf(9));

    expect(response.status).toBe(200);
  });

  it('turns away large sends beyond the ones already in progress', async () => {
    const app = express();
    useJsonBodyParsers(app);
    // Sends that hold on to their request until released, as a slow key check or send would
    const held: Response[] = [];
    app.post('/v1/send', (_req: Request, res: Response) => {
      held.push(res);
    });
    app.use((error: {code?: number}, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error.code ?? 500).json({});
    });
    const server = app.listen(0);
    const {port} = server.address() as AddressInfo;

    /** One POST to /v1/send, resolved with its status */
    const send = (body: object) =>
      new Promise<number>((resolve, reject) => {
        const payload = JSON.stringify(body);
        const req = http.request(
          {
            port,
            method: 'POST',
            path: '/v1/send',
            headers: {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload)},
          },
          res => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          },
        );
        req.on('error', reject);
        req.end(payload);
      });

    const release = () => held.splice(0).forEach(res => res.json({}));

    try {
      const inFlight = Array.from({length: 8}, () => send(bodyOf(3)));
      await vi.waitFor(() => expect(held).toHaveLength(8), {timeout: 10_000});

      expect(await send(bodyOf(3))).toBe(503);
      // A small send is never held up by the large ones
      const small = send({to: 'a@b.test'});
      await vi.waitFor(() => expect(held).toHaveLength(9));

      release();
      expect(await Promise.all([...inFlight, small])).toEqual(Array(9).fill(200));

      // The slots are free again
      const next = send(bodyOf(3));
      await vi.waitFor(() => expect(held).toHaveLength(1), {timeout: 10_000});
      release();
      expect(await next).toBe(200);
    } finally {
      release();
      server.close();
    }
  });

  it('accepts an ordinary body anywhere', async () => {
    const response = await request(appWithParsers()).post('/contacts').send({email: 'a@b.test'});

    expect(response.status).toBe(200);
  });

  // Plunk Lite: zod 3 checks every item of a list, with an issue for each one that fails and its
  // whole path (GHSA-mrhx-c7xc-m3w5), so a body of many values, or of deep ones, could fill the heap
  describe('values and levels in a body, counted before it is parsed', () => {
    const zeros = (count: number) => Array(count).fill(0);
    const nested = (levels: number) => `${'['.repeat(levels)}${']'.repeat(levels)}`;
    /**
     * A POST of a JSON body, as text in UTF-8 or as bytes, answered by the parsers alone. Its bytes go
     * as they are: supertest would send a Buffer with a JSON type as the Buffer's own JSON.
     */
    const post = async (path: string, body: string | Buffer, charset = 'utf-8', extra: Record<string, string> = {}) => {
      const server = appWithParsers().listen(0);
      const {port} = server.address() as AddressInfo;
      const payload = typeof body === 'string' ? Buffer.from(body) : body;
      try {
        return await new Promise<{status: number; body: {errorCode?: string}}>((resolve, reject) => {
          const headers = {
            'Content-Type': `application/json; charset=${charset}`,
            'Content-Length': payload.length,
            ...extra,
          };
          const req = http.request({port, method: 'POST', path, headers}, res => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () =>
              resolve({status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString())}),
            );
          });
          req.on('error', reject);
          req.end(payload);
        });
      } finally {
        server.close();
      }
    };

    it('turns away more than 50,000 values, counted at any depth, as an invalid body', async () => {
      const members = Object.fromEntries(zeros(50_000).map((_, i) => [`k${i}`, i]));

      for (const body of [zeros(50_001), {ids: zeros(50_000)}, {data: members}]) {
        const response = await post('/contacts/bulk', JSON.stringify(body));

        expect(response.status).toBe(413);
        expect(response.body.errorCode).toBe('INVALID_REQUEST_BODY');
      }
    });

    it('turns away a body nested deeper than 64 levels, however few values it holds', async () => {
      expect((await post('/campaigns', `{"a":${nested(63)}}`)).status).toBe(200);
      expect((await post('/campaigns', `{"a":${nested(64)}}`)).status).toBe(413);
      // Even one of 10 MB that JSON.parse would take, on the route that allows that much
      expect((await post('/v1/send', nested(5 * 1024 * 1024))).status).toBe(413);
    });

    it('does not count commas or brackets inside strings, escaped quotes included', async () => {
      const text = JSON.stringify({text: `${',[{'.repeat(30_000)}\\"${'],'.repeat(30_000)}`});

      expect((await post('/contacts', text)).status).toBe(200);
    });

    it('turns away a body in any charset but UTF-8, which would be read differently than counted', async () => {
      const text = JSON.stringify(zeros(10));
      const utf16le = Buffer.from(text, 'utf16le');
      const utf16be = Buffer.from(utf16le).swap16();
      const withBom = Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be]);

      const refused = [
        await post('/contacts/bulk', utf16le, 'utf-16le'),
        await post('/contacts/bulk', utf16be, 'utf-16be'),
        // body-parser reads these big-endian, by their mark or by guessing
        await post('/contacts/bulk', utf16be, 'utf-16'),
        await post('/contacts/bulk', withBom, 'utf-16'),
        await post('/contacts', '{}', 'utf-32'),
        // Refused by body-parser itself, before any count
        await post('/contacts', '{}', 'utf8'),
        await post('/contacts', '{}', 'latin1'),
        await post('/contacts', '{}', 'utf-8', {'Content-Encoding': 'compress'}),
      ];

      expect(refused.map(response => [response.status, response.body.errorCode])).toEqual(
        Array(refused.length).fill([415, 'INVALID_REQUEST_BODY']),
      );
    });

    it('takes the largest bodies sent in earnest', async () => {
      const bulk = {mode: 'query', filter: {groups: [{conditions: [{field: 'email'}]}]}, excludeIds: zeros(10_000)};
      const recipients = Array.from({length: 50}, (_, i) => ({name: 'Ana', email: `ana${i}@b.test`}));
      const send = {to: recipients, subject: 'Hi', body: 'Hi', data: {list: zeros(16_000)}};
      // A contact's `data` can grow to 64 KB, which the dashboard sends whole when the contact is saved
      const contact = {data: {list: Array(21_800).fill([])}};

      expect((await post('/contacts/bulk', JSON.stringify(bulk))).status).toBe(200);
      expect((await post('/v1/send', JSON.stringify(send))).status).toBe(200);
      expect((await post('/contacts/c1', JSON.stringify(contact))).status).toBe(200);
      // 50,000 values in all: each array or object, and each comma between values
      expect((await post('/contacts/bulk', JSON.stringify(zeros(50_000)))).status).toBe(200);
    });

    it("leaves alone the raw body of Stripe's webhook and requests without a body", async () => {
      const app = express();
      app.use('/webhooks/incoming/stripe', raw({type: 'application/json'}));
      useJsonBodyParsers(app);
      app.post(/.*/, (req: Request, res: Response) => {
        res.json({raw: Buffer.isBuffer(req.body)});
      });

      // More values than the JSON parsers take, and still under raw()'s own limit of 100 KB
      const stripe = await request(app)
        .post('/webhooks/incoming/stripe')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({list: zeros(50_001)}));
      const empty = await request(app).post('/auth/logout');
      const form = await request(app).post('/contacts/import').field('note', 'x');

      expect([stripe.status, empty.status, form.status]).toEqual([200, 200, 200]);
      expect(stripe.body).toEqual({raw: true});
    });
  });
});

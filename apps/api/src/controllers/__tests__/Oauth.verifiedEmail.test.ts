import {randomUUID} from 'node:crypto';

import {AuthMethod} from '@plunk/db';
import cookies from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';

// The settings of each provider are read once, when constants.ts is first imported
vi.hoisted(() => {
  process.env.GITHUB_OAUTH_CLIENT = 'plunk-client';
  process.env.GITHUB_OAUTH_SECRET = 'plunk-secret';
  process.env.GOOGLE_OAUTH_CLIENT = 'plunk-client';
  process.env.GOOGLE_OAUTH_SECRET = 'plunk-secret';
});

const {DASHBOARD_URI} = await import('../../app/constants');
const {Github} = await import('../Oauth/Github');
const {Google} = await import('../Oauth/Google');
const {OAUTH_STATE_COOKIE} = await import('../Oauth/state');
const {UserService} = await import('../../services/UserService');

const app = express();
app.use(cookies());
for (const [path, controller] of Object.entries({github: new Github(), google: new Google()})) {
  app.get(`/${path}/outbound`, (req, res) => controller.sendToOutbound(req, res));
  app.get(`/${path}/callback`, (req, res, next) => controller.callback(req, res, next));
}

const providers = [
  {
    name: 'GitHub',
    path: 'github',
    type: AuthMethod.GITHUB_OAUTH,
    tokenUrl: 'https://github.com/login/oauth/access_token',
    emailUrl: 'https://api.github.com/user/emails',
    // The account has another address too, which GitHub has verified and the sign-in does not use
    answer: (email: string, verified?: unknown) => [
      {email: `second-${email}`, primary: false, verified: true},
      {email, primary: true, verified},
    ],
  },
  {
    name: 'Google',
    path: 'google',
    type: AuthMethod.GOOGLE_OAUTH,
    tokenUrl: 'https://oauth2.googleapis.com/token',
    emailUrl: 'https://www.googleapis.com/oauth2/v3/userinfo',
    answer: (email: string, verified?: unknown) => ({email, email_verified: verified}),
  },
];

/**
 * Plunk Lite: an address the provider has not confirmed could be anyone's, so it neither creates an
 * account nor signs in to the one that has it.
 */
describe.each(providers)('signing in with $name', ({name, path, type, tokenUrl, emailUrl, answer}) => {
  const prisma = getPrismaClient();

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Sign in from the outbound redirect to the end, with the provider saying `verified` of `email` */
  async function signIn(email: string, verified?: unknown) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = input.split('?')[0];
        if (url === tokenUrl) {
          return new Response(JSON.stringify({access_token: 'access', token_type: 'bearer'}));
        }
        if (url === emailUrl) {
          return new Response(JSON.stringify(answer(email, verified)));
        }
        throw new Error(`Unexpected request to ${url}`);
      }),
    );

    const start = await request(app).get(`/${path}/outbound`);
    const cookie = (start.headers['set-cookie'] as unknown as string[]).find(c =>
      c.startsWith(`${OAUTH_STATE_COOKIE}=`),
    )!;
    const state = new URL(start.headers.location!).searchParams.get('state')!;
    const res = await request(app)
      .get(`/${path}/callback`)
      .query({state, code: 'code'})
      .set('Cookie', cookie.split(';')[0]!);

    const setCookies = (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
    return {
      location: res.headers.location!,
      signedIn: setCookies.some(c => c.startsWith(`${UserService.COOKIE_NAME}=`)),
    };
  }

  it('creates the account of a verified address, and gets back in to it', async () => {
    const email = `${path}-${randomUUID()}@example.com`;

    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await signIn(email, true)).toEqual({location: DASHBOARD_URI, signedIn: true});
    }

    expect(await prisma.user.findMany({where: {email}})).toMatchObject([{type, emailVerified: true}]);
  });

  describe.each([
    ['says it is not verified', false],
    ['does not say', undefined],
    ['answers with something else', 'false'],
  ])('when the provider %s', (_case, verified) => {
    async function expectRefused(email: string) {
      const {location, signedIn} = await signIn(email, verified);

      expect(signedIn).toBe(false);
      expect(location).toContain(`${DASHBOARD_URI}/auth/login?`);
      expect(new URL(location).searchParams.get('message')).toBe(
        `Verify your email address with ${name} first, then try again`,
      );
    }

    it('creates no account', async () => {
      const email = `${path}-${randomUUID()}@example.com`;

      await expectRefused(email);

      expect(await prisma.user.findUnique({where: {email}})).toBeNull();
    });

    it('does not sign in to the account that has the address', async () => {
      await expectRefused((await factories.createUser({type})).email);
    });
  });
});

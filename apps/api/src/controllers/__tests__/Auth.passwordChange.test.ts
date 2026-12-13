import {randomBytes, randomUUID} from 'node:crypto';

import type {Request, Response} from 'express';
import {beforeEach, describe, expect, it} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {redis} from '../../database/redis';
import {Keys} from '../../services/keys';
import {UserService} from '../../services/UserService';
import {invokeHandler} from '../../utils/invokeHandler';
import {Auth} from '../Auth';
import {Users} from '../Users';

const OLD = 'old-password';
const NEW = 'new-password';

/**
 * Plunk Lite: the account is cached for a minute under the address as typed, its password's hash
 * included, so a changed password was still checked against the old one.
 */
describe('a changed password, with the account cached', () => {
  let userId: string;
  let email: string;

  beforeEach(async () => {
    const user = await factories.createUser({email: `ana-${randomUUID()}@test.com`, password: OLD});
    userId = user.id;
    email = user.email;
  });

  function response() {
    const res = {statusCode: 200, locals: {auth: {userId}}} as unknown as Response;
    res.cookie = (() => res) as unknown as Response['cookie'];
    return res;
  }

  /** Whether a login gets in */
  async function login(address: string, password: string) {
    const auth = new Auth();
    const credentials = {email: address, password};
    const {body} = await invokeHandler<{success: unknown}>(auth.login.bind(auth), credentials, {res: response()});
    return body.success;
  }

  async function reset() {
    const token = randomBytes(32).toString('hex');
    await redis.set(Keys.User.passwordResetToken(token), JSON.stringify({userId}));
    const auth = new Auth();
    await invokeHandler(auth.resetPassword.bind(auth), {token, newPassword: NEW});
  }

  async function changeInDashboard() {
    const users = new Users();
    const req = {body: {currentPassword: OLD, newPassword: NEW}} as Request;
    await invokeHandler(users.changePassword.bind(users), null, {req, res: response()});
  }

  it('is the one that counts after resetting it', async () => {
    expect(await login(email, OLD)).toBe(true);

    await reset();

    expect(await login(email, OLD)).toBe(false);
    expect(await login(email, NEW)).toBe(true);
  });

  it('is the one that counts after changing it in the dashboard, however the address was typed', async () => {
    const typed = email.toUpperCase();
    expect(await login(typed, OLD)).toBe(true);

    await changeInDashboard();

    expect(await login(typed, OLD)).toBe(false);
    expect(await login(typed, NEW)).toBe(true);
  });

  it('is the one that counts when a login caches the old account again', async () => {
    const before = await UserService.email(email);
    await changeInDashboard();
    await redis.set(Keys.User.email(email), JSON.stringify(before), 'EX', 60);

    expect(await login(email, OLD)).toBe(false);
    expect(await login(email, NEW)).toBe(true);
  });
});

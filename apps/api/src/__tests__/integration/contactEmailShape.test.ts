import type {Request} from 'express';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {createResponse, factories, getPrismaClient, runHandler} from '../../../../../test/helpers';
import {Contacts} from '../../controllers/Contacts.js';
import {ErrorCode, HttpException} from '../../exceptions/index.js';
import {ContactService} from '../../services/ContactService.js';
import {EmailVerificationService} from '../../services/EmailVerificationService.js';

type Body = Record<string, unknown> & {data?: Record<string, unknown>};

/**
 * Plunk Lite: POST and PATCH /contacts take only an address with an address's shape (ASCII, one @,
 * a dot in the domain, at most 254 characters), and turn the others away with 422 INVALID_EMAIL
 * before any lookup. An address already stored is kept as it is.
 */
describe('the shape of a contact address (Plunk Lite)', () => {
  const prisma = getPrismaClient();
  let project: {id: string};

  beforeEach(async () => {
    project = (await factories.createUserWithProject()).project;
    // On, so that a check left after the sign-up's would show in the spy; no domain is looked up
    process.env.PLUNK_LITE_VERIFY_SIGNUPS = 'true';
    vi.spyOn(EmailVerificationService, 'verifySignup').mockResolvedValue({valid: true, reasons: []});
  });

  afterEach(() => {
    process.env.PLUNK_LITE_VERIFY_SIGNUPS = 'false';
    vi.restoreAllMocks();
  });

  const apiKey = () => ({type: 'apiKey', key: 'secret', projectId: project.id});
  const contactCount = () => prisma.contact.count({where: {projectId: project.id}});
  const stored = (id: string) => prisma.contact.findUniqueOrThrow({where: {id}});

  function create(body: Record<string, unknown>) {
    const contacts = new Contacts();
    return runHandler<Body>(contacts.create.bind(contacts), {body} as Request, createResponse({auth: apiKey()}));
  }

  function update(contactId: string, body: Record<string, unknown>) {
    const contacts = new Contacts();
    const req = {params: {id: contactId}, body} as unknown as Request;
    return runHandler<Body>(contacts.update.bind(contacts), req, createResponse({auth: apiKey()}));
  }

  function expectInvalidEmail(outcome: {status: number; error?: unknown}, label: string) {
    expect(outcome.status, label).toBe(422);
    expect(outcome.error, label).toBeInstanceOf(HttpException);
    expect((outcome.error as HttpException).errorCode, label).toBe(ErrorCode.INVALID_EMAIL);
    expect((outcome.error as HttpException).details, label).toEqual({reasons: ['Invalid email format']});
  }

  describe('POST /contacts', () => {
    it('refuses an email without the shape of an address, before looking anything up', async () => {
      const findByEmail = vi.spyOn(ContactService, 'findByEmail');

      for (const email of [
        'ana',
        'ana@',
        'ana@@x.com',
        'a@shop.org@x.com',
        'a,b@x.com',
        'jos\u00e9@correo.es',
        `${'a'.repeat(249)}@x.com`,
        // Postgres would store it, compressed, as a contact
        `${'b'.repeat(100_000)}@x.com`,
        '   ',
        123,
        {},
      ]) {
        expectInvalidEmail(await create({email, subscribed: true}), JSON.stringify(email).slice(0, 40));
      }

      expect(findByEmail).not.toHaveBeenCalled();
      expect(EmailVerificationService.verifySignup).not.toHaveBeenCalled();
      expect(await contactCount()).toBe(0);
    });

    it('creates a contact with an address of that shape, stored normalized', async () => {
      const outcome = await create({email: ' Ana@Example.com '});

      expect(outcome.status).toBe(201);
      expect(outcome.body?.email).toBe('ana@example.com');
      expect(EmailVerificationService.verifySignup).toHaveBeenCalledTimes(1);
    });

    it('refuses an address without that shape also for a contact that already has it', async () => {
      const legacy = await factories.createContact({projectId: project.id, email: 'legacy', data: {plan: 'free'}});

      expectInvalidEmail(await create({email: 'legacy', data: {plan: 'pro'}}), 'legacy');
      expect((await stored(legacy.id)).data).toEqual({plan: 'free'});
    });
  });

  describe('PATCH /contacts/:id', () => {
    it('saves the data of a contact whose stored address has no such shape, sent back or left out', async () => {
      const legacy = await factories.createContact({projectId: project.id, email: 'legacy'});
      const untrimmed = await factories.createContact({projectId: project.id, email: 'ana@x.com\t'});

      expect((await update(legacy.id, {email: 'legacy', data: {plan: 'pro'}})).status).toBe(200);
      expect((await stored(legacy.id)).data).toEqual({plan: 'pro'});

      // Stored untrimmed (the migration that normalized addresses trims only spaces) and sent back as
      // it is: still the stored address, though not equal to it once normalized
      const untrimmedLegacy = await factories.createContact({projectId: project.id, email: 'untrimmed\t'});
      expect((await update(untrimmedLegacy.id, {email: 'untrimmed\t', data: {plan: 'pro'}})).status).toBe(200);
      expect((await stored(untrimmedLegacy.id)).data).toEqual({plan: 'pro'});

      for (const contact of [legacy, untrimmed]) {
        expect((await update(contact.id, {data: {plan: 'team'}})).status, contact.email).toBe(200);
        expect(await stored(contact.id), contact.email).toMatchObject({email: contact.email, data: {plan: 'team'}});
      }
    });

    it('refuses a new address without the shape of one, and keeps the old one', async () => {
      const contact = await factories.createContact({projectId: project.id, email: 'ana@example.com'});

      for (const email of ['ana@', '', 'a b@x.com', 5]) {
        expectInvalidEmail(await update(contact.id, {email}), JSON.stringify(email));
      }
      expect((await stored(contact.id)).email).toBe('ana@example.com');
    });

    it('takes a new address of that shape, stored normalized, and reads a null one as left out', async () => {
      const contact = await factories.createContact({projectId: project.id, email: 'ana@example.com'});

      expect((await update(contact.id, {email: null, data: {plan: 'pro'}})).status).toBe(200);
      expect(await stored(contact.id)).toMatchObject({email: 'ana@example.com', data: {plan: 'pro'}});

      expect((await update(contact.id, {email: ' Ana.New@Example.com '})).status).toBe(200);
      expect((await stored(contact.id)).email).toBe('ana.new@example.com');
    });
  });
});

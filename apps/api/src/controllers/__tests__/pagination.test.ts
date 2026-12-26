import type {NextFunction, Request, Response} from 'express';
import {beforeEach, describe, expect, it} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {invokeHandler} from '../../utils/invokeHandler.js';
import {Activity} from '../Activity.js';
import {Campaigns} from '../Campaigns.js';
import {Contacts} from '../Contacts.js';
import {Events} from '../Events.js';
import {Segments} from '../Segments.js';
import {Templates} from '../Templates.js';
import {Workflows} from '../Workflows.js';

type Handler = (req: Request, res: Response, next: NextFunction) => unknown;

describe('Negative numbers in the query of a list', () => {
  let projectId: string;
  let ids: Record<'campaign' | 'contact' | 'segment' | 'workflow', string>;

  beforeEach(async () => {
    const {project} = await factories.createUserWithProject();
    projectId = project.id;
    const campaign = await factories.createCampaign({projectId});
    const contact = await factories.createContact({projectId, data: {plan: 'pro'}});
    const segment = await factories.createSegment(projectId, {
      filters: [{field: 'data.plan', operator: 'equals', value: 'pro'}],
    });
    const workflow = await factories.createWorkflow({projectId});
    ids = {campaign: campaign.id, contact: contact.id, segment: segment.id, workflow: workflow.id};
  });

  function call(controller: object, method: string, query: Record<string, string>, params = {}) {
    const res = {statusCode: 200, locals: {auth: {type: 'jwt', userId: 'user', projectId}}} as unknown as Response;
    const handler = (controller as Record<string, Handler>)[method]!;
    return invokeHandler<Record<string, unknown>>(handler.bind(controller), {}, {res, extra: {query, params}});
  }

  it.each([
    ['templates', () => call(new Templates(), 'list', {page: '-1', pageSize: '-5'})],
    ['campaigns', () => call(new Campaigns(), 'list', {page: '-1', pageSize: '-5'})],
    ['workflows', () => call(new Workflows(), 'list', {page: '-1', pageSize: '-5'})],
    [
      'the runs of a workflow',
      () => call(new Workflows(), 'listExecutions', {page: '-1', pageSize: '-5'}, {id: ids.workflow}),
    ],
    [
      'the contacts of a segment',
      () => call(new Segments(), 'getContacts', {page: '-1', pageSize: '-5'}, {id: ids.segment}),
    ],
  ])('gives the first page of %s', async (_name, request) => {
    expect(await request()).toMatchObject({status: 200, body: {page: 1, pageSize: 1}});
  });

  it.each([
    ['contacts', () => call(new Contacts(), 'list', {limit: '-1'})],
    ['the values of a field', () => call(new Contacts(), 'getFieldValues', {limit: '-1'}, {field: 'data.plan'})],
    ['campaign recipients', () => call(new Campaigns(), 'recipients', {limit: '-1'}, {id: ids.campaign})],
    ['events', () => call(new Events(), 'list', {limit: '-1'})],
    ['the events of a contact', () => call(new Events(), 'getContactEvents', {limit: '-1'}, {contactId: ids.contact})],
    ['activity', () => call(new Activity(), 'getActivities', {limit: '-1'})],
    ['upcoming activity', () => call(new Activity(), 'getUpcoming', {limit: '-1', daysAhead: '-1'})],
  ])('answers the list of %s', async (_name, request) => {
    expect((await request()).status).toBe(200);
  });

  it('counts at least one minute of recent activity', async () => {
    expect(await call(new Activity(), 'getRecentCount', {minutes: '-5'})).toMatchObject({body: {minutes: 1}});
  });
});

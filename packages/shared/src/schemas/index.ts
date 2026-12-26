import {CampaignAudienceType, TemplateType, TrackingMode, WorkflowStepType, WorkflowTriggerType} from '@plunk/db';
import type {FilterCondition, FilterGroup, OptInTexts, RequestedSegment} from '@plunk/types';
import {CONTACT_SUBSCRIPTION_STATUSES, SNOOZE_DURATIONS} from '@plunk/types';
import {z} from 'zod';

import {DATE_WAIT_IF_LATE, DATE_WAIT_MAX_SPREAD_MINUTES, dateWaitProblem} from '../dateWait.js';
import {normalizeDomain} from '../domain.js';
import {
  CAMPAIGN_EXCLUDED_SEGMENTS_MAX,
  REQUEST_SEGMENTS_MAX,
  SEGMENT_MEMBERS_MAX,
  SEGMENTS_BULK_MAX,
  WORKFLOW_SEGMENT_CHANGES_MAX,
} from '../segments.js';
import type {ProjectBrand} from '../template/brand.js';
import {OPT_IN_LOGO_URL_MAX} from '../template/optInEmail.js';
import type {ProjectFooters} from '../template/unsubscribeFooter.js';

const literalSchema = z.union([z.string(), z.number(), z.boolean(), z.null(), z.date()]);
type Literal = z.infer<typeof literalSchema>;
export type Json = Literal | {[key: string]: Json} | Json[];
const jsonSchema: z.ZodType<Json> = z.lazy(() =>
  z.union([literalSchema, z.array(jsonSchema), z.record(z.string(), jsonSchema)]),
);

/** Plunk Lite: largest `data` that /v1/track and /v1/send take, serialized as JSON */
export const TRACK_DATA_MAX_BYTES = 32 * 1024;
/** Plunk Lite: deepest nesting of that `data`; `{value, persistent: false}` already takes one level */
export const TRACK_DATA_MAX_DEPTH = 6;
/** Plunk Lite: longest event name */
export const EVENT_NAME_MAX = 100;
/** Plunk Lite: most recipients in one /v1/send */
export const SEND_MAX_RECIPIENTS = 50;
/** Plunk Lite: most headers a webhook step sends */
const WEBHOOK_HEADERS_MAX = 50;
/** Plunk Lite: longest URL of a webhook step, before its variables are filled in */
const WEBHOOK_URL_MAX = 2048;

/**
 * Plunk Lite: whether the URL parser reads a text. Not zod's `.url()`, which also changes it: it
 * takes out the tabs and line breaks, and one of them can be what separates the words of a
 * `{% if %}` in the path.
 */
function isUrl(text: string): boolean {
  try {
    new URL(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Plunk Lite: whether a webhook URL's scheme, user, host and port are written out rather than filled
 * in. A variable there -- `{{event.host}}`, say -- would let the event's or the contact's data, which
 * the public key can set, choose where the step sends its headers, its signature and its payload.
 * Its braces are read as one letter and then as another, by the URL parser itself: a variable in any
 * of them changes them, wherever the parser finds them (after extra slashes, a backslash or a tab).
 * A URL that is too long, or not a URL, is left to the checks that say so.
 */
function webhookOriginIsLiteral(url: string): boolean {
  const authority = (letter: string) => {
    const {protocol, username, password, host} = new URL(url.replace(/[{}]/g, letter));
    return `${protocol}//${username}:${password}@${host}`;
  };
  if (url.length > WEBHOOK_URL_MAX || !isUrl(url)) {
    return true;
  }
  try {
    return authority('a') === authority('b');
  } catch {
    return false;
  }
}

// A surrogate without its pair. No lookbehind and not String#isWellFormed: the dashboard loads this
// package too, and older Safari and Firefox have neither.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?:^|[^\ud800-\udbff])[\udc00-\udfff]/;

/** Plunk Lite: whether Postgres can store a text: no \u0000 and no lone surrogate */
const storableText = (text: string) => !text.includes('\u0000') && !LONE_SURROGATE.test(text);

/** Plunk Lite: a /v1/send recipient's name, saved in the contact's data, so one Postgres can store */
const recipientName = z.string().refine(text => storableText(text), 'Name contains invalid characters');

/** Plunk Lite: the longest address SMTP can carry (RFC 5321: a path of 256 octets, less its brackets) */
export const EMAIL_ADDRESS_MAX = 254;

// What an address may hold: printable ASCII but for the specials of RFC 5322, so spaces, control
// characters, invisible ones and lookalikes from other scripts are all left out. SES cannot deliver
// to a non-ASCII local part (it has no SMTPUTF8), nor to a domain not written in punycode. It looks
// at one character at a time, without repetition, so the check takes linear time whatever the length.
const NOT_IN_ADDRESS = /[^\x21-\x7e]|["(),:;<>[\]\\]/;

/**
 * Plunk Lite: whether a text has the shape of an email address Plunk Lite can send to -- ASCII, one
 * @ after something, and a dot in the domain with something on each side -- for the paths that
 * create contacts without zod's `.email()`: the contacts API, imports and segments. Pass it the
 * address as stored (`normalizeEmail`).
 */
export function hasEmailShape(email: string): boolean {
  if (email.length > EMAIL_ADDRESS_MAX || NOT_IN_ADDRESS.test(email)) {
    return false;
  }
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@')) {
    return false;
  }
  return email.slice(at + 2, -1).includes('.');
}

/**
 * Plunk Lite: a JSON value whose depth and size are checked before `jsonSchema` walks it. That
 * walk is recursive, so a payload nested thousands of levels deep would overflow the stack and
 * answer 500; this checks it iteratively and turns it away as a validation error instead.
 */
export function boundedJson(maxBytes: number, maxDepth: number) {
  return z
    .unknown()
    .superRefine((value, ctx) => {
      const stack: [unknown, number][] = [[value, 0]];
      for (let item = stack.pop(); item; item = stack.pop()) {
        const [node, depth] = item;
        // Postgres cannot store \u0000 or half a surrogate pair: a 422 here rather than a 500 on writing it
        if (typeof node === 'string' && !storableText(node)) {
          ctx.addIssue({code: 'custom', message: 'data contains an invalid character'});
          return;
        }
        if (node === null || typeof node !== 'object') continue;
        if (Object.keys(node).some(key => !storableText(key))) {
          ctx.addIssue({code: 'custom', message: 'data contains an invalid character'});
          return;
        }
        if (depth >= maxDepth) {
          ctx.addIssue({code: 'custom', message: `data is nested deeper than ${maxDepth} levels`});
          return;
        }
        for (const child of Object.values(node)) stack.push([child, depth + 1]);
      }
      // TextEncoder rather than Buffer: the dashboard loads this package too
      if (new TextEncoder().encode(JSON.stringify(value)).length > maxBytes) {
        ctx.addIssue({code: 'custom', message: `data must be at most ${maxBytes / 1024} KB`});
      }
    })
    .pipe(jsonSchema);
}

// Any 8-4-4-4-12 hex id, as this API always took; zod's own uuid() also checks the version and variant bits
const uuid = z.guid({error: issue => (issue.code === 'invalid_format' ? 'Invalid UUID' : undefined)});
// Plunk Lite: no longer than SMTP can carry. Also checked when sending (DomainService, SEND_EMAIL steps)
const email = z.string().email().max(EMAIL_ADDRESS_MAX);

export const UtilitySchemas = {
  id: z.object({
    id: uuid,
  }),
  email: z.object({
    email,
  }),
  pagination: z.object({
    page: z
      .union([z.number(), z.string()])
      .transform(value => parseInt(value as string, 10))
      .nullish()
      .transform(value => value ?? 1),
    limit: z
      .union([z.number(), z.string()])
      .transform(value => parseInt(value as string, 10))
      .nullish()
      .transform(value => value ?? 20),
    sort: z.enum(['alphabetical', 'latest']).default('latest'),
  }),
  query: z.object({
    query: z.string().min(3),
    filters: z
      .union([z.array(z.string()), z.string()])
      .transform(value => (Array.isArray(value) ? value : value.split('_').filter(Boolean)))
      .optional()
      .default([]),
  }),
} as const;

// Counted in UTF-16 units, as passwords always were: `.min()` counts an emoji as one character, and
// would lock out whoever signed up with three of them
const password = z.string().refine(text => text.length >= 6, 'Password must be at least 6 characters');

export const AuthenticationSchemas = {
  login: z.object({
    email,
    password,
  }),
  signup: z.object({
    email,
    password,
  }),
  verifyEmail: z.object({
    token: z.string().length(64, 'Invalid verification token'),
  }),
  requestPasswordReset: z.object({
    email,
  }),
  resetPassword: z.object({
    token: z.string().length(64, 'Invalid reset token'),
    newPassword: password,
  }),
} as const;

export const UserSchemas = {
  changePassword: z.object({
    currentPassword: z.string().min(1, 'Enter your current password'),
    newPassword: password,
  }),
} as const;

// Zero-width / bidi / formatting characters that render invisibly and aren't normalized away by NFKC.
const invisibleCharRegex =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFEFF\uFFA0]/u;

const projectName = z
  .string()
  .min(1, 'Enter a name')
  .max(100, 'Use at most 100 characters')
  .refine(val => !invisibleCharRegex.test(val), {
    message: 'Name contains invisible or formatting characters',
  })
  .refine(val => val.normalize('NFC') === val.normalize('NFKC'), {
    message: 'Name contains decorative or look-alike characters. Use plain letters and numbers.',
  });

export const ProjectSchemas = {
  create: z.object({
    name: projectName,
  }),
  update: z.object({
    name: projectName.optional(),
    tracking: z.nativeEnum(TrackingMode).optional(),
    language: z
      .string()
      .regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Choose a language')
      .optional(),
  }),
} as const;

const bulkAction = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('ids'),
    contactIds: z.array(uuid).min(1).max(1000),
  }),
  z.object({
    mode: z.literal('query'),
    filter: z
      .object({
        search: z.string().max(255).optional(),
        status: z.enum(CONTACT_SUBSCRIPTION_STATUSES).optional(),
        subscribed: z.boolean().optional(),
        segmentId: uuid.optional(),
      })
      .default({}),
    excludeIds: z.array(uuid).max(10000).optional(),
  }),
]);

export const ContactSchemas = {
  create: z.object({
    email,
    // Plunk Lite: no default -- only `true` subscribes, and without it a new contact is unsubscribed
    subscribed: z.boolean().optional(),
    data: jsonSchema.optional(),
  }),
  /** Body of `PATCH /contacts/:id`: a field left out stays as it is, and `null` under `data` removes one */
  update: z.object({
    email: email.optional(),
    subscribed: z.boolean().optional(),
    data: jsonSchema.optional(),
  }),
  bulkAction,
  /** Body of the bulk add-to / remove-from segment routes: a selector plus the static segment. */
  bulkSegmentAction: bulkAction.and(z.object({targetSegmentId: uuid})),
  lookup: z.object({
    emails: z.array(z.string().email()).min(1).max(500),
  }),
  /**
   * Body of the recipient-facing snooze endpoint. A closed enum rather than a date: the
   * endpoint is unauthenticated, so the set of states a stranger can put a contact into stays
   * small. The values double as i18n key suffixes on the snooze page.
   */
  snooze: z.object({
    duration: z.enum(SNOOZE_DURATIONS),
  }),
} as const;

const segmentFilterSchema = z.object({
  field: z.string().min(1),
  operator: z.enum([
    'equals',
    'notEquals',
    'contains',
    'notContains',
    'greaterThan',
    'lessThan',
    'greaterThanOrEqual',
    'lessThanOrEqual',
    'exists',
    'notExists',
    'within',
    'olderThan',
    'triggered',
    'triggeredWithin',
    'triggeredOlderThan',
    'notTriggered',
    'notTriggeredWithin',
    'memberOfSegment',
    'notMemberOfSegment',
  ]),
  value: z.any().optional(),
  unit: z.enum(['days', 'hours', 'minutes']).optional(),
});

const filterGroupSchema: z.ZodType<FilterGroup> = z.lazy(() =>
  z.object({
    filters: z.array(segmentFilterSchema),
    conditions: filterConditionSchema.optional(),
  }),
);

const filterConditionSchema: z.ZodType<FilterCondition> = z.lazy(() =>
  z.object({
    logic: z.enum(['AND', 'OR']),
    groups: z.array(filterGroupSchema).min(1),
  }),
);

export const SegmentSchemas = {
  filter: segmentFilterSchema,
  filterGroup: filterGroupSchema,
  filterCondition: filterConditionSchema,
  create: z.object({
    name: z.string().min(1).max(100),
    description: z.string().max(500).optional(),
    type: z.enum(['DYNAMIC', 'STATIC']).default('DYNAMIC'),
    condition: filterConditionSchema.optional(),
    trackMembership: z.boolean().default(false),
  }),
  update: z.object({
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(500).optional(),
    type: z.enum(['DYNAMIC', 'STATIC']).optional(),
    condition: filterConditionSchema.optional(),
    trackMembership: z.boolean().optional(),
  }),
  // Same shape as `TemplateSchemas.bulkUpdate`; SegmentService.bulkUpdate deletes all or none.
  bulkUpdate: z.object({
    ids: z.array(uuid).min(1).max(SEGMENTS_BULK_MAX),
    delete: z.boolean().optional(),
  }),
  members: z.object({
    // No format check: contacts are matched by their stored email, and imports accept addresses
    // a strict validator would reject
    emails: z.array(z.string().trim().min(1).max(320)).min(1).max(SEGMENT_MEMBERS_MAX),
    // Plunk Lite: contacts created here are never subscribed -- adding to a segment is not a sign-up
    createMissing: z.boolean().optional(),
  }),
};

export const TemplateSchemas = {
  create: z.object({
    name: z.string().min(1).max(100),
    description: z.string().max(500).optional(),
    subject: z.string().min(1),
    body: z.string().min(1),
    from: email,
    fromName: z.string().max(100).nullish(),
    replyTo: email.nullish(),
    type: z.nativeEnum(TemplateType).default('MARKETING'),
    // Plunk Lite: the opt-out topic, a static segment (TRANSACTIONAL templates only)
    optOutSegmentId: uuid.nullish(),
  }),
  update: z.object({
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(500).optional(),
    subject: z.string().min(1).optional(),
    body: z.string().min(1).optional(),
    from: email.optional(),
    fromName: z.string().max(100).nullish(),
    replyTo: email.nullish(),
    type: z.nativeEnum(TemplateType).optional(),
    // Plunk Lite: the opt-out topic; null removes it
    optOutSegmentId: uuid.nullish(),
  }),
  // Bulk operation payload for POST /templates/bulk-update.
  //
  // Currently the only supported operation is `delete: true` (bulk delete).
  // The schema is intentionally kept open-ended so future tag-related fields
  // (e.g. `addTags?: string[]`, `removeTags?: string[]`) can stack onto the
  // same endpoint once a `Template.tags` column exists — without changing the
  // request shape callers already depend on. Keep this as the single source of
  // truth for what bulk operations the endpoint accepts.
  bulkUpdate: z.object({
    ids: z.array(uuid).min(1).max(1000),
    delete: z.boolean().optional(),
  }),
};

export const WorkflowSchemas = {
  create: z.object({
    name: z.string().min(1).max(100),
    description: z.string().max(500).optional(),
    eventName: z.string().min(1),
    allowReentry: z.boolean().optional(),
    // Plunk Lite: contacts who reach the end without an Exit step wait there for new steps
    keepUntilExit: z.boolean().optional(),
    enabled: z.boolean().default(false),
  }),
  update: z.object({
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(500).optional(),
    triggerType: z.nativeEnum(WorkflowTriggerType).optional(),
    triggerConfig: jsonSchema.optional(),
    enabled: z.boolean().optional(),
    allowReentry: z.boolean().optional(),
    // Plunk Lite: contacts who reach the end without an Exit step wait there for new steps
    keepUntilExit: z.boolean().optional(),
  }),
  addStep: z.object({
    type: z.nativeEnum(WorkflowStepType),
    name: z.string().min(1).max(100),
    position: jsonSchema,
    config: jsonSchema,
    templateId: uuid.optional(),
    autoConnect: z.boolean().optional(),
  }),
  /** Plunk Lite: a webhook step's signing secret -- 32 to 256 printable ASCII characters, no spaces */
  signingSecret: z.object({
    secret: z
      .string()
      .min(32)
      .max(256)
      .regex(/^[\x21-\x7E]+$/, 'Only printable ASCII characters, without spaces'),
  }),
  updateStep: z.object({
    name: z.string().min(1).max(100).optional(),
    position: jsonSchema.optional(),
    config: jsonSchema.optional(),
    templateId: uuid.optional().nullable(),
  }),
  // Payload for POST /workflows/:id/transitions/:transitionId/insert-step.
  // Mirrors `addStep` minus `autoConnect` (the transition being split already
  // determines both sides of the wiring) and with an optional position, since
  // the builder lays the graph out with dagre anyway.
  insertStep: z.object({
    type: z.nativeEnum(WorkflowStepType),
    name: z.string().min(1).max(100),
    position: jsonSchema.optional(),
    config: jsonSchema,
    templateId: uuid.optional(),
  }),
  createTransition: z.object({
    fromStepId: uuid,
    toStepId: uuid,
    condition: jsonSchema.optional(),
    priority: z.number().int().min(0).default(0),
  }),
  startExecution: z.object({
    contactId: uuid,
    context: jsonSchema.optional(),
  }),
  // Bulk operation payload for POST /workflows/bulk-update.
  //
  // Currently the only supported operation is `delete: true` (bulk delete).
  // Mirrors `TemplateSchemas.bulkUpdate` and is intentionally kept open-ended so
  // future bulk operations (e.g. enable/disable) can stack onto the same
  // endpoint without changing the request shape callers already depend on.
  bulkUpdate: z.object({
    ids: z.array(uuid).min(1).max(1000),
    delete: z.boolean().optional(),
  }),
};

export const WorkflowStepConfigSchemas = {
  sendEmail: z.object({
    templateId: uuid,
    recipient: z
      .object({
        type: z.enum(['CONTACT', 'CUSTOM']),
        customEmail: email.optional(),
      })
      .refine(
        data => {
          // If type is CUSTOM, customEmail must be provided
          if (data.type === 'CUSTOM') {
            return !!data.customEmail;
          }
          return true;
        },
        {
          message: 'Custom email is required when recipient type is CUSTOM',
        },
      )
      .optional(),
  }),
  // Plunk Lite: a wait for a duration, or until a date and time in a time zone (dateWait.ts)
  delay: z.union([
    z
      .object({
        amount: z.number().positive(),
        unit: z.enum(['minutes', 'hours', 'days']),
      })
      .refine(
        data => {
          // Max 365 days
          const maxMinutes = 365 * 24 * 60;
          const maxHours = 365 * 24;
          const maxDays = 365;

          if (data.unit === 'minutes') return data.amount <= maxMinutes;
          if (data.unit === 'hours') return data.amount <= maxHours;
          if (data.unit === 'days') return data.amount <= maxDays;
          return true;
        },
        {
          message: 'Delay cannot exceed 365 days',
        },
      ),
    z
      .object({
        until: z.string(),
        timezone: z.string(),
        ifLate: z.enum(DATE_WAIT_IF_LATE).default('skip'),
        spreadMinutes: z.number().int().min(0).max(DATE_WAIT_MAX_SPREAD_MINUTES).optional(),
      })
      .strict()
      .superRefine((data, ctx) => {
        const problem = dateWaitProblem(data);
        if (problem) ctx.addIssue({code: 'custom', message: problem});
      }),
  ]),
  waitForEvent: z.object({
    // "execution": count only emails this execution sent, for the events canScopeWaitToExecution accepts
    scope: z.enum(['contact', 'execution']).optional(),
    eventName: z.string().min(1),
    // 0 or omitted waits with no time limit
    timeout: z.number().nonnegative().max(31536000, 'Timeout cannot exceed 365 days (31,536,000 seconds)').optional(),
  }),
  condition: z.union([
    // Legacy binary condition (if/else)
    z.object({
      field: z.string().min(1),
      operator: z.enum([
        'equals',
        'notEquals',
        'contains',
        'notContains',
        'greaterThan',
        'lessThan',
        'greaterThanOrEqual',
        'lessThanOrEqual',
        'exists',
        'notExists',
      ]),
      value: z.any().optional(),
    }),
    // Multi-branch condition (switch/case)
    z.object({
      mode: z.literal('multi'),
      field: z.string().min(1),
      branches: z
        .array(
          z.object({
            id: z.string().min(1),
            name: z.string().min(1),
            operator: z.enum([
              'equals',
              'notEquals',
              'contains',
              'notContains',
              'greaterThan',
              'lessThan',
              'greaterThanOrEqual',
              'lessThanOrEqual',
              'exists',
              'notExists',
            ]),
            value: z.any().optional(),
          }),
        )
        .min(1)
        .max(20),
    }),
  ]),
  webhook: z.object({
    url: z
      .string()
      // Counted as webhookOriginIsLiteral counts, in UTF-16 units: `.max()` counts an emoji as one
      // character, and a URL it let through would skip that check
      .refine(url => url.length <= WEBHOOK_URL_MAX, 'A webhook URL can have at most 2,048 characters')
      .refine(isUrl, 'Invalid URL')
      .refine(webhookOriginIsLiteral, {message: 'A webhook URL can only have variables after its host'}),
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('POST'),
    // Plunk Lite: the count before the values -- zod checks every value of a record and keeps a
    // problem for each one that fails
    headers: z
      .record(z.string(), z.unknown())
      .refine(headers => Object.keys(headers).length <= WEBHOOK_HEADERS_MAX, {
        message: `A webhook step can have at most ${WEBHOOK_HEADERS_MAX} headers`,
      })
      .pipe(z.record(z.string(), z.string()))
      .optional(),
    body: jsonSchema.optional(),
  }),
  updateContact: z
    .object({
      updates: z.record(z.string(), z.any()).optional(),
      subscriptionAction: z.enum(['none', 'subscribe', 'unsubscribe']).optional(),
      /** Static segments to add the contact to and remove it from, by id */
      segments: z
        .object({
          add: z.array(uuid).max(WORKFLOW_SEGMENT_CHANGES_MAX).default([]),
          remove: z.array(uuid).max(WORKFLOW_SEGMENT_CHANGES_MAX).default([]),
        })
        .refine(value => !value.add.some(id => value.remove.includes(id)), {
          message: 'A segment cannot be both added and removed',
        })
        .optional(),
    })
    .refine(
      value =>
        (value.updates && Object.keys(value.updates).length > 0) ||
        (value.subscriptionAction && value.subscriptionAction !== 'none') ||
        (value.segments && value.segments.add.length + value.segments.remove.length > 0),
      {message: 'Provide at least one field to update, a subscription action or a segment change'},
    ),
};

export const DomainSchemas = {
  create: z.object({
    projectId: uuid,
    domain: z
      .string()
      .transform(normalizeDomain)
      .pipe(z.string().min(3, 'Enter a domain').max(253, 'A domain can have at most 253 characters'))
      .refine(
        value => {
          // Basic domain validation regex
          const domainRegex = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/i;
          return domainRegex.test(value);
        },
        {
          message: 'Invalid domain format',
        },
      ),
  }),
  projectId: z.object({
    projectId: uuid,
  }),
};

/** Plunk Lite: the segments a campaign leaves out */
const campaignExcludedSegments = z.array(uuid).max(CAMPAIGN_EXCLUDED_SEGMENTS_MAX).optional();

export const CampaignSchemas = {
  create: z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    subject: z.string().min(1),
    body: z.string().min(1),
    from: email,
    fromName: z.string().max(100).nullish(),
    replyTo: email.nullish(),
    type: z.nativeEnum(TemplateType).default(TemplateType.MARKETING),
    audienceType: z.nativeEnum(CampaignAudienceType),
    audienceCondition: filterConditionSchema.optional(),
    segmentId: uuid.optional(),
    excludedSegmentIds: campaignExcludedSegments,
    // Plunk Lite: the opt-out topic, a static segment (TRANSACTIONAL campaigns only)
    optOutSegmentId: uuid.nullish(),
  }),
  schedule: z.object({
    scheduledFor: z.string(),
  }),
  update: z.object({
    name: z.string().optional(),
    description: z.string().optional(),
    subject: z.string().optional(),
    body: z.string().optional(),
    from: z.string().optional(),
    fromName: z.string().max(100).nullish(),
    replyTo: email.nullish(),
    type: z.nativeEnum(TemplateType).optional(),
    audienceType: z.nativeEnum(CampaignAudienceType).optional(),
    audienceCondition: filterConditionSchema.optional(),
    segmentId: z.string().optional(),
    excludedSegmentIds: campaignExcludedSegments,
    // Plunk Lite: the opt-out topic, a static segment (TRANSACTIONAL campaigns only); null removes it
    optOutSegmentId: uuid.nullish(),
  }),
  sendTest: z.object({
    email,
  }),
  // Bulk operation payload for POST /campaigns/bulk-update.
  //
  // Two modes, and exactly one of them per request:
  // - `delete: true` bulk-deletes (drafts only, enforced server-side).
  // - `archived: true | false` archives or restores the selection.
  // Mirrors `TemplateSchemas.bulkUpdate` and stays open-ended so further bulk
  // operations can stack onto the same endpoint without changing the request shape
  // callers already depend on. The mutual exclusion is enforced in
  // CampaignService.bulkUpdate rather than here, so it comes back in the same error
  // envelope as the ownership and status guards.
  bulkUpdate: z.object({
    ids: z.array(uuid).min(1).max(1000),
    delete: z.boolean().optional(),
    archived: z.boolean().optional(),
  }),
} as const;

/** Plunk Lite: a `segments` field or entry that names none: `null` or a blank string, as from an empty form field */
const isEmptySegmentEntry = (entry: unknown) => entry === null || (typeof entry === 'string' && entry.trim() === '');

/**
 * Plunk Lite: the static segments a /v1 request adds its contacts to, by id, each with its place in
 * the request so an error names the entry sent. `null`, a blank string and empty entries name none;
 * any other entry must be a UUID. Up to REQUEST_SEGMENTS_MAX entries, empty ones included.
 */
const requestSegments = z.preprocess(
  value =>
    Array.isArray(value)
      ? value.map(entry => (isEmptySegmentEntry(entry) ? null : entry))
      : isEmptySegmentEntry(value)
        ? undefined
        : value,
  z
    .array(uuid.nullable())
    .max(REQUEST_SEGMENTS_MAX)
    .optional()
    .transform((entries): RequestedSegment[] =>
      (entries ?? []).flatMap((id, index) => (id === null ? [] : [{id, index}])),
    ),
);

export const ActionSchemas = {
  track: z.object({
    event: z
      .string()
      .min(1)
      .max(EVENT_NAME_MAX)
      // No control characters: line breaks would split logs, and Postgres cannot store \u0000
      .regex(/^[^\x00-\x1f\x7f]+$/, 'Event name contains invalid characters')
      .refine(text => storableText(text), 'Event name contains invalid characters'),
    email,
    subscribed: z.boolean().optional(),
    data: boundedJson(TRACK_DATA_MAX_BYTES, TRACK_DATA_MAX_DEPTH).optional(),
    /** Plunk Lite: static segments to add the contact to, by id (naming one needs the secret key) */
    segments: requestSegments,
  }),
  send: z
    .object({
      to: z.union(
        [
          email, // Simple email string (backward compatible)
          z.object({
            // Object with name and email
            name: recipientName.optional(),
            email: email,
          }),
          z
            .array(
              z.union([
                email, // Array of email strings
                z.object({
                  // Array of objects with name and email
                  name: recipientName.optional(),
                  email: email,
                }),
              ]),
            )
            .min(1)
            .max(SEND_MAX_RECIPIENTS),
        ],
        {
          // A union fails with just "Invalid input": say so when the list is only too long
          error: issue =>
            issue.code === 'invalid_union' && Array.isArray(issue.input) && issue.input.length > SEND_MAX_RECIPIENTS
              ? `At most ${SEND_MAX_RECIPIENTS} recipients`
              : undefined,
        },
      ),
      subject: z.string().min(1).max(998).regex(/^[^\r\n]*$/, 'Subject contains invalid characters').optional(),
      body: z.string().min(1).optional(),
      template: uuid.optional(),
      subscribed: z.boolean().optional(),
      name: z.string().optional(),
      from: z
        .union(
          [
            email, // Simple email string (backward compatible)
            z.object({
              // Object with name and email
              name: z.string().regex(/^[^\r\n]*$/, 'Name contains invalid characters').optional(),
              email: email,
            }),
          ],
          {
            error: issue =>
              issue.code === 'invalid_union'
                ? 'Invalid "from" field. Expected a valid email string (e.g., "hello@example.com") or an object with an email field and optional name (e.g., {email: "hello@example.com", name: "My App"})'
                : undefined,
          },
        )
        .optional(),
      reply: email.optional(),
      headers: z
        .record(
          z.string().regex(/^[^\r\n]+$/, 'Header key contains invalid characters'),
          z.string().max(998).regex(/^[^\r\n]*$/, 'Header value contains invalid characters'),
          {error: issue => (issue.code === 'invalid_key' ? 'Header key contains invalid characters' : undefined)},
        )
        .optional(),
      data: boundedJson(TRACK_DATA_MAX_BYTES, TRACK_DATA_MAX_DEPTH).optional(),
      /** Plunk Lite: static segments to add each recipient sent to to, by id */
      segments: requestSegments,
      attachments: z
        .array(
          z
            .object({
              filename: z.string().min(1).max(255).regex(/^[^\r\n"]+$/, 'Filename contains invalid characters'),
              content: z.string().min(1), // Base64 encoded file content
              // Goes verbatim into the part's Content-Type header, so a line break would inject headers
              contentType: z
                .string()
                .min(1)
                .max(255)
                .regex(/^[^\x00-\x1f\x7f]+$/, 'Content type contains invalid characters'),
              contentId: z
                .string()
                .min(1)
                .max(255)
                .regex(/^[^<>\r\n]+$/, 'Content ID cannot contain <, >, \\r, or \\n')
                .optional(),
              disposition: z.enum(['attachment', 'inline']).default('attachment'),
            })
            .refine(data => data.disposition !== 'inline' || !!data.contentId, {
              message: 'Content ID is required when disposition is inline',
              path: ['contentId'],
            }),
        )
        .max(Number(process.env['MAX_ATTACHMENTS_COUNT'] ?? 10))
        .optional(),
    })
    .superRefine((data, ctx) => {
      // Validate that either template or subject+body are provided
      if (!data.template && !(data.subject && data.body)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Either template ID or both subject and body are required',
          path: ['template'],
        });
      }

      // Validate total attachment size
      if (data.attachments && data.attachments.length > 0) {
        const maxSizeMb = Number(process.env['MAX_ATTACHMENT_SIZE_MB'] ?? 10);
        const maxBase64Length = Math.floor((maxSizeMb * 1024 * 1024 * 4) / 3);
        const totalBase64Length = data.attachments.reduce((sum, att) => sum + att.content.length, 0);
        if (totalBase64Length > maxBase64Length) {
          ctx.addIssue({
            code: 'custom',
            message: `Total attachment size must not exceed ${maxSizeMb}MB`,
            path: ['attachments'],
          });
        }
      }
    }),
  verify: z.object({
    email,
  }),
} as const;

/** Plunk Lite: POST /events/track, with the same limits on the event as /v1/track */
export const EventSchemas = {
  track: z.object({
    name: ActionSchemas.track.shape.event,
    contactId: uuid,
    emailId: uuid.optional(),
    data: boundedJson(TRACK_DATA_MAX_BYTES, TRACK_DATA_MAX_DEPTH).optional(),
  }),
};

const WHOLE_NUMBER = 'Enter a whole number above 0';
const billingLimit = z.coerce.number<string | number>(WHOLE_NUMBER).int(WHOLE_NUMBER).positive(WHOLE_NUMBER).nullable();

export const BillingLimitSchemas = {
  update: z.object({
    workflows: billingLimit,
    campaigns: billingLimit,
    transactional: billingLimit,
    inbound: billingLimit,
  }),
} as const;

export const MembershipSchemas = {
  addMember: z.object({
    email,
    role: z.enum(['ADMIN', 'MEMBER']).default('MEMBER'),
  }),
  updateRole: z.object({
    role: z.enum(['ADMIN', 'MEMBER']),
  }),
} as const;

/**
 * A project's brand as sent to the API: any object, which the API then reads through
 * toProjectBrand's allowlist, keeping only known fonts, colours and widths.
 */
export const BrandSchemas = {
  update: z.custom<Partial<ProjectBrand>>(
    value => typeof value === 'object' && value !== null && !Array.isArray(value),
    'The brand must be an object',
  ),
} as const;

/**
 * A project's own unsubscribe footers as sent to the API: any object, which the API then checks
 * with toProjectFooters, answering 400 with the reasons for anything it cannot keep.
 */
export const FooterSchemas = {
  update: z.custom<ProjectFooters>(
    value => typeof value === 'object' && value !== null && !Array.isArray(value),
    'The footers must be an object',
  ),
} as const;

/** A project's double opt-in (Plunk Lite): the texts are checked by toOptInTexts, with their reasons */
export const OptInSchemas = {
  update: z.object({
    enabled: z.boolean(),
    fromEmail: z.string().max(320).nullable(),
    fromName: z.string().max(100).nullable(),
    texts: z.custom<OptInTexts>(
      value => typeof value === 'object' && value !== null && !Array.isArray(value),
      'The texts must be an object',
    ),
    // Required, so a request without them never removes the logo; toOptInLogo checks them, with its reasons
    logoUrl: z.string().max(OPT_IN_LOGO_URL_MAX).nullable(),
    logoWidth: z.number().nullable(),
  }),
  /** The link's token, sent by the confirmation page in the body rather than the path */
  token: z.object({token: z.string().max(200)}),
} as const;

/** How many addresses a project's failure alerts can go to (Plunk Lite) */
export const ALERT_RECIPIENTS_MAX = 10;

/** How many failing sources the dashboard reads at once, and so can mark reviewed (Plunk Lite) */
export const FAILURE_ALERTS_OPEN_MAX = 20;

/**
 * How long SES can still be trying to deliver a campaign's email (Plunk Lite). Measured once: it
 * gave up on a mailbox after 14 hours.
 */
export const NOT_DELIVERED_AFTER_MS = 24 * 60 * 60 * 1000;

const NOTICE_KINDS = ['project', 'brake', 'security', 'domain', 'sns', 'ses', 'aws', 'redis', 'delivery'];

/**
 * Alert sources that report a condition rather than a failure, by the kind their key starts with:
 * the project disabled, a campaign or workflow stopped for its bounces, sending reputation, domains,
 * the SES event pipeline, the SES account itself (a sending quota, a pause), the AWS account's
 * alarms, the installation's Redis running out of memory and a campaign that delivered too little
 * (Plunk Lite)
 */
export const isFailureNotice = (sourceKey: string) => NOTICE_KINDS.includes(sourceKey.split(':')[0]!);

export const AlertSchemas = {
  // An empty list turns the alert emails off; the dashboard banner stays.
  settings: z.object({
    recipients: z
      .array(z.string().trim().toLowerCase().email())
      .max(ALERT_RECIPIENTS_MAX, `At most ${ALERT_RECIPIENTS_MAX} addresses`),
    fromEmail: z.string().trim().toLowerCase().email().optional(),
    fromName: z.string().trim().max(100).optional(),
  }),
  // The failures the banner showed, each with the last failure it saw
  review: z.object({
    seen: z
      .array(z.object({id: uuid, lastAt: z.string().datetime()}))
      .min(1)
      .max(FAILURE_ALERTS_OPEN_MAX),
  }),
} as const;

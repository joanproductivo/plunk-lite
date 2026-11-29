import {EmailSourceType} from '@plunk/db';
import type {SubscriptionChangeReason} from '@plunk/types';
import signale from 'signale';

import {prisma} from '../database/prisma.js';
import {normalizeEmail} from '../utils/emailAddress.js';

import {ContactService} from './ContactService.js';
import {EventService} from './EventService.js';
import {FailureAlertService} from './FailureAlertService.js';
import {isChosenSubscription, ON_THE_LIST} from './SesEventMatch.js';
import {SuppressionService} from './SuppressionService.js';

// In a row, in separate emails: a full mailbox can recover, and with a small list losing someone
// costs more than a few more attempts, which SES leaves out of the reputation anyway
const BOUNCES_TO_SUPPRESS = 5;
const MIN_SPAN_MS = 7 * 24 * 60 * 60 * 1000;
// The others are about the email, not the mailbox: too large, its content or attachment refused
const SUBTYPES_THAT_COUNT = ['General', 'MailboxFull'];
// A provider blocking the sender may well read as `General` too, and must not take a whole list off
// with it. Over a week, not a day: a block lasts, and a day's window would let as many go every day.
const BRAKE_SUPPRESSIONS = 20;
// A mailbox that was full every time, of someone who never received anything and is neither subscribed
// nor snoozed, is hardly a block, and losing it costs little: these go on past that. Under a hundred
// full mailboxes were seen in a week; the rest is margin, not measured. Still a limit, as a provider
// might word a block as a full mailbox.
const BRAKE_FULL_MAILBOXES = 200;
const BRAKE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
// The latest ones are what can count, and the query needs a bound. An address with more of them
// than this, of subtypes that do not count, only gets suppressed later.
const EVENTS_READ = 200;

interface SoftBounceData {
  bounceSubType?: unknown;
  softBounceAddress?: unknown;
  occurredAt?: unknown;
}

/**
 * Plunk Lite: stops mailing an address that only bounces temporarily. Anything that shows the
 * address works starts the count again.
 */
export class SoftBounceService {
  /** Called once the event of a soft bounce of the contact's own address is tracked */
  public static async afterSoftBounce(projectId: string, contactId: string, emailId: string): Promise<void> {
    const contact = await prisma.contact.findUnique({
      where: {id: contactId},
      select: {email: true, subscribed: true, snoozedUntil: true},
    });
    if (!contact || (await SuppressionService.find(projectId, contact.email))) {
      return;
    }

    const cut = await this.reachedTheCut(contactId, contact.email);
    if (!cut) {
      return;
    }

    // Someone not ON_THE_LIST. Anyone on it stays under the lower limit: an imported subscriber has no
    // history here, so their full mailbox reads as one that never received anything.
    const offTheList = !contact.subscribed && !contact.snoozedUntil;
    const limit = cut === 'full' && offTheList ? BRAKE_FULL_MAILBOXES : BRAKE_SUPPRESSIONS;
    if ((await this.suppressedLately(projectId)) >= limit) {
      signale.warn(`[SOFT-BOUNCE] Project ${projectId} reached ${limit} suppressions this week: holding`);
      await FailureAlertService.recordSoftBounceBrake(projectId, BRAKE_SUPPRESSIONS, BRAKE_FULL_MAILBOXES);
      return;
    }

    const unsubscribed = await prisma.$transaction(async tx => {
      await SuppressionService.record(tx, projectId, [contact.email], 'SOFT_BOUNCE', emailId);
      const flipped = await tx.contact.updateMany({
        where: {id: contactId, AND: [ON_THE_LIST]},
        data: {subscribed: false, snoozedUntil: null},
      });
      return flipped.count === 1;
    });
    signale.warn(`[SOFT-BOUNCE] ${contact.email} suppressed after repeated temporary bounces`);
    await FailureAlertService.recordSoftBounceSuppression(projectId, contact.email);

    if (!unsubscribed) {
      return;
    }
    try {
      await EventService.trackEvent(projectId, 'contact.unsubscribed', contactId, emailId, {
        reason: 'soft_bounce' satisfies SubscriptionChangeReason,
      });
    } finally {
      const email = await prisma.email.findUnique({where: {id: emailId}, select: {campaignId: true}});
      if (email?.campaignId) {
        await ContactService.recordCampaignUnsubscribe(emailId, email.campaignId);
      }
    }
  }

  /**
   * Lifted ones count too, or lifting a provider's block would make room for as many more of them.
   * One suppressed before the window and lifted within it counts as well: the brake holds a little
   * longer, which only delays a dead mailbox.
   */
  private static async suppressedLately(projectId: string): Promise<number> {
    const since = new Date(Date.now() - BRAKE_WINDOW_MS);
    const [suppressed, lifted] = await Promise.all([
      prisma.plunkLiteSuppression.count({where: {projectId, reason: 'SOFT_BOUNCE', createdAt: {gt: since}}}),
      prisma.event.count({
        where: {
          projectId,
          name: 'contact.suppression_lifted',
          createdAt: {gt: since},
          data: {path: ['reason'], equals: 'SOFT_BOUNCE'},
        },
      }),
    ]);
    return suppressed + lifted;
  }

  /**
   * Whether the address bounced enough to be suppressed, and as what: `full` when the mailbox was
   * full every time and no email of the contact ever arrived, `other` for the rest.
   */
  private static async reachedTheCut(contactId: string, address: string): Promise<'full' | 'other' | null> {
    const {since, reached} = await this.countsSince(contactId);
    const events = await prisma.event.findMany({
      where: {contactId, name: 'email.softbounce'},
      select: {
        emailId: true,
        data: true,
        createdAt: true,
        email: {select: {deliveredAt: true, openedAt: true, clickedAt: true}},
      },
      orderBy: {createdAt: 'desc'},
      take: EVENTS_READ,
    });

    const emails = new Set<string>();
    let onlyFull = true;
    let first = Infinity;
    let last = -Infinity;
    for (const event of events) {
      const data = (event.data ?? {}) as SoftBounceData;
      // One taken back from the dead-letter queue is stamped when it was, and says when it happened
      const time = typeof data.occurredAt === 'string' ? Date.parse(data.occurredAt) : event.createdAt.getTime();
      if (
        !event.emailId ||
        // It reached the mailbox and then "bounced": an autoresponder, as SES reports some of them
        event.email?.deliveredAt ||
        event.email?.openedAt ||
        event.email?.clickedAt ||
        !Number.isFinite(time) ||
        time <= since ||
        typeof data.softBounceAddress !== 'string' ||
        normalizeEmail(data.softBounceAddress) !== normalizeEmail(address)
      ) {
        continue;
      }
      if (data.bounceSubType !== 'MailboxFull') {
        onlyFull = false;
      }
      if (typeof data.bounceSubType !== 'string' || !SUBTYPES_THAT_COUNT.includes(data.bounceSubType)) {
        continue;
      }
      emails.add(event.emailId);
      first = Math.min(first, time);
      last = Math.max(last, time);
    }

    if (emails.size < BOUNCES_TO_SUPPRESS || last - first < MIN_SPAN_MS) {
      return null;
    }
    return onlyFull && !reached ? 'full' : 'other';
  }

  /**
   * The moment the count starts from: the latest delivery, open or click of the contact's emails,
   * the contact choosing to subscribe, or their suppression being lifted. Each says the address is
   * worth trying again. The end of a snooze says nothing, as nobody chose it just then.
   *
   * `reached` says whether any of those emails was ever delivered, opened or clicked.
   */
  private static async countsSince(contactId: string): Promise<{since: number; reached: boolean}> {
    const [emails, lifted, subscribed] = await Promise.all([
      prisma.email.aggregate({
        where: {contactId, sourceType: {not: EmailSourceType.INBOUND}},
        _max: {deliveredAt: true, openedAt: true, clickedAt: true},
      }),
      prisma.event.findFirst({
        where: {contactId, name: 'contact.suppression_lifted'},
        select: {createdAt: true},
        orderBy: {createdAt: 'desc'},
      }),
      prisma.event.findMany({
        where: {contactId, name: 'contact.subscribed'},
        select: {data: true, createdAt: true},
        orderBy: {createdAt: 'desc'},
        take: 20,
      }),
    ]);

    const arrivals = [emails._max.deliveredAt, emails._max.openedAt, emails._max.clickedAt];
    const dates = [...arrivals, lifted?.createdAt, subscribed.find(isChosenSubscription)?.createdAt];
    return {
      since: Math.max(0, ...dates.map(date => date?.getTime() ?? 0)),
      reached: arrivals.some(Boolean),
    };
  }
}

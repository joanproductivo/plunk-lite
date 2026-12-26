import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  IconSpinner,
  Input,
  Label,
  Switch,
} from '@plunk/ui';
import type {Contact} from '@plunk/db';
import {
  contactStatus,
  type ContactSuppression,
  type OptInRequestInfo,
  type SuppressionLift,
  type SuppressionReason,
} from '@plunk/types';
import {AnimatePresence, motion} from 'framer-motion';
import {ArrowLeft, Check, Copy, Database, ExternalLink, MailCheck, Save, Settings, Trash2} from 'lucide-react';
import Link from 'next/link';
import {NextSeo} from 'next-seo';
import {useRouter} from 'next/router';
import {useState} from 'react';
import {DashboardLayout} from '../../components/DashboardLayout';
import {KeyValueEditor} from '../../components/KeyValueEditor';
import {ActivityFeed} from '../../components/ActivityFeed';
import {ContactSegmentsCard} from '../../components/contacts/ContactSegmentsCard';
import {type CustomData, customDataChanges, reservedField} from '../../lib/customData';
import {network} from '../../lib/network';
import {formatSnoozedUntil, suppressedLabel, suppressionReasonLabel} from '../../lib/contactStatus';
import {toast} from 'sonner';
import useSWR, {useSWRConfig} from 'swr';
import type {ContactSchemas} from '@plunk/shared';
import dayjs from 'dayjs';

/** What has been touched on the page and is still to be saved. Everything else shows the contact as it is. */
interface ContactDraft {
  email?: string;
  subscribed?: boolean;
  /** `saved` is the data the editor started from: a field the API adds meanwhile is not in it, so not removed */
  data?: {saved: CustomData | null; edited: CustomData | null};
}

export default function ContactDetailPage() {
  const {id} = useRouter().query;
  // Remounted for another contact, so nothing typed for one is saved on the other
  return <ContactDetail key={id as string} id={id as string | undefined} />;
}

function ContactDetail({id}: {id: string | undefined}) {
  const router = useRouter();
  const {
    data: contact,
    mutate,
    isLoading,
  } = useSWR<
    Contact & {
      suppression?: ContactSuppression<string> | null;
      // Plunk Lite: its sign-up confirmation request (double opt-in), confirmed or not
      optIn?: OptInRequestInfo<string> | null;
      pendingConfirmation?: boolean;
    }
  >(id ? `/contacts/${id}` : null);
  const {mutate: mutateKey} = useSWRConfig();

  const [draft, setDraft] = useState<ContactDraft>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const {data, ...changes} = draft;
    const dataChanges = data ? customDataChanges(data.saved, data.edited) : {};
    const hasDataChanges = Object.keys(dataChanges).length > 0;
    if (Object.keys(changes).length === 0 && !hasDataChanges) {
      toast.info('No changes to save');
      return;
    }
    const reserved = reservedField(dataChanges);
    if (reserved) {
      toast.error(`“${reserved}” is a reserved name. Give the field another one.`);
      return;
    }

    setIsSubmitting(true);
    try {
      // Plunk Lite: only what was touched. `subscribed` alone would end a pause or withdraw a
      // sign-up still to confirm, so it goes only when its switch was used.
      const updated = await network.fetch<Contact, typeof ContactSchemas.update>('PATCH', `/contacts/${id}`, {
        ...changes,
        ...(hasDataChanges ? {data: dataChanges} : {}),
      });
      toast.success('Contact updated');
      await mutate(current => current && {...current, ...updated});
      // What was typed while it was being saved is still to be saved
      setDraft(current => (current === draft ? {} : current));
      // Its data and subscription decide which dynamic segments it matches
      void mutateKey(`/contacts/${id}/segments`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Couldn’t save the contact. Try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const [showLiftDialog, setShowLiftDialog] = useState(false);
  // Kept from when the dialog opened: its text must not change as it closes, once the row is gone
  const [liftReason, setLiftReason] = useState<SuppressionReason>('BOUNCE');

  const handleLiftSuppression = async () => {
    try {
      const {lifted, ses} = await network.fetch<SuppressionLift>('DELETE', `/contacts/${id}/suppression`);
      if (!lifted) {
        toast.info('This suppression was already removed.');
      } else if (ses === 'not_allowed') {
        toast.warning(
          'Removed here, but not at SES: its IAM policy lacks ses:DeleteSuppressedDestination. If SES still blocks this address, the next email suppresses it again.',
        );
      } else {
        toast.success('Suppression removed. The contact can be subscribed again.');
      }
      void mutate();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Couldn’t remove the suppression. Try again.');
    }
  };

  const handleDelete = async () => {
    try {
      await network.fetch('DELETE', `/contacts/${id}`);
      toast.success('Contact deleted');
      void router.push('/contacts');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Couldn’t delete the contact. Try again.');
    }
  };

  const copyToClipboard = async (text: string, label: string, copyId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(copyId);
      setTimeout(() => setCopiedId(null), 2000);
      toast.success(`${label} copied to clipboard`);
    } catch {
      toast.error('Couldn’t copy to your clipboard.');
    }
  };

  if (isLoading) {
    return (
      <DashboardLayout>
        <div className="flex items-center justify-center py-12">
          <IconSpinner />
        </div>
      </DashboardLayout>
    );
  }

  if (!contact) {
    return (
      <DashboardLayout>
        <div className="text-center py-12">
          <h3 className="text-lg font-medium text-neutral-900 mb-2">Contact not found</h3>
          <p className="text-neutral-500 mb-6">
            The contact you&apos;re looking for doesn&apos;t exist or has been deleted.
          </p>
          <Button asChild>
            <Link href="/contacts">
              <ArrowLeft className="h-4 w-4" />
              Back to contacts
            </Link>
          </Button>
        </div>
      </DashboardLayout>
    );
  }

  const status = contactStatus(contact);
  const {email = contact.email, subscribed = contact.subscribed} = draft;
  const savedData = draft.data ? draft.data.saved : (contact.data as CustomData | null);

  return (
    <>
      <NextSeo title={contact.email} />
      <DashboardLayout>
        <div className="space-y-6">
          {/* Header */}
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3 sm:gap-4 min-w-0">
              <Button asChild variant="outline" size="sm">
                <Link href="/contacts"><ArrowLeft className="h-4 w-4" /></Link>
              </Button>
              <div className="min-w-0">
                <h1 className="text-2xl sm:text-3xl font-bold text-neutral-900 truncate">{contact.email}</h1>
                {/*
                  A snoozed contact is `subscribed = false`, so without the date this header
                  would report a temporary pause as a lost subscriber. The return date is the
                  one thing an operator looking at a snoozed contact wants to know, so it goes
                  in the most prominent slot on the page rather than in the form below.
                */}
                <p className="mt-1">
                  <span
                    className={`inline-flex items-center px-2 sm:px-2.5 py-0.5 rounded-full text-xs font-medium ${
                      status === 'subscribed'
                        ? 'bg-green-100 text-green-800'
                        : status === 'snoozed'
                          ? 'bg-neutral-100 text-neutral-700'
                          : status === 'pending'
                            ? 'bg-amber-100 text-amber-900'
                            : 'bg-red-100 text-red-800'
                    }`}
                  >
                    {contact.suppression
                      ? suppressedLabel(contact.suppression.reason)
                      : status === 'snoozed'
                        ? `Snoozed until ${formatSnoozedUntil(contact.snoozedUntil)}`
                        : status === 'subscribed'
                          ? 'Subscribed'
                          : status === 'pending'
                            ? 'Pending confirmation'
                            : 'Unsubscribed'}
                  </span>
                </p>
              </div>
            </div>
            <Button variant="destructive" onClick={() => setShowDeleteDialog(true)} className="flex-shrink-0">
              <Trash2 className="h-4 w-4" />
              <span className="hidden sm:inline">Delete contact</span>
            </Button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Edit Form */}
            <div className="lg:col-span-2 space-y-6">
              <Card>
                <CardHeader>
                  <CardTitle>Contact information</CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleSubmit} className="space-y-4">
                    <div>
                      <Label htmlFor="email">Email address</Label>
                      <Input
                        id="email"
                        type="email"
                        value={email}
                        onChange={e => setDraft(current => ({...current, email: e.target.value}))}
                        required
                        placeholder="contact@example.com"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <Label htmlFor="subscribed" className="font-medium cursor-pointer">
                          Subscribed to emails
                        </Label>
                        <p className="text-xs text-neutral-500 mt-0.5">
                          {contact.suppression
                            ? 'Nothing is sent to this address while it is suppressed'
                            : subscribed
                              ? 'Receives emails from campaigns and workflows'
                              : status === 'snoozed'
                                ? // Saying only "will not receive emails" would hide the fact that
                                  // this reverses itself, and that turning the switch on here is
                                  // what ends it early.
                                  `Snoozed — resumes automatically on ${formatSnoozedUntil(contact.snoozedUntil)}`
                                : status === 'pending'
                                  ? 'Waiting for the contact to confirm its sign-up'
                                  : 'Will not receive emails'}
                        </p>
                      </div>
                      <Switch
                        id="subscribed"
                        checked={subscribed}
                        onCheckedChange={checked => setDraft(current => ({...current, subscribed: checked}))}
                      />
                    </div>

                    {contact?.suppression && (
                      // Without it, the switch above would just fail on save with no way out
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                        <p className="font-medium">
                          Suppressed after{' '}
                          {contact.suppression.reason === 'SOFT_BOUNCE'
                            ? 'repeated temporary bounces'
                            : `a ${suppressionReasonLabel(contact.suppression.reason)}`}{' '}
                          on{' '}
                          {dayjs(contact.suppression.createdAt).format('D MMM YYYY')}
                        </p>
                        <p className="mt-1 text-xs text-amber-800">
                          Nothing is sent to this address, and it can’t be subscribed until the suppression is removed.
                          {contact.suppression.reason !== 'SOFT_BOUNCE' &&
                            ' Removing it also takes the address off SES’s suppression list, shared by the whole account.'}
                        </p>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="mt-3"
                          onClick={() => {
                            setLiftReason(contact.suppression!.reason);
                            setShowLiftDialog(true);
                          }}
                        >
                          Remove suppression
                        </Button>
                      </div>
                    )}

                    {contact?.optIn &&
                      (status === 'pending' || (contact.optIn.confirmedAt && !contact.optIn.withdrawnAt)) && (
                        // Plunk Lite: a sign-up through the double opt-in, waiting for its link or confirmed
                        <div
                          className={`rounded-lg border px-4 py-3 text-sm ${
                            contact.optIn.confirmedAt
                              ? 'border-neutral-200 bg-neutral-50 text-neutral-700'
                              : 'border-amber-200 bg-amber-50 text-amber-900'
                          }`}
                        >
                          {contact.optIn.confirmedAt ? (
                            <p>
                              Confirmed its sign-up on {dayjs(contact.optIn.confirmedAt).format('D MMM YYYY, HH:mm')}
                            </p>
                          ) : (
                            <>
                              <p className="font-medium">
                                Waiting for confirmation since {dayjs(contact.optIn.createdAt).format('D MMM YYYY')}
                              </p>
                              <p className="mt-1 text-xs text-amber-800">
                                {contact.optIn.lastSentAt
                                  ? `Last confirmation email sent on ${dayjs(contact.optIn.lastSentAt).format('D MMM YYYY, HH:mm')}. `
                                  : 'No confirmation email went out for the last sign-up. '}
                                It is subscribed when it clicks the link in that email; switching it on above subscribes
                                it now.
                              </p>
                            </>
                          )}
                        </div>
                      )}

                    <div>
                      <KeyValueEditor
                        // Starts over when the contact's data changes, unless it is being edited
                        key={JSON.stringify(savedData)}
                        initialData={savedData}
                        onChange={edited =>
                          setDraft(current => ({...current, data: {saved: current.data?.saved ?? savedData, edited}}))
                        }
                      />
                    </div>

                    <Button type="submit" disabled={isSubmitting}>
                      <Save className="h-4 w-4" />
                      {isSubmitting ? 'Saving…' : 'Save Changes'}
                    </Button>
                  </form>
                </CardContent>
              </Card>

              {/* Activity Feed */}
              <Card>
                <CardHeader>
                  <CardTitle>Activity</CardTitle>
                </CardHeader>
                {/* The feed brings its own row padding and day headings */}
                <CardContent className="border-t border-neutral-100 p-0">
                  <ActivityFeed contactId={id as string} />
                </CardContent>
              </Card>
            </div>

            {/* Metadata Sidebar */}
            <div className="space-y-6">
              <Card>
                <CardHeader>
                  <CardTitle>Details</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex items-start gap-3">
                    <Database className="h-5 w-5 text-neutral-500 mt-0.5 flex-shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-neutral-900">Contact ID</p>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <p className="text-xs text-neutral-500 font-mono break-all flex-1">{contact.id}</p>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(contact.id, 'Contact ID', 'contact-id')}
                          className="flex-shrink-0 text-neutral-400 hover:text-neutral-700 transition-colors"
                          aria-label="Copy contact ID"
                        >
                          <AnimatePresence mode="wait" initial={false}>
                            {copiedId === 'contact-id' ? (
                              <motion.span
                                key="copied"
                                initial={{opacity: 0, y: 4}}
                                animate={{opacity: 1, y: 0}}
                                exit={{opacity: 0, y: -4}}
                                transition={{duration: 0.15}}
                              >
                                <Check className="h-3 w-3 text-green-600" />
                              </motion.span>
                            ) : (
                              <motion.span
                                key="idle"
                                initial={{opacity: 0, y: 4}}
                                animate={{opacity: 1, y: 0}}
                                exit={{opacity: 0, y: -4}}
                                transition={{duration: 0.15}}
                              >
                                <Copy className="h-3 w-3" />
                              </motion.span>
                            )}
                          </AnimatePresence>
                        </button>
                      </div>
                    </div>
                  </div>

                  <div>
                    <p className="text-sm font-medium text-neutral-900">Created</p>
                    <div className="group relative inline-block cursor-help">
                      <p className="text-sm text-neutral-500">{dayjs(contact.createdAt).fromNow()}</p>
                      <div className="hidden group-hover:block absolute z-10 w-48 p-2 bg-neutral-900 text-white text-xs rounded shadow-md bottom-full left-0 mb-1 whitespace-nowrap">
                        {dayjs(contact.createdAt).format('DD MMMM YYYY, hh:mm')}
                      </div>
                    </div>
                  </div>

                  <div>
                    <p className="text-sm font-medium text-neutral-900">Last updated</p>
                    <div className="group relative inline-block cursor-help">
                      <p className="text-sm text-neutral-500">{dayjs(contact.updatedAt).fromNow()}</p>
                      <div className="hidden group-hover:block absolute z-10 w-48 p-2 bg-neutral-900 text-white text-xs rounded shadow-md bottom-full left-0 mb-1 whitespace-nowrap">
                        {dayjs(contact.updatedAt).format('DD MMMM YYYY, hh:mm')}
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <ContactSegmentsCard contactId={contact.id} email={contact.email} />

              {/* Public Links Card */}
              <Card>
                <CardHeader>
                  <CardTitle>Public links</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-neutral-700">Subscribe page</p>
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1 justify-start text-xs"
                        onClick={() => window.open(`${window.location.origin}/subscribe/${contact.id}`, '_blank')}
                      >
                        <ExternalLink className="h-3 w-3" />
                        Open
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="overflow-hidden"
                        onClick={() =>
                          copyToClipboard(
                            `${window.location.origin}/subscribe/${contact.id}`,
                            'Subscribe link',
                            'subscribe',
                          )
                        }
                      >
                        <AnimatePresence mode="wait" initial={false}>
                          {copiedId === 'subscribe' ? (
                            <motion.span
                              key="copied"
                              initial={{opacity: 0, y: 4}}
                              animate={{opacity: 1, y: 0}}
                              exit={{opacity: 0, y: -4}}
                              transition={{duration: 0.15}}
                            >
                              <Check className="h-3 w-3 text-green-600" />
                            </motion.span>
                          ) : (
                            <motion.span
                              key="idle"
                              initial={{opacity: 0, y: 4}}
                              animate={{opacity: 1, y: 0}}
                              exit={{opacity: 0, y: -4}}
                              transition={{duration: 0.15}}
                            >
                              <Copy className="h-3 w-3" />
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-medium text-neutral-700">Unsubscribe page</p>
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1 justify-start text-xs"
                        onClick={() => window.open(`${window.location.origin}/unsubscribe/${contact.id}`, '_blank')}
                      >
                        <ExternalLink className="h-3 w-3" />
                        Open
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="overflow-hidden"
                        onClick={() =>
                          copyToClipboard(
                            `${window.location.origin}/unsubscribe/${contact.id}`,
                            'Unsubscribe link',
                            'unsubscribe',
                          )
                        }
                      >
                        <AnimatePresence mode="wait" initial={false}>
                          {copiedId === 'unsubscribe' ? (
                            <motion.span
                              key="copied"
                              initial={{opacity: 0, y: 4}}
                              animate={{opacity: 1, y: 0}}
                              exit={{opacity: 0, y: -4}}
                              transition={{duration: 0.15}}
                            >
                              <Check className="h-3 w-3 text-green-600" />
                            </motion.span>
                          ) : (
                            <motion.span
                              key="idle"
                              initial={{opacity: 0, y: 4}}
                              animate={{opacity: 1, y: 0}}
                              exit={{opacity: 0, y: -4}}
                              transition={{duration: 0.15}}
                            >
                              <Copy className="h-3 w-3" />
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-medium text-neutral-700">Manage preferences</p>
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1 justify-start text-xs"
                        onClick={() => window.open(`${window.location.origin}/manage/${contact.id}`, '_blank')}
                      >
                        <Settings className="h-3 w-3" />
                        Open
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="overflow-hidden"
                        onClick={() =>
                          copyToClipboard(
                            `${window.location.origin}/manage/${contact.id}`,
                            'Manage preferences link',
                            'manage',
                          )
                        }
                      >
                        <AnimatePresence mode="wait" initial={false}>
                          {copiedId === 'manage' ? (
                            <motion.span
                              key="copied"
                              initial={{opacity: 0, y: 4}}
                              animate={{opacity: 1, y: 0}}
                              exit={{opacity: 0, y: -4}}
                              transition={{duration: 0.15}}
                            >
                              <Check className="h-3 w-3 text-green-600" />
                            </motion.span>
                          ) : (
                            <motion.span
                              key="idle"
                              initial={{opacity: 0, y: 4}}
                              animate={{opacity: 1, y: 0}}
                              exit={{opacity: 0, y: -4}}
                              transition={{duration: 0.15}}
                            >
                              <Copy className="h-3 w-3" />
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </div>

        <ConfirmDialog
          open={showLiftDialog}
          onOpenChange={setShowLiftDialog}
          onConfirm={handleLiftSuppression}
          title={`Remove the suppression of ${contact.email}?`}
          description={
            liftReason === 'COMPLAINT'
              ? 'This address reported your email as spam. Only remove this if they asked to hear from you again: more complaints harm the reputation of the whole account.'
              : liftReason === 'SOFT_BOUNCE'
                ? 'This address kept bouncing temporarily for days, perhaps a full or abandoned mailbox. Remove this if it should work again: if not, it gets suppressed again after more bounces.'
                : 'This address bounced for good. If it still doesn’t exist, the next email bounces again. SES blocks addresses for bounces and complaints alike: if you’re not sure why this one is blocked, leave it.'
          }
          confirmText="Remove suppression"
          loadingText="Removing…"
          variant={liftReason === 'COMPLAINT' ? 'destructive' : 'default'}
          icon={MailCheck}
        />

        <ConfirmDialog
          open={showDeleteDialog}
          onOpenChange={setShowDeleteDialog}
          onConfirm={handleDelete}
          title={`Delete ${contact.email}?`}
          description="Their events and email history are deleted too. This can't be undone."
          confirmText="Delete contact"
          variant="destructive"
        />
      </DashboardLayout>
    </>
  );
}

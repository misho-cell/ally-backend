import { WHATSAPP_DEVICE, whatsappChannelOn } from './whatsappChannel.service';
import { notifiesOnlyInWhatsapp } from './whatsappConsent.service';
import { mirrorToWhatsapp } from './whatsappMirror.service';
import { randomBytes } from 'crypto';
import webpush, { PushSubscription } from 'web-push';
import { query } from '../db/postgres/client';
import { withoutAllowMarkers } from './privacyScrub';
import { duePushes, holdPush, releaseHeld } from './heldPushes.service';
import { isQuietHour, nextQuietEnd, pushTimeZone, validTimeZone } from './pushQuietHours';
import { connectedDevices, deviceKey, hasActiveConnection } from './sse.service';

const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY ?? '';
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY ?? '';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT ?? 'mailto:support@netai.guru';

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  keys: PushSubscriptionKeys;
  /**
   * Ticket 17 row 6: what the browser says it is. Optional and never a reason
   * to refuse a subscription — a device we cannot name is still a device we
   * must be able to notify. It exists because `web.push.apple.com` serves
   * macOS Safari as well as iOS, so an Apple endpoint alone could not answer
   * "did the PHONE ever register", which is the whole of row 6.
   */
  user_agent?: string;
  /**
   * Row 6, the fix: the frontend's own name for this device, so the stream it
   * opens and the subscription it stores can be recognised as the same phone.
   * Optional — the user-agent answers the same question well enough without it.
   */
  device_id?: string;
  /**
   * ROW 101's ACTUAL FIX, and it had to come from the browser.
   *
   * A subscription is only ever removed when the push service answers 404 or
   * 410, and for these rows Apple and Google never have — so when an endpoint
   * rotates on a reinstall, a browser update or a permission reset, the new
   * row appears BESIDE the old one and one notification goes to both. Account
   * 160584 reached five live endpoints for two real devices; every
   * notification arrived five times.
   *
   * The server cannot work out which row was replaced. It was worth proving
   * rather than assuming: the rule „retire the older row with the same
   * device_id" matches nothing today, because every row that duplicates
   * predates the device_id field itself. Only the browser knows, and this is
   * the browser saying so.
   *
   * SENT ONLY WHEN IT DIFFERS from the new endpoint — and checked again here,
   * because a client that sent the same value twice would be asking the server
   * to delete the row it has just written.
   */
  previous_endpoint?: string;
  /**
   * Push quiet hours (G-002): the device's own IANA time zone, so a push that
   * would ring it between 23:00 and 09:30 ITS time waits for 09:30. Optional —
   * a device that has not said is held by Tbilisi time.
   */
  time_zone?: string;
}

/** Long enough for any real UA string; a guard against an absurd one. */
const MAX_USER_AGENT_CHARS = 400;

/** #1816: where a payment push lands — the page with the plan and the token balance. */
export const PAYMENT_PUSH_URL = '/profile';

/** §100: one statement on one person's rows. */
const PUSH_DELETE_TIMEOUT_MS = 5_000;

/** A push's receipt is random and unguessable: it is the only thing the service worker holds. */
const RECEIPT_BYTES = 16;
const RECEIPT_RE = /^[0-9a-f]{32}$/u;
const RECEIPT_QUERY_TIMEOUT_MS = 3_000;

export interface NotificationPayload {
  title: string;
  body: string;
  url?: string;
  /**
   * #7724: one push's own receipt. The service worker posts it back to
   * POST /notifications/receipt when the phone receives the push and when the
   * person taps it; set per device by deliverToDevice, never by a caller.
   */
  receipt?: string;
}

export interface PushOptions {
  /**
   * #1321 (Giorgi, urgent): the device the owner asked from, for a reply to
   * their own message. While that device still has its stream open, they are
   * reading the reply there, so no device of theirs is rung for it.
   */
  readonly askedFrom?: string | null;
  /**
   * Misho, 27 Oct: a notice worth a paid WhatsApp template outside the 24 h
   * window (a question asked of the person, an introduction answered, news on
   * their goal). Everything else reaches WhatsApp only inside the window.
   */
  readonly highValue?: boolean;
  /**
   * Misho, 21 Nov: „Netai — დავალებაზე სიახლეა" with a link came to WhatsApp
   * right after the two answers it announced, and he wants it there never. A
   * notice marked so rings the app only; WhatsApp gets nothing for it.
   */
  readonly notInWhatsapp?: boolean;
  /**
   * Misho, 30 Nov: „პასუხი ყოველთვის იქ გააგზავნე საიდანაც გწერენ". The
   * answer itself, for WhatsApp, where the lock screen gets only the notice
   * („an answer came, open Netai"). WhatsApp text, not Markdown.
   */
  readonly whatsappText?: string;
}

/** What WhatsApp is sent for this push: the answer itself when there is one, else the notice. */
export function whatsappNotice(
  payload: NotificationPayload,
  whatsappText: string | undefined,
): NotificationPayload {
  const own = whatsappText?.trim() ?? '';
  return own === '' ? payload : { ...payload, title: '', body: own };
}

/** The device the owner asked from is still connected: they are reading it there. */
export function askerIsReading(
  askedFrom: string | null | undefined,
  live: ReadonlySet<string>,
): boolean {
  return typeof askedFrom === 'string' && live.has(askedFrom);
}

export async function savePushSubscription(
  userId: string,
  subscription: PushSubscriptionPayload,
): Promise<void> {
  const bounded = (value: string | undefined): string | null =>
    typeof value === 'string' && value.trim() !== ''
      ? value.trim().slice(0, MAX_USER_AGENT_CHARS)
      : null;
  await query(
    `INSERT INTO push_subscriptions
       (user_id, endpoint, p256dh, auth, user_agent, device_id, time_zone, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (endpoint) DO UPDATE
       SET user_id = EXCLUDED.user_id,
           p256dh  = EXCLUDED.p256dh,
           auth    = EXCLUDED.auth,
           -- A re-subscribe without these must not erase what we have.
           user_agent = COALESCE(EXCLUDED.user_agent, push_subscriptions.user_agent),
           device_id  = COALESCE(EXCLUDED.device_id,  push_subscriptions.device_id),
           time_zone  = COALESCE(EXCLUDED.time_zone,  push_subscriptions.time_zone),
           -- „This browser still exists." The ONLY thing that can say so is the
           -- browser itself: a push service accepts a dead address and answers
           -- „delivered", so a send proves nothing (14 days, failed = 0 on every
           -- endpoint including two that had stopped existing). Row 101.
           last_seen_at = NOW()`,
    [
      userId,
      subscription.endpoint,
      subscription.keys.p256dh,
      subscription.keys.auth,
      bounded(subscription.user_agent),
      bounded(subscription.device_id),
      validTimeZone(subscription.time_zone),
    ],
  );

  await retirePreviousEndpoint(userId, subscription);
}

/**
 * Delete the subscription this registration replaces — the one the browser
 * named, and only that one.
 *
 * THREE GUARDS, AND EACH IS A WAY THIS COULD SILENCE SOMEBODY'S PHONE.
 *
 *   * SCOPED TO THE CALLER. `previous_endpoint` is client input and endpoints
 *     are globally unique, so without `user_id = $1` anyone could post another
 *     person's endpoint and stop their notifications. With it, this is exactly
 *     the capability `DELETE /notifications/subscribe` already gives — a
 *     person removing their own device — so it needs no new permission.
 *
 *   * NEVER THE ROW JUST WRITTEN. The client omits the field when the endpoint
 *     has not changed; the server does not take its word for that. Deleting
 *     the new row would leave the person with no subscription at all, which is
 *     worse than the duplicate this exists to remove.
 *
 *   * IT RUNS AFTER THE INSERT, not before. If the insert fails, nothing has
 *     been retired, and the person keeps the subscription they had. Fail in
 *     the direction where the phone still rings.
 *
 * The endpoint is never logged (D149): an endpoint and its keys are a
 * capability to push to somebody's phone, and a log is not where that belongs.
 */
async function retirePreviousEndpoint(
  userId: string,
  subscription: PushSubscriptionPayload,
): Promise<void> {
  const previous = subscription.previous_endpoint?.trim();
  if (!previous || previous === subscription.endpoint.trim()) return;

  const result = await query(
    `DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2`,
    [userId, previous],
  );
  if ((result.rowCount ?? 0) > 0) {
    // eslint-disable-next-line no-console
    console.log(`[push] user ${userId}: retired the endpoint this registration replaces`);
  }
}

/** A provider message, never user content; bounded so one library can't flood the table. */
const MAX_DELIVERY_ERROR_CHARS = 300;

/**
 * Ticket 17 row 6: one row per attempt.
 *
 * "Was it sent or did it fail" lived only in the Railway log, so answering it
 * needed log access and nothing could be answered about last week at all. That
 * is how row 6 stayed open: the phone showed nothing, and the product could not
 * say whether anything had been sent to it.
 *
 * Best-effort by construction — a diagnostic must never be able to fail the
 * notification it is describing.
 */
async function recordDelivery(
  userId: string,
  endpoint: string,
  status: 'sent' | 'failed' | 'skipped' | 'held',
  statusCode: number | null,
  error: string | null,
  receipt: string | null = null,
): Promise<void> {
  try {
    await query(
      `INSERT INTO push_deliveries (user_id, endpoint, status, status_code, error, receipt)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        userId,
        endpoint,
        status,
        statusCode,
        error === null ? null : error.slice(0, MAX_DELIVERY_ERROR_CHARS),
        receipt,
      ],
    );
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[push] could not record delivery:', (err as Error).message);
  }
}

export async function deletePushSubscription(userId: string, endpoint: string): Promise<void> {
  await query(`DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2`, [
    userId,
    endpoint,
  ]);
}

// Log identifier for an endpoint without the endpoint itself (it embeds a
// per-device token): the push service's host says WHICH lane (APNs, FCM),
// the tail is enough to tell two devices apart.
const ENDPOINT_TAIL_CHARS = 8;

function endpointLabel(endpoint: string): string {
  let host = 'unknown-host';
  try {
    host = new URL(endpoint).host;
  } catch {
    // keep the fallback label — a malformed endpoint is itself worth seeing
  }
  return `${host}…${endpoint.slice(-ENDPOINT_TAIL_CHARS)}`;
}

/**
 * One switch back to the old rule (skip every device whenever the person has
 * any stream open). Read at call time so it means what it says the moment the
 * variable changes, without a deploy.
 */
function perDeviceOff(): boolean {
  return process.env.PUSH_PER_DEVICE === 'off';
}

/**
 * Board #859 (the founder, 4 October): a member's question reached account
 * 501, Google's push service accepted all three pushes, and his Android phone
 * showed nothing. Pushes went out at the default „normal" urgency, which an
 * Android phone saving battery may hold back for a long time. Everything we
 * push is a person waiting on the owner, so it goes out as „high". And the
 * push service's own status code is now recorded on success too, so „sent"
 * says what the service answered.
 */
const PUSH_SEND_OPTIONS: webpush.RequestOptions = { urgency: 'high' };

interface SubscriptionRow {
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  device_id: string | null;
  time_zone: string | null;
}

const SUBSCRIPTION_COLUMNS = 'endpoint, p256dh, auth, user_agent, device_id, time_zone';

/**
 * Whether the person is already watching ON THIS DEVICE — the only reason not
 * to send to it.
 *
 * A device that cannot be named keeps the old rule: any open stream means
 * somebody is here, do not interrupt them. That matters on the day this ships,
 * because every subscription stored before now has neither a device_id nor a
 * user-agent, and the alternative — treating „unknown" as away — would push to
 * the very screen the person is reading.
 */
function alreadyWatching(
  row: SubscriptionRow,
  live: ReadonlySet<string>,
  anyStreamOpen: boolean,
): boolean {
  const key = perDeviceOff() ? null : deviceKey(row.device_id, row.user_agent);
  return key === null ? anyStreamOpen : live.has(key);
}

/**
 * Every delivery decision is LOGGED — "sometimes it arrives" (Lika, 1 Sep)
 * was undiagnosable because failures other than a dead subscription (404/410)
 * were swallowed silently and successes wrote nothing. One line per endpoint:
 * sent, skipped, or failed with the push service's status code.
 *
 * Row 6: the „is this person away" decision lives HERE, once, and not in each
 * caller. It used to be asked before calling — `if (!hasActiveConnection(user))`
 * — which is one answer for a person who has several devices, and therefore the
 * wrong answer for all but one of them. Deciding per subscription is the only
 * place the question can be asked per device.
 */
/**
 * Ticket 20 row 111, the push half — one push per event.
 *
 * 15 September: Giorgi received the same notification many times. Twelve call
 * sites send pushes, so the guard belongs at the sender rather than at any one
 * of them.
 *
 * The key is the person plus the exact words. A notification whose title, body
 * and link are all identical to one this person was sent minutes ago is the
 * same event told twice — the engine's wake body is a preview of the reply, so
 * identical text means an identical reply. Anything genuinely new differs
 * somewhere and goes through.
 *
 * IN MEMORY, DELIBERATELY, and here is what that costs: the service runs one
 * replica (numReplicas: 1), so one map sees every push. On a restart the map
 * is empty and one duplicate can slip through, which is the right way round —
 * a missed suppression sends one extra notification, and a shared cache that
 * went wrong could silence a real one. If this ever runs on more than one
 * replica, this stops working and needs the database.
 */
const PUSH_DEDUPE_MS = 10 * 60 * 1_000;
const recentPushes = new Map<string, number>();

function pushKey(userId: string, payload: NotificationPayload): string {
  return `${userId}\u0000${payload.title}\u0000${payload.body}\u0000${payload.url ?? ''}`;
}

/** Dropped on every check, so the map cannot grow without a bound. */
function forgetExpiredPushes(now: number): void {
  for (const [key, at] of recentPushes) {
    if (now - at >= PUSH_DEDUPE_MS) recentPushes.delete(key);
  }
}

/**
 * CHECKING and RECORDING are separate, and the existing per-device tests are
 * what proved they have to be.
 *
 * My first version recorded the push the moment it was checked. A
 * notification suppressed because the person was LOOKING AT THE SCREEN
 * delivers to nobody — and it was being written down as sent, so the retry
 * that should go out the moment they look away was silently dropped.
 *
 * Over-suppressing costs somebody a notification they needed, which is worse
 * than the duplicate this row is about. So a push is remembered only once it
 * has actually reached a device.
 */
export function sentThisAlready(userId: string, payload: NotificationPayload): boolean {
  forgetExpiredPushes(Date.now());
  return recentPushes.has(pushKey(userId, payload));
}

export function rememberPush(userId: string, payload: NotificationPayload): void {
  recentPushes.set(pushKey(userId, payload), Date.now());
}

/** Tests, and anything that needs a clean slate. */
export function clearPushDedupe(): void {
  recentPushes.clear();
}

/**
 * Whether the WhatsApp copy is held back: for an answer asked from WhatsApp (the
 * answer itself goes back there) and while the device that asked is in use.
 *
 * #8978 (Tornike and Lika, 5 Nov 09:10Z, urgent): with both channels on, any
 * Netai screen left open held the WhatsApp copy back — a tab on Tornike's
 * computer kept every incoming question of Lika's off his phone. The same
 * lesson as push row 6: a screen open on one device says nothing about the
 * person reading another. An open screen elsewhere no longer holds it back.
 */
export function whatsappCopyHeldBack(
  askedFrom: string | null | undefined,
  askerReading: boolean,
): boolean {
  return askedFrom === WHATSAPP_DEVICE || askerReading;
}

/** WhatsApp only, and the channel is on — otherwise the app notifies as before. */
async function onlyWhatsappNotifies(userId: number): Promise<boolean> {
  return (await notifiesOnlyInWhatsapp(userId)) && (await whatsappChannelOn());
}

export async function sendPushNotification(
  userId: string,
  raw: NotificationPayload,
  options: PushOptions = {},
): Promise<void> {
  // #9050 (Giorgi, 9 Nov): no own-number markers on a lock screen or in WhatsApp.
  const payload: NotificationPayload = {
    ...raw,
    title: withoutAllowMarkers(raw.title),
    body: withoutAllowMarkers(raw.body),
  };
  // Row 111: the same words to the same person inside the window is the same
  // event told twice.
  if (sentThisAlready(userId, payload)) {
    // eslint-disable-next-line no-console
    console.log(`[push] user ${userId}: identical notification suppressed — "${payload.title}"`);
    return;
  }

  const askerReading = askerIsReading(options.askedFrom, connectedDevices(userId));
  // #8713 part 2 (Tornike, 4 Nov): WhatsApp only — one notification, there,
  // whether or not app notifications are on. A Netai tab left open somewhere
  // does not hold it back; only the device that asked being in use does.
  if (await onlyWhatsappNotifies(Number(userId))) {
    if (options.notInWhatsapp === true) return;
    void mirrorToWhatsapp(
      Number(userId),
      whatsappNotice(payload, options.whatsappText),
      whatsappCopyHeldBack(options.askedFrom, askerReading),
      options.highValue === true,
    );
    return;
  }

  // Misho, 25 Oct: the same notice in WhatsApp for a person who chose it —
  // before the push subscriptions, so a person with none still gets it there.
  // Not for an answer asked from WhatsApp: the answer itself goes back there.
  if (options.notInWhatsapp !== true) {
    void mirrorToWhatsapp(
      Number(userId),
      whatsappNotice(payload, options.whatsappText),
      whatsappCopyHeldBack(options.askedFrom, askerReading),
      options.highValue === true,
    );
  }

  // Misho, 24 Nov (the app is retired): missing push keys stop only the push —
  // the WhatsApp copy above has already gone.
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    // eslint-disable-next-line no-console
    console.error('[push] VAPID keys missing — push disabled');
    return;
  }

  const result = await query<SubscriptionRow>(
    `SELECT ${SUBSCRIPTION_COLUMNS} FROM push_subscriptions WHERE user_id = $1`,
    [userId],
  );
  if (result.rows.length === 0) {
    // eslint-disable-next-line no-console
    console.log(`[push] user ${userId}: no subscriptions, nothing to send`);
    return;
  }

  const live = connectedDevices(userId);
  const anyStreamOpen = hasActiveConnection(userId);
  const reading = askerIsReading(options.askedFrom, live);
  const outcomes = await Promise.all(
    result.rows.map((row) => sendOrHold(userId, row, payload, live, anyStreamOpen, reading)),
  );
  // Row 111: remembered only now, and only if it actually reached somebody. A
  // push nobody received — skipped, held for the morning, failed — is not a
  // push this person has already had.
  if (outcomes.includes(DeviceOutcome.Sent)) rememberPush(userId, payload);
  await pruneStale(userId, result.rows, outcomes);
}

const ASKER_READING_NOTE = 'reading on the device that asked';

enum DeviceOutcome {
  Sent = 'sent',
  Skipped = 'skipped',
  Held = 'held',
  Failed = 'failed',
  Gone = 'gone',
}

/**
 * One device: skipped while its owner is looking at it, held while it is quiet
 * hours on its own clock (G-002), sent otherwise.
 */
async function sendOrHold(
  userId: string,
  row: SubscriptionRow,
  payload: NotificationPayload,
  live: ReadonlySet<string>,
  anyStreamOpen: boolean,
  askerReading: boolean,
): Promise<DeviceOutcome> {
  const label = endpointLabel(row.endpoint);
  if (askerReading) {
    // eslint-disable-next-line no-console
    console.log(`[push] user ${userId}: skipped ${label}, reading on the device that asked`);
    await recordDelivery(userId, row.endpoint, 'skipped', null, ASKER_READING_NOTE);
    return DeviceOutcome.Skipped;
  }
  if (alreadyWatching(row, live, anyStreamOpen)) {
    // eslint-disable-next-line no-console
    console.log(`[push] user ${userId}: skipped ${label}, this device is live`);
    await recordDelivery(userId, row.endpoint, 'skipped', null, 'device is live');
    return DeviceOutcome.Skipped;
  }
  const zone = pushTimeZone(row.time_zone);
  const now = new Date();
  if (isQuietHour(now, zone)) return holdForMorning(userId, row, payload, zone, now);
  return deliverToDevice(userId, row, payload);
}

async function holdForMorning(
  userId: string,
  row: SubscriptionRow,
  payload: NotificationPayload,
  zone: string,
  now: Date,
): Promise<DeviceOutcome> {
  const releaseAt = nextQuietEnd(now, zone);
  try {
    await holdPush(userId, row.endpoint, payload, releaseAt);
  } catch (err) {
    // A hold that cannot be written must not lose the push: it goes now.
    // eslint-disable-next-line no-console
    console.error(`[push] user ${userId}: could not hold, sending now:`, (err as Error).message);
    return deliverToDevice(userId, row, payload);
  }
  // eslint-disable-next-line no-console
  console.log(
    `[push] user ${userId}: held ${endpointLabel(row.endpoint)} until ` +
      `${releaseAt.toISOString()} (quiet hours, ${zone})`,
  );
  await recordDelivery(userId, row.endpoint, 'held', null, `until ${releaseAt.toISOString()}`);
  return DeviceOutcome.Held;
}

/**
 * „sent" MEANS THE PUSH SERVICE ACCEPTED IT. IT DOES NOT MEAN ANYBODY SAW IT,
 * and reading it as though it did cost a day.
 *
 * Row 111, 20 September: Lika reported that a question from her network never
 * reaches her phone while „your answer is ready" does, on the same phone in the
 * same session. This table answers half of that and looks like it answers all
 * of it — the ask of 11:11:24 shows `sent web.push.apple.com/QNoN074 iPhone OS
 * 18_7`, so the server built it, addressed the right device, and Apple took it.
 * What happens after that is the service worker's, and nothing here can see
 * it. The two payloads are identical in shape — {title, body, url}, no tag, no
 * icon — so neither a missing field nor an empty body explains it.
 */
async function deliverToDevice(
  userId: string,
  row: SubscriptionRow,
  payload: NotificationPayload,
): Promise<DeviceOutcome> {
  const subscription: PushSubscription = {
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth },
  };
  const label = endpointLabel(row.endpoint);
  const receipt = randomBytes(RECEIPT_BYTES).toString('hex');
  try {
    const result = await webpush.sendNotification(
      subscription,
      JSON.stringify({ ...payload, receipt }),
      PUSH_SEND_OPTIONS,
    );
    // eslint-disable-next-line no-console
    console.log(
      `[push] user ${userId}: sent via ${label} status=${result.statusCode} url=${payload.url ?? '-'}`,
    );
    await recordDelivery(userId, row.endpoint, 'sent', result.statusCode, null, receipt);
    return DeviceOutcome.Sent;
  } catch (err) {
    const statusCode = (err as { statusCode?: number }).statusCode;
    // eslint-disable-next-line no-console
    console.error(
      `[push] user ${userId}: FAILED via ${label} status=${statusCode ?? 'none'}: ` +
        `${(err as Error).message}`,
    );
    await recordDelivery(
      userId,
      row.endpoint,
      'failed',
      statusCode ?? null,
      (err as Error).message,
    );
    return statusCode === 404 || statusCode === 410 ? DeviceOutcome.Gone : DeviceOutcome.Failed;
  }
}

async function pruneStale(
  userId: string,
  rows: readonly SubscriptionRow[],
  outcomes: readonly DeviceOutcome[],
): Promise<void> {
  const stale = rows.filter((_, i) => outcomes[i] === DeviceOutcome.Gone).map((r) => r.endpoint);
  if (stale.length === 0) return;
  // eslint-disable-next-line no-console
  console.log(`[push] user ${userId}: pruned ${stale.length} dead subscription(s)`);
  await Promise.allSettled(stale.map((endpoint) => deletePushSubscription(userId, endpoint)));
}

/** How many held pushes one release tick sends. */
const RELEASE_BATCH = 100;

/**
 * Sends the held pushes whose morning has come (G-002). A device that is gone
 * drops its held pushes with it; a device its owner is looking at right now is
 * skipped, as any push would be — the message is already in the app. Every held
 * push is forgotten once dealt with, so a failure is recorded, not retried
 * forever. Returns how many were sent.
 */
export async function releaseHeldPushes(): Promise<number> {
  const due = await duePushes(RELEASE_BATCH);
  let sent = 0;
  for (const held of due) {
    const row = await subscriptionFor(held.userId, held.endpoint);
    if (row !== null) {
      const live = connectedDevices(held.userId);
      const outcome = alreadyWatching(row, live, hasActiveConnection(held.userId))
        ? DeviceOutcome.Skipped
        : await deliverToDevice(held.userId, row, held.payload);
      if (outcome === DeviceOutcome.Sent) sent += 1;
      await pruneStale(held.userId, [row], [outcome]);
    }
    await releaseHeld(held.id);
  }
  return sent;
}

async function subscriptionFor(userId: string, endpoint: string): Promise<SubscriptionRow | null> {
  const result = await query<SubscriptionRow>(
    `SELECT ${SUBSCRIPTION_COLUMNS} FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2`,
    [userId, endpoint],
  );
  return result.rows[0] ?? null;
}

/**
 * How long a delivery record is worth keeping. Long enough to answer „what
 * happened to my notifications last month", not long enough to keep a row from
 * the spring forever.
 */
function retentionDays(): number {
  return Number(process.env.PUSH_DELIVERY_RETENTION_DAYS ?? 30);
}

/**
 * Trim the delivery log.
 *
 * This table had no retention and did not badly need one while it held only
 * sends and failures. Recording SKIPS changed that: a person reading on their
 * laptop now produces a row for that device on every single answer, so the
 * table grows with traffic rather than with trouble. A diagnostic that eats
 * the disk stops being a diagnostic.
 *
 * Best-effort and bounded — it runs beside the daily sweep and must never be
 * able to take anything else down with it.
 */
export async function prunePushDeliveries(): Promise<number> {
  const result = await query<{ id: number }>(
    `DELETE FROM push_deliveries
     WHERE created_at < NOW() - ($1::int * INTERVAL '1 day')
     RETURNING id`,
    [retentionDays()],
    PRUNE_TIMEOUT_MS,
  );
  return result.rows.length;
}

const PRUNE_TIMEOUT_MS = 30_000;

export function getVapidPublicKey(): string {
  return VAPID_PUBLIC_KEY;
}

/**
 * §100 (Misho, 8 Oct: „წაშალე ლიკას ფუშები"): a person's push subscriptions
 * saved before the device id and user agent were recorded. They cannot be told
 * apart from each other or tied to a device the person still has, and the
 * person's current devices each carry both, so only these go. Returns how many.
 */
export async function deleteUnidentifiedPushSubscriptions(userId: string): Promise<number> {
  const result = await query(
    `DELETE FROM push_subscriptions
      WHERE user_id = $1
        AND NULLIF(TRIM(COALESCE(user_agent, '')), '') IS NULL
        AND NULLIF(TRIM(COALESCE(device_id, '')), '') IS NULL`,
    [userId],
    PUSH_DELETE_TIMEOUT_MS,
  );
  return result.rowCount ?? 0;
}

export enum PushReceiptEvent {
  Received = 'received',
  Clicked = 'clicked',
}

/**
 * #7724: the phone says it showed (or the person tapped) one push. True when
 * the receipt named a delivery; the first time of each event is kept.
 */
export async function recordPushReceipt(
  receipt: string,
  event: PushReceiptEvent,
): Promise<boolean> {
  if (!RECEIPT_RE.test(receipt)) return false;
  const result = await query(
    `UPDATE push_deliveries
        SET received_at = COALESCE(received_at, NOW()),
            clicked_at = CASE WHEN $2 THEN COALESCE(clicked_at, NOW()) ELSE clicked_at END
      WHERE receipt = $1`,
    [receipt, event === PushReceiptEvent.Clicked],
    RECEIPT_QUERY_TIMEOUT_MS,
  );
  return (result.rowCount ?? 0) > 0;
}

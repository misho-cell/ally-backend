import { createHmac, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { query } from '../db/postgres/client';
import { getOrCreateDefaultThread } from './threads.service';
import {
  ConsentSource,
  ConsentTextVersion,
  WhatsAppConsent,
  chatQuestionWaiting,
  chatShouldAsk,
  postponeWhatsappConsent,
  setWhatsappConsent,
  whatsappConsentOf,
} from './whatsappConsent.service';
import {
  CHAT_BUTTONS,
  CHAT_QUESTION,
  ConsentAnswer,
  READY_LINE,
  closeChatQuestion,
  consentAnswerOf,
  isOnlyAGreeting,
  markChatAsked,
} from './whatsappConsentAsk.service';
import { askForContactsOnce } from './whatsappContactsAsk.service';
import {
  WHATSAPP_DEVICE,
  WhatsAppDirection,
  WhatsAppKind,
  lastThreadWeWroteAbout,
  recordWhatsappMessage,
  replyInWhatsapp,
  threadOfOurMessage,
  whatsappChannelOn,
} from './whatsappChannel.service';
import {
  choiceByNumber,
  forgetOwedWhatsappReply,
  oweWhatsappReply,
} from './whatsappReplies.service';
import { heardLine, voiceNoteText } from './whatsappVoice.service';
import {
  LineRoute,
  RouteKind,
  newConversationFor,
  questionThreadForLine,
  routeLine,
} from './whatsappRouting.service';
import { WhichAnswer, askWhichGoal, takeHeldLine } from './whatsappWhichGoal';
import { keepTyping } from './whatsappTyping.service';
import { recordReadReceipts, seenInWhatsapp } from './whatsappSeen.service';

/**
 * Misho, 25 Oct: a person who chose WhatsApp can talk to Netai there as in the
 * app. A message they send is posted into the same conversation through the
 * app's own route — every rule the app applies to a typed line applies here,
 * once, in one place — and the run's answer goes back to them in WhatsApp.
 *
 * Which conversation: the one our message they replied to belonged to; else the
 * one we last wrote to them about; else their main chat.
 */
const QUERY_TIMEOUT_MS = 4_000;
const SIGNATURE_PREFIX = 'sha256=';
const INTERNAL_TOKEN_TTL = '5m';
const STOP_WORDS: ReadonlySet<string> = new Set(['stop', 'სტოპ', 'გამოწერა', 'გაჩერება']);

const LINES = {
  stopped: 'კარგი — ვოთსაფში აღარაფერს მოგწერ. ხელახლა ჩართვა პროფილიდან შეგიძლია.',
  // Misho, 24 Nov: the app is retired, so it is not offered as the way round.
  failed: 'ახლა ვერ მივიღე შენი შეტყობინება — სცადე ცოტა ხანში თავიდან.',
} as const;

/** Verifies WhatsApp's signature over the raw body with the app secret; false when it is not set. */
export function signatureIsValid(rawBody: Buffer, header: string | undefined): boolean {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || typeof header !== 'string' || !header.startsWith(SIGNATURE_PREFIX)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(header.slice(SIGNATURE_PREFIX.length), 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface InboundMessage {
  readonly from: string;
  readonly wamid: string;
  readonly text: string;
  readonly replyTo: string | null;
  /** A voice note's media id at Meta; null for a typed message. */
  readonly voiceId: string | null;
  /** True when the person tapped one of our buttons rather than typing. */
  readonly tapped: boolean;
}

interface RawMessage {
  readonly from?: string;
  readonly id?: string;
  readonly type?: string;
  readonly text?: { readonly body?: string };
  readonly button?: { readonly text?: string };
  readonly interactive?: {
    readonly button_reply?: { readonly title?: string };
    readonly list_reply?: { readonly title?: string };
  };
  readonly context?: { readonly id?: string };
  readonly audio?: { readonly id?: string };
}

function textOf(message: RawMessage): string {
  return (
    message.text?.body ??
    message.interactive?.button_reply?.title ??
    message.interactive?.list_reply?.title ??
    message.button?.text ??
    ''
  ).trim();
}

/** The person's messages in one webhook delivery; statuses and media without text are left out. */
export function inboundMessagesOf(payload: unknown): InboundMessage[] {
  const entries = (payload as { entry?: unknown[] } | null)?.entry ?? [];
  const messages = entries.flatMap((entry) =>
    ((entry as { changes?: unknown[] }).changes ?? []).flatMap(
      (change) =>
        ((change as { value?: { messages?: RawMessage[] } }).value?.messages ?? []) as RawMessage[],
    ),
  );
  return messages
    .map((m) => ({
      from: (m.from ?? '').replace(/\D/gu, ''),
      wamid: m.id ?? '',
      text: textOf(m),
      replyTo: m.context?.id ?? null,
      voiceId: m.type === 'audio' && typeof m.audio?.id === 'string' ? m.audio.id : null,
      tapped: m.type === 'interactive' || m.type === 'button',
    }))
    .filter((m) => m.from !== '' && m.wamid !== '' && (m.text !== '' || m.voiceId !== null));
}

async function userOfPhone(digits: string): Promise<number | null> {
  const result = await query<{ user_id: number }>(
    `SELECT up."userId" AS user_id FROM "UserPhone" up
       JOIN "User" u ON u.id = up."userId" AND u."deletedAt" IS NULL
      WHERE regexp_replace(up.phone, '\\D', '', 'g') = $1
      ORDER BY up."userId" DESC
      LIMIT 1`,
    [digits],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0]?.user_id ?? null;
}

// ── One inbound message ──────────────────────────────────────────────────────

async function conversationFor(userId: number, replyTo: string | null): Promise<number> {
  const quoted = replyTo === null ? null : await threadOfOurMessage(userId, replyTo);
  if (quoted !== null) return quoted;
  const last = await lastThreadWeWroteAbout(userId);
  return last ?? (await getOrCreateDefaultThread(String(userId)));
}

/** What the app's route said to a posted line: taken, or refused with a line for the person. */
export interface PostOutcome {
  readonly taken: boolean;
  /** Out of tokens (402): the route's own words for it, which say when they come back. */
  readonly refusal: string | null;
}

const OUT_OF_TOKENS = 402;

/** Pure: the route's refusal text when it is one the person should read, else null. */
export function refusalOf(status: number, body: unknown): string | null {
  if (status !== OUT_OF_TOKENS) return null;
  const error = (body as { error?: unknown } | null)?.error;
  return typeof error === 'string' && error.trim() !== '' ? error.trim() : null;
}

/** Posts the line into the conversation through the app's own route, as the person. */
async function postAsTheOwner(
  userId: number,
  threadId: number,
  text: string,
): Promise<PostOutcome> {
  const secret = process.env.JWT_SECRET ?? '';
  const token = jwt.sign({ userId: String(userId), role: 'user' }, secret, {
    expiresIn: INTERNAL_TOKEN_TTL,
  });
  const port = Number(process.env.PORT ?? 4000);
  const response = await fetch(`http://127.0.0.1:${port}/threads/${threadId}/message`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'x-device-id': WHATSAPP_DEVICE,
    },
    body: JSON.stringify({ message: text }),
  });
  if (response.status === 202 || response.status === 200) return { taken: true, refusal: null };
  const body: unknown = await response.json().catch(() => null);
  return { taken: false, refusal: refusalOf(response.status, body) };
}

/**
 * The member's words: typed, or heard in their voice note and read back to them
 * first. Null when a voice note could not be read; they were told why.
 */
async function typedOrHeard(
  userId: number,
  message: InboundMessage,
  threadId: number,
): Promise<string | null> {
  if (message.voiceId === null) return message.text;
  const heard = await voiceNoteText(userId, message.voiceId);
  if ('refusal' in heard) {
    await replyInWhatsapp(userId, message.from, heard.refusal, threadId);
    return null;
  }
  await replyInWhatsapp(userId, message.from, heardLine(heard.text), threadId);
  return heard.text;
}

/** The line into its conversation, owed a WhatsApp answer; told plainly when it failed. */
async function postLine(
  userId: number,
  phone: string,
  threadId: number,
  text: string,
  wamid = '',
): Promise<void> {
  await seenInWhatsapp(userId, threadId);
  oweWhatsappReply(userId, threadId, phone);
  // Misho, 24 Nov: the dots show while the answer is being written.
  keepTyping(userId, threadId, wamid);
  const posted = await postAsTheOwner(userId, threadId, text);
  if (!posted.taken) {
    forgetOwedWhatsappReply(userId, threadId);
    // Misho, 24 Nov: out of tokens is said as it is, not as „write in the app".
    await replyInWhatsapp(userId, phone, posted.refusal ?? LINES.failed, threadId);
  }
}

/**
 * Misho, 24 Nov: a line the router was unsure of waited for „which is it". An
 * answer sends it on; any other reply lets it go where it came, and goes on.
 * True when this reply was the answer and nothing more is to be done.
 */
async function heldLineAnswered(
  userId: number,
  phone: string,
  reply: string,
  wamid: string,
): Promise<boolean> {
  const held = takeHeldLine(userId, reply);
  if (held === null) return false;
  if (held.answer === null) {
    await postLine(userId, phone, held.threadId, held.line);
    return false;
  }
  const target =
    held.answer === WhichAnswer.NewRequest
      ? await newConversationFor(userId, held.threadId)
      : held.threadId;
  await postLine(userId, phone, target, held.line, wamid);
  return true;
}

/** Where the line goes: the question it answers, else what the router reads. */
async function routeOf(
  userId: number,
  current: number,
  text: string,
  routed: boolean,
): Promise<LineRoute> {
  const answered = routed ? await questionThreadForLine(userId, text) : null;
  if (answered !== null) return { kind: RouteKind.Stay, threadId: answered };
  return routed ? routeLine(userId, current, text) : { kind: RouteKind.Stay, threadId: current };
}

export async function handleInboundMessage(message: InboundMessage): Promise<void> {
  const userId = await userOfPhone(message.from);
  if (userId === null) {
    // eslint-disable-next-line no-console
    console.warn(UNKNOWN_SENDER_NOTE);
    return;
  }
  const fresh = await recordWhatsappMessage(
    userId,
    WhatsAppDirection.In,
    message.wamid,
    null,
    WhatsAppKind.Text,
  );
  if (!fresh) return;
  if (STOP_WORDS.has(message.text.toLowerCase())) {
    await setWhatsappConsent(userId, false, ConsentSource.WhatsAppStop);
    await replyInWhatsapp(userId, message.from, LINES.stopped, null);
    return;
  }
  const step = await consentQuestionStep(userId, message, await whatsappConsentOf(userId));
  if (step === QuestionStep.Asked) return;
  if (step === QuestionStep.NotAsked) await routeInboundLine(userId, message);
  // Misho, 15 Dec: a member with no contacts yet is asked for them, once.
  await askForContactsOnce(userId, message.from);
}

// ── Lika, 30 Dec: the consent question, asked once in the chat ───────────────

enum QuestionStep {
  /** The question went out; the message waits with it. */
  Asked = 'asked',
  /** The message answered the question and was dealt with here. */
  Answered = 'answered',
  /** The question has nothing to do with this message. */
  NotAsked = 'not_asked',
}

/** Asks the question after a first message, or reads the reply to it. */
async function consentQuestionStep(
  userId: number,
  message: InboundMessage,
  consent: WhatsAppConsent,
): Promise<QuestionStep> {
  if (chatQuestionWaiting(consent)) {
    await replyToQuestion(userId, message);
    return QuestionStep.Answered;
  }
  if (!chatShouldAsk(consent)) return QuestionStep.NotAsked;
  const words = await typedOrHeard(userId, message, await conversationFor(userId, message.replyTo));
  if (words === null) return QuestionStep.Asked;
  if (!(await markChatAsked(userId, words))) return QuestionStep.NotAsked;
  await replyInWhatsapp(userId, message.from, CHAT_QUESTION, null, CHAT_BUTTONS);
  return QuestionStep.Asked;
}

/** Records what the reply chose, then goes on with the first message as a member's line. */
async function replyToQuestion(userId: number, message: InboundMessage): Promise<void> {
  const answer = message.voiceId === null ? consentAnswerOf(message.text) : ConsentAnswer.Other;
  const source = message.tapped ? ConsentSource.WhatsAppButton : ConsentSource.WhatsAppText;
  await recordAnswer(userId, answer, source);
  const held = await closeChatQuestion(userId);
  if (answer === ConsentAnswer.Other) {
    // Not an answer: the waiting message and this one go on together, as one line.
    const words = await typedOrHeard(userId, message, await conversationFor(userId, null));
    if (words === null) return;
    await routeInboundLine(userId, asLine(message, [held, words].filter(isText).join('\n\n')));
    return;
  }
  if (held !== null && !isOnlyAGreeting(held)) {
    await routeInboundLine(userId, asLine(message, held));
  } else if (answer === ConsentAnswer.Yes) {
    await replyInWhatsapp(userId, message.from, READY_LINE, null);
  } else if (held !== null) {
    await routeInboundLine(userId, asLine(message, held));
  }
}

async function recordAnswer(
  userId: number,
  answer: ConsentAnswer,
  source: ConsentSource,
): Promise<void> {
  if (answer === ConsentAnswer.Yes) {
    await setWhatsappConsent(userId, true, source, ConsentTextVersion.Chat);
  } else if (answer === ConsentAnswer.No) {
    await setWhatsappConsent(userId, false, source, ConsentTextVersion.Chat);
  } else if (answer === ConsentAnswer.Later) {
    await postponeWhatsappConsent(userId, source, ConsentTextVersion.Chat);
  }
}

function isText(value: string | null): value is string {
  return value !== null && value.trim() !== '';
}

/** The person's words as a typed, unquoted line of the same delivery. */
function asLine(message: InboundMessage, text: string): InboundMessage {
  return { ...message, text, voiceId: null, replyTo: null, tapped: false };
}

/** A member's line: answered held line, question, or its conversation. */
async function routeInboundLine(userId: number, message: InboundMessage): Promise<void> {
  const current = await conversationFor(userId, message.replyTo);
  const typed = await typedOrHeard(userId, message, current);
  if (typed === null) return;
  if (await heldLineAnswered(userId, message.from, typed, message.wamid)) return;
  const text = choiceByNumber(userId, typed);
  // A quoted reply or a picked choice was aimed at its conversation; an unquoted new request gets its own.
  const routed = message.replyTo === null && text === typed;
  const route = await routeOf(userId, current, text, routed);
  if (route.kind === RouteKind.Ask) {
    const asked = await askWhichGoal(userId, message.from, route.threadId, route.goal ?? '', text);
    if (asked) return;
  }
  const threadId = route.threadId;
  await postLine(userId, message.from, threadId, text, message.wamid);
}

/**
 * Misho's test, 4 Nov 10:20Z: he wrote to Netai in WhatsApp and nothing came
 * back, and the log could not say whether Meta had delivered anything at all.
 * An accepted delivery is written down — how many messages it carried and
 * whether the channel is on, never who sent them or what they said.
 */
export const UNKNOWN_SENDER_NOTE =
  '[whatsapp] inbound message from a number no member has; not answered';

export function deliveryNote(channelOn: boolean, messageCount: number): string {
  return `[whatsapp] delivery received: ${messageCount} message(s)${
    channelOn ? '' : ', channel is off, not answered'
  }`;
}

/** Every message of one webhook delivery, one after another. Never throws. */
export async function handleWhatsappWebhook(payload: unknown): Promise<void> {
  const messages = inboundMessagesOf(payload);
  const channelOn = await whatsappChannelOn();
  // eslint-disable-next-line no-console
  console.info(deliveryNote(channelOn, messages.length));
  if (!channelOn) return;
  await recordReadReceipts(payload);
  for (const message of messages) {
    try {
      await handleInboundMessage(message);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[whatsapp] inbound message not handled:', (err as Error).message);
    }
  }
}

/**
 * Meta's webhook check (Misho's test, 4 Nov 08:28Z): „the verify token does not match"
 * although the token in Railway and in Meta looked the same. A space or a line break
 * copied with it is not part of the token, so both sides are trimmed; a mismatch logs
 * the two lengths (never the token) so a lost or extra character shows.
 */
export function verifyTokenMatches(expected: string | undefined, given: unknown): boolean {
  return (
    typeof expected === 'string' &&
    expected.trim() !== '' &&
    typeof given === 'string' &&
    given.trim() === expected.trim()
  );
}

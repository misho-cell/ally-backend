import { query } from '../db/postgres/client';
import { getPrice } from './costLedger.service';
import { hasWhatsappConsent } from './whatsappConsent.service';
import { withoutReplyHere } from './whatsappReplyHere';

/**
 * WhatsApp as a second channel (Misho, 25 Oct). Three rules hold everything
 * here:
 *
 *   1. Only for a person who chose it (whatsappConsent) and only while the
 *      channel is on: the admin flag `whatsapp_channel`, or WHATSAPP_CHANNEL_ON
 *      "true" — sending costs money and reaches real people, so it is on only
 *      by Misho's word.
 *   2. WhatsApp's own rule: free text only inside the 24 hours after the
 *      person last wrote to us; outside it, only an approved template
 *      (NOTIFY_TEMPLATE, or WHATSAPP_NOTIFY_TEMPLATE) may open the conversation.
 *   3. Every message, in or out, is recorded without its text, so a reply to
 *      one of ours finds the conversation it belongs to.
 */
const QUERY_TIMEOUT_MS = 4_000;
export const GRAPH_URL = 'https://graph.facebook.com/v19.0';
const WINDOW_HOURS = 24;
/** WhatsApp's own limit for a text body. */
const MAX_TEXT_CHARS = 4_096;
/** A template parameter: one line, no tabs, at most 1,024 characters. */
const MAX_TEMPLATE_PARAM_CHARS = 1_000;
export const TEMPLATE_LANGUAGE = 'ka';
/** The templates whatsappSetup creates in Meta; a Railway variable may name others. */
export const NOTIFY_TEMPLATE = 'netai_notify';
/**
 * Misho, 30 Nov: „never send a link to the site" — netai_notify's fixed text ends
 * „…გახსენი Netai". Its successor asks for the answer in WhatsApp. Submitted to
 * Meta alongside the others; notices switch to it once Meta has approved it.
 */
export const NOTIFY_TEMPLATE_V2 = 'netai_notify_v2';
export const WELCOME_TEMPLATE = 'netai_welcome';
/**
 * Misho, 17 Dec: a member with no contacts yet is asked for them in the welcome
 * itself, with their own link; Lika's wording. Until Meta approves it the plain
 * welcome goes instead (whatsappWelcome.service).
 */
export const WELCOME_CONTACTS_TEMPLATE = 'netai_welcome_contacts';
export const WHATSAPP_CHANNEL_FLAG = 'whatsapp_channel';
const FLAG_TTL_MS = 30_000;
/** The device a line typed in WhatsApp is posted from, so its answer is not mirrored back as a notice. */
export const WHATSAPP_DEVICE = 'whatsapp';

export enum WhatsAppDirection {
  In = 'in',
  Out = 'out',
}

export enum WhatsAppKind {
  Text = 'text',
  Template = 'template',
  Reply = 'reply',
}

let channelFlag: { readonly enabled: boolean; readonly readAt: number } | null = null;

async function channelFlagOn(): Promise<boolean> {
  const now = Date.now();
  if (channelFlag !== null && now - channelFlag.readAt < FLAG_TTL_MS) return channelFlag.enabled;
  try {
    const result = await query<{ enabled: boolean }>(
      'SELECT enabled FROM app_flags WHERE flag = $1 LIMIT 1',
      [WHATSAPP_CHANNEL_FLAG],
      QUERY_TIMEOUT_MS,
    );
    channelFlag = { enabled: result.rows[0]?.enabled === true, readAt: now };
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[whatsapp] channel flag not read:', (err as Error).message);
    return false;
  }
  return channelFlag.enabled;
}

/** Is Netai sending through WhatsApp? Read at most every half minute; fails towards no. */
export async function whatsappChannelOn(): Promise<boolean> {
  return process.env.WHATSAPP_CHANNEL_ON?.trim() === 'true' || (await channelFlagOn());
}

/** The approved template that carries a notice: a Railway variable, else Netai's own. */
export function notifyTemplate(): string {
  // Meta approved netai_notify_v2 on 30 Nov (~15:50Z): notices go on it now.
  return process.env.WHATSAPP_NOTIFY_TEMPLATE?.trim() || NOTIFY_TEMPLATE_V2;
}

export function welcomeTemplate(): string {
  return process.env.WHATSAPP_WELCOME_TEMPLATE?.trim() || WELCOME_TEMPLATE;
}

export async function recordWhatsappMessage(
  userId: number,
  direction: WhatsAppDirection,
  wamid: string | null,
  threadId: number | null,
  kind: WhatsAppKind,
): Promise<boolean> {
  const result = await query(
    `INSERT INTO whatsapp_messages (user_id, direction, wamid, thread_id, kind)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (wamid) DO NOTHING`,
    [userId, direction, wamid, threadId, kind],
    QUERY_TIMEOUT_MS,
  );
  // False when WhatsApp delivered the same message twice: it is handled once.
  return (result.rowCount ?? 0) > 0;
}

/** Has the person written to us in WhatsApp in the last 24 hours? Fails towards no. */
export async function insideWindow(userId: number): Promise<boolean> {
  try {
    const result = await query<{ open: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM whatsapp_messages
          WHERE user_id = $1 AND direction = 'in'
            AND created_at > NOW() - make_interval(hours => $2::int)
       ) AS open`,
      [userId, WINDOW_HOURS],
      QUERY_TIMEOUT_MS,
    );
    return result.rows[0]?.open === true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[whatsapp] window of ${userId} not read:`, (err as Error).message);
    return false;
  }
}

/** The conversation one of our messages belonged to, when the person replies to it. */
export async function threadOfOurMessage(userId: number, wamid: string): Promise<number | null> {
  const result = await query<{ thread_id: number | null }>(
    `SELECT thread_id FROM whatsapp_messages
      WHERE user_id = $1 AND wamid = $2 AND direction = 'out'
      LIMIT 1`,
    [userId, wamid],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0]?.thread_id ?? null;
}

/**
 * The owner's OWN conversation we last wrote to them about, for a reply that
 * quotes nothing. #8813 (the founder on WhatsApp, tester 82700): a line about
 * his own settings landed in another member's question thread, because that
 * was the last thing we had written to him about. Only a quoted reply goes to
 * somebody else's question; an unquoted line stays in a conversation of his own.
 */
const OWN_CONVERSATION_TYPE = 'regular';

export async function lastThreadWeWroteAbout(userId: number): Promise<number | null> {
  const result = await query<{ thread_id: number | null }>(
    `SELECT m.thread_id FROM whatsapp_messages m
       JOIN threads t ON t.id = m.thread_id AND t.user_id = m.user_id AND t.type = $2
      WHERE m.user_id = $1 AND m.direction = 'out' AND m.thread_id IS NOT NULL
      ORDER BY m.created_at DESC
      LIMIT 1`,
    [userId, OWN_CONVERSATION_TYPE],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0]?.thread_id ?? null;
}

export async function phoneOf(userId: number): Promise<string | null> {
  const result = await query<{ phone: string }>(
    `SELECT phone FROM "UserPhone" WHERE "userId" = $1 ORDER BY id LIMIT 1`,
    [userId],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0]?.phone ?? null;
}

interface GraphSent {
  readonly messages?: ReadonlyArray<{ readonly id?: string }>;
  readonly error?: { readonly message?: string; readonly code?: number };
}

async function postToGraph(payload: object): Promise<string> {
  const phoneId = process.env.WHATSAPP_PHONE_ID;
  const token = process.env.WHATSAPP_TOKEN;
  if (!phoneId || !token) throw new Error('WHATSAPP_PHONE_ID and WHATSAPP_TOKEN are not set');
  const response = await fetch(`${GRAPH_URL}/${phoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: Buffer.from(JSON.stringify({ messaging_product: 'whatsapp', ...payload }), 'utf8'),
  });
  const body = (await response.json()) as GraphSent;
  if (!response.ok) {
    // D149: the provider's complaint, never the number it was for.
    throw new Error(`WhatsApp ${response.status}: ${body.error?.message ?? 'unknown error'}`);
  }
  return body.messages?.[0]?.id ?? '';
}

/**
 * Misho, 24 Nov: „while our answer is on its way, can WhatsApp show the dots,
 * like when someone is typing?" Meta's own typing indicator: it marks the
 * person's message read and shows „typing…" for up to 25 seconds, or until we
 * reply. Never throws — the dots are a courtesy, never a reason to fail.
 */
export async function showTyping(wamid: string): Promise<boolean> {
  if (wamid === '') return false;
  try {
    await postToGraph({ status: 'read', message_id: wamid, typing_indicator: { type: 'text' } });
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[whatsapp] typing not shown:', (err as Error).message);
    return false;
  }
}

/** One line a template parameter may carry: WhatsApp refuses newlines, tabs and long gaps. */
export function asTemplateParameter(text: string): string {
  const flat = text
    .replace(/\s*\n+\s*/gu, ' · ')
    .replace(/\t/gu, ' ')
    .replace(/ {4,}/gu, '   ')
    .trim();
  return flat.length > MAX_TEMPLATE_PARAM_CHARS
    ? `${flat.slice(0, MAX_TEMPLATE_PARAM_CHARS - 1)}…`
    : flat;
}

/** The cut points a long message is split at, the most natural first. */
const SPLIT_POINTS = ['\n\n', '\n', ' '];

/** The last natural cut at or before the limit, else the limit itself. */
function cutAt(text: string, limit: number): number {
  for (const point of SPLIT_POINTS) {
    const at = text.lastIndexOf(point, limit);
    if (at > limit / 2) return at;
  }
  return limit;
}

/**
 * Pure. Misho, 24 Nov (the app is retired): a long answer — a full research
 * with many options — was cut at WhatsApp's 4,096 characters with „…" and the
 * rest lost. It is sent whole, as several messages, each cut where a paragraph,
 * else a line, else a word ends.
 */
export function textParts(text: string, limit: number = MAX_TEXT_CHARS): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const at = cutAt(rest, limit);
    parts.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest !== '') parts.push(rest);
  return parts;
}

/** The text as one message or several; the last one's id stands for them all. */
async function sendText(phone: string, text: string): Promise<string> {
  let wamid = '';
  for (const body of textParts(text)) {
    wamid = await postToGraph({
      to: phone.replace(/^\+/u, ''),
      type: 'text',
      text: { body, preview_url: true },
    });
  }
  return wamid;
}

/** An approved template, with its body's parameters in order (none for a fixed text). */
export async function sendTemplate(
  phone: string,
  template: string,
  parameters: readonly string[],
): Promise<string> {
  return postToGraph({
    to: phone.replace(/^\+/u, ''),
    type: 'template',
    template: {
      name: template,
      language: {
        code: process.env.WHATSAPP_NOTIFY_TEMPLATE_LANG?.trim() || TEMPLATE_LANGUAGE,
      },
      ...(parameters.length > 0 && {
        components: [
          {
            type: 'body',
            parameters: parameters.map((text) => ({
              type: 'text',
              text: asTemplateParameter(text),
            })),
          },
        ],
      }),
    },
  });
}

export enum WhatsAppOutcome {
  Sent = 'sent',
  Off = 'off',
  NoConsent = 'no_consent',
  NoPhone = 'no_phone',
  /** Outside the 24 h window, and the event is not worth a paid template. */
  NotWorthATemplate = 'not_worth_a_template',
  /** A paid template would pass today's one or the month's budget. */
  Capped = 'capped',
  Failed = 'failed',
}

/**
 * Misho, 27 Oct (yes to $50): before the channel goes on, paid templates are
 * held to at most one per person per Tbilisi day, and the month's templates to
 * a budget; past it nothing paid goes until the next month. The budget and the
 * price are Railway variables when set (WHATSAPP_MONTHLY_BUDGET_USD; the price
 * from provider_prices whatsapp.template), else these.
 */
const DEFAULT_MONTHLY_BUDGET_USD = 50;
const DEFAULT_TEMPLATE_PRICE_USD = 0.05;
const TEMPLATE_PRICE_KEY = 'whatsapp.template';
const DAY_ZONE = 'Asia/Tbilisi';
const START_OF_TODAY_SQL = `(date_trunc('day', NOW() AT TIME ZONE '${DAY_ZONE}') AT TIME ZONE '${DAY_ZONE}')`;
const START_OF_MONTH_SQL = `(date_trunc('month', NOW() AT TIME ZONE '${DAY_ZONE}') AT TIME ZONE '${DAY_ZONE}')`;

function monthlyBudgetUsd(): number {
  const raw = Number(process.env.WHATSAPP_MONTHLY_BUDGET_USD);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_MONTHLY_BUDGET_USD;
}

/** Pure: may one more paid template go, given today's for this person and the month's for all? */
export function paidTemplateAllowed(
  sentTodayToPerson: number,
  sentThisMonth: number,
  priceUsd: number,
  budgetUsd: number,
): boolean {
  return sentTodayToPerson < 1 && (sentThisMonth + 1) * priceUsd <= budgetUsd;
}

/** Reads today's and the month's templates; fails towards no (a failed read sends nothing paid). */
export async function paidTemplateMayGo(userId: number): Promise<boolean> {
  try {
    // Lika's test, 30 Nov: Salome turned WhatsApp on at 11:58, the welcome took
    // the day's one template, and Lika's question at 12:05 never reached her.
    // The welcome is the setting confirming itself, not news: it does not count
    // against the person's day (it still counts against the month's budget).
    const result = await query<{ today: number; month: number }>(
      `SELECT GREATEST(0,
                COUNT(*) FILTER (WHERE user_id = $1 AND created_at >= ${START_OF_TODAY_SQL})::int
                - (SELECT COUNT(*)::int FROM whatsapp_consent c
                    WHERE c.user_id = $1 AND c.welcome_sent_at >= ${START_OF_TODAY_SQL})
              ) AS today,
              COUNT(*)::int AS month
         FROM whatsapp_messages
        WHERE direction = $2 AND kind = $3 AND created_at >= ${START_OF_MONTH_SQL}`,
      [userId, WhatsAppDirection.Out, WhatsAppKind.Template],
      QUERY_TIMEOUT_MS,
    );
    const price = (await getPrice(TEMPLATE_PRICE_KEY)) || DEFAULT_TEMPLATE_PRICE_USD;
    const row = result.rows[0] ?? { today: 0, month: 0 };
    return paidTemplateAllowed(row.today, row.month, price, monthlyBudgetUsd());
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[whatsapp] template cap for ${userId} not read:`, (err as Error).message);
    return false;
  }
}

/**
 * Netai's message to a person in WhatsApp, if they chose it: as text inside
 * the 24-hour window, as the approved template outside it. Never throws — a
 * WhatsApp failure must not cost the app its own message.
 */
/** Whether a notice reaches this person in WhatsApp: the channel is on and they chose it. Never throws. */
export async function reachesInWhatsapp(userId: number): Promise<boolean> {
  try {
    return (await whatsappChannelOn()) && (await hasWhatsappConsent(userId));
  } catch {
    return false;
  }
}

export async function tellInWhatsapp(
  userId: number,
  text: string,
  threadId: number | null,
  highValue = false,
): Promise<WhatsAppOutcome> {
  if (!(await whatsappChannelOn())) return WhatsAppOutcome.Off;
  try {
    if (!(await hasWhatsappConsent(userId))) return WhatsAppOutcome.NoConsent;
    const phone = await phoneOf(userId);
    if (phone === null) return WhatsAppOutcome.NoPhone;
    if (await insideWindow(userId)) {
      const wamid = await sendText(phone, text);
      await recordWhatsappMessage(
        userId,
        WhatsAppDirection.Out,
        wamid || null,
        threadId,
        WhatsAppKind.Text,
      );
      return WhatsAppOutcome.Sent;
    }
    // Outside the window a message costs money: only a high-value event, within the caps.
    if (!highValue) return WhatsAppOutcome.NotWorthATemplate;
    if (!(await paidTemplateMayGo(userId))) return WhatsAppOutcome.Capped;
    const wamid = await sendTemplate(phone, notifyTemplate(), [withoutReplyHere(text)]);
    await recordWhatsappMessage(
      userId,
      WhatsAppDirection.Out,
      wamid || null,
      threadId,
      WhatsAppKind.Template,
    );
    return WhatsAppOutcome.Sent;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[whatsapp] message to ${userId} not sent:`, (err as Error).message);
    return WhatsAppOutcome.Failed;
  }
}

/** WhatsApp's own limits for reply buttons. */
const MAX_REPLY_BUTTONS = 3;
const MAX_BUTTON_TITLE_CHARS = 20;
const MAX_INTERACTIVE_BODY_CHARS = 1_024;

/** The run's choices as WhatsApp reply buttons, when they fit WhatsApp's limits; else null. */
export function asReplyButtons(choices: readonly string[]): string[] | null {
  const fits =
    choices.length > 0 &&
    choices.length <= MAX_REPLY_BUTTONS &&
    choices.every((c) => c.trim().length > 0 && c.trim().length <= MAX_BUTTON_TITLE_CHARS);
  return fits ? choices.map((c) => c.trim()) : null;
}

async function sendButtons(
  phone: string,
  text: string,
  buttons: readonly string[],
): Promise<string> {
  return postToGraph({
    to: phone.replace(/^\+/u, ''),
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: text.slice(0, MAX_INTERACTIVE_BODY_CHARS) },
      action: {
        buttons: buttons.map((title, index) => ({
          type: 'reply',
          reply: { id: `choice_${index}`, title },
        })),
      },
    },
  });
}

/**
 * A reply inside a conversation the person opened from WhatsApp: always inside
 * the window. With choices that fit, they are tappable buttons; otherwise the
 * text already carries them, numbered (see whatsappInbound).
 */
export async function replyInWhatsapp(
  userId: number,
  phone: string,
  text: string,
  threadId: number | null,
  buttons: readonly string[] | null = null,
): Promise<void> {
  const fitsButtons = buttons !== null && text.length <= MAX_INTERACTIVE_BODY_CHARS;
  const wamid = fitsButtons ? await sendButtons(phone, text, buttons) : await sendText(phone, text);
  await recordWhatsappMessage(
    userId,
    WhatsAppDirection.Out,
    wamid || null,
    threadId,
    WhatsAppKind.Reply,
  );
}

import { query } from '../db/postgres/client';
import { ConsentSource } from './whatsappConsent.service';

/**
 * Lika's task, 30 Dec (through Misho): a person who writes to Netai in
 * WhatsApp without having chosen it — straight into the chat, or after
 * „მოგვიანებით" on the site — is asked once, after their first message,
 * instead of being turned away. Their first message waits with the question,
 * so a request they already made goes on once they answer, whatever the
 * answer: a „no" or a „later" stops Netai writing first, never the answer to
 * what they asked.
 *
 * This file holds the question's words, how an answer is read, and the
 * question's state in whatsapp_consent; whatsappInbound decides when to use them.
 */
const QUERY_TIMEOUT_MS = 4_000;

export const CHAT_QUESTION =
  'გინდა, WhatsApp-ში შენი პირადი ასისტენტი ვიყო და აქვე გამოგიგზავნო შენი დავალებების შედეგები და შეხსენებები?\n\n' +
  'თანხმობის გაუქმება შეიძლება პროფილიდან ან აქ სიტყვით „გაჩერება".';

export const YES_BUTTON = 'კი, თანახმა ვარ';
export const LATER_BUTTON = 'მოგვიანებით';
export const CHAT_BUTTONS: readonly string[] = [YES_BUTTON, LATER_BUTTON];

/** Said after a yes when the first message carried no request. */
export const READY_LINE = 'მზად ვარ! რით დაგეხმარო?';

export enum ConsentAnswer {
  Yes = 'yes',
  No = 'no',
  Later = 'later',
  /** Anything else: not an answer to the question. */
  Other = 'other',
}

const YES_WORDS: ReadonlySet<string> = new Set([
  'კი',
  'კი თანახმა ვარ',
  'თანახმა ვარ',
  'ვეთანხმები',
  'შეგიძლია',
  'დიახ',
  'ki',
  'yes',
]);
const NO_WORDS: ReadonlySet<string> = new Set(['არა', 'არ მინდა', 'no']);
const LATER_WORDS: ReadonlySet<string> = new Set(['მოგვიანებით', 'later']);
const GREETINGS: ReadonlySet<string> = new Set([
  'გამარჯობა',
  'გაგიმარჯოს',
  'სალამი',
  'მოგესალმები',
  'ჰაი',
  'hi',
  'hello',
  'hey',
  'netai',
]);
const MAX_GREETING_WORDS = 3;

/** Pure: lower case, punctuation and emoji gone, single spaces. */
export function normalized(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Pure: how a reply to the question reads. Only a plain answer counts; anything longer is Other. */
export function consentAnswerOf(text: string): ConsentAnswer {
  const words = normalized(text);
  if (YES_WORDS.has(words)) return ConsentAnswer.Yes;
  if (LATER_WORDS.has(words)) return ConsentAnswer.Later;
  if (NO_WORDS.has(words)) return ConsentAnswer.No;
  return ConsentAnswer.Other;
}

/** Pure: a first message that only says hello carries no request to go on with. */
export function isOnlyAGreeting(text: string): boolean {
  const words = normalized(text).split(' ').filter(Boolean);
  return (
    words.length > 0 && words.length <= MAX_GREETING_WORDS && words.every((w) => GREETINGS.has(w))
  );
}

/**
 * Marks the question asked and keeps the first message with it. True only for
 * the call that asked: two messages arriving together ask once.
 */
export async function markChatAsked(userId: number, firstLine: string): Promise<boolean> {
  const result = await query<{ asked: boolean }>(
    `INSERT INTO whatsapp_consent (user_id, opted_in, source, chat_asked_at, held_line, updated_at)
     VALUES ($1, FALSE, $3, NOW(), $2, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       chat_asked_at = NOW(), held_line = EXCLUDED.held_line, updated_at = NOW()
      WHERE whatsapp_consent.chat_asked_at IS NULL
        AND whatsapp_consent.opted_in = FALSE
        AND whatsapp_consent.opted_out_at IS NULL
     RETURNING TRUE AS asked`,
    [userId, firstLine, ConsentSource.WhatsAppQuestion],
    QUERY_TIMEOUT_MS,
  );
  return result.rows.length > 0;
}

/**
 * Marks the question answered (by whatever came back) and hands over the
 * message that waited with it, once: null when there was none or another
 * delivery already took it.
 */
export async function closeChatQuestion(userId: number): Promise<string | null> {
  const result = await query<{ held_line: string | null }>(
    `UPDATE whatsapp_consent c
        SET chat_answered_at = NOW(), held_line = NULL, updated_at = NOW()
       FROM (SELECT user_id, held_line FROM whatsapp_consent
              WHERE user_id = $1 AND chat_answered_at IS NULL FOR UPDATE) before
      WHERE c.user_id = before.user_id
      RETURNING before.held_line`,
    [userId],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0]?.held_line ?? null;
}

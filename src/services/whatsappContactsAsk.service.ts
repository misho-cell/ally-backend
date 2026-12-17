import { contactsShortcut, googleContactsClient } from '../config/contactsImport';
import { query } from '../db/postgres/client';
import { createUploadLink, WHATSAPP_LINK_MINUTES } from './contactUploadLinks.service';
import { recordProductEvent } from './productEvents.service';
import { RunLanguage } from './runLanguage';
import { userLanguage } from './threads.service';
import { replyInWhatsapp } from './whatsappChannel.service';

/**
 * Misho, 15 Dec: a member who writes to Netai in WhatsApp and has no contacts
 * in Netai yet is asked for them once, with the reason — Netai finds the right
 * people in their contacts — and a link that brings the whole address book in
 * (Google on Android, the Shortcut on iPhone, a file anywhere). Once per
 * member: the ask is recorded before it is sent, so two lines arriving
 * together do not send it twice.
 */
export const CONTACTS_ASKED_EVENT = 'whatsapp_contacts_asked';
const QUERY_TIMEOUT_MS = 4_000;
const URL_MARK = '{url}';

export const CONTACTS_ASK_LINE: Readonly<Record<RunLanguage, string>> = {
  ka:
    'სწორი ადამიანების მოსაძებნად შენი კონტაქტები მჭირდება: მათში ვეძებ, ვინ გიცნობს და ვინ ' +
    `დაგეხმარება. დაამატე აქედან: ${URL_MARK}\nბმული მხოლოდ შენია და 24 საათი მოქმედებს.`,
  en:
    'To find the right people I need your contacts: I search them for who knows you and who ' +
    `can help. Add them here: ${URL_MARK}\nThe link is yours alone and works for 24 hours.`,
  ru:
    'Чтобы найти нужных людей, мне нужны твои контакты: я ищу в них, кто тебя знает и кто ' +
    `может помочь. Добавь их здесь: ${URL_MARK}\nСсылка только твоя и действует 24 часа.`,
  es:
    'Para encontrar a las personas adecuadas necesito tus contactos: busco en ellos quién te ' +
    `conoce y quién puede ayudarte. Añádelos aquí: ${URL_MARK}\nEl enlace es solo tuyo y vale 24 horas.`,
};

/** Pure: the ask in the member's language, with their link in it. */
export function contactsAskLine(language: RunLanguage, url: string): string {
  return (CONTACTS_ASK_LINE[language] ?? CONTACTS_ASK_LINE.ka).replace(URL_MARK, url);
}

/** True when the member has no contacts in Netai and has never been asked in WhatsApp. */
async function shouldAsk(userId: number): Promise<boolean> {
  const result = await query<{ ask: boolean }>(
    `SELECT NOT EXISTS (SELECT 1 FROM "UserAlias" WHERE "contactId" = $1)
        AND NOT EXISTS (SELECT 1 FROM product_events WHERE user_id = $1 AND event = $2)
        AS ask`,
    [userId, CONTACTS_ASKED_EVENT],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0]?.ask === true;
}

/** The ask waits until a one-tap way is set up: the file alone is what members found too hard. */
function oneTapWayIsReady(): boolean {
  return googleContactsClient() !== null || contactsShortcut() !== null;
}

/**
 * Misho, 17 Dec: the ask also rides in the welcome, when the member turns
 * WhatsApp on. The member's own link when they should be asked, else null.
 */
export async function contactsLinkForWelcome(userId: number): Promise<string | null> {
  if (!oneTapWayIsReady() || !(await shouldAsk(userId))) return null;
  const link = await createUploadLink(String(userId), WHATSAPP_LINK_MINUTES);
  return link.url;
}

/** Records that the welcome carried the ask, so the first line they write does not repeat it. */
export async function recordContactsAsked(userId: number): Promise<void> {
  await recordProductEvent(userId, CONTACTS_ASKED_EVENT);
}

/** Asks once for the member's contacts, inside the window they just opened. Never throws. */
export async function askForContactsOnce(userId: number, phone: string): Promise<boolean> {
  try {
    if (!oneTapWayIsReady() || !(await shouldAsk(userId))) return false;
    await recordProductEvent(userId, CONTACTS_ASKED_EVENT);
    const link = await createUploadLink(String(userId), WHATSAPP_LINK_MINUTES);
    const language = await userLanguage(String(userId)).catch((): RunLanguage => 'ka');
    await replyInWhatsapp(userId, phone, contactsAskLine(language, link.url), null);
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[whatsapp] contacts ask to ${userId} not sent:`, (err as Error).message);
    return false;
  }
}

import { contactsShortcut, googleContactsClient } from '../config/contactsImport';
import { query } from '../db/postgres/client';
import { createUploadLink, WHATSAPP_LINK_MINUTES } from './contactUploadLinks.service';
import { recordProductEvent } from './productEvents.service';
import { REVERSE_TIE_SOURCE } from './reverseTieSource';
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

/** Lika, 23 Dec: her wording, with the reason, the link, and where to ask for help. */
export const CONTACTS_ASK_LINE: Readonly<Record<RunLanguage, string>> = {
  ka:
    'იმისთვის, რომ შენი დავალებები უკეთ შევასრულო, საჭირო ადამიანები მოგიძებნო და მათთან ' +
    'დაგაკავშირო, შენი კონტაქტები მჭირდება.\n\nდაამატე კონტაქტები ამ ბმულიდან. თუ რომელიმე ' +
    `ნაბიჯი გაუგებარი იქნება, აქვე მკითხე და დაგეხმარები.\n\n${URL_MARK}`,
  en:
    'To do your tasks better, find the people you need and connect you with them, I need your ' +
    'contacts.\n\nAdd your contacts from this link. If any step is unclear, ask me right here ' +
    `and I will help.\n\n${URL_MARK}`,
  ru:
    'Чтобы лучше выполнять твои задачи, находить нужных людей и связывать тебя с ними, мне нужны ' +
    'твои контакты.\n\nДобавь контакты по этой ссылке. Если какой-то шаг будет непонятен, спроси ' +
    `меня прямо здесь, и я помогу.\n\n${URL_MARK}`,
  es:
    'Para hacer mejor tus tareas, encontrar a las personas que necesitas y ponerte en contacto con ' +
    'ellas, necesito tus contactos.\n\nAñade tus contactos desde este enlace. Si algún paso no ' +
    `queda claro, pregúntame aquí mismo y te ayudo.\n\n${URL_MARK}`,
};

/** Pure: the ask in the member's language, with their link in it. */
export function contactsAskLine(language: RunLanguage, url: string): string {
  return (CONTACTS_ASK_LINE[language] ?? CONTACTS_ASK_LINE.ka).replace(URL_MARK, url);
}

/**
 * True when the member brought no contacts of their own and was never asked.
 * Reverse ties (other people's phonebooks that hold this member, written at
 * sign-up) are not the member's contacts: counting them asked nobody, since
 * almost every new member arrives with some.
 */
async function shouldAsk(userId: number): Promise<boolean> {
  const result = await query<{ ask: boolean }>(
    `SELECT NOT EXISTS (SELECT 1 FROM "UserAlias"
                         WHERE "contactId" = $1 AND source IS DISTINCT FROM $3)
        AND NOT EXISTS (SELECT 1 FROM product_events WHERE user_id = $1 AND event = $2)
        AS ask`,
    [userId, CONTACTS_ASKED_EVENT, REVERSE_TIE_SOURCE],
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

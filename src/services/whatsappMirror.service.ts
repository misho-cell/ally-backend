import { query } from '../db/postgres/client';
import { tellInWhatsapp, whatsappChannelOn, WhatsAppOutcome } from './whatsappChannel.service';

/**
 * Misho, 25 Oct: every notification a person would get as a push also reaches
 * them in WhatsApp, if they chose it there. Not while they are reading Netai
 * itself.
 *
 * #8713 part 1 (Tornike, 4 Nov; Misho the same day, „ყველა ჩემთან დასმული
 * კითხვა შენი რეკომენდაციებით გააკეთე"): no night mode in WhatsApp — people
 * set their own quiet hours there. A WhatsApp notice goes at any hour; the
 * app's pushes still wait for the morning. What already waits is released by
 * the usual sweep.
 */
const QUERY_TIMEOUT_MS = 4_000;
const HELD_RELEASED_PER_SWEEP = 50;
const THREAD_URL_RE = /^\/chat\/(\d+)/u;

export interface MirroredNotice {
  readonly title: string;
  readonly body: string;
  readonly url?: string;
}

/** The conversation a notification opens, when it opens one. */
export function threadOfUrl(url: string | undefined): number | null {
  const match = THREAD_URL_RE.exec(url ?? '');
  return match === null ? null : Number(match[1]);
}

/**
 * Misho, 30 Nov: „ყველაფერი ახლა გააკეთე" — the WhatsApp copy no longer sends
 * anybody to the site. Netai's own notices end „…გახსენი Netai." for the lock
 * screen; in WhatsApp that sentence becomes „answer right here", in the words
 * of the template Misho approved the same day. The app's push is unchanged.
 */
const OPEN_NETAI_ENDINGS: readonly (readonly [RegExp, string])[] = [
  [/\s*გახსენი Netai\.?$/u, ' პასუხისთვის აქვე მოგვწერე.'],
  [/\s*Open Netai\.?$/u, ' Reply right here.'],
  [/\s*Открой Netai\.?$/u, ' Ответь прямо здесь.'],
  [/\s*Abre Netai\.?$/u, ' Responde aquí mismo.'],
];

/** Pure: a notice's closing „open Netai" as „answer here", in its own language. */
export function repliedHere(body: string): string {
  for (const [ending, here] of OPEN_NETAI_ENDINGS) {
    if (ending.test(body)) return body.replace(ending, here);
  }
  return body;
}

/**
 * What the person reads in WhatsApp: the notification, and no link.
 *
 * Misho, 30 Nov: „ჩვენი საიტი მხოლოდ გადახდისთვის მინდა რომ იყოს და არასდროს
 * აღარ გაუგზავნო ლინკი საიტზე გადასვლის. პასუხი ყოველთვის იქ გააგზავნე
 * საიდანაც გწერენ." The notice's `url` still names its conversation, so the
 * message is recorded against it; it is never written out.
 */
export function whatsappText(notice: MirroredNotice): string {
  const title = notice.title.trim();
  const body = repliedHere(notice.body.trim());
  return `${title === '' || body.startsWith(title) ? '' : `${title}\n`}${body}`;
}

/**
 * The notification in WhatsApp too. `reading`: the person has Netai open, so
 * nothing is sent anywhere else. Never throws.
 */
export async function mirrorToWhatsapp(
  userId: number,
  notice: MirroredNotice,
  reading: boolean,
  highValue = false,
): Promise<void> {
  if (reading || !(await whatsappChannelOn())) return;
  const text = whatsappText(notice);
  const threadId = threadOfUrl(notice.url);
  try {
    const outcome = await tellInWhatsapp(userId, text, threadId, highValue);
    // Lika's test, 30 Nov: a question that never reached WhatsApp left no line
    // at all. A notice for somebody who chose WhatsApp and was not sent says why.
    if (outcome === WhatsAppOutcome.Capped || outcome === WhatsAppOutcome.NotWorthATemplate) {
      // eslint-disable-next-line no-console
      console.log(`[whatsapp] notice for ${userId} not sent: ${outcome}`);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[whatsapp] notice for ${userId} not mirrored:`, (err as Error).message);
  }
}

/** Sends what waited for the morning. Returns how many went out. */
export async function releaseHeldWhatsapp(): Promise<number> {
  if (!(await whatsappChannelOn())) return 0;
  const due = await query<{ id: number; user_id: number; text: string; thread_id: number | null }>(
    `UPDATE whatsapp_held SET sent_at = NOW()
      WHERE id IN (SELECT id FROM whatsapp_held
                    WHERE sent_at IS NULL AND release_at <= NOW()
                    ORDER BY release_at LIMIT $1)
      RETURNING id, user_id, text, thread_id`,
    [HELD_RELEASED_PER_SWEEP],
    QUERY_TIMEOUT_MS,
  );
  for (const held of due.rows) {
    await tellInWhatsapp(held.user_id, held.text, held.thread_id);
  }
  return due.rows.length;
}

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

/** The „answer right here" sentences repliedHere writes, each at the end of a notice. */
const REPLY_HERE_ENDINGS: readonly RegExp[] = OPEN_NETAI_ENDINGS.map(
  ([, here]) => new RegExp(`\\s*${here.trim().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'u'),
);

/**
 * Pure: the notice without its closing „answer right here" — for the template,
 * whose own fixed text already ends with it (netai_notify_v2), so it is not said twice.
 */
export function withoutReplyHere(text: string): string {
  for (const ending of REPLY_HERE_ENDINGS) {
    if (ending.test(text)) return text.replace(ending, '');
  }
  return text;
}

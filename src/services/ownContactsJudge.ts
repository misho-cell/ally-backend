import { MAIN_MODEL, noThinkingFor } from './aiModels';
import { recordClaudeUsage } from './costLedger.service';
import { OwnContactInField, OwnTieKind } from './ownContactsInField';

/**
 * Misho, 1 Dec: „show only people who are certainly, or very likely, from this
 * field. Rather fewer, or tell me there is nobody, than other kinds of people."
 * Then, the same day: the check passed nobody, not even Tornike for a developer
 * request, because word rules had already dropped him (others in the network
 * know him as a developer; his own profile says ARCI). „It must not be that
 * strict; it should show someone, and say why."
 *
 * So the model reads every contact the words found, with what is known of
 * them, keeps those likely in the field, and writes for each the reason the
 * owner reads on the card. When the reading fails, nobody is kept.
 */
export const JUDGE_MAX_CONTACTS = 30;
const JUDGE_TIMEOUT_MS = 25_000;
const JUDGE_MAX_TOKENS = 1_500;
const MAX_REQUEST_CHARS = 400;
const MAX_WHY_CHARS = 140;
const USAGE_KIND = 'own_contacts_judge';

const JUDGE_PROMPT = [
  'The owner of a phone book asked for people in a field (REQUEST).',
  'Below are contacts from their own phone book, numbered: the name the owner saved them',
  'under, the owner\u2019s own label or note if any, and the work their profile states.',
  'Keep a contact when what is shown makes it likely that they work in the requested field,',
  'run or lead a company in it, or can directly deliver what is asked. A shared city alone,',
  'a general word (good, best, company, service) alone, or a look-alike word alone is not',
  'enough. Use what you know of the companies named. Keep the ones that fit; leave out',
  'only those with nothing pointing to the field.',
  'For each kept contact write `why`: one short sentence, in the language of the REQUEST,',
  'telling the owner what ties this person to the request (their work, company, role).',
  'Write `why` only from what is shown and what is plainly known of the companies named;',
  'never give a person a field or a skill that nothing shown states.',
  'Never say how other people saved them or that others saved them at all.',
  'Reply with JSON only: {"keep":[{"n":number,"why":"..."}]}. An empty list is valid.',
].join('\n');

export interface JudgeContext {
  readonly userId: string;
  readonly threadId: number;
}

/** Pure: one numbered line per contact, as the model reads them. */
export function judgeLines(contacts: readonly OwnContactInField[]): string {
  return contacts
    .map((c, i) => {
      const parts = [`${i + 1}. saved as "${c.name}"`];
      if (c.tie.value !== '') parts.push(`${c.tie.kind}: ${c.tie.value}`);
      if ((c.work ?? '') !== '') parts.push(`work: ${c.work}`);
      return parts.join(' | ');
    })
    .join('\n');
}

/** Pure: the kept numbers and their reasons from the model's reply; null when unreadable. */
export function keptReasons(reply: string, count: number): Map<number, string> | null {
  const json = /\{[\s\S]*\}/.exec(reply)?.[0];
  if (json === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const keep = (parsed as { keep?: unknown }).keep;
    if (!Array.isArray(keep)) return null;
    const kept = new Map<number, string>();
    for (const item of keep) {
      if (typeof item !== 'object' || item === null) continue;
      const { n, why } = item as { n?: unknown; why?: unknown };
      if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > count) continue;
      kept.set(n as number, typeof why === 'string' ? why.trim().slice(0, MAX_WHY_CHARS) : '');
    }
    return kept;
  } catch {
    return null;
  }
}

async function askTheModel(request: string, lines: string, context: JudgeContext): Promise<string> {
  const { default: anthropic } = await import('../config/anthropic');
  const response = await anthropic.messages.create(
    {
      model: MAIN_MODEL,
      ...noThinkingFor(MAIN_MODEL),
      max_tokens: JUDGE_MAX_TOKENS,
      system: JUDGE_PROMPT,
      messages: [
        {
          role: 'user',
          content: `REQUEST: ${request.slice(0, MAX_REQUEST_CHARS)}\n\nCONTACTS:\n${lines}`,
        },
      ],
    },
    { timeout: JUDGE_TIMEOUT_MS },
  );
  await recordClaudeUsage({
    userId: context.userId,
    kind: USAGE_KIND,
    model: MAIN_MODEL,
    usage: response.usage,
    threadId: context.threadId,
  }).catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.warn('[own-contacts] judge usage not booked:', (err as Error).message);
  });
  return response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

/** The contacts the model judges surely in the field, in their order. Never throws. */
export async function surelyInField(
  request: string,
  contacts: readonly OwnContactInField[],
  context: JudgeContext,
): Promise<OwnContactInField[]> {
  const asked = contacts.slice(0, JUDGE_MAX_CONTACTS);
  if (asked.length === 0) {
    // eslint-disable-next-line no-console
    console.info(`[own-contacts] thread ${context.threadId}: judge had nobody to read`);
    return [];
  }
  try {
    const kept = keptReasons(await askTheModel(request, judgeLines(asked), context), asked.length);
    if (kept === null) throw new Error('reply not readable');
    // eslint-disable-next-line no-console
    console.info(
      `[own-contacts] thread ${context.threadId}: judge kept ${kept.size} of ${asked.length}`,
    );
    return asked.flatMap((contact, i) => {
      const why = kept.get(i + 1);
      if (why === undefined) return [];
      return [why === '' ? contact : { ...contact, tie: { kind: OwnTieKind.Judged, value: why } }];
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `[own-contacts] thread ${context.threadId}: judge failed, nobody kept:`,
      (err as Error).message,
    );
    return [];
  }
}

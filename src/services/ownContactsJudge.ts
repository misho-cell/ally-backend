import { MAIN_MODEL, noThinkingFor } from './aiModels';
import { recordClaudeUsage } from './costLedger.service';
import { OwnContactInField } from './ownContactsInField';

/**
 * Misho, 1 Dec: „show only people who are certainly, or very likely, from this
 * field. Rather fewer, or tell me there is nobody, than other kinds of people."
 *
 * Words alone cannot be sure: a request word like „good" or a city in a saved
 * label ties a stranger to the request. So each contact the words found is
 * read by the model, with the owner's request beside it, and only those it
 * judges certainly or very likely in the field are kept. When the reading
 * fails, nobody is kept: an empty card is not sent, a doubtful one would be.
 */
export const JUDGE_MAX_CONTACTS = 30;
const JUDGE_TIMEOUT_MS = 20_000;
const JUDGE_MAX_TOKENS = 400;
const MAX_REQUEST_CHARS = 400;
const USAGE_KIND = 'own_contacts_judge';

const JUDGE_PROMPT = [
  'The owner of a phone book asked for people in a field (REQUEST).',
  'Below are contacts from their own phone book, numbered, each with the name the owner',
  'saved them under and what ties them to the request (the owner’s label, note, or the',
  'work their profile states).',
  'Keep a contact ONLY if what is shown makes it certain, or very likely, that this person',
  'works in the requested field or directly delivers what is asked. A shared city, a',
  'general word (good, best, company, service), a similar-looking word, or a guess is NOT',
  'enough. When unsure, leave them out: fewer people, or none, is the right answer.',
  'Reply with JSON only: {"keep":[numbers]}. An empty list is a valid answer.',
].join('\n');

export interface JudgeContext {
  readonly userId: string;
  readonly threadId: number;
}

/** Pure: one numbered line per contact, as the model reads them. */
export function judgeLines(contacts: readonly OwnContactInField[]): string {
  return contacts
    .map((c, i) => {
      const why = c.tie.value === '' ? c.tie.kind : `${c.tie.kind}: ${c.tie.value}`;
      return `${i + 1}. saved as "${c.name}" | ${why}`;
    })
    .join('\n');
}

/** Pure: the kept numbers from the model's reply; null when it cannot be read. */
export function keptNumbers(reply: string, count: number): Set<number> | null {
  const json = /\{[\s\S]*\}/.exec(reply)?.[0];
  if (json === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const keep = (parsed as { keep?: unknown }).keep;
    if (!Array.isArray(keep)) return null;
    return new Set(keep.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= count));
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
    const kept = keptNumbers(await askTheModel(request, judgeLines(asked), context), asked.length);
    if (kept === null) throw new Error('reply not readable');
    // eslint-disable-next-line no-console
    console.info(
      `[own-contacts] thread ${context.threadId}: judge kept ${kept.size} of ${asked.length}`,
    );
    return asked.filter((_, i) => kept.has(i + 1));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `[own-contacts] thread ${context.threadId}: judge failed, nobody kept:`,
      (err as Error).message,
    );
    return [];
  }
}

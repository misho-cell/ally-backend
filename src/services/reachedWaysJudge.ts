import { askTheJudge, JUDGE_MAX_CONTACTS, keptReasons } from './ownContactsJudge';
import { labelsOthersGave } from './ownContactsEvidence';
import { phoneDigits } from './phone';
import { PersonRow } from './researchPeopleList';

/**
 * Misho, 2 Dec: „at least three real options, each one that truly reaches the
 * right person; not the cases where it writes it does not know for sure. Keep
 * searching until it finds three real ones, unless the whole search passes 250
 * tokens."
 *
 * The full research counted as a way in everyone its words found through the
 * owner's contacts: „40 ways in" after three levels, and the answer then named
 * „Tamar, whom Levan knows; I do not know whether she works there". The people
 * the owner's contacts reach are now read the way the owner's own contacts are:
 * the model keeps only those whom what is known of them ties to what was asked,
 * with the reason; only they count, and only they are given as ways in.
 */
const USAGE_KIND = 'reached_ways_judge';

const REACHED_PROMPT = [
  'The owner asked for a person, a company or a service (REQUEST). Below are people the',
  'owner can reach through their own contacts, numbered, with what is known of each: the',
  'search row (their work or company as stated, through whom the owner reaches them) and',
  '`labels`, the words people in the network saved them under, most used first (a first',
  'name or surname among them says nothing).',
  'Keep a person only when this evidence shows they are what was asked: they work at the',
  'organisation or office the REQUEST names, work in the requested field, or run or can',
  'directly deliver what is asked. A related profession, a shared city, a general word, a',
  'look-alike word, or a label only one person used and nothing else supports is not enough.',
  'When the evidence does not show it, leave them out: fewer people, or none, is a right answer.',
  'For each kept person write `why`: one short sentence, in the language of the REQUEST,',
  'saying what ties them to the request (where they work, their role, what they do).',
  'Write `why` only from this evidence. Never quote the labels, and never say how other people',
  'saved them or that others did.',
  'Reply with JSON only: {"keep":[{"n":number,"why":"..."}]}. An empty list is valid.',
].join('\n');

export interface JudgeContext {
  readonly userId: string;
  readonly threadId: number;
}

/** Pure: one numbered line per person, as the model reads them; never a number. */
export function reachedLines(
  people: readonly PersonRow[],
  labels: ReadonlyMap<string, readonly string[]>,
): string {
  return people
    .map((person, i) => {
      const parts = [`${i + 1}. ${person.name ?? 'unnamed'}`];
      if (person.about !== '') parts.push(withoutPhoneIds(person.about));
      const saved = labels.get(phoneDigits(person.phone)) ?? [];
      if (saved.length > 0) parts.push(`labels: ${saved.join(', ')}`);
      return parts.join(' | ');
    })
    .join('\n');
}

const PHONE_LIKE_RE = /\+?\d[\d\s-]{6,}\d/gu;

/** Pure: a row's text without anything that looks like a phone number. */
function withoutPhoneIds(text: string): string {
  return text
    .replace(PHONE_LIKE_RE, '')
    .replace(/\s{2,}/gu, ' ')
    .trim();
}

/**
 * The people surely what was asked, by phone digits, each with the reason the
 * answer gives. Empty when the reading fails: a way in nobody checked is not
 * given. Never throws.
 */
export async function surelyReached(
  request: string,
  people: readonly PersonRow[],
  context: JudgeContext,
): Promise<Map<string, string>> {
  const asked = people.slice(0, JUDGE_MAX_CONTACTS);
  const sure = new Map<string, string>();
  if (asked.length === 0) return sure;
  try {
    const labels = await labelsOthersGave(asked.map((p) => p.phone));
    const reply = await askTheJudge(
      REACHED_PROMPT,
      request,
      reachedLines(asked, labels),
      context,
      USAGE_KIND,
    );
    const kept = keptReasons(reply, asked.length);
    if (kept === null) throw new Error('reply not readable');
    kept.forEach((why, n) => sure.set(phoneDigits(asked[n - 1].phone), why));
    // eslint-disable-next-line no-console
    console.info(
      `[full-research] thread ${context.threadId}: ways judge kept ${sure.size} of ${asked.length}`,
    );
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `[full-research] thread ${context.threadId}: ways judge failed, nobody kept:`,
      (err as Error).message,
    );
  }
  return sure;
}

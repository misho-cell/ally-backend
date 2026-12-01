import { query } from '../db/postgres/client';
import { recordFixedUsage } from './costLedger.service';
import { OwnContactInField } from './ownContactsInField';
import { phoneDigits } from './phone';
import { answerText, groundedCall } from './tools/geminiSearch';
import { geminiKey } from './tools/webSearchProvider';

/**
 * Misho, 1 Dec: „most of the list has no tie to the request. Check the people
 * found on the web, and check their tags well, before you write to me."
 *
 * Before the judge reads a contact it gets two more facts: the labels the
 * network saved them under (the words, counted by how many people use each,
 * for the model only), and, for the company their profile names, one line of
 * what that company does, read from the web.
 */
export const MAX_LABELS = 8;
export const MAX_COMPANIES = 10;
const COMPANIES_AT_ONCE = 4;
const LABELS_TIMEOUT_MS = 4_000;
const COMPANY_TIMEOUT_MS = 20_000;
const MAX_COMPANY_LINE_CHARS = 200;
const MIN_COMPANY_CHARS = 2;
const UNKNOWN = 'unknown';
const WEB_LEDGER = { provider: 'gemini', priceKey: 'gemini.search', kind: 'web_search' } as const;

export interface ContactEvidence {
  /** The words the network saved this person under, most used first. */
  readonly labels: readonly string[];
  /** What the company their profile names does, from the web; '' when unknown. */
  readonly companyLine: string;
}

export interface EvidenceContext {
  readonly userId: string;
  readonly threadId: number;
}

/** Pure: the company a contact's stated work names — the part after the role. */
export function companyOf(contact: OwnContactInField): string | null {
  const parts = (contact.work ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length >= MIN_COMPANY_CHARS);
  return parts.length >= 2 ? parts[parts.length - 1] : null;
}

/** The labels the network gave each phone (keyed by its digits), most used first; empty on failure. */
export async function labelsOthersGave(phones: readonly string[]): Promise<Map<string, string[]>> {
  const labels = new Map<string, string[]>();
  const stored = [...new Set(phones.map((p) => `+${phoneDigits(p)}`))].filter((p) => p !== '+');
  if (stored.length === 0) return labels;
  try {
    const result = await query<{ phone: string; tag: string }>(
      `SELECT phone, tag FROM (
         SELECT phone, tag, ROW_NUMBER() OVER (PARTITION BY phone ORDER BY COUNT(*) DESC) AS rank
           FROM "UserTags" WHERE phone = ANY($1::text[])
          GROUP BY phone, tag) ranked
        WHERE rank <= $2`,
      [stored, MAX_LABELS],
      LABELS_TIMEOUT_MS,
    );
    for (const row of result.rows) {
      const digits = phoneDigits(row.phone);
      labels.set(digits, [...(labels.get(digits) ?? []), row.tag]);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[own-contacts] labels not read:', (err as Error).message);
  }
  return labels;
}

/** Pure: the web's one line about a company, or '' when it says nothing sure. */
export function companyLineFrom(answer: string): string {
  const line = answer.trim().split('\n')[0]?.trim() ?? '';
  if (line === '' || line.toLowerCase().startsWith(UNKNOWN)) return '';
  return line.slice(0, MAX_COMPANY_LINE_CHARS);
}

/** One web reading of what a company does; '' when unknown or on failure. */
async function whatCompanyDoes(company: string, context: EvidenceContext): Promise<string> {
  const key = geminiKey();
  if (key === '') return '';
  try {
    const data = await groundedCall(
      `In one short English sentence, what does the company or organisation "${company}" ` +
        '(most likely in Georgia) do: its field and main business? If you cannot tell for sure, ' +
        `reply only: ${UNKNOWN}`,
      key,
      COMPANY_TIMEOUT_MS,
    );
    await recordFixedUsage({ ...WEB_LEDGER, userId: context.userId, threadId: context.threadId });
    return companyLineFrom(answerText(data));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[own-contacts] company not read on the web:', (err as Error).message);
    return '';
  }
}

/** What each distinct company does, at most MAX_COMPANIES of them, a few at a time. */
async function companyLines(
  companies: readonly string[],
  context: EvidenceContext,
): Promise<Map<string, string>> {
  const lines = new Map<string, string>();
  const todo = [...new Set(companies)].slice(0, MAX_COMPANIES);
  for (let i = 0; i < todo.length; i += COMPANIES_AT_ONCE) {
    const batch = todo.slice(i, i + COMPANIES_AT_ONCE);
    const read = await Promise.all(batch.map((c) => whatCompanyDoes(c, context)));
    batch.forEach((company, j) => lines.set(company, read[j]));
  }
  return lines;
}

/** The evidence for each contact, in their order. Never throws. */
export async function evidenceFor(
  contacts: readonly OwnContactInField[],
  context: EvidenceContext,
): Promise<ContactEvidence[]> {
  const companies = contacts.map(companyOf);
  const [labels, lines] = await Promise.all([
    labelsOthersGave(contacts.map((c) => c.phone)),
    companyLines(
      companies.filter((c): c is string => c !== null),
      context,
    ),
  ]);
  return contacts.map((contact, i) => {
    const company = companies[i];
    return {
      labels: labels.get(phoneDigits(contact.phone)) ?? [],
      companyLine: company === null ? '' : (lines.get(company) ?? ''),
    };
  });
}

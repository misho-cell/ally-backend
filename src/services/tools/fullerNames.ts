import { nameOnlyFromLabel } from '../labelReader.service';
import { NetworkLabel, nameWordKey, networkNamesFor } from './networkNames';
import { fetchOthersLabels } from './ownContactByNumber';
import { splitIntoWords } from './transliterate';

/**
 * Misho, 2 Dec, reading „Tornike → Levan → თამარი": „თამარი რომ წერია გვარიც
 * უნდა ეწეროს". A contact's contact who is not on Netai is named by the name
 * words of the label the bridge saved them under, and that label is often a
 * first name and a role („თამარი, the House of Justice coordinator"). Other
 * members saved the same number with the surname. When at least two of them
 * did (networkNames' floor for saying another member's word), the row carries
 * that fuller name instead of the lone first name.
 */
const ONE_WORD = 1;
/** The Georgian nominative ending: „თამარი" and „თამარ" are one name. */
const NOMINATIVE_I_RE = /i$/u;
const MIN_KEY_FOR_ENDING = 4;

/** Pure: a first name's key without its nominative ending. */
function firstNameKey(word: string): string {
  const key = nameWordKey(word);
  return key.length >= MIN_KEY_FOR_ENDING ? key.replace(NOMINATIVE_I_RE, '') : key;
}

/** Pure: every word of the label reads as a name, and there is more than one. */
function isAFullName(label: string): boolean {
  const words = splitIntoWords(label);
  return words.length > ONE_WORD && nameOnlyFromLabel(label) === label.trim();
}

/**
 * Pure: the fuller name the network knows a lone first name by — same first
 * name, every word a name, said by enough members — or null.
 */
export function fullerName(shown: string, labels: readonly NetworkLabel[]): string | null {
  const words = splitIntoWords(shown);
  if (words.length !== ONE_WORD) return null;
  const first = firstNameKey(words[0]);
  const asked = new Set([first, nameWordKey(words[0])]);
  const sayable = networkNamesFor(labels, null, asked);
  return (
    sayable.find(
      (label) => isAFullName(label) && firstNameKey(splitIntoWords(label)[0]) === first,
    ) ?? null
  );
}

interface NamedRow {
  readonly name: string | null;
  readonly phone: string;
  readonly is_member?: boolean;
}

function needsASurname(row: NamedRow): boolean {
  return (
    row.is_member !== true && row.name !== null && splitIntoWords(row.name).length === ONE_WORD
  );
}

/** The rows, each lone first name of a non-member given its fuller name where the network has one. Never throws. */
export async function withFullerNames<T extends NamedRow>(
  userId: string,
  rows: readonly T[],
): Promise<T[]> {
  const asked = rows.filter(needsASurname);
  if (asked.length === 0) return [...rows];
  try {
    const labels = await fetchOthersLabels(
      userId,
      asked.map((row) => row.phone),
    );
    return rows.map((row) => {
      if (!needsASurname(row) || row.name === null) return row;
      const fuller = fullerName(row.name, labels.get(row.phone) ?? []);
      return fuller === null ? row : { ...row, name: fuller };
    });
  } catch (err: unknown) {
    // eslint-disable-next-line no-console
    console.warn('[second-degree] fuller names not read:', (err as Error).message);
    return [...rows];
  }
}

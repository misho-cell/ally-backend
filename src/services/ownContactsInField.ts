import { phoneDigits } from './phone';
import { georgianToLatin } from './tools/transliterate';

/**
 * Misho, 24 Nov: „the search answer names three to five ways in. Then let it
 * run over my own contacts too, and show everyone there with any tie to this
 * field — these people are also in your contacts, could they interest you?"
 *
 * The full research already found them: its own-contacts levels list every
 * contact saved under the request's words (or words of the same meaning) and
 * every contact the owner's own notes tie to it. The answer names only the best
 * few. This takes the rest, strongest tie first, each with one reason built
 * from what the owner can see — never another person's label.
 */

/** Why a contact is in the list, as the card says it. */
export enum OwnTieKind {
  /** The owner's own label for them. */
  Label = 'label',
  /** The work their own profile states. */
  Work = 'work',
  /** A note the owner saved about them. */
  Note = 'note',
  /** Only other people's phones tie them to this; their words are not quoted. */
  OthersLabels = 'others',
  /** Found, with nothing about them that may be said (their own self-description). */
  Plain = 'plain',
  /** Misho, 1 Dec: the model read them and says, in the owner's terms, why they fit. */
  Judged = 'judged',
}

export interface OwnTie {
  readonly kind: OwnTieKind;
  /** What is shown after the reason; empty for the kinds that quote nothing. */
  readonly value: string;
}

export interface OwnContactInField {
  readonly phone: string;
  readonly name: string;
  readonly tie: OwnTie;
  /** How many of the research's own-contact searches found them. */
  readonly hits: number;
  /** The work their own profile states, for the model only; '' when none. */
  readonly work?: string;
  /** Found through the words other people saved them under; never shown to the owner. */
  readonly othersSay?: string;
}

/** A tag shown in the reason, at most this many. */
const MAX_TAGS_SHOWN = 2;
/** A word's first letters that must appear in a tag for it to be the matching one. */
const STEM_LETTERS = 4;
/**
 * Misho, 1 Dec: „until you are sure the person is from this field, don't send
 * them". A long word keeps most of itself: „interior" no longer matches
 * „intern", while a Georgian ending still changes freely.
 */
const STEM_SHARE = 0.75;
const WORD_START = /[\s,.;:!?„"“”()/-]/u;
/** A reason longer than this is cut: it is one line. */
const MAX_REASON_CHARS = 80;
/** An owner's hidden note is matched, never shown (searchByInsight writes this). */
const HIDDEN_NOTE_MARK = '[';

type Row = Readonly<Record<string, unknown>>;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function texts(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter((t): t is string => t !== null) : [];
}

function clipped(value: string): string {
  return value.length > MAX_REASON_CHARS ? `${value.slice(0, MAX_REASON_CHARS)}…` : value;
}

/** The phone a row is about: the tag search says `phone`, the notes search `contact_id`. */
function phoneOf(row: Row): string | null {
  const phone = text(row.phone) ?? text(row.contact_id);
  return phone !== null && phoneDigits(phone) !== '' ? phone : null;
}

/** The people at a result's top; a person's own bridges are theirs, not listed. */
export function personRecordsIn(value: unknown): Row[] {
  const rows: Row[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const row = node as Row;
    if (phoneOf(row) !== null) {
      rows.push(row);
      return;
    }
    Object.values(row).forEach(visit);
  };
  visit(value);
  return rows;
}

/** Someone the owner holds: not a number that only holds the owner, nor a note about a stranger. */
export function isOwnContact(row: Row): boolean {
  if (row.they_saved_you === true) return false;
  // Lika, 27 Nov: a row the owner saved under no name of her own is not hers to be offered.
  if ('saved_as' in row && text(row.saved_as) === null) return false;
  if ('in_your_contacts' in row) return row.in_your_contacts === true;
  if ('matched' in row) return false;
  return true;
}

/** The request's words cut to their first letters, so a tag in another form still matches. */
export function stemsOf(words: string): string[] {
  return [
    ...new Set(
      words
        .toLocaleLowerCase()
        .split(/[\s,.;:!?„"“”()]+/u)
        .filter((w) => [...w].length >= STEM_LETTERS)
        .map((w) => [...w].slice(0, stemLength([...w].length)).join('')),
    ),
  ];
}

/** The owner's tags that carry one of the words first, else the first tags. */
function tagsShown(tags: readonly string[], stems: readonly string[]): string[] {
  const matching = tags.filter((t) => stems.some((s) => t.toLocaleLowerCase().includes(s)));
  return (matching.length > 0 ? matching : tags).slice(0, MAX_TAGS_SHOWN);
}

/** One reason a contact is here, from what the owner may see. */
export function tieOf(row: Row, stems: readonly string[]): OwnTie {
  if (row.found_by_their_own_work !== undefined) return { kind: OwnTieKind.Plain, value: '' };
  const notes = texts(row.matched).filter((n) => !n.startsWith(HIDDEN_NOTE_MARK));
  if (notes.length > 0) return { kind: OwnTieKind.Note, value: clipped(notes[0]) };
  const tags = texts(row.tags);
  if (row.found_by_others_labels !== true && tags.length > 0) {
    return { kind: OwnTieKind.Label, value: clipped(tagsShown(tags, stems).join(', ')) };
  }
  const work = [text(row.jobPosition), text(row.employer)].filter((w): w is string => w !== null);
  if (work.length > 0) return { kind: OwnTieKind.Work, value: clipped(work.join(', ')) };
  if (row.found_by_others_labels === true) return { kind: OwnTieKind.OthersLabels, value: '' };
  return { kind: OwnTieKind.Plain, value: '' };
}

/** How much a reason says: the owner's own words first, a bare mention last. */
const TIE_STRENGTH: Readonly<Record<OwnTieKind, number>> = {
  [OwnTieKind.Judged]: 5,
  [OwnTieKind.Label]: 4,
  [OwnTieKind.Note]: 3,
  [OwnTieKind.Work]: 2,
  [OwnTieKind.OthersLabels]: 1,
  [OwnTieKind.Plain]: 0,
};

/**
 * Lika, 27 Nov (second review): „random acquaintances, and about some it says
 * they are in someone else's phone". A card line must say, in the owner's own
 * terms, why this person fits: her label, her note, or their work. A tie only
 * other people's phones show, or one with nothing that may be said, is not
 * offered.
 */
const SAYS_WHY: ReadonlySet<OwnTieKind> = new Set([
  OwnTieKind.Label,
  OwnTieKind.Note,
  OwnTieKind.Work,
]);

/** Lika, 27 Nov: as the owner saved them — the registered name read as someone she did not know. */
function nameOf(row: Row): string | null {
  return text(row.saved_as) ?? text(row.name);
}

/** A stem in a value, in either script: „Tbilisi" carries „თბილ". */
/** The work a row's own profile states, '' when none. */
function workOf(row: Row): string {
  return [text(row.jobPosition), text(row.employer)]
    .filter((w): w is string => w !== null)
    .join(', ');
}

/** Pure: how many of a word's first letters a tag must carry. */
function stemLength(letters: number): number {
  return Math.max(STEM_LETTERS, Math.ceil(letters * STEM_SHARE));
}

/** Pure: whether `stem` begins one of the words of `value`. */
function startsAWord(value: string, stem: string): boolean {
  let at = value.indexOf(stem);
  while (at !== -1) {
    if (at === 0 || WORD_START.test(value[at - 1])) return true;
    at = value.indexOf(stem, at + 1);
  }
  return false;
}

function carriesStem(value: string, stem: string): boolean {
  const lower = value.toLocaleLowerCase();
  const latin = georgianToLatin(lower).toLocaleLowerCase();
  return startsAWord(lower, stem) || startsAWord(latin, georgianToLatin(stem).toLocaleLowerCase());
}

function carries(values: readonly string[], stems: readonly string[]): boolean {
  return values.some((v) => stems.some((s) => carriesStem(v, s)));
}

/**
 * Giorgi, 30 Nov („a plot of land in Tbilisi, on the city's balance, to
 * auction"): the card offered six contacts whose notes the search had matched
 * on „Tbilisi" alone — „city: Tbilisi", or a Tbilisi company. A note saved
 * under a residence key states where someone lives; the request's words it
 * carries are the request's place, not its field. Read from the notes found,
 * not from a list of places.
 */
const RESIDENCE_KEYS: readonly string[] = ['city', 'country'];
const NOTE_KEY_RE = /^\s*([\p{L}_ ]+?)\s*:/u;

function isResidenceNote(note: string): boolean {
  const key = NOTE_KEY_RE.exec(note)?.[1]?.trim().toLocaleLowerCase();
  return key !== undefined && RESIDENCE_KEYS.includes(key);
}

/** The request's words that a residence note matched: its place. */
export function placeStems(rows: readonly Row[], stems: readonly string[]): Set<string> {
  const residence = rows.flatMap((row) => texts(row.matched)).filter(isResidenceNote);
  return new Set(stems.filter((stem) => carries(residence, [stem])));
}

/** A contact whose matched notes carry the request's place and nothing else of it. */
export function onlyThePlace(
  row: Row,
  stems: readonly string[],
  places: ReadonlySet<string>,
): boolean {
  if (places.size === 0) return false;
  const notes = texts(row.matched);
  const carried = stems.filter((stem) => carries(notes, [stem]));
  return carried.length > 0 && carried.every((stem) => places.has(stem));
}

/**
 * Misho, 26 Nov: „only the ones really in that field". A contact is in it when
 * something about their work says so: the owner's note, a tag or job that
 * carries the request, other people's labels, or their own stated work. A
 * request word found only in the saved name (a place, a nickname), tags and a
 * job that say something else, or a row with nothing at all, is not a tie.
 */
export function isInField(row: Row, stems: readonly string[]): boolean {
  if (row.found_by_their_own_work !== undefined || row.found_by_others_labels === true) return true;
  if (texts(row.matched).length > 0) return true;
  const tags = texts(row.tags);
  const work = [text(row.jobPosition), text(row.employer)].filter((w): w is string => w !== null);
  if (carries([...tags, ...work], stems)) return true;
  // Lika, 27 Nov: a search hit whose tags and work say nothing of the field (a
  // partner at a consultancy, under „printing") is not in it.
  return false;
}

/**
 * Every own contact the research's own-contact results name, once each, ranked
 * by how many searches found them and then by how much their reason says.
 * `left` takes out who the answers already gave or who was written to.
 * `placeWords` are the request's place as the research found it (researchPlaces).
 */
export function ownContactsInField(
  results: readonly object[],
  words: string,
  left: (phone: string, name: string) => boolean,
  placeWords: readonly string[] = [],
  strict: boolean = true,
): OwnContactInField[] {
  const allStems = stemsOf(words);
  const rows = results.flatMap(personRecordsIn);
  const places = new Set([...placeStems(rows, allStems), ...stemsOf(placeWords.join(' '))]);
  const stems = allStems.filter((stem) => !places.has(stem));
  const byPhone = new Map<string, OwnContactInField>();
  for (const row of rows) {
    if (onlyThePlace(row, allStems, places)) continue;
    const phone = phoneOf(row);
    const name = nameOf(row);
    if (phone === null || name === null || !isOwnContact(row) || !isInField(row, stems)) continue;
    const tie = tieOf(row, stems);
    // Misho, 1 Dec: the model reads every contact the words found, with what
    // other people call them; only the card's own word rules stay strict.
    if (strict && !SAYS_WHY.has(tie.kind)) continue;
    // Lika, 27 Nov (third review): a bookkeeper and a lawyer under „office to
    // rent" — found by other people's labels, shown with their own unrelated
    // job. The reason shown must itself carry the field; the owner's own note
    // matched the search, so it does.
    if (strict && tie.kind !== OwnTieKind.Note && !carries([tie.value], stems)) continue;
    const digits = phoneDigits(phone);
    const seen = byPhone.get(digits);
    const better = seen === undefined || TIE_STRENGTH[tie.kind] > TIE_STRENGTH[seen.tie.kind];
    byPhone.set(digits, {
      phone: seen?.phone ?? phone,
      name: seen?.name ?? name,
      tie: better ? tie : seen.tie,
      hits: (seen?.hits ?? 0) + 1,
      work: seen?.work || workOf(row),
      othersSay: seen?.othersSay || (text(row.others_saved_as) ?? ''),
    });
  }
  return [...byPhone.values()]
    .filter((c) => left(c.phone, c.name))
    .sort((a, b) => b.hits - a.hits || TIE_STRENGTH[b.tie.kind] - TIE_STRENGTH[a.tie.kind]);
}

// ── The card ─────────────────────────────────────────────────────────────────

export const OWN_CONTACTS_KIND = 'own_contacts_in_field';
/** Misho, 24 Nov: „10 is enough", in the app and in WhatsApp alike. */
export const MAX_OWN_CONTACTS_SHOWN = 10;
/** Kept before the reply is known, so ten are still left once it has named some. */
const MAX_OWN_CONTACTS_KEPT = 60;
/** A name shorter than this is not looked for in the reply: it would match inside words. */
const MIN_NAME_CHARS = 3;

/** Whether the reply already names this person. */
export function replyNames(reply: string, name: string): boolean {
  const lower = name.toLocaleLowerCase();
  return [...lower].length >= MIN_NAME_CHARS && reply.toLocaleLowerCase().includes(lower);
}

function contactPayload(contact: OwnContactInField): Record<string, unknown> {
  return { name: contact.name, tie: contact.tie.kind, value: contact.tie.value };
}

/** The research's contacts as a pending item, before the reply is known. */
export function ownContactsItem(contacts: readonly OwnContactInField[]): {
  kind: string;
  task_id: null;
  payload: Record<string, unknown>;
} | null {
  if (contacts.length === 0) return null;
  return {
    kind: OWN_CONTACTS_KIND,
    task_id: null,
    payload: { contacts: contacts.slice(0, MAX_OWN_CONTACTS_KEPT).map(contactPayload) },
  };
}

/**
 * The card once the reply is written: who it named comes off, and the best ten
 * of the rest are shown — fewer when fewer are left. Null when nobody is left.
 */
export function ownContactsAfterReply(
  payload: Record<string, unknown>,
  reply: string,
): Record<string, unknown> | null {
  const contacts = Array.isArray(payload.contacts)
    ? (payload.contacts as Record<string, unknown>[])
    : [];
  const left = contacts.filter((c) => {
    const name = text(c.name);
    return name !== null && !replyNames(reply, name);
  });
  if (left.length === 0) return null;
  return { contacts: left.slice(0, MAX_OWN_CONTACTS_SHOWN) };
}

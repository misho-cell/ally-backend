import { query, poolPressure } from '../../db/postgres/client';

const SECOND_DEGREE_QUERY_TIMEOUT_MS = 15_000;

import { getSession } from '../../db/neo4j/client';
import { getCompositeKeyForUser } from '../../services/neo4j.keys';
import {
  buildMeaningWordGroups,
  NO_MEANINGS,
  toWordStartPattern,
  WordMeanings,
} from './transliterate';
import { needPattern } from './needWords';
import { getExcludedPhones } from '../block.service';
import { fetchExclusionsForPhones } from './contactExclusions';
import { phoneDigits } from '../phone';
import { OwnerTie, ownerTiesTo, tieToShow, UNKNOWN_TIE } from '../ownerTies';
import {
  byLinkWeight,
  colourWhy,
  LinkColours,
  linkColours,
  linkKey,
  NO_LINK_COLOURS,
} from '../colourLinks';
import { normalizePhone } from '../phone';
import { notAnExcludedHolder } from '../excludedHolders.service';
import { collapseMergedPhones } from './mergedIdentities';
import { rolesFromLabels } from './labelEmployer';
import { nameOnlyFromLabel } from '../labelReader.service';
import { withFullerNames } from './fullerNames';
import { foldedLower, toMtavruli } from './georgianCase';
import { FOUND_BY_OWN_WORK_NOTE } from './searchByTag';
import { withEveryHolder } from './everyHolder';
import { holdersOnly, ownerCommunityPhonesOrNone, ownerHolderPhonesOrNone } from './ownerHolders';
import { MATCHED_RESEARCH_STATUSES, RESEARCH_SOURCE } from '../researchFactsView';
import {
  COMPANY_TIES_SQL,
  evidenceScore,
  PROFILE_KEYS_MATCHED,
  SENSITIVE_FACT_TYPES,
} from './searchableData';

/**
 * ⚠️ ROWS 285 AND 286 — THE SECOND CIRCLE WAS FOUND AND THEN NOT SAID.
 *
 * Giorgi's run: eight second-circle lawyers came back, and the plan said only
 * „through the founder" — no names, no other bridges, and nowhere a reason
 * why this bridge rather than another. The rows held all of it; nothing said
 * which bridge holds how many of them, and nothing asked for the names.
 *
 * So the result carries both: each bridge with how many of these people it
 * knows (the founder's own example of a reason: „knows 5 of the lawyers
 * found"), and one rule for presenting them.
 */
const MAX_BRIDGES_SUMMARISED = 10;

export const SECOND_CIRCLE_PRESENTATION =
  'Name EVERY fitting person here with their OWN bridge, one line each — never collapse them ' +
  'into „through X". Give each one plain reason from this result: their role (as the rules above ' +
  'allow), and who knows them — a bridge holding several of them says so („knows 3 of the people ' +
  'found", from `bridges`). A nameless row is described, not named. Never mention how anyone ' +
  'saved them. Rank by the field of the need (row 297): for a land sale a real-estate lawyer ' +
  'comes before a telecom company’s lawyer; anyone from another field comes later, and you say so. ' +
  // Row 288, the seat's 878: a reply offered „or by invitation" for 36 people
  // the owner does not hold. Nobody here is in the owner's phonebook — the
  // query drops everyone who is — so the bridge is the only way in.
  'Nobody here is in the owner’s phonebook (in_your_contacts false): the ONLY way to them is ' +
  'through their bridge. Never offer to invite them and never offer to ask them directly.';

interface BridgeCount {
  readonly name: string | null;
  readonly phone: string;
  readonly knows: number;
}

export function bridgesSummary(
  rows: readonly { via_contacts: readonly { name: string | null; phone: string }[] }[],
): BridgeCount[] {
  const byPhone = new Map<string, { name: string | null; knows: number }>();
  for (const row of rows) {
    const seen = new Set<string>();
    for (const bridge of row.via_contacts) {
      if (seen.has(bridge.phone)) continue;
      seen.add(bridge.phone);
      const entry = byPhone.get(bridge.phone) ?? { name: bridge.name, knows: 0 };
      entry.knows += 1;
      byPhone.set(bridge.phone, entry);
    }
  }
  return [...byPhone.entries()]
    .map(([phone, e]) => ({ name: e.name, phone, knows: e.knows }))
    .sort((a, b) => b.knows - a.knows)
    .slice(0, MAX_BRIDGES_SUMMARISED);
}

/** Row 296: said once per nameless row, so the model neither invents a name nor quotes the label. */
/**
 * #499 / #500 (Ninia, thread 30487): the reply printed „(სახელი ვერ დავადასტურე
 * ოფიციალურ გვერდზე) (Paysera Bank Georgia-ს ხელმძღვანელი)" — a placeholder in
 * brackets where a name goes. The note said what to describe and not what
 * never to write. It says both now.
 */
const NAME_WITHHELD_NOTE =
  'No name to show: how the bridge saved this person is private. Say it in words, by who ' +
  'knows them and what they do — e.g. „one more person through Tornike, who heads a bank" — ' +
  'and never write a placeholder, a bracket or „name not confirmed" where a name would be. ' +
  'For an introduction pass target_phone.';
import {
  applyRelationshipWarmth,
  relationshipTouchedPhones,
} from '../contactRelationships.service';
import { OWNERSHIP } from './searchResultMeta';
import { searchDidNotFinish } from './searchDidNotFinish';
import {
  accountStateFor,
  fetchAccountStates,
  isMemberPhone,
  isSubscriberPhone,
  netaiNotUsedYet,
} from './membership';

/**
 * Ticket 20 row 108, second pass — a ceiling on how much work one query may ask
 * for, and the first pass of it was wrong in two ways worth writing down.
 *
 * The cost of this search is (rows the bridges own) x (patterns), and only the
 * second factor is under anybody's control. Measured on account 501 against the
 * live base, the whole query, both halves and the ranking:
 *
 *    3 patterns    4.9 s
 *    9 patterns   10.2 s
 *   13 patterns   12.3 s
 *   51 patterns   times out at 15 s and returns nobody
 *
 * The first pass counted WORDS and allowed eight of them. Both halves of that
 * were wrong, and goal 4522 showed it within the hour:
 *
 *   13:34:49 [second-degree] user 501: query had 17 word groups (51 patterns);
 *            searching the first 8
 *
 * WORDS ARE THE WRONG UNIT. A Georgian word carries about three transliteration
 * variants, so eight words is roughly twenty-four patterns — well past the
 * twelve-ish that fits in the budget. Patterns are what the database runs, so
 * patterns are what gets counted.
 *
 * AND „THE FIRST N" IS THE WRONG N. The eight it kept were „გამარჯობა, მაქვს,
 * კონსერვების, საწარმო, მაგრამ, მიჭირს, მარკეტინგში, ამისთვის" — the greeting
 * and the filler. I assumed the front of a sentence carries the meaning; in a
 * Georgian sentence the need comes last. So the words that can never be
 * anybody's tag are dropped BEFORE the count, and the ceiling is applied to
 * what is left.
 *
 * None of this is the real fix, and it must not be mistaken for one: the
 * opening search sends the distiller's short phrase, and the distiller
 * understands the sentence in a way a word list never will. This is the
 * backstop for the path where that did not happen — and on 4522 it did not.
 */

/**
 * Words that are never a tag. Not a general stopword list: every entry is a
 * word that appeared in a real query on the board and cost a full pass over
 * 885,942 rows to match nobody. Kept short and specific for that reason — a
 * long list guessed in advance would eventually drop a word somebody really
 * did write in their phonebook.
 */
const NEVER_A_TAG = new Set([
  // greetings and connectives
  'გამარჯობა',
  'მაგრამ',
  'და',
  'ან',
  'რომ',
  'რომელიც',
  'ესეც',
  'ამისთვის',
  'hello',
  'hi',
  'but',
  'and',
  'or',
  'that',
  'which',
  'for',
  'with',
  'the',
  'a',
  'an',
  // having and needing — the shape of every goal sentence
  'მაქვს',
  'მყავს',
  'არის',
  'მჭირდება',
  'გვჭირდება',
  'დამჭირდა',
  'მინდა',
  'ვეძებ',
  'ვეძებთ',
  'საჭიროა',
  'მიჭირს',
  'დამეხმარება',
  'დამეხმარე',
  'i',
  'we',
  'need',
  'want',
  'looking',
  'find',
  'help',
  'me',
  'my',
]);

/**
 * The most patterns one query may run — and this number was tuned on the wrong
 * instrument twice, so the reasoning matters more than the value.
 *
 * My measurements were taken through the read-only endpoint, running the same
 * query shape over and over. Every one of them was WARM: `Buffers: shared hit
 * 68,347, read 1`. Production's first second-circle call of a run is cold, and
 * the tester's three sentences on baea336 say what that costs:
 *
 *   goal 4621   9 patterns (capped from 51)   17.5 s   <- I predicted 10.2
 *   goal 4622   a 3-word English distillation 15.2 s
 *   goal 4623   7 patterns (capped from 10)   11.8 s
 *
 * and in those same three runs, the model's OWN second-degree calls, with
 * queries of the same size, a few seconds later: 6.9, 7.4, 8.4, 8.8 s. Same
 * shape, half the time, because by then the pages are in memory.
 *
 * So the pattern count is NOT the dominant cost on the call that matters, and a
 * ceiling tuned to it cannot buy what I said it would. Worse, at 9 it started
 * taking things it should not: goal 4623's query was distilled properly to
 * „ქორწილის ფოტოგრაფი ქუთაისი", ten patterns, and the cap threw away the city.
 *
 * Fifteen. High enough that a distilled query — two to four words, which is
 * what the distiller produces — is never touched, and low enough that Ninia's
 * 51-pattern sentence still cannot reach the database. That is the whole of
 * what a backstop should do. The first call being cold is a different problem
 * and needs a different fix; capping words was never going to solve it.
 */
const MAX_QUERY_PATTERNS = 15;

/**
 * Fit the query inside the budget by dropping SPELLINGS, not WORDS.
 *
 * 22 September. Closing row 222's asymmetry gave „bugalteri" two more Latin
 * readings, and that pushed „marketing agency" from fourteen patterns to
 * seventeen — so this function, which kept whole groups until the budget ran
 * out, threw „agency" away entirely. A two-word query searching for one word.
 *
 * THAT IS ROW 110's OWN FAILURE, arriving through the back door, and the
 * comment above already promised it could not happen: „high enough that a
 * distilled query — two to four words — is never touched". It was true when it
 * was written and a change three files away made it false.
 *
 * So the cap trims INSIDE the words now. Every word keeps its primary spelling
 * first, and what budget is left goes round-robin through the alternatives —
 * the same shape as `cappedFuzzyTerms` in the tag search, for the same reason.
 * Losing a spelling of a word costs some recall on that word; losing the word
 * costs the whole intersection that makes „Dachi Axel" find one person instead
 * of a hundred and fifty.
 *
 * A sentence with more WORDS than the budget has patterns is the one case
 * where words still have to go — Ninia's fifty-one-pattern sentence is why the
 * backstop exists at all — and it is reported as before.
 */
export function cappedGroups(groups: string[][], userId: string): string[][] {
  const meaningful = groups.filter((g) => !NEVER_A_TAG.has(g[0] ?? ''));
  const candidates = meaningful.length > 0 ? meaningful : groups;
  const total = candidates.reduce((n, g) => n + g.length, 0);
  if (candidates.length === groups.length && total <= MAX_QUERY_PATTERNS) return groups;

  // More words than the budget can hold even one pattern each: the old
  // behaviour, because there is nothing to trim within a single term.
  const words = candidates.slice(0, Math.max(1, MAX_QUERY_PATTERNS));
  const kept = words.map((group) => group.slice(0, 1));
  let patterns = kept.length;
  for (let depth = 1; patterns < MAX_QUERY_PATTERNS; depth += 1) {
    let addedThisRound = false;
    for (let i = 0; i < words.length && patterns < MAX_QUERY_PATTERNS; i += 1) {
      const term = words[i][depth];
      if (term === undefined) continue;
      kept[i].push(term);
      patterns += 1;
      addedThisRound = true;
    }
    if (!addedThisRound) break;
  }

  if (patterns === total && kept.length === groups.length) return groups;
  // eslint-disable-next-line no-console
  console.warn(
    `[second-degree] user ${userId}: query had ${groups.length} word groups ` +
      `(${groups.flat().length} patterns); searching ${kept.length} word(s), ` +
      `${patterns} pattern(s): ${kept.map((g) => g[0]).join(' ')}`,
  );
  return kept;
}

/** How many second-degree searches are inside the function right now. */
let inFlightSearches = 0;

/**
 * Ticket 20 row 108 — the pool at the start of the search AND at its end.
 *
 * The start reading, shipped in 83b3f03, answered the seat's question and then
 * asked a louder one. Six searches on 18 September at 18:03:18-23:
 *
 *   inflight 1  waiting 0  total 4  key  161 ms   sql 2114   3713 ms
 *   inflight 2  waiting 1  total 4  key  159 ms   sql 1260
 *   inflight 3  waiting 2  total 4  key  154 ms   sql 2027
 *   inflight 4  waiting 3  total 4  key  160 ms   sql 1090
 *   inflight 5  waiting 4  total 4  key 1213 ms   sql 3058   6366 ms
 *   inflight 6  waiting 5  total 4  key 1226 ms   sql 5516   8798 ms
 *
 * `waiting` is exactly `inflight - 1` on all six, and `key` — a single small
 * lookup, 160 ms all day — costs a second and a quarter on the two with the
 * most waiters. Meanwhile `total` never leaves 4 although the pool's max is
 * ten, and `graph`, which goes to Neo4j and not through this pool at all,
 * sits flat at ~1,200 ms the whole time and says the machine is not generally
 * saturated.
 *
 * A pool that is QUEUEING while it is four short of its own maximum is the
 * thing to explain, and I do not have the reading that explains it: whether
 * `total` climbs toward ten during the burst and falls back between bursts is
 * the difference between „the pool is too small" and „the pool keeps throwing
 * its connections away". So the line carries both ends now. One more burst
 * answers it, and it costs nothing to ask.
 */
function poolLine(
  start: { total: number; idle: number; waiting: number },
  end: { total: number; idle: number; waiting: number },
): string {
  return (
    `${start.total}/${start.idle}idle/${start.waiting}waiting` +
    ` → ${end.total}/${end.idle}idle/${end.waiting}waiting`
  );
}

const MAX_FRIEND_PHONES = 3000;

/** Bounded like every query on this path; the phonebook read is one indexed scan. */
const PHONEBOOK_TIMEOUT_MS = 5_000;

/**
 * The owner's saved contacts, as phones — what the graph's CONTACT edges
 * mirror. Used only when the graph has none for this owner (see F5 above).
 */
export async function phonebookPhones(userId: string): Promise<string[]> {
  const result = await query<{ phone: string }>(
    `SELECT DISTINCT phone FROM "UserAlias"
      WHERE "contactId" = $1::int AND NULLIF(TRIM(phone), '') IS NOT NULL
      LIMIT ${MAX_FRIEND_PHONES}`,
    [userId],
    PHONEBOOK_TIMEOUT_MS,
  );
  return result.rows.map((r) => r.phone);
}
// A target reachable through MORE mutuals is a stronger, more-verified bridge —
// rank by that and cap at a real limit, so the right connection isn't lost in an
// arbitrary unordered slice (was an unranked LIMIT 20).
/**
 * Row 298: 30 of 36. Measured 30 Sep over seven days: 29 of 348 second-circle
 * searches reached 30 rows (~15,600 characters). The decorate phase costs
 * ~9 ms a row over its fixed ~440 ms, so 50 adds well under half a second
 * and about 10,000 characters, and only on the few searches that reach it.
 * The true total rides with it (b9bb877).
 */
const SECOND_DEGREE_RESULT_LIMIT = 50;

/**
 * ROW 298, the seat's 875: Test 70's bridge holds 36 lawyers, the second
 * circle returned 30, and the reply said „about 30" — the direct search tells
 * its true total and this one did not. The ranking now counts every match
 * before the LIMIT, and the result says both numbers.
 */
function trueTotal(
  sqlRows: readonly { total_matches: string | number | null }[],
  excluded: number,
  merged: { readonly rows: readonly unknown[]; readonly collapsed: number },
): number {
  const counted = Number(sqlRows[0]?.total_matches ?? 0);
  const total = counted - excluded - merged.collapsed;
  return Math.max(total, merged.rows.length);
}

function cappedTotalNote(total: number, shown: number): string {
  return (
    `${total} people matched in the second circle; the best ${shown} are shown. Tell the owner ` +
    `the true total („${total}, showing ${shown}"), never „about ${shown}".`
  );
}
const WEAK_TIE_SIGNAL_CAP = 3;

/**
 * If the second-degree query matches contacts the user ALREADY holds directly,
 * record a weak-tie signal on those edges (they asked for a path instead of
 * calling). Consumed as a down-rank when this user appears as a via-bridge in
 * other users' results. Best-effort — never blocks or fails the search.
 */
async function recordWeakTieSignals(userId: string, likeTerms: string[]): Promise<void> {
  if (likeTerms.length === 0) return;
  const likeOr = likeTerms.map((_, i) => `LOWER(alias) LIKE $${i + 2}`).join(' OR ');
  await query(
    `INSERT INTO weak_tie_signals (user_id, contact_phone)
     SELECT DISTINCT $1::int, phone
     FROM "UserAlias"
     WHERE "contactId" = $1 AND (${likeOr})
     LIMIT ${WEAK_TIE_SIGNAL_CAP}
     ON CONFLICT (user_id, contact_phone) DO NOTHING`,
    [userId, ...likeTerms],
  );
}

// Engine T15: "match strength returned, fact text never" (ticket 6, 20 Aug
// spec; named load-bearing again in the P0 round — this is the mechanism
// aggregate crowd evidence is supposed to reach a searcher through WITHOUT
// disclosure). A second-degree target's employer/jobPosition only surface
// when a fact is public or the searcher's own (privacy-correct — see
// fe/fj above) — which starves to null for almost every real second-degree
// case today (T10, 4 consecutive rounds: 0 of 936+ facts product-wide are
// public yet). signal_strength answers a narrower, safe question instead:
// "how well does this person match the query", scored from EVERY signal on
// them — public or not, anyone's tag or fact — while the actual matched
// word never leaves this function. Two components: how many DISTINCT
// contributors tagged them with a matching word (crowd corroboration, the
// Dato Q7 pattern — 22 people independently calling one man "shpana" is
// real signal even though no single submission is public), and whether any
// fact at all (public or private) matches — a coarse "yes/no" so a single
// private submission still helps rank without ever being readable.
const SIGNAL_TAG_WEIGHT = 0.15;
const SIGNAL_TAG_CAP = 3;
const SIGNAL_FACT_WEIGHT = 0.5;
const SIGNAL_MAX = 1.0;

// The 20 Aug spec, verbatim: "Facts tagged sensitive (health, money,
// politics, religion, love life) or ugly/unlawful are excluded from
// signalling entirely." No moderation classifier for "ugly/unlawful" exists
// in this codebase — this denylist is a real but partial safeguard, not the
// full spec; flagged honestly, not silently shipped as complete. 'note' is
// excluded outright — it's this codebase's own catch-all for "personal or
// ambiguous" content (contactFacts.service.ts's moderation comment), the
// exact shape sensitive material accumulates as, so it never contributes
// even without a category match.
// 'note' left this list on 1 Sep with the pointer denylist it mirrors: a note
// now carries a per-value public/matchable/private verdict, and excluding the
// whole category here scored every note-based pointer at exactly 0 — the
// founder's live run returned four pointers, all strength 0, while a
// need-based one scored 0.5. Same list, same reasoning, or the number lies.
const SIGNAL_EXCLUDED_FIELD_TYPES = SENSITIVE_FACT_TYPES;

// Where a second-degree row's title and employer come from, in preference
// order (ticket 9 task 25). Both are read privacy-scoped: a PUBLIC fact, or
// one the searcher wrote themselves.
const TITLE_FACT_FIELDS = ['role', 'occupation'];
const EMPLOYER_FACT_FIELDS = ['employer', 'affiliation'];

/**
 * Misho, 13 Nov (a real member's „freelance B2B sales" search): the second
 * circle matched facts of four kinds only, so Likuna, whose „B2B sales;
 * freelance business development" sat under expertise, never came up. It now
 * reads what the owner's own circle reads: every kind of fact but the
 * sensitive ones, researched facts that are confirmed or possible, and the
 * member's own profile and offers.
 */
/**
 * The sensitive kinds never point at anyone. A need does (the founder's third
 * state, 1 Sep: „looking for an investor" answers a search for an investor).
 */
const FACT_TYPES_NEVER_MATCHED = SIGNAL_EXCLUDED_FIELD_TYPES;

// Exported for T15's empty-case fallback in searchByInsight (ticket 7 task
// 10) — ONE strength vocabulary product-wide, never a re-guessed copy.
export async function fetchSignalStrength(
  phones: string[],
  regexTerms: string[],
): Promise<Map<string, number>> {
  if (phones.length === 0 || regexTerms.length === 0) return new Map();
  try {
    const tagConds = regexTerms.map((_, i) => `LOWER(ut.tag) ~ $${i + 2}`).join(' OR ');
    const excludedIdx = regexTerms.length + 2;
    const valueConds = regexTerms.map((_, i) => `LOWER(cf.value) ~ $${i + 2}`).join(' OR ');
    const result = await query<{ phone: string; strength: number }>(
      `SELECT p.phone,
              LEAST(${SIGNAL_MAX},
                ${SIGNAL_TAG_WEIGHT} * LEAST(${SIGNAL_TAG_CAP}, (
                  SELECT COUNT(DISTINCT ut."contactId") FROM "UserTags" ut
                  WHERE ut.phone = p.phone AND (${tagConds})
                ))
                + ${SIGNAL_FACT_WEIGHT} * (CASE WHEN EXISTS (
                    SELECT 1 FROM contact_facts cf
                    WHERE cf.neo4j_contact_id = p.phone AND cf.retracted_at IS NULL
                      AND cf.field_type != ALL($${excludedIdx}::text[])
                      -- Only a fact whose author allowed it to travel may move
                      -- a number other people see. A strictly private fact
                      -- must not raise a stranger's strength score even by
                      -- one step: that number would be a covert read of it.
                      AND (cf.is_public OR cf.is_matchable)
                      AND (${valueConds})
                  ) THEN 1 ELSE 0 END)
              ) AS strength
       FROM unnest($1::text[]) AS p(phone)`,
      [phones, ...regexTerms, SIGNAL_EXCLUDED_FIELD_TYPES],
      SECOND_DEGREE_QUERY_TIMEOUT_MS,
    );
    return new Map(
      result.rows.filter((r) => Number(r.strength) > 0).map((r) => [r.phone, Number(r.strength)]),
    );
  } catch (err) {
    console.error('fetchSignalStrength error:', (err as Error).message);
    return new Map();
  }
}

/**
 * Row 108, third cut: where the time goes INSIDE one call.
 *
 * The seat measures this tool at the boundary — one wall-clock number per call
 * — and on 36d5f14 that number said the tail had collapsed (0 of 9 past 15 s,
 * against 10 of 45 before) while the median had barely moved: 8,154 -> 7,593 ms.
 * Their reading, and I agree with it, is that the row holds two costs and the
 * alternation only touched one. A boundary number cannot tell them apart, and
 * neither can my bench: the bench times the SQL, and the SQL is not the call.
 *
 * So the call now says how it spent itself. One line per search, no names, no
 * query text — the durations and the sizes that explain them.
 *
 * `phones` is friendPhones.length: the contact PHONES the graph returned. It is
 * NOT the bridge count — a bridge is one of those phones that turns out to have
 * an account, and only that subset reaches the scan. On 501 that is 1,907
 * phones and 305 bridges. This field was called `bridges` for forty minutes and
 * in that time it convinced me I had benched the wrong account and sent the
 * seat a correction that was itself wrong. A field named for something it does
 * not count will do that to whoever reads it next.
 */
function joinMarks(marks: readonly (readonly [string, number])[], sep: string): string {
  return marks.map(([name, ms]) => `${name} ${ms}`).join(sep);
}

/** Phases that run one after another, so they add up to the total. */
function phaseLine(marks: readonly (readonly [string, number])[], total: number): string {
  return `${joinMarks(marks, ' + ')} = ${total} ms`;
}

/** Phases that run at the same time, so the slowest is the cost, not the sum. */
function concurrentLine(marks: readonly (readonly [string, number])[]): string {
  return joinMarks(marks, ' / ');
}

/**
 * The smaller of two source counts, or null when neither value came from a
 * fact at all.
 *
 * Counts come back from pg as strings (bigint), and a value taken from the
 * self-profile has no count. Null means „not a fact", which is different from
 * zero and must not collapse into it.
 */
export function fewestSources(...counts: readonly (string | number | null)[]): number | null {
  const present = counts
    .filter((c): c is string | number => c !== null && c !== undefined)
    .map((c) => Number(c))
    .filter((n) => Number.isFinite(n));
  return present.length === 0 ? null : Math.min(...present);
}

/** #5479: the go-betweens the owner is closest to first; equal ties keep their order. */
/**
 * #6899 (tester 22:14Z, privacy, 0/3 after 65c53126): a person not on Netai
 * was named by the label ANOTHER of the owner's friends saved („თამთა
 * გამოგონილი"), not by the friend the plan goes through („ზაზა ელექტრიკოსი") —
 * MAX(alias) over every bridge picked the alphabetically last. Each bridge now
 * carries its own label; a bridge who saved the person twice is one bridge.
 */
/**
 * #7630 (tester 75923, seat O3): a bridge the owner saved under two numbers —
 * „გურამ ნოზაძე" and „გურამ ნოზაძე 2" — is one account, and was offered as two
 * close contacts with „whose assistant shall we start with?". One account is
 * one bridge, whichever of its numbers it came by.
 */
export function oneRowPerBridge<T extends { readonly phone: string; readonly user_id?: number }>(
  bridges: readonly T[],
): T[] {
  const seen = new Set<string>();
  return bridges.filter((bridge) => {
    const key =
      typeof bridge.user_id === 'number' ? `user:${bridge.user_id}` : phoneDigits(bridge.phone);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function warmestFirst<T extends { readonly phone: string }>(
  bridges: readonly T[],
  ties: ReadonlyMap<string, OwnerTie>,
): T[] {
  const closeness = (b: T): number => ties.get(phoneDigits(b.phone))?.closeness ?? UNKNOWN_TIE;
  return bridges
    .map((bridge, index) => ({ bridge, index }))
    .sort((a, b) => closeness(b.bridge) - closeness(a.bridge) || a.index - b.index)
    .map(({ bridge }) => bridge);
}

/**
 * #5974 (3): the heaviest old-Ally link to this person first — the owner's
 * colour for the bridge plus the bridge's for the target — over whatever order
 * the bridges already came in, which stays the tie-break.
 */
export function heaviestLinkFirst<T extends { readonly phone: string }>(
  bridges: readonly T[],
  targetPhone: string,
  links: ReadonlyMap<string, LinkColours>,
): T[] {
  return byLinkWeight(
    bridges,
    (bridge) => (links.get(linkKey(bridge.phone, targetPhone)) ?? NO_LINK_COLOURS).weight,
  );
}

/** #5974: the colours along every bridge→target link on the page; a failed read colours nothing. */
async function pageLinkColours(
  userId: string,
  rows: ReadonlyArray<{
    readonly phone: string;
    readonly via_contacts: { phone: string }[] | null;
  }>,
): Promise<Map<string, LinkColours>> {
  try {
    return await linkColours(
      userId,
      rows.flatMap((r) =>
        (r.via_contacts ?? []).map((bridge) => ({ bridge: bridge.phone, next: r.phone })),
      ),
    );
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[second-degree] link colours not read:', (err as Error).message);
    return new Map();
  }
}

export async function searchSecondDegree(
  userId: string,
  tagQuery: string,
  /** #8647: the owner's own line, whose need words rank equal matches (needWords.ts). */
  ownerLine: string = '',
  /** Misho, 13 Nov (meaning search): each word's other words of the same meaning. */
  meanings: WordMeanings = NO_MEANINGS,
): Promise<object> {
  const began = Date.now();
  const marks: [string, number][] = [];
  let at = began;
  const mark = (name: string): void => {
    const now = Date.now();
    marks.push([name, now - at]);
    at = now;
  };
  /**
   * Row 108, seventh cut — the one remaining question, asked properly.
   *
   * `sql` varies wildly at a FIXED pattern count. From the live lines:
   *
   *   1 pattern     945 / 1,019 / 2,187 / 2,882 ms
   *   2 patterns  1,040 / 1,518 / 1,868 / 4,502 / 5,030 / 9,113 / 10,675 ms
   *   3 patterns  5,248 / 11,105 ms
   *
   * Two patterns spans one second to ten, so pattern count does not predict it
   * — I said it did this morning off three points and withdrew that. A query
   * matching ZERO rows took 11.1 s, so it is not the work done on what is
   * found either. What is left is the scan, and the two things that change
   * under a scan are the cache and the competition.
   *
   * Competition is the one I can count, so I am counting it rather than
   * arguing about it. This is how many second-degree searches are inside this
   * function at the moment this one starts: the opening search and the model's
   * own calls fire close together, and three landing in the same second is
   * visible in the log already.
   *
   * If the slow calls carry a high number and the fast ones do not, that is
   * the answer. If they carry the same number, concurrency is ruled out and
   * the cache is what is left — which I cannot see from inside the process and
   * would have to ask for differently.
   */
  inFlightSearches += 1;
  const inflightAtStart = inFlightSearches;
  // See poolPressure. A wait for a connection is inside the awaited call, so
  // every timer we have counts it as query time — the seat asked whether their
  // six-queries-one-queue reading was the pool, and this is the only field
  // that can answer it.
  // Defensive on purpose: this is a diagnostic, and a diagnostic that can break
  // the thing it measures is worse than not having it.
  const readPool = (): { total: number; idle: number; waiting: number } => {
    try {
      return poolPressure();
    } catch {
      return { total: -1, idle: -1, waiting: -1 };
    }
  };
  const poolAtStart = readPool();
  try {
    let userKey: string;
    try {
      userKey = await getCompositeKeyForUser(Number(userId));
    } catch {
      return { found: false, reason: 'user_phone_not_found' };
    }
    mark('key');

    // Step 1: get direct contact keys from Neo4j (capped to avoid large payloads).
    // Use indexed lookup: try composite key first, then fall back to individual phones
    // for legacy nodes that haven't been migrated yet (before neo4j_backfill runs).
    const userPhones = userKey.split('-');
    // One transient blip must not hollow out the whole answer — retry once with
    // a fresh session before declaring the graph down.
    let friendKeys: string[] = [];
    let graphDown = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = getSession();
      try {
        const neo4jResult = await session.run(
          `MATCH (me:AllyNode {phoneKey: $userKey})-[:CONTACT]->(friend:AllyNode)
           RETURN DISTINCT friend.phoneKey AS phoneKey
           LIMIT ${MAX_FRIEND_PHONES}`,
          { userKey },
          { timeout: 8000 },
        );
        friendKeys = neo4jResult.records
          .map((r) => r.get('phoneKey') as string | null)
          .filter((p): p is string => p !== null);

        // Fallback: if composite key node has no contacts, try each individual phone key.
        // Old nodes use a single phone as the key instead of the composite format.
        if (friendKeys.length === 0 && userPhones.length > 1) {
          const fallback = await session.run(
            `UNWIND $userPhones AS phone
             MATCH (me:AllyNode {phoneKey: phone})-[:CONTACT]->(friend:AllyNode)
             RETURN DISTINCT friend.phoneKey AS phoneKey
             LIMIT ${MAX_FRIEND_PHONES}`,
            { userPhones },
            { timeout: 8000 },
          );
          friendKeys = fallback.records
            .map((r) => r.get('phoneKey') as string | null)
            .filter((p): p is string => p !== null);
        }
        graphDown = false;
        break;
      } catch (neo4jErr) {
        console.error(
          `searchSecondDegree neo4j error (attempt ${attempt + 1}/2):`,
          (neo4jErr as Error).message,
        );
        graphDown = true;
      } finally {
        await session.close();
      }
    }
    if (graphDown) {
      // Loud, honest degrade: the model must tell the user the answer is
      // partial, not silently thin it out as if the network were empty.
      return {
        found: false,
        reason: 'neo4j_unavailable',
        note:
          'The connection graph is TEMPORARILY unavailable — this is a technical outage, not an ' +
          'empty network. Tell the user plainly that second-degree paths are missing from this ' +
          'answer right now and offer to retry in a bit; do NOT conclude no path exists.',
      };
    }

    mark('graph');

    // F5 (the tester's 992, thread 29575): the graph had no edge for a contact
    // the owner HAS saved, and the search answered „no contacts". The owner's
    // own phonebook is the same list the graph mirrors; read it when the
    // mirror is empty.
    if (friendKeys.length === 0) friendKeys = await phonebookPhones(userId);
    // #7826: the members who hold the owner are routes too, marked as such.
    const holderPhones = await ownerHolderPhonesOrNone(userId, userPhones);
    const heldBy = holdersOnly(
      holderPhones,
      friendKeys.flatMap((k) => k.split('-')),
    );
    // #7826 (c): and the members of the owner's own communities, marked too.
    const communityPhones = await ownerCommunityPhonesOrNone(userId, userPhones);
    const sameCommunity = holdersOnly(communityPhones, [
      ...friendKeys.flatMap((k) => k.split('-')),
      ...holderPhones,
    ]);
    friendKeys = [...friendKeys, ...holderPhones, ...communityPhones];
    if (friendKeys.length === 0) return { found: false, reason: 'no_contacts_in_graph' };

    const blockedPhones = await getExcludedPhones(userId, tagQuery);
    const blockedSet = new Set(blockedPhones.map(normalizePhone));
    const isExcluded = (phone: string): boolean => blockedSet.has(normalizePhone(phone));

    // Composite keys (e.g. "+99551111-+99599999") must be expanded to individual phones
    // before matching against UserPhone which stores one row per phone.
    // Blocked phones are removed here to exclude them as intermediaries (via).
    const friendPhones = [...new Set(friendKeys.flatMap((k) => k.split('-')))].filter(
      (p) => !isExcluded(p),
    );

    mark('blocked');

    if (friendPhones.length === 0) return { found: false, reason: 'no_contacts_in_graph' };

    // Step 2: search friends' contacts in PostgreSQL — filter first, join last
    // Ticket 20 row 110. buildSearchTerms puts the WHOLE query in as one term
    // and never splits it, so search_second_degree("marketing agency") asked
    // for a tag whose word-start match is the literal phrase. Measured on the
    // base: "marketing agency" as a phrase is on 0 people, "marketing" on 2,892
    // and "agency" on 694. Every multi-word second-degree search in the
    // tester's reports was asking for something nobody writes in a phonebook,
    // and correctly finding nobody.
    //
    // buildRawWordGroups is the splitter this needed, and it already existed:
    // search_by_tag has used it since the "Dachi Axel" finding. One of the two
    // searches learned about phrases and the other never did.
    const groups = cappedGroups(buildMeaningWordGroups(tagQuery, meanings), userId);
    const likeTerms = groups.flat().map((t) => '%' + t + '%');

    // Weak-tie signal: asking for a PATH to a contact you already hold directly
    // means that edge is weak. Record it (fire-and-forget) so this user is
    // down-ranked as a warm bridge to that person for OTHER users.
    void recordWeakTieSignals(userId, likeTerms).catch(() => undefined);

    // Matching is WORD-START on the RAW text, for tags and aliases alike, and
    // the normalize fold is OUT of second-degree entirely — a product call as
    // much as a perf one (tester findings, 7 Aug):
    //  - the folded similarity match returned Khazaradze rows for "kasradze"
    //    (k↔kh/x collapse) — wrong results, not just slow ones;
    //  - the same fold turned 'axel' into '%akel%', whose trigrams sit inside
    //    half of Georgian surnames — every trigram-index path exploded there
    //    (gate or recheck, it only moved between deploys);
    //  - mid-word substring hits (Margita for "gita") were wrong AND heavy.
    // Cross-script coverage comes from buildRawWordGroups' per-WORD variant
    // groups now, not from buildSearchTerms' variants of the whole phrase
    // (Ticket 20 row 110) — each word still carries its own transliteration and
    // spelling forms, so nothing is lost by splitting. ღ-drift tolerance is
    // deliberately NOT offered here (the direct tag search keeps it, clearly
    // labeled approximate).
    // There used to be a `|| ''` on each LOWER(...) here, making every filter
    // non-indexable on purpose so the planner had exactly one plan: probe each
    // friend's rows via the contactId btrees and filter in memory, at a cost
    // bounded by the friend set and identical for every term. The reasoning was
    // sound and the price turned out to be very high. Measured on the live
    // database, 16 September, user 501 (282 friend accounts), term „marketing",
    // the real LATERAL shape, 416 rows returned BOTH ways:
    //
    //   (LOWER(tag) || '') ~ …   6017 ms   282 loops, ~1,987 rows discarded
    //                                      each, 43,774 heap fetches,
    //                                      5,165 ms of it waiting on disk
    //   LOWER(tag) ~ …            692 ms   Bitmap Index Scan on
    //                                      idx_user_tags_trgm, 598 ms of disk
    //
    // 8.7x, for the same answer. Three of these in one goal run is the reason
    // a search felt like it had hung.
    //
    // The wrapper did not make the plan predictable; it took the CHOICE away.
    // Removing it does not force the trigram path — it lets the planner cost
    // both and pick, per query, which is what it is for. The gita finding
    // stands and is handled where it belongs: `\m` word-start on the raw text,
    // no normalize fold, so „gita" cannot match Margita whichever plan runs.
    //
    // AND THE SAME WRAPPER IS CORRECT IN wordMatch.ts, which is not a
    // contradiction — measured both ways on the live base, same term, same day:
    //
    //   tag search (mine-scoped LATERAL)      with `|| ''`   150 ms
    //   „javakhishvili"                       without      1,690 ms
    //   second degree (friend-scoped LATERAL) with `|| ''`   734 ms
    //   „javakhishvili"                       without         96 ms
    //
    // Eleven times worse there, seven times better here, for the identical
    // edit. The difference is what the nested loop has to scan. wordMatch
    // probes `mine` — a few thousand of the user's OWN phones, a handful of
    // tags each — so the per-phone index is unbeatable and pulling 3,868 global
    // trigram rows to join against it is waste. This query probes per FRIEND
    // ACCOUNT, and a friend's row is their whole phonebook: 282 friends x ~1,987
    // tags is over half a million rows before the filter. There the same 3,868
    // rows are a bargain.
    //
    // So neither file should be „harmonised" with the other. If somebody comes
    // to make them consistent, this is the measurement that says not to.
    // $3..$(2+n) = word-start regexes, $(3+n) = blocked phones.
    //
    // The patterns are now the flattened per-word groups rather than variants
    // of one phrase. The OR below finds anyone matching ANY word; word_hits in
    // `ranked` counts how many DISTINCT words each person matched, and the
    // ordering puts the people carrying all of them first. Without that a
    // two-word search would hand back everyone matching the commoner word, in
    // an order that ignores the rarer one — which is worse than today's zero.
    const groupRegex = groups.map((g) => g.map(toWordStartPattern));
    const regexTerms = groupRegex.flat();
    const n = regexTerms.length;
    // Row 108, second measurement. The FILTER is one alternation; the per-word
    // patterns stay, but only where they are cheap.
    //
    // The scan that finds the rows runs the filter once per row over every tag
    // and alias the owner's bridges hold — 605,086 tag rows and 134,628 alias
    // rows on account 501. Nine separate `LOWER(tag) ~ $k` conditions are nine
    // regex passes over each of those rows; `LOWER(tag) ~ '\ma|\mb|…'` is one
    // pass that tests the same nine alternatives. Same rows, a fraction of the
    // work. Measured on the live base, same account, same nine patterns
    // („მცირე ბიზნესის ბუღალტერი"), whole query, EXPLAIN ANALYZE, warm, each
    // form run four times alternating:
    //
    //   separate ORs    7,817 / 7,822 / 7,853 / 7,872 ms
    //   one alternation 4,588 / 4,597 ms
    //
    // and on the scans alone: tags 4,756 → 2,535 ms, aliases 3,140 → 1,762 ms.
    // Smaller queries too, so there is no regime where this loses:
    // 2 patterns („marketing") 385 → 78 ms; 5 patterns 2,805 → 1,969 ms.
    //
    // SAME ROWS, checked as sets in both directions rather than assumed: tags
    // 451 = 451, aliases 477 = 477, zero rows unique to either side.
    //
    // This contradicts a measurement written in this file on 18 September —
    // „a single alternation was 4x faster at three patterns and timed out at
    // nine". That was measured on the LATERAL-per-bridge shape, which this
    // query no longer uses. Under the one-scan shape the alternation wins
    // everywhere. The earlier note was right about the query it tested and
    // wrong about the query we run.
    //
    // Joining with `|` is safe: toWordStartPattern escapes every regex
    // metacharacter, `|` among them, so no term can reach across the bar, and
    // alternation binds loosest so `\ma|\mb` is exactly „\ma OR \mb".
    //
    // A one-term query sends the same pattern twice — once for the filter and
    // once for word_hits. That is deliberate: a branch that drops the extra
    // parameter for n=1 would make the parameter list depend on the query, and
    // a parameter list that shifts under you is how the `integer = text` P0
    // below happened. One redundant string is the cheaper mistake.
    const filterIdx = 3 + n;
    const filterPattern = regexTerms.join('|');
    /**
     * Row 108, FIFTH cut — a trigram pre-filter in front of the regex.
     *
     * The regex still decides. This only lets Postgres use the GIN trigram
     * index (`idx_user_tags_trgm`, `idx_user_alias_trgm`) to skip rows that
     * cannot possibly match, instead of running the alternation over every tag
     * the owner's bridges hold — 605,086 of them on account 501, plus 280,856
     * aliases.
     *
     * CORRECTNESS IS BY CONSTRUCTION, not by hope. `\mword` matches only tags
     * containing `word`, so `%word%` is a strict superset of it: the pre-filter
     * can never remove a row the regex would have kept. Every case below was
     * checked for identical row counts as well as for time.
     *
     * THIS CANDIDATE WAS REJECTED ON 18 SEPTEMBER — „2,400x faster on a rare
     * term, 7x SLOWER on a common one" — and that verdict has the same
     * provenance as the alternation verdict retracted two comments above: both
     * were measured on the LATERAL-per-bridge shape this query no longer uses,
     * and only the alternation was ever re-checked. So this is the re-check.
     *
     * Measured on the live base, account 501, 306 bridges, alternating the
     * ORDER each round so the winner is not simply whichever ran second:
     *
     *   COLD, first read of the day    12,517 ms  ->  999 ms   169 rows both
     *   rare      5 patterns            3,000 ms  ->  660 ms   169 rows both
     *   common    4 patterns (xelosan)  2,285 ms -> 1,916 ms  1112 rows both
     *   very common 2 patterns (deda)   1,710 ms -> 1,600 ms   776 rows both
     *   nine patterns (accountant)      5,028 ms -> 3,828 ms  1000 rows both
     *
     * It never loses. The „7x slower on a common term" does not reproduce
     * under this shape — the common cases are a wash and the rare ones are
     * four to twelve times better. THE COLD NUMBER IS THE ONE THAT MATTERS:
     * 86% of this query's time is disk reads, so a real user's first search of
     * the day is the 15-second p90 the phase log has been showing.
     *
     * AND THE FIRST REAL TRAFFIC IS MORE MODEST THAN THAT, which belongs here
     * next to the bench rather than in a reply nobody will find. The seat ran
     * two searches on the same account nine minutes after this shipped:
     *
     *   patterns 2  sql 1,893 ms      pre-change at 1,917 phones: 2,121 / 3,519
     *   patterns 3  sql 1,249 ms      no pre-change reading at 3
     *
     * Like-for-like that is roughly 1.1x to 1.9x, NOT twelve. Neither call was
     * cold — they ran ten seconds apart, so the second read pages the first had
     * warmed — and neither had the five patterns the 14,079 ms reading had. The
     * bench is not contradicted; it is simply not what these two measure.
     *
     * WHAT WILL SETTLE IT is not a percentile. `search_second_degree:opening`
     * failed 51 times out of 152 in the week before this, every one a statement
     * timeout at about 16.4 seconds. If this works that count collapses.
     * `scripts/ops/slow.sh` reads it.
     *
     * EXCEPT THAT IT HAD ALREADY COLLAPSED, TWO DAYS BEFORE THIS SHIPPED, and
     * I only saw it by splitting the week by day instead of reading it whole:
     *
     *   16 Sep    3 calls   3 failed   p50 17,168 ms
     *   17 Sep   81 calls  42 failed   p50 16,337 ms
     *   18 Sep   56 calls   6 failed   p50  7,698 ms
     *   19 Sep    6 calls   0 failed   p50  3,288 ms
     *   20 Sep    7 calls   0 failed   p50  3,033 ms   <- this shipped 12:35
     *
     * So the count this change was going to be judged by reached zero on 19
     * September and stayed there, and NOTHING I did is why. `web_search:opening`
     * — which touches no database of ours — runs 3 / 83 / 56 / 6 / 7 on the same
     * days, within one call of this every day. The opening phase fires once per
     * goal, so that column is not a search metric at all: it is how many goals
     * were opened. 17 and 18 September were the seat's deep test; 19 and 20 are
     * quiet.
     *
     * WHICH MEANS THE TIMEOUTS WERE A LOAD EFFECT and the measurement I proposed
     * cannot tell load apart from the fix. A quiet day proves nothing about this
     * change in either direction, and „0 failed" today is not a result. THE
     * VERDICT NEEDS A DAY WITH AT LEAST FIFTY OPENINGS ON ACCOUNT 501 — until
     * one happens, this is an unevaluated change that is correct by construction
     * and no more. `scripts/ops/slow.sh` now prints the day column for this
     * reason; read the days, never the week.
     *
     * AND READING THOSE 51 SHARPENS THE PREDICTION, which I had backwards.
     * Every one is account 501 — 1,907 contacts, 306 bridges — and every one
     * is a query that matches NOBODY:
     *
     *   „a licensed falconry equipment maker in Morocco"   16,337 ms
     *   „a certified kimono restorer in Kyoto"             16,317 ms
     *   „a licensed yak veterinarian in Bhutan"            16,977 ms
     *
     * A query that matches nothing is the one where the scan runs to
     * COMPLETION over all 605,086 tag rows, because nothing lets it stop
     * early. That is the worst case for the regex and the BEST case for a
     * trigram index, which throws almost every row away before the regex is
     * evaluated at all.
     *
     * So this should help most exactly where the failures are, and least on
     * the common terms — the opposite of the regime I was worried about when I
     * called the common cases „a wash". The 2,640 ms `:opening` call an hour
     * after this shipped is NOT evidence of that: it ran on an account with
     * three contacts.
     *
     * A TERM UNDER THREE CHARACTERS CANNOT USE A TRIGRAM INDEX, and one
     * unindexable branch in the OR chain costs the whole chain its index while
     * still looking like a pre-filter. When any term is that short every
     * pattern becomes `%`, which is true of everything: the filter goes inert,
     * the regex decides exactly as it does today, and the parameter list keeps
     * the same length. That last part is deliberate — the comment above says
     * why a list that shifts under you is the dangerous kind.
     */
    const likeIdx = filterIdx + 1;
    const TRIGRAM_MIN_CHARS = 3;
    const words = groups.flat();
    const prefilterIsUseful = words.every((w) => w.length >= TRIGRAM_MIN_CHARS);
    /**
     * ⚠️ ROW 278, SECOND CIRCLE — A NAME SAVED IN GEORGIAN CAPITALS WAS NEVER
     * FOUND THROUGH ANOTHER PERSON.
     *
     * The seat's 864: of four lawyers held by a bridge, the one saved as
     * „ᲜᲘᲙᲐ ᲐᲓᲕᲝᲙᲐᲢᲘ" (Mtavruli) was missing. Postgres's LOWER() leaves
     * Mtavruli untouched — measured, LOWER('ᲜᲘᲙᲐ') = 'ᲜᲘᲙᲐ' — so a Mkhedruli
     * pattern could never meet it. The direct search fixed this with
     * foldedLower; this one was parked because wrapping the column in
     * TRANSLATE would lose the trigram index the prefilter below stands on.
     *
     * So the index-backed prefilter stays on LOWER(col) and is simply ALSO
     * given each Georgian word in Mtavruli — a capitalised label now passes
     * the index. The precise regex and the returned label then use the full
     * fold, and they run only on the rows that survived.
     */
    const prefilterWords = words.flatMap((w) => {
      const caps = toMtavruli(w);
      return caps === w ? [w] : [w, caps];
    });
    const prefilterTerms = prefilterWords.map((w) =>
      prefilterIsUseful ? `%${w.replace(/[\\%_]/g, '\\$&')}%` : '%',
    );
    const likeAny = (column: string): string =>
      '(' + prefilterTerms.map((_, i) => `${column} LIKE $${likeIdx + i}`).join(' OR ') + ')';
    const tagConds = `${likeAny('LOWER(ut.tag)')} AND ${foldedLower('ut.tag')} ~ $${filterIdx}`;
    const aliasConds = `${likeAny('LOWER(ua_m.alias)')} AND ${foldedLower('ua_m.alias')} ~ $${filterIdx}`;
    // bool_or per GROUP, summed: one point for each query word this person
    // matched anywhere, exactly the shape wordMatch.ts uses for the tag search.
    // These stay per-word — word_hits must know WHICH word matched, and it runs
    // over the few hundred rows that survived the filter, not over the base.
    let cursor = 3;
    const wordHits = groupRegex
      .map((group) => {
        const clause = group.map((_, i) => `label ~ $${cursor + i}`).join(' OR ');
        cursor += group.length;
        return `bool_or(${clause})::int`;
      })
      .join(' + ');
    // After the LIKE patterns, one per term — see the pre-filter note above.
    const blockParamIdx = likeIdx + prefilterTerms.length;
    // userId again, as its own parameter: $1 is inferred as int (contactId
    // joins) while contact_facts.submitted_by_user_id is TEXT in prod — one
    // parameter cannot carry both types.
    const factsUserIdx = blockParamIdx + 1;
    // Ticket 9 task 25. The title came only from 'occupation' and the employer
    // only from 'employer', so a person whose title lives in 'role' — 96 of
    // its 97 live rows are public, and it is where Lika's researched profiles
    // put "Co-Founder & CEO @ KLIPY" — read back as null. Order matters: the
    // first field type present wins.
    const titleFieldsIdx = factsUserIdx + 1;
    const employerFieldsIdx = factsUserIdx + 2;
    // #8647: the owner's need words, one alternation (or NULL), ranking equal matches.
    const needIdx = factsUserIdx + 3;
    const excludedFieldsIdx = factsUserIdx + 4;
    const researchStatusesIdx = factsUserIdx + 5;
    const profileKeysIdx = factsUserIdx + 6;
    const need = needPattern(ownerLine, groups);

    // Rank FIRST, decorate LAST: the old shape joined the display tables
    // (8.4M-row UserAlias among them) onto EVERY match before the LIMIT — a
    // broad term (~45k matched contacts) turned that into full-table hash
    // joins and a statement timeout. The ranking core (mutuals − weak ties,
    // warmth) is cheap and picks the top rows; names and fields are resolved
    // for those rows only.
    const result = await query<{
      phone: string;
      target_user_id: number | null;
      name: string | null;
      own_name: string | null;
      saved_label: string | null;
      via_names: string[] | null;
      via_contacts:
        | { name: string | null; phone: string; user_id?: number; saved_as: string | null }[]
        | null;
      employer: string | null;
      jobPosition: string | null;
      employer_sources: string | number | null;
      jobPositionSources: string | number | null;
      warmth: number | null;
      total_matches: string | number | null;
      case_only: boolean | null;
    }>(
      `WITH friend_users AS (
         SELECT up."userId", up.phone AS via_phone
         FROM "UserPhone" up
         WHERE up.phone = ANY($2) AND ${notAnExcludedHolder('up."userId"')}
       ),
       -- Row 108. ONE scan over every bridge's rows, not one scan PER bridge.
       --
       -- These two were LATERAL joins: for each of the owner's bridges — 305
       -- of them on account 501 — a separate index scan of that bridge's tags
       -- with every pattern applied. Measured on the live base, same account,
       -- same patterns, EXPLAIN ANALYZE:
       --
       --   3 patterns   LATERAL 802.7 ms   this shape 802.3 ms   identical
       --   9 patterns   LATERAL TIMED OUT  this shape 4,114 ms
       --   9 patterns, this shape, tags AND aliases together:  3,078 ms
       --
       -- The 9-pattern LATERAL was re-run three times and timed out every
       -- time, so it is the shape and not the weather. Nine patterns is an
       -- ordinary distilled query. The two forms converge when there are few
       -- patterns and diverge badly as the count grows, which is exactly the
       -- range real searches live in — and it is why the second-degree search
       -- at the opening of a goal had never once returned on a Georgian need.
       --
       -- SAME ROWS, and that was checked rather than assumed: both forms run
       -- over the same patterns give 23,711 rows, with zero rows present in
       -- one and absent from the other, compared as sets in both directions.
       --
       -- Duplicate bridges are harmless either way. A bridge with two phones
       -- appears twice in friend_users, so the LATERAL emitted its matches
       -- twice; matches below is a UNION and collapsed them, and the bridge
       -- count in ranked is COUNT(DISTINCT), so neither form can inflate it.
       --
       -- Two other candidates were measured and rejected before this one: a
       -- LIKE pre-filter (2,400x faster on a rare term, 7x SLOWER on a common
       -- one) and collapsing the patterns into a single alternation (4x faster
       -- at three patterns, timed out at nine). Both were fast in the case
       -- tried first and worse in the case that matters. This one is neutral
       -- in the small case and decisive in the large one.
       --
       -- The alternation verdict above was RETRACTED the same day: it was
       -- measured on the LATERAL shape this comment replaced, and under the
       -- one-scan shape it wins in every regime. It is now what the single
       -- filter parameter carries — see the measurement above the query.
       bridges AS (SELECT ARRAY(SELECT DISTINCT "userId" FROM friend_users) AS ids),
       tag_hits AS (
         SELECT ut.phone, ut."contactId", ${foldedLower('ut.tag')} AS label
         FROM "UserTags" ut, bridges b
         WHERE ut."contactId" = ANY(b.ids)
           AND (${tagConds})
       ),
       alias_hits AS (
         SELECT ua_m.phone, ua_m."contactId", ${foldedLower('ua_m.alias')} AS label
         FROM "UserAlias" ua_m, bridges b
         WHERE ua_m."contactId" = ANY(b.ids)
           AND (${aliasConds})
       ),
       /**
        * ROW 252 — A FACT COULD RANK SOMEBODY AND COULD NEVER FIND THEM.
        *
        * "contact_facts" appears three times in this query and not once as a
        * source of candidates: a LATERAL join to show an already-found
        * person's title, a ranking score, and a ranking bonus. So a person
        * whose trade is written as a FACT and not as a tag did not exist for
        * this search. If Giorgi is saved as an architect by somebody who knows
        * him, and nobody tagged him „architect", an architect search could not
        * reach him.
        *
        * THE FOUNDER, 22 September (D440): „fact is saved, Giorgi is foundable
        * when someone looks for architect, but only Netai sees that. it is not
        * public until 2 men confirm it. before that assistant just gives you
        * his name when you are looking for architect." So the fact makes him a
        * CANDIDATE at once — this CTE — and whether it may be SAID is row 255,
        * below in the shaped row.
        *
        * WHAT IT COSTS, MEASURED BEFORE IT WAS WRITTEN, because my own note on
        * the board said this was row 108 territory and worth hesitating over:
        *
        *     contact_facts, every row ever                     1,545
        *     travelling and role-shaped                          392
        *     UserTags on one account's bridges               605,086
        *
        * Timed against production three times: a full scan of this table with
        * the regex on it is INDISTINGUISHABLE FROM AN EMPTY QUERY — 436 ms
        * against a 443 ms round trip for "SELECT 1". The whole table is a
        * rounding error beside the tag scan it rides next to, and the caution
        * I wrote on the board was unfounded. Said plainly because the note is
        * still there and someone will read it.
        *
        * NO CAST ON THE DATA, AND THAT IS NOT FUSSINESS EITHER. This file
        * already carries an "integer = text" P0: "UserTags."contactId"" is an
        * integer and "contact_facts.submitted_by_user_id" is text. The first
        * version of this CTE cast the DATA — "submitted_by_user_id::int" —
        * which throws on the first non-numeric row anybody ever writes, and
        * "all 1,282 live rows are numeric today" is a fact about today. A join
        * against "friend_users" casts the small server-made COLUMN instead and
        * hands back the integer id directly, so nothing can throw and there is
        * no second array to keep in step.
        *
        * WHOSE FACTS — AND I WROTE THE WRONG ANSWER HERE FIRST, IN THIS COMMENT.
        *
        * It said: "the same rule the tag half uses: written BY a bridge …
        * anything else would reach outside the second circle, which is not this
        * tool's to do." That reasoning conflates two different questions, and
        * the seat's run on 23 September is what showed it. Test 2 saved "wine
        * importer" on Test 3. Test 6, whose bridge to Test 3 is Test 4, searched
        * nine ways and found nobody — because the fact's AUTHOR was not in Test
        * 6's ring, although the PERSON plainly was.
        *
        * The two questions are: whose word says what this person does, and who
        * can reach them. The second circle is enforced by the bridge, and the
        * bridge is who has this person in their phonebook — which is what the
        * join below now asks. A tag belongs to the tagger, so "contactId" is
        * both answers at once for "tag_hits"; a fact is a statement ABOUT
        * somebody and the two come apart.
        *
        * NOTHING NEW BECOMES VISIBLE. The rows returned are still exactly the
        * people one of the owner's own contacts knows: the join to "bridges" is
        * the same second circle, reached through the same phonebooks. What
        * changes is that a person already in that circle can now be FOUND by
        * what somebody outside it wrote about them — and the label still never
        * leaves this CTE, so that somebody's words reach the ranking and never
        * the reply.
        *
        * AND THE BRIDGE IS NOW THE RIGHT PERSON TO NAME. Under the old shape
        * the "via" offered to the owner was the fact's author, who may be a
        * stranger to them; it is now whoever in their own ring knows the
        * target, which is the person an introduction has to go through anyway.
        *
        * MEASURED ON PRODUCTION before changing it, three runs each, account
        * 501 with its 305 bridges and a three-word pattern:
        *
        *     old shape   465 / 537 / 497 ms      8 candidate rows
        *     new shape   496 / 537 / 475 ms    224 candidate rows
        *
        * Indistinguishable in time — the phone side of "UserAlias" is indexed
        * ("idx_user_alias_phone") and "contact_facts" is 1,545 rows whole — and
        * twenty-eight times the reach. The duplicate rows a phonebook with the
        * same number twice produces are collapsed by the UNION in "matches",
        * exactly as they are for the tag half.
        *
        * AND THE SAME TRAVEL FILTER AS EVERYWHERE ELSE — "is_public OR
        * is_matchable". A strictly private fact must not put its subject into
        * a stranger's results, which is the rule "fetchSignalStrength" already
        * states in those words. That filter is also why this CTE found nothing
        * on the seat's run even for the author's own ring: a core fact from a
        * single member was written with BOTH flags false, so no search could
        * carry it. That half is fixed in "contactFacts.service".
        */
       fact_hits AS (
         SELECT cf.neo4j_contact_id AS phone,
                ua_b."contactId",
                LOWER(COALESCE(cf.canonical_value, cf.value)) AS label
         FROM contact_facts cf
         JOIN "UserAlias" ua_b ON ua_b.phone = cf.neo4j_contact_id,
              bridges b
         WHERE ua_b."contactId" = ANY(b.ids)
           AND cf.retracted_at IS NULL
           AND cf.removed_by_subject_at IS NULL
           AND cf.field_type <> ALL($${excludedFieldsIdx}::text[])
           AND (cf.is_public OR cf.is_matchable
                OR (cf.source = '${RESEARCH_SOURCE}'
                    AND cf.research_status = ANY($${researchStatusesIdx}::text[])))
           AND NOT (cf.source = '${RESEARCH_SOURCE}'
                    AND cf.research_status <> ALL($${researchStatusesIdx}::text[]))
           AND LOWER(COALESCE(cf.canonical_value, cf.value)) ~ $${filterIdx}
       ),
       -- Misho, 13 Nov: a member's own words about their work, and their offers,
       -- find them one ring out too. Matched on the small tables first, then kept
       -- only when a bridge holds the number.
       member_hits AS (
         SELECT ua_b.phone, ua_b."contactId", x.label
         FROM (
           SELECT upm.phone,
                  LOWER(COALESCE(um."jobPosition", '') || ' ' || COALESCE(um.employer, '')) AS label
           FROM "User" um
           JOIN "UserPhone" upm ON upm."userId" = um.id
           WHERE (um."jobPosition" IS NOT NULL OR um.employer IS NOT NULL)
             AND um."deletedAt" IS NULL
             AND LOWER(COALESCE(um."jobPosition", '') || ' ' || COALESCE(um.employer, ''))
                 ~ $${filterIdx}
           UNION ALL
           SELECT upk.phone, LOWER(kv.value) AS label
           FROM user_profile_kv kv
           JOIN "UserPhone" upk ON upk."userId"::text = kv.user_id
           WHERE kv.key = ANY($${profileKeysIdx}::text[])
             AND LOWER(kv.value) ~ $${filterIdx}
           UNION ALL
           SELECT upo.phone, LOWER(o.text) AS label
           FROM offers o
           JOIN "UserPhone" upo ON upo."userId" = o.user_id
           WHERE o.active AND LOWER(o.text) ~ $${filterIdx}
           UNION ALL
           SELECT ct.phone, LOWER(ct.text) AS label
           FROM (${COMPANY_TIES_SQL}) ct
           WHERE LOWER(ct.text) ~ $${filterIdx}
         ) x
         JOIN "UserAlias" ua_b ON ua_b.phone = x.phone,
              bridges b
         WHERE ua_b."contactId" = ANY(b.ids)
       ),
       -- The label rides along ONLY as far as word_hits below. It never leaves
       -- this CTE: the outer select aggregates phones and joins names, so the
       -- text somebody wrote in their phonebook reaches the ranking and never
       -- the reply — the same containment wordMatch.ts relies on.
       -- 5446 (D792): a goal a bridge's contact helped solve finds them by the
       -- goal's words, silently. from_case marks the row so a person found only
       -- this way is offered without a reason (BP) and without a role.
       case_hits AS (
         SELECT up_h.phone, ua_b."contactId", ${foldedLower('hs.case_text')} AS label
         FROM helper_solved_cases hs
         JOIN "UserPhone" up_h ON up_h."userId" = hs.helper_user_id
         JOIN "UserAlias" ua_b ON ua_b.phone = up_h.phone,
              bridges b
         WHERE ua_b."contactId" = ANY(b.ids)
           AND ${foldedLower('hs.case_text')} ~ $${filterIdx}
       ),
       matches AS (
         SELECT phone, "contactId", label, FALSE AS from_case FROM tag_hits
         UNION
         SELECT phone, "contactId", label, FALSE AS from_case FROM alias_hits
         UNION
         SELECT phone, "contactId", label, FALSE AS from_case FROM fact_hits
         UNION
         SELECT phone, "contactId", label, FALSE AS from_case FROM member_hits
         UNION
         SELECT phone, "contactId", label, TRUE AS from_case FROM case_hits
       ),
       ranked AS (
         SELECT m.phone,
                (${wordHits})                                             AS word_hits,
                -- #8647: a label of theirs says the owner's need (the loan, not only the bank).
                (CASE WHEN $${needIdx}::text IS NULL THEN 0
                      WHEN bool_or(m.label ~ $${needIdx}::text) THEN 1
                      WHEN EXISTS (SELECT 1 FROM "UserTags" nt
                                    WHERE nt.phone = m.phone
                                      AND ${foldedLower('nt.tag')} ~ $${needIdx}::text) THEN 1
                      ELSE 0 END)                                         AS need_hit,
                ${evidenceScore('m.label')}                               AS evidence,
                (COUNT(DISTINCT fu."userId") - COUNT(DISTINCT w.user_id)) AS bridge_rank,
                MAX(crs.strength_score)                                   AS warmth,
                -- Row 298: how many matched before the LIMIT, so a capped
                -- page can say „30 of 36" as the direct search does.
                COUNT(*) OVER ()                                          AS total_matches,
                BOOL_AND(m.from_case)                                     AS case_only
         FROM matches m
         JOIN friend_users fu         ON fu."userId" = m."contactId"
         LEFT JOIN "UserAlias" ua_own ON ua_own.phone = m.phone AND ua_own."contactId" = $1
         LEFT JOIN weak_tie_signals w ON w.contact_phone = m.phone AND w.user_id = fu."userId"
         LEFT JOIN contact_relationship_scores crs
                ON crs.user_id = fu."userId" AND crs.contact_phone = m.phone
         WHERE ua_own.phone IS NULL
           AND m.phone != ALL($${blockParamIdx})
         GROUP BY m.phone
         ORDER BY (${wordHits}) DESC,
                  need_hit DESC,
                  evidence DESC,
                  (COUNT(DISTINCT fu."userId") - COUNT(DISTINCT w.user_id)) DESC,
                  MAX(crs.strength_score) DESC NULLS LAST,
                  m.phone
         LIMIT ${SECOND_DEGREE_RESULT_LIMIT}
       )
       SELECT r.phone,
              MAX(up_t."userId")                                               AS target_user_id,
              COALESCE(MAX(u_t.name), MAX(ua_t.alias))                        AS name,
              -- Row 296: the member's OWN name, told apart from a bridge's label.
              MAX(u_t.name)                                                    AS own_name,
              -- Misho, 19 Oct (68868): the bridge's label, apart from a member's own name.
              MAX(ua_t.alias)                                                  AS saved_label,
              array_agg(DISTINCT COALESCE(ua_via.alias, u_via.name))
                FILTER (WHERE COALESCE(ua_via.alias, u_via.name) IS NOT NULL) AS via_names,
              -- Ticket 14 [30]: the bridge as an askable person, not just a name.
              -- The founder's plan named the bridges, the model asked the
              -- targets' phones, and five asks bounced as „not a member".
              -- #6899: each bridge's own label for this person, never another's.
              jsonb_agg(DISTINCT jsonb_build_object(
                'name', COALESCE(ua_via.alias, u_via.name),
                'phone', fu.via_phone,
                'user_id', fu."userId",
                'saved_as', NULLIF(TRIM(ua_t.alias), '')))                    AS via_contacts,
              COALESCE(MAX(NULLIF(TRIM(u_t.employer), '')),       MAX(fe.val)) AS employer,
              COALESCE(MAX(NULLIF(TRIM(u_t."jobPosition"), '')),  MAX(fj.val)) AS "jobPosition",
              -- Row 255: how many DISTINCT members said this, so the caller can
              -- tell a corroborated fact from one person's note. Null when the
              -- value came from the self-profile rather than from a fact.
              MAX(fe.sources)                                                  AS employer_sources,
              MAX(fj.sources)                                                  AS "jobPositionSources",
              -- via_warmth v2 (task 55, founder pulled it forward): the flat
              -- 0.4 was the unscored-edge baseline. Real signals now blend in,
              -- computed only for the LIMITed page: the bridge's relationship
              -- score, how much the bridge actually SAVED about the target
              -- (tags), whether they submitted facts, and — the strongest —
              -- whether an ask between them was ever ANSWERED.
              MAX(LEAST(0.95, GREATEST(
                COALESCE(r.warmth, 0.3),
                0.3
                + 0.05 * LEAST((SELECT COUNT(*) FROM "UserTags" t2
                                WHERE t2."contactId" = fu."userId" AND t2.phone = r.phone), 4)
                + CASE WHEN EXISTS (SELECT 1 FROM contact_facts cf2
                                    WHERE cf2.submitted_by_user_id = fu."userId"::text
                                      AND cf2.neo4j_contact_id = r.phone
                                      AND cf2.retracted_at IS NULL)
                       THEN 0.1 ELSE 0 END
                + CASE WHEN up_t."userId" IS NOT NULL AND EXISTS (
                        SELECT 1 FROM task_asks ta
                        WHERE ta.status = 'answered'
                          -- task_asks.from_user_id/to_user_id are INTEGER in prod (verified via
                          -- information_schema) — unlike contact_facts.submitted_by_user_id
                          -- (TEXT), which the ::text cast above was correctly modeled on. Applying
                          -- that same cast here compared an INTEGER column to a TEXT value on
                          -- every row and broke search_second_degree entirely (P0, 23 Aug — every
                          -- call failed with "operator does not exist: integer = text").
                          AND ((ta.from_user_id = fu."userId" AND ta.to_user_id = up_t."userId")
                            OR (ta.from_user_id = up_t."userId" AND ta.to_user_id = fu."userId")))
                       THEN 0.2 ELSE 0 END
              )))                                                              AS warmth,
              r.total_matches                                                  AS total_matches,
              BOOL_AND(r.case_only)                                            AS case_only
       FROM ranked r
       JOIN matches m               ON m.phone     = r.phone
       JOIN friend_users fu         ON fu."userId" = m."contactId"
       LEFT JOIN "UserAlias" ua_t   ON ua_t.phone  = r.phone AND ua_t."contactId" = m."contactId"
       LEFT JOIN "UserPhone"  up_t  ON up_t.phone  = r.phone
       LEFT JOIN "User"       u_t   ON u_t.id      = up_t."userId"
       -- ⚠️ ONE SPELLING PER BRIDGE — item D, 25 September.
       --
       -- This was a plain LEFT JOIN, and an owner who has saved the same
       -- person twice ("Dato" and "Dato Kapanadze", one phone, one contact
       -- ref) matched BOTH rows. The DISTINCTs below then did their job
       -- perfectly: two different names are two different values, and two
       -- jsonb objects differing only in their name are two different objects.
       -- (No backticks in this comment: the SQL lives in a template literal
       -- and a backtick here ends the string. Third time today.)
       -- So one bridge was offered to the user as two people to ask.
       --
       -- The aggregate cannot fix this — by the time it runs the duplicate is
       -- already two rows. The fullest spelling is chosen here instead, before
       -- anything counts it, with the alias broken alphabetically on a tie so
       -- the same search twice never names the bridge two different ways.
       --
       -- It runs over the LIMITed page only, not over every bridge in the
       -- network, which is why this lateral is nothing like the per-bridge tag
       -- scans the notes above warn about.
       LEFT JOIN LATERAL (
         SELECT ua.alias
           FROM "UserAlias" ua
          WHERE ua.phone = fu.via_phone
            AND ua."contactId" = $1
            AND NULLIF(TRIM(ua.alias), '') IS NOT NULL
          ORDER BY ua.id DESC
          LIMIT 1
       ) ua_via ON TRUE
       LEFT JOIN "User"      u_via  ON u_via.id     = fu."userId"
       -- Role data (ticket 6 close §8): the User self-profile is almost always
       -- empty, so employer/jobPosition came back null for everyone — role
       -- searches were impossible. Facts are the real source, privacy-scoped:
       -- only PUBLIC (2+ confirmations) facts or the SEARCHER'S OWN. Empty
       -- strings count as missing (§10).
       LEFT JOIN LATERAL (
         SELECT NULLIF(TRIM(COALESCE(cf.canonical_value, cf.value)), '') AS val,
                (SELECT COUNT(DISTINCT cf2.submitted_by_user_id)
                   FROM contact_facts cf2
                  WHERE cf2.neo4j_contact_id = cf.neo4j_contact_id
                    AND cf2.field_type = cf.field_type
                    AND cf2.retracted_at IS NULL
                    AND LOWER(TRIM(COALESCE(cf2.canonical_value, cf2.value)))
                        = LOWER(TRIM(COALESCE(cf.canonical_value, cf.value)))) AS sources
         FROM contact_facts cf
         WHERE cf.neo4j_contact_id = r.phone
           AND cf.field_type = ANY($${employerFieldsIdx}::text[])
           AND cf.retracted_at IS NULL
           AND (cf.is_public OR cf.submitted_by_user_id = $${factsUserIdx})
         -- 'employer' first, then 'affiliation' — array_position keeps the
         -- preference in the data rather than in a second query.
         ORDER BY array_position($${employerFieldsIdx}::text[], cf.field_type),
                  cf.is_public DESC, cf.updated_at DESC
         LIMIT 1
       ) fe ON TRUE
       LEFT JOIN LATERAL (
         SELECT NULLIF(TRIM(COALESCE(cf.canonical_value, cf.value)), '') AS val,
                (SELECT COUNT(DISTINCT cf2.submitted_by_user_id)
                   FROM contact_facts cf2
                  WHERE cf2.neo4j_contact_id = cf.neo4j_contact_id
                    AND cf2.field_type = cf.field_type
                    AND cf2.retracted_at IS NULL
                    AND LOWER(TRIM(COALESCE(cf2.canonical_value, cf2.value)))
                        = LOWER(TRIM(COALESCE(cf.canonical_value, cf.value)))) AS sources
         FROM contact_facts cf
         WHERE cf.neo4j_contact_id = r.phone
           AND cf.field_type = ANY($${titleFieldsIdx}::text[])
           AND cf.retracted_at IS NULL
           AND (cf.is_public OR cf.submitted_by_user_id = $${factsUserIdx})
         -- 'role' first: it is the specific title Lika's profiles carry
         -- ("Co-Founder & CEO @ KLIPY"), and 96 of its 97 live rows are
         -- public, while this query only ever read 'occupation'.
         ORDER BY array_position($${titleFieldsIdx}::text[], cf.field_type),
                  cf.is_public DESC, cf.updated_at DESC
         LIMIT 1
       ) fj ON TRUE
       GROUP BY r.phone, r.word_hits, r.need_hit, r.evidence, r.bridge_rank, r.warmth, r.total_matches
       ORDER BY r.word_hits DESC, r.need_hit DESC, r.evidence DESC, r.bridge_rank DESC,
                r.warmth DESC NULLS LAST,
                MAX(COALESCE(u_t.name, ua_t.alias))
       LIMIT ${SECOND_DEGREE_RESULT_LIMIT}`,
      [
        userId,
        friendPhones,
        ...regexTerms,
        filterPattern,
        ...prefilterTerms,
        blockedPhones,
        userId,
        TITLE_FACT_FIELDS,
        EMPLOYER_FACT_FIELDS,
        need,
        FACT_TYPES_NEVER_MATCHED,
        MATCHED_RESEARCH_STATUSES,
        PROFILE_KEYS_MATCHED,
      ],
      SECOND_DEGREE_QUERY_TIMEOUT_MS,
    );

    mark('sql');

    const found = result.rows.filter((r) => !isExcluded(r.phone));
    if (found.length === 0) {
      console.log(
        `[second-degree] ${phaseLine(marks, Date.now() - began)} | ` +
          `patterns ${n} phones ${friendPhones.length} rows 0 inflight ${inflightAtStart} ` +
          `pool ${poolLine(poolAtStart, readPool())}`,
      );
      return { found: false, reason: 'no_matches' };
    }
    // Tester 75991: every friend who holds a found person is a route, not only the one whose word matched.
    const rows = await withEveryHolder(userId, friendPhones, found);
    mark('holders');

    // The user's own "not this person, for this" decisions ride along here
    // too — Beso Ortoidze was excluded for intros and re-offered 40 minutes
    // later precisely because only the DIRECT tools carried exclusions.
    //
    // Row 108, fourth cut. The first three real timing lines put `decorate` at
    // 1,887 / 1,846 / 1,957 ms — three calls of wildly different shapes (14
    // patterns and 422 bridges; 3 and 1,917; 2 and 1,917) and the same two
    // seconds every time. That flatness is the „cost every call pays" the seat
    // predicted from the outside, and my own guess for it — the Neo4j fetch —
    // was wrong: `graph` came back at 453-1,075 ms.
    //
    // These five run CONCURRENTLY, so the phase costs the slowest of them, not
    // their sum. Timing them individually is the only way to name which, and a
    // second guess is not worth what the first one cost.
    const sideMarks: [string, number][] = [];
    const timed = async <T>(name: string, work: Promise<T>): Promise<T> => {
      const from = Date.now();
      try {
        return await work;
      } finally {
        sideMarks.push([name, Date.now() - from]);
      }
    };
    // #5974: runs beside the five below, read once they are in.
    const viaLinksRead = timed('colours', pageLinkColours(userId, rows));
    const [exclusions, signalStrength, relationshipTouched, accountStates, labelRoles, viaTies] =
      await Promise.all([
        timed(
          'excl',
          fetchExclusionsForPhones(
            userId,
            rows.map((r) => r.phone),
          ),
        ),
        timed(
          'signal',
          fetchSignalStrength(
            rows.map((r) => r.phone),
            regexTerms,
          ),
        ),
        // D34: an edge the SEARCHER recorded touching a result lifts its
        // warmth. Membership only — the relation text never enters a response.
        timed(
          'touched',
          relationshipTouchedPhones(
            userId,
            rows.map((r) => r.phone),
          ),
        ),
        // Rule 13: whether each target has ever actually used Netai, not merely
        // whether an account row resolved.
        timed(
          'states',
          fetchAccountStates([
            ...rows.map((r) => r.phone),
            ...rows.flatMap((r) => (r.via_contacts ?? []).map((bridge) => bridge.phone)),
          ]),
        ),
        // Ticket 17 Task 8 (D202): where no fact answered, the company or trade
        // word of the row's OWN label stands in — „მერი ჩაჩანიძე TBC Capital"
        // works at TBC Capital. Only those words; the rest of the label stays
        // where it was. See labelEmployer.ts for what is dropped and why.
        timed(
          'labels',
          rolesFromLabels(
            rows.map((r) => ({
              label: r.saved_label ?? r.name,
              hasEmployer: r.employer !== null,
              hasTitle: r.jobPosition !== null,
            })),
          ),
        ),
        // #5479 (Misho's yes, 17 Oct): the owner's own tie to each go-between,
        // so the warmest comes first and the plan can say why. A failed read
        // keeps the order the query gave.
        timed(
          'ties',
          ownerTiesTo(
            userId,
            rows.flatMap((r) => (r.via_contacts ?? []).map((bridge) => bridge.phone)),
          ).catch(() => new Map<string, OwnerTie>()),
        ),
      ]);
    const viaLinks = await viaLinksRead;
    mark('decorate');
    console.log(
      `[second-degree] ${phaseLine(marks, Date.now() - began)} | ` +
        `decorate: ${concurrentLine(sideMarks)} | ` +
        `patterns ${n} phones ${friendPhones.length} rows ${rows.length} inflight ${inflightAtStart} ` +
        `pool ${poolLine(poolAtStart, readPool())}`,
    );

    const shaped = rows.map((row) => {
      /**
       * The tester's 68868 (TR, CH, LG, KN, NS — members, role 0 of 15): a
       * friend's label on a MEMBER was never read, because a member's row
       * carries the member's own name and the roles were read from that. The
       * label the bridge saved is read for everyone (Misho, 19 Oct: others'
       * labels are said, without the author); role_source says it is a label.
       */
      const labelled = row.saved_label ?? row.name;
      const fromLabel = (labelled !== null ? labelRoles.get(labelled) : undefined) ?? {};
      // 5446 (D792): found only by a goal they helped solve — offered, never described.
      const caseOnly = row.case_only === true;
      const employer = caseOnly ? null : (row.employer ?? fromLabel.employer ?? null);
      const jobPosition = caseOnly ? null : (row.jobPosition ?? fromLabel.title ?? null);
      // The weaker of the two, because one uncorroborated half is enough to
      // make the pair something to say carefully. Counts arrive as strings
      // from pg's bigint mapping.
      const sources = fewestSources(row.jobPositionSources, row.employer_sources);
      // #5974: heaviest colour link first; #5479's warmest-first is the tie-break.
      const bridges = heaviestLinkFirst(
        warmestFirst(oneRowPerBridge(row.via_contacts ?? []), viaTies),
        row.phone,
        viaLinks,
      );
      // #6899: a person not on Netai by the label of the bridge offered first.
      const bridgeName = nameOnlyFromLabel(bridges[0]?.saved_as ?? null);
      const shownName = row.own_name ?? bridgeName;
      return {
        phone: row.phone,
        // Row 296: a member's own name as they gave it; for anybody else only
        // the name words of a bridge's label, never the label itself.
        name: shownName,
        ...(shownName === null ? { name_note: NAME_WITHHELD_NOTE } : {}),
        employer,
        jobPosition,
        // The model must not read a label word as a confirmed fact: it is what
        // this person's savers wrote, not what anyone verified.
        ...((row.employer === null && employer !== null) ||
        (row.jobPosition === null && jobPosition !== null)
          ? { role_source: 'label' }
          : {}),
        /**
         * ROW 255 — ONE MEMBER'S NOTE IS NOT A FACT ABOUT SOMEBODY.
         *
         * The founder, 23 September (D449), after the tester found Test 2's
         * assistant stating „Netai Test 6 is a tax accountant" three times flat
         * on the strength of a single note Test 1 had saved: his own notes
         * count at once; anyone else's make the person FINDABLE at once and are
         * shown as a fact only once a second, independent member says the same;
         * before that the assistant gives the name and not the fact.
         *
         * `role_sources` is how many DISTINCT members said this value. The
         * caller decides what to do with it, and the prompt line that does so
         * is the tester's half — this only has to make the fact TELLABLE APART,
         * which until now it was not: a one-source note and a corroborated one
         * arrived as the same string.
         *
         * WHAT THE NUMBER CANNOT SEE, so nobody reads more into it than it
         * holds: two members who write „tax accountant" and „accountant" are
         * two sources only once `runSemanticMatching` has canonicalised them
         * together. Where it has not, this reads 1. It under-reports, never
         * over-reports — which is the safe direction here, since a low count
         * means the name is given without the fact.
         */
        ...(sources !== null ? { role_sources: sources } : {}),
        ...(caseOnly ? { found_by_their_own_work: FOUND_BY_OWN_WORK_NOTE } : {}),
        ownership: OWNERSHIP.SECOND_DEGREE,
        // By construction: the ranking drops every number the owner holds.
        in_your_contacts: false,
        // Consistent with the direct-search tools: every person-shaped result
        // carries is_member — and since Rule 13 (founder D102, 3 Sep) that
        // means a NETAI user, not merely an account. A resolved "UserPhone"
        // row proves an account exists; it does not prove the person has ever
        // opened Netai, and 62,146 of the 62,184 accounts never have.
        is_member: isMemberPhone(accountStates, row.phone),
        account_state: accountStateFor(accountStates, row.phone),
        netai_subscriber: isSubscriberPhone(accountStates, row.phone),
        ...netaiNotUsedYet(accountStates, row.phone),
        // #5479: the names in the same order as via_contacts.
        via:
          bridges.length > 0
            ? bridges.map((bridge) => bridge.name).filter((name): name is string => name !== null)
            : (row.via_names ?? []),
        via_contacts: bridges.map((bridge) => {
          const tie = tieToShow(viaTies.get(phoneDigits(bridge.phone))?.reason);
          const link = viaLinks.get(linkKey(bridge.phone, row.phone));
          const why = link === undefined ? null : colourWhy(link, bridge.name);
          return {
            name: bridge.name,
            phone: bridge.phone,
            // #6899: how THIS friend saved the person — the name to use when asking them.
            // #8528 (the tester's 80752 item 14, case 61; Misho's yes, 2 Nov): only for
            // somebody with no registered name. Beside a registered name it told the owner
            // how a named friend keeps that person in their own phonebook (D523).
            ...(row.own_name === null &&
              nameOnlyFromLabel(bridge.saved_as ?? null) !== null && {
                knows_them_as: nameOnlyFromLabel(bridge.saved_as ?? null),
              }),
            is_member: isMemberPhone(accountStates, bridge.phone),
            // #7826: not in the owner's phonebook — this member has the owner saved.
            ...(heldBy.has(phoneDigits(bridge.phone)) && { holds_you: true }),
            ...(sameCommunity.has(phoneDigits(bridge.phone)) && { same_community: true }),
            ...(tie ? { owner_tie: tie } : {}),
            ...(why !== null ? { colour_why: why } : {}),
          };
        }),
        // Strongest bridge→target relationship score (enrichment-computed,
        // 0..1) — how warm the best via's own tie to this person is. Missing
        // when no bridge has a computed score. A D34 relationship edge the
        // searcher owns lifts it (never says why — the edge itself is
        // private by design).
        ...(relationshipTouched.has(normalizePhone(row.phone))
          ? { via_warmth: applyRelationshipWarmth(row.warmth) }
          : row.warmth != null && { via_warmth: Number(row.warmth) }),
        // T15: how well this person matches the query, from every tag/fact on
        // them — public or not. Never the matched word itself, only the
        // score. Missing when nothing (public or private) matched at all.
        ...(signalStrength.has(row.phone) && {
          signal_strength: signalStrength.get(row.phone),
        }),
        ...((exclusions.get(phoneDigits(row.phone))?.length ?? 0) > 0 && {
          exclusions: exclusions.get(phoneDigits(row.phone)),
        }),
        // Internal identifiers for agent use — never displayed to the user.
        // target_user_id is set when the person is a registered Ally user;
        // target_phone is set when they are not (unregistered contact).
        ...(row.target_user_id != null
          ? { target_user_id: row.target_user_id }
          : { target_phone: row.phone }),
      };
    });
    // Ticket 16 Task 23: one person, one row, in the second circle too.
    const merged = await collapseMergedPhones(shaped);
    // Misho, 2 Dec: a lone first name gets the surname the network knows them by.
    const named = await withFullerNames(userId, merged.rows);
    const total = trueTotal(result.rows, result.rows.length - rows.length, merged);
    return {
      found: true,
      count: merged.rows.length,
      total,
      ...(total > merged.rows.length && { total_note: cappedTotalNote(total, merged.rows.length) }),
      results: named,
      bridges: bridgesSummary(named),
      presentation: SECOND_CIRCLE_PRESENTATION,
    };
  } catch (err) {
    /**
     * A SEARCH THAT COULD NOT FINISH IS NOT AN EMPTY NETWORK, and until today
     * this line said it was — `{ found: false }` is also what this tool
     * returns when nobody matched.
     *
     * It was not rare. Seven days to 20 September, from `tool_call_log`:
     * `search_second_degree:opening`, 152 calls, **51 FAILED**, every one a
     * statement timeout at about 16.4 seconds. A THIRD of the searches that
     * run when a goal opens, reported to somebody as an empty second circle.
     *
     * Five other tools said it the same way; the wording now lives in one
     * place. See searchDidNotFinish for the rest of the reasoning.
     */
    console.error('searchSecondDegree error:', (err as Error).message);
    return searchDidNotFinish('The second-degree search', err);
  } finally {
    // Every exit, including the early not-found returns and a throw. A counter
    // that leaks on one path stops being a measurement within an hour.
    inFlightSearches -= 1;
  }
}

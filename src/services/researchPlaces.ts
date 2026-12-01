import { query } from '../db/postgres/client';
import type { LevelFindings } from './fullResearch.service';
import { personRowsIn } from './researchPeopleList';
import { georgianToLatin } from './tools/transliterate';

/**
 * 1 Dec, the first two automatic researches: „interior designer in Tbilisi"
 * and „corporate events in Tbilisi". The city alone found 39 of the owner's
 * 44 contacts — their own labels carry it („Nika Tbilisi") — and the card and
 * the stop counted them as ways in, so the research stopped on people tied to
 * the request by nothing but the place.
 *
 * A request word is its place when both hold:
 *  - it is broad: alone it finds most of the owner's contacts the whole request
 *    found, far more than any other word does; and
 *  - it names a city in the City table, read in Latin letters.
 * Neither alone is enough: „interior" is also a city's name (it finds few), and
 * a single trade word can find most results without being a place.
 */
export const BROAD_SHARE = 2 / 3;
export const BROAD_OVER_NEXT = 2;
export const MIN_BROAD_PEOPLE = 10;
const PLACE_TIMEOUT_MS = 3_000;

const countIn = (result: object | null): number =>
  result === null ? 0 : personRowsIn(result).length;

/** Pure: the words that alone find most of what the whole request found, far ahead of the rest. */
export function broadWordsIn(found: LevelFindings): string[] {
  const whole = countIn(found.result);
  const words = (found.byWord ?? []).map((w) => ({ word: w.word, count: countIn(w.result) }));
  return words
    .filter(({ word, count }) => {
      const next = Math.max(0, ...words.filter((w) => w.word !== word).map((w) => w.count));
      return (
        count >= MIN_BROAD_PEOPLE && count >= whole * BROAD_SHARE && count >= next * BROAD_OVER_NEXT
      );
    })
    .map(({ word }) => word);
}

/** Pure: a word as the City table spells it. */
export function cityKey(word: string): string {
  return georgianToLatin(word.trim()).toLocaleLowerCase();
}

/**
 * Ops, 1 Dec 09:40Z: the next request said „თბილისში" (in Tbilisi), and only
 * the bare name was looked up. A word names a city when they share all of the
 * city's letters but its last few, and the word adds no more than a case
 * ending: „tbilisshi", „tbilisis", „batumshi" all name theirs.
 */
export const CITY_PREFIX_LETTERS = 4;
/** „kartuli" shares four letters with Kartal: a city's name keeps at least five. */
export const CITY_SHARED_LETTERS = 5;
export const CITY_ENDING_LETTERS = 2;
export const WORD_ENDING_LETTERS = 4;
const MAX_CITY_CANDIDATES = 500;

/** Pure: whether a word (Latin key) is a city's name, bare or with a case ending. */
export function namesTheCity(key: string, city: string): boolean {
  let shared = 0;
  while (shared < key.length && shared < city.length && key[shared] === city[shared]) shared += 1;
  return (
    shared >= Math.max(CITY_SHARED_LETTERS, city.length - CITY_ENDING_LETTERS) &&
    key.length - shared <= WORD_ENDING_LETTERS
  );
}

/** Pure: the LIKE pattern for the cities a key could name — its first letters, letters only. */
export function cityPattern(key: string): string | null {
  const start = [...key].slice(0, CITY_PREFIX_LETTERS).join('');
  return /^\p{L}+$/u.test(start) && [...start].length === CITY_PREFIX_LETTERS ? `${start}%` : null;
}

/** The given words that name a city. Fails towards none, so a failed read changes nothing. */
export async function wordsNamingACity(words: readonly string[]): Promise<string[]> {
  const patterns = words.map((w) => cityPattern(cityKey(w))).filter((p): p is string => p !== null);
  if (patterns.length === 0) return [];
  try {
    const found = await query<{ key: string }>(
      `SELECT DISTINCT lower(name) AS key FROM "City"
        WHERE lower(name) LIKE ANY($1::text[]) LIMIT ${MAX_CITY_CANDIDATES}`,
      [patterns],
      PLACE_TIMEOUT_MS,
    );
    const cities = found.rows.map((row) => row.key);
    return words.filter((word) => cities.some((city) => namesTheCity(cityKey(word), city)));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[full-research] place not read:', (err as Error).message);
    return [];
  }
}

/** The request's place among a level's words: broad there, and a city's name. */
export async function placeWordsIn(found: LevelFindings | undefined): Promise<string[]> {
  if (found === undefined) return [];
  return wordsNamingACity(broadWordsIn(found));
}

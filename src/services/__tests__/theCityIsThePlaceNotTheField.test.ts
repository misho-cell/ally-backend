import { query } from '../../db/postgres/client';
import {
  LevelFindings,
  oneNetworkLevelAtATime,
  ResearchLevel,
  waysFoundIn,
  withoutPlaceWords,
} from '../fullResearch.service';
import { isInField, ownContactsInField, stemsOf } from '../ownContactsInField';
import {
  broadWordsIn,
  cityKey,
  cityPattern,
  namesTheCity,
  placeWordsIn,
  wordsNamingACity,
} from '../researchPlaces';

jest.mock('../../db/postgres/client', () => ({ query: jest.fn() }));
const mockQuery = query as jest.MockedFunction<typeof query>;

const CITY = 'თბილისი';
const TRADE = 'დიზაინერი';
const WORDS = `${TRADE} ${CITY}`;

function contact(n: number, tag: string): Record<string, unknown> {
  return {
    phone: `+99550000${String(1000 + n)}`,
    name: `Person ${n}`,
    saved_as: `Person ${n}`,
    tags: [tag],
    in_your_contacts: true,
  };
}

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, i) => from + i);

/** 1 Dec: the city alone found 39 of the owner's 44 contacts, their labels carrying only it. */
function ownLevel(cityOnly: number, inTrade: number): LevelFindings {
  const byCity = range(0, cityOnly).map((n) => contact(n, `${CITY}-ტაქსი`));
  const byTrade = range(100, 100 + inTrade).map((n) => contact(n, TRADE));
  return {
    level: ResearchLevel.Own,
    result: { results: [...byCity, ...byTrade] },
    byWord: [
      { word: TRADE, result: { results: byTrade } },
      { word: CITY, result: { results: byCity } },
    ],
  };
}

describe('the request’s city is its place, not its field', () => {
  beforeEach(() => mockQuery.mockReset());

  it('finds the broad word: most of the people, far ahead of the others', () => {
    expect(broadWordsIn(ownLevel(39, 2))).toEqual([CITY]);
    // A word that finds few is not broad, even when it names a city.
    expect(broadWordsIn(ownLevel(4, 2))).toEqual([]);
    // Two words that find about as many: neither is the place.
    expect(broadWordsIn(ownLevel(12, 9))).toEqual([]);
    expect(broadWordsIn({ level: ResearchLevel.Own, result: null })).toEqual([]);
  });

  it('reads the city in Latin letters, and only a city’s name counts', async () => {
    expect(cityKey(CITY)).toBe('tbilisi');
    mockQuery.mockResolvedValueOnce({ rows: [{ key: 'tbilisi' }] } as never);
    expect(await wordsNamingACity([CITY, TRADE])).toEqual([CITY]);
    expect(mockQuery.mock.calls[0][1]).toEqual([['tbil%', `${cityKey(TRADE).slice(0, 4)}%`]]);
  });

  it('reads the city in its case forms too (ops, 1 Dec 09:40Z)', async () => {
    expect(namesTheCity(cityKey('თბილისში'), 'tbilisi')).toBe(true);
    expect(namesTheCity(cityKey('თბილისის'), 'tbilisi')).toBe(true);
    expect(namesTheCity(cityKey('ბათუმში'), 'batumi')).toBe(true);
    expect(namesTheCity(cityKey('ქუთაისში'), 'tbilisi')).toBe(false);
    expect(namesTheCity('kartuli', 'kartal')).toBe(false);
    expect(cityPattern('a_b%c')).toBeNull();
    mockQuery.mockResolvedValueOnce({ rows: [{ key: 'tbilisi' }] } as never);
    expect(await wordsNamingACity(['თბილისში'])).toEqual(['თბილისში']);
  });

  it('reads nothing when no word is broad, and fails towards no place', async () => {
    expect(await placeWordsIn(ownLevel(4, 2))).toEqual([]);
    expect(mockQuery).not.toHaveBeenCalled();
    mockQuery.mockRejectedValueOnce(new Error('timeout'));
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await placeWordsIn(ownLevel(39, 2))).toEqual([]);
  });

  it('a contact tied only by the city is no way in and no card line', () => {
    const own = ownLevel(39, 2);
    expect(waysFoundIn([own], WORDS)).toBe(41);
    expect(waysFoundIn([own], WORDS, [CITY])).toBe(2);
    const card = ownContactsInField([own.result as object], WORDS, () => true, [CITY]);
    expect(card.map((c) => c.tie.value)).toEqual([TRADE, TRADE]);
  });

  it('a field word must begin a word and keep most of itself (Misho, 1 Dec)', () => {
    const stems = stemsOf('interior designer');
    const working = (job: string): boolean =>
      isInField({ phone: '+995500000301', name: 'X', tags: [], jobPosition: job }, stems);
    expect(working('intern')).toBe(false);
    expect(working('Senior Interior Designer')).toBe(true);
    expect(working('designers studio')).toBe(true);
    expect(working('graphic redesigner')).toBe(false);
    const georgian = stemsOf('ინტერიერის დიზაინერი');
    expect(isInField({ phone: '+995500000302', name: 'Y', tags: ['დიზაინერს'] }, georgian)).toBe(
      true,
    );
  });

  it('what the city alone found is neither listed nor counted (ops, 1 Dec 10:25Z)', () => {
    const own = ownLevel(39, 2);
    expect(withoutPlaceWords(own, [CITY]).byWord?.map((w) => w.word)).toEqual([TRADE]);
    expect(withoutPlaceWords(own, [])).toBe(own);
    const plain: LevelFindings = { level: ResearchLevel.Web, result: null };
    expect(withoutPlaceWords(plain, [CITY])).toBe(plain);
  });
});

describe('the levels that walk the network take turns (ops, 1 Dec 10:25Z)', () => {
  it('never runs two network levels at once, while a light one may run beside', async () => {
    let running = 0;
    let most = 0;
    const order: string[] = [];
    const run = oneNetworkLevelAtATime(async (spec: { byWord: boolean; name: string }) => {
      running += spec.byWord ? 1 : 0;
      most = Math.max(most, running);
      order.push(`start ${spec.name}`);
      await new Promise((resolve) => setImmediate(resolve));
      running -= spec.byWord ? 1 : 0;
      order.push(`end ${spec.name}`);
      return spec.name;
    });
    const done = await Promise.all([
      run({ byWord: true, name: 'second' }),
      run({ byWord: true, name: 'further' }),
      run({ byWord: false, name: 'needs' }),
    ]);
    expect(done).toEqual(['second', 'further', 'needs']);
    expect(most).toBe(1);
    expect(order.indexOf('start further')).toBeGreaterThan(order.indexOf('end second'));
  });

  it('a failed turn does not hold back the next', async () => {
    const run = oneNetworkLevelAtATime(async (spec: { byWord: boolean; fail: boolean }) => {
      if (spec.fail) throw new Error('timeout');
      return 'ok';
    });
    await expect(run({ byWord: true, fail: true })).rejects.toThrow('timeout');
    await expect(run({ byWord: true, fail: false })).resolves.toBe('ok');
  });
});

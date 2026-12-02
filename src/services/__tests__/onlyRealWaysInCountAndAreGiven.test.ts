const mockJudge = jest.fn();
jest.mock('../ownContactsJudge', () => ({
  ...jest.requireActual('../ownContactsJudge'),
  askTheJudge: (...a: unknown[]) => mockJudge(...a),
}));
const mockLabels = jest.fn();
jest.mock('../ownContactsEvidence', () => ({
  labelsOthersGave: (...a: unknown[]) => mockLabels(...a),
}));

import { readFileSync } from 'fs';
import { join } from 'path';
import { LevelFindings, onlyCheckedWays, ResearchLevel } from '../fullResearch.service';
import { reachedLines, surelyReached } from '../reachedWaysJudge';

const CONTEXT = { userId: '7', threadId: 11 };
const REQUEST = 'იუსტიციის სახლში მინდა ნაცნობი';
const person = (n: number, about: string) => ({
  phone: `+99555500${1000 + n}`,
  name: `Person ${n}`,
  about,
});

/**
 * Misho, 2 Dec: „at least three real options, each one that truly reaches the
 * right person; not the cases where it writes it does not know for sure. Keep
 * searching until it finds three real ones, unless the whole search passes 250."
 */
describe('only real ways in count, and only they are given', () => {
  beforeEach(() => {
    mockJudge.mockReset();
    mockLabels
      .mockReset()
      .mockResolvedValue(new Map([['995555001001', ['coordinator', 'iusticia']]]));
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('keeps whom the model ties to the request, with the reason, by phone', async () => {
    mockJudge.mockResolvedValueOnce('{"keep":[{"n":1,"why":"იუსტიციის სახლის კოორდინატორია"}]}');
    const sure = await surelyReached(
      REQUEST,
      [person(1, 'via: Levan'), person(2, 'jobPosition: lawyer')],
      CONTEXT,
    );
    expect([...sure]).toEqual([['995555001001', 'იუსტიციის სახლის კოორდინატორია']]);
    const [, request, lines, context, kind] = mockJudge.mock.calls[0] as unknown[];
    expect(request).toBe(REQUEST);
    expect(lines).toContain('1. Person 1 | via: Levan | labels: coordinator, iusticia');
    expect(lines).not.toContain('+995');
    expect(context).toEqual(CONTEXT);
    expect(kind).toBe('reached_ways_judge');
  });

  it('keeps nobody when the reading fails or cannot be read, and asks nothing for nobody', async () => {
    mockJudge.mockRejectedValueOnce(new Error('timeout'));
    expect((await surelyReached(REQUEST, [person(1, '')], CONTEXT)).size).toBe(0);
    mockJudge.mockResolvedValueOnce('maybe the first');
    expect((await surelyReached(REQUEST, [person(1, '')], CONTEXT)).size).toBe(0);
    expect((await surelyReached(REQUEST, [], CONTEXT)).size).toBe(0);
    expect(mockJudge).toHaveBeenCalledTimes(2);
  });

  it('never shows the model a phone number', () => {
    expect(reachedLines([person(3, 'via_contacts: +995 555 123 456 Nino')], new Map())).toBe(
      '1. Person 3 | via_contacts: Nino',
    );
  });

  it('a way level keeps only the checked people, each with why; other levels stay whole', () => {
    const second: LevelFindings = {
      level: ResearchLevel.Second,
      result: {
        results: [
          {
            phone: '+995555001001',
            name: 'Tamar',
            via_contacts: [{ phone: '+995555009', name: 'Levan' }],
          },
          { phone: '+995555001002', name: 'Nino' },
        ],
        bridges: [{ phone: '+995555009', name: 'Levan', knows: 2 }],
      },
      byWord: [
        { word: 'იუსტიციის', result: { results: [{ phone: '+995555001002', name: 'Nino' }] } },
      ],
    };
    const sure = new Map([['995555001001', 'იუსტიციის სახლის კოორდინატორია']]);
    const kept = onlyCheckedWays(second, sure);
    expect(kept.result).toEqual({
      results: [
        {
          phone: '+995555001001',
          name: 'Tamar',
          via_contacts: [{ phone: '+995555009', name: 'Levan' }],
          why_a_way_in: 'იუსტიციის სახლის კოორდინატორია',
        },
      ],
      bridges: [],
    });
    expect(kept.byWord?.[0].result).toEqual({ results: [] });
    const own: LevelFindings = {
      level: ResearchLevel.Own,
      result: { results: [{ phone: '+995555001002' }] },
    };
    expect(onlyCheckedWays(own, sure)).toBe(own);
  });

  it('the stop counts the judged ways, and the answer reads only them', () => {
    const source = readFileSync(join(__dirname, '..', 'fullResearch.service.ts'), 'utf8');
    expect(source).toContain('const reached = (await sureReachedIn(done)).size;');
    expect(source).toContain('const ways = (sure?.length ?? 0) + reached;');
    expect(source).toMatch(
      /onlyCheckedWays\(\s*withoutPlaceWords\(withoutWithheld\(found, request\.withheld\), places\),\s*sureReached,/u,
    );
    expect(source).toContain('- CHECKED WAYS IN');
  });
});

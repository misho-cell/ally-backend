const mockCreate = jest.fn();
jest.mock('../../config/anthropic', () => ({
  __esModule: true,
  default: { messages: { create: (...a: unknown[]) => mockCreate(...a) } },
}));
const mockRecord = jest.fn();
jest.mock('../costLedger.service', () => ({
  recordClaudeUsage: (...a: unknown[]) => mockRecord(...a),
}));

import { readFileSync } from 'fs';
import { join } from 'path';
import { JUDGE_MAX_CONTACTS, judgeLines, keptReasons, surelyInField } from '../ownContactsJudge';
import { OwnContactInField, OwnTieKind } from '../ownContactsInField';

const contact = (n: number, value: string): OwnContactInField => ({
  phone: `+99555500${String(1000 + n)}`,
  name: `Person ${n}`,
  tie: { kind: OwnTieKind.Label, value },
  hits: 1,
});

const replying = (text: string): void => {
  mockCreate.mockResolvedValueOnce({
    content: [{ type: 'text', text }],
    usage: { input_tokens: 10, output_tokens: 5 },
  });
};

const CONTEXT = { userId: '7', threadId: 11 };
const REQUEST = 'კარგი სამშენებლო კომპანია თბილისში';

/**
 * Misho, 1 Dec: „only people who are certainly, or very likely, from this
 * field; rather fewer or nobody than other kinds of people."
 */
describe('the own-contacts card shows only people surely in the field', () => {
  beforeEach(() => {
    mockCreate.mockReset();
    mockRecord.mockReset().mockResolvedValue(undefined);
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('keeps only whom the model judges in the field, in their order', async () => {
    const builder = contact(1, 'მშენებელი');
    const stranger = contact(2, 'კარგი ბიჭი');
    const firm = contact(3, 'სამშენებლო კომპანია');
    replying('{"keep":[{"n":3,"why":"სამშენებლო კომპანიაა"},{"n":1,"why":""}]}');
    const kept = await surelyInField(REQUEST, [builder, stranger, firm], CONTEXT);
    expect(kept).toEqual([
      builder,
      { ...firm, tie: { kind: OwnTieKind.Judged, value: 'სამშენებლო კომპანიაა' } },
    ]);
    const sent = mockCreate.mock.calls[0][0] as { messages: { content: string }[] };
    expect(sent.messages[0].content).toContain(REQUEST);
    expect(sent.messages[0].content).toContain('2. saved as "Person 2" | label: კარგი ბიჭი\n');
    expect(sent.messages[0].content).not.toContain('+995');
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ threadId: 11 }));
  });

  it('a request for someone at a named organisation keeps only people tied to it', async () => {
    // Misho, 2 Dec: asked for someone at the House of Justice, the card offered two lawyers.
    replying('{"keep":[]}');
    await surelyInField('იუსტიციის სახლში მინდა ნაცნობი', [contact(1, 'იურისტი')], CONTEXT);
    const sent = mockCreate.mock.calls[0][0] as { system: string };
    expect(sent.system).toContain(
      'keep\nonly contacts the evidence ties to that organisation itself',
    );
    expect(sent.system).toContain('a related profession');
  });

  it('an empty answer is a valid one: nobody is shown', async () => {
    replying('{"keep":[]}');
    expect(await surelyInField(REQUEST, [contact(1, 'კარგი')], CONTEXT)).toEqual([]);
  });

  it('when the reading fails or cannot be read, nobody is kept', async () => {
    mockCreate.mockRejectedValueOnce(new Error('timeout'));
    expect(await surelyInField(REQUEST, [contact(1, 'მშენებელი')], CONTEXT)).toEqual([]);
    replying('I think the first one');
    expect(await surelyInField(REQUEST, [contact(1, 'მშენებელი')], CONTEXT)).toEqual([]);
  });

  it('asks nothing when there is nobody, and at most a bounded list', async () => {
    expect(await surelyInField(REQUEST, [], CONTEXT)).toEqual([]);
    expect(mockCreate).not.toHaveBeenCalled();
    const many = Array.from({ length: JUDGE_MAX_CONTACTS + 5 }, (_, i) => contact(i, 'მშენებელი'));
    replying('{"keep":[{"n":1,"why":""}]}');
    expect(await surelyInField(REQUEST, many, CONTEXT)).toEqual([many[0]]);
    const sent = mockCreate.mock.calls[0][0] as { messages: { content: string }[] };
    expect(sent.messages[0].content).not.toContain(`${JUDGE_MAX_CONTACTS + 1}. saved as`);
  });

  it('reads the kept contacts and their reasons strictly', () => {
    expect(keptReasons('{"keep":[{"n":1,"why":" a "},{"n":2}]}', 3)).toEqual(
      new Map([
        [1, 'a'],
        [2, ''],
      ]),
    );
    expect(keptReasons('ok {"keep":[{"n":0},{"n":4},{"n":"3"},{"n":1.5},2]} done', 3)).toEqual(
      new Map(),
    );
    expect(keptReasons('{"keep":"all"}', 3)).toBeNull();
    expect(keptReasons('no json', 3)).toBeNull();
    expect(keptReasons('{broken', 3)).toBeNull();
  });

  it('shows the model what is known of each contact, never a number', () => {
    const tornike: OwnContactInField = {
      phone: '+995555009999',
      name: 'Tornike A',
      tie: { kind: OwnTieKind.OthersLabels, value: '' },
      hits: 2,
      work: 'Board Member, ARCI (ex-CEO)',
    };
    expect(judgeLines([tornike])).toBe(
      '1. saved as "Tornike A" | work: Board Member, ARCI (ex-CEO)',
    );
  });

  it('the stop counts only the judged contacts as ways in', () => {
    const source = readFileSync(join(__dirname, '..', 'fullResearch.service.ts'), 'utf8');
    expect(source).toContain('const ways = (sure?.length ?? 0) + reached;');
    expect(source).toContain('ownContactsLeft(waiting.sureOwn, replies, contacted)');
  });
});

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
import { JUDGE_MAX_CONTACTS, judgeLines, keptNumbers, surelyInField } from '../ownContactsJudge';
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
    replying('{"keep":[3,1]}');
    const kept = await surelyInField(REQUEST, [builder, stranger, firm], CONTEXT);
    expect(kept).toEqual([builder, firm]);
    const sent = mockCreate.mock.calls[0][0] as { messages: { content: string }[] };
    expect(sent.messages[0].content).toContain(REQUEST);
    expect(sent.messages[0].content).toContain('2. saved as "Person 2" | label: კარგი ბიჭი');
    expect(sent.messages[0].content).not.toContain('+995');
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ threadId: 11 }));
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
    replying('{"keep":[1]}');
    expect(await surelyInField(REQUEST, many, CONTEXT)).toEqual([many[0]]);
    const sent = mockCreate.mock.calls[0][0] as { messages: { content: string }[] };
    expect(sent.messages[0].content).not.toContain(`${JUDGE_MAX_CONTACTS + 1}. saved as`);
  });

  it('reads the kept numbers strictly', () => {
    expect(keptNumbers('{"keep":[1,2]}', 3)).toEqual(new Set([1, 2]));
    expect(keptNumbers('ok {"keep":[0,4,2,"3",1.5]} done', 3)).toEqual(new Set([2]));
    expect(keptNumbers('{"keep":"all"}', 3)).toBeNull();
    expect(keptNumbers('no json', 3)).toBeNull();
    expect(keptNumbers('{broken', 3)).toBeNull();
  });

  it('shows a reason that quotes nothing by its kind', () => {
    const plain: OwnContactInField = {
      ...contact(1, ''),
      tie: { kind: OwnTieKind.Work, value: '' },
    };
    expect(judgeLines([plain])).toBe('1. saved as "Person 1" | work');
  });

  it('the stop counts only the judged contacts as ways in', () => {
    const source = readFileSync(join(__dirname, '..', 'fullResearch.service.ts'), 'utf8');
    expect(source).toContain('const ways = (sure?.length ?? 0) + reachedWaysIn(done);');
    expect(source).toContain('ownContactsLeft(waiting.sureOwn, replies, contacted)');
  });
});

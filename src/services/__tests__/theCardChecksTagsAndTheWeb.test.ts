const mockQuery = jest.fn();
jest.mock('../../db/postgres/client', () => ({
  __esModule: true,
  query: (...a: unknown[]) => mockQuery(...a),
}));
const mockGrounded = jest.fn();
jest.mock('../tools/geminiSearch', () => ({
  groundedCall: (...a: unknown[]) => mockGrounded(...a),
  answerText: (data: { text: string }) => data.text,
}));
const mockRecord = jest.fn();
jest.mock('../costLedger.service', () => ({
  recordFixedUsage: (...a: unknown[]) => mockRecord(...a),
}));

import {
  MAX_COMPANIES,
  companyLineFrom,
  companyOf,
  evidenceFor,
  labelsOthersGave,
} from '../ownContactsEvidence';
import { judgeLines } from '../ownContactsJudge';
import { OwnContactInField, OwnTieKind } from '../ownContactsInField';

const contact = (n: number, work: string): OwnContactInField => ({
  phone: `+99555500${String(1000 + n)}`,
  name: `Person ${n}`,
  tie: { kind: OwnTieKind.Plain, value: '' },
  hits: 1,
  work,
});

const CONTEXT = { userId: '7', threadId: 11 };

/**
 * Misho, 1 Dec: „check the people found on the web, and check their tags well,
 * before you write to me."
 */
describe('the card’s check reads the labels and the web', () => {
  const savedKey = process.env.GEMINI_API_KEY;
  beforeEach(() => {
    mockQuery.mockReset();
    mockGrounded.mockReset();
    mockRecord.mockReset().mockResolvedValue(undefined);
    process.env.GEMINI_API_KEY = 'test-key';
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterAll(() => {
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedKey;
  });

  it('takes the company from the stated work, after the role', () => {
    expect(companyOf(contact(1, 'Board Member, ARCI'))).toBe('ARCI');
    expect(companyOf(contact(2, 'Designer'))).toBeNull();
    expect(companyOf(contact(3, ''))).toBeNull();
  });

  it('keeps the web’s one line, and nothing when it is not sure', () => {
    expect(companyLineFrom('A real-estate developer in Tbilisi.\nMore')).toBe(
      'A real-estate developer in Tbilisi.',
    );
    expect(companyLineFrom('Unknown')).toBe('');
    expect(companyLineFrom('  ')).toBe('');
  });

  it('reads the labels by phone digits, most used first, and nothing on failure', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [
        { phone: '+995555001001', tag: 'prarabi' },
        { phone: '+995555001001', tag: 'temuri' },
      ],
    });
    const labels = await labelsOthersGave(['+995 555 00 1001']);
    expect(labels.get('995555001001')).toEqual(['prarabi', 'temuri']);
    expect(mockQuery.mock.calls[0][1]).toEqual([['+995555001001'], 8]);
    mockQuery.mockRejectedValueOnce(new Error('timeout'));
    expect((await labelsOthersGave(['+995555001001'])).size).toBe(0);
    expect((await labelsOthersGave([])).size).toBe(0);
  });

  it('asks the web once per company, books each search, and reads at most a few', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    mockGrounded.mockResolvedValue({ text: 'A marketing agency.' });
    const people = [contact(1, 'PM, Swift'), contact(2, 'Designer, Swift'), contact(3, 'Chef')];
    const evidence = await evidenceFor(people, CONTEXT);
    expect(mockGrounded).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'web_search', provider: 'gemini', threadId: 11 }),
    );
    expect(evidence.map((e) => e.companyLine)).toEqual([
      'A marketing agency.',
      'A marketing agency.',
      '',
    ]);
    mockGrounded.mockClear();
    const many = Array.from({ length: MAX_COMPANIES + 4 }, (_, i) => contact(i, `CEO, Firm ${i}`));
    await evidenceFor(many, CONTEXT);
    expect(mockGrounded).toHaveBeenCalledTimes(MAX_COMPANIES);
  });

  it('leaves the company line empty when the web fails', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    mockGrounded.mockRejectedValueOnce(new Error('aborted'));
    const [only] = await evidenceFor([contact(1, 'CEO, Firm')], CONTEXT);
    expect(only.companyLine).toBe('');
  });

  it('shows the model the labels and the web line beside the work', () => {
    const line = judgeLines(
      [contact(1, 'Board Member, ARCI')],
      [{ labels: ['developer', 'tornike'], companyLine: 'A real-estate developer.' }],
    );
    expect(line).toBe(
      '1. saved as "Person 1" | work: Board Member, ARCI | labels: developer, tornike | ' +
        'company_web: A real-estate developer.',
    );
  });
});

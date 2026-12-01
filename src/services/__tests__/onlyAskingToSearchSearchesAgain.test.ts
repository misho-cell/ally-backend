const mockCreate = jest.fn();
jest.mock('../../config/anthropic', () => ({
  __esModule: true,
  default: { messages: { create: (...a: unknown[]) => mockCreate(...a) } },
}));
jest.mock('../costLedger.service', () => ({
  recordClaudeUsage: jest.fn().mockResolvedValue(undefined),
}));

import { readFileSync } from 'fs';
import { join } from 'path';
import { asksToSearchAgain, saysYes } from '../searchIntent.service';

const ORIGIN = { userId: '7', runId: 'r', threadId: 11 };
const replying = (text: string): void => {
  mockCreate.mockResolvedValueOnce({
    content: [{ type: 'text', text }],
    usage: { input_tokens: 5, output_tokens: 1 },
  });
};

/**
 * Misho, 1 Dec: in a goal's conversation, „Ako migrates databases, what has he
 * to do with it?" and „whom do you advise we write to?" were each searched as
 * a new request, and the long answer offered strangers for „databases".
 */
describe('in a goal conversation only a line that asks for a search is searched again', () => {
  beforeEach(() => mockCreate.mockReset());

  it('reads the small model’s yes or no', async () => {
    expect(saysYes(' Yes')).toBe(true);
    expect(saysYes('no')).toBe(false);
    expect(saysYes('')).toBe(false);
    replying('yes');
    expect(await asksToSearchAgain('მოძებნე კიდევ', ORIGIN)).toBe(true);
    replying('no');
    expect(await asksToSearchAgain('აკო ბაზების მიგრაციას აკეთებს და რა შუაშია?', ORIGIN)).toBe(
      false,
    );
    const asked = mockCreate.mock.calls[0][0] as { system: string };
    expect(asked.system).toContain('a question or a complaint about someone');
  });

  it('searches nothing on an empty line or a failed reading', async () => {
    expect(await asksToSearchAgain('  ', ORIGIN)).toBe(false);
    expect(mockCreate).not.toHaveBeenCalled();
    mockCreate.mockRejectedValueOnce(new Error('timeout'));
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await asksToSearchAgain('მოძებნე', ORIGIN)).toBe(false);
  });

  it('is the check a goal conversation’s line goes through', () => {
    const chat = readFileSync(join(__dirname, '..', 'chat.service.ts'), 'utf8');
    expect(chat).toMatch(
      /: goalOfThread !== null\s*\? searchAskedAgain\(userId, goalText, runId, threadId\)\s*: webIsWanted\(/u,
    );
  });
});

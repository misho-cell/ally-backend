import { readFileSync } from 'fs';
import { join } from 'path';
import { forgetTurns, researchInTurn } from '../researchTurns';

/**
 * Ops, 2 Dec (thread 86461): a second „search again" started a second full
 * research while the first still ran on the same conversation.
 */
describe('a conversation runs one full research at a time', () => {
  beforeEach(() => {
    forgetTurns();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  const gate = (): { promise: Promise<void>; open: () => void } => {
    let open = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open };
  };
  const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

  it('a second ask waits for the first, and only the newest waiting one runs', async () => {
    const first = gate();
    const ran: string[] = [];
    expect(researchInTurn(1, () => first.promise.then(() => void ran.push('first')))).toBe(true);
    expect(researchInTurn(1, async () => void ran.push('second'))).toBe(false);
    expect(researchInTurn(1, async () => void ran.push('third'))).toBe(false);
    await settle();
    expect(ran).toEqual([]);
    first.open();
    await settle();
    await settle();
    expect(ran).toEqual(['first', 'third']);
  });

  it('other conversations are not held, and a failed research frees the turn', async () => {
    const ran: number[] = [];
    researchInTurn(1, () => Promise.reject(new Error('boom')));
    expect(researchInTurn(2, async () => void ran.push(2))).toBe(true);
    await settle();
    expect(researchInTurn(1, async () => void ran.push(1))).toBe(true);
    await settle();
    expect(ran).toEqual([2, 1]);
  });

  it('the full research starts through the turn', () => {
    const chat = readFileSync(join(__dirname, '..', 'chat.service.ts'), 'utf8');
    expect(chat).toContain(
      'researchInTurn(threadId, () => researchAndAnswer(research, threadId, depth));',
    );
  });
});

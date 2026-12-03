jest.mock('../../db/postgres/client', () => ({ __esModule: true, query: jest.fn() }));

import { query } from '../../db/postgres/client';
import {
  forgetSurnameSpellings,
  learnSurnameSpellings,
  learnedSurnameSpelling,
} from '../surnameSpelling';

const mockQuery = query as jest.MockedFunction<typeof query>;

/**
 * Ops, 3 Dec: after a full research the answer's surnames were read one by
 * one, and the post-run guards took up to 29 s.
 */
describe('an answer waits only a short while for its surnames', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    forgetSurnameSpellings();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('reads them a few at a time, not one after another', async () => {
    let open = 0;
    let most = 0;
    mockQuery.mockImplementation(async () => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 5));
      open -= 1;
      return { rows: [], rowCount: 0 } as never;
    });
    await learnSurnameSpellings(['Beridze', 'Abuladze', 'Kapanadze', 'Gelashvili'], 1_000);
    expect(most).toBe(3);
  });

  it('stops waiting at the budget; what was slow is still learned behind', async () => {
    let finish: () => void = () => undefined;
    mockQuery.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ rows: [{ candidate: 'ბერიძე', n: 50 }], rowCount: 1 } as never);
        }),
    );
    const started = Date.now();
    await learnSurnameSpellings(['Beridze'], 20);
    expect(Date.now() - started).toBeLessThan(500);
    expect(learnedSurnameSpelling('Beridze')).toBeNull();
    finish();
    await new Promise((r) => setImmediate(r));
    expect(learnedSurnameSpelling('Beridze')).toBe('ბერიძე');
  });
});

jest.mock('../../db/postgres/client', () => ({ __esModule: true, query: jest.fn() }));
jest.mock('../privacyRights.service', () => ({ __esModule: true, deleteMyAccount: jest.fn() }));

import { query } from '../../db/postgres/client';
import { deleteMyAccount, ErasureReport } from '../privacyRights.service';
import { eraseAccountForRetest } from '../adminErase.service';

const mockQuery = query as jest.MockedFunction<typeof query>;
const mockErase = deleteMyAccount as jest.MockedFunction<typeof deleteMyAccount>;
const REPORT = { userId: 7, rowsDeleted: {}, dryRun: false } as unknown as ErasureReport;

function rows(r: object[]): never {
  return { rows: r, rowCount: r.length } as never;
}

beforeEach(() => {
  mockQuery.mockReset();
  mockErase.mockReset();
  mockErase.mockResolvedValue(REPORT);
});

describe('eraseAccountForRetest', () => {
  it('refuses an id that is no live account, and erases nothing', async () => {
    mockQuery.mockResolvedValueOnce(rows([]));
    await expect(eraseAccountForRetest(7, false)).resolves.toEqual({
      ok: false,
      refusal: 'no live account with that id',
    });
    expect(mockErase).not.toHaveBeenCalled();
  });

  it('refuses an account already erased', async () => {
    mockQuery.mockResolvedValueOnce(rows([{ deleted: true }]));
    await expect(eraseAccountForRetest(7, false)).resolves.toMatchObject({ ok: false });
    expect(mockErase).not.toHaveBeenCalled();
  });

  it('a dry run reports and lifts nothing', async () => {
    mockQuery
      .mockResolvedValueOnce(rows([{ deleted: false }]))
      .mockResolvedValueOnce(rows([{ phone: '+995 500 00 00 01' }]));
    const out = await eraseAccountForRetest(7, true);
    expect(out).toMatchObject({ ok: true, dryRun: true, numbersFreed: 1 });
    expect(mockErase).toHaveBeenCalledWith('7', true);
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('erases with the ordinary erasure and gives the number back', async () => {
    mockQuery
      .mockResolvedValueOnce(rows([{ deleted: false }]))
      .mockResolvedValueOnce(rows([{ phone: '+995 500 00 00 01' }]))
      .mockResolvedValueOnce(rows([{}]));
    const out = await eraseAccountForRetest(7, false);
    expect(out).toMatchObject({ ok: true, dryRun: false, numbersFreed: 1 });
    expect(mockErase).toHaveBeenCalledWith('7', false);
    const lift = mockQuery.mock.calls[2];
    expect(String(lift[0])).toContain('DELETE FROM phone_optouts');
    expect(lift[1]).toEqual([['995500000001']]);
  });
});

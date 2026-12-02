jest.mock('../../db/postgres/client', () => ({ query: jest.fn(), __esModule: true }));

import { readFileSync } from 'fs';
import { join } from 'path';
import { query } from '../../db/postgres/client';
import { getPendingUpdates, WHOLE_ACCOUNT } from '../pendingUpdates.service';

const mockQuery = query as jest.MockedFunction<typeof query>;

/**
 * Misho, 2 Dec: „while I talk about one subject it brings up earlier ones; it
 * should ask those at another time". Another goal's three-day item landed
 * right under his House of Justice answer.
 */
describe('a goal’s conversation releases only that goal’s waiting items', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 } as never);
  });

  it('scoped to a goal, the release reads only that goal’s rows', async () => {
    await getPendingUpdates('501', { taskId: 41 });
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('AND ($8::boolean IS NOT TRUE OR p.task_id = $9::int)');
    expect(params.slice(7)).toEqual([true, 41, null]);
  });

  it('with no goal, the whole account is read as before', async () => {
    await getPendingUpdates('501', WHOLE_ACCOUNT);
    await getPendingUpdates('501');
    for (const call of mockQuery.mock.calls) {
      expect((call[1] as unknown[]).slice(7)).toEqual([false, null, null]);
    }
  });

  it('the run scopes by its conversation’s goal, and says the waiting count only with no goal', () => {
    const chat = readFileSync(join(__dirname, '..', 'chat.service.ts'), 'utf8');
    expect(chat).toContain('const scope = await conversationScope(threadId);');
    expect(chat).toContain('getPendingUpdates(userId, scope)');
    expect(chat).toContain('morePending > 0 && scope === WHOLE_ACCOUNT');
    expect(chat).toContain('return goal === null ? WHOLE_ACCOUNT : { taskId: goal.id };');
  });
});

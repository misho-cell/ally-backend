jest.mock('../../db/postgres/client', () => ({
  __esModule: true,
  query: jest.fn(),
  withTransaction: jest.fn(),
}));
jest.mock('../../db/neo4j/client', () => ({ __esModule: true, getSession: jest.fn() }));
jest.mock('../stripe.service', () => ({
  __esModule: true,
  cancelSubscriptionsForCustomer: jest.fn(),
}));

import { unlinkOthersThreads } from '../privacyRights.service';

describe('unlinkOthersThreads', () => {
  it("clears only the threads' link to the requests this account made", async () => {
    const client = { query: jest.fn().mockResolvedValue({ rowCount: 2 }) };
    await expect(unlinkOthersThreads(client as never, '7')).resolves.toBe(2);
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('UPDATE threads SET introduction_request_id = NULL');
    expect(sql).toContain('SELECT id FROM introduction_requests WHERE requester_user_id = $1');
    expect(sql).not.toMatch(/DELETE/i);
    expect(params).toEqual(['7']);
  });

  it('answers 0 when nothing pointed at them', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rowCount: null }) };
    await expect(unlinkOthersThreads(client as never, '7')).resolves.toBe(0);
  });
});

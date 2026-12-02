const mockQuery = jest.fn();
jest.mock('../../db/postgres/client', () => ({
  query: (...a: unknown[]) => mockQuery(...a),
}));

import { readFileSync } from 'fs';
import { join } from 'path';
import {
  OWNER_TALK_QUIET_MINUTES,
  quietAfter,
  waitForOwnerElsewhere,
} from '../ownerTalkingElsewhere';

const NOW = new Date('2026-12-02T08:02:31Z');
const minutesBefore = (m: number): Date => new Date(NOW.getTime() - m * 60_000);

/**
 * Misho, 2 Dec: a member asked one goal a question and, 36 seconds later,
 * another goal's scheduled check wrote under the answer; his next line went
 * to the wrong goal.
 */
describe('a goal’s own check waits while its owner talks in another conversation', () => {
  beforeEach(() => mockQuery.mockReset());

  it('waits until the owner has been quiet elsewhere for a while', () => {
    const typed = new Date(NOW.getTime() - 36_000);
    expect(quietAfter(typed, NOW)).toEqual(
      new Date(typed.getTime() + OWNER_TALK_QUIET_MINUTES * 60_000),
    );
  });

  it('runs now when the owner is quiet, or never typed elsewhere', () => {
    expect(quietAfter(minutesBefore(OWNER_TALK_QUIET_MINUTES + 1), NOW)).toBeNull();
    expect(quietAfter(null, NOW)).toBeNull();
  });

  it('reads only lines the owner typed in other threads, and runs when that cannot be read', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ last_typed: minutesBefore(1) }] });
    expect(await waitForOwnerElsewhere(5, NOW)).not.toBeNull();
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('c.thread_id IS DISTINCT FROM t.thread_id');
    expect(sql).toContain('length(c.content) > 0');
    expect(params).toEqual([5, 'message', OWNER_TALK_QUIET_MINUTES]);

    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockQuery.mockRejectedValueOnce(new Error('timeout'));
    expect(await waitForOwnerElsewhere(5, NOW)).toBeNull();
  });

  it('the scheduled wake asks before it runs, and moves the wake instead of running', () => {
    const engine = readFileSync(join(__dirname, '..', 'taskEngine.service.ts'), 'utf8');
    expect(engine).toMatch(
      /const quietAt = await waitForOwnerElsewhere\(task\.id\);\s*if \(quietAt !== null\) \{\s*await setIdleWake\(task\.id, quietAt\);/u,
    );
    expect(engine.indexOf('waitForOwnerElsewhere(task.id)')).toBeLessThan(
      engine.indexOf('await scheduledWake(task.id)'),
    );
  });
});

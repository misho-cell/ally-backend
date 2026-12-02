import { query } from '../db/postgres/client';

/**
 * Misho, 2 Dec, with a member's WhatsApp screenshot: „it changes the subject
 * for no reason; the same happened to me yesterday". The member asked one goal
 * a question; 36 seconds later another goal's scheduled check ran, and its
 * message landed right under the answer. His next line was then read as an
 * answer to that other goal.
 *
 * A goal's own check now waits while its owner is talking in another
 * conversation: it runs once they have been quiet there for a few minutes.
 */
export const OWNER_TALK_QUIET_MINUTES = 10;
const QUERY_TIMEOUT_MS = 3_000;
const MS_PER_MINUTE = 60_000;
/** A line the owner typed, not a server event or note written in their name. */
const TYPED_KIND = 'message';

/** Pure: when the goal may run, given when the owner last typed elsewhere; null when it may run now. */
export function quietAfter(lastTyped: Date | null, now: Date): Date | null {
  if (lastTyped === null) return null;
  const quietAt = new Date(lastTyped.getTime() + OWNER_TALK_QUIET_MINUTES * MS_PER_MINUTE);
  return quietAt > now ? quietAt : null;
}

/**
 * When a goal's own check may run without breaking into a conversation its
 * owner is having in another thread; null when it may run now, or when it
 * cannot be read (a check that waits forever is worse than one that interrupts).
 */
export async function waitForOwnerElsewhere(
  taskId: number,
  now: Date = new Date(),
): Promise<Date | null> {
  try {
    const result = await query<{ last_typed: Date | null }>(
      `SELECT MAX(c.created_at) AS last_typed
         FROM tasks t
         JOIN conversations c ON c.user_id = t.user_id::int
        WHERE t.id = $1
          AND c.role = 'user' AND c.kind = $2 AND length(c.content) > 0
          AND c.thread_id IS DISTINCT FROM t.thread_id
          AND c.created_at > NOW() - make_interval(mins => $3)`,
      [taskId, TYPED_KIND, OWNER_TALK_QUIET_MINUTES],
      QUERY_TIMEOUT_MS,
    );
    const last = result.rows[0]?.last_typed ?? null;
    return quietAfter(last === null ? null : new Date(last), now);
  } catch (err: unknown) {
    // eslint-disable-next-line no-console
    console.warn(
      `[task-engine] task ${taskId}: owner's other talk not read:`,
      (err as Error).message,
    );
    return null;
  }
}

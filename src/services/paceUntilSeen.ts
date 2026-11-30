import { query } from '../db/postgres/client';
import { HELD_QUESTION_SEPARATOR, MAX_QUESTION_CHARS } from './heldQuestionJoin';

/**
 * #7659 (founder's case register, L95/L96/L103/L104/L106, 22–25 Oct): several
 * small asks reached one person one after another, and new ones went to people
 * who had not opened the last. A person hears from the same asker again only
 * after seeing what they were sent; the next question waits for the message
 * after that.
 *
 * ON by Misho's yes of 26 Oct (the note is model-facing text, D44); it
 * replaces row 205's „a later nudge stays legal" for unseen asks.
 */
/**
 * OFF by Misho, 30 Nov („მეორე კითხვა მაშინვე წავიდეს"): Lika's second question
 * to Salome waited for the first to be seen and read as „Netai blocked it".
 * The next question goes at once; questions already held still go when the
 * earlier one is seen (sendHeldAsks), so nothing kept is lost.
 */
export const PACE_UNTIL_SEEN_ON = false;

const UNSEEN_LOOKUP_TIMEOUT_MS = 4_000;
/** An unseen ask older than this no longer holds the next one; askExpiry closes such asks anyway. */
const UNSEEN_HOLD_DAYS = 14;

/** Has this asker an ask to this person that they have not opened yet? */
/**
 * #8949 (battery 5 Nov, case 5 run 3): a new ask was held because of an older,
 * unrelated one on another goal. Pacing is for one conversation: only an
 * unseen ask of this same goal holds the next.
 */
export async function previousAskUnseen(
  fromUserId: string,
  toUserId: number,
  taskId: number,
): Promise<boolean> {
  const result = await query<{ found: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM task_asks
        WHERE from_user_id = $1::int AND to_user_id = $2::int AND task_id = $4::int
          AND status = 'sent' AND seen_at IS NULL
          AND created_at > NOW() - ($3 || ' days')::INTERVAL
     ) AS found`,
    [fromUserId, toUserId, UNSEEN_HOLD_DAYS, taskId],
    UNSEEN_LOOKUP_TIMEOUT_MS,
  );
  return result.rows[0]?.found === true;
}

/**
 * What the asking run is told (Misho's yes, 26 Oct). #7659 (tester 77420): the
 * question is kept and goes by itself once they have read the earlier one.
 */
export function previousAskUnseenNote(toName: string): string {
  return (
    `${toName}-ს წინა შეტყობინება ჯერ არ უნახავს — ახალს ახლა არ ვუგზავნით. ეს კითხვა შენახულია ` +
    'და თავისით გაიგზავნება, როგორც კი წინას ნახავს; მფლობელს ასე უთხარი. ამასობაში სხვა ' +
    'ადამიანებით, მეორე წრით და ვებით გააგრძელე.'
  );
}

const HOLD_QUERY_TIMEOUT_MS = 4_000;
const RELEASED_PER_READ = 5;

/**
 * Keeps a held question for this pair. Giorgi's review, case 3: a later
 * question to the same person on the same goal joins the one already waiting,
 * so they get one message instead of several (heldQuestionJoin).
 */
export async function keepHeldAsk(
  taskId: number,
  fromUserId: string,
  toUserId: number,
  contactPhone: string,
  question: string,
): Promise<void> {
  if (await joinWaitingQuestion(taskId, toUserId, question)) return;
  await query(
    `INSERT INTO pace_held_asks (task_id, from_user_id, to_user_id, contact_phone, question)
     SELECT $1, $2::int, $3, $4, $5
      WHERE NOT EXISTS (SELECT 1 FROM pace_held_asks
                         WHERE task_id = $1 AND to_user_id = $3 AND released_at IS NULL
                           AND strpos(question, $5::text) > 0)`,
    [taskId, fromUserId, toUserId, contactPhone, question],
    HOLD_QUERY_TIMEOUT_MS,
  );
}

/** Adds the question to the newest one waiting for this pair; false when it cannot join. */
async function joinWaitingQuestion(
  taskId: number,
  toUserId: number,
  question: string,
): Promise<boolean> {
  const result = await query(
    `UPDATE pace_held_asks SET question = question || $3::text || $4::text
      WHERE id = (SELECT id FROM pace_held_asks
                   WHERE task_id = $1 AND to_user_id = $2 AND released_at IS NULL
                   ORDER BY id DESC LIMIT 1)
        AND strpos(question, $4::text) = 0
        AND char_length(question) + char_length($3::text) + char_length($4::text) <= $5::int`,
    [taskId, toUserId, HELD_QUESTION_SEPARATOR, question, MAX_QUESTION_CHARS],
    HOLD_QUERY_TIMEOUT_MS,
  );
  return (result.rowCount ?? 0) > 0;
}

export interface HeldAsk {
  readonly id: number;
  readonly task_id: number;
  readonly from_user_id: number;
  readonly contact_phone: string;
  readonly question: string;
}

/** The held questions to this reader, claimed so no other read sends them too. */
export async function claimHeldAsks(readerUserId: string): Promise<HeldAsk[]> {
  const result = await query<HeldAsk>(
    `UPDATE pace_held_asks SET released_at = NOW()
      WHERE id IN (SELECT id FROM pace_held_asks
                    WHERE to_user_id = $1::int AND released_at IS NULL
                      AND created_at > NOW() - ($2 || ' days')::INTERVAL
                    ORDER BY id LIMIT $3)
      RETURNING id, task_id, from_user_id, contact_phone, question`,
    [readerUserId, UNSEEN_HOLD_DAYS, RELEASED_PER_READ],
    HOLD_QUERY_TIMEOUT_MS,
  );
  return result.rows;
}

export async function noteHeldAskOutcome(id: number, outcome: string): Promise<void> {
  await query(
    `UPDATE pace_held_asks SET outcome = $2 WHERE id = $1`,
    [id, outcome],
    HOLD_QUERY_TIMEOUT_MS,
  );
}

/** #8518: a held question kept this recently belongs to the run that just ended. */
const HELD_JUST_NOW_MINUTES = 10;

/**
 * #8518 (the tester's 80752 item 4, case 94): is a question from a goal on this
 * conversation waiting, kept in the last minutes, for somebody to open the
 * previous message? Fails towards false, which keeps the old line.
 */
export async function questionHeldOnThread(threadId: number): Promise<boolean> {
  try {
    const result = await query<{ held: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pace_held_asks h JOIN tasks k ON k.id = h.task_id
          WHERE k.thread_id = $1 AND h.released_at IS NULL
            AND h.created_at > NOW() - ($2 || ' minutes')::INTERVAL
       ) AS held`,
      [threadId, HELD_JUST_NOW_MINUTES],
      HOLD_QUERY_TIMEOUT_MS,
    );
    return result.rows[0]?.held === true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[pace] thread ${threadId}: held question not read:`, (err as Error).message);
    return false;
  }
}

import { query } from '../db/postgres/client';

const QUERY_TIMEOUT_MS = 8_000;
// Release a small burst immediately, then one per day. The Nth queued-but-unseen
// update for a user is delayed by max(0, N - DRIP_BURST) days.
const DRIP_BURST = 3;
const MAX_RELEASED_PER_READ = 10;

// The typed items of T9's ONE surface (ticket 7 task 13): every conversation
// trigger flows through this list, never through a private side channel.
// 'found_result'-style kinds from queue_result remain free-form; these five
// are the engine triggers, each queued with a payload carrying who / why /
// technique_tag / the thread or search it belongs to.
export type EngineTriggerKind =
  | 'search_followup'
  | 'thanks_loop'
  | 'chorus_ask'
  | 'debrief'
  | 'curiosity';

export interface PendingUpdate {
  id: number;
  task_id: number | null;
  kind: string;
  payload: Record<string, unknown>;
}

/**
 * Queue a found result for a goal. The release time is staggered by how many
 * updates are already held for the user, so the first few surface now and the
 * rest trickle out one per day — extras are held, never dropped or invented.
 */
export async function queueResult(
  userId: string,
  taskId: number | null,
  kind: string,
  payload: Record<string, unknown>,
): Promise<{ id: number }> {
  const result = await query<{ id: number }>(
    `INSERT INTO pending_updates (user_id, task_id, kind, payload, release_at)
     VALUES ($1, $2, $3, $4::jsonb,
             NOW() + GREATEST(
               0,
               (SELECT COUNT(*) FROM pending_updates WHERE user_id = $1 AND status = 'held')
               - ($5 - 1)
             ) * INTERVAL '1 day')
     RETURNING id`,
    [userId, taskId, kind, JSON.stringify(payload), DRIP_BURST],
    QUERY_TIMEOUT_MS,
  );
  return { id: result.rows[0].id };
}

/**
 * Queue an update for a FIXED future date — a scheduled check-in, not a
 * "found result" waiting to trickle out. Deliberately separate from
 * queueResult: that one's release_at is staggered by how many updates are
 * already held, which is wrong here — a search outcome follow-up means
 * "ask in exactly N days", not "whenever the drip queue gets to it".
 */
/**
 * Kinds that describe a STATE rather than an event, and so must not be spent
 * by being read once (ticket 9 task 20 a).
 */
const STICKY_KINDS = ['goal_question'];

/**
 * ROW 230 (D462) — SHOWN WITHOUT BEING SPENT, AND THE RECORD HAS TO AGREE WITH
 * THE SCREEN.
 *
 * The founder decided on 23 September that the weekly summary is a CARD OF ITS
 * OWN at the top of the updates screen, staying there until the person opens
 * it, and — his second answer, on my own question — „the card must NOT be
 * spent by merely opening the screen."
 *
 * The frontend built the card and then told me, unprompted, that they could
 * only keep half of that: their side finds the summary in `due` OR `seen`, so
 * the card stays visually, but `GET /updates` had already written „seen" into
 * the row. Their words: „ჩანაწერი ტყუის" — the record lies. If anybody ever
 * measures how many people read the weekly summary, the number is wrong, and
 * it is wrong in the exact way this project has spent a week hunting: a record
 * that claims more than happened.
 *
 * So this kind is released and LEFT HELD. It is spent by `markUpdateSeen`,
 * which the card's own button calls — „seen" then means „tapped", which is the
 * only thing it was ever supposed to mean.
 *
 * NOT THE SAME AS STICKY. A sticky item goes back to held WITH A COOLDOWN
 * because it is a question waiting for an answer and must return on its own. A
 * summary is not waiting for anything: it stays until it is read, and there is
 * exactly one a week, so no cooldown and no cap.
 */
const UNSPENT_KINDS = ['weekly_summary'];

/**
 * How long a sticky item waits before it may surface again. A day: long
 * enough that it is not nagging inside one conversation, short enough that a
 * goal cannot sit blocked for a week on nobody's screen.
 */
const STICKY_COOLDOWN_HOURS = 24;

/**
 * Ticket 20 row 124. How many BLOCKING GOAL QUESTIONS one read may release.
 *
 * Thread 15676, 16 September: the owner asked one line — „ვინ არის ახლა
 * თბილისის მერი?" — and between 11:59:11 and 11:59:15 received the answer plus
 * seven cards, one per waiting goal: plumber, the FreeUni dean, air
 * conditioner, Batumi electrician, boat engine, Wissol, Batumi photographer.
 *
 * The overall cap of ten was doing its job and was simply far too loose for
 * this class. Read live while fixing it: of the updates due right now, the
 * worst account carries FOUR news items and TWELVE blocking questions. The
 * pile-up is entirely in the sticky class, because news is staggered at queue
 * time by DRIP_BURST and a sticky question is not — it is re-armed on a flat
 * 24-hour cooldown, so every question a goal has ever asked comes due together
 * and stays that way.
 *
 * A question is a request for the owner to do work. Seven of them at once is
 * not seven requests, it is none. One is a request.
 *
 * The skipped ones are NOT spent: they stay `held` with their release_at in
 * the past, so the next read takes the next one. The released one goes to the
 * back of the queue for a day. That is what makes a cap here safe and a cap at
 * delivery time a silent swallow — by the time the rows reach the chat they
 * have already been marked.
 */
const MAX_BLOCKING_QUESTIONS_PER_READ = 1;

/**
 * ⚠️ THE ONE KIND THAT EXISTS BECAUSE A GOAL CLOSED — row 272, and it could
 * never have been shown to anybody.
 *
 * Every other rule in this file rests on a true sentence: an update belongs to
 * a goal, and a closed goal's updates are stale. So both the release query and
 * the held count carry `t.status <> 'closed'`, and they are right about news,
 * questions, debriefs and introductions.
 *
 * `goal_feedback` is queued BY the close. „What came of it? Would you use it
 * again?" are questions you can only ask about something finished. So it was
 * written into a queue that then refused to let it out, for the exact reason
 * it had been written.
 *
 * WHAT THE TESTER SAW, and what I would have concluded without reading: goal
 * 10594 closed 21:25:08, feedback card queued 21:25:09, nothing on screen. It
 * reads like „the hook never fired" — I built that hook today and it was the
 * first thing I suspected. The hook fired. BOTH CARDS ARE THERE, held, due
 * since the second they were made, and they would have sat there for ever.
 * The measurement was right and the question was different, again.
 *
 * Also why `/admin/goal-feedback` reading 0 proved nothing either way: that is
 * the ANSWERS table, and nobody can answer a question they were never asked.
 */
const KINDS_THAT_OUTLIVE_THEIR_GOAL = ['goal_feedback'];

/**
 * The goals' own titles for a screen's worth of cards, in ONE query.
 *
 * ROW 73: a card headed „debrief · მიზანი #3995" tells a person nothing, and
 * the goal's own words are the only thing that does. Read here rather than
 * stored on the card, because six hundred cards are already queued and a field
 * written at queue time would leave every one of them blank.
 *
 * ⚠️ ONE QUERY FOR THE WHOLE SCREEN, not one per card. The updates screen can
 * hold ten due and ten seen, and twenty round trips to name twenty goals is
 * how a screen that used to be fast stops being fast — quietly, and only for
 * the people with the most going on.
 */
export async function goalTitlesFor(
  taskIds: readonly (number | null)[],
): Promise<Map<number, string>> {
  const wanted = [...new Set(taskIds.filter((id): id is number => typeof id === 'number'))];
  if (wanted.length === 0) return new Map();
  const rows = await query<{ id: number; title: string | null }>(
    `SELECT id, title FROM tasks WHERE id = ANY($1::int[])`,
    [wanted],
    QUERY_TIMEOUT_MS,
  );
  const titles = new Map<number, string>();
  for (const row of rows.rows) {
    const title = (row.title ?? '').trim();
    if (title !== '') titles.set(row.id, title);
  }
  return titles;
}

/** #6769: which case an update belongs to — the conversation to open and its short title. */
export interface CaseRef {
  readonly threadId: number;
  readonly caseTitle: string | null;
}

/**
 * #6769 (Giorgi, G-148): on /updates he could not tell which case an item
 * belonged to. Each goal's conversation and its short title (the list's own
 * „short_title", else the goal's title), read once for the whole screen.
 */
export async function caseRefsFor(
  taskIds: readonly (number | null)[],
): Promise<Map<number, CaseRef>> {
  const wanted = [...new Set(taskIds.filter((id): id is number => typeof id === 'number'))];
  if (wanted.length === 0) return new Map();
  const rows = await query<{ id: number; thread_id: number; case_title: string | null }>(
    `SELECT g.id, g.thread_id, NULLIF(TRIM(COALESCE(t.short_title, g.title)), '') AS case_title
       FROM tasks g JOIN threads t ON t.id = g.thread_id
      WHERE g.id = ANY($1::int[])`,
    [wanted],
    QUERY_TIMEOUT_MS,
  );
  return new Map(rows.rows.map((r) => [r.id, { threadId: r.thread_id, caseTitle: r.case_title }]));
}

/**
 * #6369 (Giorgi, reopened 20 Oct; tester 18:54Z): /updates was not newest
 * first and showed no dates — the screen sorts and dates its cards by
 * `created_at`, and no card carried one. When each update was made, read once
 * for the whole screen, the owner's own rows only. Read beside the card rows
 * rather than added to them: the same rows feed the assistant's tools.
 */
export async function updateDatesFor(
  userId: string,
  updateIds: readonly number[],
): Promise<Map<number, string>> {
  const wanted = [...new Set(updateIds)];
  if (wanted.length === 0) return new Map();
  const rows = await query<{ id: number; created_at: Date }>(
    `SELECT id, created_at FROM pending_updates
      WHERE id = ANY($1::int[]) AND user_id = $2
      LIMIT $3`,
    [wanted, userId, wanted.length],
    QUERY_TIMEOUT_MS,
  );
  return new Map(rows.rows.map((r) => [r.id, new Date(r.created_at).toISOString()]));
}

/** The most debrief cards one screen reads answers for. */
const MAX_ANSWER_LOOKUPS = 200;

/**
 * Row 230 (Ninia's phone, 1 October): a debrief card still said „… ჯერ არ გიპასუხა" after the
 * answer had arrived, and the answers themselves were nowhere on the screen.
 * So the screen reads the answers for the asks the cards name, by ask id. Only answered ones.
 */
export async function answersForAsks(askIds: readonly number[]): Promise<Map<number, string>> {
  const wanted = [...new Set(askIds)].slice(0, MAX_ANSWER_LOOKUPS);
  if (wanted.length === 0) return new Map();
  const rows = await query<{ id: number; answer: string | null }>(
    `SELECT id, answer FROM task_asks
      WHERE id = ANY($1::int[]) AND status = 'answered' AND answer IS NOT NULL
      LIMIT ${MAX_ANSWER_LOOKUPS}`,
    [wanted],
    QUERY_TIMEOUT_MS,
  );
  return new Map(rows.rows.map((row) => [row.id, String(row.answer)]));
}

export async function queueFollowUp(
  userId: string,
  taskId: number | null,
  kind: string,
  payload: Record<string, unknown>,
  delayDays: number,
): Promise<{ id: number }> {
  const result = await query<{ id: number }>(
    `INSERT INTO pending_updates (user_id, task_id, kind, payload, release_at)
     VALUES ($1, $2, $3, $4::jsonb, NOW() + ($5 || ' days')::INTERVAL)
     RETURNING id`,
    [userId, taskId, kind, JSON.stringify(payload), delayDays],
    QUERY_TIMEOUT_MS,
  );
  return { id: result.rows[0].id };
}

/**
 * The updates due now (release_at reached), flipped to 'seen' so each is
 * reported once. Held-but-not-yet-due updates stay for a later day.
 */
/**
 * Misho, 2 Dec: „while I talk about one subject it brings up earlier ones; it
 * should ask those at another time". A three-day „no answer from Iro" item of
 * another goal landed right under his House of Justice answer. A conversation
 * with a goal releases only that goal's items; other goals' stay held for
 * their own conversation. A conversation with no goal reads the whole account,
 * as before: that is where „what is new?" is asked.
 */
export interface UpdateScope {
  /** The conversation's goal. */
  readonly taskId: number;
  /** Only items made at or after this moment (Misho, 2 Dec: the new ones only). */
  readonly createdFrom?: Date;
}

/** Every due item, as before: the updates screen and the connector read the whole account. */
export const WHOLE_ACCOUNT: UpdateScope | null = null;

export async function getPendingUpdates(
  userId: string,
  scope: UpdateScope | null = WHOLE_ACCOUNT,
): Promise<PendingUpdate[]> {
  const result = await query<PendingUpdate>(
    // Most updates are news: shown once, then done. A GOAL'S BLOCKING QUESTION
    // is not news — it is a state the goal sits in until somebody answers, and
    // it was being consumed like news (ticket 9 task 20 a).
    //
    // Read live on 4 September: eleven open goals carried an unanswered
    // question and nearly every one of their updates was already `seen` —
    // goal 1156 blocked since 31 August, its single update marked seen in the
    // same minute it was created. Whichever conversation happened next ate the
    // question, and the goal then waited forever for an answer nobody was ever
    // shown. That is the tester's sentence, exactly.
    //
    // So a sticky kind goes back to 'held' with a cooldown instead of being
    // spent. It stops coming back the moment the question is answered or
    // retracted — both paths delete the held row — or the goal closes.
    // Ticket 20 row 124: the oldest few, with the blocking questions among them
    // capped separately and much harder. `due` ranks each class on its own so
    // one loud class cannot crowd the other out in either direction.
    `WITH due AS (
       SELECT p.id, p.release_at,
              (p.kind = ANY($3::text[])) AS sticky,
              ROW_NUMBER() OVER (
                PARTITION BY (p.kind = ANY($3::text[]))
                ORDER BY p.release_at ASC, p.id ASC
              ) AS rank_in_class
       FROM pending_updates p
       LEFT JOIN tasks t ON t.id = p.task_id AND t.user_id = $1
       WHERE p.user_id = $1 AND p.status = 'held' AND p.release_at <= NOW()
         -- $8/$9 (Misho, 2 Dec): a goal's conversation takes only that goal's items.
         AND ($8::boolean IS NOT TRUE OR p.task_id = $9::int)
         AND ($10::timestamptz IS NULL OR p.created_at >= $10::timestamptz)
         -- $7: the kinds a closed goal is the REASON for, not a reason to
         -- drop. Without it goal_feedback is queued by the close and then
         -- refused by the close. (No backtick in here -- see the note below.)
         AND (p.task_id IS NULL OR t.status <> 'closed' OR p.kind = ANY($7::text[]))
         -- A sticky item survives only while its goal is still waiting.
         AND (p.kind <> ALL($3::text[]) OR t.pending_question_at IS NOT NULL)
         -- ⚠️ AN ANSWERED REQUEST KEEPS NO CARD (tester, seat Test 4,
         -- 25 September). Two intro cards from 23 September were still
         -- offering Connect / Decline / Remind me later on requests that had
         -- been answered; „Remind me later" came back 409 „you already
         -- answered this one". The founder's rule is that after an answer,
         -- zero buttons remain.
         --
         -- resolveIntroductionRequest now retires the row when it answers.
         -- THIS IS THE HALF THAT REACHES THE ROWS ALREADY STRANDED, which
         -- nothing written at answer time can ever go back and collect — and
         -- it is also the guard for the next surface that answers a request
         -- without knowing this row exists.
         --
         -- Compared as TEXT, not cast to int: the payload is ours today and a
         -- cast is a query that throws on the day it stops being. And no
         -- backtick in here either: this SQL lives in a template literal, and
         -- the first version of this comment ended the string with one.
         AND (p.kind <> 'intro_request' OR EXISTS (
               SELECT 1 FROM introduction_requests ir
                WHERE ir.id::text = p.payload->>'request_id'
                  AND ir.status = 'pending'))
     ), chosen AS (
       SELECT id FROM due
       WHERE NOT sticky OR rank_in_class <= $5
       ORDER BY release_at ASC, id ASC
       LIMIT $2
     )
     UPDATE pending_updates pu
     -- Row 230: an UNSPENT kind is shown and left exactly as it was — no
     -- 'seen', and no cooldown either, because it is not waiting for an answer
     -- and there is one a week. It is spent by markUpdateSeen, when the person
     -- actually taps the card.
     SET status = CASE
                    WHEN pu.kind = ANY($6::text[]) THEN pu.status
                    WHEN pu.kind = ANY($3::text[]) THEN 'held'
                    ELSE 'seen' END,
         release_at = CASE
                        WHEN pu.kind = ANY($6::text[]) THEN pu.release_at
                        WHEN pu.kind = ANY($3::text[])
                          THEN NOW() + ($4 || ' hours')::INTERVAL
                        ELSE pu.release_at END
     WHERE pu.id IN (SELECT id FROM chosen)
     RETURNING pu.id, pu.task_id, pu.kind, pu.payload`,
    [
      userId,
      MAX_RELEASED_PER_READ,
      STICKY_KINDS,
      STICKY_COOLDOWN_HOURS,
      MAX_BLOCKING_QUESTIONS_PER_READ,
      UNSPENT_KINDS,
      KINDS_THAT_OUTLIVE_THEIR_GOAL,
      scope !== null,
      scope?.taskId ?? null,
      scope?.createdFrom ?? null,
    ],
    QUERY_TIMEOUT_MS,
  );
  return result.rows;
}

const SEEN_LIST_LIMIT = 50;
/**
 * #6369 (Giorgi, reopened 20 Oct): „not ALL updates are on the page" — the
 * busiest accounts hold up to 150 shown updates and the screen got the newest
 * fifty. The updates screen asks for this many; the assistant's tools keep 50.
 */
export const SEEN_SCREEN_LIMIT = 200;

/**
 * Updates ALREADY shown once (status 'seen'), newest first — a read that
 * changes nothing. Ticket 12 Task 32: the connector showed 1 item on an
 * account holding 24 rows; the 23 others had been surfaced in earlier
 * conversations. This is how the connector lists them again when asked,
 * without turning news back into news. Ticket 13 Task 32: a shown row on a
 * goal that has since closed is still a row the account holds — the founder's
 * data page counts it — so nothing is filtered here; the two counts must agree.
 */
export async function listSeenUpdates(
  userId: string,
  limit = SEEN_LIST_LIMIT,
): Promise<PendingUpdate[]> {
  const result = await query<PendingUpdate>(
    `SELECT p.id, p.task_id, p.kind, p.payload
     FROM pending_updates p
     WHERE p.user_id = $1 AND p.status = 'seen'
     ORDER BY p.release_at DESC
     LIMIT $2`,
    [userId, Math.max(1, Math.min(limit, SEEN_SCREEN_LIMIT))],
    QUERY_TIMEOUT_MS,
  );
  return result.rows;
}

/**
 * #5121: the home card shows this many of the newest updates. #7063 (Giorgi,
 * 21 Oct): the card shows five rows and „მეტი" opens the rest, so it needs
 * more than five to fold.
 */
export const LATEST_UPDATES_LIMIT = 10;

/**
 * #7063 failed on Giorgi's retest, 27 Oct (G-186): the card showed ten rows.
 * His four rules together: #5121 the last three updates only; #5215 a case's
 * updates grouped under its short title; #5382 „მეტი" opens the same updates
 * uncut; #7063 four or five lines by default. The server sends the three; the
 * grouping, the default height and „მეტი" are the app's.
 */
export const HOME_CARD_ROWS = 3;

/** An update as the home card draws it: its case's thread, and when it came out. */
export interface LatestUpdate extends PendingUpdate {
  thread_id: number | null;
  /** #5215: the case's short title (two or three words), null until it is written. */
  case_title: string | null;
  released_at: Date;
}

/**
 * #5121 (Giorgi, 15 Oct): the home card „ბოლო სიახლეები" shows the newest
 * updates, not the weekly paragraph. Every update already out — read or not —
 * newest first, without the weekly summary itself. Read-only: unlike GET
 * /updates nothing is released or marked seen, so opening the home screen
 * spends no card.
 */
export async function latestUpdates(
  userId: string,
  limit = LATEST_UPDATES_LIMIT,
): Promise<LatestUpdate[]> {
  const result = await query<LatestUpdate>(
    `SELECT p.id, p.task_id, p.kind, p.payload, t.thread_id,
            th.short_title AS case_title, p.release_at AS released_at
       FROM pending_updates p
       LEFT JOIN tasks t ON t.id = p.task_id AND t.user_id = $1
       LEFT JOIN threads th ON th.id = t.thread_id
      WHERE p.user_id = $1
        AND p.release_at <= NOW()
        AND p.status IN ('held', 'seen')
        AND p.kind <> ALL($2::text[])
      ORDER BY p.release_at DESC, p.id DESC
      LIMIT $3`,
    [userId, UNSPENT_KINDS, Math.max(1, Math.min(limit, LATEST_UPDATES_LIMIT))],
    QUERY_TIMEOUT_MS,
  );
  return result.rows;
}

/** How many past weekly summaries can be opened again (about two months). */
export const PAST_SUMMARIES_LIMIT = 8;

/**
 * 4296 (plate NEW-5): last week's summary could not be opened again — the
 * `seen` list is the newest fifty updates of any kind, and a week of search
 * results pushes the summary off its end. The person's own summaries, newest
 * first, whether read or not. Read-only: nothing is released or marked.
 */
export async function pastWeeklySummaries(userId: string): Promise<PendingUpdate[]> {
  const result = await query<PendingUpdate>(
    `SELECT p.id, p.task_id, p.kind, p.payload
       FROM pending_updates p
      WHERE p.user_id = $1 AND p.kind = $2 AND p.release_at <= NOW()
      ORDER BY p.release_at DESC, p.id DESC
      LIMIT $3`,
    [userId, UNSPENT_KINDS[0], PAST_SUMMARIES_LIMIT],
    QUERY_TIMEOUT_MS,
  );
  return result.rows;
}

/**
 * How many updates are still held for the user (due later) — the "more coming"
 * hint. Excludes updates for a closed goal (they never release), and must be
 * read AFTER getPendingUpdates in the same turn so the just-released ones are
 * already 'seen' and not counted.
 */
/**
 * ⚠️ „N MORE UPDATES ARE WAITING" WITHOUT SAYING WHAT THEY ARE — row 250, and
 * the tester raised it THREE times on 25 September before I took it.
 *
 * The founder's rule: it should say what they are, or not appear. A bare
 * number is a demand on somebody's attention with nothing to weigh it
 * against — „9 more updates" could be nine search results or nine people
 * waiting on an answer, and those deserve very different amounts of worry.
 *
 * So the same rows, grouped. The two queries share their WHERE clause
 * literally, through the constant below, because a count that disagrees with
 * its own breakdown is the „due/held" fault this file already carries a scar
 * from — two numbers about one thing, and the reader believes the wrong one.
 */
const HELD_AND_STILL_REAL = `
     FROM pending_updates p
     LEFT JOIN tasks t ON t.id = p.task_id AND t.user_id = $1
     WHERE p.user_id = $1 AND p.status = 'held'
       -- The same exception as the release query, from the same constant: a
       -- card that CAN be shown must be counted, or the two disagree about
       -- what is waiting.
       AND (p.task_id IS NULL OR t.status <> 'closed' OR p.kind = ANY($2::text[]))
       -- An answered introduction is not something still waiting on you, and
       -- this count is the „N more updates are waiting" line a real person
       -- read on her phone and could not make sense of. Same guard as the
       -- release query above.
       AND (p.kind <> 'intro_request' OR EXISTS (
             SELECT 1 FROM introduction_requests ir
              WHERE ir.id::text = p.payload->>'request_id'
                AND ir.status = 'pending'))`;

/**
 * ⚠️ AND THE LINE MUST NOT REPEAT WHAT WAS JUST SAID — the founder, 25
 * September, ~00:30 Tbilisi, answering our 639: „SKIP, DON'T REPEAT. The 'also
 * waiting' line counts only what was NOT already listed above it." His own
 * example: after the six own-goal questions are listed, the line reads „Also
 * waiting: 2 'how did it go' questions and 1 search result." If nothing is
 * left, no line at all.
 *
 * WHICH IS WHY THIS RETURNS ROWS AND NOT A TALLY. A tally can be subtracted
 * from too, and it was the obvious thing to write — six listed, six held, take
 * six away. That arithmetic is right only if the six the inbox named and the
 * six held here are the SAME six, and nothing in two numbers says whether they
 * are. An id says it. The cost is a row per update instead of a row per kind,
 * for a person who has at most a handful of either.
 */
export interface HeldUpdate {
  readonly kind: string;
  readonly task_id: number | null;
  /** The introduction it is about, when it is about one. Text, exactly as stored. */
  readonly request_id: string | null;
}

/**
 * The ceiling, and one row past it on purpose: a read that comes back with
 * MORE than this has not seen everything, and the caller must then say „N are
 * waiting" rather than name a list it knows to be short. „I could not look at
 * all of it" is not „I looked and this is all of it".
 */
export const HELD_ROWS_READ_LIMIT = 200;

/** What is waiting, row by row — so the card can name them instead of counting them. */
/**
 * The tester's 1131 (row 9, 36305): „კიდევ გელოდება: 2 შეკითხვა, როგორ ჩაიარა"
 * on an account whose two debriefs are scheduled for three days later. A row
 * that has not come round yet is held back, not waiting — the updates screen
 * still counts it as held — so the „also waiting" line leaves it out. A goal
 * question is sticky: shown and still unanswered, it waits through its cooldown.
 */
export async function heldUpdatesWaiting(userId: string): Promise<HeldUpdate[]> {
  const result = await query<{ kind: string; task_id: number | null; request_id: string | null }>(
    `SELECT p.kind, p.task_id, p.payload->>'request_id' AS request_id
     ${HELD_AND_STILL_REAL}
       AND (p.release_at <= NOW() OR p.kind = ANY($3::text[]))
       -- #8748: the release query's own guard — a goal question waits only while its goal does.
       AND (p.kind <> ALL($3::text[]) OR t.pending_question_at IS NOT NULL)
     ORDER BY p.id
     LIMIT ${HELD_ROWS_READ_LIMIT + 1}`,
    [userId, KINDS_THAT_OUTLIVE_THEIR_GOAL, STICKY_KINDS],
    QUERY_TIMEOUT_MS,
  );
  return result.rows.map((row) => ({
    kind: row.kind,
    task_id: row.task_id,
    request_id: row.request_id,
  }));
}

/**
 * ONE spelling for „this held row is the thing that was already named above".
 *
 * Both sides of the comparison import it. The second time an identifier is
 * invented in two places is a choice and not an accident, and this file already
 * carries that scar a few lines below — `upd_<id>` against a bare UUID, two
 * identifiers with one name, a 400 every time one was handed to the other.
 */
export function heldUpdateKey(kind: string, id: number | string | null): string | null {
  if (id === null) return null;
  const text = String(id).trim();
  return text === '' ? null : `${kind}:${text}`;
}

export const INTRO_REQUEST_KIND = 'intro_request';

/** Which id on a held row is the one a reader would have named it by. */
function identityOf(row: HeldUpdate): string | null {
  return heldUpdateKey(row.kind, row.kind === INTRO_REQUEST_KIND ? row.request_id : row.task_id);
}

/** Nothing has been named yet — the whole of what is held, as it stands. */
export const NOTHING_NAMED: ReadonlySet<string> = new Set<string>();

/**
 * The breakdown, minus whatever this same reply has already listed by name.
 *
 * A row with no id of its own is never excluded: it cannot be the thing that
 * was named above, because nothing above could have named it.
 */
export function breakdownExcluding(
  held: readonly HeldUpdate[],
  alreadyListed: ReadonlySet<string>,
): { readonly count: number; readonly by_kind: Record<string, number> } {
  const by_kind: Record<string, number> = {};
  let count = 0;
  for (const row of held) {
    const identity = identityOf(row);
    if (identity !== null && alreadyListed.has(identity)) continue;
    by_kind[row.kind] = (by_kind[row.kind] ?? 0) + 1;
    count += 1;
  }
  return { count, by_kind };
}

export async function countHeldUpdates(userId: string): Promise<number> {
  const result = await query<{ count: string }>(
    `SELECT COUNT(*) AS count ${HELD_AND_STILL_REAL}`,
    [userId, KINDS_THAT_OUTLIVE_THEIR_GOAL],
    QUERY_TIMEOUT_MS,
  );
  return Number(result.rows[0]?.count ?? 0);
}

/**
 * The frontend's 13 Oct ask (FIXED2 „later" list): every update that was put
 * off, with the moment it comes back. Reads only, like the count beside it —
 * opening the „later" list is not reading the due cards. The same WHERE as the
 * count, so the list and the number never disagree; only rows still ahead.
 */
export const HELD_LIST_MAX = 50;

export interface HeldUpdateRow extends PendingUpdate {
  readonly release_at: string;
}

export async function listHeldUpdates(userId: string): Promise<HeldUpdateRow[]> {
  const result = await query<HeldUpdateRow>(
    `SELECT p.id, p.task_id, p.kind, p.payload, p.release_at
       ${HELD_AND_STILL_REAL}
       AND p.release_at > NOW()
     ORDER BY p.release_at ASC, p.id ASC
     LIMIT $3`,
    [userId, KINDS_THAT_OUTLIVE_THEIR_GOAL, HELD_LIST_MAX],
    QUERY_TIMEOUT_MS,
  );
  return result.rows;
}

/**
 * „Bring back now": a put-off update becomes due at once. Only the caller's own
 * row, and only one still being held for later; false otherwise (the route's 404).
 */
export async function bringUpdateBackNow(userId: string, updateId: number): Promise<boolean> {
  const result = await query(
    `UPDATE pending_updates SET release_at = NOW()
     WHERE id = $1 AND user_id = $2 AND status = 'held' AND release_at > NOW()`,
    [updateId, userId],
    QUERY_TIMEOUT_MS,
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * The frontend's ask for #387 (3 October): a count beside the sidebar link, so
 * „kept for later" can be found the next day without opening the screen.
 * getPendingUpdates cannot be asked, because asking it releases and marks what
 * it counts. This reads only: `due` is what the screen would show now (the
 * release query's own conditions, the sticky question included), `held` is
 * what is waiting for a later day.
 */
export interface UpdateCounts {
  readonly due: number;
  readonly held: number;
}

export async function countUpdatesForBadge(userId: string): Promise<UpdateCounts> {
  const result = await query<{ due: string; held: string }>(
    `SELECT COUNT(*) FILTER (
              WHERE p.release_at <= NOW()
                AND (p.kind <> ALL($3::text[]) OR t.pending_question_at IS NOT NULL)
            ) AS due,
            COUNT(*) FILTER (WHERE p.release_at > NOW()) AS held
       ${HELD_AND_STILL_REAL}`,
    [userId, KINDS_THAT_OUTLIVE_THEIR_GOAL, STICKY_KINDS],
    QUERY_TIMEOUT_MS,
  );
  return {
    due: Number(result.rows[0]?.due ?? 0),
    held: Number(result.rows[0]?.held ?? 0),
  };
}

/** The frontend's 06:30Z item 5: the home card says at most this many updates in a line each. */
export const STORY_LINES_MAX = 3;

/**
 * The first updates that are due, oldest first — READ ONLY. Nothing is marked
 * seen or released here: the same rows `countUpdatesForBadge` counts as due,
 * so the home card can say what they are without spending them.
 */
export async function peekDueUpdates(userId: string): Promise<PendingUpdate[]> {
  const result = await query<PendingUpdate>(
    `SELECT p.id, p.task_id, p.kind, p.payload
       ${HELD_AND_STILL_REAL}
       AND p.release_at <= NOW()
       AND (p.kind <> ALL($3::text[]) OR t.pending_question_at IS NOT NULL)
     ORDER BY p.release_at ASC, p.id ASC
     LIMIT $4`,
    [userId, KINDS_THAT_OUTLIVE_THEIR_GOAL, STICKY_KINDS, STORY_LINES_MAX],
    QUERY_TIMEOUT_MS,
  );
  return result.rows;
}

/**
 * The ONE identifier for a waiting update, shared by every surface that names
 * one — the connector and the REST route both import these rather than each
 * spelling `upd_` out for itself.
 *
 * This is not tidiness. `POST /requests/:ref/:action` takes a UUID while
 * `check_my_inbox` hands back `req_<id>`: two identifiers with one name, and
 * feeding one to the other is a 400. That has blocked the tester's seat since
 * the beginning and cost a route (`GET /requests`) to work around. The second
 * time a ref is invented in two places is a choice, not an accident.
 */
export const UPDATE_REF_PREFIX = 'upd_';

export function toUpdateRef(updateId: number): string {
  return UPDATE_REF_PREFIX + String(updateId);
}

/** The id, or null — never a guess, and never a NaN reaching a query. */
export function parseUpdateRef(ref: string): number | null {
  if (!ref.startsWith(UPDATE_REF_PREFIX)) return null;
  const id = Number(ref.slice(UPDATE_REF_PREFIX.length));
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** „Later" means a day unless the person named one. Clamped so nothing is lost for a year. */
export const MIN_SNOOZE_DAYS = 1;
export const MAX_SNOOZE_DAYS = 30;
export const DEFAULT_SNOOZE_DAYS = 1;

/**
 * Row 73 — „Later" should postpone an update, not spend it.
 *
 * WHY IT COULD NOT WORK BEFORE, and it is not the reason the row gives.
 *
 * The row reads as a missing button. It is not: `getPendingUpdates` flips a
 * non-sticky row to `'seen'` AT THE MOMENT IT IS SHOWN, because most updates
 * are news and news is reported once. So by the time a person has read the
 * line and tapped „Later", the row is already spent — there is nothing left
 * to postpone, and the offer does not come back.
 *
 * And nothing could have addressed it anyway: **the update's id reached
 * neither the client nor the model.** `get_pending_updates` returned
 * `task_ref`, `kind` and the payload, and no identifier of its own, so no
 * surface — a route, a tool, a button — could have named which update to hold.
 * The frontend confirmed the other half on 21 September: their „Later" on a
 * pending update sends no call at all, because there was none to send.
 *
 * So this takes a spent row back: `'seen'` to `'held'`, with `release_at`
 * pushed to when the person asked for it. `release_at` already exists and
 * already gates the read — no migration, and the rest of the mechanism is
 * untouched.
 *
 * SCOPED TO THE OWNER, like every id-taking path in this codebase: the
 * `user_id = $2` is not decoration. An update id alone is never trusted.
 *
 * Returns false when the row is not theirs or does not exist — the caller says
 * so rather than reporting a postponement that never happened.
 */
export async function snoozeUpdate(
  userId: string,
  updateId: number,
  days: number = DEFAULT_SNOOZE_DAYS,
): Promise<boolean> {
  const clamped = Math.min(MAX_SNOOZE_DAYS, Math.max(MIN_SNOOZE_DAYS, Math.trunc(days)));
  const result = await query(
    `UPDATE pending_updates
     SET status = 'held', release_at = NOW() + ($3 || ' days')::INTERVAL
     WHERE id = $1 AND user_id = $2`,
    [updateId, userId, clamped],
    QUERY_TIMEOUT_MS,
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * ROW 230 (D462) — THE TAP, which is what „seen" was always supposed to mean.
 *
 * An UNSPENT kind is released by `getPendingUpdates` and left held, so the
 * card survives a person opening the screen and walking past it. This is the
 * other half: the card's own button spends it, once, and only then.
 *
 * Scoped to the owner, so another account's row is a no-op and not a write.
 * Idempotent by nature — a second tap sets 'seen' on a row that already says
 * it, which is the right answer to a double tap on a phone.
 */
export async function markUpdateSeen(userId: string, updateId: number): Promise<boolean> {
  const result = await query(
    `UPDATE pending_updates SET status = 'seen' WHERE id = $1 AND user_id = $2`,
    [updateId, userId],
    QUERY_TIMEOUT_MS,
  );
  return (result.rowCount ?? 0) > 0;
}

/** One update card as the admin reads it: what it is, where it stands, what it carries. */
export interface AdminUpdateRow {
  readonly id: number;
  readonly task_id: number | null;
  readonly kind: string;
  readonly status: string;
  readonly release_at: string | null;
  readonly created_at: string;
  readonly payload: Record<string, unknown>;
}

/** The most an admin read returns; newest first. */
export const ADMIN_UPDATES_READ_LIMIT = 50;

/**
 * The tester's 10:24Z / 10:31Z asks (1692): a seat's update cards could only
 * be seen from the seat's own session. The admin side reads them here — kind,
 * status, release time and the card's payload (its text, buttons and the ask
 * it is about) — for one user, newest first. Read-only.
 */
export async function updatesForAdmin(userId: string): Promise<AdminUpdateRow[]> {
  const result = await query<AdminUpdateRow>(
    `SELECT id, task_id, kind, status, release_at, created_at, payload
       FROM pending_updates
      WHERE user_id = $1
      ORDER BY id DESC
      LIMIT $2`,
    [userId, ADMIN_UPDATES_READ_LIMIT],
    QUERY_TIMEOUT_MS,
  );
  return result.rows;
}

/**
 * Misho, 2 Dec: „only the new ones, when I am not using the chat; from now on,
 * remind me of what comes; not the old ones". Items made before this moment
 * stay for their goal's own conversation, as they always did.
 */
export const NEW_UPDATES_FROM = new Date('2026-12-02T10:00:00Z');
const GOALS_PER_QUIET_SWEEP = 20;

export interface GoalWithNewUpdates {
  readonly user_id: string;
  readonly task_id: number;
  readonly thread_id: number;
  readonly title: string | null;
}

/**
 * Open goals with a new item due, whose owner has typed nothing for the last
 * `quietMinutes`. Weekly summaries are never sent this way: they are shown and
 * left, so they would go out on every sweep.
 */
export async function goalsWithNewDueUpdates(
  createdFrom: Date,
  quietMinutes: number,
): Promise<GoalWithNewUpdates[]> {
  const result = await query<GoalWithNewUpdates>(
    `SELECT DISTINCT ON (p.task_id) p.user_id, p.task_id, t.thread_id, t.title
       FROM pending_updates p
       JOIN tasks t ON t.id = p.task_id AND t.status = 'open' AND t.thread_id IS NOT NULL
      WHERE p.status = 'held' AND p.release_at <= NOW()
        AND p.created_at >= $1
        AND p.kind <> ALL($2::text[])
        AND NOT EXISTS (
          SELECT 1 FROM conversations c
           WHERE c.user_id = p.user_id::int AND c.role = 'user' AND c.kind = 'message'
             AND length(c.content) > 0
             AND c.created_at > NOW() - make_interval(mins => $3))
      ORDER BY p.task_id
      LIMIT $4`,
    [createdFrom, UNSPENT_KINDS, quietMinutes, GOALS_PER_QUIET_SWEEP],
    QUERY_TIMEOUT_MS,
  );
  return result.rows;
}
